"""Run one assistant turn (or resume a paused one) and stream it as events.

The turn runs in its own task (the producer) that feeds a queue; the generator below only reads
the queue. The producer owns the turn timeout, the per-run token context variable and the MCP
client, so a client disconnect (generator closed) cancels everything cleanly.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass, field
from typing import Any, Final, Literal

import httpx2
import pydantic_ai
from pydantic_ai import (
    Agent,
    DeferredToolRequests,
    DeferredToolResults,
    ToolApproved,
    ToolDenied,
    UsageLimits,
)
from pydantic_ai.exceptions import ModelAPIError, UnexpectedModelBehavior, UsageLimitExceeded
from pydantic_ai.messages import (
    FunctionToolCallEvent,
    FunctionToolResultEvent,
    ModelMessage,
    ModelMessagesTypeAdapter,
    ModelRequest,
    ModelResponse,
    PartDeltaEvent,
    PartStartEvent,
    TextPart,
    TextPartDelta,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models import Model

from app.agent import RunDeps, build_agent, build_mcp
from app.context import TOKEN, ExecHeaders
from app.guard import retry_hint, stray_chars
from app.schemas import (
    ApprovalRequired,
    CallMeta,
    ChatRequest,
    Decision,
    Done,
    ErrorEvent,
    PageContext,
    PendingOut,
    Preview,
    Queued,
    ResumeRequest,
    TextDelta,
    ToolEnd,
    ToolResult,
    ToolStart,
)
from app.settings import Settings
from app.verify import objection

LOG = logging.getLogger(__name__)

Event = ToolStart | ToolEnd | TextDelta | Queued | ApprovalRequired | Done | ErrorEvent

NO_ANSWER_TEXT: Final = (
    "לא הצלחתי לענות על הבקשה הזו. נסו לנסח אותה מחדש. / I could not answer that; please rephrase."
)
FIXED_FAILURE_TEXT: Final = "לא הצלחתי להכין את הפעולה. נסו לנסח מחדש."
BATCH_CANCELLED_TEXT: Final = "בוטל יחד עם פעולה לא תקינה באותה בקשה"
USER_DENIED_TEXT: Final = "המשתמש דחה את הפעולה"
PREVIEW_FAILED_TEXT: Final = "לא ניתן להכין תצוגה מקדימה לפעולה"
VERIFY_DENIED_TEXT: Final = (
    "הפעולה לא הוכנה כי חסר או לא ברור פרט. שאל את המשתמש במקום לנחש: {question} / "
    "not prepared: something is missing or unclear. Ask the user instead of guessing: {question}"
)
TOO_MANY_WRITES_TEXT: Final = (
    "יותר מדי פעולות כתיבה בבקשה אחת; הצע לכל היותר {limit} ובקש מהמשתמש להמשיך בנפרד / "
    "too many write actions in one request; propose at most {limit}"
)


def apply_runtime_env() -> None:
    """No outbound calls besides Ollama and the MCP server: no version check, no banner."""
    os.environ["PYDANTIC_AI_NO_VERSION_CHECK"] = "1"
    os.environ["PYDANTIC_AI_NO_BANNER"] = "1"
    pydantic_ai.BANNER_ENABLED = False


@dataclass
class Services:
    """Long-lived, app-owned collaborators (closed by the app lifespan)."""

    settings: Settings
    mcp_transport: httpx2.AsyncBaseTransport
    preview_client: httpx2.AsyncClient
    model: Model


class PreviewUnavailableError(Exception):
    """The preview endpoint could not be reached or answered unexpectedly."""


@dataclass(frozen=True)
class PreviewFailure:
    message_he: str


def _dump(messages: list[ModelMessage]) -> list[dict[str, Any]]:
    dumped: list[dict[str, Any]] = ModelMessagesTypeAdapter.dump_python(messages, mode="json")
    return dumped


async def fetch_preview(
    services: Services, token: str, call: ToolCallPart
) -> Preview | PreviewFailure:
    """POST the deterministic preview for one write call. 422 is a failure the model explains."""
    s = services.settings
    try:
        resp = await services.preview_client.post(
            s.mcp_preview_url,
            json={"tool": call.tool_name, "args": call.args_as_dict()},
            headers={
                "Authorization": f"Bearer {token}",
                "X-Preview-Secret": s.preview_secret.get_secret_value(),
            },
        )
    except httpx2.HTTPError as exc:
        raise PreviewUnavailableError(str(exc)) from exc
    if resp.status_code == 200:  # noqa: PLR2004
        return Preview.model_validate(resp.json())
    if resp.status_code == 422:  # noqa: PLR2004
        try:
            message = str(resp.json().get("message_he") or PREVIEW_FAILED_TEXT)
        except ValueError:
            message = PREVIEW_FAILED_TEXT
        return PreviewFailure(message)
    raise PreviewUnavailableError(f"preview endpoint answered {resp.status_code}")


def _chain(exc: BaseException) -> list[BaseException]:
    """The exception, its causes/contexts and members of exception groups."""
    seen: list[BaseException] = []
    todo: list[BaseException] = [exc]
    while todo:
        e = todo.pop()
        if any(e is s for s in seen):
            continue
        seen.append(e)
        todo.extend(x for x in (e.__cause__, e.__context__) if x is not None)
        if isinstance(e, BaseExceptionGroup):
            todo.extend(e.exceptions)
    return seen


ErrorCode = Literal["assistant.model_unavailable", "assistant.turn_limit", "assistant.unavailable"]


def classify_error(exc: BaseException, *, turn_expired: bool = False) -> ErrorCode:
    """Map a failure to an `ErrorEvent` code.

    Only the turn's own timeout (`turn_expired`) or the tool-call limit is `turn_limit`; a
    connect timeout to Ollama or the MCP server is an availability problem.
    """
    chain = _chain(exc)
    if turn_expired or isinstance(exc, UsageLimitExceeded):
        return "assistant.turn_limit"
    if any(isinstance(e, ModelAPIError) for e in chain):
        return "assistant.model_unavailable"
    # MCP/preview unreachable, UnexpectedModelBehavior and anything else.
    return "assistant.unavailable"


def _parse_result(content: Any) -> dict[str, Any]:
    if isinstance(content, dict):
        return content
    if isinstance(content, str):
        try:
            data = json.loads(content)
        except ValueError:
            return {}
        return data if isinstance(data, dict) else {}
    return {}


@dataclass
class _Turn:
    services: Services
    token: str
    page: PageContext | None
    queue: asyncio.Queue[Event | None]
    started: float = field(default_factory=time.monotonic)
    input_tokens: int = 0
    output_tokens: int = 0
    preview_retried: bool = False
    results: list[ToolResult] = field(default_factory=list)
    invalidates: list[str] = field(default_factory=list)

    def meta(self) -> CallMeta:
        s = self.services.settings
        return CallMeta(
            agent="assistant",
            prompt_version=s.prompt_version,
            model=s.chat_model,
            input_tokens=self.input_tokens,
            output_tokens=self.output_tokens,
            latency_ms=int((time.monotonic() - self.started) * 1000),
        )

    def emit(self, event: Event) -> None:
        self.queue.put_nowait(event)

    async def agent_run(
        self,
        prompt: str | None,
        history: list[ModelMessage],
        approvals: DeferredToolResults | None,
        exec_by_call: dict[str, ExecHeaders],
    ) -> tuple[str | DeferredToolRequests, list[ModelMessage]]:
        s = self.services.settings
        mcp, client = build_mcp(s, self.services.mcp_transport)
        try:
            agent = build_agent(s, mcp, model=self.services.model)
            TOKEN.set(self.token)
            run_deps = RunDeps(exec_by_call=exec_by_call, page=self.page)
            async with agent.iter(
                prompt,
                deps=run_deps,
                message_history=history,
                deferred_tool_results=approvals,
                usage_limits=UsageLimits(tool_calls_limit=s.max_tool_calls),
            ) as run:
                async for node in run:
                    if Agent.is_model_request_node(node):
                        await self._stream_text(node, run)
                    elif Agent.is_call_tools_node(node):
                        await self._stream_tools(node, run, exec_by_call)
                usage = run.usage
                self.input_tokens += usage.input_tokens
                self.output_tokens += usage.output_tokens
                result = run.result
            assert result is not None
            return result.output, result.all_messages()
        finally:
            await client.aclose()

    async def _stream_text(self, node: Any, run: Any) -> None:
        """Relay the answer text as it is generated; thinking and tool-call parts are not."""
        async with node.stream(run.ctx) as stream:
            async for ev in stream:
                if isinstance(ev, PartStartEvent) and isinstance(ev.part, TextPart):
                    text = ev.part.content
                elif isinstance(ev, PartDeltaEvent) and isinstance(ev.delta, TextPartDelta):
                    text = ev.delta.content_delta
                else:
                    continue
                if text:
                    self.emit(TextDelta(text=text))

    async def _stream_tools(
        self, node: Any, run: Any, exec_by_call: dict[str, ExecHeaders]
    ) -> None:
        started: set[str] = set()
        tools = run.ctx.deps.tool_manager.tools or {}
        async with node.stream(run.ctx) as stream:
            async for ev in stream:
                if isinstance(ev, FunctionToolCallEvent):
                    if ev.args_valid is None:
                        continue  # deferred for approval, or denied: not executed now
                    name = ev.part.tool_name
                    tool = tools.get(name)
                    read_only = bool(
                        tool and tool.tool_def.annotations and tool.tool_def.annotations.read_only
                    )
                    if not read_only and ev.tool_call_id not in exec_by_call:
                        continue  # a write awaiting approval is not running
                    meta = ((tool.tool_def.metadata or {}).get("meta") or {}) if tool else {}
                    started.add(ev.tool_call_id)
                    self.emit(ToolStart(tool=name, label_he=str(meta.get("label_he") or name)))
                elif isinstance(ev, FunctionToolResultEvent) and ev.tool_call_id in started:
                    part = ev.part
                    ok = isinstance(part, ToolReturnPart)
                    data = _parse_result(part.content) if ok else {}
                    ok = ok and data.get("ok", True) is not False
                    self.emit(ToolEnd(tool=part.tool_name or "", ok=ok))
                    if ev.tool_call_id in exec_by_call:
                        self._record_write(ev.tool_call_id, ok, data)

    def _record_write(self, call_id: str, ok: bool, data: dict[str, Any]) -> None:
        error = data.get("error")
        code = error.get("code") if isinstance(error, dict) else None
        number = data.get("document_number")
        self.results.append(
            ToolResult(
                tool_call_id=call_id,
                ok=ok,
                error_code=None if ok or code is None else str(code),
                document_number=None if number is None else str(number),
            )
        )
        # Partial side effects (e.g. a draft created, then posting failed) are reported either way.
        for tag in data.get("invalidates") or []:
            if tag not in self.invalidates:
                self.invalidates.append(str(tag))

    async def verify(self, messages: list[ModelMessage], calls: list[ToolCallPart]) -> str | None:
        """The verifier's question for the user, or None. Fails open: approval still follows."""
        s = self.services.settings
        if not (s.verify_writes and s.ai_mode == "real"):
            return None
        try:
            question = await objection(
                self.services.model, messages, calls, max_tokens=s.verify_max_tokens
            )
        except Exception as exc:
            LOG.warning("write check failed, continuing: %s", exc)  # must not block the user
            return None
        return None if question is None else VERIFY_DENIED_TEXT.format(question=question)

    async def previews(self, calls: list[ToolCallPart]) -> list[Preview | PreviewFailure]:
        return list(
            await asyncio.gather(*(fetch_preview(self.services, self.token, c) for c in calls))
        )

    async def drive(
        self,
        prompt: str | None,
        history: list[ModelMessage],
        approvals: DeferredToolResults | None,
        exec_by_call: dict[str, ExecHeaders],
    ) -> None:
        base = len(history)
        while True:
            try:
                output, messages = await self.agent_run(prompt, history, approvals, exec_by_call)
            except UnexpectedModelBehavior as exc:
                if prompt is None:
                    raise
                # The model kept answering with nothing usable: end the turn with a plain
                # refusal instead of an error, keeping the user's message in the history.
                LOG.warning("no usable answer: %s", exc)
                fallback: list[ModelMessage] = [
                    ModelRequest(parts=[UserPromptPart(prompt)]),
                    ModelResponse(parts=[TextPart(NO_ANSWER_TEXT)]),
                ]
                self.emit(
                    Done(
                        new_messages=_dump(fallback),
                        text=NO_ANSWER_TEXT,
                        invalidates=self.invalidates,
                        results=self.results,
                        meta=self.meta(),
                    )
                )
                return
            if isinstance(output, str):
                self.emit(
                    Done(
                        new_messages=_dump(messages[base:]),
                        text=output,
                        invalidates=self.invalidates,
                        results=self.results,
                        meta=self.meta(),
                    )
                )
                return
            calls = list(output.approvals)
            limit = self.services.settings.max_write_proposals
            previews: Sequence[Preview | PreviewFailure | None]
            glitched = {
                c.tool_call_id: stray_chars(c.args_as_dict(), messages)
                for c in calls
                if stray_chars(c.args_as_dict(), messages)
            }
            if len(calls) > limit:
                previews = [PreviewFailure(TOO_MANY_WRITES_TEXT.format(limit=limit))] * len(calls)
            elif glitched:
                previews = [
                    PreviewFailure(retry_hint(glitched[c.tool_call_id], messages))
                    if c.tool_call_id in glitched
                    else None
                    for c in calls
                ]
            elif objected := await self.verify(messages, calls):
                previews = [PreviewFailure(objected)] * len(calls)
            else:
                previews = await self.previews(calls)
            if all(isinstance(p, Preview) for p in previews):
                self.emit(
                    ApprovalRequired(
                        new_messages=_dump(messages[base:]),
                        actions=[
                            PendingOut(
                                tool_call_id=c.tool_call_id,
                                tool=c.tool_name,
                                args=c.args_as_dict(),
                                preview=p,
                            )
                            for c, p in zip(calls, previews, strict=True)
                            if isinstance(p, Preview)
                        ],
                        meta=self.meta(),
                        results=self.results,
                        invalidates=self.invalidates,
                    )
                )
                return
            denials = {
                c.tool_call_id: (
                    p.message_he if isinstance(p, PreviewFailure) else BATCH_CANCELLED_TEXT
                )
                for c, p in zip(calls, previews, strict=True)
            }
            if self.preview_retried:
                # Second broken write: deny everything and end without another model call.
                returns = ModelRequest(
                    parts=[
                        ToolReturnPart(
                            tool_name=c.tool_name,
                            content=denials[c.tool_call_id],
                            tool_call_id=c.tool_call_id,
                        )
                        for c in calls
                    ]
                )
                closing = ModelResponse(parts=[TextPart(FIXED_FAILURE_TEXT)])
                self.emit(
                    Done(
                        new_messages=_dump([*messages[base:], returns, closing]),
                        text=FIXED_FAILURE_TEXT,
                        invalidates=self.invalidates,
                        results=self.results,
                        meta=self.meta(),
                    )
                )
                return
            self.preview_retried = True
            approvals = DeferredToolResults(
                approvals={cid: ToolDenied(msg) for cid, msg in denials.items()}
            )
            # Resume so the model explains; later messages continue after `base`.
            history, prompt, exec_by_call = messages, None, {}


async def _produce(turn: _Turn, coro_args: tuple[Any, ...]) -> None:
    deadline = asyncio.timeout(turn.services.settings.turn_timeout_seconds)
    try:
        async with deadline:
            await turn.drive(*coro_args)
    except Exception as exc:
        code = classify_error(exc, turn_expired=deadline.expired())
        LOG.warning("turn failed: %s (%s)", code, exc, exc_info=exc)
        turn.emit(ErrorEvent(code=code, meta=turn.meta(), results=turn.results))
    finally:
        turn.queue.put_nowait(None)


async def _stream(
    services: Services,
    token: str,
    page: PageContext | None,
    args: tuple[Any, ...],
) -> AsyncIterator[Event]:
    queue: asyncio.Queue[Event | None] = asyncio.Queue()
    turn = _Turn(services=services, token=token, page=page, queue=queue)
    task = asyncio.create_task(_produce(turn, args))
    try:
        while (event := await queue.get()) is not None:
            yield event
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def run_turn(req: ChatRequest, deps: Services) -> AsyncIterator[Event]:
    history = ModelMessagesTypeAdapter.validate_python(req.history)
    async for event in _stream(deps, req.token, req.page, (req.message, history, None, {})):
        yield event


def _decision_results(
    decisions: list[Decision],
) -> tuple[DeferredToolResults, dict[str, ExecHeaders]]:
    approvals: dict[str, bool | ToolApproved | ToolDenied] = {}
    exec_by_call: dict[str, ExecHeaders] = {}
    for d in decisions:
        if d.approved:
            approvals[d.tool_call_id] = True
            exec_by_call[d.tool_call_id] = ExecHeaders(
                d.conversation_id, d.tool_call_id, d.bound_versions
            )
        else:
            approvals[d.tool_call_id] = ToolDenied(USER_DENIED_TEXT)
    return DeferredToolResults(approvals=approvals), exec_by_call


async def resume_turn(req: ResumeRequest, deps: Services) -> AsyncIterator[Event]:
    history = ModelMessagesTypeAdapter.validate_python(req.history)
    results, exec_by_call = _decision_results(req.decisions)
    async for event in _stream(deps, req.token, None, (None, history, results, exec_by_call)):
        yield event

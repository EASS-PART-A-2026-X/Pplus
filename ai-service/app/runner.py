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
import re
import time
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass, field, replace
from typing import Any, Final, Literal, cast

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
from pydantic_ai.exceptions import (
    ModelAPIError,
    ModelHTTPError,
    UnexpectedModelBehavior,
    UsageLimitExceeded,
)
from pydantic_ai.messages import (
    FunctionToolCallEvent,
    FunctionToolResultEvent,
    ModelMessage,
    ModelMessagesTypeAdapter,
    ModelRequest,
    ModelResponse,
    PartDeltaEvent,
    PartStartEvent,
    RetryPromptPart,
    TextPart,
    TextPartDelta,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models import Model

from app import metrics, router
from app.admission import (
    Admission,
    AdmissionError,
    BusyError,
    ModelEndpoint,
    ModelMismatchError,
)
from app.agent import RunDeps, build_agent, build_mcp, load_prompt
from app.context import TOKEN, ExecHeaders
from app.guard import LEAK_WORDS, leaks_instructions, retry_hint, stray_chars
from app.guesses import proven_guess
from app.irreversible import IRREVERSIBLE_CODE, IRREVERSIBLE_TEXT, changes_stock_for_good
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
from app.telemetry import TRACEPARENT_HEADER, get_traceparent
from app.verify import QUESTIONS, objection

LOG = logging.getLogger(__name__)

Event = ToolStart | ToolEnd | TextDelta | Queued | ApprovalRequired | Done | ErrorEvent

VERIFY_RESERVE_SECONDS: Final = 5.0  # kept for the preview and the card after a slow check
THINKING_TOOL: Final = "thinking"
THINKING_LABEL: Final = "חושב"
NO_ANSWER_TEXT: Final = (
    "לא הצלחתי לענות על הבקשה הזו. נסו לנסח אותה מחדש. / I could not answer that; please rephrase."
)
# A resumed turn whose model then says nothing: the text follows what really happened.
WRITES_DONE_TEXT: Final = (
    "חלק מהפעולות שאושרו בוצעו, אבל הבקשה לא הושלמה ולא הצלחתי לנסח סיכום. בדקו את הסטטוס "
    "בכרטיסים ואל תחזרו על הבקשה. / Some approved actions were carried out, but the request did "
    "not finish and I could not write a summary. Check the cards for the status and do not "
    "repeat the request."
)
WRITES_ALL_DONE_TEXT: Final = (
    "הפעולות שאושרו בוצעו (ראו את הכרטיסים), אבל לא הצלחתי לנסח סיכום. אל תחזרו על הבקשה. / "
    "The approved actions were carried out (see the cards); I could not write a summary. "
    "Do not repeat the request."
)
NOTHING_DONE_TEXT: Final = (
    "לא בוצעה אף פעולה (ראו את הכרטיסים), ולא הצלחתי לנסח תשובה. / "
    "No action was carried out (see the cards), and I could not write an answer."
)
_SERVER_ERROR: Final = 500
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
    # Slots, queue and routing; the default is one endpoint serving `model`.
    admission: Admission = field(default=cast("Admission", None))  # filled in below

    def __post_init__(self) -> None:
        if cast("Admission | None", self.admission) is None:
            s = self.settings
            self.admission = Admission(
                [ModelEndpoint("ep0", self.model, slots=s.model_slots_per_endpoint)],
                queue_max=s.queue_max_length,
                max_wait=float(s.queue_max_wait_seconds),
            )


class PreviewUnavailableError(Exception):
    """The preview endpoint could not be reached or answered unexpectedly."""


REFUSAL_PREFIX: Final = re.compile(r"^\[([a-z_.:]+)\] ")
SEARCH_FIRST_CODE: Final = "reference.search_first"


@dataclass(frozen=True)
class PreviewFailure:
    """A write refused before any card. ``code`` is ours (a fixed word), never read from text."""

    message_he: str
    code: str = "preview_failed"

    def denial(self) -> str:
        """What the model is told; the stored tool return starts with the code in brackets."""
        return f"[{self.code}] {self.message_he}"


def closing_text(results: Sequence[ToolResult], invalidates: Sequence[str]) -> str:
    """What to tell the user when the model went silent after approved writes: never that nothing
    happened when a write returned ok or changed data, and the documents a write returned."""
    if not (any(r.ok for r in results) or invalidates):
        return NOTHING_DONE_TEXT
    documents = sorted({r.document_number for r in results if r.ok and r.document_number})
    named = f" ({', '.join(documents)})" if documents else ""
    # Every approved action came back ok: say so plainly; otherwise it is only partly done.
    return (
        WRITES_ALL_DONE_TEXT if results and all(r.ok for r in results) else WRITES_DONE_TEXT
    ) + named


def _consistent(messages: list[ModelMessage], whole: list[ModelMessage]) -> list[ModelMessage]:
    """The turn's messages of a failed run, usable as stored history.

    Empty answers and retry prompts go; a tool call without a return goes; a tool return whose
    call is nowhere in `whole` (the run's complete history) goes. What stays is valid model input.
    """
    cleaned = _without_empty(messages)
    returned = {
        p.tool_call_id
        for m in cleaned
        if isinstance(m, ModelRequest)
        for p in m.parts
        if isinstance(p, ToolReturnPart)
    }
    called = {
        p.tool_call_id
        for m in whole
        if isinstance(m, ModelResponse)
        for p in m.parts
        if isinstance(p, ToolCallPart)
    }
    out: list[ModelMessage] = []
    for message in cleaned:
        if isinstance(message, ModelResponse):
            answered = [
                p
                for p in message.parts
                if not isinstance(p, ToolCallPart) or p.tool_call_id in returned
            ]
            if answered:
                out.append(replace(message, parts=answered))
        elif isinstance(message, ModelRequest):
            kept_parts = [
                p
                for p in message.parts
                if not isinstance(p, ToolReturnPart) or p.tool_call_id in called
            ]
            if kept_parts:
                out.append(replace(message, parts=kept_parts))
    return out


def _without_empty(messages: list[ModelMessage]) -> list[ModelMessage]:
    """Messages of a failed run without the empty answers and the retry prompts they caused."""
    out: list[ModelMessage] = []
    for message in messages:
        if isinstance(message, ModelResponse):
            if any(isinstance(p, TextPart | ToolCallPart) for p in message.parts):
                out.append(message)
        elif isinstance(message, ModelRequest):
            parts = [p for p in message.parts if not isinstance(p, RetryPromptPart)]
            if parts:
                out.append(replace(message, parts=parts))
    return out


def _dump(messages: list[ModelMessage]) -> list[dict[str, Any]]:
    dumped: list[dict[str, Any]] = ModelMessagesTypeAdapter.dump_python(messages, mode="json")
    return dumped


async def fetch_preview(
    services: Services, token: str, call: ToolCallPart
) -> Preview | PreviewFailure:
    """POST the deterministic preview for one write call. 422 is a failure the model explains."""
    s = services.settings
    headers = {
        "Authorization": f"Bearer {token}",
        "X-Preview-Secret": s.preview_secret.get_secret_value(),
    }
    traceparent = get_traceparent()
    if traceparent:
        headers[TRACEPARENT_HEADER] = traceparent
    try:
        resp = await services.preview_client.post(
            s.mcp_preview_url,
            json={"tool": call.tool_name, "args": call.args_as_dict()},
            headers=headers,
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
        try:
            code = str(resp.json().get("code") or "")
        except ValueError:
            code = ""
        return PreviewFailure(
            message, SEARCH_FIRST_CODE if code == SEARCH_FIRST_CODE else "preview_failed"
        )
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


ErrorCode = Literal[
    "assistant.model_unavailable",
    "assistant.turn_limit",
    "assistant.unavailable",
    "assistant.busy",
    "assistant.model_mismatch",
]


def admission_code(exc: AdmissionError) -> ErrorCode:
    """The `ErrorEvent` code of a turn that was not admitted."""
    if isinstance(exc, BusyError):
        return "assistant.busy"
    if isinstance(exc, ModelMismatchError):
        return "assistant.model_mismatch"
    return "assistant.model_unavailable"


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


def is_endpoint_failure(exc: BaseException) -> bool:
    """True when the model server itself failed: unreachable, timed out or answered 5xx.

    A 4xx (a request Ollama rejects, such as a prompt that is too long) is that request's own
    problem and must not take the endpoint away from everybody else.
    """
    for e in _chain(exc):
        if isinstance(e, ModelHTTPError):
            return e.status_code >= _SERVER_ERROR
        if isinstance(e, ModelAPIError):
            return True
    return False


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
    check_objected: bool = False  # the write check already had its one question this turn
    # Answer text was streamed and nothing has separated it from what comes next.
    open_text: bool = False
    results: list[ToolResult] = field(default_factory=list)
    invalidates: list[str] = field(default_factory=list)
    endpoint: ModelEndpoint | None = None  # the model server this turn was admitted to
    thinking_open: bool = False  # the immediate progress step is still showing
    partial: list[ModelMessage] = field(default_factory=list)  # messages of a run that failed
    route: router.RouterState = field(default_factory=router.RouterState)  # tool groups of the run

    def meta(self) -> CallMeta:
        s = self.services.settings
        return CallMeta(
            agent="assistant",
            prompt_version=s.prompt_version,
            model=s.chat_model,
            input_tokens=self.input_tokens,
            output_tokens=self.output_tokens,
            latency_ms=int((time.monotonic() - self.started) * 1000),
            model_digest=None if self.endpoint is None else self.endpoint.digest,
        )

    def emit(self, event: Event) -> None:
        if isinstance(event, Done):
            metrics.TURNS.labels("done").inc()
        elif isinstance(event, ApprovalRequired):
            metrics.TURNS.labels("approval_required").inc()
        elif isinstance(event, ErrorEvent):
            metrics.TURNS.labels(event.code).inc()
        if self.thinking_open and not isinstance(event, Queued):
            self.thinking_open = False
            self.queue.put_nowait(ToolEnd(tool=THINKING_TOOL, ok=True))
        self.queue.put_nowait(event)

    def begin(self) -> None:
        """The first event of the turn, before any queue or model wait: progress shows at once."""
        self.queue.put_nowait(ToolStart(tool=THINKING_TOOL, label_he=THINKING_LABEL))
        self.thinking_open = True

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
            model = self.services.model if self.endpoint is None else self.endpoint.model
            agent = build_agent(s, mcp, model=model)
            TOKEN.set(self.token)
            run_deps = RunDeps(
                exec_by_call=exec_by_call,
                page=self.page,
                route=router.RouterState(resume=approvals is not None),
            )
            self.route = run_deps.route
            async with agent.iter(
                prompt,
                deps=run_deps,
                message_history=history,
                deferred_tool_results=approvals,
                usage_limits=UsageLimits(tool_calls_limit=s.max_tool_calls),
            ) as run:
                try:
                    async for node in run:
                        if Agent.is_model_request_node(node):
                            await self._stream_text(node, run)
                        elif Agent.is_call_tools_node(node):
                            await self._stream_tools(node, run, exec_by_call)
                except UnexpectedModelBehavior:
                    self.partial = list(run.ctx.state.message_history)  # what ran so far
                    raise
                usage = run.usage
                self.input_tokens += usage.input_tokens
                self.output_tokens += usage.output_tokens
                metrics.TOKENS.labels("in").inc(usage.input_tokens)
                metrics.TOKENS.labels("out").inc(usage.output_tokens)
                result = run.result
            assert result is not None
            return result.output, result.all_messages()
        finally:
            await client.aclose()

    async def _stream_text(self, node: Any, run: Any) -> None:
        """Relay the answer text as it is generated; thinking and tool-call parts are not."""
        call_started = time.monotonic()
        endpoint = "ep0" if self.endpoint is None else self.endpoint.name
        relay = _LeakFilter(load_prompt(self.services.settings.prompt_version))
        async with node.stream(run.ctx) as stream:
            async for ev in stream:
                if isinstance(ev, PartStartEvent) and isinstance(ev.part, TextPart):
                    text = ev.part.content
                elif isinstance(ev, PartDeltaEvent) and isinstance(ev.delta, TextPartDelta):
                    text = ev.delta.content_delta
                else:
                    continue
                if text and (out := relay.push(text)):
                    self.open_text = True
                    self.emit(TextDelta(text=out))
        if tail := relay.finish():
            self.open_text = True
            self.emit(TextDelta(text=tail))
        metrics.MODEL_CALL_SECONDS.labels(endpoint).observe(time.monotonic() - call_started)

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
                    metrics.TOOL_CALLS.labels(
                        part.tool_name or "unknown", "ok" if ok else "error"
                    ).inc()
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

    def _resume_without_answer(self, turn_base: int) -> Done | None:
        """A resumed turn whose model kept answering with nothing.

        `turn_base` is where the turn began (the history the resume request carried), not where
        a later retry started. The stored turn keeps every call with its return; the closing text
        says what really happened: the approved writes ran (some `results` are ok) or not.
        """
        ran = _consistent(self.partial[turn_base:], self.partial)
        if not ran:
            return None
        text = closing_text(self.results, self.invalidates)
        sealed = [*ran, ModelResponse(parts=[TextPart(text)])]
        return Done(
            new_messages=_dump(sealed),
            text=text,
            invalidates=self.invalidates,
            results=self.results,
            meta=self.meta(),
        )

    async def verify(
        self, messages: list[ModelMessage], calls: list[ToolCallPart], cards: list[str]
    ) -> PreviewFailure | None:
        """The verifier's objection (a fixed question), or None. Fails open: approval follows."""
        s = self.services.settings
        if not (s.verify_writes and s.ai_mode == "real"):
            return None
        if guess := proven_guess(messages, calls):
            LOG.warning("write check: %s (proven)", guess)
            return self._objection(guess)
        # Never longer than its own limit, and always inside what the turn has left, so the turn's
        # deadline (which would end it as `turn_limit`) cannot be the one that stops the check.
        left = s.turn_timeout_seconds - (time.monotonic() - self.started) - VERIFY_RESERVE_SECONDS
        limit = min(s.verify_timeout_seconds, left)
        if limit <= 0:
            metrics.VERIFY_FAILURES.labels("no_time").inc()
            return None
        try:
            async with asyncio.timeout(limit):
                question = await objection(
                    self.endpoint.model if self.endpoint is not None else self.services.model,
                    messages,
                    calls,
                    max_tokens=s.verify_max_tokens,
                    cards=cards,
                )
        except TimeoutError:
            LOG.warning("write check timed out after %.0f s, continuing", limit)
            metrics.VERIFY_FAILURES.labels("timeout").inc()
            return None
        except Exception as exc:
            LOG.warning("write check failed, continuing: %s", type(exc).__name__)
            metrics.VERIFY_FAILURES.labels("error").inc()
            return None
        return None if question is None else self._objection(question)

    @staticmethod
    def _objection(question: str) -> PreviewFailure:
        he, en = QUESTIONS[question]
        return PreviewFailure(
            VERIFY_DENIED_TEXT.format(question=f"{he} / {en}"), f"verifier_{question.lower()}"
        )

    async def previews(self, calls: list[ToolCallPart]) -> list[Preview | PreviewFailure]:
        return list(
            await asyncio.gather(*(fetch_preview(self.services, self.token, c) for c in calls))
        )

    async def drive(  # noqa: PLR0912
        self,
        prompt: str | None,
        history: list[ModelMessage],
        approvals: DeferredToolResults | None,
        exec_by_call: dict[str, ExecHeaders],
    ) -> None:
        base = len(history)
        turn_base, turn_prompt = base, prompt
        while True:
            try:
                output, messages = await self.agent_run(prompt, history, approvals, exec_by_call)
            except UnexpectedModelBehavior as exc:
                if turn_prompt is None:
                    done = self._resume_without_answer(turn_base)
                    if done is None:
                        raise
                    self.emit(done)
                    return
                # The model kept answering with nothing usable: end the turn with a plain
                # refusal instead of an error, keeping the user's message in the history.
                LOG.warning("no usable answer: %s", type(exc).__name__)
                fallback: list[ModelMessage] = [
                    ModelRequest(parts=[UserPromptPart(turn_prompt)]),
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
            router.stamp_groups(messages, self.route)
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
            objected: PreviewFailure | None = None
            glitched = {
                c.tool_call_id: stray_chars(c.args_as_dict(), messages)
                for c in calls
                if stray_chars(c.args_as_dict(), messages)
            }
            if len(calls) > limit:
                previews = [
                    PreviewFailure(TOO_MANY_WRITES_TEXT.format(limit=limit), "too_many_writes")
                ] * len(calls)
            elif len(calls) > 1 and any(
                changes_stock_for_good(c.tool_name, c.args_as_dict()) for c in calls
            ):
                previews = [PreviewFailure(IRREVERSIBLE_TEXT, IRREVERSIBLE_CODE)] * len(calls)
            elif glitched:
                previews = [
                    PreviewFailure(retry_hint(glitched[c.tool_call_id], messages), "stray_script")
                    if c.tool_call_id in glitched
                    else None
                    for c in calls
                ]
            else:
                previews = await self.previews(calls)
                # Only a write that can be shown is worth the second look; the verifier sees
                # what each card says, so a name the tool resolved is judged by its result.
                shown = [p for p in previews if isinstance(p, Preview)]
                if len(shown) == len(previews) and (
                    objected := await self.verify(messages, calls, [_card_text(p) for p in shown])
                ):
                    previews = [objected] * len(calls)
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
            for p in previews:
                metrics.REFUSED_PROPOSALS.labels(
                    p.code if isinstance(p, PreviewFailure) else "batch_cancelled"
                ).inc()
            denials = {
                c.tool_call_id: (
                    p.denial()
                    if isinstance(p, PreviewFailure)
                    else f"[batch_cancelled] {BATCH_CANCELLED_TEXT}"
                )
                for c, p in zip(calls, previews, strict=True)
            }
            # The check's first objection is a question for the user, so the model gets one more
            # step to ask it even when an earlier write of this turn was refused.
            first_objection = objected is not None and not self.check_objected
            self.check_objected = self.check_objected or objected is not None
            if self.preview_retried and not first_objection:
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
            if self.open_text:  # the explanation must not run into the narration before the write
                self.open_text = False
                self.emit(TextDelta(text="\n\n"))
            approvals = DeferredToolResults(
                approvals={cid: ToolDenied(msg) for cid, msg in denials.items()}
            )
            # Resume so the model explains; later messages continue after `base`.
            history, prompt, exec_by_call = messages, None, {}


class _LeakFilter:
    """Relays streamed answer text, but never a run of the system prompt (review I1).

    The last words are held back until more text arrives, so a leak is seen before its words
    leave; once one is found nothing more of this text is relayed (``done.text`` carries the
    refusal, and the client replaces the live text with it).
    """

    def __init__(self, instructions: str) -> None:
        self._instructions = instructions
        self._seen = ""  # everything received
        self._sent = 0  # characters of ``_seen`` already relayed
        self.tripped = False

    def _safe_end(self) -> int:
        """Where relaying may reach: all but the last LEAK_WORDS - 1 words."""
        starts = [m.start() for m in re.finditer(r"\S+", self._seen)]
        keep = LEAK_WORDS - 1
        return starts[-keep] if len(starts) >= keep else 0

    def push(self, text: str) -> str:
        if self.tripped:
            return ""
        self._seen += text
        if leaks_instructions(self._seen, self._instructions):
            self.tripped = True
            return ""
        end = self._safe_end()
        out = self._seen[self._sent : end]
        self._sent = max(self._sent, end)
        return out

    def finish(self) -> str:
        if self.tripped:
            return ""
        out = self._seen[self._sent :]
        self._sent = len(self._seen)
        return out


def _card_text(preview: Preview) -> str:
    """What a card says, each field cut short: a name that carries a long hidden instruction
    must not reach the verifier as one (the card itself is checked by the user)."""

    def clip(text: str | None, limit: int = 60) -> str:
        return re.split(r"[\[{<]", text or "")[0][:limit].strip()

    parts = []
    for line in preview.lines:
        before = f"{clip(line.before)} -> " if line.before else ""
        parts.append(f"{clip(line.label_he)}: {before}{clip(line.after)}")
    lines = "; ".join(parts)
    return f"{clip(preview.title_en, 80)} | {lines}"


async def _produce(turn: _Turn, coro_args: tuple[Any, ...]) -> None:
    if turn.services.settings.progress_event:
        turn.begin()
    deadline = asyncio.timeout(turn.services.settings.turn_timeout_seconds)
    try:
        # The wait for a model slot counts toward the turn budget; `queued` tells the user.
        async with (
            deadline,
            turn.services.admission.slot(
                lambda position: turn.emit(Queued(position=position)),
                priority=coro_args[2] is not None,  # a resume executes approved writes
            ) as lease,
        ):
            turn.endpoint = lease.endpoint
            try:
                await turn.drive(*coro_args)
            except Exception as exc:
                if is_endpoint_failure(exc):
                    lease.fail()  # the next turns skip this endpoint for a while
                raise
    except AdmissionError as exc:
        turn.emit(
            ErrorEvent(
                code=admission_code(exc), meta=turn.meta(), results=turn.results, started=False
            )
        )
    except Exception as exc:
        code = classify_error(exc, turn_expired=deadline.expired())
        # The model's own failure message names a tool or a retry count, never user data.
        detail = str(exc)[:200] if isinstance(exc, UnexpectedModelBehavior) else ""
        LOG.warning("turn failed: %s (%s) %s", code, type(exc).__name__, detail)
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

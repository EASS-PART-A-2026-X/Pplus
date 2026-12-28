"""The Pydantic AI agent: local model, MCP tools, approval for every non-read-only tool."""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path
from typing import Any

import httpx2
from openai import AsyncOpenAI
from pydantic_ai import Agent, DeferredToolRequests, ModelRetry, RunContext
from pydantic_ai.mcp import CallToolFunc, MCPToolset, ToolResult
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart, ToolCallPart
from pydantic_ai.models import Model
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.ollama import OllamaProvider
from pydantic_ai.settings import ModelSettings
from pydantic_ai.tools import ToolDefinition
from pydantic_ai.toolsets import AbstractToolset, PreparedToolset

from app import metrics, router
from app.context import EXEC_CTX, ExecHeaders, add_headers
from app.guard import (
    REFUSAL,
    announces_instead_of_acting,
    leaks_instructions,
    retry_hint,
    scrub,
    stray_chars,
    was_told_of_stray_script,
)
from app.schemas import PageContext
from app.settings import Settings

LOG = logging.getLogger(__name__)
PROMPTS_DIR = Path(__file__).parent / "prompts"


@cache
def load_prompt(version: str) -> str:
    return (PROMPTS_DIR / f"{version}.md").read_text(encoding="utf-8")


@dataclass
class RunDeps:
    exec_by_call: dict[str, ExecHeaders] = field(default_factory=dict)
    page: PageContext | None = None
    route: router.RouterState = field(default_factory=router.RouterState)


async def _set_exec_ctx(
    ctx: RunContext[RunDeps], call_tool: CallToolFunc, name: str, args: dict[str, Any]
) -> ToolResult:
    """Bind this call's execution headers for the duration of the MCP request."""
    stray = stray_chars(args, ctx.messages)
    if stray:  # a glitch in the model's own text: ask again rather than search for garbage
        raise ModelRetry(retry_hint(stray, ctx.messages))
    headers = ctx.deps.exec_by_call.get(ctx.tool_call_id or "")
    if headers is None:
        if ctx.tool_call_approved:
            # An approved (write) call must carry its execution context; never run without it.
            raise ModelRetry("Execution context missing for an approved action; it was not run.")
        return await call_tool(name, args)
    reset = EXEC_CTX.set(headers)
    try:
        return await call_tool(name, args)
    finally:
        EXEC_CTX.reset(reset)


class _SharedTransport(httpx2.AsyncBaseTransport):
    """Delegates to the shared transport (connection pool) but never closes it."""

    def __init__(self, inner: httpx2.AsyncBaseTransport) -> None:
        self._inner = inner

    async def handle_async_request(self, request: httpx2.Request) -> httpx2.Response:
        return await self._inner.handle_async_request(request)

    async def aclose(self) -> None:
        return None


def build_mcp(
    settings: Settings, transport: httpx2.AsyncBaseTransport
) -> tuple[MCPToolset[RunDeps], httpx2.AsyncClient]:
    """A fresh MCP toolset plus its own light HTTP client for one run.

    Only the transport (connection pool) is shared. fastmcp registers per-session hooks on the
    client it is given, so a client shared across runs would accumulate hooks and mix up session
    ids. The caller must `await client.aclose()` after the run (this leaves the transport open).
    """
    client = httpx2.AsyncClient(
        transport=_SharedTransport(transport),
        event_hooks={"request": [add_headers]},
        timeout=httpx2.Timeout(float(settings.turn_timeout_seconds)),
        trust_env=False,
    )
    mcp: MCPToolset[RunDeps] = MCPToolset(
        settings.mcp_url, http_client=client, process_tool_call=_set_exec_ctx
    )
    return mcp, client


def _needs_approval(
    _ctx: RunContext[RunDeps], tool_def: ToolDefinition, _args: dict[str, Any]
) -> bool:
    """Only tools explicitly marked read-only (MCP `readOnlyHint`) skip approval."""
    return not (tool_def.annotations is not None and tool_def.annotations.read_only is True)


def _page_instruction(ctx: RunContext[RunDeps]) -> str:
    page = ctx.deps.page
    if page is None or page.entity is None or page.entity_id is None:
        return ""
    return f"המשתמש צופה כעת בפריט {page.entity_id} (סוג: {page.entity}, נתיב: {page.route})."


def model_settings(settings: Settings) -> ModelSettings:
    """Inference settings. Ollama's /v1 endpoint ignores ``think: false``; only
    ``reasoning_effort: "none"`` really turns reasoning off (measured: 18 s -> 2 s)."""
    extra: dict[str, Any] = {} if settings.chat_think else {"reasoning_effort": "none"}
    return ModelSettings(
        temperature=settings.chat_temperature,
        top_p=settings.chat_top_p,
        max_tokens=settings.max_output_tokens,
        extra_body=extra,
    )


def _last_response_was_empty(messages: Sequence[ModelMessage]) -> bool:
    """The model's latest answer had no text and no tool call (seen after a refused write: asking
    again with the same settings gives the same nothing)."""
    for message in reversed(messages):
        if isinstance(message, ModelResponse):
            return not any(isinstance(p, TextPart | ToolCallPart) for p in message.parts)
    return False


def _resample_after_glitch(ctx: RunContext[RunDeps]) -> ModelSettings:
    if was_told_of_stray_script(ctx.messages) or _last_response_was_empty(ctx.messages):
        return ModelSettings(temperature=0.6, top_p=0.95, extra_body={"reasoning_effort": "high"})
    return ModelSettings()


def build_ollama_model(
    settings: Settings, base_url: str | None = None
) -> tuple[Model, AsyncOpenAI]:
    """The local Ollama chat model (at `base_url`, default `OLLAMA_URL`) plus its OpenAI client.

    Build this ONCE per app and close the client at shutdown: it owns an HTTP connection pool.
    """
    client = AsyncOpenAI(
        base_url=f"{(base_url or settings.ollama_url).rstrip('/')}/v1",
        api_key="ollama",
        max_retries=0,
        timeout=float(settings.turn_timeout_seconds),
        http_client=httpx2.AsyncClient(trust_env=False),
    )
    model = OpenAIChatModel(
        settings.chat_model,
        provider=OllamaProvider(openai_client=client),
        settings=model_settings(settings),
    )
    return model, client


def _load_tools_visible(
    ctx: RunContext[RunDeps], tool_def: ToolDefinition
) -> ToolDefinition | None:
    """Offered only while some group is not loaded (unknown before the first step: offered)."""
    unloaded = ctx.deps.route.unloaded
    return tool_def if unloaded is None or unloaded else None


def _add_load_tools(agent: Agent[RunDeps, str | DeferredToolRequests]) -> None:
    """The fallback for a tool that is not loaded: ask for its group for the rest of the turn."""
    groups = "; ".join(f"{g}: {h}" for g, h in router.GROUP_HELP.items())

    async def load_tools(ctx: RunContext[RunDeps], group: str) -> str:
        """Load more tools. Call this only when the tool you need is not in your list."""
        before = len(ctx.deps.route.loaded)
        reply = router.load_tools_text(ctx.deps.route, group)
        if len(ctx.deps.route.loaded) > before:
            metrics.TOOL_GROUP_LOADS.labels(group, "fallback").inc()
        return reply

    load_tools.__doc__ = (
        f"Load more tools when the one you need is not in your list. Groups: {groups}."
    )
    agent.tool(name=router.LOAD_TOOLS, prepare=_load_tools_visible)(load_tools)


def build_agent(
    settings: Settings, mcp: MCPToolset[RunDeps], model: Model
) -> Agent[RunDeps, str | DeferredToolRequests]:
    """Build the agent around a long-lived `model` (see `build_ollama_model`)."""
    prompt = load_prompt(settings.prompt_version)
    tools: AbstractToolset[RunDeps] = mcp.approval_required(_needs_approval)
    tools = PreparedToolset(
        tools,
        router.make_prepare(
            settings.tool_schema_max_tokens, keyword_only=not settings.tool_routing
        ),
    )
    agent: Agent[RunDeps, str | DeferredToolRequests] = Agent(
        model,
        deps_type=RunDeps,
        output_type=[str, DeferredToolRequests],
        instructions=prompt,
        toolsets=[tools],
        retries=3,
        model_settings=_resample_after_glitch,
    )
    agent.instructions(_page_instruction)
    _add_load_tools(agent)

    @agent.output_validator
    def _no_stray_script(
        ctx: RunContext[RunDeps], output: str | DeferredToolRequests
    ) -> str | DeferredToolRequests:
        if not isinstance(output, str):
            return output
        if leaks_instructions(output, prompt):
            return REFUSAL
        if ctx.retry < ctx.max_retries and announces_instead_of_acting(output, ctx.messages):
            raise ModelRetry(
                "Do not announce a lookup: call the tool now and answer from its result."
            )
        stray = stray_chars(output, ctx.messages)
        if not stray:
            return output
        if ctx.retry >= ctx.max_retries:
            return scrub(output, ctx.messages)
        raise ModelRetry(retry_hint(stray, ctx.messages))

    return agent

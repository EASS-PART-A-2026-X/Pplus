"""The Pydantic AI agent: local model, MCP tools, approval for every non-read-only tool."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx2
from pydantic_ai import Agent, DeferredToolRequests, RunContext
from pydantic_ai.mcp import CallToolFunc, MCPToolset, ToolResult
from pydantic_ai.models import Model
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.ollama import OllamaProvider
from pydantic_ai.settings import ModelSettings
from pydantic_ai.tools import ToolDefinition

from app.context import EXEC_CTX, ExecHeaders
from app.schemas import PageContext
from app.settings import Settings

PROMPTS_DIR = Path(__file__).parent / "prompts"


@dataclass
class RunDeps:
    exec_by_call: dict[str, ExecHeaders] = field(default_factory=dict)
    page: PageContext | None = None


async def _set_exec_ctx(
    ctx: RunContext[RunDeps], call_tool: CallToolFunc, name: str, args: dict[str, Any]
) -> ToolResult:
    """Bind this call's execution headers for the duration of the MCP request."""
    headers = ctx.deps.exec_by_call.get(ctx.tool_call_id or "")
    if headers is None:
        return await call_tool(name, args)
    reset = EXEC_CTX.set(headers)
    try:
        return await call_tool(name, args)
    finally:
        EXEC_CTX.reset(reset)


def build_mcp(settings: Settings, http: httpx2.AsyncClient) -> MCPToolset[RunDeps]:
    """A fresh MCP toolset for one run; only the HTTP connection pool is shared."""
    return MCPToolset(settings.mcp_url, http_client=http, process_tool_call=_set_exec_ctx)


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


def build_agent(
    settings: Settings, mcp: MCPToolset[RunDeps], model: Model | None = None
) -> Agent[RunDeps, str | DeferredToolRequests]:
    """Build the agent. Tests inject `model`; otherwise the local Ollama model is used."""
    if model is None:
        model = OpenAIChatModel(
            settings.chat_model,
            provider=OllamaProvider(base_url=f"{settings.ollama_url}/v1"),
            settings=ModelSettings(extra_body={"think": settings.chat_think}),
        )
    prompt = (PROMPTS_DIR / f"{settings.prompt_version}.md").read_text(encoding="utf-8")
    agent: Agent[RunDeps, str | DeferredToolRequests] = Agent(
        model,
        deps_type=RunDeps,
        output_type=[str, DeferredToolRequests],
        instructions=prompt,
        toolsets=[mcp.approval_required(_needs_approval)],
    )
    agent.instructions(_page_instruction)
    return agent

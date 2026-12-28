"""Per-call execution context: who the call is for and which write it executes.

`TOKEN` is set once per run (the run's own task tree inherits it). `EXEC_CTX` is set around a
single tool call. Both are read by the httpx request hook on the MCP client, so concurrent calls
never see each other's values.
"""

from __future__ import annotations

import json
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

from app.telemetry import TRACEPARENT_HEADER, get_traceparent


class _HasHeaders(Protocol):
    @property
    def headers(self) -> _MutableHeaders: ...


class _MutableHeaders(Protocol):
    def __setitem__(self, key: str, value: str) -> None: ...


@dataclass(frozen=True)
class ExecHeaders:
    conversation_id: UUID
    tool_call_id: str
    bound_versions: dict[str, int]


EXEC_CTX: ContextVar[ExecHeaders | None] = ContextVar("exec_ctx", default=None)
TOKEN: ContextVar[str | None] = ContextVar("token", default=None)


async def add_headers(request: _HasHeaders) -> None:
    """httpx request event hook: bearer token plus, inside a write call, the exec headers."""
    token = TOKEN.get()
    if token is not None:
        request.headers["Authorization"] = f"Bearer {token}"
    ctx = EXEC_CTX.get()
    if ctx is not None:
        request.headers["X-Assistant-Conversation-Id"] = str(ctx.conversation_id)
        request.headers["X-Assistant-Tool-Call-Id"] = ctx.tool_call_id
        request.headers["X-Assistant-Bound-Versions"] = json.dumps(
            ctx.bound_versions, separators=(",", ":"), sort_keys=True
        )
    traceparent = get_traceparent()
    if traceparent:
        request.headers[TRACEPARENT_HEADER] = traceparent

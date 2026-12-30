"""Backend REST client used by every tool: bearer token, execution context, idempotency keys."""

from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Final
from uuid import UUID, uuid5

import httpx
from fastmcp.server.dependencies import get_http_headers

from app.settings import get_settings
from app.telemetry import TRACEPARENT_HEADER, get_traceparent, parse_traceparent

ASSISTANT_NS: Final = UUID("6f1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b")
_TIMEOUT_SECONDS: Final = 30.0


@dataclass(frozen=True)
class ExecContext:
    conversation_id: UUID
    tool_call_id: str
    bound_versions: dict[str, int]


def idem_key(ctx: ExecContext, step: int) -> UUID:
    """Deterministic key: a retried tool call replays instead of writing twice."""
    return uuid5(ASSISTANT_NS, f"{ctx.conversation_id}:{ctx.tool_call_id}:{step}")


class BackendError(Exception):
    def __init__(self, status: int, code: str, message_he: str, message_en: str) -> None:
        super().__init__(f"{status} {code}: {message_en}")
        self.status = status
        self.code = code
        self.message_he = message_he
        self.message_en = message_en


def _error_from(response: httpx.Response) -> BackendError:
    status = response.status_code
    try:
        body = response.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        body = {}
    code = str(body.get("code") or f"http.{status}")
    message_en = str(body.get("message_en") or body.get("title") or response.reason_phrase)
    message_he = str(body.get("message_he") or message_en)
    return BackendError(status, code, message_he, message_en)


class BackendClient:
    def __init__(
        self,
        http: httpx.AsyncClient,
        token: str,
        ctx: ExecContext | None,
        *,
        traceparent: str | None = None,
    ) -> None:
        self.http = http
        self.token = token
        self.ctx = ctx
        self.traceparent = traceparent

    async def _send(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        body: Any = None,
        step: int | None = None,
    ) -> Any:
        headers = {"Authorization": f"Bearer {self.token}"}
        traceparent = self.traceparent or get_traceparent()
        if traceparent:
            headers[TRACEPARENT_HEADER] = traceparent
        if step is not None:
            if self.ctx is None:
                msg = "a mutating backend call needs an execution context"
                raise RuntimeError(msg)
            headers["Idempotency-Key"] = str(idem_key(self.ctx, step))
        response = await self.http.request(method, path, params=params, json=body, headers=headers)
        if not response.is_success:
            raise _error_from(response)
        return response.json() if response.content else None

    async def get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        return await self._send("GET", path, params=params)

    async def post(self, path: str, body: Any, *, step: int) -> Any:
        return await self._send("POST", path, body=body, step=step)

    async def patch(self, path: str, body: Any, *, step: int) -> Any:
        return await self._send("PATCH", path, body=body, step=step)

    async def put(self, path: str, body: Any, *, step: int) -> Any:
        return await self._send("PUT", path, body=body, step=step)

    async def delete(self, path: str, *, step: int) -> Any:
        """Only for reversible un-assignments (a truck off a dock); never for master data."""
        return await self._send("DELETE", path, step=step)


@lru_cache
def _shared_http() -> httpx.AsyncClient:
    """One pooled client; tokens and contexts are per BackendClient, so nothing is shared."""
    return httpx.AsyncClient(base_url=get_settings().backend_url, timeout=_TIMEOUT_SECONDS)


def _parse_context(headers: dict[str, str]) -> ExecContext | None:
    conversation = headers.get("x-assistant-conversation-id")
    tool_call = headers.get("x-assistant-tool-call-id")
    if not conversation or not tool_call:
        return None
    try:
        bound = json.loads(headers.get("x-assistant-bound-versions") or "{}")
        if not isinstance(bound, dict):
            raise TypeError  # noqa: TRY301
        versions = {str(k): int(v) for k, v in bound.items()}
        return ExecContext(UUID(conversation), tool_call, versions)
    except (ValueError, TypeError) as exc:
        msg = "invalid X-Assistant-Conversation-Id / X-Assistant-Bound-Versions header"
        raise ValueError(msg) from exc


def client_from_request() -> BackendClient:
    # fastmcp drops `authorization` unless include_all=True.
    headers = get_http_headers(include_all=True)
    scheme, _, token = headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        msg = "missing bearer token"
        raise PermissionError(msg)
    parsed = parse_traceparent(headers.get(TRACEPARENT_HEADER))
    traceparent = parsed.traceparent if parsed is not None else get_traceparent()
    return BackendClient(_shared_http(), token, _parse_context(headers), traceparent=traceparent)

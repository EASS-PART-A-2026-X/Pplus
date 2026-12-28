"""Typed client for the separate `ai-service`: SSE streaming, retries and a circuit breaker.

A turn is one POST whose response is a server-sent-event stream (`event:`/`data:` frames, one
JSON model per frame). Transport failures and 5xx responses count against the breaker; an
`error` event from the service does not (the service is up and answered). Success is recorded
as soon as a terminal event (`approval_required`, `done`, `error`) is parsed, before it is
yielded. The httpx read timeout (`ai_service_timeout_seconds`) applies to each read, not to the
whole turn, so a model that is still loading its weights is waited for, not failed; the overall
turn budget is enforced by the caller (the assistant service).
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import aclosing
from typing import Any, Final

import httpx
import structlog
from pydantic import BaseModel, TypeAdapter, ValidationError

from app.ai_client.breaker import CircuitBreaker
from app.ai_client.schemas import (
    AiEvent,
    ApprovalRequired,
    ChatRequest,
    Done,
    ErrorEvent,
    ResumeRequest,
)
from app.platform.errors import ServiceUnavailable
from app.platform.telemetry import TRACEPARENT_HEADER, get_traceparent

log = structlog.get_logger()

SECRET_HEADER: Final = "X-Service-Secret"  # noqa: S105  # a header name, not a secret
_EVENT_ADAPTER: Final[TypeAdapter[Any]] = TypeAdapter(AiEvent)
_CONNECT_TIMEOUT_S: Final = 5
_HEALTH_TIMEOUT_S: Final = 1.5
# Every turn ends with one of these; a stream that stops earlier was cut off.
_TERMINAL: Final = (ApprovalRequired, Done, ErrorEvent)


class _ProtocolError(Exception):
    """The stream did not follow the SSE/event contract (or the service answered 5xx)."""


class _Rejected(Exception):  # noqa: N818
    """The ai-service refused our request (4xx): a bug on our side, not an outage."""


def _unavailable() -> ServiceUnavailable:
    return ServiceUnavailable("assistant.unavailable", check="ai_service")


async def _frames(lines: AsyncIterator[str]) -> AsyncIterator[str]:
    """The `data` payload of each SSE frame (comments and other fields are ignored)."""
    data: list[str] = []
    async for line in lines:
        if line == "":
            if data:
                yield "\n".join(data)
                data = []
        elif line.startswith("data:"):
            data.append(line[5:].removeprefix(" "))
    if data:
        yield "\n".join(data)


class AiServiceClient:
    def __init__(
        self,
        base_url: str,
        secret: str,
        timeout_seconds: int,
        *,
        breaker: CircuitBreaker | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.read_timeout = timeout_seconds
        self.health_timeout = _HEALTH_TIMEOUT_S
        self.breaker = breaker or CircuitBreaker()
        self._headers = {SECRET_HEADER: secret} if secret else {}
        self._http = httpx.AsyncClient(
            base_url=base_url.rstrip("/"),
            timeout=httpx.Timeout(timeout_seconds, connect=_CONNECT_TIMEOUT_S),
            transport=transport,
            trust_env=False,
        )

    async def aclose(self) -> None:
        await self._http.aclose()

    async def chat(self, req: ChatRequest) -> AsyncGenerator[AiEvent]:
        """Stream a turn; one retry on a failed connect (the request never reached the service)."""
        retry_on = (httpx.ConnectError, httpx.ConnectTimeout)
        async with aclosing(self._stream("/v1/chat", req, retry_on)) as events:
            async for event in events:
                yield event

    async def resume(self, req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        """Stream the continuation after decisions; never retried on a timeout (writes may run)."""
        async with aclosing(self._stream("/v1/chat/resume", req, (httpx.ConnectError,))) as events:
            async for event in events:
                yield event

    async def health(self) -> bool:
        """Liveness of the service; never raises and never touches the breaker."""
        try:
            async with asyncio.timeout(self.health_timeout):
                r = await self._http.get("/health", timeout=self.health_timeout)
        except (httpx.HTTPError, TimeoutError, RuntimeError):
            return False
        return r.status_code == httpx.codes.OK

    async def _stream(
        self, path: str, req: BaseModel, retry_on: tuple[type[httpx.TransportError], ...]
    ) -> AsyncGenerator[AiEvent]:
        permit = self.breaker.acquire()
        if permit is None:
            raise _unavailable()
        resolved = False  # the breaker has had its verdict for this call
        yielded = False
        try:
            for attempt in (1, 2):
                try:
                    async with aclosing(self._once(path, req)) as events:
                        async for event in events:
                            yielded = True
                            if isinstance(event, _TERMINAL):
                                # The service answered: record it before the caller can stop.
                                self.breaker.record_success(permit)
                                resolved = True
                            yield event
                except retry_on as exc:
                    if attempt == 1 and not yielded:
                        log.warning("ai_service_retry", path=path, error=type(exc).__name__)
                        continue
                    raise
                return
        except _Rejected as exc:
            raise _unavailable() from exc
        except (httpx.HTTPError, _ProtocolError) as exc:
            if not resolved:
                self.breaker.record_failure(permit)
                resolved = True
            log.warning("ai_service_failed", path=path, error=type(exc).__name__)
            raise _unavailable() from exc
        finally:
            if not resolved:
                self.breaker.release_probe(permit)

    async def _once(self, path: str, req: BaseModel) -> AsyncGenerator[AiEvent]:
        body = req.model_dump(mode="json")
        headers = dict(self._headers)
        traceparent = get_traceparent()
        if traceparent:
            headers[TRACEPARENT_HEADER] = traceparent
        async with self._http.stream("POST", path, json=body, headers=headers) as response:
            if response.status_code >= httpx.codes.INTERNAL_SERVER_ERROR:
                msg = f"ai-service answered {response.status_code}"
                raise _ProtocolError(msg)
            if response.status_code != httpx.codes.OK:
                # Our own request was refused (bad secret, schema drift): a bug, not an outage.
                log.error("ai_service_rejected", path=path, status=response.status_code)
                raise _Rejected
            async for data in _frames(response.aiter_lines()):
                try:
                    event: AiEvent = _EVENT_ADAPTER.validate_json(data)
                except ValidationError as exc:
                    msg = "unparseable event"
                    raise _ProtocolError(msg) from exc
                yield event
                if isinstance(event, _TERMINAL):
                    return  # the turn is over; anything after it is ignored
            msg = "stream ended without a terminal event"
            raise _ProtocolError(msg)

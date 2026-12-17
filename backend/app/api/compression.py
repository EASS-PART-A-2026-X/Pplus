"""Gzip that leaves server-sent-event streams alone (they must reach the client unbuffered)."""

from __future__ import annotations

from typing import TYPE_CHECKING

from starlette.datastructures import Headers
from starlette.middleware.gzip import GZipMiddleware

if TYPE_CHECKING:
    from starlette.types import Receive, Scope, Send


class SseAwareGZipMiddleware(GZipMiddleware):
    """`GZipMiddleware` that is bypassed when the request accepts `text/event-stream`.

    Wrapping GZipMiddleware from outside cannot work: its responder is installed before
    `http.response.start`, so the decision has to be made from the request, here.
    """

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and "text/event-stream" in Headers(scope=scope).get(
            "accept", ""
        ):
            await self.app(scope, receive, send)
            return
        await super().__call__(scope, receive, send)

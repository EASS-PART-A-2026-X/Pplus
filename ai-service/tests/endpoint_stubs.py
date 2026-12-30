"""A stub Ollama `/api/tags` server for the probe tests."""

from __future__ import annotations

import httpx2

TAGS_DIGEST = "ab12cd34ef56" + "0" * 52
PIN = "ab12cd34ef56"


def ollama_transport(digest: str | None, model: str = "qwen3:14b") -> httpx2.MockTransport:
    """Answers `/api/tags` with `model` at `digest`; `None` refuses the connection."""

    def handler(request: httpx2.Request) -> httpx2.Response:
        if digest is None:
            raise httpx2.ConnectError("refused", request=request)
        if request.url.path == "/api/tags":
            return httpx2.Response(
                200, json={"models": [{"name": model, "model": model, "digest": digest}]}
            )
        return httpx2.Response(404)

    return httpx2.MockTransport(handler)

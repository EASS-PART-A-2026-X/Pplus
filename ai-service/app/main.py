"""FastAPI application factory."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated, Any

import httpx2
from fastapi import Depends, FastAPI, HTTPException, Request
from pydantic import ValidationError
from pydantic_ai.messages import ModelMessagesTypeAdapter
from pydantic_ai.models import Model
from sse_starlette import EventSourceResponse, ServerSentEvent

from app.agent import build_ollama_model
from app.auth import require_secret
from app.runner import Event, Services, apply_runtime_env, resume_turn, run_turn
from app.schemas import ChatRequest, ResumeRequest
from app.scripted_model import build_scripted_model
from app.settings import Settings


def _sse(events: AsyncIterator[Event]) -> EventSourceResponse:
    async def gen() -> AsyncIterator[ServerSentEvent]:
        async for event in events:
            yield ServerSentEvent(data=event.model_dump_json(), event=event.type)

    return EventSourceResponse(gen())


def _check_history(history: list[dict[str, Any]]) -> None:
    """Reject an unreadable stored history before the stream starts (422, not an error event)."""
    try:
        ModelMessagesTypeAdapter.validate_python(history)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail="invalid history") from exc


def get_services(request: Request) -> Services:
    services: Services = request.app.state.services
    return services


def create_app(
    settings: Settings | None = None,
    *,
    mcp_transport: httpx2.AsyncBaseTransport | None = None,
    preview_transport: httpx2.AsyncBaseTransport | None = None,
    model: Model | None = None,
) -> FastAPI:
    """Build the app. The transports and `model` are test seams; production uses the defaults."""
    apply_runtime_env()
    cfg = settings if settings is not None else Settings()
    # One long-lived transport (connection pool) shared by all MCP runs; closed at shutdown.
    own_transport = mcp_transport is None
    shared = mcp_transport if mcp_transport is not None else httpx2.AsyncHTTPTransport()
    openai_client = None
    if model is None and cfg.ai_mode == "test":
        model = build_scripted_model()
    elif model is None:
        model, openai_client = build_ollama_model(cfg)
    preview_client = httpx2.AsyncClient(
        transport=preview_transport,
        timeout=httpx2.Timeout(float(cfg.turn_timeout_seconds)),
        trust_env=False,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        try:
            yield
        finally:
            await preview_client.aclose()
            if openai_client is not None:
                await openai_client.close()
            if own_transport:
                await shared.aclose()

    app = FastAPI(title="Pplus ai-service", version="0.1.0", lifespan=lifespan)
    app.state.settings = cfg
    app.state.services = Services(
        settings=cfg, mcp_transport=shared, preview_client=preview_client, model=model
    )

    @app.get("/health")
    async def health(request: Request) -> dict[str, str]:
        s: Settings = request.app.state.settings
        return {"status": "ok", "mode": s.ai_mode, "model": s.chat_model}

    @app.post("/v1/chat", dependencies=[Depends(require_secret)])
    async def chat(
        body: ChatRequest, services: Annotated[Services, Depends(get_services)]
    ) -> EventSourceResponse:
        _check_history(body.history)
        return _sse(run_turn(body, services))

    @app.post("/v1/chat/resume", dependencies=[Depends(require_secret)])
    async def chat_resume(
        body: ResumeRequest, services: Annotated[Services, Depends(get_services)]
    ) -> EventSourceResponse:
        _check_history(body.history)
        return _sse(resume_turn(body, services))

    return app

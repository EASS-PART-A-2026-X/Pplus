"""FastAPI application factory."""

from __future__ import annotations

from typing import NoReturn

from fastapi import Depends, FastAPI, HTTPException, Request, status

from app.auth import require_secret
from app.schemas import ChatRequest, ResumeRequest
from app.settings import Settings


def _not_implemented() -> NoReturn:
    raise HTTPException(status.HTTP_501_NOT_IMPLEMENTED, detail="not implemented")


def create_app(settings: Settings | None = None) -> FastAPI:
    app = FastAPI(title="Pplus ai-service", version="0.1.0")
    app.state.settings = settings if settings is not None else Settings()

    @app.get("/health")
    async def health(request: Request) -> dict[str, str]:
        s: Settings = request.app.state.settings
        return {"status": "ok", "mode": s.ai_mode, "model": s.chat_model}

    # Stubs: the streaming agent arrives in a later EX3 task.
    @app.post("/v1/chat", dependencies=[Depends(require_secret)])
    async def chat(body: ChatRequest) -> None:  # noqa: ARG001
        _not_implemented()

    @app.post("/v1/chat/resume", dependencies=[Depends(require_secret)])
    async def chat_resume(body: ResumeRequest) -> None:  # noqa: ARG001
        _not_implemented()

    return app

"""FastAPI application factory."""

from __future__ import annotations

import asyncio
import hmac
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from typing import Annotated, Any
from urllib.parse import urlsplit

import httpx2
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from pydantic import ValidationError
from pydantic_ai.messages import ModelMessagesTypeAdapter
from pydantic_ai.models import Model
from sse_starlette import EventSourceResponse, ServerSentEvent

from app import metrics
from app.admission import Admission, ModelEndpoint
from app.agent import build_ollama_model
from app.auth import require_secret
from app.endpoint_health import Prober
from app.runner import Event, Services, apply_runtime_env, resume_turn, run_turn
from app.schemas import ChatRequest, ResumeRequest
from app.scripted_model import build_scripted_model
from app.settings import Settings
from app.telemetry import TraceContextMiddleware, init_telemetry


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


def _endpoint_health(adm: Admission, ep: ModelEndpoint) -> dict[str, Any]:
    """One endpoint for `/health`: host only (no path or credentials), state and load."""
    reason = "digest mismatch" if ep.digest_ok is False else ep.detail
    return {
        "name": ep.name,
        "host": None if ep.url is None else urlsplit(ep.url).netloc.rpartition("@")[2],
        "usable": adm.is_usable(ep),
        "reason": reason or None,
        "digest": ep.digest,
        "digest_ok": ep.digest_ok,
        "in_flight": ep.in_flight,
        "slots": ep.slots,
    }


def _build_endpoints(
    cfg: Settings, model: Model | None
) -> tuple[Model, list[ModelEndpoint], list[Any]]:
    """The model endpoints of this process (and the OpenAI clients to close at shutdown)."""
    slots = cfg.model_slots_per_endpoint
    if model is not None:  # a test seam: one endpoint, nothing to probe
        return model, [ModelEndpoint("ep0", model, slots=slots)], []
    if cfg.ai_mode == "test":
        scripted = build_scripted_model(cfg.scripted_delay_ms)
        return scripted, [ModelEndpoint("ep0", scripted, slots=slots)], []
    endpoints: list[ModelEndpoint] = []
    clients: list[Any] = []
    for index, url in enumerate(cfg.model_endpoint_urls):
        built, client = build_ollama_model(cfg, url)
        clients.append(client)
        endpoints.append(ModelEndpoint(f"ep{index}", built, slots=slots, url=url))
    return endpoints[0].model, endpoints, clients


def get_services(request: Request) -> Services:
    services: Services = request.app.state.services
    return services


def _prepare_runtime(settings: Settings | None) -> Settings:
    apply_runtime_env()
    cfg = settings if settings is not None else Settings()
    init_telemetry(cfg)
    return cfg


def create_app(
    settings: Settings | None = None,
    *,
    mcp_transport: httpx2.AsyncBaseTransport | None = None,
    preview_transport: httpx2.AsyncBaseTransport | None = None,
    ollama_transport: httpx2.AsyncBaseTransport | None = None,
    model: Model | None = None,
) -> FastAPI:
    """Build the app. The transports and `model` are test seams; production uses the defaults."""
    cfg = _prepare_runtime(settings)
    # One long-lived transport (connection pool) shared by all MCP runs; closed at shutdown.
    own_transport = mcp_transport is None
    shared = mcp_transport if mcp_transport is not None else httpx2.AsyncHTTPTransport()
    model, endpoints, openai_clients = _build_endpoints(cfg, model)
    metrics.REMOTE_MODEL_ALLOWED.set(1 if cfg.allow_remote_model else 0)
    admission = Admission(
        endpoints,
        queue_max=cfg.queue_max_length,
        max_wait=float(cfg.queue_max_wait_seconds),
        pinned=bool(cfg.model_digest) and cfg.ai_mode == "real",
    )
    probe_client = httpx2.AsyncClient(transport=ollama_transport, trust_env=False)
    prober = Prober(
        admission,
        probe_client,
        model=cfg.chat_model,
        pin=cfg.model_digest,
        interval=cfg.endpoint_probe_seconds,
    )
    preview_client = httpx2.AsyncClient(
        transport=preview_transport,
        timeout=httpx2.Timeout(float(cfg.turn_timeout_seconds)),
        trust_env=False,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        loop_task: asyncio.Task[None] | None = None
        if any(ep.url for ep in endpoints):
            await prober.probe_all()  # health and digest are known before the first turn
            if cfg.endpoint_probe_seconds:
                loop_task = asyncio.create_task(prober.run(cfg.endpoint_probe_seconds))
        try:
            yield
        finally:
            if loop_task is not None:
                loop_task.cancel()
                with suppress(asyncio.CancelledError):
                    await loop_task
            await probe_client.aclose()
            await preview_client.aclose()
            for openai_client in openai_clients:
                await openai_client.close()
            if own_transport:
                await shared.aclose()

    app = FastAPI(title="Pplus ai-service", version="0.1.0", lifespan=lifespan)
    app.add_middleware(TraceContextMiddleware)
    app.state.settings = cfg
    app.state.services = Services(
        settings=cfg,
        mcp_transport=shared,
        preview_client=preview_client,
        model=model,
        admission=admission,
    )

    @app.get("/health")
    async def health(request: Request) -> dict[str, Any]:
        """Always 200 while serving; `status` is `degraded` when a model endpoint is unusable."""
        s: Settings = request.app.state.settings
        adm: Admission = request.app.state.services.admission
        return {
            "status": "ok" if all(adm.is_usable(ep) for ep in adm.endpoints) else "degraded",
            "mode": s.ai_mode,
            "model": s.chat_model,
            "prompt_version": s.prompt_version,
            "model_digest_pinned": bool(s.model_digest) and s.ai_mode == "real",
            "remote_model_allowed": s.allow_remote_model,
            "endpoints": [_endpoint_health(adm, ep) for ep in adm.endpoints],
            "queue": {"depth": adm.depth, "max": adm.queue_max},
        }

    @app.get("/metrics", include_in_schema=False)
    async def prometheus(request: Request) -> Response:
        """Prometheus exposition. Needs `Authorization: Bearer $METRICS_TOKEN`; 404 when unset."""
        expected = request.app.state.settings.metrics_token.get_secret_value()
        if not expected:
            raise HTTPException(status_code=404)
        scheme, _, given = request.headers.get("authorization", "").partition(" ")
        if scheme.lower() != "bearer" or not hmac.compare_digest(given.encode(), expected.encode()):
            raise HTTPException(status_code=401, headers={"WWW-Authenticate": "Bearer"})
        return Response(metrics.render(), media_type="text/plain; version=0.0.4; charset=utf-8")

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

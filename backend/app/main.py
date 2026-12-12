from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from sqlalchemy.ext.asyncio import async_sessionmaker

import app.modules.registry as _model_registry  # noqa: F401  # registers every model
from app.ai_client.client import AiServiceClient
from app.ai_client.receipt_scan import OllamaReceiptScanner
from app.api.errors import install_error_handlers
from app.api.middleware import (
    REQUEST_ID_HEADER,
    RequestIdMiddleware,
    RequestLoggingMiddleware,
    UnhandledErrorMiddleware,
)
from app.api.v1.docs import TAGS_METADATA, strip_json_problem_media
from app.api.v1.router import api_router
from app.platform.db import make_engine
from app.platform.logging import configure_logging
from app.platform.settings import Settings, get_settings
from app.platform.version import app_version


@asynccontextmanager
async def _lifespan(app: FastAPI) -> AsyncIterator[None]:
    yield
    await app.state.ai_client.aclose()
    await app.state.engine.dispose()


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings)

    app = FastAPI(
        title="Pplus EX1 API",
        version=app_version(),
        lifespan=_lifespan,
        openapi_url="/api/v1/openapi.json",
        docs_url="/api/v1/docs",
        redoc_url=None,
        openapi_tags=TAGS_METADATA,
    )
    app.state.settings = settings
    # Creating the engine opens no connection; the pool connects on first use (as pplus_app).
    app.state.engine = make_engine(
        settings.database_url.get_secret_value(),
        settings.db_pool_size,
        settings.db_max_overflow,
        settings.db_pool_recycle_seconds,
    )
    app.state.sessions = async_sessionmaker(app.state.engine, expire_on_commit=False)
    # A local vision model; tests replace `app.state.receipt_scanner` with a fake (no AI calls).
    app.state.receipt_scanner = OllamaReceiptScanner(
        settings.scan_ollama_url, settings.scan_model, settings.scan_timeout_seconds
    )
    # One client (and one circuit breaker) per process; tests replace it with a stub transport.
    app.state.ai_client = AiServiceClient(
        settings.ai_service_url,
        settings.ai_service_secret.get_secret_value(),
        settings.ai_service_timeout_seconds,
    )

    # Compress JSON bodies (item/move pages are large and repetitive); tiny responses skip it.
    app.add_middleware(GZipMiddleware, minimum_size=1024)
    # Innermost (added first): unexpected errors become a problem+json 500 inside the CORS layer.
    app.add_middleware(UnhandledErrorMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[
            REQUEST_ID_HEADER,
            "Idempotency-Replayed",
            "X-Total-Count",
            "Location",
        ],
    )
    # Outside CORS and the catch-all so it logs the final status (incl. 500) and CORS preflights.
    app.add_middleware(RequestLoggingMiddleware)
    # Added last so it is the outermost middleware: every response carries X-Request-Id.
    app.add_middleware(RequestIdMiddleware)

    install_error_handlers(app)
    app.include_router(api_router)
    _generate_openapi = app.openapi

    def _openapi() -> dict[str, Any]:
        if app.openapi_schema is None:
            strip_json_problem_media(_generate_openapi())
        return _generate_openapi()

    app.openapi = _openapi  # type: ignore[method-assign]  # documented FastAPI customisation
    return app


app = create_app()

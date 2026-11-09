from __future__ import annotations

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.api.v1.docs import problems
from app.platform.errors import ServiceUnavailable
from app.platform.readiness import check_ready, expected_head
from app.platform.version import app_version

router = APIRouter(tags=["platform"])


class HealthResponse(BaseModel):
    status: str = Field(description="Always 'ok' when the process is serving requests.")
    version: str = Field(description="Git SHA when built in CI, otherwise the package version.")


@router.get(
    "/health",
    response_model=HealthResponse,
    summary="Liveness probe",
    description="Returns 200 while the process is up. Does not touch the database.",
)
async def health() -> HealthResponse:
    return HealthResponse(status="ok", version=app_version())


@router.get(
    "/healthz",
    response_model=HealthResponse,
    summary="Liveness probe (alias)",
    description="Alias of /health.",
)
async def healthz() -> HealthResponse:
    return await health()


class ReadyResponse(BaseModel):
    status: str = Field(description="Always 'ready' on a 200.")


@router.get(
    "/readyz",
    response_model=ReadyResponse,
    summary="Readiness probe",
    description=(
        "200 only when the database answers SELECT 1 and alembic_version equals the "
        "migration head bundled with this build; otherwise 503 `not_ready` naming the check."
    ),
    responses=problems(503),
)
async def readyz(request: Request) -> ReadyResponse:
    failing = await check_ready(request.app.state.engine, expected_head())
    if failing:
        raise ServiceUnavailable("not_ready", check=failing[0])
    return ReadyResponse(status="ready")

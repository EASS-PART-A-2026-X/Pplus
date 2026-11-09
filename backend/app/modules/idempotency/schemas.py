from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class PurgeOut(BaseModel):
    """`POST /admin/idempotency/purge`: how many expired idempotency rows were deleted."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    deleted: int = Field(ge=0, description="Rows older than IDEMPOTENCY_TTL_HOURS removed.")

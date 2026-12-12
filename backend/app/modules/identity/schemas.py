from __future__ import annotations

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

Role = Literal["owner", "admin"]


@dataclass(frozen=True)
class Principal:
    """Who is calling (spec §6.7). EX1 resolves it from settings (AUTH_MODE=dev)."""

    user_id: UUID
    tenant_id: UUID
    role: Role
    # `assistant`: the call carries a delegation token (EX3); `conversation_id` names its chat.
    via: Literal["user", "assistant"] = "user"
    conversation_id: UUID | None = None


@dataclass(frozen=True)
class Actor:
    """Who performs a mutation and in which request (D8); passed to every mutating service."""

    principal: Principal
    request_id: UUID | None


class UserSeed(BaseModel):
    """A user as declared in `app/seed/data/tenant.yaml` (natural key: tenant + email)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    email: str = Field(min_length=3, pattern=r"^[^@\s]+@[^@\s]+$")
    display_name: str = Field(min_length=1)
    role: Role


class MeTenant(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    slug: str
    name_he: str


class MeOut(BaseModel):
    """`GET /me`: who is calling, in which business (backlog UX1, phase B1)."""

    model_config = ConfigDict(extra="forbid")

    id: UUID
    email: str
    display_name: str
    role: Role
    tenant: MeTenant

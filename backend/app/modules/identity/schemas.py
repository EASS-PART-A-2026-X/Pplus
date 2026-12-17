from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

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


class LoginIn(BaseModel):
    """`POST /auth/login` body (B2)."""

    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "examples": [
                {"email": "admin@pplus.local", "password": "correct horse battery staple"},
                {
                    "email": "admin@pplus.local",
                    "password": "correct horse battery staple",
                    "tenant_slug": "pplus",
                },
            ]
        },
    )

    email: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=254)]
    # Never stripped or trimmed: the password is exactly what was typed.
    password: str = Field(min_length=1, max_length=1024)
    tenant_slug: str | None = Field(
        default=None,
        max_length=100,
        description="The business to sign in to; omitted: the deployment's default tenant.",
    )


class AuthOut(BaseModel):
    """`POST /auth/login` and `GET /auth/me`: the user and the session's CSRF token.

    `csrf_token` goes into the `X-CSRF-Token` header of every mutating request made with the
    session cookie. It is null with `AUTH_MODE=dev`, which has no session and no CSRF check.
    """

    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "examples": [
                {
                    "user": {
                        "id": "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
                        "email": "admin@pplus.local",
                        "display_name": "Admin",
                        "role": "owner",
                        "tenant": {
                            "id": "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c",
                            "slug": "pplus",
                            "name_he": "Pplus",
                        },
                    },
                    "csrf_token": "q3Zk0nXw1v8m2c1Jt9bYhQ5uY2m1wVd7sB4e6nH8aLk",
                }
            ]
        },
    )

    user: MeOut
    csrf_token: str | None

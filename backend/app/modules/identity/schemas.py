from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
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


class AuthUser(MeOut):
    """The user as `/auth/login` and `/auth/me` show them: `GET /me` plus the TOTP flag."""

    totp_enabled: bool = Field(
        default=False, description="Whether the user has two-step verification turned on."
    )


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

    user: AuthUser
    csrf_token: str | None
    mfa_required: bool = Field(
        default=False,
        description=(
            "True while the session still owes the second factor: only `POST /auth/totp`,"
            " `POST /auth/recovery`, `POST /auth/logout` and `GET /auth/me` accept it; every"
            " other route answers `401 auth.mfa_required`."
        ),
    )


Password = Annotated[str, StringConstraints(min_length=12, max_length=1024)]


class TotpCodeIn(BaseModel):
    """`POST /auth/totp` and `POST /auth/totp/confirm`: the 6-digit code of the app."""

    model_config = ConfigDict(extra="forbid", json_schema_extra={"examples": [{"code": "123456"}]})

    code: Annotated[str, StringConstraints(strip_whitespace=True, min_length=6, max_length=6)]


class RecoveryCodeIn(BaseModel):
    """`POST /auth/recovery`: one of the 10 single-use recovery codes."""

    model_config = ConfigDict(
        extra="forbid", json_schema_extra={"examples": [{"code": "ABCDE-FGH23"}]}
    )

    code: Annotated[str, StringConstraints(strip_whitespace=True, min_length=6, max_length=40)]


class TotpEnrollOut(BaseModel):
    """`POST /auth/totp/enroll`: the pending secret and the URI an authenticator app scans."""

    model_config = ConfigDict(extra="forbid")

    secret: str = Field(description="Base32 secret, for manual entry.")
    otpauth_uri: str = Field(description="`otpauth://totp/...` provisioning URI (QR payload).")


class TotpConfirmOut(BaseModel):
    """`POST /auth/totp/confirm`: the recovery codes, shown this once."""

    model_config = ConfigDict(extra="forbid")

    recovery_codes: list[str] = Field(description="10 single-use codes; never shown again.")


class SessionOut(BaseModel):
    """One active login session of the calling user."""

    model_config = ConfigDict(extra="forbid")

    id: UUID
    created_at: datetime
    last_seen_at: datetime
    expires_at: datetime
    ip_address: str | None
    user_agent: str | None
    current: bool = Field(description="True for the session making this request.")


class UserOut(BaseModel):
    """A user of the tenant, as the Settings screen lists them."""

    model_config = ConfigDict(extra="forbid")

    id: UUID
    email: str
    full_name: str
    role: Role
    is_active: bool
    totp_enabled: bool
    created_at: datetime


class UserPatch(BaseModel):
    """`PATCH /users/{id}`: an omitted field is unchanged."""

    model_config = ConfigDict(
        extra="forbid", json_schema_extra={"examples": [{"role": "admin"}, {"is_active": False}]}
    )

    role: Role | None = None
    is_active: bool | None = None


class InvitationIn(BaseModel):
    """`POST /invitations`."""

    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={"examples": [{"email": "dana@pplus.local", "role": "owner"}]},
    )

    email: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=3, max_length=254, pattern=r"^[^@\s]+@[^@\s]+$"
        ),
    ]
    role: Role


class InvitationOut(BaseModel):
    """A created invitation; `invite_token` is shown only here."""

    model_config = ConfigDict(extra="forbid")

    id: UUID
    email: str
    role: Role
    expires_at: datetime
    invite_token: str = Field(
        description="`<tenant id>.<secret>`: send it to the invitee, who gives it to"
        " `POST /invitations/{token}/accept`. Returned once."
    )


class InvitationAcceptIn(BaseModel):
    """`POST /invitations/{token}/accept`."""

    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "examples": [{"full_name": "Dana Levi", "password": "correct horse battery staple"}]
        },
    )

    full_name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
    ]
    password: Password
    tenant_slug: str | None = Field(
        default=None,
        max_length=100,
        description="Only for a token without the `<tenant id>.` prefix.",
    )


class ResetLinkIn(BaseModel):
    """`POST /users/{id}/reset-link`."""

    model_config = ConfigDict(
        extra="forbid", json_schema_extra={"examples": [{"reset_totp": False}]}
    )

    reset_totp: bool = Field(
        default=False, description="Also turn two-step verification off and drop its codes."
    )


class ResetLinkOut(BaseModel):
    """An issued reset link; `reset_token` is shown only here."""

    model_config = ConfigDict(extra="forbid")

    user_id: UUID
    expires_at: datetime
    reset_token: str = Field(
        description="`<tenant id>.<secret>`, for `POST /auth/reset-password`. Returned once."
    )


class ResetPasswordIn(BaseModel):
    """`POST /auth/reset-password`."""

    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "examples": [
                {"token": "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c.q3Zk", "password": "x" * 12}
            ]
        },
    )

    token: str = Field(min_length=3, max_length=200)
    password: Password

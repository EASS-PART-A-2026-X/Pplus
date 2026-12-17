"""Login, logout and the current session (backlog B2, design §9).

Not keyed by `Idempotency-Key`: login and logout are safe to repeat (login makes one more
session, logout of a revoked session is a no-op), and no document is created.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse

from app.api.deps import (
    CSRF_COOKIE,
    SESSION_COOKIE,
    ActorDep,
    PrincipalDep,
    SessionsDep,
    SettingsDep,
    UowDep,
    get_principal,
    request_id_of,
)
from app.api.v1.docs import problems
from app.modules.identity.accounts import MfaService, UserService
from app.modules.identity.schemas import (
    AuthOut,
    LoginIn,
    RecoveryCodeIn,
    ResetPasswordIn,
    SessionOut,
    TotpCodeIn,
    TotpConfirmOut,
    TotpEnrollOut,
)
from app.modules.identity.sessions import ABSOLUTE_TTL, SessionService, parse_cookie_value
from app.platform.clock import utcnow
from app.platform.db import UnitOfWork
from app.platform.errors import Unauthorized, Unprocessable
from app.platform.ratelimit import require_rate_limit
from app.platform.settings import Settings

router = APIRouter(prefix="/auth", tags=["auth"])

# Spent before the password check and committed on its own: a failed login still counts.
_login_limit = require_rate_limit("auth.login", capacity_attr="rate_limit_auth_per_minute")


def _set_cookies(response: Response, settings: Settings, cookie: str, csrf: str) -> None:
    """The HttpOnly session cookie and the script-readable CSRF cookie (same lifetime)."""
    secure = settings.app_env == "production"
    max_age = int(ABSOLUTE_TTL.total_seconds())
    response.set_cookie(
        SESSION_COOKIE, cookie, max_age=max_age, httponly=True, secure=secure, samesite="lax"
    )
    response.set_cookie(
        CSRF_COOKIE, csrf, max_age=max_age, httponly=False, secure=secure, samesite="lax"
    )


def _clear_cookies(response: Response, settings: Settings) -> None:
    secure = settings.app_env == "production"
    response.delete_cookie(SESSION_COOKIE, httponly=True, secure=secure, samesite="lax")
    response.delete_cookie(CSRF_COOKIE, httponly=False, secure=secure, samesite="lax")


@router.post(
    "/login",
    response_model=AuthOut,
    status_code=200,
    summary="Sign in",
    dependencies=[Depends(_login_limit)],
    description=(
        "Checks the email and password (Argon2id) and starts a session: sets the `HttpOnly`"
        " `pplus_session` cookie and the readable `pplus_csrf` cookie, and returns the user and"
        " the CSRF token to send as `X-CSRF-Token` on every later `POST`, `PUT`, `PATCH` and"
        " `DELETE`. An unknown email, a wrong password and a deactivated user all answer the"
        " same `401 auth.invalid_credentials`. A session ends after 12 hours without use or"
        " 30 days after login. For a user with two-step verification the session is created"
        " pending (`mfa_required: true`) and only `POST /auth/totp`, `POST /auth/recovery`,"
        " `POST /auth/logout` and `GET /auth/me` accept it. Rate-limited per client address"
        " (`429 rate_limit.exceeded` with `Retry-After`)."
    ),
    responses=problems(401, 422, 429),
)
async def login(
    body: LoginIn, request: Request, sessions: SessionsDep, settings: SettingsDep
) -> Response:
    client = request.client
    created = await SessionService.login(
        sessions,
        body.tenant_slug or settings.dev_tenant_slug,
        body.email,
        body.password,
        utcnow(),
        ip_address=client.host if client else None,
        user_agent=request.headers.get("User-Agent"),
    )
    if created is None:
        raise Unauthorized("auth.invalid_credentials")
    out = AuthOut(user=created.me, csrf_token=created.csrf_token, mfa_required=created.mfa_required)
    response = JSONResponse(out.model_dump(mode="json"))
    _set_cookies(response, settings, created.cookie, created.csrf_token)
    return response


@router.post(
    "/logout",
    status_code=204,
    summary="Sign out",
    dependencies=[Depends(get_principal)],
    description=(
        "Revokes the current session and clears both cookies. Needs the `X-CSRF-Token` header"
        " like any other mutating request; without a live session it is `401`."
    ),
    responses=problems(401, 403),
)
async def logout(request: Request, sessions: SessionsDep, settings: SettingsDep) -> Response:
    parsed = parse_cookie_value(request.cookies.get(SESSION_COOKIE))
    if parsed is not None:
        tenant_id, token = parsed
        async with UnitOfWork(sessions, tenant_id) as uow:
            await SessionService.revoke(uow, token, utcnow())
    response = Response(status_code=204)
    _clear_cookies(response, settings)
    return response


@router.get(
    "/me",
    response_model=AuthOut,
    status_code=200,
    summary="Current session",
    description=(
        "The calling user and the CSRF token of their session: the one call the admin makes"
        " on start. With `AUTH_MODE=dev` it succeeds as the seed user and `csrf_token` is null."
        " `mfa_required: true` means the session still owes its second factor."
    ),
    responses=problems(401, 404),
)
async def auth_me(request: Request, principal: PrincipalDep, uow: UowDep) -> AuthOut:
    csrf: str | None = getattr(request.state, "csrf_token", None)
    return AuthOut(
        user=await SessionService.me(uow, principal.user_id),
        csrf_token=csrf,
        mfa_required=bool(getattr(request.state, "mfa_pending", False)),
    )


# --- two-step verification (B3) ------------------------------------------------------


@router.post(
    "/totp/enroll",
    response_model=TotpEnrollOut,
    status_code=200,
    summary="Start two-step enrolment",
    description=(
        "Makes a new base32 secret and the `otpauth://` URI for an authenticator app. The secret"
        " is pending until `POST /auth/totp/confirm`; calling this again replaces it."
        " `409 auth.totp_already_enabled` when TOTP is already on."
    ),
    responses=problems(401, 403, 409),
)
async def totp_enroll(principal: PrincipalDep, uow: UowDep) -> TotpEnrollOut:
    return await MfaService.enroll(uow, principal.user_id)


@router.post(
    "/totp/confirm",
    response_model=TotpConfirmOut,
    status_code=200,
    summary="Confirm two-step enrolment",
    description=(
        "Checks a 6-digit code against the pending secret, turns TOTP on and returns 10"
        " single-use recovery codes, shown only this once. `422 auth.mfa_invalid` for a wrong"
        " code; `409 auth.totp_not_enrolled` without a pending secret."
    ),
    responses=problems(401, 403, 409, 422),
)
async def totp_confirm(
    body: TotpCodeIn, request: Request, actor: ActorDep, uow: UowDep
) -> TotpConfirmOut:
    token: str | None = getattr(request.state, "session_token", None)
    return await MfaService.confirm(uow, actor, token, body.code, utcnow())


async def _second_factor(
    request: Request, sessions: SessionsDep, actor: ActorDep, code: str, *, recovery: bool
) -> AuthOut:
    token: str | None = getattr(request.state, "session_token", None)
    csrf: str | None = getattr(request.state, "csrf_token", None)
    if token is None:
        raise Unauthorized("auth.unauthenticated")
    # Own transaction: a wrong code must commit its failure count before the 422 is raised.
    async with UnitOfWork(sessions, actor.principal.tenant_id) as uow:
        ok = await MfaService.verify(uow, actor, token, code, utcnow(), recovery=recovery)
        me = await SessionService.me(uow, actor.principal.user_id) if ok else None
    if me is None:
        raise Unprocessable("auth.mfa_invalid")
    return AuthOut(user=me, csrf_token=csrf, mfa_required=False)


@router.post(
    "/totp",
    response_model=AuthOut,
    status_code=200,
    summary="Answer the second factor with a TOTP code",
    description=(
        "For a session created pending by `POST /auth/login`: checks the 6-digit code, marks"
        " the session verified and returns the user. A code works once. `422 auth.mfa_invalid`"
        " for a wrong code; the fifth wrong code revokes the session."
    ),
    responses=problems(401, 403, 422),
)
async def totp_verify(
    body: TotpCodeIn, request: Request, sessions: SessionsDep, actor: ActorDep
) -> AuthOut:
    return await _second_factor(request, sessions, actor, body.code, recovery=False)


@router.post(
    "/recovery",
    response_model=AuthOut,
    status_code=200,
    summary="Answer the second factor with a recovery code",
    description=(
        "Like `POST /auth/totp` but with one of the 10 single-use recovery codes; the code is"
        " spent. Counts toward the same five-miss limit."
    ),
    responses=problems(401, 403, 422),
)
async def recovery_verify(
    body: RecoveryCodeIn, request: Request, sessions: SessionsDep, actor: ActorDep
) -> AuthOut:
    return await _second_factor(request, sessions, actor, body.code, recovery=True)


# --- own sessions (B4) ---------------------------------------------------------------


@router.get(
    "/sessions",
    response_model=list[SessionOut],
    status_code=200,
    summary="My active sessions",
    description="The calling user's live sessions, newest first; `current` marks this one.",
    responses=problems(401),
)
async def list_sessions(request: Request, principal: PrincipalDep, uow: UowDep) -> list[SessionOut]:
    current: UUID | None = getattr(request.state, "session_id", None)
    return await UserService.sessions_of(uow, principal.user_id, current, utcnow())


@router.delete(
    "/sessions/{session_id}",
    status_code=204,
    summary="Sign one of my sessions out",
    description=(
        "Revokes a session of the calling user (404 for anyone else's). Safe to repeat, so"
        " it takes no `Idempotency-Key`."
    ),
    responses=problems(401, 403, 404),
)
async def revoke_session(session_id: UUID, principal: PrincipalDep, uow: UowDep) -> Response:
    await UserService.revoke_session(uow, principal.user_id, session_id, utcnow())
    return Response(status_code=204)


@router.post(
    "/reset-password",
    status_code=204,
    summary="Set a new password with a reset link",
    description=(
        "Unauthenticated. Consumes the single-use `<tenant id>.<secret>` token an admin issued"
        " with `POST /users/{id}/reset-link`, sets the new Argon2id password (12 characters or"
        " more) and revokes every session of the user. `404 auth.reset_invalid` for an unknown,"
        " used or expired token."
    ),
    responses=problems(404, 422),
)
async def reset_password(
    body: ResetPasswordIn, request: Request, sessions: SessionsDep
) -> Response:
    await UserService.reset_password(sessions, body, request_id_of(request), utcnow())
    return Response(status_code=204)

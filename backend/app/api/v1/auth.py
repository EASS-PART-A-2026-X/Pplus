"""Login, logout and the current session (backlog B2, design §9).

Not keyed by `Idempotency-Key`: login and logout are safe to repeat (login makes one more
session, logout of a revoked session is a no-op), and no document is created.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse

from app.api.deps import (
    CSRF_COOKIE,
    SESSION_COOKIE,
    PrincipalDep,
    SessionsDep,
    SettingsDep,
    UowDep,
    get_principal,
)
from app.api.v1.docs import problems
from app.modules.identity.schemas import AuthOut, LoginIn
from app.modules.identity.sessions import ABSOLUTE_TTL, SessionService, parse_cookie_value
from app.platform.clock import utcnow
from app.platform.db import UnitOfWork
from app.platform.errors import Unauthorized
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
        " 30 days after login. Rate-limited per client address (`429 rate_limit.exceeded` with"
        " `Retry-After`)."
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
    out = AuthOut(user=created.me, csrf_token=created.csrf_token)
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
    ),
    responses=problems(401, 404),
)
async def auth_me(request: Request, principal: PrincipalDep, uow: UowDep) -> AuthOut:
    csrf: str | None = getattr(request.state, "csrf_token", None)
    return AuthOut(user=await SessionService.me(uow, principal.user_id), csrf_token=csrf)

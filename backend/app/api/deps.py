"""Request dependencies: settings, principal, actor, unit of work, tenant context and

idempotency (§6.7, §7.5)."""

from __future__ import annotations

import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Annotated, Any, Final
from uuid import UUID

import structlog
from fastapi import Depends, Header, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai_client.client import AiServiceClient
from app.ai_client.receipt_scan import ReceiptScanner
from app.modules.assistant.runner import TurnRunner
from app.modules.assistant.scope import is_allowed
from app.modules.assistant.token import TOKEN_PREFIX, verify_token
from app.modules.idempotency.service import IdempotencyService, request_hash
from app.modules.identity.schemas import Actor, Principal, Role
from app.modules.identity.service import IdentityService
from app.modules.identity.sessions import (
    SessionService,
    csrf_matches,
    parse_cookie_value,
    requires_csrf,
)
from app.modules.tenant.capabilities import Capability
from app.modules.tenant.context import TenantContext
from app.modules.tenant.service import TenantService
from app.platform.clock import utcnow
from app.platform.db import UnitOfWork
from app.platform.errors import (
    AppError,
    Forbidden,
    PreconditionRequired,
    ServiceUnavailable,
    Unauthorized,
)
from app.platform.settings import Settings

log = structlog.get_logger()

IDEMPOTENCY_KEY_HEADER: Final = "Idempotency-Key"
IDEMPOTENCY_REPLAYED_HEADER: Final = "Idempotency-Replayed"
SESSION_COOKIE: Final = "pplus_session"
CSRF_COOKIE: Final = "pplus_csrf"
CSRF_HEADER: Final = "X-CSRF-Token"
# The only routes a session that still owes its second factor may call (B3).
MFA_PENDING_ALLOWED: Final = frozenset(
    {
        ("POST", "/api/v1/auth/totp"),
        ("POST", "/api/v1/auth/recovery"),
        ("POST", "/api/v1/auth/logout"),
        ("GET", "/api/v1/auth/me"),
    }
)


def get_settings_dep(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


SettingsDep = Annotated[Settings, Depends(get_settings_dep)]


def _sessions(request: Request) -> async_sessionmaker[AsyncSession]:
    sessions: async_sessionmaker[AsyncSession] = request.app.state.sessions
    return sessions


def delegation_token(request: Request) -> str | None:
    """The `pda1.` bearer token of the request, or None when it carries none."""
    scheme, _, value = request.headers.get("Authorization", "").partition(" ")
    value = value.strip()
    if scheme.lower() == "bearer" and value.startswith(TOKEN_PREFIX):
        return value
    return None


async def _token_principal(request: Request, settings: Settings, token: str) -> Principal:
    """The assistant's principal: the token's user, with their *live* role from the database.

    Never memoised across requests, and looked up inside the token's own tenant so a token
    of tenant A cannot resolve a user of tenant B.
    """
    secret = settings.assistant_token_secret.get_secret_value().encode("utf-8")
    claims = verify_token(token, secret, int(utcnow().timestamp())) if secret else None
    if claims is None:
        raise Unauthorized("assistant.token_invalid")
    async with UnitOfWork(_sessions(request), claims.tenant_id) as uow:
        user = await IdentityService.principal_for_id(uow, claims.user_id)
    if user is None:
        raise Unauthorized("assistant.token_invalid")
    return Principal(
        user_id=user.user_id,
        tenant_id=user.tenant_id,
        role=user.role,
        via="assistant",
        conversation_id=claims.conversation_id,
    )


async def _session_principal(request: Request) -> Principal:
    """AUTH_MODE=session: the principal of the live session cookie (B2).

    Slides the session's idle limit, remembers its CSRF token on `request.state` and, for a
    mutating method, requires the `X-CSRF-Token` header to match it (double submit).
    """
    parsed = parse_cookie_value(request.cookies.get(SESSION_COOKIE))
    if parsed is None:
        raise Unauthorized("auth.unauthenticated")
    tenant_id, token = parsed
    async with UnitOfWork(_sessions(request), tenant_id) as uow:
        resolved = await SessionService.resolve(uow, token, utcnow())
    if resolved is None:
        raise Unauthorized("auth.unauthenticated")
    if requires_csrf(request.method) and not csrf_matches(
        resolved.csrf_token, request.headers.get(CSRF_HEADER)
    ):
        raise Forbidden("auth.csrf_invalid")
    path = request.url.path.removeprefix(request.scope.get("root_path", ""))
    if resolved.mfa_pending and (request.method.upper(), path) not in MFA_PENDING_ALLOWED:
        raise Unauthorized("auth.mfa_required")
    request.state.csrf_token = resolved.csrf_token
    request.state.session_token = token
    request.state.session_id = resolved.session_id
    request.state.mfa_pending = resolved.mfa_pending
    return resolved.principal


async def get_principal(
    request: Request, settings: Annotated[Settings, Depends(get_settings_dep)]
) -> Principal:
    """A delegation token (any auth mode, no CSRF: it is not a cookie), else AUTH_MODE=session:
    the session cookie; AUTH_MODE=dev: the configured user of the configured tenant."""
    cached: Principal | None = getattr(request.state, "principal", None)
    if cached is not None:
        return cached
    token = delegation_token(request)
    if token is not None:
        delegated = await _token_principal(request, settings, token)
        request.state.principal = delegated
        return delegated
    if settings.auth_mode == "session":
        from_session = await _session_principal(request)
        request.state.principal = from_session
        return from_session
    ttl = settings.principal_cache_ttl_seconds
    memo: tuple[int, Principal] | None = getattr(request.app.state, "principal_memo", None)
    if memo is not None and ttl > 0 and time.monotonic_ns() - memo[0] < ttl * 1_000_000_000:
        request.state.principal = memo[1]
        return memo[1]
    sessions = _sessions(request)
    async with UnitOfWork(sessions, None) as uow:
        tenant_id = await TenantService.id_by_slug(uow, settings.dev_tenant_slug)
    principal: Principal | None = None
    if tenant_id is not None:
        async with UnitOfWork(sessions, tenant_id) as uow:
            principal = await IdentityService.principal_for(uow, settings.dev_user_email)
    if principal is None:
        # The seed has not run (or names another tenant/user): not ready to serve.
        raise ServiceUnavailable("not_ready", check="dev_principal")
    request.state.principal = principal
    if ttl > 0:
        request.app.state.principal_memo = (time.monotonic_ns(), principal)
    return principal


async def require_assistant_scope(request: Request, settings: SettingsDep) -> None:
    """Router dependency: a request carrying a delegation token must be on the allow-list.

    Requests without a token are untouched (no principal is resolved here, so health probes
    stay free of the database).
    """
    if delegation_token(request) is None:
        return
    principal = await get_principal(request, settings)
    if principal.via != "assistant":
        return
    path = request.url.path.removeprefix(request.scope.get("root_path", ""))
    if not is_allowed(request.method, path):
        raise Forbidden("assistant.scope_denied", detail=f"{request.method} {path}")


async def get_uow(
    request: Request, principal: Annotated[Principal, Depends(get_principal)]
) -> AsyncIterator[UnitOfWork]:
    """One tenant-bound transaction per request: commit on success, roll back on error."""
    async with UnitOfWork(_sessions(request), principal.tenant_id) as uow:
        yield uow


# scope="function": the transaction commits (or rolls back) before the response is sent,
# so a client never sees 2xx for a write that then fails to commit.
UowDep = Annotated[UnitOfWork, Depends(get_uow, scope="function")]


async def get_tenant_ctx(request: Request, uow: UowDep) -> TenantContext:
    cached: TenantContext | None = getattr(request.state, "tenant_ctx", None)
    if cached is not None:
        return cached
    ctx = await TenantService.context(uow)
    request.state.tenant_ctx = ctx
    return ctx


TenantCtxDep = Annotated[TenantContext, Depends(get_tenant_ctx)]
PrincipalDep = Annotated[Principal, Depends(get_principal)]


def require_role(*roles: Role) -> Callable[..., Awaitable[None]]:
    """Route dependency: 403 `auth.forbidden` unless the caller's live role is in `roles` (B4).

    Assistant delegation tokens resolve to their user's real role, so they are held to the same
    check. `AUTH_MODE=dev` has no login: its configured user acts as every role.
    """

    async def _require(principal: PrincipalDep, settings: SettingsDep) -> None:
        if settings.auth_mode == "dev" and principal.via == "user":
            return
        if principal.role not in roles:
            raise Forbidden("auth.forbidden", detail=principal.role)

    return _require


def get_receipt_scanner(request: Request) -> ReceiptScanner:
    scanner: ReceiptScanner = request.app.state.receipt_scanner
    return scanner


ReceiptScannerDep = Annotated[ReceiptScanner, Depends(get_receipt_scanner)]


def get_ai_client(request: Request) -> AiServiceClient:
    client: AiServiceClient = request.app.state.ai_client
    return client


AiClientDep = Annotated[AiServiceClient, Depends(get_ai_client)]


def get_turn_runner(request: Request) -> TurnRunner:
    runner: TurnRunner = request.app.state.turn_runner
    return runner


TurnRunnerDep = Annotated[TurnRunner, Depends(get_turn_runner)]


def get_sessions(request: Request) -> async_sessionmaker[AsyncSession]:
    return _sessions(request)


SessionsDep = Annotated[async_sessionmaker[AsyncSession], Depends(get_sessions)]


def require_capability(cap: Capability) -> Callable[..., Awaitable[None]]:
    """Route dependency: 404 `capability.off` unless the tenant has `cap` resolved on."""

    async def _require(ctx: TenantCtxDep) -> None:
        if cap not in ctx.capabilities:
            raise AppError("capability.off", 404, detail=cap.value, extra={"capability": cap.value})

    return _require


def request_id_of(request: Request) -> UUID | None:
    """The request id (D8) as a UUID, or None when there is none or it is not one."""
    raw = getattr(request.state, "request_id", None)
    if raw:
        try:
            return UUID(str(raw))
        except ValueError:
            return None
    return None


def get_actor(principal: PrincipalDep, request: Request) -> Actor:
    """The principal plus the request id (D8), for `AuditService.record` and services."""
    return Actor(principal=principal, request_id=request_id_of(request))


ActorDep = Annotated[Actor, Depends(get_actor)]


# --------------------------------------------------------------------------------------
# Idempotency (spec §4.4, §7.5, plan D4)
# --------------------------------------------------------------------------------------


def stored_response(status: int, body: Any, headers: dict[str, str]) -> Response:
    """The response `Idempotency.respond` builds, and a replay rebuilds, from stored parts."""
    if body is None:
        return Response(status_code=status, headers=headers)
    return JSONResponse(body, status_code=status, headers=headers)


class Idempotency:
    """A claimed `Idempotency-Key`; keyed routes finish with `await idem.respond(...)`."""

    def __init__(self, principal: Principal, key: UUID) -> None:
        self.principal = principal
        self.key = key
        self.responded = False

    async def respond(
        self,
        uow: UnitOfWork,
        model: BaseModel | None,
        *,
        status_code: int,
        headers: dict[str, str] | None = None,
    ) -> Response:
        """Store status, body and headers in `uow` (so they commit with the handler) and
        build the response. A replay returns the same plus `Idempotency-Replayed: true`."""
        if uow.tenant_id != self.principal.tenant_id:
            msg = "Idempotency.respond needs the request's tenant-bound UnitOfWork"
            raise RuntimeError(msg)
        body = None if model is None else model.model_dump(mode="json")
        stored_headers = dict(headers or {})
        await IdempotencyService.complete(
            uow,
            user_id=self.principal.user_id,
            key=self.key,
            status=status_code,
            body=body,
            headers=stored_headers,
        )
        self.responded = True
        return stored_response(status_code, body, stored_headers)


def _parse_key(raw: str | None) -> UUID:
    if raw:
        try:
            return UUID(raw.strip())
        except ValueError:
            pass
    raise PreconditionRequired("idempotency.required")


def require_idempotency_key(
    request: Request,
    # Documentation only, as in `get_idempotency`: the header is read below so that a missing
    # or malformed value is a 428.
    _idempotency_key: Annotated[
        str | None,
        Header(
            alias=IDEMPOTENCY_KEY_HEADER,
            description=(
                "Required UUID that makes the request safely retryable. Missing or malformed: "
                "428 `idempotency.required`."
            ),
            examples=["0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"],
        ),
    ] = None,
) -> UUID:
    """The request's `Idempotency-Key` for routes that do their own idempotency handling."""
    return _parse_key(request.headers.get(IDEMPOTENCY_KEY_HEADER))


IdempotencyKeyDep = Annotated[UUID, Depends(require_idempotency_key)]


async def get_idempotency(
    request: Request,
    principal: PrincipalDep,
    uow: UowDep,
    settings: Annotated[Settings, Depends(get_settings_dep)],
    # Documentation only: the key is read from `request.headers` below, so a missing or
    # malformed value stays a 428 (not FastAPI's 422); this just lists it in OpenAPI.
    _idempotency_key: Annotated[
        str | None,
        Header(
            alias=IDEMPOTENCY_KEY_HEADER,
            description=(
                "Required UUID that makes the request safely retryable: a retry with the same "
                "key and body replays the stored response (`Idempotency-Replayed: true`). "
                "Missing or malformed: 428 `idempotency.required`."
            ),
            examples=["0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"],
        ),
    ] = None,
) -> AsyncIterator[Idempotency]:
    """Validate the key (428), hash the request and claim the key in the request's own
    transaction (409 in flight / 422 mismatch / `Replay`).

    The claim, the handler's effect and the stored response commit or roll back together, so a
    failed request (an error, or a failed commit) leaves no claim and is retryable, and the
    request holds one pooled connection, not two. Function-scoped like `UowDep`. A handler that
    returns without `idem.respond()` commits the claim as in flight (its effect committed, so a
    retry must not re-run it) and is logged as an error; the claim expires after the TTL.
    """
    key = _parse_key(request.headers.get(IDEMPOTENCY_KEY_HEADER))
    digest = request_hash(request.method, request.url.path, await request.body())
    await IdempotencyService.claim(
        uow,
        user_id=principal.user_id,
        key=key,
        request_hash=digest,
        ttl_hours=settings.idempotency_ttl_hours,
    )
    idem = Idempotency(principal, key)
    yield idem
    if not idem.responded:
        route = request.scope.get("route")
        log.error(
            "idempotency_not_responded",
            route=getattr(route, "path", request.url.path),
            method=request.method,
            key=str(key),
        )


IdempotencyDep = Annotated[Idempotency, Depends(get_idempotency, scope="function")]

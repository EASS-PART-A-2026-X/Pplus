"""Login sessions (B2): token and expiry rules (pure) and `SessionService`.

The cookie value is `<tenant id>.<token>`: the tenant id lets the lookup bind row-level
security before it can read `session`; the token is 256 random bits of which only the SHA-256
is stored, so a database leak does not yield usable cookies.
"""

from __future__ import annotations

import asyncio
import hashlib
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Final, cast
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.modules.identity.models import User, UserSession
from app.modules.identity.passwords import verify_password
from app.modules.identity.repo import SessionRepo, UserRepo
from app.modules.identity.schemas import AuthUser, MeTenant, Principal, Role
from app.modules.identity.service import IdentityService
from app.modules.tenant.service import TenantService
from app.platform.db import UnitOfWork

IDLE_TTL: Final = timedelta(hours=12)
ABSOLUTE_TTL: Final = timedelta(days=30)
# `idle_expires_at` is pushed forward at most this often, so a burst of requests is one write.
TOUCH_INTERVAL: Final = timedelta(minutes=1)
MUTATING_METHODS: Final = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def cookie_value(tenant_id: UUID, token: str) -> str:
    return f"{tenant_id}.{token}"


def parse_cookie_value(value: str | None) -> tuple[UUID, str] | None:
    """`(tenant id, token)` of a session cookie, or None when it is absent or malformed."""
    if not value:
        return None
    raw_tenant, _, token = value.partition(".")
    try:
        tenant_id = UUID(raw_tenant)
    except ValueError:
        return None
    return (tenant_id, token) if token else None


def expiry_for(now: datetime) -> tuple[datetime, datetime]:
    """`(expires_at, idle_expires_at)` of a session created at `now`."""
    return now + ABSOLUTE_TTL, now + IDLE_TTL


def is_live(row: UserSession, now: datetime) -> bool:
    """Not revoked, inside the 30-day limit and inside the 12-hour idle limit."""
    return row.revoked_at is None and now < row.expires_at and now < row.idle_expires_at


def slid_idle_expiry(now: datetime, expires_at: datetime) -> datetime:
    """The idle limit after activity at `now`; never beyond the absolute limit."""
    return min(now + IDLE_TTL, expires_at)


def csrf_matches(expected: str, presented: str | None) -> bool:
    return bool(presented) and secrets.compare_digest(
        expected.encode("utf-8"), cast(str, presented).encode("utf-8")
    )


def requires_csrf(method: str) -> bool:
    return method.upper() in MUTATING_METHODS


def credentials_ok(user: User | None, password: str) -> bool:
    """Argon2id check; an unknown or password-less user costs a dummy check (timing)."""
    ok = verify_password(user.password_hash if user else None, password)
    return ok and user is not None and user.is_active


@dataclass(frozen=True)
class ResolvedSession:
    principal: Principal
    session_id: UUID
    csrf_token: str
    # The second factor is still owed: only the MFA routes accept this session.
    mfa_pending: bool = False


@dataclass(frozen=True)
class NewSession:
    me: AuthUser
    cookie: str
    csrf_token: str
    mfa_required: bool = False


class SessionService:
    @staticmethod
    async def login(
        sessions: async_sessionmaker[AsyncSession],
        tenant_slug: str,
        email: str,
        password: str,
        now: datetime,
        *,
        ip_address: str | None,
        user_agent: str | None,
    ) -> NewSession | None:
        """Check the credentials and start a session; None for any failure (uniform).

        The tenant is found by slug before any tenant is bound (`tenant_id_by_slug`), the user
        inside it. Argon2id runs in a thread and also on a dummy hash when the tenant or user
        is unknown, so timing does not tell which part was wrong. Inactive users fail alike.
        """
        user: User | None = None
        async with UnitOfWork(sessions, None) as uow:
            tenant_id = await TenantService.id_by_slug(uow, tenant_slug)
        if tenant_id is not None:
            async with UnitOfWork(sessions, tenant_id) as uow:
                user = await UserRepo.get_by_email(uow.session, email)
        if not await asyncio.to_thread(credentials_ok, user, password) or user is None:
            return None
        mfa_required = user.totp_enabled_at is not None
        async with UnitOfWork(sessions, user.tenant_id) as uow:
            token = secrets.token_urlsafe(32)
            csrf = secrets.token_urlsafe(32)
            expires_at, idle_expires_at = expiry_for(now)
            await SessionRepo.add(
                uow.session,
                UserSession(
                    tenant_id=user.tenant_id,
                    user_id=user.id,
                    token_hash=hash_token(token),
                    csrf_token=csrf,
                    last_seen_at=now,
                    expires_at=expires_at,
                    idle_expires_at=idle_expires_at,
                    mfa_verified_at=None if mfa_required else now,
                    ip_address=ip_address,
                    user_agent=(user_agent or "")[:500] or None,
                ),
            )
            me = await SessionService.me(uow, user.id)
        return NewSession(
            me=me,
            cookie=cookie_value(user.tenant_id, token),
            csrf_token=csrf,
            mfa_required=mfa_required,
        )

    @staticmethod
    async def me(uow: UnitOfWork, user_id: UUID) -> AuthUser:
        """The user `user_id` and the bound tenant, as `/auth/me` shows them."""
        user = await IdentityService.user(uow, user_id)
        tenant_id, slug, name_he = await TenantService.tenant_ref(uow)
        return AuthUser(
            id=user.id,
            email=user.email,
            display_name=user.display_name,
            role=cast(Role, user.role),
            tenant=MeTenant(id=tenant_id, slug=slug, name_he=name_he),
            totp_enabled=user.totp_enabled_at is not None,
        )

    @staticmethod
    async def resolve(uow: UnitOfWork, token: str, now: datetime) -> ResolvedSession | None:
        """The live session of `token` in the bound tenant (sliding its idle limit), or None."""
        row = await SessionRepo.get_by_token_hash(uow.session, hash_token(token))
        if row is None or not is_live(row, now):
            return None
        user = await UserRepo.get(uow.session, row.user_id)
        if user is None or not user.is_active:
            return None
        if now - row.last_seen_at >= TOUCH_INTERVAL:
            row.last_seen_at = now
            row.idle_expires_at = slid_idle_expiry(now, row.expires_at)
            await uow.session.flush()
        principal = Principal(user_id=user.id, tenant_id=user.tenant_id, role=cast(Role, user.role))
        return ResolvedSession(
            principal=principal,
            session_id=row.id,
            csrf_token=row.csrf_token,
            mfa_pending=row.mfa_verified_at is None,
        )

    @staticmethod
    async def revoke(uow: UnitOfWork, token: str, now: datetime) -> None:
        row = await SessionRepo.get_by_token_hash(uow.session, hash_token(token))
        if row is not None and row.revoked_at is None:
            row.revoked_at = now
            await uow.session.flush()

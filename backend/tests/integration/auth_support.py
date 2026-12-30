"""Helpers for the AUTH_MODE=session tests (B2)."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.identity.passwords import hash_password
from app.modules.identity.schemas import Role
from app.modules.identity.service import IdentityService
from app.platform.db import UnitOfWork

PASSWORD = "correct horse battery staple"
ADMIN = "admin@pplus.local"


@dataclass(frozen=True)
class LoggedIn:
    response: httpx.Response
    session_cookie: str
    csrf_cookie: str
    csrf_token: str

    @property
    def cookie_header(self) -> str:
        return f"pplus_session={self.session_cookie}; pplus_csrf={self.csrf_cookie}"

    @property
    def mutating_headers(self) -> dict[str, str]:
        return {"Cookie": self.cookie_header, "X-CSRF-Token": self.csrf_token}


async def tenant_id_of(engine: AsyncEngine, slug: str = "pplus") -> UUID:
    async with engine.connect() as conn:
        found = (await conn.execute(text("SELECT tenant_id_by_slug(:s)"), {"s": slug})).scalar_one()
    assert isinstance(found, UUID)
    return found


async def set_password(
    uow_factory: Callable[[UUID | None], UnitOfWork],
    tenant_id: UUID,
    email: str = ADMIN,
    password: str = PASSWORD,
    role: Role = "admin",
) -> UUID:
    """Give the seeded user `email` a password (the seed leaves test users without one).

    The user becomes an `admin` by default: the seed's `owner` may not use the admin-only routes
    (B4), and most session tests exercise those. Returns the user id.
    """
    async with uow_factory(tenant_id) as uow:
        return await IdentityService.ensure_user(
            uow, tenant_id, email, "Admin", role, password_hash=hash_password(password)
        )


def _cookie(response: httpx.Response, name: str) -> str:
    for header in response.headers.get_list("set-cookie"):
        first = header.split(";", 1)[0]
        if first.startswith(f"{name}="):
            return first.split("=", 1)[1]
    raise AssertionError(f"no {name} cookie in {response.headers.get_list('set-cookie')}")


async def login_session(
    client: httpx.AsyncClient,
    *,
    email: str = ADMIN,
    password: str = PASSWORD,
    tenant_slug: str | None = None,
) -> LoggedIn:
    """Log in (the password must have been set) and return the cookies and CSRF token."""
    body = {"email": email, "password": password}
    if tenant_slug is not None:
        body["tenant_slug"] = tenant_slug
    r = await client.post("/api/v1/auth/login", json=body)
    assert r.status_code == 200, r.text
    # Tests send cookies explicitly: a jar that replays them would hide a missing-cookie case.
    client.cookies.clear()
    return LoggedIn(
        response=r,
        session_cookie=_cookie(r, "pplus_session"),
        csrf_cookie=_cookie(r, "pplus_csrf"),
        csrf_token=r.json()["csrf_token"],
    )


class Clock:
    """A movable test clock; pair with `set_clock(lambda: clock.now)`."""

    def __init__(self, now: datetime) -> None:
        self.now = now

    def advance(self, delta: timedelta) -> None:
        self.now += delta

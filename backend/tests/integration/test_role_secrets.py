from __future__ import annotations

import importlib.util
import secrets
from collections.abc import AsyncIterator
from pathlib import Path
from types import ModuleType

import pytest
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from tests.conftest import PgUrls

_VERSIONS = Path(__file__).resolve().parents[2] / "alembic" / "versions"


def _load_0001() -> ModuleType:
    spec = importlib.util.spec_from_file_location("rev_0001_roles", _VERSIONS / "0001_roles.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
async def unprivileged_url(migrated_db: PgUrls, migrator_engine: AsyncEngine) -> AsyncIterator[str]:
    """A LOGIN role without CREATEROLE on the test database (dropped afterwards)."""
    name = f"probe_{secrets.token_hex(4)}"
    password = secrets.token_hex(16)  # hex only: safe to inline in the DDL below
    async with migrator_engine.begin() as conn:
        await conn.execute(
            text(f"CREATE ROLE {name} LOGIN NOCREATEROLE NOSUPERUSER PASSWORD '{password}'")
        )
    try:
        yield (
            make_url(migrated_db.migrator_url)
            .set(username=name, password=password)
            .render_as_string(hide_password=False)
        )
    finally:
        async with migrator_engine.begin() as conn:
            await conn.execute(text(f"DROP ROLE IF EXISTS {name}"))


async def test_failed_role_creation_does_not_leak_password(unprivileged_url: str) -> None:
    rev = _load_0001()
    password = f"leak-{secrets.token_hex(8)}"
    probe_role = f"pplus_probe_{secrets.token_hex(4)}"
    engine = create_async_engine(unprivileged_url, hide_parameters=True)
    try:
        async with engine.connect() as conn:
            await conn.execute(
                text("SELECT set_config(:name, :pw, true)"),
                {"name": rev._APP_ROLE_GUC, "pw": password},
            )
            with pytest.raises(DBAPIError) as caught:
                await conn.execute(text(rev.create_login_role_sql(probe_role)))
    finally:
        await engine.dispose()

    assert caught.value.orig is not None
    pg_error = caught.value.orig.__cause__  # the asyncpg exception
    assert pg_error is not None
    assert getattr(pg_error, "sqlstate", None) == "42501"  # insufficient_privilege kept
    fields = [
        str(caught.value),
        str(pg_error),
        getattr(pg_error, "detail", None) or "",
        getattr(pg_error, "context", None) or "",
        getattr(pg_error, "hint", None) or "",
    ]
    assert all(password not in field for field in fields), fields
    assert f"could not create role {probe_role}" in str(pg_error)


def test_create_login_role_sql_rejects_unsafe_names() -> None:
    rev = _load_0001()
    with pytest.raises(ValueError, match="invalid role name"):
        rev.create_login_role_sql("x'; DROP TABLE tenant; --")

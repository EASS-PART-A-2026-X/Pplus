from __future__ import annotations

import os

# Must be set before any `app` import so that app.main's module-level create_app() works.
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://x:x@127.0.0.1:1/x")
os.environ.setdefault("MIGRATION_DATABASE_URL", "postgresql+asyncpg://x:x@127.0.0.1:1/x")

import secrets
import threading
from collections.abc import AsyncIterator, Callable, Iterator, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID

import httpx
import pytest
import yaml
from alembic import command
from alembic.config import Config
from fastapi import APIRouter, FastAPI
from sqlalchemy import text
from sqlalchemy.engine import URL, make_url
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

from app.main import create_app
from app.modules.identity.service import IdentityService
from app.platform.clock import set_clock
from app.platform.db import UnitOfWork
from app.platform.errors import (
    AppError,
    Conflict,
    ServiceUnavailable,
    TooManyRequests,
    Unprocessable,
)
from app.platform.ids import uuid7
from app.platform.settings import Settings
from app.seed.loader import DATA_DIR, TENANT_FILE, load_with_engine

_DB_URL = "postgresql+asyncpg://x:x@127.0.0.1:1/x"
_BACKEND_DIR = Path(__file__).resolve().parent.parent
_INTEGRATION_DIR = Path(__file__).resolve().parent / "integration"
APP_ROLE = "pplus_app"


def _settings() -> Settings:
    return Settings(_env_file=None, database_url=_DB_URL, migration_database_url=_DB_URL)


def _client(app: FastAPI, *, raise_app_exceptions: bool = True) -> httpx.AsyncClient:
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=raise_app_exceptions)
    return httpx.AsyncClient(transport=transport, base_url="http://test")


@pytest.fixture
async def client_nodb() -> AsyncIterator[httpx.AsyncClient]:
    async with _client(create_app(_settings())) as client:
        yield client


@pytest.fixture
async def client_boom() -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(_settings())

    @app.get("/api/v1/boom")
    async def boom() -> None:
        msg = "secret"
        raise RuntimeError(msg)

    async with _client(app, raise_app_exceptions=False) as client:
        yield client


@pytest.fixture
async def client_assistant_errors() -> AsyncIterator[httpx.AsyncClient]:
    """Test-only routes raising the assistant codes that real routes only gain in Tasks 12-14."""
    app = create_app(_settings())
    errors: dict[str, AppError] = {
        "unavailable": ServiceUnavailable("assistant.unavailable", "ai-service"),
        "action-expired": Conflict("assistant.action_expired"),
        "action-not-pending": Conflict("assistant.action_not_pending"),
        "batch-incomplete": Unprocessable("assistant.batch_incomplete"),
        "turn-in-progress": Conflict("assistant.turn_in_progress"),
        "daily-limit": TooManyRequests("assistant.daily_limit"),
        "conversation-not-found": AppError("assistant.conversation_not_found", 404),
        "cancel-not-allowed": Conflict("assistant.cancel_not_allowed"),
    }

    def raiser_for(err: AppError) -> Callable[[], None]:
        def raiser() -> None:
            raise err

        return raiser

    for name, err in errors.items():
        app.add_api_route(f"/api/v1/_test/assistant/{name}", raiser_for(err))
    async with _client(app) as client:
        yield client


# --------------------------------------------------------------------------------------
# Integration infrastructure (spec §8.1): real PostgreSQL 16, migrations as pplus_migrator,
# the app under test as pplus_app.
# --------------------------------------------------------------------------------------


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """Tests under tests/integration get the `integration` marker.

    (`clean_db` is autouse there via tests/integration/conftest.py.)
    """
    for item in items:
        if _INTEGRATION_DIR in Path(str(item.path)).resolve().parents:
            item.add_marker(pytest.mark.integration)


@dataclass(frozen=True)
class PgUrls:
    migrator_url: str
    app_url: str
    # External DB without TEST_APP_DATABASE_URL: pplus_app may pre-exist with another
    # password, so the session sets it to the generated one after migrating.
    reset_app_password: bool = False


@dataclass(frozen=True)
class SeededTenant:
    tenant_id: UUID
    user_id: UUID
    slug: str
    email: str


def _test_app_password() -> str:
    # Random per session; deliberately contains a quote, a backslash and a `$$` so that
    # 0001_roles proves it quotes the password safely.
    return f"t'{secrets.token_hex(8)}$$\\x"


def _with_user(url: str, username: str, password: str) -> str:
    return (
        make_url(url)
        .set(username=username, password=password)
        .render_as_string(hide_password=False)
    )


def _with_database(url: str, database: str) -> str:
    return make_url(url).set(database=database).render_as_string(hide_password=False)


def _docker_available() -> bool:
    try:
        import docker  # type: ignore[import-untyped]  # noqa: PLC0415  # no stubs; lazy: only without TEST_DATABASE_URL

        docker.from_env().ping()
    except Exception:  # any failure means "no usable Docker"
        return False
    return True


@pytest.fixture(scope="session")
def pg_urls() -> Iterator[PgUrls]:
    """(migrator_url, app_url): TEST_DATABASE_URL if set, else a testcontainers Postgres 16.

    With TEST_DATABASE_URL the app URL is TEST_APP_DATABASE_URL if set; otherwise it is
    derived (same server and database, user pplus_app, random password), which works when
    0001_roles creates the role, as in CI.
    """
    external = os.environ.get("TEST_DATABASE_URL")
    if external:
        refusal = external_db_refusal(external, os.environ)
        if refusal:
            pytest.exit(refusal, returncode=2)
        given_app_url = os.environ.get("TEST_APP_DATABASE_URL")
        yield PgUrls(
            migrator_url=external,
            app_url=given_app_url or _with_user(external, APP_ROLE, _test_app_password()),
            reset_app_password=not given_app_url,
        )
        return
    if not _docker_available():
        if os.environ.get("CI"):
            pytest.exit("integration tests require Docker or TEST_DATABASE_URL", returncode=1)
        pytest.skip("integration tests need Docker or TEST_DATABASE_URL")

    # testcontainers 4.15 reads the Ryuk reaper's port before Docker Desktop has published it
    # (ConnectionError "port 8080 is not available"). The `with` block below removes the
    # container anyway; set TESTCONTAINERS_RYUK_DISABLED=false to opt back in.
    os.environ.setdefault("TESTCONTAINERS_RYUK_DISABLED", "true")
    from testcontainers.community.postgres import PostgresContainer  # noqa: PLC0415

    container = PostgresContainer(
        "postgres:16-alpine",
        username="pplus_migrator",
        password=secrets.token_hex(16),
        dbname="pplus",
        driver="asyncpg",
    )
    # Not `with container:` — if start() fails half-way, __exit__ never runs and, with Ryuk
    # disabled, the container would leak.
    try:
        container.start()
        migrator_url = URL.create(
            "postgresql+asyncpg",
            username=container.username,
            password=container.password,
            host=container.get_container_host_ip(),
            port=int(container.get_exposed_port(5432)),
            database=container.dbname,
        ).render_as_string(hide_password=False)
        yield PgUrls(
            migrator_url=migrator_url,
            app_url=_with_user(migrator_url, APP_ROLE, _test_app_password()),
        )
    finally:
        container.stop()


def external_db_refusal(url: str, env: Mapping[str, str]) -> str | None:
    """Why `clean_db` must not TRUNCATE the external TEST_DATABASE_URL database, or None.

    Allowed when TEST_DATABASE_ALLOW_TRUNCATE=1 or the database name contains "test".
    The database is the URL's (asyncpg falls back to the user name when it has none).
    """
    if env.get("TEST_DATABASE_ALLOW_TRUNCATE") == "1":
        return None
    parsed = make_url(url)
    database = parsed.database or parsed.username or ""
    if "test" in database.lower():
        return None
    return (
        f"Refusing to run integration tests against database {database!r}: they TRUNCATE "
        "every table after each test. Use a database whose name contains 'test', or set "
        "TEST_DATABASE_ALLOW_TRUNCATE=1 if its data may be destroyed."
    )


def run_alembic(migrator_url: str, app_url: str, *args: str) -> None:
    """Run an Alembic command in-process (in a worker thread, as env.py owns its event loop).

    URLs travel through `Config.attributes`, never through argv or the environment.
    """
    cfg = Config(str(_BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
    cfg.attributes["migration_url"] = migrator_url
    cfg.attributes["app_url"] = app_url
    cfg.attributes["configure_logging"] = False
    errors: list[BaseException] = []

    def _run() -> None:
        try:
            name, *rest = args
            getattr(command, name)(cfg, *rest)
        except BaseException as exc:  # re-raised in the calling thread
            errors.append(exc)

    worker = threading.Thread(target=_run)
    worker.start()
    worker.join()
    if errors:
        raise errors[0]


@pytest.fixture(scope="session")
def migrated_db(pg_urls: PgUrls) -> PgUrls:
    """Runs `alembic upgrade head` once per session as pplus_migrator."""
    run_alembic(pg_urls.migrator_url, pg_urls.app_url, "upgrade", "head")
    return pg_urls


@pytest.fixture(scope="session")
async def migrator_engine(migrated_db: PgUrls) -> AsyncIterator[AsyncEngine]:
    engine = create_async_engine(migrated_db.migrator_url, pool_size=2, hide_parameters=True)
    yield engine
    await engine.dispose()


_SET_APP_PASSWORD = """
    DO $$
    BEGIN
        BEGIN
            EXECUTE format(
                'ALTER ROLE pplus_app PASSWORD %L', current_setting('pplus.test_app_password')
            );
        EXCEPTION WHEN OTHERS THEN
            -- re-raise without the statement text, which would contain the password
            RAISE EXCEPTION 'could not set the pplus_app password: %', SQLERRM
                USING ERRCODE = SQLSTATE;
        END;
    END
    $$
"""


async def _set_app_password(migrator_engine: AsyncEngine, app_url: str) -> None:
    """ALTER ROLE pplus_app to the app URL's password (bound, then quoted with %L)."""
    async with migrator_engine.begin() as conn:
        await conn.execute(
            text("SELECT set_config('pplus.test_app_password', :pw, true)"),
            {"pw": make_url(app_url).password},
        )
        await conn.execute(text(_SET_APP_PASSWORD))


@pytest.fixture(scope="session")
async def app_engine(
    migrated_db: PgUrls, migrator_engine: AsyncEngine
) -> AsyncIterator[AsyncEngine]:
    """The runtime role: RLS and grants apply to everything done through this engine."""
    if migrated_db.reset_app_password:
        await _set_app_password(migrator_engine, migrated_db.app_url)
    engine = create_async_engine(migrated_db.app_url, pool_size=5)
    yield engine
    await engine.dispose()


@pytest.fixture
def uow_factory(app_engine: AsyncEngine) -> Callable[[UUID | None], UnitOfWork]:
    sessions = async_sessionmaker(app_engine, expire_on_commit=False)

    def make(tenant_id: UUID | None) -> UnitOfWork:
        return UnitOfWork(sessions, tenant_id)

    return make


# Sections re-seeded before the first and after every integration test (spec §8.1).
# Later phases extend this (D21: {"tenant", "uoms"}).
RESEED_SECTIONS = {"tenant"}


async def _reseed(app_engine: AsyncEngine) -> None:
    """Re-seed tenant + admin user through the seed loader, as pplus_app."""
    await load_with_engine(app_engine, DATA_DIR, only=RESEED_SECTIONS)


@pytest.fixture
async def seeded_catalog(app_engine: AsyncEngine) -> None:
    """The starter catalog (uoms, categories, 14 items), loaded from the seed files."""
    await load_with_engine(app_engine, DATA_DIR, only={"uoms", "categories", "items"})


@pytest.fixture(scope="session")
async def _initial_seed(app_engine: AsyncEngine) -> None:
    await _reseed(app_engine)


@pytest.fixture
async def clean_db(
    migrator_engine: AsyncEngine, app_engine: AsyncEngine, _initial_seed: None
) -> AsyncIterator[None]:
    """Per-test isolation: TRUNCATE … CASCADE every application table after the test.

    The database is seeded (tenant `pplus` + admin) before the first test and re-seeded
    after every truncate, so each integration test starts from the seed.
    """
    yield
    async with migrator_engine.begin() as conn:
        tables = (
            await conn.execute(
                text(
                    "SELECT quote_ident(tablename) FROM pg_tables "
                    "WHERE schemaname = 'public' AND tablename <> 'alembic_version'"
                )
            )
        ).scalars()
        names = ", ".join(tables)
        if names:
            await conn.execute(text(f"TRUNCATE {names} CASCADE"))
    await _reseed(app_engine)


@pytest.fixture
async def fresh_db_url(pg_urls: PgUrls, migrator_engine: AsyncEngine) -> AsyncIterator[PgUrls]:
    """A separate, empty database on the same server (dropped afterwards)."""
    name = f"pplus_fresh_{secrets.token_hex(4)}"
    autocommit = migrator_engine.execution_options(isolation_level="AUTOCOMMIT")
    async with autocommit.connect() as conn:
        await conn.execute(text(f'CREATE DATABASE "{name}"'))
    try:
        yield PgUrls(
            migrator_url=_with_database(pg_urls.migrator_url, name),
            app_url=_with_database(pg_urls.app_url, name),
        )
    finally:
        async with autocommit.connect() as conn:
            await conn.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))


@pytest.fixture
async def seeded_tenant(migrator_engine: AsyncEngine) -> SeededTenant:
    """One tenant + one admin user, inserted directly as pplus_migrator.

    A second tenant (`acme`) beside the seeded `pplus`, inserted raw so the RLS tests do
    not depend on the services. `app.tenant_id` is bound in the
    transaction so the insert also satisfies FORCE RLS for a non-superuser owner.
    """
    seeded = SeededTenant(
        tenant_id=uuid7(), user_id=uuid7(), slug="acme", email="admin@acme.example"
    )
    async with migrator_engine.begin() as conn:
        await conn.execute(
            text("SELECT set_config('app.tenant_id', :tid, true)"),
            {"tid": str(seeded.tenant_id)},
        )
        await conn.execute(
            text(
                "INSERT INTO tenant (id, slug, name_he, profile, rules, business_hours,"
                " terminology, created_at, updated_at)"
                " VALUES (:id, :slug, :name_he, 'basic', '{}', '{}', '{}', now(), now())"
            ),
            {"id": seeded.tenant_id, "slug": seeded.slug, "name_he": "Acme"},
        )
        await conn.execute(
            text(
                'INSERT INTO "user" (id, tenant_id, email, display_name, role,'
                " created_at, updated_at)"
                " VALUES (:id, :tid, :email, 'Admin', 'owner', now(), now())"
            ),
            {"id": seeded.user_id, "tid": seeded.tenant_id, "email": seeded.email},
        )
    return seeded


# --------------------------------------------------------------------------------------
# API clients against the test database (as pplus_app), dev principal (spec §6.7).
# --------------------------------------------------------------------------------------

SECOND_USER_EMAIL = "second@pplus.local"
OTHER_TENANT_SLUG = "other"
OTHER_TENANT_EMAIL = "admin@other.local"


def key() -> dict[str, str]:
    """A fresh Idempotency-Key header."""
    return {"Idempotency-Key": str(uuid7())}


FROZEN_T0 = datetime(2026, 11, 8, 8, 0, 0, tzinfo=UTC)


@pytest.fixture
def frozen_clock() -> Iterator[datetime]:
    """Pin `app.platform.clock.utcnow()` to `FROZEN_T0` for one test."""
    set_clock(lambda: FROZEN_T0)
    try:
        yield FROZEN_T0
    finally:
        set_clock(None)


def app_settings(pg: PgUrls, **overrides: Any) -> Settings:
    """Settings pointing the app at the test database as pplus_app (no .env file)."""
    values: dict[str, Any] = {
        "app_env": "test",
        "database_url": pg.app_url,
        "migration_database_url": pg.migrator_url,
        "db_pool_size": 2,
        "assistant_token_secret": "test-assistant-secret-0123456789",
    }
    values.update(overrides)
    return Settings(_env_file=None, **values)


def write_tenant_seed(directory: Path, *, slug: str, email: str) -> Path:
    """A copy of the seed's tenant file with another slug and admin email; returns the dir."""
    raw = yaml.safe_load((DATA_DIR / TENANT_FILE).read_text(encoding="utf-8"))
    raw["tenant"]["slug"] = slug
    raw["tenant"]["name_en"] = slug.capitalize()
    raw["users"] = [{"email": email, "display_name": "Admin", "role": "owner"}]
    (directory / TENANT_FILE).write_text(yaml.safe_dump(raw, allow_unicode=True), encoding="utf-8")
    return directory


@pytest.fixture
def extra_routers() -> list[APIRouter]:
    """Routers mounted on every test client app; a test module may override this."""
    return []


ClientFactory = Callable[..., httpx.AsyncClient]


@pytest.fixture
async def client_factory(
    migrated_db: PgUrls, app_engine: AsyncEngine, extra_routers: list[APIRouter]
) -> AsyncIterator[ClientFactory]:
    """`client_factory(**settings_overrides)` → an AsyncClient on a fresh app (closed later)."""
    made: list[tuple[httpx.AsyncClient, FastAPI]] = []

    def make(**overrides: Any) -> httpx.AsyncClient:
        app = create_app(app_settings(migrated_db, **overrides))
        for router in extra_routers:
            app.include_router(router)
        client = _client(app)
        made.append((client, app))
        return client

    yield make
    for client, app in made:
        await client.aclose()
        # No producer may outlive its test: it would race clean_db's truncation.
        await app.state.turn_runner.shutdown()
        await app.state.engine.dispose()


@pytest.fixture
def client(client_factory: ClientFactory) -> httpx.AsyncClient:
    """Dev principal: admin@pplus.local (owner) of the seeded tenant `pplus`."""
    return client_factory()


@pytest.fixture
async def second_user_client(
    client_factory: ClientFactory,
    app_engine: AsyncEngine,
    uow_factory: Callable[[UUID | None], UnitOfWork],
) -> httpx.AsyncClient:
    """Dev principal: a second user (role admin) of the same tenant `pplus`."""
    async with app_engine.connect() as conn:
        tenant_id = (
            await conn.execute(text("SELECT tenant_id_by_slug(:s)"), {"s": "pplus"})
        ).scalar_one()
    async with uow_factory(tenant_id) as uow:
        await IdentityService.ensure_user(uow, tenant_id, SECOND_USER_EMAIL, "Second", "admin")
    return client_factory(dev_user_email=SECOND_USER_EMAIL)


@pytest.fixture
async def second_tenant_client(
    client_factory: ClientFactory, app_engine: AsyncEngine, tmp_path: Path
) -> httpx.AsyncClient:
    """Dev principal: the admin of a second tenant `other`, seeded through the same loader."""
    data_dir = tmp_path / "other-seed"
    data_dir.mkdir()
    write_tenant_seed(data_dir, slug=OTHER_TENANT_SLUG, email=OTHER_TENANT_EMAIL)
    await load_with_engine(app_engine, data_dir, only=RESEED_SECTIONS)
    return client_factory(dev_tenant_slug=OTHER_TENANT_SLUG, dev_user_email=OTHER_TENANT_EMAIL)

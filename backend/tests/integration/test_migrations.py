from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from tests.conftest import PgUrls, run_alembic

TENANT_TABLES = (
    "tenant",
    "user",
    "idempotency",
    "audit_log",
    "outbox",
    "category",
    "uom",
    "item",
    "item_uom",
    "item_stat",
    "customer",
    "supplier",
    "location",
    "document_counter",
    "adjustment_reason",
    "document",
    "document_line",
    "stock_move",
    "stock_balance",
    "balance_check",
    "warehouse_layout",
    "slot_assignment",
    "vehicle",
    "dock_assignment",
    "partner_note",
    "assistant_conversation",
    "assistant_message",
    "assistant_turn",
    "assistant_pending_action",
    "ai_call",
    "assistant_feedback",
    "session",
    "recovery_code",
    "invitation",
    "password_reset",
)


async def _scalar(url: str, sql: str) -> object:
    engine = create_async_engine(url)
    try:
        async with engine.connect() as conn:
            return (await conn.execute(text(sql))).scalar_one()
    finally:
        await engine.dispose()


async def test_upgrade_downgrade_upgrade(fresh_db_url: PgUrls) -> None:
    urls = fresh_db_url
    run_alembic(urls.migrator_url, urls.app_url, "upgrade", "head")
    assert await _scalar(urls.migrator_url, "SELECT version_num FROM alembic_version") == "0018"

    # 0013 is reversible on its own (feedback table and new columns go, the checks revert).
    run_alembic(urls.migrator_url, urls.app_url, "downgrade", "0012")
    assert await _scalar(urls.migrator_url, "SELECT version_num FROM alembic_version") == "0012"
    gone = "SELECT to_regclass('assistant_feedback') IS NULL"
    assert await _scalar(urls.migrator_url, gone) is True
    run_alembic(urls.migrator_url, urls.app_url, "upgrade", "head")

    run_alembic(urls.migrator_url, urls.app_url, "downgrade", "base")
    remaining = await _scalar(
        urls.migrator_url,
        "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'"
        " AND tablename <> 'alembic_version'",
    )
    assert remaining == 0
    assert (
        await _scalar(
            urls.migrator_url,
            "SELECT count(*) FROM pg_proc WHERE proname IN"
            " ('set_updated_at', 'tenant_id_by_slug', 'item_search_text_fn')",
        )
        == 0
    )
    assert (
        await _scalar(
            urls.migrator_url,
            "SELECT count(*) FROM pg_extension WHERE extname IN ('citext', 'pg_trgm')",
        )
        == 0
    )

    run_alembic(urls.migrator_url, urls.app_url, "upgrade", "head")
    assert await _scalar(urls.migrator_url, "SELECT version_num FROM alembic_version") == "0018"


async def test_0014_adds_and_drops_the_model_digest_column(fresh_db_url: PgUrls) -> None:
    urls = fresh_db_url
    column = (
        "SELECT count(*) FROM information_schema.columns"
        " WHERE table_name = 'ai_call' AND column_name = 'model_digest'"
    )
    run_alembic(urls.migrator_url, urls.app_url, "upgrade", "head")
    assert await _scalar(urls.migrator_url, column) == 1
    run_alembic(urls.migrator_url, urls.app_url, "downgrade", "0013")
    assert await _scalar(urls.migrator_url, column) == 0
    assert await _scalar(urls.migrator_url, "SELECT version_num FROM alembic_version") == "0013"
    run_alembic(urls.migrator_url, urls.app_url, "upgrade", "head")
    assert await _scalar(urls.migrator_url, column) == 1


async def test_app_role_is_not_owner_and_rls_forced(migrator_engine: AsyncEngine) -> None:
    async with migrator_engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,"
                    " pg_get_userbyid(c.relowner) AS owner"
                    " FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace"
                    " WHERE n.nspname = 'public' AND c.relname = ANY(:names)"
                ),
                {"names": list(TENANT_TABLES)},
            )
        ).all()
        role = (
            await conn.execute(
                text(
                    "SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb"
                    " FROM pg_roles WHERE rolname = 'pplus_app'"
                )
            )
        ).one()
        policies = (
            await conn.execute(
                text(
                    "SELECT tablename FROM pg_policies"
                    " WHERE schemaname = 'public' AND policyname = 'tenant_isolation'"
                )
            )
        ).scalars()
        policy_tables = set(policies)

    assert {r.relname for r in rows} == set(TENANT_TABLES)
    assert all(r.relrowsecurity and r.relforcerowsecurity for r in rows)
    assert all(r.owner == "pplus_migrator" for r in rows)
    assert not any(role)  # no superuser, BYPASSRLS, CREATEROLE or CREATEDB
    assert policy_tables == set(TENANT_TABLES)


async def test_app_role_privileges(migrator_engine: AsyncEngine) -> None:
    async with migrator_engine.connect() as conn:
        privileges = (
            await conn.execute(
                text(
                    "SELECT has_table_privilege('pplus_app', 'public.tenant', 'SELECT,INSERT,"
                    "UPDATE,DELETE'), has_table_privilege('pplus_app', 'public.tenant',"
                    " 'TRUNCATE'), has_function_privilege('pplus_app',"
                    " 'public.tenant_id_by_slug(text)', 'EXECUTE'),"
                    " has_schema_privilege('pplus_app', 'public', 'CREATE')"
                )
            )
        ).one()
        definer = (
            await conn.execute(
                text(
                    "SELECT prosecdef, pg_get_userbyid(proowner), proconfig FROM pg_proc"
                    " WHERE proname = 'tenant_id_by_slug'"
                )
            )
        ).one()
        version_read, version_write = (
            await conn.execute(
                text(
                    "SELECT has_table_privilege('pplus_app', 'public.alembic_version', 'SELECT'),"
                    " has_table_privilege('pplus_app', 'public.alembic_version',"
                    " 'INSERT,UPDATE,DELETE')"
                )
            )
        ).one()
    assert version_read  # /readyz reads the head revision as pplus_app
    assert not version_write
    dml, truncate, execute_lookup, create_in_public = privileges
    assert dml and execute_lookup
    assert not truncate
    assert not create_in_public
    assert definer[0] is True
    assert definer[1] == "pplus_migrator"
    assert definer[2] == ["search_path=pg_catalog, public, pg_temp"]


def test_models_match_migrations(migrated_db: PgUrls) -> None:
    """`alembic check`: autogenerate finds no difference between models and head.

    Runs in a fresh interpreter: unit tests register throwaway tables on Base.metadata in
    this process. URLs go through the environment, not argv.
    """
    env = {
        **os.environ,
        "MIGRATION_DATABASE_URL": migrated_db.migrator_url,
        "DATABASE_URL": migrated_db.app_url,
    }
    result = subprocess.run(
        [sys.executable, "-m", "alembic", "check"],
        cwd=Path(__file__).resolve().parents[2],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr[-2000:]

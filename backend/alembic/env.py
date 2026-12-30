"""Alembic environment: async migrations as the owner role (pplus_migrator).

URL resolution (first match wins):
- migration URL: `config.attributes["migration_url"]` (tests), `-x migration_url=…`,
  `Settings.migration_database_url`.
- app URL (0001_roles reads the pplus_app password from it): `config.attributes["app_url"]`,
  `-x app_url=…`, `Settings.database_url`.
The resolved app URL is handed to revisions through `config.attributes["app_url"]`.
"""

from __future__ import annotations

import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import create_async_engine

import app.modules.assistant.models
import app.modules.audit.models
import app.modules.catalog.models
import app.modules.documents.models
import app.modules.fleet.docks
import app.modules.fleet.models
import app.modules.idempotency.models
import app.modules.identity.models
import app.modules.ledger.models
import app.modules.outbox.models
import app.modules.partners.models
import app.modules.tenant.models
import app.modules.warehouse.models
import app.platform.ratelimit  # noqa: F401  # every model module registers on Base.metadata
from app.platform.orm import Base

config = context.config
target_metadata = Base.metadata

if config.config_file_name is not None and config.attributes.get("configure_logging", True):
    fileConfig(config.config_file_name, disable_existing_loggers=False)


def _resolve(attribute: str, x_name: str, from_settings: str) -> str:
    if value := config.attributes.get(attribute):
        return str(value)
    if value := context.get_x_argument(as_dictionary=True).get(x_name):
        return value
    from app.platform.settings import get_settings  # noqa: PLC0415  # only when needed

    secret = getattr(get_settings(), from_settings)
    return str(secret.get_secret_value())


def _migration_url() -> str:
    return _resolve("migration_url", "migration_url", "migration_database_url")


config.attributes["app_url"] = _resolve("app_url", "app_url", "database_url")


def run_migrations_offline() -> None:
    """Emit SQL to stdout. 0001_roles refuses offline mode (it never renders a password)."""
    context.configure(
        url=_migration_url(),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


def _do_run_migrations(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=target_metadata)
    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    # hide_parameters: bound values (the pplus_app password in 0001) never reach error text.
    engine = create_async_engine(_migration_url(), poolclass=pool.NullPool, hide_parameters=True)
    try:
        async with engine.connect() as connection:
            await connection.run_sync(_do_run_migrations)
    finally:
        await engine.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    asyncio.run(run_async_migrations())

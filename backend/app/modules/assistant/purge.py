"""`python -m app.modules.assistant.purge` (make assistant-purge): the retention purge.

Hard-deletes the assistant conversations (with their messages, turns, actions and feedback) that
have been idle for ASSISTANT_RETENTION_DAYS, and the `ai_call` rows that old, for each tenant
slug given (default: the DEV_TENANT_SLUG tenant). Runs as the runtime role (DATABASE_URL); prints
counts only, never any text. Schedule it daily (see docs/runbook-assistant.md).
"""

from __future__ import annotations

import argparse
import asyncio
import sys

from sqlalchemy.ext.asyncio import async_sessionmaker

import app.modules.registry  # noqa: F401  # every model must be mapped before the first query
from app.modules.assistant.service import AssistantService
from app.modules.tenant.service import TenantService
from app.platform.clock import utcnow
from app.platform.db import UnitOfWork, make_engine
from app.platform.settings import Settings


async def purge(settings: Settings, slugs: list[str], days: int | None = None) -> list[str]:
    """Purge each tenant; returns one summary line per tenant."""
    if days is not None and days < 1:
        msg = "--days must be at least 1"
        raise SystemExit(msg)
    engine = make_engine(settings.database_url.get_secret_value(), settings.db_pool_size)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    lines: list[str] = []
    try:
        for slug in slugs:
            async with UnitOfWork(sessions, None) as uow:
                tenant_id = await TenantService.id_by_slug(uow, slug)
            if tenant_id is None:
                msg = f"tenant {slug!r} does not exist"
                raise SystemExit(msg)
            result = await AssistantService.purge_older_than(
                sessions,
                tenant_id,
                now=utcnow(),
                days=days if days is not None else settings.assistant_retention_days,
            )
            lines.append(
                f"purged tenant {slug}: {result.conversations} conversations, "
                f"{result.messages} messages, {result.ai_calls} ai calls"
            )
    finally:
        await engine.dispose()
    return lines


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m app.modules.assistant.purge", description=__doc__
    )
    parser.add_argument("--tenant", action="append", help="tenant slug (repeatable)")
    parser.add_argument("--days", type=int, help="override ASSISTANT_RETENTION_DAYS")
    args = parser.parse_args(argv)
    settings = Settings()
    slugs = args.tenant or [settings.dev_tenant_slug]
    for line in asyncio.run(purge(settings, slugs, args.days)):
        sys.stdout.write(line + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

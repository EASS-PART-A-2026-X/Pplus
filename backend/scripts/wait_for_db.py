"""Block until PostgreSQL accepts connections (container entrypoint helper).

Never prints the connection URL or password; on timeout only host:port is named.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
import time
from urllib.parse import urlsplit

import asyncpg  # type: ignore[import-untyped]  # asyncpg ships no stubs


def _say(message: str) -> None:
    sys.stdout.write(f"{message}\n")
    sys.stdout.flush()


def _select_url() -> str:
    """Pick the URL the entrypoint will actually use (migrator when migrating)."""
    migrating = os.environ.get("RUN_MIGRATIONS", "true").lower() == "true"
    names = (
        ("MIGRATION_DATABASE_URL", "DATABASE_URL")
        if migrating
        else ("DATABASE_URL", "MIGRATION_DATABASE_URL")
    )
    for name in names:
        value = os.environ.get(name)
        if value:
            return value
    return ""


def _plain_dsn(url: str) -> str:
    return url.replace("postgresql+asyncpg://", "postgresql://", 1)


def _host_port(dsn: str) -> str:
    parts = urlsplit(dsn)
    return f"{parts.hostname or 'unknown'}:{parts.port or 5432}"


async def _probe(dsn: str) -> None:
    conn = await asyncpg.connect(dsn, timeout=3)
    try:
        await conn.execute("SELECT 1")
    finally:
        await conn.close()


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Wait for the database to accept connections.")
    parser.add_argument("--timeout", type=int, default=60)
    args = parser.parse_args(argv)

    url = _select_url()
    if not url:
        _say("no database URL configured (DATABASE_URL / MIGRATION_DATABASE_URL)")
        return 1
    dsn = _plain_dsn(url)
    start = time.monotonic()
    while True:
        try:
            asyncio.run(_probe(dsn))
        except Exception:  # not ready yet; never echo details (may contain the DSN)
            elapsed = time.monotonic() - start
            if elapsed >= args.timeout:
                _say(f"database not reachable after {args.timeout}s ({_host_port(dsn)})")
                return 1
            time.sleep(1)
        else:
            _say(f"database ready after {int(time.monotonic() - start)}s")
            return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

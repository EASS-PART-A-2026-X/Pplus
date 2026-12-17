"""`python -m app.seed` (make seed): load app/seed/data as pplus_app (DATABASE_URL)."""

from __future__ import annotations

import argparse
import asyncio
import sys

from app.platform.settings import Settings
from app.seed.loader import DATA_DIR, DEV_SEED_PASSWORD, SECTIONS, load


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.seed", description=__doc__)
    parser.add_argument(
        "--only",
        action="append",
        choices=sorted(SECTIONS),
        help="seed only this section (repeatable); default: every section",
    )
    args = parser.parse_args(argv)
    settings = Settings()  # fresh read: DATABASE_URL is the runtime role, never the migrator
    only = set(args.only) if args.only else None
    # A known password for the seeded users, never in production.
    password = None if settings.app_env == "production" else DEV_SEED_PASSWORD
    report = asyncio.run(
        load(settings.database_url.get_secret_value(), DATA_DIR, only=only, user_password=password)
    )
    sys.stdout.write(report.summary() + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

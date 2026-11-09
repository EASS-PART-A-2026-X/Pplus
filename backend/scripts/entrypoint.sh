#!/bin/sh
set -eu
python scripts/wait_for_db.py --timeout "${DB_WAIT_TIMEOUT:-60}"
if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
    alembic upgrade head
fi
exec "$@"

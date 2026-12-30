#!/usr/bin/env bash
# Automated backup restore verification drill for Pplus.
#
# Restores the latest (or specified) backup into an isolated scratch PostgreSQL
# database or ephemeral postgres:16-alpine container, verifies schema presence and
# runs the exact ledger rebuild drift check across every tenant, exiting non-zero
# on any failure or non-zero drift.
#
# Never touches the production database (`pplus`) or Docker volume (`pplus_pgdata`).

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

log() {
    printf '%s [restore-drill] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

die() {
    log "ERROR: $*"
    exit 1
}

usage() {
    cat <<'EOF'
Usage: restore-drill.sh [--backup <spec>] [--mode docker|server] [--help]

Options:
  --backup <spec>          Backup to verify (default: latest). Passed through to restore.sh.
  --mode docker|server     "docker": spin up an ephemeral postgres:16-alpine container (default
                           when DRILL_ADMIN_DATABASE_URL is unset).
                           "server": create & drop a scratch database on DRILL_ADMIN_DATABASE_URL.
  -h, --help               Show this help.

Environment variables:
  BACKUP_LOCAL_DIR / BACKUP_S3_URI / BACKUP_AGE_KEY_FILE
                           Backup source and decryption key (used by restore.sh).
  DRILL_ADMIN_DATABASE_URL Admin Postgres URL (e.g. .../postgres) used in "server" mode.
  DRILL_PG_IMAGE           Docker image in "docker" mode (default: postgres:16-alpine).
  DRILL_METRICS_FILE       Optional Prometheus textfile path for drill success timestamp.
  DRILL_VERIFY_CMD         Optional extra verification command receiving DRILL_DATABASE_URL.
EOF
}

BACKUP_SPEC="latest"
DRILL_MODE="${DRILL_MODE:-}"

while [ $# -gt 0 ]; do
    case "$1" in
        --backup)
            [ $# -ge 2 ] || die "--backup requires a value"
            BACKUP_SPEC="$2"
            shift 2
            ;;
        --backup=*)
            BACKUP_SPEC="${1#--backup=}"
            shift
            ;;
        --mode)
            [ $# -ge 2 ] || die "--mode requires 'docker' or 'server'"
            DRILL_MODE="$2"
            shift 2
            ;;
        --mode=*)
            DRILL_MODE="${1#--mode=}"
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            die "unknown argument: $1 (use --help)"
            ;;
    esac
done

normalize_pg_url() {
    printf '%s' "$1" | sed -E 's|^postgres(ql)?\+[^:]+://|postgresql://|'
}

replace_db_in_url() {
    local url="$1"
    local new_db="$2"
    local base query
    case "$url" in
        *\?*)
            base="${url%%\?*}"
            query="?${url#*\?}"
            ;;
        *)
            base="$url"
            query=""
            ;;
    esac
    printf '%s/%s%s' "${base%/*}" "$new_db" "$query"
}

if [ -z "$DRILL_MODE" ]; then
    if [ -n "${DRILL_ADMIN_DATABASE_URL:-}" ]; then
        DRILL_MODE="server"
    else
        DRILL_MODE="docker"
    fi
fi

case "$DRILL_MODE" in
    docker|server) ;;
    *) die "invalid --mode '${DRILL_MODE}': expected 'docker' or 'server'" ;;
esac

STAMP="$(date -u +%Y%m%d%H%M%S)"
DRILL_DB="pplus_restore_drill_${STAMP}_$$"
CONTAINER_NAME=""
ADMIN_URL=""
DRILL_URL=""

# Refuse any configuration that could ever target the production database name.
if [ "$DRILL_DB" = "pplus" ]; then
    die "refusing to run restore drill against database 'pplus'"
fi

cleanup() {
    set +e
    if [ -n "$CONTAINER_NAME" ]; then
        log "removing ephemeral container ${CONTAINER_NAME}"
        docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
    elif [ -n "$ADMIN_URL" ]; then
        log "dropping scratch database ${DRILL_DB}"
        psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"${DRILL_DB}\" WITH (FORCE);" >/dev/null 2>&1 || true
    fi
}
trap cleanup EXIT

if [ "$DRILL_MODE" = "docker" ]; then
    command -v docker >/dev/null 2>&1 || die "docker not found in PATH (set DRILL_ADMIN_DATABASE_URL for server mode)"
    command -v psql >/dev/null 2>&1 || die "psql not found in PATH"

    DRILL_PG_IMAGE="${DRILL_PG_IMAGE:-postgres:16-alpine}"
    DRILL_PASSWORD="drill_${STAMP}_$$"
    CONTAINER_NAME="pplus-restore-drill-${STAMP}-$$"

    log "starting ephemeral Postgres container ${CONTAINER_NAME} (${DRILL_PG_IMAGE})"
    docker run -d --rm \
        --name "$CONTAINER_NAME" \
        -e POSTGRES_USER=pplus_migrator \
        -e POSTGRES_PASSWORD="$DRILL_PASSWORD" \
        -e POSTGRES_DB="$DRILL_DB" \
        -p 127.0.0.1:0:5432 \
        "$DRILL_PG_IMAGE" >/dev/null

    HOST_PORT="$(docker port "$CONTAINER_NAME" 5432/tcp | head -n 1 | awk -F: '{print $NF}')"
    [ -n "$HOST_PORT" ] || die "could not determine published port for ${CONTAINER_NAME}"

    DRILL_URL="postgresql://pplus_migrator:${DRILL_PASSWORD}@127.0.0.1:${HOST_PORT}/${DRILL_DB}"

    log "waiting for ephemeral Postgres on 127.0.0.1:${HOST_PORT}"
    ready="false"
    for _ in $(seq 1 30); do
        if docker exec "$CONTAINER_NAME" pg_isready -U pplus_migrator -d "$DRILL_DB" >/dev/null 2>&1; then
            ready="true"
            break
        fi
        sleep 1
    done
    [ "$ready" = "true" ] || die "ephemeral Postgres did not become ready within 30 s"

    # Ensure pplus_app role exists (pg_restore uses --no-acl, but functions/policies may reference roles).
    psql "$DRILL_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pplus_app') THEN
        CREATE ROLE pplus_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
END
$$;
SQL
else
    command -v psql >/dev/null 2>&1 || die "psql not found in PATH"
    [ -n "${DRILL_ADMIN_DATABASE_URL:-}" ] || die "DRILL_ADMIN_DATABASE_URL is required in server mode"
    ADMIN_URL="$(normalize_pg_url "$DRILL_ADMIN_DATABASE_URL")"
    DRILL_URL="$(replace_db_in_url "$ADMIN_URL" "$DRILL_DB")"

    log "creating scratch database ${DRILL_DB}"
    psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${DRILL_DB}\";"
fi

log "running restore.sh into scratch database ${DRILL_DB}"
RESTORE_DATABASE_URL="$DRILL_URL" \
    "${SCRIPT_DIR}/restore.sh" \
    --confirm-db "$DRILL_DB" \
    --backup "$BACKUP_SPEC" \
    --no-clean

log "verifying schema and Alembic revision"
ALEMBIC_REV="$(psql "$DRILL_URL" -v ON_ERROR_STOP=1 -Atc "SELECT version_num FROM public.alembic_version LIMIT 1;")"
[ -n "$ALEMBIC_REV" ] || die "alembic_version table is empty after restore"
log "restored Alembic revision: ${ALEMBIC_REV}"

# Run the exact single-statement ledger drift query from backend/app/modules/ledger/rebuild.py
# across every tenant (respecting FORCE ROW LEVEL SECURITY via transaction-local app.tenant_id).
log "running ledger rebuild check across all tenants"
TENANTS="$(psql "$DRILL_URL" -v ON_ERROR_STOP=1 -Atc "SELECT id || '|' || slug FROM public.tenant ORDER BY slug;")"

TENANT_COUNT=0
TOTAL_DRIFT=0

while IFS='|' read -r tenant_id tenant_slug; do
    [ -n "$tenant_id" ] || continue
    TENANT_COUNT=$(( TENANT_COUNT + 1 ))

    drift_output="$(
        psql "$DRILL_URL" -v ON_ERROR_STOP=1 -v tid="$tenant_id" -AtF '|' <<'SQL'
BEGIN;
SELECT set_config('app.tenant_id', :'tid', true);
WITH ledger AS (
    SELECT item_id, location_id, lot_id, SUM(delta) AS on_hand
      FROM (SELECT item_id, location_to_id AS location_id,
                   COALESCE(lot_id, CAST('00000000-0000-0000-0000-000000000000' AS uuid)) AS lot_id,
                   qty_base AS delta
              FROM stock_move
            UNION ALL
            SELECT item_id, location_from_id,
                   COALESCE(lot_id, CAST('00000000-0000-0000-0000-000000000000' AS uuid)),
                   -qty_base
              FROM stock_move) m
     GROUP BY item_id, location_id, lot_id
)
SELECT COALESCE(l.item_id, b.item_id)         AS item_id,
       COALESCE(l.location_id, b.location_id) AS location_id,
       COALESCE(l.lot_id, b.lot_id)           AS lot_id,
       COALESCE(l.on_hand, 0)                 AS ledger_on_hand,
       COALESCE(b.on_hand, 0)                 AS balance_on_hand
  FROM ledger l
  FULL OUTER JOIN stock_balance b USING (item_id, location_id, lot_id)
 WHERE COALESCE(l.on_hand, 0) <> COALESCE(b.on_hand, 0)
 ORDER BY 1, 2, 3;
COMMIT;
SQL
    )"

    # Filter out the single line returned by `SELECT set_config(...)` (which equals tenant_id).
    drift_rows="$(printf '%s\n' "$drift_output" | awk -v tid="$tenant_id" '$0 != "" && $0 != tid')"
    if [ -n "$drift_rows" ]; then
        drift_count="$(printf '%s\n' "$drift_rows" | wc -l | tr -d '[:space:]')"
        TOTAL_DRIFT=$(( TOTAL_DRIFT + drift_count ))
        log "DRIFT DETECTED for tenant '${tenant_slug}' (${tenant_id}): ${drift_count} row(s)"
        printf '%s\n' "$drift_rows" >&2
    else
        log "tenant '${tenant_slug}': 0 drift rows"
    fi
done <<< "$TENANTS"

if [ "$TOTAL_DRIFT" -gt 0 ]; then
    die "restore drill failed: detected ${TOTAL_DRIFT} total ledger drift row(s)"
fi

# Optional custom verifier hook.
if [ -n "${DRILL_VERIFY_CMD:-}" ]; then
    log "running custom verification command"
    DRILL_DATABASE_URL="$DRILL_URL" bash -c "$DRILL_VERIFY_CMD"
fi

if [ -n "${DRILL_METRICS_FILE:-}" ]; then
    mkdir -p "$(dirname "$DRILL_METRICS_FILE")"
    METRICS_TMP="${DRILL_METRICS_FILE}.tmp.$$"
    NOW_EPOCH="$(date -u +%s)"
    cat >"$METRICS_TMP" <<EOF
# HELP pplus_restore_drill_last_success_timestamp_seconds Unix timestamp of the last successful restore verification drill.
# TYPE pplus_restore_drill_last_success_timestamp_seconds gauge
pplus_restore_drill_last_success_timestamp_seconds ${NOW_EPOCH}
EOF
    chmod 0644 "$METRICS_TMP"
    mv "$METRICS_TMP" "$DRILL_METRICS_FILE"
fi

log "restore drill PASSED (revision=${ALEMBIC_REV}, tenants_checked=${TENANT_COUNT}, drift=0)"

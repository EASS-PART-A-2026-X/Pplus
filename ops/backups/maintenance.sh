#!/usr/bin/env bash
# Scheduled maintenance runner for Pplus (invoked by supercronic, cron, or operators).
#
# Subcommands:
#   backup              Run encrypted off-host pg_dump backup (ops/backups/backup.sh)
#   ledger-check        Call POST /api/v1/admin/ledger/rebuild and verify zero drift
#   assistant-purge     Hard-delete idle assistant conversations and old ai_call rows
#   idempotency-purge   Call POST /api/v1/admin/idempotency/purge
#   restore-drill       Run automated restore verification drill (ops/backups/restore-drill.sh)

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

log() {
    printf '%s [maintenance] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

die() {
    log "ERROR: $*"
    exit 1
}

usage() {
    cat <<'EOF'
Usage: maintenance.sh <subcommand> [args...]

Subcommands:
  backup              Run backup.sh (passes remaining args).
  ledger-check        Run ledger rebuild check via API (POST /api/v1/admin/ledger/rebuild).
                      Exits non-zero if drift_count > 0 or HTTP status != 200.
  assistant-purge     Run assistant retention purge per tenant (python module or RLS SQL).
  idempotency-purge   Purge expired idempotency rows via API (POST /api/v1/admin/idempotency/purge).
  restore-drill       Run restore-drill.sh (passes remaining args).

Environment variables:
  API_BASE_URL              Backend base URL (default: http://api:8000).
  MAINTENANCE_API_TOKEN     Optional Bearer token for API calls.
  MAINTENANCE_API_COOKIE    Optional Cookie header value for session-authenticated API calls.
  MAINTENANCE_TENANTS       Comma-separated tenant slugs for assistant-purge (default: DEV_TENANT_SLUG or pplus).
  ASSISTANT_RETENTION_DAYS  Retention days for assistant-purge (default: 90, must be >= 1).
  ASSISTANT_PURGE_CMD       Optional command override for assistant-purge (e.g. docker compose exec ...).
  DATABASE_URL              Runtime role URL (pplus_app) used for SQL fallback of assistant-purge.
  LEDGER_METRICS_FILE       Optional Prometheus textfile path for pplus_ledger_drift_count.
EOF
}

if [ $# -lt 1 ]; then
    usage >&2
    exit 1
fi

SUBCMD="$1"
shift

API_BASE_URL="${API_BASE_URL:-http://api:8000}"
API_BASE_URL="${API_BASE_URL%/}"
MAINTENANCE_API_TOKEN="${MAINTENANCE_API_TOKEN:-}"
MAINTENANCE_API_COOKIE="${MAINTENANCE_API_COOKIE:-}"

normalize_pg_url() {
    printf '%s' "$1" | sed -E 's|^postgres(ql)?\+[^:]+://|postgresql://|'
}

new_uuid() {
    if [ -r /proc/sys/kernel/random/uuid ]; then
        cat /proc/sys/kernel/random/uuid
    elif command -v uuidgen >/dev/null 2>&1; then
        uuidgen | tr '[:upper:]' '[:lower:]'
    elif command -v python3 >/dev/null 2>&1; then
        python3 -c 'import uuid; print(uuid.uuid4())'
    else
        # Fallback RFC 4122 v4 UUID from /dev/urandom
        od -x /dev/urandom | head -n 1 | awk '{OFS="-"; print $2$3,$4,"4"substr($5,2),"8"substr($6,2),$7$8$9}'
    fi
}

build_curl_auth_args() {
    CURL_AUTH_ARGS=()
    if [ -n "$MAINTENANCE_API_TOKEN" ]; then
        CURL_AUTH_ARGS+=(-H "Authorization: Bearer ${MAINTENANCE_API_TOKEN}")
    fi
    if [ -n "$MAINTENANCE_API_COOKIE" ]; then
        CURL_AUTH_ARGS+=(-H "Cookie: ${MAINTENANCE_API_COOKIE}")
    fi
}

run_ledger_check() {
    command -v curl >/dev/null 2>&1 || die "curl not found in PATH"
    local idem_key body http_code drift_count
    idem_key="$(new_uuid)"
    build_curl_auth_args

    log "invoking POST ${API_BASE_URL}/api/v1/admin/ledger/rebuild"
    local tmp_body
    tmp_body="$(mktemp)"
    trap 'rm -f "$tmp_body"' RETURN

    http_code="$(
        curl -sS --max-time 120 \
            -o "$tmp_body" \
            -w '%{http_code}' \
            -X POST \
            -H "Idempotency-Key: ${idem_key}" \
            "${CURL_AUTH_ARGS[@]}" \
            "${API_BASE_URL}/api/v1/admin/ledger/rebuild"
    )"

    body="$(cat "$tmp_body")"
    if [ "$http_code" != "200" ]; then
        die "ledger rebuild returned HTTP ${http_code}: ${body}"
    fi

    if command -v jq >/dev/null 2>&1; then
        drift_count="$(printf '%s' "$body" | jq -r '.drift_count // empty')"
    else
        drift_count="$(printf '%s' "$body" | sed -nE 's/.*"drift_count"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p')"
    fi

    if [ -z "$drift_count" ]; then
        die "could not parse drift_count from response: ${body}"
    fi

    if [ -n "${LEDGER_METRICS_FILE:-}" ]; then
        mkdir -p "$(dirname "$LEDGER_METRICS_FILE")"
        local metrics_tmp="${LEDGER_METRICS_FILE}.tmp.$$"
        local now_epoch
        now_epoch="$(date -u +%s)"
        cat >"$metrics_tmp" <<EOF
# HELP pplus_ledger_drift_count Number of balance keys where stock_balance disagrees with stock_move on the latest check.
# TYPE pplus_ledger_drift_count gauge
pplus_ledger_drift_count ${drift_count}
# HELP pplus_ledger_check_last_timestamp_seconds Unix timestamp of the last ledger rebuild check.
# TYPE pplus_ledger_check_last_timestamp_seconds gauge
pplus_ledger_check_last_timestamp_seconds ${now_epoch}
EOF
        chmod 0644 "$metrics_tmp"
        mv "$metrics_tmp" "$LEDGER_METRICS_FILE"
    fi

    if [ "$drift_count" != "0" ]; then
        die "LEDGER DRIFT DETECTED: drift_count=${drift_count} (see docs/ops/ledger-drift.md)"
    fi

    log "ledger check passed: drift_count=0"
}

run_idempotency_purge() {
    command -v curl >/dev/null 2>&1 || die "curl not found in PATH"
    local body http_code tmp_body
    build_curl_auth_args

    log "invoking POST ${API_BASE_URL}/api/v1/admin/idempotency/purge"
    tmp_body="$(mktemp)"
    trap 'rm -f "$tmp_body"' RETURN

    http_code="$(
        curl -sS --max-time 60 \
            -o "$tmp_body" \
            -w '%{http_code}' \
            -X POST \
            "${CURL_AUTH_ARGS[@]}" \
            "${API_BASE_URL}/api/v1/admin/idempotency/purge"
    )"

    body="$(cat "$tmp_body")"
    if [ "$http_code" != "200" ]; then
        die "idempotency purge returned HTTP ${http_code}: ${body}"
    fi

    log "idempotency purge succeeded: ${body}"
}

run_assistant_purge() {
    local days="${ASSISTANT_RETENTION_DAYS:-90}"
    local tenants_csv="${MAINTENANCE_TENANTS:-${DEV_TENANT_SLUG:-pplus}}"

    case "$days" in
        ''|*[!0-9]*) die "ASSISTANT_RETENTION_DAYS must be a positive integer, got '${days}'" ;;
    esac
    if [ "$days" -lt 1 ]; then
        die "ASSISTANT_RETENTION_DAYS must be >= 1"
    fi

    # 1. Explicit command override (e.g. `docker compose exec -T api python -m app.modules.assistant.purge`).
    if [ -n "${ASSISTANT_PURGE_CMD:-}" ]; then
        log "running ASSISTANT_PURGE_CMD for tenants=${tenants_csv} days=${days}"
        MAINTENANCE_TENANTS="$tenants_csv" ASSISTANT_RETENTION_DAYS="$days" bash -c "$ASSISTANT_PURGE_CMD"
        return 0
    fi

    # 2. Direct Python backend module when running inside/alongside backend.
    if command -v python3 >/dev/null 2>&1 && python3 -c "import app.modules.assistant.purge" >/dev/null 2>&1; then
        local py_args=(--days "$days")
        local old_ifs="$IFS"
        IFS=','
        for slug in $tenants_csv; do
            slug="$(printf '%s' "$slug" | tr -d '[:space:]')"
            [ -n "$slug" ] && py_args+=(--tenant "$slug")
        done
        IFS="$old_ifs"
        log "running python3 -m app.modules.assistant.purge (${tenants_csv}, days=${days})"
        python3 -m app.modules.assistant.purge "${py_args[@]}"
        return 0
    fi

    # 3. RLS-scoped SQL fallback as runtime role pplus_app (mirrors app.modules.assistant.purge).
    [ -n "${DATABASE_URL:-}" ] || die "assistant-purge requires ASSISTANT_PURGE_CMD, backend python environment, or DATABASE_URL"
    command -v psql >/dev/null 2>&1 || die "psql not found in PATH"

    local db_url
    db_url="$(normalize_pg_url "$DATABASE_URL")"

    local old_ifs="$IFS"
    IFS=','
    for slug in $tenants_csv; do
        slug="$(printf '%s' "$slug" | tr -d '[:space:]')"
        [ -n "$slug" ] || continue
        log "purging idle assistant conversations and ai_call rows (tenant=${slug}, days=${days})"
        psql "$db_url" -v ON_ERROR_STOP=1 -v slug="$slug" -v days="$days" -At <<'SQL'
BEGIN;
SELECT set_config('pplus.purge_slug', :'slug', true);
SELECT set_config('pplus.purge_days', :'days', true);
DO $$
DECLARE
    v_slug text := current_setting('pplus.purge_slug');
    v_days int := current_setting('pplus.purge_days')::int;
    v_tid uuid;
    v_cutoff timestamptz := now() - make_interval(days => v_days);
    v_conv_count int := 0;
    v_call_count int := 0;
BEGIN
    v_tid := tenant_id_by_slug(v_slug);
    IF v_tid IS NULL THEN
        RAISE EXCEPTION 'tenant % does not exist', v_slug;
    END IF;
    PERFORM set_config('app.tenant_id', v_tid::text, true);

    WITH idle_convs AS (
        SELECT c.id
          FROM assistant_conversation c
         WHERE c.updated_at < v_cutoff
           AND NOT EXISTS (
               SELECT 1
                 FROM assistant_turn t
                WHERE t.conversation_id = c.id
                  AND (t.started_at >= v_cutoff OR t.status = 'running')
           )
    ),
    deleted_convs AS (
        DELETE FROM assistant_conversation c
         USING idle_convs i
         WHERE c.id = i.id
           AND c.updated_at < v_cutoff
        RETURNING c.id
    )
    SELECT count(*) INTO v_conv_count FROM deleted_convs;

    WITH deleted_calls AS (
        DELETE FROM ai_call
         WHERE created_at < v_cutoff
        RETURNING id
    )
    SELECT count(*) INTO v_call_count FROM deleted_calls;

    RAISE NOTICE 'purged tenant %: % conversations, % ai calls', v_slug, v_conv_count, v_call_count;
END
$$;
COMMIT;
SQL
    done
    IFS="$old_ifs"
}

case "$SUBCMD" in
    backup)
        exec "${SCRIPT_DIR}/backup.sh" "$@"
        ;;
    ledger-check)
        run_ledger_check "$@"
        ;;
    assistant-purge)
        run_assistant_purge "$@"
        ;;
    idempotency-purge)
        run_idempotency_purge "$@"
        ;;
    restore-drill)
        exec "${SCRIPT_DIR}/restore-drill.sh" "$@"
        ;;
    -h|--help|help)
        usage
        exit 0
        ;;
    *)
        die "unknown subcommand: ${SUBCMD} (use --help)"
        ;;
esac

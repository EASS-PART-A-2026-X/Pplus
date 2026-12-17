#!/usr/bin/env bash
# Nightly / on-demand encrypted off-host PostgreSQL backup for Pplus.
#
# Required:
#   - Database connection: MIGRATION_DATABASE_URL (or PGHOST + PGDATABASE + libpq vars)
#   - Destination: BACKUP_S3_URI (s3://bucket/prefix) and/or BACKUP_LOCAL_DIR (/path)
#   - Encryption (required when APP_ENV=production unless BACKUP_ALLOW_UNENCRYPTED=true):
#       BACKUP_AGE_RECIPIENT (single or comma/space-separated age1... recipients)
#       or BACKUP_AGE_RECIPIENTS_FILE (path to age recipients file)
#
# Optional:
#   - BACKUP_PREFIX             Filename prefix (default: pplus)
#   - BACKUP_RETENTION_DAYS     Days to keep backups (default: 30)
#   - BACKUP_S3_ENDPOINT_URL    Custom S3 endpoint (Cloudflare R2, Backblaze B2, MinIO)
#   - BACKUP_METRICS_FILE       Prometheus textfile collector output (.prom)
#   - BACKUP_HEARTBEAT_URL      Dead-man switch URL pinged on success
#   - BACKUP_HEARTBEAT_STRICT   If "true", fail backup when heartbeat ping fails (default: false)

set -euo pipefail
umask 077

log() {
    printf '%s [backup] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

die() {
    log "ERROR: $*"
    exit 1
}

usage() {
    cat <<'EOF'
Usage: backup.sh [--help]

Environment variables:
  MIGRATION_DATABASE_URL     PostgreSQL URL (postgresql:// or postgresql+asyncpg://).
                             Falls back to standard PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE.
  APP_ENV                    Environment name (default: development). When "production",
                             encryption is mandatory unless BACKUP_ALLOW_UNENCRYPTED=true.
  BACKUP_AGE_RECIPIENT       age public key recipient(s), space or comma separated.
  BACKUP_AGE_RECIPIENTS_FILE File containing age recipients (alternative to BACKUP_AGE_RECIPIENT).
  BACKUP_ALLOW_UNENCRYPTED   Explicitly allow unencrypted backups in production ("true").
  BACKUP_S3_URI              Off-host destination, e.g. s3://bucket/pplus-backups.
  BACKUP_S3_ENDPOINT_URL     Optional S3-compatible endpoint URL (R2/B2/MinIO).
  BACKUP_LOCAL_DIR           Local destination directory (for local/test drills or dual target).
  BACKUP_PREFIX              Backup filename prefix (default: pplus).
  BACKUP_RETENTION_DAYS      Number of days to retain backups (default: 30).
  BACKUP_METRICS_FILE        Path to write Prometheus textfile metrics.
  BACKUP_HEARTBEAT_URL       Optional dead-man switch URL pinged after upload succeeds.
EOF
}

if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
    usage
    exit 0
fi

APP_ENV="${APP_ENV:-development}"
BACKUP_PREFIX="${BACKUP_PREFIX:-pplus}"
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
BACKUP_AGE_RECIPIENT="${BACKUP_AGE_RECIPIENT:-}"
BACKUP_AGE_RECIPIENTS_FILE="${BACKUP_AGE_RECIPIENTS_FILE:-}"
BACKUP_ALLOW_UNENCRYPTED="${BACKUP_ALLOW_UNENCRYPTED:-false}"
BACKUP_S3_URI="${BACKUP_S3_URI:-}"
BACKUP_S3_ENDPOINT_URL="${BACKUP_S3_ENDPOINT_URL:-}"
BACKUP_LOCAL_DIR="${BACKUP_LOCAL_DIR:-}"
BACKUP_METRICS_FILE="${BACKUP_METRICS_FILE:-}"
BACKUP_HEARTBEAT_URL="${BACKUP_HEARTBEAT_URL:-}"
BACKUP_HEARTBEAT_STRICT="${BACKUP_HEARTBEAT_STRICT:-false}"

# Validate retention days is a positive integer.
case "$BACKUP_RETENTION_DAYS" in
    ''|*[!0-9]*)
        die "BACKUP_RETENTION_DAYS must be a positive integer, got '${BACKUP_RETENTION_DAYS}'"
        ;;
esac
if [ "$BACKUP_RETENTION_DAYS" -lt 1 ]; then
    die "BACKUP_RETENTION_DAYS must be >= 1"
fi

# Enforce encryption in production unless explicitly overridden.
ENCRYPT="false"
if [ -n "$BACKUP_AGE_RECIPIENT" ] || [ -n "$BACKUP_AGE_RECIPIENTS_FILE" ]; then
    ENCRYPT="true"
elif [ "$APP_ENV" = "production" ] && [ "$BACKUP_ALLOW_UNENCRYPTED" != "true" ]; then
    die "refusing unencrypted backup in APP_ENV=production: set BACKUP_AGE_RECIPIENT (or BACKUP_AGE_RECIPIENTS_FILE), or explicitly set BACKUP_ALLOW_UNENCRYPTED=true"
fi

if [ -n "$BACKUP_AGE_RECIPIENTS_FILE" ] && [ ! -r "$BACKUP_AGE_RECIPIENTS_FILE" ]; then
    die "BACKUP_AGE_RECIPIENTS_FILE is not readable: ${BACKUP_AGE_RECIPIENTS_FILE}"
fi

# Require at least one destination.
if [ -z "$BACKUP_S3_URI" ] && [ -z "$BACKUP_LOCAL_DIR" ]; then
    die "no backup destination configured: set BACKUP_S3_URI and/or BACKUP_LOCAL_DIR"
fi

if [ -n "$BACKUP_S3_URI" ]; then
    case "$BACKUP_S3_URI" in
        s3://*) ;;
        *) die "BACKUP_S3_URI must start with s3://, got '${BACKUP_S3_URI}'" ;;
    esac
fi

# Normalize SQLAlchemy-style PostgreSQL URL (postgresql+asyncpg:// -> postgresql://).
normalize_pg_url() {
    printf '%s' "$1" | sed -E 's|^postgres(ql)?\+[^:]+://|postgresql://|'
}

DB_URL=""
if [ -n "${MIGRATION_DATABASE_URL:-}" ]; then
    DB_URL="$(normalize_pg_url "$MIGRATION_DATABASE_URL")"
elif [ -z "${PGDATABASE:-}" ]; then
    die "no database configured: set MIGRATION_DATABASE_URL or PGHOST/PGDATABASE"
fi

command -v pg_dump >/dev/null 2>&1 || die "pg_dump not found in PATH"
if [ "$ENCRYPT" = "true" ]; then
    command -v age >/dev/null 2>&1 || die "age not found in PATH (required for encryption)"
fi
if [ -n "$BACKUP_S3_URI" ]; then
    command -v aws >/dev/null 2>&1 || die "aws CLI not found in PATH (required for BACKUP_S3_URI)"
fi

TMP_DIR="$(mktemp -d)"
cleanup() {
    rm -rf "$TMP_DIR"
}
trap cleanup EXIT

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RAW_NAME="${BACKUP_PREFIX}-${TIMESTAMP}.dump"
RAW_PATH="${TMP_DIR}/${RAW_NAME}"

log "starting pg_dump (${RAW_NAME})"
if [ -n "$DB_URL" ]; then
    pg_dump -Fc --no-owner --no-acl --file="$RAW_PATH" --dbname="$DB_URL"
else
    pg_dump -Fc --no-owner --no-acl --file="$RAW_PATH"
fi

if [ ! -s "$RAW_PATH" ]; then
    die "pg_dump produced an empty archive"
fi

FINAL_NAME="$RAW_NAME"
FINAL_PATH="$RAW_PATH"

if [ "$ENCRYPT" = "true" ]; then
    FINAL_NAME="${RAW_NAME}.age"
    FINAL_PATH="${TMP_DIR}/${FINAL_NAME}"
    AGE_ARGS=(--encrypt)
    if [ -n "$BACKUP_AGE_RECIPIENTS_FILE" ]; then
        AGE_ARGS+=(-R "$BACKUP_AGE_RECIPIENTS_FILE")
    fi
    if [ -n "$BACKUP_AGE_RECIPIENT" ]; then
        # Split on commas or whitespace without globbing.
        OLD_IFS="$IFS"
        IFS=', 	'
        set -f
        for recipient in $BACKUP_AGE_RECIPIENT; do
            if [ -n "$recipient" ]; then
                AGE_ARGS+=(-r "$recipient")
            fi
        done
        set +f
        IFS="$OLD_IFS"
    fi
    log "encrypting backup with age -> ${FINAL_NAME}"
    age "${AGE_ARGS[@]}" -o "$FINAL_PATH" "$RAW_PATH"
    rm -f "$RAW_PATH"
    if [ ! -s "$FINAL_PATH" ]; then
        die "age encryption produced an empty file"
    fi
else
    log "WARNING: creating unencrypted backup (APP_ENV=${APP_ENV})"
fi

SIZE_BYTES="$(wc -c < "$FINAL_PATH" | tr -d '[:space:]')"
log "backup artifact ready: ${FINAL_NAME} (${SIZE_BYTES} bytes)"

# Build optional AWS endpoint arguments.
AWS_ARGS=()
if [ -n "$BACKUP_S3_ENDPOINT_URL" ]; then
    AWS_ARGS+=(--endpoint-url "$BACKUP_S3_ENDPOINT_URL")
fi

# Compute UTC cutoff YYYYMMDD for retention pruning (portable across GNU date and BusyBox date).
compute_cutoff_ymd() {
    local days="$1"
    local now_epoch cutoff_epoch
    now_epoch="$(date -u +%s)"
    cutoff_epoch=$(( now_epoch - days * 86400 ))
    if date -u -d "@${cutoff_epoch}" +%Y%m%d >/dev/null 2>&1; then
        date -u -d "@${cutoff_epoch}" +%Y%m%d
    elif date -u -D %s -d "${cutoff_epoch}" +%Y%m%d >/dev/null 2>&1; then
        date -u -D %s -d "${cutoff_epoch}" +%Y%m%d
    else
        # macOS / BSD fallback
        date -u -r "${cutoff_epoch}" +%Y%m%d
    fi
}

CUTOFF_YMD="$(compute_cutoff_ymd "$BACKUP_RETENTION_DAYS")"

# Store locally when BACKUP_LOCAL_DIR is configured.
if [ -n "$BACKUP_LOCAL_DIR" ]; then
    mkdir -p "$BACKUP_LOCAL_DIR"
    LOCAL_TMP="${BACKUP_LOCAL_DIR}/.${FINAL_NAME}.tmp.$$"
    LOCAL_DEST="${BACKUP_LOCAL_DIR}/${FINAL_NAME}"
    cp "$FINAL_PATH" "$LOCAL_TMP"
    mv "$LOCAL_TMP" "$LOCAL_DEST"
    log "wrote local backup: ${LOCAL_DEST}"

    # Prune expired local backups by mtime AND filename timestamp.
    find "$BACKUP_LOCAL_DIR" -maxdepth 1 -type f -name "${BACKUP_PREFIX}-*.dump*" \
        -mtime "+${BACKUP_RETENTION_DAYS}" -delete
    for f in "${BACKUP_LOCAL_DIR}/${BACKUP_PREFIX}"-*.dump*; do
        [ -f "$f" ] || continue
        base="$(basename "$f")"
        # Extract YYYYMMDD from <prefix>-YYYYMMDDTHHMMSSZ.dump[.age]
        file_ymd="$(printf '%s' "$base" | sed -nE "s|^${BACKUP_PREFIX}-([0-9]{8})T[0-9]{6}Z\.dump(\.age)?$|\1|p")"
        if [ -n "$file_ymd" ] && [ "$file_ymd" -lt "$CUTOFF_YMD" ]; then
            rm -f "$f"
            log "pruned expired local backup: ${base}"
        fi
    done
fi

# Upload to S3-compatible off-host storage when BACKUP_S3_URI is configured.
if [ -n "$BACKUP_S3_URI" ]; then
    S3_BASE="${BACKUP_S3_URI%/}"
    S3_DEST="${S3_BASE}/${FINAL_NAME}"
    log "uploading to ${S3_DEST}"
    aws s3 cp "${AWS_ARGS[@]}" "$FINAL_PATH" "$S3_DEST" --only-show-errors

    # Prune expired remote backups matching <prefix>-YYYYMMDDTHHMMSSZ.dump[.age].
    log "pruning remote backups older than ${BACKUP_RETENTION_DAYS} days (cutoff ${CUTOFF_YMD})"
    while IFS= read -r line; do
        key="$(printf '%s\n' "$line" | awk '{print $4}')"
        [ -n "$key" ] || continue
        file_ymd="$(printf '%s' "$key" | sed -nE "s|^${BACKUP_PREFIX}-([0-9]{8})T[0-9]{6}Z\.dump(\.age)?$|\1|p")"
        if [ -n "$file_ymd" ] && [ "$file_ymd" -lt "$CUTOFF_YMD" ]; then
            log "pruning expired remote backup: ${S3_BASE}/${key}"
            aws s3 rm "${AWS_ARGS[@]}" "${S3_BASE}/${key}" --only-show-errors
        fi
    done < <(aws s3 ls "${AWS_ARGS[@]}" "${S3_BASE}/" || true)
fi

SUCCESS_EPOCH="$(date -u +%s)"

# Write Prometheus textfile collector metrics atomically.
if [ -n "$BACKUP_METRICS_FILE" ]; then
    mkdir -p "$(dirname "$BACKUP_METRICS_FILE")"
    METRICS_TMP="${BACKUP_METRICS_FILE}.tmp.$$"
    cat >"$METRICS_TMP" <<EOF
# HELP pplus_backup_last_success_timestamp_seconds Unix timestamp of the last successful database backup.
# TYPE pplus_backup_last_success_timestamp_seconds gauge
pplus_backup_last_success_timestamp_seconds ${SUCCESS_EPOCH}
# HELP pplus_backup_last_size_bytes Size in bytes of the last successful database backup artifact.
# TYPE pplus_backup_last_size_bytes gauge
pplus_backup_last_size_bytes ${SIZE_BYTES}
EOF
    chmod 0644 "$METRICS_TMP"
    mv "$METRICS_TMP" "$BACKUP_METRICS_FILE"
    log "updated Prometheus metrics: ${BACKUP_METRICS_FILE}"
fi

# Ping optional dead-man switch heartbeat.
if [ -n "$BACKUP_HEARTBEAT_URL" ]; then
    if command -v curl >/dev/null 2>&1; then
        if ! curl -fsS --max-time 10 --retry 3 "$BACKUP_HEARTBEAT_URL" >/dev/null; then
            if [ "$BACKUP_HEARTBEAT_STRICT" = "true" ]; then
                die "heartbeat ping failed"
            fi
            log "WARNING: heartbeat ping failed (backup itself succeeded)"
        else
            log "heartbeat ping succeeded"
        fi
    else
        log "WARNING: curl not found; skipping heartbeat ping"
    fi
fi

log "backup complete: ${FINAL_NAME}"

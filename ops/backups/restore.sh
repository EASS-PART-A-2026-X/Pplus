#!/usr/bin/env bash
# Encrypted PostgreSQL backup restore for Pplus with mandatory target-DB safety guard.
#
# Safety:
#   Refuses to run unless --confirm-db <name> is provided AND matches the database name
#   in RESTORE_DATABASE_URL (or PGDATABASE). Never silently overwrites production.
#
# Usage:
#   RESTORE_DATABASE_URL=postgresql://pplus_migrator:...@host:5432/pplus_staging \
#   BACKUP_AGE_KEY_FILE=/secure/pplus-backup.key \
#   BACKUP_S3_URI=s3://bucket/pplus-backups \
#   ./restore.sh --confirm-db pplus_staging [--backup latest|<filename>|<path>|<s3://...>]

set -euo pipefail
umask 077

log() {
    printf '%s [restore] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

die() {
    log "ERROR: $*"
    exit 1
}

usage() {
    cat <<'EOF'
Usage: restore.sh --confirm-db <db_name> [options]

Required:
  --confirm-db <name>      Safety guard: must exactly match the target database name.

Options:
  --backup <spec>          Backup to restore: "latest" (default), filename within
                           BACKUP_LOCAL_DIR / BACKUP_S3_URI, local file path, or s3:// URI.
  --target-url <url>       Target PostgreSQL URL (overrides RESTORE_DATABASE_URL).
  --no-clean               Do not pass --clean --if-exists to pg_restore (for empty DBs).
  -h, --help               Show this help.

Environment variables:
  RESTORE_DATABASE_URL     Target PostgreSQL connection URL (or use PGDATABASE/PGHOST/...).
  BACKUP_AGE_KEY_FILE      Path to age private identity key (required for .age backups).
  BACKUP_S3_URI            S3 bucket/prefix to fetch from when --backup is a name or "latest".
  BACKUP_S3_ENDPOINT_URL   Optional S3-compatible endpoint URL (R2/B2/MinIO).
  BACKUP_LOCAL_DIR         Local directory to fetch from when --backup is a name or "latest".
  BACKUP_PREFIX            Backup filename prefix used for "latest" discovery (default: pplus).
EOF
}

CONFIRM_DB=""
BACKUP_SPEC="latest"
TARGET_URL="${RESTORE_DATABASE_URL:-}"
CLEAN_FLAG="true"

while [ $# -gt 0 ]; do
    case "$1" in
        --confirm-db)
            [ $# -ge 2 ] || die "--confirm-db requires a database name"
            CONFIRM_DB="$2"
            shift 2
            ;;
        --confirm-db=*)
            CONFIRM_DB="${1#--confirm-db=}"
            shift
            ;;
        --backup)
            [ $# -ge 2 ] || die "--backup requires a value"
            BACKUP_SPEC="$2"
            shift 2
            ;;
        --backup=*)
            BACKUP_SPEC="${1#--backup=}"
            shift
            ;;
        --target-url)
            [ $# -ge 2 ] || die "--target-url requires a URL"
            TARGET_URL="$2"
            shift 2
            ;;
        --target-url=*)
            TARGET_URL="${1#--target-url=}"
            shift
            ;;
        --no-clean)
            CLEAN_FLAG="false"
            shift
            ;;
        --clean)
            CLEAN_FLAG="true"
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

# Mandatory safety guard: refuse to proceed without --confirm-db.
if [ -z "$CONFIRM_DB" ]; then
    die "refusing to restore without --confirm-db <target_db_name> safety guard"
fi

normalize_pg_url() {
    printf '%s' "$1" | sed -E 's|^postgres(ql)?\+[^:]+://|postgresql://|'
}

extract_db_name_from_url() {
    # Strip scheme://authority/ and any ?query or #fragment.
    local url="$1"
    local without_scheme path
    without_scheme="${url#*://}"
    case "$without_scheme" in
        */*) path="${without_scheme#*/}" ;;
        *) path="" ;;
    esac
    path="${path%%\?*}"
    path="${path%%\#*}"
    printf '%s' "$path"
}

TARGET_DB=""
if [ -n "$TARGET_URL" ]; then
    TARGET_URL="$(normalize_pg_url "$TARGET_URL")"
    TARGET_DB="$(extract_db_name_from_url "$TARGET_URL")"
elif [ -n "${PGDATABASE:-}" ]; then
    TARGET_DB="$PGDATABASE"
else
    die "no target database configured: set RESTORE_DATABASE_URL (or --target-url or PGDATABASE)"
fi

if [ -z "$TARGET_DB" ]; then
    die "could not determine target database name from RESTORE_DATABASE_URL"
fi

if [ "$CONFIRM_DB" != "$TARGET_DB" ]; then
    die "database name mismatch: --confirm-db='${CONFIRM_DB}' does not match target database '${TARGET_DB}'"
fi

BACKUP_PREFIX="${BACKUP_PREFIX:-pplus}"
BACKUP_S3_URI="${BACKUP_S3_URI:-}"
BACKUP_S3_ENDPOINT_URL="${BACKUP_S3_ENDPOINT_URL:-}"
BACKUP_LOCAL_DIR="${BACKUP_LOCAL_DIR:-}"
BACKUP_AGE_KEY_FILE="${BACKUP_AGE_KEY_FILE:-}"

AWS_ARGS=()
if [ -n "$BACKUP_S3_ENDPOINT_URL" ]; then
    AWS_ARGS+=(--endpoint-url "$BACKUP_S3_ENDPOINT_URL")
fi

TMP_DIR="$(mktemp -d)"
cleanup() {
    rm -rf "$TMP_DIR"
}
trap cleanup EXIT

FETCHED_PATH=""
SOURCE_DESC=""

# Resolve and fetch the requested backup artifact.
if [ "$BACKUP_SPEC" != "latest" ] && [ -f "$BACKUP_SPEC" ]; then
    FETCHED_PATH="$BACKUP_SPEC"
    SOURCE_DESC="$BACKUP_SPEC"
elif [ "${BACKUP_SPEC#s3://}" != "$BACKUP_SPEC" ]; then
    command -v aws >/dev/null 2>&1 || die "aws CLI not found in PATH"
    base_name="$(basename "$BACKUP_SPEC")"
    FETCHED_PATH="${TMP_DIR}/${base_name}"
    log "downloading ${BACKUP_SPEC}"
    aws s3 cp "${AWS_ARGS[@]}" "$BACKUP_SPEC" "$FETCHED_PATH" --only-show-errors
    SOURCE_DESC="$BACKUP_SPEC"
elif [ -n "$BACKUP_LOCAL_DIR" ]; then
    [ -d "$BACKUP_LOCAL_DIR" ] || die "BACKUP_LOCAL_DIR does not exist: ${BACKUP_LOCAL_DIR}"
    if [ "$BACKUP_SPEC" = "latest" ]; then
        # Timestamped filenames sort chronologically.
        latest_file=""
        for f in "${BACKUP_LOCAL_DIR}/${BACKUP_PREFIX}"-*.dump*; do
            [ -f "$f" ] || continue
            latest_file="$f"
        done
        [ -n "$latest_file" ] || die "no backups matching ${BACKUP_PREFIX}-*.dump* found in ${BACKUP_LOCAL_DIR}"
        FETCHED_PATH="$latest_file"
    else
        FETCHED_PATH="${BACKUP_LOCAL_DIR}/${BACKUP_SPEC}"
        [ -f "$FETCHED_PATH" ] || die "backup not found in BACKUP_LOCAL_DIR: ${FETCHED_PATH}"
    fi
    SOURCE_DESC="$FETCHED_PATH"
elif [ -n "$BACKUP_S3_URI" ]; then
    command -v aws >/dev/null 2>&1 || die "aws CLI not found in PATH"
    S3_BASE="${BACKUP_S3_URI%/}"
    if [ "$BACKUP_SPEC" = "latest" ]; then
        latest_key="$(
            aws s3 ls "${AWS_ARGS[@]}" "${S3_BASE}/" \
                | awk '{print $4}' \
                | grep -E "^${BACKUP_PREFIX}-[0-9]{8}T[0-9]{6}Z\.dump(\.age)?$" \
                | sort \
                | tail -n 1 || true
        )"
        [ -n "$latest_key" ] || die "no backups matching ${BACKUP_PREFIX}-*.dump* found in ${S3_BASE}/"
        remote_uri="${S3_BASE}/${latest_key}"
    else
        remote_uri="${S3_BASE}/${BACKUP_SPEC}"
        latest_key="$(basename "$BACKUP_SPEC")"
    fi
    FETCHED_PATH="${TMP_DIR}/${latest_key}"
    log "downloading ${remote_uri}"
    aws s3 cp "${AWS_ARGS[@]}" "$remote_uri" "$FETCHED_PATH" --only-show-errors
    SOURCE_DESC="$remote_uri"
else
    die "cannot locate backup '${BACKUP_SPEC}': set BACKUP_LOCAL_DIR or BACKUP_S3_URI, or pass a file path / s3:// URI"
fi

[ -s "$FETCHED_PATH" ] || die "backup file is missing or empty: ${FETCHED_PATH}"

RESTORE_FILE="$FETCHED_PATH"
case "$FETCHED_PATH" in
    *.age)
        if [ -z "$BACKUP_AGE_KEY_FILE" ]; then
            die "backup is encrypted (.age) but BACKUP_AGE_KEY_FILE is not set"
        fi
        if [ ! -r "$BACKUP_AGE_KEY_FILE" ]; then
            die "BACKUP_AGE_KEY_FILE is not readable: ${BACKUP_AGE_KEY_FILE}"
        fi
        command -v age >/dev/null 2>&1 || die "age not found in PATH (required to decrypt .age backup)"
        RESTORE_FILE="${TMP_DIR}/decrypted.dump"
        log "decrypting $(basename "$FETCHED_PATH")"
        age --decrypt -i "$BACKUP_AGE_KEY_FILE" -o "$RESTORE_FILE" "$FETCHED_PATH"
        [ -s "$RESTORE_FILE" ] || die "decrypted dump is empty"
        ;;
esac

command -v pg_restore >/dev/null 2>&1 || die "pg_restore not found in PATH"

PG_RESTORE_ARGS=(--no-owner --no-acl --single-transaction --exit-on-error)
if [ "$CLEAN_FLAG" = "true" ]; then
    PG_RESTORE_ARGS+=(--clean --if-exists)
fi

log "restoring $(basename "$SOURCE_DESC") into database '${TARGET_DB}'"
if [ -n "$TARGET_URL" ]; then
    pg_restore "${PG_RESTORE_ARGS[@]}" --dbname="$TARGET_URL" "$RESTORE_FILE"
else
    pg_restore "${PG_RESTORE_ARGS[@]}" --dbname="$TARGET_DB" "$RESTORE_FILE"
fi

log "restore succeeded into database '${TARGET_DB}' from $(basename "$SOURCE_DESC")"

# Pplus Backup & Maintenance Container

Lightweight non-root `postgres:16-alpine` container (`age`, `aws-cli`, `curl`, `jq`, `supercronic`) that runs nightly encrypted off-host `pg_dump` backups and daily maintenance tasks.

## Files

| File | Purpose |
| --- | --- |
| `backup.sh` | Runs `pg_dump -Fc --no-owner --no-acl`, encrypts with `age`, uploads to S3/R2/B2 (and/or local dir), prunes backups older than `BACKUP_RETENTION_DAYS`, writes Prometheus textfile metrics, and pings `BACKUP_HEARTBEAT_URL`. |
| `restore.sh` | Downloads a named or `latest` backup, decrypts `.age` with `BACKUP_AGE_KEY_FILE`, and restores via `pg_restore`. Requires `--confirm-db <name>` matching the target database. |
| `restore-drill.sh` | Automated verification drill: restores the latest backup into an isolated scratch Postgres database or ephemeral container and runs the exact ledger rebuild drift check across all tenants. |
| `maintenance.sh` | Dispatcher for scheduled jobs: `backup`, `ledger-check`, `assistant-purge`, `idempotency-purge`, `restore-drill`. |
| `crontab` | Default UTC schedule executed by `supercronic` (`02:00` backup, `02:30` ledger-check, `03:00` assistant-purge, `03:15` idempotency-purge). |
| `Dockerfile` | Non-root (`uid 10001`) image running `supercronic /etc/pplus/crontab`. |

## Build

```bash
docker build -t pplus-backups:local ./ops/backups
```

## Quick Test (Local Unencrypted Drill)

```bash
# Run a one-off local backup in development mode
docker run --rm \
  -e APP_ENV=development \
  -e MIGRATION_DATABASE_URL="postgresql://pplus_migrator:secret@host.docker.internal:5432/pplus" \
  -e BACKUP_LOCAL_DIR=/var/lib/pplus-backups \
  -v /tmp/pplus-backups:/var/lib/pplus-backups \
  --entrypoint /usr/local/bin/backup.sh \
  pplus-backups:local
```

## Production Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `APP_ENV` | Yes (`production`) | Enforces `age` encryption unless `BACKUP_ALLOW_UNENCRYPTED=true`. |
| `MIGRATION_DATABASE_URL` | Yes | PostgreSQL URL for `pplus_migrator` (`postgresql+asyncpg://` is normalized automatically). |
| `DATABASE_URL` | For `assistant-purge` | Runtime `pplus_app` URL used by RLS-scoped SQL purge fallback. |
| `BACKUP_AGE_RECIPIENT` | Yes in prod | Public `age1...` recipient key (or mount `BACKUP_AGE_RECIPIENTS_FILE`). Never place the private key on the production host. |
| `BACKUP_S3_URI` | Yes in prod | Off-host destination, e.g. `s3://pplus-prod-backups/pg`. |
| `BACKUP_S3_ENDPOINT_URL` | R2 / B2 / MinIO | S3-compatible endpoint, e.g. `https://<account>.r2.cloudflarestorage.com`. |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_DEFAULT_REGION` | With S3 | Scoped credentials for the backup bucket. |
| `BACKUP_RETENTION_DAYS` | No (default `30`) | Days to keep backups before pruning. |
| `BACKUP_METRICS_FILE` | No | Output `.prom` file for `node_exporter` textfile collector (`/var/lib/pplus-metrics/pplus_backup.prom`). |
| `BACKUP_HEARTBEAT_URL` | Recommended | Dead-man switch URL (e.g. Healthchecks.io) pinged after each successful backup. |
| `API_BASE_URL` | For `ledger-check` / `idempotency-purge` | Internal API URL (default `http://api:8000`). |
| `MAINTENANCE_TENANTS` | No (default `pplus`) | Comma-separated tenant slugs for `assistant-purge`. |

See `docs/ops/backup-restore.md` for full setup, key management, restore steps, and quarterly drill procedures.

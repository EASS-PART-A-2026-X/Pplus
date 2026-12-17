# Backup and restore runbook

Operating Pplus PostgreSQL backups: nightly encrypted `pg_dump` to off-host object storage, 30-day retention, and quarterly restore drills. See `docs/design/03-backend.md` §9 and `ops/backups/`.

## Architecture

```
db (postgres:16) ──pg_dump -Fc──► backups container (supercronic, non-root)
                                    ├─ age -e (public recipient only)
                                    ├─ aws s3 cp ──► R2 / S3 / B2 (off-host, 30 d retention)
                                    ├─ pplus_backup.prom (Prometheus textfile metrics)
                                    └─ curl BACKUP_HEARTBEAT_URL (dead-man switch)
```

- **Schedule (`ops/backups/crontab`, UTC):** `02:00` nightly backup, `02:30` ledger rebuild check, `03:00` assistant retention purge, `03:15` idempotency purge.
- **Role:** `pg_dump` runs as `pplus_migrator` (`MIGRATION_DATABASE_URL`, with `postgresql+asyncpg://` normalized automatically) using `-Fc --no-owner --no-acl` so dumps capture all tenants across RLS policies cleanly.
- **Encryption guard:** When `APP_ENV=production`, `ops/backups/backup.sh` refuses to run unless `BACKUP_AGE_RECIPIENT` (or `BACKUP_AGE_RECIPIENTS_FILE`) is set, or `BACKUP_ALLOW_UNENCRYPTED=true` is explicitly passed.
- **Metrics & heartbeat:** On success, `backup.sh` atomically writes `pplus_backup_last_success_timestamp_seconds` and `pplus_backup_last_size_bytes` to `BACKUP_METRICS_FILE` and pings `BACKUP_HEARTBEAT_URL`.

## Off-host storage setup (R2 / S3 / B2)

1. Create a private bucket with public access blocked and server-side encryption enabled (e.g. `pplus-prod-backups`).
2. Add a bucket lifecycle rule expiring objects under `pg/` after 35–45 days as a safety net behind `backup.sh`'s 30-day retention pruning (`BACKUP_RETENTION_DAYS=30`).
3. Create a least-privilege API token / IAM user scoped strictly to `pplus-prod-backups/pg/*`:
   - Permissions: `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject`, `s3:ListBucket` (with prefix condition `pg/`).
   - Never reuse this token for application uploads or general admin access.
4. Configure the backups container environment:

| Provider | `BACKUP_S3_URI` | `BACKUP_S3_ENDPOINT_URL` | `AWS_DEFAULT_REGION` |
| --- | --- | --- | --- |
| Cloudflare R2 | `s3://pplus-prod-backups/pg` | `https://<account_id>.r2.cloudflarestorage.com` | `auto` |
| Backblaze B2 | `s3://pplus-prod-backups/pg` | `https://s3.<region>.backblazeb2.com` | `<region>` (e.g. `eu-central-003`) |
| AWS S3 | `s3://pplus-prod-backups/pg` | *(leave empty)* | `<region>` (e.g. `il-central-1`) |

5. Run one manual backup immediately and confirm the `.dump.age` object appears in the bucket:
   ```bash
   docker compose exec backups /usr/local/bin/backup.sh
   ```

## `age` key management

`age` uses asymmetric encryption: the production server only ever holds the **public** recipient key (`age1...`), so a compromised VM cannot decrypt historical backups.

1. Generate a keypair on an operator workstation (not the production VM):
   ```bash
   umask 077
   age-keygen -o pplus-backup-2026.key
   # Prints: Public key: age1...
   ```
2. Store the **private** key (`AGE-SECRET-KEY-1...`) in two independent offline places:
   - Team password manager / vault (restricted to ops admins).
   - Printed/sealed break-glass copy stored off-site.
   - **Never** leave the private key on the production VM, in git, or inside the backup bucket.
3. Set `BACKUP_AGE_RECIPIENT=age1...` in the production backup environment.
4. **Rotating the `age` key:** generate a new keypair, set `BACKUP_AGE_RECIPIENT` to the new public key (or both old and new separated by commas during transition), run a backup, verify decrypt with the new private key, and archive the old private key until all 30 days of older backups age out.

## Step-by-step restore procedure

`ops/backups/restore.sh` refuses to run unless `--confirm-db <name>` exactly matches the database name in `RESTORE_DATABASE_URL`.

### 1. Prepare and stop writers

For a **full production disaster recovery** (restoring `pplus`):

1. Stop all writers (`api` and `backups` containers) so no new writes race the restore:
   ```bash
   docker compose stop api backups
   ```
2. If restoring onto an existing cluster, take a quick safety snapshot or rename the old DB first (`ALTER DATABASE pplus RENAME TO pplus_pre_restore_YYYYMMDD; CREATE DATABASE pplus OWNER pplus_migrator;`) so you can inspect it if needed.
3. Copy the private `age` key onto a secure temporary path with strict permissions (`chmod 600 /tmp/pplus-backup.key`) and delete it immediately after the restore.

### 2. Run `restore.sh`

To restore the latest backup into a target database (example: `pplus_staging` or a fresh `pplus`):

```bash
export RESTORE_DATABASE_URL="postgresql://pplus_migrator:<password>@127.0.0.1:5432/pplus_staging"
export BACKUP_S3_URI="s3://pplus-prod-backups/pg"
export BACKUP_S3_ENDPOINT_URL="https://<account_id>.r2.cloudflarestorage.com"   # omit for AWS S3
export AWS_ACCESS_KEY_ID="<key>"
export AWS_SECRET_ACCESS_KEY="<secret>"
export BACKUP_AGE_KEY_FILE="/tmp/pplus-backup.key"

./ops/backups/restore.sh --confirm-db pplus_staging --backup latest
```

For a **brand-new empty database**, add `--no-clean` so `pg_restore` does not emit drop statements before creation. To restore a specific timestamped file, pass `--backup pplus-20261217T020000Z.dump.age`.

Delete the temporary private key immediately once `restore.sh` finishes:

```bash
rm -f /tmp/pplus-backup.key
```

### 3. Re-verify roles & grants (brand-new Postgres cluster only)

Because backups run with `--no-owner --no-acl`, restoring into a **brand-new** PostgreSQL server requires ensuring `pplus_app` exists with the exact grants from migrations `0001_roles.py`, `0003_tenant_identity_infra.py`, and `0006_documents_ledger.py`:

```sql
-- Run as pplus_migrator on the restored database (only needed on a brand-new cluster):
GRANT USAGE ON SCHEMA public TO pplus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pplus_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO pplus_app;
REVOKE UPDATE, DELETE, TRUNCATE ON public.stock_move FROM pplus_app;
REVOKE ALL ON FUNCTION public.tenant_id_by_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tenant_id_by_slug(text) TO pplus_app;
```

### 4. Verify integrity before reopening traffic

1. Check Alembic revision matches the deployed image:
   ```bash
   psql "$RESTORE_DATABASE_URL" -Atc "SELECT version_num FROM public.alembic_version;"
   ```
2. Start `api` and confirm `/readyz` returns `200`:
   ```bash
   docker compose up -d api backups
   curl -fsS http://127.0.0.1:8005/readyz
   ```
3. Run the ledger rebuild check and confirm `"drift_count": 0`:
   ```bash
   curl -fsS -X POST \
     -H "Idempotency-Key: $(uuidgen)" \
     http://127.0.0.1:8005/api/v1/admin/ledger/rebuild
   ```
4. Spot-check recent documents and item availability in the admin UI.

## Quarterly restore drill checklist

Run once per quarter (and after any major Postgres or backup script change). Never run against the production database or `pplus_pgdata` volume.

### Automated drill

```bash
export BACKUP_S3_URI="s3://pplus-prod-backups/pg"
export BACKUP_S3_ENDPOINT_URL="https://<account_id>.r2.cloudflarestorage.com"
export AWS_ACCESS_KEY_ID="<key>"
export AWS_SECRET_ACCESS_KEY="<secret>"
export BACKUP_AGE_KEY_FILE="/tmp/pplus-backup.key"

./ops/backups/restore-drill.sh --mode docker
```

`restore-drill.sh`:
1. Spins up an ephemeral `postgres:16-alpine` container (`--rm`, no persistent volume) or a scratch database in `--mode server`.
2. Downloads and decrypts the latest backup via `restore.sh --confirm-db <scratch_db> --no-clean`.
3. Verifies `public.alembic_version` is populated.
4. Runs the exact single-statement ledger rebuild query from `backend/app/modules/ledger/rebuild.py` across every tenant and exits non-zero if any balance drifts from `stock_move`.
5. Tears down the ephemeral container / scratch DB on exit.

### Sign-off checklist

- [ ] Private `age` key retrieved from offline vault (verifies break-glass access works).
- [ ] `restore-drill.sh` exited `0` with `drift=0` across all tenants.
- [ ] Recorded backup filename, artifact size, restore wall time (RTO), and Alembic revision.
- [ ] Verified off-host bucket contains ~30 daily archives and old archives are pruning.
- [ ] Removed temporary `BACKUP_AGE_KEY_FILE` from the operator host.

## Alerts

### Alert: PplusBackupStale
No successful backup has updated `pplus_backup_last_success_timestamp_seconds` in over 26 hours (or the metric is absent).

1. Check the `backups` container status and recent logs:
   ```bash
   docker compose ps backups
   docker compose logs --tail=200 backups
   ```
2. Common causes:
   - Expired or revoked S3/R2/B2 credentials (`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`).
   - `MIGRATION_DATABASE_URL` password out of sync after a `POSTGRES_PASSWORD` rotation (see `docs/ops/secret-rotation.md`).
   - Disk full on `/tmp` or local backup directory.
   - `APP_ENV=production` with `BACKUP_AGE_RECIPIENT` missing.
   - `node_exporter` textfile collector not mounting `/var/lib/pplus-metrics`.
3. Fix the underlying issue, trigger an immediate manual backup (`docker compose exec backups /usr/local/bin/backup.sh`), and confirm the alert clears and the new `.dump.age` file is in the bucket.

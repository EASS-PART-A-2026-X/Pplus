# Secret rotation runbook

Zero-downtime and low-disruption rotation procedures for every Pplus production secret. All secrets are generated with `openssl rand -hex 32` (256-bit entropy) and stored in `backend/.env` (never committed).

## Secret inventory & impact matrix

| Secret | Used by | Expected disruption | Rotation cadence |
| --- | --- | --- | --- |
| `POSTGRES_PASSWORD` (`pplus_migrator`) | `db`, `api` (migrations), `backups` | **Zero** for API runtime (`api` serves via `pplus_app`) | Every 90–180 days or on suspicion |
| `pplus_app` password (`DATABASE_URL`) | `api`, `assistant-purge` | **~5–10 s** restart window (single VM) | Every 90–180 days or on suspicion |
| `ASSISTANT_TOKEN_SECRET` | `api` only | **Zero** for CRUD; in-flight assistant turns (<= 180 s) retry | Every 90 days |
| `AI_SERVICE_SECRET` | `api`, `ai-service` | **< 5 s** for assistant only; CRUD unaffected | Every 90 days |
| `PREVIEW_SECRET` | `ai-service`, `mcp-server` | **< 5 s** for assistant write previews; CRUD unaffected | Every 90 days |
| `METRICS_TOKEN` | `api`, `ai-service`, Prometheus (`ops/prometheus/metrics_token`) | **Zero** for users (at most 1 missed 15 s scrape) | Every 90 days |

## Pre-rotation checks

1. Confirm secret isolation before and after changes (see `docs/runbook-assistant.md`):
   - `ai-service` and `mcp-server` must NEVER receive `DATABASE_URL`, `POSTGRES_PASSWORD`, or `ASSISTANT_TOKEN_SECRET`.
   - Verify with `docker compose -f compose.yaml --env-file backend/.env config`.
2. Ensure no database backup or Alembic migration is mid-flight (`docker compose logs --tail=20 backups`).
3. Generate the new secret on a secure shell without saving it to shell history (`set +o history` or leading space):
   ```bash
   NEW_SECRET="$(openssl rand -hex 32)"
   ```

---

## 1. Rotate `POSTGRES_PASSWORD` (`pplus_migrator`)

`POSTGRES_PASSWORD` in Docker Compose only sets the password during initial `initdb`. On a live database you MUST alter the role password in PostgreSQL first.

1. Update the role password in PostgreSQL using transaction-local `set_config` so the plaintext password never appears in `pg_stat_statements` or server logs:
   ```bash
   docker compose exec -T db psql -U pplus_migrator -d pplus -v ON_ERROR_STOP=1 \
     -v new_pw="$NEW_SECRET" <<'SQL'
   BEGIN;
   SELECT set_config('pplus.rot_pw', :'new_pw', true);
   DO $$
   BEGIN
       EXECUTE format('ALTER ROLE pplus_migrator WITH PASSWORD %L', current_setting('pplus.rot_pw'));
   END
   $$;
   SELECT set_config('pplus.rot_pw', '', true);
   COMMIT;
   SQL
   ```
2. Update both `POSTGRES_PASSWORD` and the password inside `MIGRATION_DATABASE_URL` in `backend/.env` (and in the `backups` container environment if separate).
3. Recreate `backups` and `api` (note: `db` does not need a restart):
   ```bash
   docker compose up -d --force-recreate backups api
   ```
4. Verify:
   - `docker compose exec backups /usr/local/bin/backup.sh` succeeds.
   - `curl -fsS http://127.0.0.1:8005/readyz` returns `200`.

---

## 2. Rotate `pplus_app` password (`DATABASE_URL`)

The API serves all traffic through the non-superuser `pplus_app` role (`DATABASE_URL`). On a single-VM deployment a brief (~5–10 s) restart window is acceptable (`docs/design/03-backend.md` §12).

### Low-disruption single-VM procedure

1. Edit `backend/.env` and prepare the updated `DATABASE_URL=postgresql+asyncpg://pplus_app:<NEW_PW>@db:5432/pplus` (keep the previous value in a backup `.env.bak` mode `0600` until verified).
2. Alter the `pplus_app` password in PostgreSQL and immediately recreate `api` (and `backups` if it runs SQL `assistant-purge`):
   ```bash
   docker compose exec -T db psql -U pplus_migrator -d pplus -v ON_ERROR_STOP=1 \
     -v new_pw="$NEW_SECRET" <<'SQL'
   BEGIN;
   SELECT set_config('pplus.rot_pw', :'new_pw', true);
   DO $$
   BEGIN
       EXECUTE format('ALTER ROLE pplus_app WITH PASSWORD %L', current_setting('pplus.rot_pw'));
   END
   $$;
   SELECT set_config('pplus.rot_pw', '', true);
   COMMIT;
   SQL
   docker compose up -d --force-recreate api backups
   ```
3. Verify:
   - `curl -fsS http://127.0.0.1:8005/readyz` returns `200`.
   - `docker compose exec api python -m app.modules.assistant.purge --tenant pplus --days 90` succeeds without auth errors.
   - Remove temporary `.env.bak`.

### Zero-downtime variant (multi-replica / managed Postgres)

Create a second login role (`pplus_app_v2`) with identical grants (`USAGE ON SCHEMA public`, DML on tables except `UPDATE/DELETE/TRUNCATE` on `stock_move`, `USAGE ON SEQUENCES`, `EXECUTE ON FUNCTION tenant_id_by_slug(text)`), roll API replicas onto `pplus_app_v2`, wait for old connections to drain (`pg_stat_activity`), then revoke `LOGIN` on the old role.

---

## 3. Rotate `ASSISTANT_TOKEN_SECRET`

`ASSISTANT_TOKEN_SECRET` signs short-lived (180 s) HMAC delegation tokens (`pda1.*`) minted and verified exclusively inside `api`.

1. Generate a new 32-byte hex secret (`openssl rand -hex 32`).
2. Update `ASSISTANT_TOKEN_SECRET` in `backend/.env`.
3. Recreate `api` only:
   ```bash
   docker compose up -d --force-recreate api
   ```
4. Impact: any assistant turn currently mid-tool-call gets `assistant.token_invalid` and retries cleanly with a fresh token. Core inventory API is unaffected.
5. Verify: send a read-only question in the assistant panel (or run a health smoke) and confirm a `done` turn with no `assistant.token_invalid` errors in `api` logs.

---

## 4. Rotate `AI_SERVICE_SECRET`

`AI_SERVICE_SECRET` authenticates calls from `api` to `ai-service`. Both services must share the exact same value.

1. Generate a new 32-byte hex secret (`openssl rand -hex 32`).
2. Update `AI_SERVICE_SECRET` in `backend/.env`.
3. Recreate both services in one command so the mismatch window is under 5 seconds:
   ```bash
   docker compose up -d --force-recreate ai-service api
   ```
4. Verify:
   - `curl -fsS http://127.0.0.1:8005/readyz` reports `ai_service: ok`.
   - Check Prometheus metric `pplus_assistant_breaker_state == 0` (closed). If in-flight calls tripped the breaker during restart, wait 60 s for the half-open probe to close it automatically.

---

## 5. Rotate `PREVIEW_SECRET`

`PREVIEW_SECRET` authenticates internal preview requests from `ai-service` to `mcp-server`. `api` does not read it.

1. Generate a new 32-byte hex secret (`openssl rand -hex 32`).
2. Update `PREVIEW_SECRET` in `backend/.env`.
3. Recreate `mcp-server` and `ai-service` together:
   ```bash
   docker compose up -d --force-recreate mcp-server ai-service
   ```
4. Verify:
   - `docker compose ps mcp-server ai-service` both report `healthy`.
   - Ask the assistant to propose a write action (do not approve) and confirm the approval preview card renders normally with no `401`/`403` errors in `mcp-server` logs.

---

## 6. Rotate `METRICS_TOKEN`

`METRICS_TOKEN` protects `GET /metrics` on both `api` (:8000) and `ai-service` (:8100). Prometheus reads the token from the git-ignored file `ops/prometheus/metrics_token`.

1. Generate a new 32-byte hex secret (`openssl rand -hex 32`).
2. Update `METRICS_TOKEN` in `backend/.env`.
3. Write the new token to `ops/prometheus/metrics_token` with no trailing newline and strict permissions:
   ```bash
   printf '%s' "$NEW_SECRET" > ops/prometheus/metrics_token
   chmod 0600 ops/prometheus/metrics_token
   ```
   *(Or from `backend/`, run `make monitoring-up`, which writes `ops/prometheus/metrics_token` and recreates the services.)*
4. Recreate `api`, `ai-service`, and `prometheus` (Prometheus re-reads `credentials_file` on each scrape, and restarting guarantees immediate alignment):
   ```bash
   docker compose --profile monitoring up -d --force-recreate api ai-service prometheus
   ```
5. Verify:
   - Old token is rejected with `401`:
     ```bash
     curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer <OLD_TOKEN>" http://127.0.0.1:8005/metrics
     ```
   - New token returns `200`:
     ```bash
     curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $NEW_SECRET" http://127.0.0.1:8005/metrics
     ```
   - Prometheus targets (`api`, `ai-service`) report `up == 1` within 30 seconds.

---

## Emergency rotation (suspected compromise)

If `backend/.env` or host memory may have been exposed:

1. Rotate **all six** secrets above in order: `POSTGRES_PASSWORD`, `pplus_app`, `ASSISTANT_TOKEN_SECRET`, `AI_SERVICE_SECRET`, `PREVIEW_SECRET`, `METRICS_TOKEN`.
2. Rotate off-host backup bucket credentials (`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`) and Alertmanager secret files.
3. Terminate active Postgres sessions for `pplus_app` and `pplus_migrator` after altering passwords (`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid <> pg_backend_pid();`).
4. Review `audit_log` and Postgres logs for unauthorized queries or postings, and run `POST /api/v1/admin/ledger/rebuild` to verify zero drift.

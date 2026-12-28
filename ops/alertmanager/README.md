# Alertmanager & Core Production Alerts

Production alerting wires Prometheus (`ops/prometheus/alerts.yml` + `ops/prometheus/alerts-prod.yml`) to Alertmanager (`ops/alertmanager/alertmanager.yml`).

## Wiring Secrets

Alertmanager reads secrets from mounted files under `/etc/alertmanager/secrets/` (mode `0600`, git-ignored), matching `ops/prometheus/metrics_token`. Never commit real webhook URLs, bot tokens, or SMTP passwords into `alertmanager.yml`.

```bash
install -d -m 0700 /srv/pplus/secrets/alertmanager
printf '%s' 'https://hooks.example.com/...' > /srv/pplus/secrets/alertmanager/webhook_url
printf '%s' 'https://hooks.example.com/...' > /srv/pplus/secrets/alertmanager/critical_webhook_url
printf '%s' 'https://hooks.example.com/...' > /srv/pplus/secrets/alertmanager/warning_webhook_url
chmod 0600 /srv/pplus/secrets/alertmanager/*
```

To use Telegram, Slack, or Email instead of generic webhooks:

1. Write the corresponding secret file (`telegram_bot_token`, `slack_webhook_url`, or `smtp_password`) with mode `0600`.
2. Uncomment the matching receiver block in `ops/alertmanager/alertmanager.yml`.
3. Validate the config before restarting Alertmanager:
   ```bash
   docker run --rm -v ./ops/alertmanager/alertmanager.yml:/etc/alertmanager/alertmanager.yml:ro \
     prom/alertmanager:v0.27.0 amtool check-config /etc/alertmanager/alertmanager.yml
   ```

## Core Production Alerts

Backup and ledger alerts live in their dedicated runbooks:
- `PplusBackupStale` -> `docs/ops/backup-restore.md#alert-pplusbackupstale`
- `PplusLedgerDriftDetected` -> `docs/ops/ledger-drift.md#alert-pplusledgerdriftdetected`

API, database, and scrape health alerts:

### Alert: PplusApiHigh5xxRate
More than 5 % of API requests returned `5xx` for 5 minutes.
1. Inspect `api` JSON logs (`docker compose logs --tail=200 api | jq 'select(.level=="error")'`).
2. Check `/readyz` on `api` to verify PostgreSQL connectivity and Alembic revision state.
3. If a deploy just landed, roll back to the previous image tag (keep migrations backward-compatible).
4. Check Postgres disk space (`df -h`) and container OOM kills (`docker inspect --format '{{.State.OOMKilled}}'`).

### Alert: PplusApiHighLatencyP95
API p95 latency exceeded the 800 ms posting SLO for 10 minutes (read SLO is 300 ms).
1. Check `pg_stat_activity` for long-running queries or blocked locks (`wait_event_type = 'Lock'`).
2. Check for repeated `409 stock.busy` collisions (concurrent postings to the same item/location).
3. Inspect host CPU, RAM, and disk I/O (`vmstat 1`, `iostat -xz 1`).
4. Verify no ad-hoc heavy query or `pg_dump` is saturating disk I/O during peak business hours.

### Alert: PplusDbPoolSaturated
SQLAlchemy pool utilization or PostgreSQL active connections exceeded 85 % for 5 minutes.
1. Query active and idle-in-transaction sessions as `pplus_migrator`:
   ```sql
   SELECT pid, usename, state, wait_event_type, now() - xact_start AS xact_age, left(query, 120)
   FROM pg_stat_activity
   WHERE datname = 'pplus'
   ORDER BY xact_age DESC NULLS LAST;
   ```
2. Terminate leaked `idle in transaction` sessions older than 5 minutes (`SELECT pg_terminate_backend(<pid>);`) after capturing their query text.
3. Verify `DB_POOL_SIZE` (default 5) and `DB_MAX_OVERFLOW` (default 10) per worker fit safely under Postgres `max_connections`.

### Alert: PplusTargetDown
Prometheus cannot scrape `api`, `postgres-exporter`, `db`, or `backups` for 2 minutes.
1. Run `docker compose ps` and check container health and restart counts.
2. Check `docker compose logs --tail=100 <service>`.
3. For `api`, verify `METRICS_TOKEN` in `backend/.env` matches `ops/prometheus/metrics_token` (401 on scrape looks like a down target; see `docs/ops/secret-rotation.md`).
4. Confirm Prometheus and the target share the Compose network and loopback firewall rules did not block scraping.

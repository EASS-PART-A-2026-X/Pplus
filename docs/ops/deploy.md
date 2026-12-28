# Production deploy (single VPS)

Stack: `compose.prod.yaml` (project `pplus-prod`). Caddy is the only service with host ports (80, 443) and obtains TLS certificates automatically. It is standalone: never combine it with the dev `compose.yaml`.

## 0. Prerequisites
- A Linux VPS with Docker Engine + Compose v2; ports 80 and 443 open.
- DNS A/AAAA records for `ADMIN_DOMAIN` and `PUBLIC_DOMAIN` pointing at the server (needed for Let's Encrypt).
- Ollama reachable at `OLLAMA_URL` (the ai-service uses `host.docker.internal`).

## 1. First-time deploy
```bash
git clone <repo> /opt/pplus && cd /opt/pplus
cp ops/prod/.env.prod.example ops/prod/.env.prod
chmod 600 ops/prod/.env.prod
# one fresh value per secret: POSTGRES_PASSWORD, ASSISTANT_TOKEN_SECRET, AI_SERVICE_SECRET,
# PREVIEW_SECRET, METRICS_TOKEN, GRAFANA_ADMIN_PASSWORD, the app DB password
openssl rand -hex 32
$EDITOR ops/prod/.env.prod        # fill every REQUIRED value, set MODEL_DIGEST
export DC="docker compose --env-file ops/prod/.env.prod -f compose.prod.yaml"
$DC config -q                     # fails on any missing REQUIRED variable
$DC build
$DC up -d db
$DC --profile release run --rm migrate    # alembic upgrade head, before api starts
$DC up -d
$DC ps
```
Create the first admin user with the procedure in the backend README (seed is not run in production).

## 2. Rolling update
```bash
git pull
$DC build
$DC --profile release run --rm migrate    # pre-deploy migration (must be backward compatible with the running api)
$DC up -d                                 # recreates only changed services; ~10 s api restart window
$DC ps && $DC logs --tail 50 api
```

## 3. Rollback
```bash
git checkout <previous-tag-or-sha>
IMAGE_TAG=rollback $DC build && IMAGE_TAG=rollback $DC up -d
```
Migrations are not rolled back automatically. If the release added one, either keep it (additive migrations are compatible with the previous api) or restore from the nightly `pg_dump` (see `ops/backups/`). Downgrade only by hand: `$DC --profile release run --rm migrate alembic downgrade -1`.

## 4. Monitoring (optional, loopback only)
```bash
grep '^METRICS_TOKEN=' ops/prod/.env.prod | cut -d= -f2- | tr -d '\n' > ops/prometheus/metrics_token && chmod 600 ops/prometheus/metrics_token
$DC --profile monitoring up -d prometheus grafana
ssh -L 3001:127.0.0.1:3001 -L 9090:127.0.0.1:9090 user@server
```

## 5. Verify
```bash
# Only caddy publishes ports
docker ps --format '{{.Names}}\t{{.Ports}}'
# Security headers
curl -sI https://$ADMIN_DOMAIN | grep -iE 'strict-transport|content-security|x-content-type|referrer|x-frame'
curl -sI https://$PUBLIC_DOMAIN | grep -iE 'strict-transport|content-security|x-frame'
# HTTP redirects to HTTPS
curl -sI http://$ADMIN_DOMAIN | head -3
# SSE is not buffered: events must arrive incrementally (-N disables curl buffering).
# Use a real streaming endpoint with a session cookie; each `data:` line should print as it is produced.
curl -N -H 'Accept: text/event-stream' -b 'session=<cookie>' https://$ADMIN_DOMAIN/api/v1/assistant/<stream-path>
# Health
curl -s https://$ADMIN_DOMAIN/api/v1/health
```
Local HTTPS rehearsal without DNS: set `ADMIN_DOMAIN=admin.localhost`, `PUBLIC_DOMAIN=site.localhost`, `CADDY_TLS_MODE=internal` and use `curl -k`.

## 6. Secrets hygiene
`ops/prod/.env.prod` is `chmod 600`, owned by the deploy user and never committed. To rotate a secret: edit the file, then `$DC up -d` (services restart with the new value); rotating `ASSISTANT_TOKEN_SECRET` invalidates in-flight assistant tokens, rotating `POSTGRES_PASSWORD` also requires `ALTER ROLE` in the database.

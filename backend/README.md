# Pplus backend (EX1, extended in EX2)

FastAPI + PostgreSQL 16 backend for Pplus. This is the detailed developer guide; the repository root `README.md` has the overview and quick start. Design: `docs/specs/ex1-backend-spec.md`; what was added for EX2 (profile, notes, warehouses, transfers, fleet and docks, receipt scan) and every deviation: `docs/specs/backlog.md`. The browser frontends that use this API are in `apps/admin` and `apps/web`.

All commands below run from `backend/` unless stated otherwise.

## Contents

1. [Prerequisites](#prerequisites)
2. [First-time setup](#first-time-setup)
3. [Run locally or with Docker Compose](#run-locally-or-with-docker-compose)
4. [Database roles and migrations](#database-roles-and-migrations)
5. [Seed data](#seed-data)
6. [Tests](#tests)
7. [Quality gates](#quality-gates)
8. [OpenAPI](#openapi)
9. [Restart and persistence procedure](#restart-and-persistence-procedure)
10. [Admin endpoints](#admin-endpoints)
11. [Warehouse map endpoints](#warehouse-map-endpoints)
12. [Configuration](#configuration)
13. [Building the image](#building-the-image)
14. [Project layout and conventions](#project-layout-and-conventions)
15. [Operations notes](#operations-notes)
16. [Troubleshooting](#troubleshooting)

## Prerequisites

- Python 3.12
- [uv](https://docs.astral.sh/uv/) (dependency and virtualenv manager)
- Docker (Compose v2 plugin; also used by the test suite via testcontainers)
- GNU make: optional on Windows. Recipes are POSIX sh, so they also work in Git Bash. Without make, run the `uv run ...` command shown next to each target.

Install dependencies:

```bash
make install        # uv sync
```

`make help` lists the common targets (the full list is in the Makefile).

## First-time setup

```bash
cp .env.example .env
```

`.env` is git-ignored. Targets that use compose first run `make env-check`, which fails with a clear message when `.env` is missing or when `ASSISTANT_TOKEN_SECRET`, `AI_SERVICE_SECRET` or `PREVIEW_SECRET` is missing or empty (this includes `make down` and `make logs`, so older `.env` files must add the three). Change before first use:

- `POSTGRES_PASSWORD` and the password inside `MIGRATION_DATABASE_URL` (they must match).
- The password inside `DATABASE_URL` (the `pplus_app` runtime role). Migration 0001 creates `pplus_app` with this password, so change it **only before the first `make up`**; afterwards the role already exists with the old one.

The defaults use host `db` (the compose service name). To run on the host instead of in compose, switch both URLs to `localhost` (commented lines in `.env.example`).

## Run locally or with Docker Compose

Compose (db + api + ai-service + mcp-server; migrations run on api start; `AI_MODE=test` by default so no Ollama is needed):

```bash
make up             # docker compose -f ../compose.yaml --env-file .env up -d --build --wait api ai-service mcp-server
make logs           # follow api logs
make down           # stop containers; the pplus_pgdata volume survives
```

Local process with only the database in Docker (set the URLs to `localhost` first):

```bash
make db-up          # start the db service only
make migrate
make dev            # uvicorn --reload on http://localhost:8005
make db-down        # stop the db service
```

Interactive docs: <http://localhost:8005/api/v1/docs>. Health: `/api/v1/health` (liveness), `/api/v1/readyz` (database and migrations ready), `/api/v1/ready` (same, plus a per-check report).

Without make: `uv run uvicorn app.main:app --reload --port 8005`, `docker compose -f ../compose.yaml --env-file .env up -d --build --wait api ai-service mcp-server`.

## Database roles and migrations

| Role | Used for | Env var |
| --- | --- | --- |
| `pplus_migrator` | Owns the schema and runs Alembic migrations. Never used by the running API. | `MIGRATION_DATABASE_URL` |
| `pplus_app` | Runtime role of the API and the seed. Subject to row-level security (`FORCE ROW LEVEL SECURITY`); no UPDATE/DELETE on the append-only ledger. | `DATABASE_URL` |

The split means a bug or injection in the API cannot change the schema or bypass tenant isolation. See [ADR 0006](../docs/adr/0006-rls-per-transaction.md).

- Migration `0001_roles` creates `pplus_app` with the password taken from `DATABASE_URL`; no password literal exists in any migration. If the roles already exist (production provisioned by ops), it is a no-op.
- Apply: `make migrate` (`uv run alembic upgrade head`, as `MIGRATION_DATABASE_URL`).
- New revision: `make migration name=<short_description>`, then review the generated file. RLS policies, triggers, grants and functions are hand-written; autogenerate does not see them.
- EX1 is pre-release and migrations may be edited in place. A local database created from an older revision must be recreated (this deletes local data):

```bash
make down-volumes
make up
```

## API tour

The step-by-step `curl` tour (create item, receipt, post, availability, failing shipment, reverse) lives only in the root [`README.md`](../README.md).

## Items list filters and facets

The admin Items list (`/items`) filters, counts, sorts and pages on the server (backlog IF1–IF6). No capability needed; migration `0018` adds the `natural_he` collation the name sort uses.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/items` | Besides `q`, `barcode`, `category_id`, `is_active`, `is_published`, `below_reorder_point`: `size` (`75×90`, or `50` for width only and stretch film), `thickness` (`thin` ≤ 25 µm, `mid` ≤ 50, `thick`), `color` (swatch name, e.g. `שחור`, `שקוף`) and `stock_state` (`out`, `low`, `ok`). Repeat a key to match any of its values (`?stock_state=out&stock_state=low`). Page with `cursor` or with a 1-based `page` of `limit` rows (both at once is `422 validation.failed`); `X-Total-Count` has the total. `sort` = `name`, `sku`, `category`, `on_hand`, `reserved`, `available` (display units), `state` (out, low, ok, then available ÷ reorder point) or `days` (days the stock lasts at the last 30 days' shipments); `-` first for descending, empty values last, ties by id. `sort` pages with `page` (none = page 1), not `cursor` |
| `GET /api/v1/items/facets` | Same filters. Per facet (`category`, `size`, `thickness`, `color`, `stock_state`, `is_published`) the options that occur among the items matching `q`, `barcode`, `is_active` and `below_reorder_point`, each with the count it would leave given every *other* active facet; `category` and `size` options carry a `sample` item to draw, `size` its `area`. `total` = items matching every filter |

## Fleet endpoints

Vehicles and the truck on each shipment line (backlog F1–F5; migration `0008`). No capability needed.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/vehicles` · `POST /api/v1/vehicles` | The fleet (filter `is_active`); add a truck: plate `12-345-67` or `123-45-678` (unique), `kind` `light`/`medium`/`heavy`, legal `payload_kg`, inside cargo size `cargo_length_m`/`cargo_width_m`/`cargo_height_m`. Each vehicle reports `pallet_spots` (1.2 × 0.8 m pallets, one layer) |
| `GET` · `PATCH` · `DELETE /api/v1/vehicles/{id}` | One truck; partial update (`is_active: false` retires it); delete only while no shipment line names it (`409 vehicle.in_use`) |

A shipment line may carry `vehicle_id` (`422 vehicle.inactive` for a retired truck; other kinds reject the field). With exactly one active truck in the fleet, a shipment line without one gets it. Posting checks each truck: weight (`qty_base × spec.net_weight_g`) against `payload_kg` (`422 shipment.overweight`) and whole pallets (from the item's `pallet` unit) against `pallet_spots` (`422 shipment.over_capacity`).

### Docks (ramps)

Where each truck of a shipment draft loads (backlog L1–L2; migration `0009`). No capability needed.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/docks?location_id=` | Every truck of an open (draft or approved) shipment in the warehouse: `document_id`, `document_number`, `partner_name`, `document_date`, `vehicle_id`, `location_id`, `dock_id` (null = staging lane) |
| `PUT /api/v1/documents/{id}/trucks/{vehicle_id}/dock` | Body `{location_id, dock_id, candidates}`. `dock_id` given: claim it (`409 dock.taken`; `422 dock.unknown` when the warehouse has a saved plan without it). `dock_id` null: the first free of `candidates` (max 100), else staging. Draft shipments only (`409 document.not_draft`, `422 document.kind_mismatch`); needs `Idempotency-Key` |
| `DELETE /api/v1/documents/{id}/trucks/{vehicle_id}/dock` | Frees the dock (`204`, also when there was no row); needs `Idempotency-Key` |

Posting, cancelling or deleting the shipment frees its docks.

## Monitoring (optional)

```bash
make monitoring-up    # needs METRICS_TOKEN in .env; Prometheus :9090 + Grafana :3001 (loopback only)
make monitoring-down  # stops them (the stack keeps running)
```

`GET /metrics` on `api` and `ai-service` answers 404 unless `METRICS_TOKEN` is set, then needs `Authorization: Bearer <token>`. Block `/metrics` at your reverse proxy too. Alerts: `ops/prometheus/alerts.yml`; dashboard: `ops/grafana/assistant-dashboard.json`; runbook: `docs/runbook-assistant.md`.

## Seed data

```bash
make seed           # compose path: runs the seed one-shot service; needs `make up` first
make seed-local     # uv run python -m app.seed; runs as DATABASE_URL (pplus_app) on the host
make reseed         # EVAL ONLY: truncate every table and re-seed a private compose project
```

`make reseed` exists for the assistant evaluation (`scripts/eval_stack.py`, `ai-service/evals`): it resets the database of the private `pplus-eval` compose project between cases. It refuses to run unless `COMPOSE_PROJECT_NAME`, `PGDATA_VOLUME` and `BACKEND_ENV_FILE` name a private project (the eval script exports them), and always refuses the `pplus` project and the `pplus_pgdata` volume, so your own database is never reset by it.

Seeds the tenant, admin user, locations, units, sample items, customers and a supplier, then posts one opening-balance adjustment (`ADJ-000001`, reason `count_error`) so the item lists and availability show stock on first run; two items (`BAG-50x60-20-LD`, `TIE-300-BLK`) start below their reorder point. Re-running is safe. Existing tenant (by slug): its names, profile, capabilities, rules, business hours and terminology are overwritten with the seed file's values (the file is the source of truth), and the seed users' display name and role are updated; missing default locations and adjustment reasons are added, existing ones untouched. Units (by code), categories (by slug), items (by SKU) and customers and suppliers (by name) are created only when missing; existing ones are skipped and not updated. The opening adjustment is posted only when the tenant has no document with `source = "seed"`; once posted it is never changed (correct stock with a new adjustment). Three trucks come from `app/seed/data/fleet.yaml` (created by plate when missing); every seed item has a `pallet` unit and a net weight. `--only <section>` (repeatable; `tenant`, `uoms`, `categories`, `items`, `partners`, `fleet`, `opening`) seeds a subset.

## Tests

```bash
make test           # full suite with coverage
make test-fast      # unit tests only, no Docker needed
```

Equivalent: `uv run pytest --cov=app --cov-report=term-missing --cov-report=json --cov-fail-under=85` and `uv run pytest tests/unit`.

- Default: the integration tests start a throwaway `postgres:16-alpine` container through testcontainers (Docker must be running). Tests run on real PostgreSQL only, see [ADR 0005](../docs/adr/0005-postgres-only-tests.md). Without Docker and without `TEST_DATABASE_URL` the integration tests are skipped, so the coverage gate will fail: run the full suite with one of the two available.
- Opt in to an existing database with `TEST_DATABASE_URL` (migrator role; optional `TEST_APP_DATABASE_URL` for the app role). The suite truncates tables between tests, so it refuses to run unless the database name contains `test` or `TEST_DATABASE_ALLOW_TRUNCATE=1` is set. Never point it at data you want to keep.

```bash
export TEST_DATABASE_URL=postgresql+asyncpg://pplus_migrator:change-me-migrator@localhost:5432/pplus_test
make test
```

Coverage gates: 85 % total (`--cov-fail-under=85`), and 90 % each for the `ledger` and `documents` modules, checked by `make coverage-gate` (reads `coverage.json` written by `make test`).

## Quality gates

```bash
make check          # lint, type, lint-imports, test, coverage-gate, openapi-check, in this order
```

Individual targets:

| Target | What it runs |
| --- | --- |
| `make lint` | `uv run ruff check .` and `uv run ruff format --check .` |
| `make type` | `uv run mypy` (strict) |
| `make lint-imports` | `uv run lint-imports` (layer contract `api -> modules -> platform`) |
| `make test` | pytest with coverage |
| `make coverage-gate` | `uv run python scripts/coverage_gate.py coverage.json` |
| `make openapi-check` | `uv run python scripts/openapi_snapshot.py --check` |

CI (`.github/workflows/ci.yml`) runs the same gates plus a migration up/down/up check, a Docker build with a readiness probe, and a dependency audit.

## OpenAPI

Interactive docs at `/api/v1/docs`; schema at `/api/v1/openapi.json`. The committed `openapi.snapshot.json` guards against accidental API changes. After any route or schema change:

```bash
make openapi-snapshot   # rewrites openapi.snapshot.json; review and commit the diff
make openapi-check      # fails when the snapshot is stale
```

## Restart and persistence procedure

Data lives in the Docker volume `pplus_pgdata`. Procedure:

```bash
make up                 # db + api, migrations applied
make seed               # tenant, admin user, locations, units, sample data
curl -s -X POST localhost:8005/api/v1/items ...   # create a record (or use make restart-check)
make down               # containers stop; the volume pplus_pgdata survives
make up
curl -s localhost:8005/api/v1/items/<id>          # the record is still there
```

`make restart-check` automates this: it creates an item, runs compose down and up, reads the item back and exits non-zero on any mismatch (prints `restart-check: OK <id>` on success). It needs `make up` and `make seed` first. Equivalent: `uv run python scripts/restart_check.py`.

**`make down-volumes` is the only command that destroys data: it deletes the `pplus_pgdata` volume and every record in it. Use it only to start from a clean database.**

## Admin endpoints

Maintenance endpoints under `/api/v1/admin`. `POST /admin/ledger/rebuild` is keyed (send an `Idempotency-Key` header); `POST /admin/idempotency/purge` is not; `GET /admin/ledger/checks` is read-only:

| Endpoint | Purpose |
| --- | --- |
| `POST /api/v1/admin/ledger/rebuild` | Recompute stock balances from the move ledger and record a balance check |
| `GET /api/v1/admin/ledger/checks` | List recorded balance checks (paginated) |
| `POST /api/v1/admin/idempotency/purge` | Delete the tenant's idempotency keys older than `IDEMPOTENCY_TTL_HOURS` (`make purge`; honours `BASE_URL`, default `http://localhost:8005`) |


## Warehouse map endpoints

Shared floor plans, rack slots as real locations, per-slot balances and transfers for the admin app's 3D map (backlog W1–W4, W7–W9; migration `0007`). All need the `locations` capability (`PATCH /api/v1/tenant/capabilities {"on":["locations"]}`); the full contract, field mapping from the UI `Layout` and error table are in [`docs/specs/warehouse-map-api.md`](../docs/specs/warehouse-map-api.md).

| Endpoint | Purpose |
| --- | --- |
| `POST /api/v1/locations` · `PATCH /api/v1/locations/{id}` | Create a warehouse (root) or area; rename, retire (`409 location.not_empty` while stocked), reactivate |
| `GET /api/v1/warehouses` | Warehouses (active internal roots) with their layout version |
| `GET` · `PUT /api/v1/warehouses/{location_id}/layout` | Floor plan with `version`; the PUT creates/retires the rack slots |
| `GET /api/v1/stock/balances?location_id=` | On-hand per item × location under a warehouse/slot, one call |
| `POST /api/v1/transfers` | Slot-to-slot move draft; post with `POST /api/v1/documents/{id}/post` |

## Assistant endpoints

The chat assistant (EX3). A user's conversations and message turns; a turn streams from the separate `ai-service`. A scoped delegation token cannot call these routes (`403 assistant.scope_denied`).

| Endpoint | Purpose |
| --- | --- |
| `POST /api/v1/assistant/conversations` | Start a conversation (`201`; needs `Idempotency-Key`) |
| `GET /api/v1/assistant/conversations` | The caller's 20 most recently active conversations |
| `GET /api/v1/assistant/conversations/{id}` | The conversation's message text and its pending approval cards (never raw tool payloads); another user's conversation is `404 assistant.conversation_not_found` |
| `POST /api/v1/assistant/conversations/{id}/messages` | Body `{text (1..4000), page?}`; answers `text/event-stream` with `tool_start`, `tool_end`, then one of `done`, `approval_required` or `error` (`{code, message_he, message_en}`). Needs `Idempotency-Key` (`428` without): a repeat of a finished turn replays its last event, a running one is `409 assistant.turn_in_progress`, as is any second message while a turn runs. Send `Accept: text/event-stream` (the stream is then not gzipped). The turn keeps running and is stored if the client disconnects |
| `POST /api/v1/assistant/conversations/{id}/actions` | Body `{turn, decisions: [{tool_call_id, approved}]}`: the approve/deny answers for **every** open card of one turn, applied as one batch (`422 assistant.batch_incomplete` otherwise; `409 assistant.action_expired` for a card older than 600 s; `409 assistant.action_not_pending` for one already decided or leased). The rows are leased for 100 s while the assistant resumes and executes the approved writes; answers `text/event-stream` like `/messages` (`done` carries `invalidates`). A failed resume leaves the rows leased (`executing`, shown with `decision` and `executing_until` in the conversation detail): retry the same decisions with a new `Idempotency-Key` once the lease lapses (100 s after a timeout; about 120 s, the stale-turn window, after a backend crash mid-resume). The same key replays the stored error; the same key with other decisions is `422 idempotency.mismatch`. A message or a batch during a live lease is `409 assistant.turn_in_progress`; batches never count toward the daily cap |
| `POST /api/v1/assistant/conversations/{id}/cancel` | Stop the running message turn (`200 {status: cancelling\|idle}`; its stream ends with `cancelled`; a decision batch is `409 assistant.cancel_not_allowed`; needs `Idempotency-Key`) |
| `PUT /api/v1/assistant/conversations/{id}/messages/{message_id}/feedback` | Body `{rating: up\|down, comment? (<=500)}`: rate an answer (needs `Idempotency-Key`); `DELETE` takes it back |
| `DELETE /api/v1/assistant/conversations/{id}` | Hard-delete the caller's conversation with its messages, actions and feedback (audited; `409 assistant.turn_in_progress` while a turn or write runs; needs `Idempotency-Key`) |

## Profile, notes and the current user (phase B1)

The business details printed on documents, notes on customers and suppliers, and who is calling (migration `0008`; owner decisions D2, D3 in `docs/specs/backlog.md`).

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/me` | The calling user and their tenant (the seed admin under `AUTH_MODE=dev`) |
| `GET` · `PATCH /api/v1/tenant/profile` | Business name, company number (check digit), address; audited. The logo waits for a file store |
| `GET` · `POST /api/v1/{customers,suppliers}/{id}/notes` | Notes, newest first, with author name; add one (`Idempotency-Key`) |
| `DELETE /api/v1/{customers,suppliers}/{id}/notes/{note_id}` | Soft-delete a note |

## Configuration

Set in `backend/.env` (compose reads the same file). Process environment variables override `.env`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `APP_ENV` | `development` | `development`, `test` or `production` |
| `AUTH_MODE` | `dev` | `dev` or `session`. `dev` is refused when `APP_ENV=production` ([ADR 0004](../docs/adr/0004-dev-auth-mode.md)) |
| `DEV_USER_EMAIL` | `admin@pplus.local` | Identity used when `AUTH_MODE=dev` |
| `DEV_TENANT_SLUG` | `pplus` | Tenant used when `AUTH_MODE=dev` |
| `LOG_LEVEL` | `INFO` | Log level |
| `LOG_FORMAT` | `console` | `console` or `json` |
| `CORS_ORIGINS` | `["http://localhost:3000"]` | JSON list of allowed origins |
| `IDEMPOTENCY_TTL_HOURS` | `48` | Lifetime of stored idempotency keys |
| `DB_POOL_SIZE` | `5` | Connection pool size |
| `DB_MAX_OVERFLOW` | `10` | Extra connections the pool may open under a burst |
| `DB_POOL_RECYCLE_SECONDS` | `1800` | Connections older than this are replaced on checkout |
| `WEB_CONCURRENCY` | (unset: 1 worker) | Read by uvicorn, not by the app: the number of worker processes. Each worker has its own DB pool (`DB_POOL_SIZE` + `DB_MAX_OVERFLOW`), so keep the product below the database's `max_connections` |
| `PRINCIPAL_CACHE_TTL_SECONDS` | `30` | `AUTH_MODE=dev`: how long the resolved dev principal is reused instead of two lookups per request (`0` turns it off) |
| `DATABASE_URL` | (required) | Runtime role `pplus_app`; migration 0001 takes the role password from here |
| `MIGRATION_DATABASE_URL` | (required) | Owner role `pplus_migrator`; its password must equal `POSTGRES_PASSWORD` |
| `POSTGRES_PASSWORD` | (required for compose) | Password of the db container's `pplus_migrator` user |
| `POSTGRES_DB` | `pplus` | Database name; compose pins it to `pplus`, keep in sync with the URLs |
| `RUN_MIGRATIONS` | `true` | Container entrypoint runs `alembic upgrade head` on start |
| `DB_WAIT_TIMEOUT` | `60` | Seconds the entrypoint waits for the database |
| `SCAN_OLLAMA_URL` | `http://localhost:11434` | Local Ollama server used by `POST /api/v1/receipts/scan` (from Docker use `http://host.docker.internal:11434`) |
| `SCAN_MODEL` | `qwen2.5vl:7b` | Vision model that reads the delivery note; pull it once with `ollama pull qwen2.5vl:7b` |
| `SCAN_TIMEOUT_SECONDS` | `120` | How long a scan may take before it fails with 503 |
| `SCAN_MAX_IMAGE_BYTES` | `8000000` | Largest accepted image; bigger bodies get 400 `request.malformed` |
| `ASSISTANT_TOKEN_SECRET` | `change-me-assistant-token` | HMAC key for the assistant delegation token; `api` only (never passed to ai-service or mcp-server); `make env-check` fails if empty |
| `ASSISTANT_TOKEN_TTL_SECONDS` | `180` | Lifetime of one delegation token |
| `AI_SERVICE_URL` | `http://ai-service:8100` | Base URL of the ai-service the assistant streams turns from |
| `AI_SERVICE_SECRET` | `change-me-ai-service` | Shared secret sent to ai-service; `api` reads it through `env_file`, ai-service gets it through compose interpolation; `make env-check` fails if empty |
| `AI_SERVICE_TIMEOUT_SECONDS` | `90` | How long one assistant turn may run before it is abandoned |
| `ASSISTANT_MAX_TURNS_PER_DAY` | `500` | Per-user daily cap on assistant messages (UTC day; decision batches do not count); beyond it 429 `assistant.daily_limit` |
| `ASSISTANT_HISTORY_TURNS` | `12` | Most recent turns of a conversation sent to the model as history |
| `PREVIEW_SECRET` | `change-me-preview` | Secret shared by ai-service and mcp-server (compose interpolation only); `make env-check` fails if empty |
| `AI_MODE` | `test` | ai-service model: `test` (scripted model, no Ollama) or `real` (local Ollama). The api also reads it to report `mode` on `GET /assistant/conversations/{id}` (admin "test mode" badge) |
| `OLLAMA_URL` | `http://host.docker.internal:11434` | Ollama address as seen from the ai-service container |
| `CHAT_MODEL` | `qwen3:14b` | Chat model ai-service asks Ollama for |
| `CHAT_THINK` | `true` | Whether the model may emit reasoning tokens (slower) |
| `ASSISTANT_ACTION_TTL_SECONDS` | `600` | How long a proposed action card can be approved before `assistant.action_expired` |
| `ASSISTANT_LEASE_SECONDS` | `100` | Execution lease on an approved action; a stale lease may be taken over. Must be greater than `AI_SERVICE_TIMEOUT_SECONDS` (startup refuses otherwise) |
| `ASSISTANT_HEARTBEAT_SECONDS` | `3` | How often the producer of a running assistant turn proves it is alive. |
| `ASSISTANT_HEARTBEAT_STALE_SECONDS` | `9` | A running turn silent this long is a crashed producer: the next message fails and seals it (at least twice the interval). |
| `ASSISTANT_RETENTION_DAYS` | `90` | `make assistant-purge` hard-deletes assistant conversations idle longer than this, and the AI call log of that age. |
| `GIT_SHA` | (empty) | Build revision reported by `/health`; leave unset to keep the image's build-time value |
| `BASE_REGISTRY` | (empty) | Registry prefix for base images, must end with `/`; read by compose interpolation |
| `TEST_DATABASE_URL` | (unset) | Opt-in external test database (migrator role); see [Tests](#tests) |
| `TEST_APP_DATABASE_URL` | (unset) | App-role URL for the external test database |
| `TEST_DATABASE_ALLOW_TRUNCATE` | (unset) | `1` allows truncating a test database whose name lacks `test` |

Missing required values fail at startup with a message naming the variable. Secrets are never logged.

## Receipt scan

`POST /api/v1/receipts/scan` takes a JPEG, PNG or WebP photo of a supplier delivery note as the raw request body and returns `supplier_name`, `external_ref`, `document_date` and `lines` (`sku`, `name`, `qty`, `uom`) as a local vision model read them. It saves nothing and needs no `Idempotency-Key`; the admin matches the result to its suppliers and items on `/receipts/new` and leaves the draft for review. It needs a running Ollama (`ollama serve`) with the model pulled; without one it answers 503 `not_ready` (`check=receipt_scan`) and the form keeps working by hand. No cloud service is called.

## Building the image

Plain Docker, against a database that is already migrated (or leave `RUN_MIGRATIONS=true`):

```bash
make build          # docker build -t pplus-api ./
docker run --rm -d --name pplus-plain --network pplus_default -p 8005:8000 --env-file .env pplus-api
curl -s localhost:8005/api/v1/readyz
```

Port 8005 must be free: stop the compose api service first (`docker compose -f ../compose.yaml --env-file .env stop api`; keep the db container and network up), or map another host port (for example `-p 8006:8000`).

The container waits up to `DB_WAIT_TIMEOUT` seconds for the database, runs migrations when `RUN_MIGRATIONS=true`, then starts uvicorn as a non-root user.

### Regenerating uv.lock

`uv.lock` is committed and resolved against public PyPI only. Docker, CI and `make install` use `uv sync --frozen`, so they never re-resolve. Regenerate the lock after any dependency change, off the private network (a lock made behind a mirror would record the mirror's URLs):

- **Option A (GitHub Actions):** Actions, "lock" workflow, Run workflow; download the `uv-lock` artifact; copy `uv.lock` to `backend/uv.lock`; commit it.
- **Option B (local, a machine without a private-index uv config):**

  ```powershell
  $env:UV_NO_CONFIG=1; uv lock --default-index https://pypi.org/simple
  ```

  ```bash
  UV_NO_CONFIG=1 uv lock --default-index https://pypi.org/simple
  ```

Building the image requires network access to the lock's index (public PyPI), or a mirror that serves the same file paths; otherwise build off-network. `make lock` only prints these instructions. `tests/unit/test_lockfile.py` fails if the lock is missing or contains any non-PyPI registry source.

### Behind a package mirror

If base images or Python packages must come from a private mirror, and the mirror uses a private CA, pass them to the build without baking anything into the image:

```bash
docker build \
  --build-arg BASE_REGISTRY=registry.example/proxy/ \
  --secret id=ca_cert,src=/path/to/mirror-ca.pem \
  --secret id=uv_env,src=/path/to/uv.env \
  -t pplus-api ./
```

- `BASE_REGISTRY` is concatenated before the image name, so it must end with `/`.
- `ca_cert` is a PEM file trusted for the dependency install step only.
- `uv_env` is an env file sourced for that step only. Note: the build uses `uv sync --frozen`; frozen installs fetch the lock's recorded (public PyPI) URLs. Whether a mirror setting redirects them is not verified: behind a mirror, confirm before relying on it. Building needs network access to the lock's index or a mirror that serves the same file paths.
- Both secrets are optional and never stored in a layer. Never disable TLS verification. Never commit these files or URLs.

## Project layout and conventions

```text
app/
  main.py            create_app() and the module-level app
  ai_client/         empty placeholder package (AI service client, later)
  api/               HTTP layer: routers (v1/), dependencies, error handlers, middleware
  modules/           business modules: tenant, identity, catalog, partners, documents,
                     ledger, idempotency, audit, outbox; registry.py wires the modules
  platform/          settings, db/Unit-of-Work, clock, ids, errors, messages, logging
  seed/              seed command and data
alembic/             migrations (hand-reviewed)
scripts/             entrypoint, wait_for_db, restart_check, coverage_gate, openapi_snapshot
tests/               unit/ and integration/
```

- Layers: `app.api` -> `app.modules` -> `app.platform`, enforced by `make lint-imports`. Routers never import a module's `models.py` or `repo.py`; modules never import another module's `models.py`.
- Time and ids only through `app.platform.clock.utcnow()` and `app.platform.ids.uuid7()`. `Decimal` for all quantities and money; no `float` in `app/`.
- Errors are `AppError` subclasses with Hebrew and English text in `app/platform/messages.py`.
- Repository rules: [`CLAUDE.md`](../CLAUDE.md).
- Decisions: [0001 record decisions](../docs/adr/0001-record-architecture-decisions.md), [0002 ledger locking](../docs/adr/0002-ledger-locking.md), [0003 unit hierarchy](../docs/adr/0003-uom-hierarchy.md), [0004 dev auth mode](../docs/adr/0004-dev-auth-mode.md), [0005 Postgres-only tests](../docs/adr/0005-postgres-only-tests.md), [0006 RLS per transaction](../docs/adr/0006-rls-per-transaction.md).
- Deviations and open items: [`docs/specs/backlog.md`](../docs/specs/backlog.md).

## Operations notes

- Do not enable server-side `log_statement=all` on the database: it would write bound parameters (business data) to the Postgres log.
- `uv.lock` is committed and resolved against public PyPI; installs use `uv sync --frozen`. After changing dependencies regenerate it off-network (`make lock` prints the steps; see [Regenerating uv.lock](#regenerating-uvlock)). `tests/unit/test_lockfile.py` guards that it contains only public PyPI sources.
- `make down-volumes` is the only destructive target; see [Restart and persistence procedure](#restart-and-persistence-procedure).

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `/api/v1/readyz` returns 503 | The schema is not migrated or the database is unreachable: `make migrate`, check the URLs (`db` vs `localhost`) |
| `backend/.env is missing` | `cp .env.example .env` |
| Role `pplus_app` password rejected after editing `DATABASE_URL` | The role was created on first migrate with the old password. Recreate the local database: `make down-volumes`, then `make up` |
| Port 5432 or 8005 already in use | Stop the other process or the other compose stack (`make down`) |
| `stock.busy` (409) on a posting | Another transaction holds the same stock row; retry the request once |
| Integration tests skipped | Start Docker, or set `TEST_DATABASE_URL` |
| Tests refuse to truncate | The external database name lacks `test`; use a dedicated test database or set `TEST_DATABASE_ALLOW_TRUNCATE=1` |

### Assistant retention

`make assistant-purge` (`TENANT=<slug>` to name a tenant; default `DEV_TENANT_SLUG`) runs `python -m app.modules.assistant.purge` as the runtime role: it hard-deletes conversations idle for `ASSISTANT_RETENTION_DAYS` with their messages, turns, actions and feedback, and the `ai_call` rows that old, and prints counts only. Schedule it daily; see `docs/runbook-assistant.md`.

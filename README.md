# Pplus

**Warehouse and inventory management for a small Israeli packaging distributor**, built around an append-only stock ledger. A FastAPI backend on PostgreSQL 16 (EX1), plus the Hebrew-first warehouse UI and the public landing page that run on it (EX2).

[Quick start](#quick-start) · [API tour](#api-tour) · [Configuration](#configuration) · [Roadmap and status](#roadmap-and-status) · [Design docs](docs/design/README.md) · [Backlog](docs/specs/backlog.md)

## Contents

1. [What this is](#what-this-is)
2. [Architecture at a glance](#architecture-at-a-glance)
3. [Prerequisites](#prerequisites)
4. [Quick start](#quick-start)
5. [Run the tests](#run-the-tests)
6. [Persistence and restart](#persistence-and-restart)
7. [API tour](#api-tour)
8. [Configuration](#configuration)
9. [Project layout and conventions](#project-layout-and-conventions)
10. [Evidence record](#evidence-record)
11. [AI-use note](#ai-use-note)
12. [Open-source contributions](#open-source-contributions)
13. [Roadmap and status](#roadmap-and-status)

## What this is

Pplus tracks stock for a business that sells packaging by the unit, roll, carton and pallet. Items have a unit hierarchy. Stock changes only through documents (receipts, shipments, adjustments, transfers), each posted in a single database transaction, and any posted document can be reversed by a mirrored one. Nothing in the ledger is edited or deleted. The product is three surfaces on one backend: a public landing page, a warehouse-management UI and, from EX3, an AI-assisted receiving service. The full design is in [`docs/design/`](docs/design/README.md); start with [`03-backend.md`](docs/design/03-backend.md).

| Component | What it is | Stack | Guide |
| --- | --- | --- | --- |
| [`backend/`](backend/) | The `/api/v1` HTTP API and the only owner of data: row-level security per tenant, idempotent commands, optimistic `version` checks, RFC 9457 errors in Hebrew and English | Python 3.12, FastAPI, SQLAlchemy 2 async, Alembic, PostgreSQL 16 | [`backend/README.md`](backend/README.md) |
| [`apps/admin/`](apps/admin/) | The warehouse UI: catalog, documents with posting and reversal, the ledger, customers and suppliers, settings, a 3D warehouse map and truck loading. Hebrew and RTL | React, Vite, TypeScript | [`apps/admin/README.md`](apps/admin/README.md) |
| [`apps/web/`](apps/web/) | The public landing page with a quote request | Next.js (static), TypeScript | [`apps/web/README.md`](apps/web/README.md) |

Login, the public leads API and a few R2 features are not built yet; [Roadmap and status](#roadmap-and-status) has the list. Every deliberate omission and deviation from the spec is tracked in [`docs/specs/backlog.md`](docs/specs/backlog.md).

## Architecture at a glance

```text
     EX2 (this repo)                 EX1 + EX2 (this repo)                 EX3 (later)
 +-------------------+          +-------------------------------+       +----------------+
 | apps/admin  :3000 |   HTTP   |  Backend (FastAPI)     :8005  |  HTTP |  ai-service    |
 | warehouse UI      +--------->|  /api/v1  tenant, catalog,    |<------+  (separate app)|
 +-------------------+          |  partners, documents, ledger, |       +----------------+
 +-------------------+          |  warehouses, fleet            |
 | apps/web    :3001 |          +---------------+---------------+
 | landing page      |                          | SQL (RLS, 2 roles)
 +-------------------+                  +-------v--------+
                                        | PostgreSQL 16  |   volume: pplus_pgdata
                                        +----------------+
```

- **The backend is the only owner of data.** The frontends and the AI service never touch the database; they call the API.
- **The admin calls the API same-origin:** its dev server proxies `/api` to `:8005`.
- **The landing page does not call the API yet.** Its quote form falls back to WhatsApp or email until the public leads endpoint exists.
- **Events are already recorded.** Every transaction writes its outbox rows; the worker that relays them arrives in EX3.

## Prerequisites

| Tool | Needed for |
| --- | --- |
| Docker with Compose v2 | The database and the API container; the backend tests start Postgres through testcontainers |
| [`uv`](https://docs.astral.sh/uv/) and Python 3.12 | `make test`, `make restart-check` and running the API on the host. Needed even on the Docker path |
| Node 20+ and npm | The two frontends |
| GNU `make` | Optional. On Windows, run the commands in Git Bash, or use the `uv run ...` and `docker compose ...` equivalents listed in [`backend/README.md`](backend/README.md) |
| `curl` and [`jq`](https://jqlang.github.io/jq/) | The [API tour](#api-tour) only |

## Quick start

From a fresh clone, these steps bring up the database, the API with starter data, and the warehouse UI.

**1. Backend** (Docker; the grader path):

```bash
cd backend
cp .env.example .env     # placeholder values; edit the passwords before the first `make up`
make up                  # builds the images, starts db + api + ai-service + mcp-server, applies migrations
make seed                # tenant, admin user, locations, units, items, partners, opening balance
```

Check it: <http://localhost:8005/api/v1/docs> opens Swagger UI, and `curl http://localhost:8005/api/v1/health` returns `200`.

**2. Warehouse UI** (in a second terminal):

```bash
cd apps/admin
npm install
npm run dev              # http://localhost:3000 (/api is proxied to :8005)
npm run demo             # optional, once after `make seed`: 60 days of receipts, shipments and adjustments
```

With the default `AUTH_MODE=dev` there is no login: every request acts as the seeded admin. With `AUTH_MODE=session` the admin shows a login screen; `make seed` gives the seeded `admin@pplus.local` the development password `pplus-dev-password` (never when `APP_ENV=production`, and never over a password that is already set). To use another backend: `PPLUS_API_ORIGIN=http://host:8005 npm run dev`.

**3. Landing page** (optional; needs no backend):

```bash
cd apps/web
npm install
npm run dev              # http://localhost:3001
```

### Other ways to run the backend

<details>
<summary><b>API on the host, database in Docker</b> (for development, with reload)</summary>

In `backend/.env`, switch both database URLs to `localhost` (they are in the file as commented lines).

```bash
cd backend
cp .env.example .env
make install             # uv sync
make db-up               # starts only the db container
make migrate             # alembic upgrade head, as the owner role
make seed-local          # seed as the runtime role (idempotent)
make dev                 # uvicorn with reload on :8005
```

</details>

<details>
<summary><b>Plain <code>docker build</code> + <code>docker run</code></b> (no compose)</summary>

You run PostgreSQL yourself. The API container needs two URLs: `DATABASE_URL` (runtime role `pplus_app`, row-level security applies) and `MIGRATION_DATABASE_URL` (owner role `pplus_migrator`, used by the entrypoint to run `alembic upgrade head`). The first migration creates `pplus_app` with the password found in `DATABASE_URL`.

```bash
docker network create pplus-net

# PostgreSQL with a named volume (data survives container removal)
docker run -d --name pplus-db --network pplus-net \
  -e POSTGRES_USER=pplus_migrator -e POSTGRES_PASSWORD=change-me-migrator -e POSTGRES_DB=pplus \
  -v pplus_pgdata:/var/lib/postgresql/data postgres:16-alpine

# API image and container
docker build -t pplus-api ./backend
docker run -d --name pplus-api --network pplus-net -p 8005:8000 \
  -e DATABASE_URL=postgresql+asyncpg://pplus_app:change-me-app@pplus-db:5432/pplus \
  -e MIGRATION_DATABASE_URL=postgresql+asyncpg://pplus_migrator:change-me-migrator@pplus-db:5432/pplus \
  pplus-api

curl http://localhost:8005/api/v1/health      # 200 {"status":"ok",...}
docker exec pplus-api python -m app.seed      # optional: load the starter data
```

The container waits for the database (`DB_WAIT_TIMEOUT`, default 60 s) and runs migrations on start (`RUN_MIGRATIONS=true`). Replace the placeholder passwords before any use beyond a local test.

</details>

## AI assistant

The admin app has a chat panel backed by three services. The backend owns conversations, pending actions and a short-lived scoped token; the stateless [`ai-service/`](ai-service/) (Pydantic AI on a local Ollama model) streams the turns; the internal [`mcp-server/`](mcp-server/) gives it tools that call the backend REST API as the user. Writes are only proposed as cards and run after the user approves. `ai-service` and `mcp-server` publish no ports and see none of the database or token secrets; the backend keeps working when either is down.

```bash
cd backend
cp .env.example .env     # set the three assistant secrets (PREVIEW_SECRET, AI_SERVICE_SECRET, ASSISTANT_TOKEN_SECRET)
make up                  # db + api + ai-service + mcp-server; AI_MODE=test uses no Ollama
```

To use a real local model set `AI_MODE=real`, run `ollama pull qwen3:14b` and see [`docs/runbook-assistant.md`](docs/runbook-assistant.md) for Ollama settings and a symptom-to-fix table for every assistant error code. Operations (metrics and alerts, model slots and queue, model digest pin, prompt rollout, privacy guard) and load testing (`scripts/load_test.py`, results in [`docs/assistant-capacity.md`](docs/assistant-capacity.md)) are in the runbook. Each service has its own `make check` (`ai-service/`, `mcp-server/`), run by CI.

## Run the tests

No test calls the network, an AI model or a paid API.

| Suite | Command | Needs |
| --- | --- | --- |
| Backend, everything `make check` runs: lint, mypy, import contracts, tests, coverage gate, OpenAPI snapshot | `cd backend && make check` | `uv`, Docker running |
| Backend tests with coverage (fails below 85 %) | `cd backend && make test` | `uv`, Docker running |
| Backend unit tests only | `cd backend && make test-fast` | `uv` |
| Admin types and component tests (Vitest) | `cd apps/admin && npm run typecheck && npm run test:vitest` | Node |
| Admin browser tests (Playwright) | `cd apps/admin && npm run test:e2e` | Node, Edge (or `PW_CHANNEL=none`) |
| Landing page | `cd apps/web && npm test` | Node |

**Backend.** The suite needs a Postgres 16. By default it starts one with testcontainers, so Docker must be running. To use your own database, set `TEST_DATABASE_URL` (owner role) and optionally `TEST_APP_DATABASE_URL` (runtime role); see the commented block in `.env.example`.

- **Unit tests:** unit-hierarchy factor resolution and Decimal exactness, the posting planner for every document kind and reversals, stock guards, capability and rules validation, schema strictness, pagination cursors, a no-`float` check.
- **Integration tests** (the API through the ASGI app against real Postgres), the 18 named tests of spec section 8.3: CRUD and validation errors (1), first receipt of a new item (2), posting with numbering, snapshots, outbox and audit (3), negative-stock rule (4), adjustments (5), idempotency (6), version conflicts (7), frozen UoM snapshots (8), duplicate delivery note (9), reversal (10), concurrency without deadlocks (11), ledger immutability (12), row-level security (13), ledger rebuild and drift (14), health and readiness (15), capability guards (16), cursor pagination (17), OpenAPI snapshot (18).
- **Coverage gates:** 85 % for `app/` overall and 90 % each for `modules/ledger` and `modules/documents` (`make coverage-gate`, reads `coverage.json` from `make test`).

**Frontends.**

- **Vitest** covers the pure modules, every shared component, and the page screens through a fake API that answers the real endpoints, including the error paths (problem+json, `409` conflicts, offline, retry).
- **Playwright** drives the real admin in a browser against a stateful in-memory mock of the API (`apps/admin/e2e/mock/`), so it needs no backend. There is one spec file per screen, phone-viewport specs, and an axe pass (WCAG 2.1 A/AA) on every screen in light and dark mode. It uses the system Edge; `PW_CHANNEL=none` uses a Playwright-managed Chromium.

**CI** runs on GitHub Actions. [`ci.yml`](.github/workflows/ci.yml) runs the backend gates plus the `ai-service` and `mcp-server` jobs (lock check, then each project's `make check`). [`frontend-ci.yml`](.github/workflows/frontend-ci.yml) runs the admin typecheck and Vitest and builds the landing page on every push, and runs Playwright on pull requests.

## Persistence and restart

Data lives in the named Docker volume `pplus_pgdata`. Stopping or removing containers does not delete it.

```bash
cd backend
make up                  # db + api + ai-service + mcp-server, migrations applied
make seed                # starter data
curl -X POST ...         # create a record (see the API tour), note its id
make down                # containers stop; volume pplus_pgdata survives
make up
curl .../api/v1/items/<id>   # the record is still there
```

`make restart-check` runs this whole procedure as a script (create an item, `compose down`, `compose up`, read it back) and exits non-zero on any mismatch. It expects the stack to be up and seeded (`make up && make seed`) and prints `restart-check: OK` on success.

`python scripts/stack_smoke.py` is the end-to-end check of the assistant: it starts the full stack (api, ai-service, mcp-server) under its own compose project `pplus-smoke` (separate ports, volume and image tags, so a running `pplus` stack is untouched), approves an assistant stock adjustment, and checks the outage and secret-isolation behaviour. It needs Docker and runs in CI as the `stack-smoke` job; see [`docs/runbook-assistant.md`](docs/runbook-assistant.md).

`make eval MODEL=qwen3:8b THINK=off` (and `THINK=on`, `MODEL=qwen3:14b`) in `ai-service/` measures the assistant with the real local model: 107 Hebrew-first cases (read, write, ambiguous, multistep, prompt injection) through the full stack, under its own compose project `pplus-eval` (own ports and volume; your `pplus` stack and `pplus_pgdata` are never touched), with the database reset between write cases. It needs Docker, make, uv and Ollama on the host with the model pulled. `REPEAT=3` runs every case three times (per-case pass rate, Wilson 95 % interval per kind) and `make eval-gate` checks a results file against `ai-service/evals/thresholds.yaml`; a nightly workflow (`eval-nightly.yml`, self-hosted `gpu` runner) does both. `make eval-test` does the same run with the scripted model and no Ollama, to prove the harness (its pass rates are meaningless; the gate refuses it). Results, the comparison and the chosen model default: [`ai-service/evals/README.md`](ai-service/evals/README.md) and `ai-service/evals/results/`.

> [!WARNING]
> **`make down-volumes` is the only command that destroys data.** It removes the `pplus_pgdata` volume and everything in it, after printing a warning.

## API tour

Six calls, in order. They assume the stack from the quick start is running and seeded, and that `curl` and [`jq`](https://jqlang.github.io/jq/) are available (a Bash shell; on Windows use Git Bash). `POST` calls that create or post things need an `Idempotency-Key` header (any fresh UUID); a missing key returns `428`, repeating a key with the same body replays the stored response, repeating it with a different body returns `422`.

```bash
API=http://localhost:8005/api/v1
uid() { python -c 'import uuid; print(uuid.uuid4())'; }
CAT=$(curl -s "$API/categories" | jq -r '.items[0].id')
SUP=$(curl -s "$API/suppliers" | jq -r '.items[0].id')
CUS=$(curl -s "$API/customers" | jq -r '.items[0].id')
```

**1. Create an item** (expected `201`, with a `Location` header):

```bash
ITEM=$(curl -s -X POST "$API/items" \
  -H "Content-Type: application/json" -H "Idempotency-Key: $(uid)" \
  -d "{\"sku\":\"DEMO-001\",\"name_he\":\"פריט הדגמה\",\"name_en\":\"Demo item\",
       \"category_id\":\"$CAT\",\"base_uom_code\":\"unit\",\"display_uom_code\":\"unit\",
       \"reorder_point\":\"10\"}" | jq -r '.id')
echo "$ITEM"
```

**2. Create a receipt draft** for 100 units (expected `201`; the document has `status: "draft"` and a `version`):

```bash
DOC=$(curl -s -X POST "$API/receipts" \
  -H "Content-Type: application/json" -H "Idempotency-Key: $(uid)" \
  -d "{\"supplier_id\":\"$SUP\",\"external_ref\":\"DN-1001\",
       \"lines\":[{\"item_id\":\"$ITEM\",\"qty\":\"100\",\"uom_code\":\"unit\"}]}")
DOC_ID=$(echo "$DOC" | jq -r '.id'); DOC_VER=$(echo "$DOC" | jq -r '.version')
```

**3. Post the receipt** (expected `200`; the receipt gets its number and one stock move per line):

```bash
curl -s -X POST "$API/documents/$DOC_ID/post" \
  -H "Content-Type: application/json" -H "Idempotency-Key: $(uid)" \
  -d "{\"version\":$DOC_VER}" | jq '{status, display_number, moves: [.lines[].moves[].qty_base]}'
# {"status": "posted", "display_number": "RCT-000001", "moves": ["100"]}
```

**4. Read availability** (expected `200`; quantities in base units, `*_display` in the display unit):

```bash
curl -s "$API/items/$ITEM/availability" | jq '{on_hand, reserved, available}'
# {"on_hand": "100", "reserved": "0", "available": "100"}
```

**5. Ship more than is on hand.** The draft is accepted (expected `201`); posting it is refused with `422` and code `stock.negative` (an `application/problem+json` body), and nothing is written:

```bash
SHP=$(curl -s -X POST "$API/shipments" \
  -H "Content-Type: application/json" -H "Idempotency-Key: $(uid)" \
  -d "{\"customer_id\":\"$CUS\",
       \"lines\":[{\"item_id\":\"$ITEM\",\"qty\":\"150\",\"uom_code\":\"unit\"}]}")
SHP_ID=$(echo "$SHP" | jq -r '.id'); SHP_VER=$(echo "$SHP" | jq -r '.version')
curl -s -X POST "$API/documents/$SHP_ID/post" \
  -H "Content-Type: application/json" -H "Idempotency-Key: $(uid)" \
  -d "{\"version\":$SHP_VER}" | jq '{status, code}'
# {"status": 422, "code": "stock.negative"}
```

**6. Reverse the receipt** (expected `200`; the response is the new mirrored receipt, already posted, and on-hand returns to `0`). Reversing it again returns `409` with code `document.already_reversed`:

```bash
curl -s -X POST "$API/documents/$DOC_ID/reverse" -H "Idempotency-Key: $(uid)" \
  | jq '{kind, source, status, display_number, ref_document_id}'
# {"kind": "receipt", "source": "reversal", "status": "posted", "display_number": "RCT-000002", "ref_document_id": "<DOC_ID>"}
curl -s -X POST "$API/documents/$DOC_ID/reverse" -H "Idempotency-Key: $(uid)" | jq '{status, code}'
# {"status": 409, "code": "document.already_reversed"}
```

The document numbers assume a freshly seeded database (the seed posts only `ADJ-000001`); `test_api_tour.py` runs these six steps with the same bodies on every test run.


## Configuration

The backend reads `backend/.env`. Copy it from `backend/.env.example`; `.env` is git-ignored. The defaults below are the template's values. The passwords are placeholders: change them before the first `make up`. On the host instead of in compose, use `localhost` instead of `db` in the two database URLs.

**Application and auth**

| Variable | Default | Meaning |
| --- | --- | --- |
| `APP_ENV` | `development` | `development`, `test` or `production`. `AUTH_MODE=dev` is refused when `production`. |
| `AUTH_MODE` | `dev` | `dev` resolves the seeded admin user. `session` signs users in with `POST /api/v1/auth/login` (Argon2id password, `HttpOnly` `pplus_session` cookie, `Secure` when `APP_ENV=production`, 12 h idle / 30 d absolute limits) and requires the `X-CSRF-Token` header on `POST`, `PUT`, `PATCH` and `DELETE`; without a session routes answer `401 auth.unauthenticated`. |
| `DEV_USER_EMAIL` | `admin@pplus.local` | User resolved when `AUTH_MODE=dev`. |
| `DEV_TENANT_SLUG` | `pplus` | Tenant resolved when `AUTH_MODE=dev`. |
| `PRINCIPAL_CACHE_TTL_SECONDS` | `30` | `AUTH_MODE=dev`: how long the resolved dev principal is reused instead of two lookups per request (`0` turns it off). |
| `CORS_ORIGINS` | `["http://localhost:3000"]` | JSON list of allowed browser origins. |
| `IDEMPOTENCY_TTL_HOURS` | `48` | How long idempotency keys are kept. |
| `LOG_LEVEL` | `INFO` | Log verbosity. |
| `LOG_FORMAT` | `console` | `console` or `json`. |
| `WEB_CONCURRENCY` | (unset: 1 worker) | Read by uvicorn, not by the app: the number of worker processes. Each worker has its own DB pool, so keep workers × (`DB_POOL_SIZE` + `DB_MAX_OVERFLOW`) below the database's `max_connections`. |
| `GIT_SHA` | unset | Optional; reported by `/health` and Sentry when set. |
| `SENTRY_DSN` | unset | Opt-in Sentry DSN for error tracking across `api`, `ai-service` and `mcp-server`. Unset disables Sentry completely (zero network, zero background threads). |
| `SENTRY_TRACES_SAMPLE_RATE` | `0` | Sentry performance trace sampling ratio in `[0, 1]` (`Decimal`). |
| `OTEL_SERVICE_NAME` | unset | Optional service name tag attached to telemetry and tracing. |

**Database**

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql+asyncpg://pplus_app:app@db:5432/pplus` | Runtime database role `pplus_app` (row-level security applies). Required. Migration 0001 creates the role with the password in this URL. |
| `MIGRATION_DATABASE_URL` | `postgresql+asyncpg://pplus_migrator:change-me-migrator@db:5432/pplus` | Owner role `pplus_migrator`, used by Alembic. Required. Its password must equal `POSTGRES_PASSWORD`. |
| `POSTGRES_PASSWORD` | `change-me-migrator` | Password of the `db` container's `pplus_migrator` user. |
| `POSTGRES_DB` | `pplus` | Database name (compose pins it to `pplus`). |
| `RUN_MIGRATIONS` | `true` | Whether the api container runs `alembic upgrade head` on start. |
| `DB_WAIT_TIMEOUT` | `60` | Seconds the entrypoint waits for the database. |
| `DB_POOL_SIZE` | `5` | Connection pool size. |
| `DB_MAX_OVERFLOW` | `10` | Extra connections the pool may open under a burst. |
| `DB_POOL_RECYCLE_SECONDS` | `1800` | Connections older than this are replaced on checkout. |
| `BASE_REGISTRY` | unset | Optional prefix for base images (must end with `/`); read by compose. |

**Receipt scan** (optional; without Ollama, `POST /receipts/scan` answers `503 not_ready` and everything else works)

| Variable | Default | Meaning |
| --- | --- | --- |
| `SCAN_OLLAMA_URL` | `http://localhost:11434` | The local Ollama server. From the api container use `http://host.docker.internal:11434`. |
| `SCAN_MODEL` | `qwen2.5vl:7b` | The vision model (`ollama pull qwen2.5vl:7b` once). |
| `SCAN_TIMEOUT_SECONDS` | `120` | How long one model call may take. |
| `SCAN_MAX_IMAGE_BYTES` | `8000000` | The largest image accepted; larger bodies get `400 request.malformed`. |
| `ASSISTANT_TOKEN_SECRET` | `change-me-assistant-token` | HMAC key for the assistant's delegation token; only `api` receives it; `make env-check` fails if empty. |
| `ASSISTANT_TOKEN_TTL_SECONDS` | `180` | Lifetime of one delegation token. |
| `AI_SERVICE_URL` | `http://ai-service:8100` | Base URL of the ai-service the assistant streams turns from. |
| `AI_SERVICE_SECRET` | `change-me-ai-service` | Shared secret sent to ai-service; `make env-check` fails if empty. |
| `AI_SERVICE_TIMEOUT_SECONDS` | `90` | How long one assistant turn may run before it is abandoned. |
| `AI_TURN_BUDGET_SECONDS` | `80` | The ai-service's own turn budget (compose passes it as `TURN_TIMEOUT_SECONDS`, queue wait included). Startup refuses unless `AI_SERVICE_TIMEOUT_SECONDS` is at least 5 s longer, so a turn that ran writes ends with its results before the backend gives up. |
| `ASSISTANT_MAX_TURNS_PER_DAY` | `500` | Per-user daily cap on assistant turns (message turns since UTC midnight); beyond it 429 `assistant.daily_limit`. |
| `ASSISTANT_HISTORY_TURNS` | `12` | Most recent turns of a conversation sent to the model as history. |
| `ASSISTANT_ACTION_TTL_SECONDS` | `600` | How long a proposed action card can be approved before `assistant.action_expired`. |
| `ASSISTANT_LEASE_SECONDS` | `100` | Execution lease on an approved action; a stale lease may be taken over. Must be greater than `AI_SERVICE_TIMEOUT_SECONDS` (startup refuses otherwise). |
| `ASSISTANT_HEARTBEAT_SECONDS` | `3` | How often the producer of a running assistant turn proves it is alive. |
| `ASSISTANT_HEARTBEAT_STALE_SECONDS` | `9` | A running turn silent this long is a crashed producer: the next message fails and seals it (at least twice the interval). |
| `ASSISTANT_RETENTION_DAYS` | `90` | `make assistant-purge` hard-deletes assistant conversations idle longer than this, and the AI call log of that age. |
| `PREVIEW_SECRET` | `change-me-preview` | Secret shared by ai-service and mcp-server for the out-of-band preview call; `make env-check` fails if empty. |
| `AI_MODE` | `test` | ai-service model: `test` (scripted deterministic model, no Ollama: "כמה" searches items and answers, "הוסף" proposes `adjust_stock` of +1) or `real` (local Ollama); see [`docs/runbook-assistant.md`](docs/runbook-assistant.md). The api also reads it only to tell the admin (`mode` on `GET /assistant/conversations/{id}`) to show a "test mode" badge. |
| `OLLAMA_URL` | `http://host.docker.internal:11434` | Ollama address as seen from the ai-service container. |
| `CHAT_MODEL` | `pplus-qwen3-14b` | Chat model the ai-service asks Ollama for: derived from `qwen3:14b` with an 8192-token context (`make -C ai-service ollama-model`). |
| `CHAT_THINK` | `false` | Whether the model may emit reasoning tokens (slower; `false` really turns reasoning off). |
| `CHAT_TEMPERATURE` | `0.3` | Sampling temperature of the chat model (0 = greedy drifts into other scripts more often). |
| `CHAT_TOP_P` | `0.8` | Nucleus sampling of the chat model. |
| `MAX_OUTPUT_TOKENS` | `2048` | Cap of one model call. |
| `MAX_TOOL_CALLS` | `12` | Tool calls per turn; more ends the turn with `assistant.turn_limit`. |
| `MAX_WRITE_PROPOSALS` | `5` | Write actions per approval batch; more are denied and the model is told. |
| `ADJUST_MULTI_MAX_LINES` | `20` | mcp-server: most lines on one `adjust_stock_multi` (stock count) approval card. |
| `TOOL_ROUTING` | `true` | Tool router (`false` = keyword-only, never all 56 tools, which do not fit the 8k window): each turn sends `core` plus the tool groups the request needs (keywords, admin page, tools used earlier), and caps the estimated tokens of the tool schemas; past the cap the least certain groups are dropped first. |
| `TOOL_SCHEMA_MAX_TOKENS` | `3300` | Hard cap on the estimated tokens of the tool schemas of one model call; past it the least certain groups are dropped first (never core, loaded groups or the tools of a pending approval). |
| `VERIFY_TIMEOUT_SECONDS` | `20` | Own deadline of the write check; past it (or on an error) the card is shown unchecked (the approval still gates the write). |
| `VERIFY_MAX_TOKENS` | `1024` | Reasoning budget of the write check. |
| `PROGRESS_EVENT` | `true` | The ai-service sends an immediate `thinking` progress step, so the first event of a turn never waits for the queue or the model. |
| `VERIFY_WRITES` | `true` | A second reasoning call confirms every proposed write before its card is shown. |
| `PROMPT_VERSION` | `assistant.v2` | Prompt file in `ai-service/app/prompts` (`assistant.v1` to roll back). |
| `OLLAMA_BASE_URLS` | unset | Optional comma list of model servers (overrides `OLLAMA_URL`); turns go to the least busy healthy one, a failed one is skipped. |
| `MODEL_SLOTS_PER_ENDPOINT` | `1` | Turns one model server runs at the same time; more wait in line (see `docs/assistant-capacity.md`). |
| `QUEUE_MAX_LENGTH` | `8` | Turns allowed to wait for a slot; one more gets the stream error `assistant.busy`. Waiting turns are told their position. |
| `QUEUE_MAX_WAIT_SECONDS` | `30` | The longest wait for a slot before `assistant.busy`; it counts toward the 90 s turn budget. |
| `MODEL_DIGEST` | unset | Pin of `CHAT_MODEL`'s weights (12 or more hex characters of the ID `ollama list` shows). Another digest degrades `/health` and refuses chat with `assistant.model_mismatch`. Empty = no pin. |
| `ALLOW_REMOTE_MODEL` | `false` | The ai-service (chat model) and the api (`SCAN_OLLAMA_URL`) refuse to start when a model URL is not loopback, RFC 1918, link-local, ULA or a local/compose-internal name; `true` allows it on purpose (personal data then leaves your network) and logs a warning. |
| `SCRIPTED_DELAY_MS` | `0` | `AI_MODE=test` only: pause before every scripted model response, so load tests can imitate a slow model. |
| `GRAFANA_ADMIN_PASSWORD` | unset | Required by `make monitoring-up`: the Grafana admin password (the container refuses to start without one; there is no default). |
| `METRICS_TOKEN` | unset | Bearer token for `GET /metrics` on `api` and `ai-service`. Unset disables `/metrics` (404). Also block `/metrics` at the reverse proxy. |
| `RATE_LIMIT_ENABLED` | unset | Postgres token-bucket rate limiter (no Redis; shared by all api workers). Unset means on when `APP_ENV=production` and off otherwise; `true`/`false` overrides. A refused request is `429 rate_limit.exceeded` with `Retry-After` (seconds). Run uvicorn with `--proxy-headers` behind a proxy so the client address is the real one. |
| `RATE_LIMIT_AUTH_PER_MINUTE` | `10` | Requests per minute and client address to `POST /api/v1/auth/login` (failed attempts count). |
| `RATE_LIMIT_ASSISTANT_PER_MINUTE` | `30` | Requests per minute and user to the assistant's message and decision endpoints. |

**Tests**

| Variable | Default | Meaning |
| --- | --- | --- |
| `TEST_DATABASE_URL` | unset | Optional; owner-role URL of a database for the tests instead of a testcontainer. |
| `TEST_APP_DATABASE_URL` | unset | Optional; runtime-role URL for the same test database. |
| `TEST_DATABASE_ALLOW_TRUNCATE` | unset | Set to `1` to allow truncation when the test database name does not contain `test`. |

**Frontends** (environment variables of the shell that runs `npm`, not `backend/.env`)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PPLUS_API_ORIGIN` | `http://localhost:8005` | Admin dev server: the backend that `/api` is proxied to. |
| `PW_CHANNEL` | `msedge` | Admin Playwright browser: `chrome`, or `none` for a Playwright-managed Chromium. |
| `PW_PORT` | `4317` | Admin Playwright: the port of the Vite server it starts. |
| `NEXT_PUBLIC_LEADS_URL` | unset | Landing page: where the quote form posts. Unset, the form opens WhatsApp or email. |
| `VITE_SENTRY_DSN` | unset | Admin UI: opt-in Sentry DSN for frontend error reporting. Unset disables telemetry completely (zero network). |

## Project layout and conventions

```text
README.md            this file (course-facing)
CLAUDE.md            binding conventions for AI-assisted work
compose.yaml         db + api + ai-service + mcp-server (+ seed one-shot under the "tools" profile)
backend/             FastAPI app, Alembic migrations, tests, Dockerfile, Makefile
apps/admin/          warehouse UI (React + Vite), Vitest and Playwright suites
apps/web/            public landing page (Next.js)
docs/design/         product, UI and backend design
docs/specs/          EX1 implementation spec, API endpoints and backlog
docs/adr/            architecture decision records
.github/workflows/   CI
```

| Read this | For |
| --- | --- |
| [`CLAUDE.md`](CLAUDE.md) | The rules every change follows: stack, layering, Decimal-only quantities, ledger-only stock changes, RLS on every tenant table |
| [`backend/README.md`](backend/README.md) | Developer guide: module layout, migrations, quality gates, Windows equivalents of the `make` targets, regenerating `uv.lock`, troubleshooting |
| [`apps/admin/README.md`](apps/admin/README.md) | Every admin screen and route, the test suites, browser storage keys |
| [`apps/web/README.md`](apps/web/README.md) | The landing page, its content files and the quote request |
| [`docs/specs/ex1-backend-spec.md`](docs/specs/ex1-backend-spec.md) | Backend scope and API contract, with the error codes in Appendix C |
| [`docs/specs/backlog.md`](docs/specs/backlog.md) | Deviations, decisions and open items |
| [`docs/adr/`](docs/adr/) | Decisions on ledger locking, the unit hierarchy, per-transaction row-level security, dev auth mode, Postgres-only tests and the admin SPA |

## Evidence record

Run on 2026-11-30 from a fresh clone of the revision below. One fix found by check 7 (the Today page's retry, see there) was merged right after it as `db3d212` (PR #9), before this record; check 8 ran with that fix in place.

```text
Repository:   https://github.com/EASS-PART-A-2026-X/Pplus
Revision:     e443fd960aef9534786c82d75c4c9fa7506606c0
Environment:  Windows 11 Home 10.0.26300; Docker Desktop, engine 28.5.2, Compose 2.40.3;
              uv 0.13.7; Python 3.12.10; Node 26.4.0, npm 11.17.0; Git Bash for make

Check 1 CRUD: the API tour's six calls with the README's bodies, plus update, delete and errors,
              against the fresh database of check 4
  Expected:   201/200/204/404/422 and the tour's outputs
  Observed:   item 201; receipt draft 201 (draft, version 1); post 200 RCT-000001, moves ["100"];
              availability 200 on_hand 100; shipment draft 201, post 422 stock.negative;
              reverse 200 RCT-000002 (source reversal), on_hand back to 0; reverse again 409
              document.already_reversed. Extra item: create 201, read 200, PATCH 200 (version 2),
              DELETE 204, read 404 not_found; invalid body 422 validation.failed;
              POST without Idempotency-Key 428

Check 2 Persistence: make restart-check (fresh clone, stack up and seeded)
  Expected:   restart-check: OK
  Observed:   restart-check: OK 01a22df2-7451-70db-817a-d5f408952700 (exit 0)

Check 3 Tests: make test
  Expected:   all passed, >= 85 % coverage
  Observed:   972 passed in 578.85s; total coverage 99.79 % (gate 85 %); coverage gate OK for
              app/modules/ledger 99.1 % and app/modules/documents 100.0 % (gate 90 %); exit 0

Check 4 Docker: the README's plain docker build + docker run commands
  Expected:   /health 200
  Observed:   build exit 0; /health 200 {"status":"ok","version":"0.1.0"};
              python -m app.seed: items=14, opening=1, users=1

Check 5 Instructions: fresh clone, README quick start only (cp .env.example .env, make up, make seed,
              then npm install + npm run dev in apps/admin and apps/web)
  Expected:   all steps work
  Observed:   make up exit 0 (db and api healthy); make seed exit 0; /api/v1/health 200,
              /api/v1/docs 200; both npm install runs exit 0; admin on :3000 and the landing
              page on :3001 load, with no console errors on the landing page

EX2 check 6 UI + API: in the admin (fresh clone), create, post and reverse a receipt
  Expected:   the ledger and stock update
  Observed:   draft autosaved to the server; the post dialog showed 30 -> 35 cartons; posted as
              RCT-000002 (API: posted, qty_base 1000, on_hand 7000 = 35 cartons); reversed from the
              UI as RCT-000003 (API: source reversal, on_hand 6000 = 30 cartons)

EX2 check 7 Error states: stop the api container while the admin is open, then make up
  Expected:   error state with retry; retry works after make up
  Observed:   all four sections of Today show "שגיאת שרת (502)" with a retry button; after
              make up, retry reloads every section. On e443fd9 the "דורש טיפול" section needed two
              clicks (its retry reloaded one of its two failed requests per click; the stock
              section had the same flaw). Fixed in this commit: each retry reloads every failed
              request of its section, covered by a Vitest test, and re-checked in the browser
              (one click per section)

EX2 check 8 Frontend tests: apps/admin npm run typecheck && npm run test:vitest && npm run test:e2e;
              apps/web npm test
  Expected:   all passed
  Observed:   typecheck clean; Vitest 124 files, 1789 passed; landing page 3 passed.
              Playwright (system Edge, 14 workers): 692 passed, 39 failed, 1 skipped of the
              committed specs. Rerun at 4 workers on e443fd9 without the fix, 31 of the 39 still
              fail (editor prefill and scanner, moves ledger, settings, 404 search, suppliers
              gating and axe, items header, palette, quick shipment, density toggle): they
              fail on main, and CI never caught it because the Playwright job of PR #5 hit its
              30-minute limit. The other 8 (phone and tablet map, truck loading, theme, an
              editor picker test, Today's empty queue) pass at low load or fail on e443fd9 too;
              none is caused by the Today retry fix. The 39 are not fixed in this commit

Limits:       jq is not installed on this machine, so check 1 sent the tour's requests from a
              Python script instead of curl | jq. Check 4 used the volume pplus_evidence_pgdata
              instead of pplus_pgdata so it would not share the developer's database. Check 5
              ran against the existing pplus_pgdata volume (the compose file pins its name), so
              make seed found the data already seeded (opening=0). The offline banner was not
              exercised (the browser stayed online). GitHub Actions did not run on this revision:
              jobs are blocked by the account's billing limit.
```

## AI-use note

<!-- TODO(user): confirm or edit this note so it is accurate for what you actually did; it is a draft. -->

- **Tools used:** Claude Code (Anthropic), for planning, implementation and review, with subagents for implementation and for per-task review, under the rules in [`CLAUDE.md`](CLAUDE.md).
- **Help received:** Claude Code drafted the implementation from the written spec, phase by phase: code, tests, migrations, Dockerfile, compose, CI and this documentation. For EX2 the same applies to the two frontends. Their screens follow the author's UI design documents ([`docs/design/`](docs/design/README.md)), and UX audits of the running app were turned into fixes and tests. The design documents and the spec are the author's direction; the author reviews and accepts each phase.
- **Checks performed:** each phase's Done-when list was verified by running commands, not by reading code, and every task was reviewed before acceptance. `make check` (lint, types, import contracts, tests, coverage gate, OpenAPI snapshot) and the frontend CI (typecheck, Vitest, Playwright, the landing-page build) run on GitHub Actions. The author is to run the grader checks in the evidence record from a fresh clone.
- **AI at runtime:** only the optional receipt scan (`POST /receipts/scan`) calls a model, a local one through Ollama. There is no cloud or paid AI service. No test calls a model (the scan tests use a fake scanner), and no test reaches the network.

## Open-source contributions

| Project | Contribution | Link | Status |
| --- | --- | --- | --- |

## Roadmap and status

| Milestone | Scope | Status |
| --- | --- | --- |
| **EX1** | Backend, PostgreSQL persistence, tests, Dockerfile, restart procedure | Done |
| **EX2** | Warehouse UI and landing page integrated with the backend, with error states and tests | Done, except login and the public leads API (below) |
| **EX3** | AI service (assisted receiving, a separate application called over HTTP), worker with the outbox relay, compose additions, CI gates | Planned |

**Built for EX2**

- The warehouse UI (`apps/admin`) on the whole `/api/v1` surface: items and units; receipts, shipments, adjustments and transfers (draft, autosave with `version`, approve, post, cancel, reverse); the ledger and stock balances; customers and suppliers with notes; tenant settings, capabilities and rules; the ledger rebuild check; warehouses with saved layouts; vehicles and truck loading; the receipt scan.
- Error handling in the UI: loading, empty and error-with-retry states; an offline banner; a stale `version` on save shows the conflict instead of overwriting; API errors are shown from their problem+json messages.
- The landing page (`apps/web`).
- The backend endpoints the UI needed: `/me`, `/tenant/profile`, partner notes, `/warehouses` and layouts, `/transfers`, `/vehicles`, `/docks`, `/receipts/scan` (migrations `0007` to `0011`).

**Not built yet** (planned in [`docs/specs/backlog.md`](docs/specs/backlog.md), phases B2 to B4)

- **Login and sessions (B2, done).** `AUTH_MODE=session` works end to end: Argon2id, cookie sessions, CSRF, the admin login screen and logout. `AUTH_MODE=dev` stays the default for local work. Next come TOTP and recovery codes, then users, roles and invitations.
- **Public API for the landing page.** `POST /public/leads` does not exist; until it does, the quote form opens a pre-written WhatsApp message or email.
- Sales orders, reservations, quotes and files from the R2 requirements ([`docs/specs/backend-requirements.md`](docs/specs/backend-requirements.md) §8).

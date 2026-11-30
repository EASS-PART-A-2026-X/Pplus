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
make up                  # builds the image, starts db + api, applies migrations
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

There is no login screen yet: the backend runs with `AUTH_MODE=dev` and every request acts as the seeded admin. To use another backend: `PPLUS_API_ORIGIN=http://host:8005 npm run dev`.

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

**CI** runs on GitHub Actions. [`ci.yml`](.github/workflows/ci.yml) runs the backend gates. [`frontend-ci.yml`](.github/workflows/frontend-ci.yml) runs the admin typecheck and Vitest and builds the landing page on every push, and runs Playwright on pull requests.

## Persistence and restart

Data lives in the named Docker volume `pplus_pgdata`. Stopping or removing containers does not delete it.

```bash
cd backend
make up                  # db + api, migrations applied
make seed                # starter data
curl -X POST ...         # create a record (see the API tour), note its id
make down                # containers stop; volume pplus_pgdata survives
make up
curl .../api/v1/items/<id>   # the record is still there
```

`make restart-check` runs this whole procedure as a script (create an item, `compose down`, `compose up`, read it back) and exits non-zero on any mismatch. It expects the stack to be up and seeded (`make up && make seed`) and prints `restart-check: OK` on success.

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
| `AUTH_MODE` | `dev` | `dev` resolves the seeded admin user. `session` is declared and returns `501 auth.not_implemented` until sessions are built (see [Roadmap and status](#roadmap-and-status)). |
| `DEV_USER_EMAIL` | `admin@pplus.local` | User resolved when `AUTH_MODE=dev`. |
| `DEV_TENANT_SLUG` | `pplus` | Tenant resolved when `AUTH_MODE=dev`. |
| `PRINCIPAL_CACHE_TTL_SECONDS` | `30` | `AUTH_MODE=dev`: how long the resolved dev principal is reused instead of two lookups per request (`0` turns it off). |
| `CORS_ORIGINS` | `["http://localhost:3000"]` | JSON list of allowed browser origins. |
| `IDEMPOTENCY_TTL_HOURS` | `48` | How long idempotency keys are kept. |
| `LOG_LEVEL` | `INFO` | Log verbosity. |
| `LOG_FORMAT` | `console` | `console` or `json`. |
| `WEB_CONCURRENCY` | (unset: 1 worker) | Read by uvicorn, not by the app: the number of worker processes. Each worker has its own DB pool, so keep workers × (`DB_POOL_SIZE` + `DB_MAX_OVERFLOW`) below the database's `max_connections`. |
| `GIT_SHA` | unset | Optional; reported by `/health` when set. |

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

## Project layout and conventions

```text
README.md            this file (course-facing)
CLAUDE.md            binding conventions for AI-assisted work
compose.yaml         db + api (+ seed one-shot under the "tools" profile)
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

<!-- TODO(controller): fill this block after the grader checks have been run on the submitted commit (or leave the placeholders for the author to fill). -->

```text
Repository:   https://github.com/EASS-PART-A-2026-X/<name>
Revision:     <git rev-parse HEAD>
Environment:  <OS, Docker version, uv version, Python version, Node version>
Check 1 CRUD: <command>        Expected: 201/200/204/404/422     Observed: <paste>
Check 2 Persistence: make restart-check                         Expected: restart-check: OK      Observed: <paste>
Check 3 Tests: make test                                        Expected: all passed, >=85 %     Observed: <paste>
Check 4 Docker: docker build ... && docker run ...              Expected: /health 200             Observed: <paste>
Check 5 Instructions: fresh clone, README only                  Expected: all steps work          Observed: <paste>
EX2 check 6 UI + API: make up && make seed; apps/admin npm run dev; create, post and reverse a receipt in the browser
                                                                Expected: the ledger and stock update  Observed: <paste>
EX2 check 7 Error states: stop the api container while the admin is open
                                                                Expected: offline/error state, retry works after `make up`  Observed: <paste>
EX2 check 8 Frontend tests: apps/admin npm run typecheck && npm run test:vitest && npm run test:e2e
                                                                Expected: all passed              Observed: <paste>
Limits:       <anything not verified>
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

- **Login and sessions.** The admin runs as the seeded admin through `AUTH_MODE=dev`, and `AUTH_MODE=session` still answers `501 auth.not_implemented`. Next come sessions with Argon2id and CSRF, then TOTP and recovery codes, then users, roles and invitations.
- **Public API for the landing page.** `POST /public/leads` does not exist; until it does, the quote form opens a pre-written WhatsApp message or email.
- Sales orders, reservations, quotes and files from the R2 requirements ([`docs/specs/backend-requirements.md`](docs/specs/backend-requirements.md) §8).

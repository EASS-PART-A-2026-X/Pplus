# EX1 — Backend implementation spec (for Claude Code)

**Status:** v1, 2026-11-05 · **Owner:** Itay · **Deadline:** EX1 due **Mon 9 Nov 2026, 23:59 Israel time**
**Source of truth for design:** `docs/design/03-backend.md` (v2). This spec selects the EX1 slice of that design, pins every convention, and sequences the work so that a working, tested, dockerised backend exists at every checkpoint.

> This document is written to be executed by Claude Code phase by phase. Each phase ends with a **Done when** list that is verified by running commands, not by reading code. Do not start a phase before the previous phase's Done-when passes. Do not add scope that is not in §2; add it to `docs/specs/backlog.md` instead.

---

## 0. How to use this spec with Claude Code

1. Phase 0 creates `CLAUDE.md` at the repository root (content in Appendix A). Everything in Appendix A is binding for every later session.
2. Work one phase per session (or per `/clear`). Start each session with: *"Read `CLAUDE.md` and `docs/specs/ex1-backend-spec.md`. We are on Phase N. Show me the Done-when list for Phase N, then implement it."*
3. Every phase ends with `make check` green (ruff + mypy + pytest) and a conventional commit. No phase is "done" with a red check or a skipped test.
4. When the spec and the design doc disagree, **this spec wins for EX1** and the disagreement is logged in `docs/specs/backlog.md` under *Deviations from design*.
5. When the spec is silent, follow `03-backend.md`; when both are silent, follow the conventions in §4 and ask (one precise question, PARD format) rather than guess on anything that touches the data model.

---

## 1. What EX1 must prove (course criteria → this spec)

| Course requirement (EX1) | Where it is satisfied | Grader's check (from the submission-evidence guide) |
| --- | --- | --- |
| CRUD API with Pydantic validation | §6 API: full CRUD on categories, units, items, customers, suppliers; command API on documents | Create/read/update/delete a record; invalid input → `422`; absent record → `404` |
| Persistent data | PostgreSQL 16 volume (`compose.yaml`), Alembic migrations, documented restart procedure (§9.4) | Create a record, restart with the documented procedure, read it back |
| Tests | §8: unit + integration (testcontainers Postgres), `make test` | Run the documented test command |
| Backend Dockerfile | §9.1 multi-stage, non-root, healthcheck; `docker build` + `docker run` instructions | Build and start with the documented command and persistent storage |
| Setup / run / test instructions | `README.md` (root) + `backend/README.md` (§9.5), `.env.example` | Follow them from a clean checkout |
| Recommended: `GET /health`, `pyproject.toml` + `uv.lock` committed, `.env.example`, no paid API calls in tests, AI-use note in README | §6.1, §4.1, §9.3, §8, §9.5 | — |

Repository destination: `https://github.com/EASS-PART-A-2026-X/<agreed-name>` (name agreed with the instructor; grader access confirmed). Product code stays in this one repository for EX1→EX3.

---

## 2. Scope

### 2.1 In scope (EX1)

| Module | What ships |
| --- | --- |
| `platform` | Settings, async DB engine, Unit-of-Work with per-transaction tenant binding, UUIDv7 ids, RFC 9457 errors, structured logging, request-id middleware, health/readiness. |
| `tenant` | One seeded tenant. `Capability`, `Profile`, `Rules` models; `GET /tenant/shape`; `GET/PATCH /tenant/capabilities` (dependency validation); `GET/PATCH /tenant/rules`. Business hours and terminology: **schema + defaults only**, no endpoints. |
| `identity` | `user` table, seeded admin user; `Principal` dependency with `AUTH_MODE=dev` (see §5.6). No login endpoints in EX1. |
| `catalog` | `category`, `uom`, `item`, `item_uom` (unit hierarchy anchored to base unit, `factor_to_base` recomputed on edit). Full CRUD + `PUT /items/{id}/units`, `GET /items/{id}/availability`, `GET /items/{id}/moves`, `GET /items/{id}/explain`. Free-text search via `pg_trgm`. |
| `partners` | `customer`, `supplier` CRUD. |
| `documents` | `document` + `document_line` for kinds **`receipt`, `shipment`, `adjustment`**. Create draft, patch draft (atomic line replacement with `version`), post, cancel, reverse, delete draft. Per-kind numbering. Duplicate delivery-note guard. |
| `ledger` | `location` (default internal + system locations), `stock_move` (append-only, trigger-enforced), `stock_balance` (upsert-then-lock algorithm from `03 §5`), `item_stat` availability, `balance_check` + `POST /admin/ledger/rebuild`. Negative-stock rule. UoM snapshot on every line and move. |
| `infra tables` | `idempotency` (full behaviour), `audit_log` (field-level diff on items, documents, tenant settings), `outbox` (**written** in-transaction; relay is EX3). |
| `security` | Postgres RLS on every tenant table with `FORCE ROW LEVEL SECURITY`; two DB roles; `stock_move` has no UPDATE/DELETE grant for the app role. Secrets via env only. |
| `ops` | Dockerfile, `compose.yaml` (db + api), seed command, Makefile, GitHub Actions CI, README with restart procedure. |

### 2.2 Explicitly out of scope (tracked in `docs/specs/backlog.md`)

Counts, purchase orders, sales orders, quotes, reservations/scheduled demand, customer prices, leads, files/object store, PDF rendering, AI service (separate `ai-service` application from EX3, per `03 §8` v2.1; `app/ai_client` exists as an empty package with a README), tenders, worker process / outbox relay / scheduler / job queue, SSE, webhooks, login/TOTP/sessions/CSRF, rate limiting, public endpoints, accounting adapter, OpenTelemetry/Sentry/Prometheus, backups. Lots and locations capabilities: schema columns exist (`lot_id`, `location_from/to`) but only the default location is used and `lots`/`locations` capabilities return `404 capability.off`.

### 2.3 Deviations from `03-backend.md` for EX1 (and why)

| Design | EX1 | Why |
| --- | --- | --- |
| Auth: Argon2id + TOTP + sessions | `AUTH_MODE=dev` resolves the seeded admin; `AUTH_MODE=session` was declared and raised `501` in EX1; phase B2 replaced that with cookie sessions, Argon2id and CSRF (TOTP is B3) | EX1 is graded by cloning and exercising the API; auth lands with the frontend in EX2. The `Principal` seam is in place so no route changes later. |
| Public API (`/public/*`) | Not shipped | Belongs to the landing page (EX2). |
| Worker process | Not shipped; outbox rows are written and tested | Keeps the transactional guarantee honest now; the relay is a separate process in EX3. |
| Object store | Not shipped | No file flows in EX1. |

---

## 3. Architecture for EX1

```
repo/
  README.md                    ← course-facing: what, run, test, restart, AI-use note, evidence
  CLAUDE.md                    ← Appendix A
  docs/design/…  docs/research/…  docs/specs/…  docs/adr/…
  backend/
    pyproject.toml  uv.lock  Makefile  Dockerfile  .env.example  README.md
    alembic.ini  alembic/env.py  alembic/versions/
    app/
      __init__.py
      main.py                  create_app(): routers, middleware, exception handlers, lifespan
      settings.py              Settings (pydantic-settings)
      db.py                    engine, session factory, UnitOfWork
      ids.py                   uuid7()
      logging.py               structlog config
      api/
        deps.py                get_uow, get_principal, get_tenant_ctx, require_capability, idempotency
        errors.py              Problem, AppError hierarchy, handlers
        v1/
          router.py            includes every module router under /api/v1
          health.py            /health, /healthz, /readyz
          tenant.py  catalog.py  partners.py  documents.py  ledger.py  admin.py
      modules/
        tenant/     models.py schemas.py service.py repo.py capabilities.py rules.py
        identity/   models.py schemas.py service.py repo.py
        catalog/    models.py schemas.py service.py repo.py units.py
        partners/   models.py schemas.py service.py repo.py
        documents/  models.py schemas.py service.py repo.py planner.py guards.py numbering.py
        ledger/     models.py schemas.py service.py repo.py balances.py rebuild.py
        audit/      models.py service.py
        outbox/     models.py events.py service.py
        idempotency/ models.py service.py
      ai_client/    README.md (empty package; HTTP client for the separate ai-service, EX3)
      seed/         __main__.py  data/tenant.yaml  data/items.yaml  data/partners.yaml
    tests/
      conftest.py              postgres container, migrations, app role connection, truncation
      unit/                    pure functions: units, planner, guards, capabilities, rules
      integration/             API + DB through httpx.AsyncClient
      factories.py             typed builders for test data
    scripts/                   wait_for_db.py, entrypoint.sh
  compose.yaml                 ← repository root; db + api in EX1, ai-service and frontends join later (03 §13)
  .github/workflows/ci.yml
```

Rules of dependency (enforced by `import-linter` contract in `pyproject.toml`):

- `api` → `modules/*/service.py` and `schemas.py` only. Routers never touch `models.py` or `repo.py`.
- `modules/<a>` never imports `modules/<b>/models.py`. Cross-module calls go through the other module's `service.py` (e.g. `documents.service` calls `ledger.service.post_moves(...)` inside the same UoW).
- `modules/*` never imports `api`.
- Everything may import `platform` pieces (`db`, `ids`, `settings`, `errors` types).

---

## 4. Conventions (binding)

### 4.1 Toolchain

| Concern | Decision |
| --- | --- |
| Python | 3.12 (pinned in `pyproject` `requires-python = ">=3.12,<3.13"` and in the Dockerfile base image) |
| Package manager | **uv**. `uv.lock` committed. `uv sync --frozen` in CI and Docker. Dependency groups: `dev` (ruff, mypy, pytest, pytest-asyncio, httpx, testcontainers, hypothesis, import-linter, pip-audit, types-*). |
| Web | FastAPI ≥ 0.115, uvicorn[standard] |
| Validation | Pydantic v2, pydantic-settings |
| DB | SQLAlchemy 2.0 (async, `Mapped[]`/`mapped_column`), asyncpg, Alembic |
| Ids | `uuid-utils` → `uuid7()`; stored as Postgres `uuid` |
| Logging | structlog, JSON renderer in non-dev, console in dev |
| Lint/format | ruff (format + lint; rule set in Appendix B), line length 100 |
| Types | mypy `--strict` on `app/`; `tests/` with `--strict` minus `disallow_untyped_decorators` |
| Tests | pytest, pytest-asyncio (`asyncio_mode = "auto"`), coverage via pytest-cov; thresholds in §8.4 |
| Task runner | `Makefile` (targets in §9.2) — the README refers to these, never to raw commands |

### 4.2 Code style

- Type hints everywhere; no `Any` without a `# noqa` comment explaining why. No `# type: ignore` without an error code.
- `from __future__ import annotations` in every module.
- Quantities and money are `decimal.Decimal`. **`float` is forbidden** in models, schemas and services (ruff custom ban via `flake8-tidy-imports`'s `banned-api` is not possible for builtins; enforce with a unit test that greps `app/` for `: float` and `float(`).
- Times are timezone-aware `datetime` in UTC; columns are `timestamptz`; never `datetime.now()` — always `utcnow()` from `app/platform/clock.py` (injectable for tests).
- Naming: tables `snake_case` singular (`stock_move`), Pydantic schemas `ItemIn / ItemPatch / ItemOut`, services `XxxService`, errors `XxxError` with a stable `code`.
- Functions that change state are verbs (`post_document`); queries are nouns or `get_/list_/find_`.
- Docstrings on every public service method: one line of what, one line of invariants. No docstrings that restate the signature.
- No business logic in routers, models or repos. Routers: parse → call service → return schema. Repos: SQL only. Services: the only place that writes.
- Hebrew strings live in `app/platform/messages.py` keyed by error code; code never embeds Hebrew literals elsewhere.

### 4.3 Pydantic schemas (from `03 §7`)

- `model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)` on every `*Out`; `extra="forbid"` on every `*In/*Patch`.
- Decimal fields: `Annotated[Decimal, Field(max_digits=18, decimal_places=6, gt=0)]` (quantities), `Annotated[Decimal, Field(max_digits=14, decimal_places=2)]` (money). Define them once in `app/platform/types.py` as `Qty`, `QtyNonNeg`, `Money`, `Factor`.
- Validators encode domain, never capability (`qty > 0`, `uom` code format `^[a-z_]{1,16}$`). Capability-dependent requirements are raised by services against `TenantContext`.
- Discriminated union for documents: `DocumentOut = Annotated[ReceiptOut | ShipmentOut | AdjustmentOut, Field(discriminator="kind")]`.
- JSONB columns (`item.spec`, `tenant.rules`, `tenant.capabilities`, `document.ai_draft`) use a `PydanticJSON(Model)` `TypeDecorator` that validates on read and write.
- ORM models never serialise directly; every response goes through an `*Out`.

### 4.4 API conventions (from `03 §6`)

- Base path `/api/v1`. JSON UTF-8. OpenAPI served at `/api/v1/openapi.json`, docs at `/api/v1/docs`.
- **Mutations** are `POST`/`PATCH`/`PUT`/`DELETE` and require `Idempotency-Key: <uuid>` on `POST` commands that create or post documents and on `POST` creates; missing → `428 idempotency.required`. Same key + same body hash → replay stored status/body with header `Idempotency-Replayed: true`; same key + different body → `422 idempotency.mismatch`. Scope: `(tenant_id, user_id, key)`. TTL 48 h (cleanup is a `make` target in EX1; scheduled job in EX3).
- **Optimistic concurrency** on documents: `*Out.version: int`; `PATCH /documents/{id}` and `POST …/post|cancel` require `version` in the body; mismatch → `409 version.conflict` `{current_version, changed_by, changed_at}`.
- **Row-lock collision** on balances → `409 stock.busy` (client retries once).
- **Errors**: `application/problem+json` (RFC 9457): `{type, title, status, detail, code, instance, errors: [{loc, code, message_he, message_en}]}`. Pydantic `RequestValidationError` is mapped to the same shape with `code = "validation.failed"`. Full code list in Appendix C.
- **Pagination**: `?cursor=&limit=` (default 50, max 200), response `{items: [...], next_cursor: str|null}`. Cursor = opaque base64 of the last UUIDv7 (time-ordered). `X-Total-Count` only on `items` list (cheap with the index).
- **Filtering**: explicit typed query params per list (Pydantic query model via `Annotated[Filters, Query()]`). Free text `q` on items uses `pg_trgm` similarity on `name_he`, `name_en`, `sku`, `barcode` and `spec.search_aliases_he`.
- **Capability guard**: `require_capability(Capability.lots)` dependency → `404 capability.off` with the capability name in `detail`.
- `DELETE` returns `204`. Create returns `201` with `Location` header. Commands (`/post`, `/cancel`, `/reverse`) return `200` with the resulting document.
- Every response carries `X-Request-Id`; incoming `X-Request-Id` is honoured if it is a valid UUID.

### 4.5 Database conventions

- Every tenant table: `id uuid PK` (UUIDv7, app-generated), `tenant_id uuid NOT NULL`, `created_at/updated_at timestamptz NOT NULL`, `created_by uuid NULL` (user id), `updated_at` maintained by an `on_update` default in SQLAlchemy **and** a DB trigger (belt and braces; the trigger wins).
- Mixins in `app/platform/orm.py`: `TenantMixin`, `TimestampMixin`, `VersionMixin`.
- Migrations: one Alembic revision per phase, hand-reviewed (autogenerate is a starting point, never committed blind). Every revision has a working `downgrade`. CI runs `upgrade head` on an empty DB, then `downgrade base`, then `upgrade head` again.
- Constraints live in the DB: `CHECK (qty_base > 0)` on `stock_move`, `CHECK (on_hand >= 0 OR …)` is **not** a DB check (the rule is tenant-configurable; it is a service guard), unique indexes per §5, FKs with `ON DELETE RESTRICT` by default.
- Two roles: `pplus_migrator` (owner of all objects; Alembic) and `pplus_app` (runtime; `SELECT/INSERT/UPDATE/DELETE` on tables except `stock_move` which is `SELECT/INSERT` only; `USAGE` on sequences). Created by `alembic/versions/0001_roles.py` guarded with `DO $$ … IF NOT EXISTS` so it is safe locally and in CI; in production ops create them (documented in README).
- RLS: `ENABLE` + `FORCE ROW LEVEL SECURITY` on every tenant table; policy `USING (tenant_id = current_setting('app.tenant_id', true)::uuid) WITH CHECK (same)`. The UoW runs `SELECT set_config('app.tenant_id', :tid, true)` as the first statement of every transaction.
- No `SELECT *`; repos select mapped entities. No raw SQL outside `repo.py` / `balances.py` / `rebuild.py`.

### 4.6 Git and delivery

- Branch per phase: `feat/ex1-phase-N-<slug>`; squash-merge to `main` with a conventional commit (`feat(ledger): post receipts with sorted balance locking`). Never commit to `main` directly.
- Commit only when `make check` is green. The commit message body lists the Done-when items verified.
- ADRs in `docs/adr/NNNN-<slug>.md` for: ledger locking algorithm, UoM hierarchy, RLS-per-transaction, dev auth mode, Postgres-only tests. Short (problem / decision / consequences), written in the phase that implements them.
- `.gitignore`: `.env`, `.venv`, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `htmlcov`, `*.db`, `docker volumes`.
- Never commit secrets, real customer data, or research `.docx` changes without asking.

---

## 5. Data model for EX1

Postgres 16. All quantity columns `NUMERIC(18,6)` in base unit; money `NUMERIC(14,2)`; ids `uuid`; times `timestamptz`. Column list is normative; nullable unless marked `NN`.

### 5.1 Tenant & identity

**`tenant`** — `id`, `slug NN unique`, `name_he NN`, `name_en`, `profile NN` (`basic|business|advanced`), `capabilities_on text[] NN default '{}'`, `capabilities_off text[] NN default '{}'`, `rules jsonb NN` (validated by `Rules`), `business_hours jsonb NN` (validated by `BusinessHours`, defaults seeded), `terminology jsonb NN` (defaults seeded), `created_at`, `updated_at`.

Resolved capabilities = `PROFILES[profile] ∪ on − off`, validated against `DEPENDS_ON` (`lots → locations`, `abc_counting → suppliers`, `computed_reorder → suppliers`). The service rejects a PATCH that leaves a dependency unmet with `422 capability.dependency_missing` naming it.

`Rules` (Pydantic, `extra="forbid"`, all defaulted): `allow_negative_stock: bool = False`, `count_recount_threshold_pct: Decimal = 5`, `picking_policy: Literal["fifo","fefo"] = "fifo"`, `reorder_policy: Literal["manual","computed"] = "manual"`, `reservation_window_days: int = 14`, `weight_tolerance_pct: Decimal = 3`, `quote_validity_days: int = 30`, `vat_rate: Decimal = Decimal("18")`, `ai_min_confidence: Decimal = Decimal("0.7")`, `require_approval_before_post: bool = False`.

**`user`** — `id`, `tenant_id NN`, `email NN` (unique per tenant, citext), `display_name NN`, `role NN` (`owner|admin`), `is_active NN default true`, `password_hash` (nullable in EX1), timestamps.

### 5.2 Catalog

**`category`** — `id`, `tenant_id`, `slug NN` (unique per tenant), `name_he NN`, `name_en`, `sort int NN default 0`, `photo_file_id` (nullable, no FK in EX1), timestamps, `created_by`.

**`uom`** — `id`, `tenant_id`, `code NN` (unique per tenant, `^[a-z_]{1,16}$`), `name_he NN`, `name_en`, `precision smallint NN default 0` (decimal places allowed in user-entered qty), `is_weight bool NN default false`, timestamps.

**`item`** — `id`, `tenant_id`, `sku NN` (unique per tenant, case-insensitive), `name_he NN`, `name_en`, `category_id NN FK`, `base_uom_code NN FK→uom(tenant_id, code)`, `display_uom_code NN FK`, `barcode` (unique per tenant when not null), `spec jsonb NN default '{}'` (validated by `ItemSpec`: `size_w_cm, size_h_cm, micron, material, color, volume_l, compatible_bins_he: list[str], search_aliases_he: list[str], standards: list[str], recycled_pct, units_per_roll, rolls_per_carton, cartons_per_pallet, net_weight_g, weight_tolerance_pct` — all optional, Decimal where numeric), `reorder_point NUMERIC(18,6) NN default 0`, `safety_stock NN default 0`, `lead_time_days int NN default 0`, `reorder_policy NN default 'manual'`, `is_active NN default true`, `is_published NN default false`, `published_at`, `price_tiers jsonb NN default '[]'` (validated: `[{min_qty, uom, price_from, price_to}]`), `sector_tags text[] NN default '{}'`, `tracks_lots bool NN default false`, `search_text text` generated/maintained by trigger = `name_he || ' ' || coalesce(name_en,'') || ' ' || sku || ' ' || coalesce(barcode,'') || ' ' || aliases`, with a `gin_trgm_ops` index; `version int NN default 1`; timestamps; `created_by`.

**`item_uom`** — `id`, `tenant_id`, `item_id NN FK`, `uom_code NN FK`, `parent_uom_code` (NULL only for the base unit), `factor_to_parent NUMERIC(18,6)` (NULL for base), `factor_to_base NUMERIC(18,6) NN` (base = 1), `rounding NN` (`nearest|up|down`, default `nearest`), `sort int NN`. Unique `(item_id, uom_code)`. Exactly one row per item with `parent_uom_code IS NULL` and `uom_code = item.base_uom_code` (partial unique index + service invariant). Hierarchy is a tree; the service recomputes `factor_to_base` top-down on every `PUT /items/{id}/units` and rejects cycles (`422 uom.cycle`), orphans (`422 uom.parent_missing`), and a factor ≤ 0.

### 5.3 Partners

**`customer`** — `id`, `tenant_id`, `name NN`, `kind NN` (`municipality|healthcare|landscaping|institution|other`), `tax_id` (9 digits, Israeli ח.פ./ע.מ. checksum-validated when present), `payment_terms` (`immediate|net30|net45|net60|net90`), `addresses jsonb NN default '[]'` (validated `Address[]`), `contacts jsonb NN default '[]'` (validated `Contact[]`), `default_quote_validity_days int`, `is_active NN default true`, timestamps, `created_by`.

**`supplier`** — `id`, `tenant_id`, `name NN`, `lead_time_days int NN default 0`, `contacts jsonb NN default '[]'`, `is_active NN default true`, timestamps, `created_by`.

### 5.4 Documents

**`document_counter`** — `tenant_id`, `kind`, `next_number int NN`; PK `(tenant_id, kind)`. Locked `FOR UPDATE` when allocating a number at **post** time (drafts have no number; they are identified by id). Number format `number int NN` + `display_number` computed in `*Out` as `{PREFIX}-{number:06d}` with `RCT`, `SHP`, `ADJ`.

**`document`** — `id`, `tenant_id`, `kind NN` (`receipt|shipment|adjustment` in EX1; the enum type includes the full list from `03 §4` so no migration is needed later), `number int` (NULL until posted; unique `(tenant_id, kind, number)`), `status NN` (`draft|approved|posted|cancelled`), `partner_kind` (`supplier|customer|none`), `partner_id` (polymorphic by kind; FK enforced in service, plus a CHECK that `partner_kind` matches `kind`: receipt→supplier, shipment→customer, adjustment→none), `external_ref` (delivery-note number for receipts), `ref_document_id FK document` (set on reversals), `occurred_at timestamptz NN` (business date), `notes`, `source NN default 'manual'`, `ai_draft jsonb` (unused in EX1, kept for schema stability), `reason_code` (adjustments: a code from `adjustment_reason`; a reason with `requires_note` requires `notes`), `posted_at`, `posted_by`, `cancelled_at`, `cancelled_by`, `reversed_by_document_id`, `version int NN default 1`, timestamps, `created_by`.

Unique partial index (duplicate delivery-note guard): `(tenant_id, partner_id, lower(external_ref)) WHERE kind = 'receipt' AND status <> 'cancelled' AND external_ref IS NOT NULL` → service surfaces `409 receipt.duplicate_external_ref` with the existing document id in `detail`.

**`document_line`** — `id`, `tenant_id`, `document_id NN FK ON DELETE CASCADE`, `line_no int NN` (unique per document), `item_id NN FK`, `qty NUMERIC(18,6) NN CHECK (qty <> 0)` (adjustments may be negative; receipts/shipments must be > 0 — service guard + CHECK via kind join is not possible, so the service enforces and a test proves it), `uom_code NN`, `uom_factor_snapshot NUMERIC(18,6)` (NULL in draft; set at post, never re-read), `qty_base NUMERIC(18,6)` (NULL in draft; set at post), `expected_qty_base`, `weight_kg`, `location_from_id`, `location_to_id`, `lot_id`, `note`, `ai_confidence`, timestamps.

**`adjustment_reason`** — `tenant_id`, `code NN` (`^[a-z_]{1,32}$`; PK with `tenant_id`), `name_he NN`, `name_en`, `requires_note bool NN default false`, `is_active bool NN default true`, `sort int NN`, timestamps. Seeded per tenant: `shrinkage` (פחת), `damage` (נזק), `count_error` (טעות ספירה), `typing_error` (טעות הקלדה), `samples` (דוגמאות ללקוח), `other` (אחר, `requires_note`). A reason referenced by a document cannot be deleted (`409 adjustment_reason.in_use`); it can be deactivated.

### 5.5 Ledger

**`location`** — `id`, `tenant_id`, `parent_id`, `kind NN` (`internal|supplier|customer|loss|adjustment|transit`), `name NN`, `is_default bool NN default false`, `is_system bool NN default false`, timestamps. Seeded per tenant at creation (service `tenant.create` always creates): `מחסן ראשי` (`internal`, default), `ספקים` (`supplier`, system), `לקוחות` (`customer`, system), `התאמות` (`adjustment`, system). Exactly one default internal location per tenant (partial unique index).

**`stock_move`** — `id`, `tenant_id`, `item_id NN`, `qty_base NUMERIC(18,6) NN CHECK (> 0)`, `uom_code NN`, `uom_factor_snapshot NN`, `qty_display NUMERIC(18,6) NN` (the quantity as entered, in `uom_code`), `location_from_id NN`, `location_to_id NN CHECK (<> from)`, `lot_id`, `reason_code`, `document_id NN`, `line_id NN`, `user_id NN`, `occurred_at NN`, `idempotency_key text NN unique`, `reverses_move_id FK stock_move` (unique when not null — a move can be reversed once), `created_at`. Trigger `stock_move_immutable` raises `P0001` on UPDATE or DELETE. App role has no UPDATE/DELETE grant.

**`stock_balance`** — `tenant_id`, `item_id`, `location_id`, `lot_id NN default '00000000-0000-0000-0000-000000000000'` (sentinel so the PK is total), `on_hand NUMERIC(18,6) NN default 0`, `version int NN default 0` (informational), `updated_at`. PK `(tenant_id, item_id, location_id, lot_id)`.

**`item_stat`** — `tenant_id`, `item_id` PK, `on_hand NN` (sum over internal locations), `reserved NN default 0`, `available NN` (= on_hand − reserved; reservations arrive in a later EX), `low_since timestamptz`, `last_move_at`, `updated_at`. Refreshed by the ledger service in the same transaction as the move.

**`balance_check`** — `id`, `tenant_id`, `run_at NN`, `drift jsonb NN` (`[{item_id, location_id, lot_id, ledger_on_hand, balance_on_hand}]`), `drift_count int NN`, `triggered_by` (`manual|scheduled`).

### 5.6 Infrastructure

**`idempotency`** — `tenant_id`, `user_id`, `key uuid`, `request_hash bytea NN` (sha256 of method + path + canonical JSON body), `response_status smallint`, `response_body jsonb`, `created_at NN`, `completed_at`; PK `(tenant_id, user_id, key)`. A row with `completed_at IS NULL` means in-flight → concurrent duplicate gets `409 idempotency.in_progress`.

**`audit_log`** — `id`, `tenant_id`, `entity NN` (`item|document|tenant|customer|supplier|category|uom|conversation|user|invitation`), `entity_id NN`, `action NN` (`create|update|delete|post|cancel|reverse|capabilities|rules|totp_enabled|totp_reset|recovery_used|invited|accepted|reset_link|password_reset`), `diff jsonb NN` (`{field: {from, to}}`), `user_id`, `request_id`, `at NN`. Written by services via `AuditService.record(...)` in the same transaction. Index `(tenant_id, entity, entity_id, at desc)`.

**`outbox`** — `id`, `tenant_id`, `event_type NN`, `schema_version smallint NN default 1`, `payload jsonb NN`, `created_at NN`, `published_at`, `attempts int NN default 0`, `last_error`. Events in EX1: `document.posted`, `document.reversed`, `item.low_stock`, `item.updated`, `balance.drift`. Payloads are Pydantic models in `modules/outbox/events.py`.

---

## 6. API contract (EX1)

All paths below are under `/api/v1`. `🔑` = `Idempotency-Key` required. `v` = body carries `version`.

### 6.1 Platform

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/health` | `200 {"status":"ok","version":"<git sha or pyproject version>"}` — process liveness, no DB. Course-recommended path. |
| GET | `/healthz` | alias of `/health` |
| GET | `/readyz` | `200` only when `SELECT 1` succeeds and `alembic_version` equals the head known to the app; otherwise `503` with `problem+json` |
| GET | `/openapi.json`, `/docs` | OpenAPI 3.1; the snapshot `backend/openapi.snapshot.json` is committed and diffed in CI (`make openapi-check`) |

### 6.2 Tenant

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/tenant/shape` | `{profile, capabilities: [..], rules, terminology, document_requirements: {receipt: {external_ref: "required"|"optional", lot_no: …}, …}}` |
| GET | `/tenant/capabilities` | resolved list + `profile` + `on` + `off` |
| PATCH 🔑 | `/tenant/capabilities` | body `{on?: [..], off?: [..]}`; validates `DEPENDS_ON`; audit `capabilities` |
| GET | `/tenant/rules` | `Rules` |
| PATCH 🔑 | `/tenant/rules` | partial `Rules`; audit `rules` |

### 6.3 Catalog

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/categories` | list, sorted by `sort, name_he` |
| POST 🔑 | `/categories` | `201` |
| GET / PATCH 🔑 / DELETE | `/categories/{id}` | DELETE `409 category.in_use` if any item references it |
| GET | `/uoms` · POST 🔑 `/uoms` · GET/PATCH 🔑/DELETE `/uoms/{code}` | DELETE `409 uom.in_use` if referenced by `item` or `item_uom` |
| GET | `/items` | filters: `q`, `barcode` (exact match, at most one result), `category_id`, `is_active`, `is_published`, `below_reorder_point: bool`; facets `size`, `thickness`, `color`, `stock_state` (backlog IF1–IF2); cursor pagination, or `page` (IF4); `sort` by a list column, `-` for descending (IF5); each row includes `on_hand/reserved/available` from `item_stat` in `display_uom` **and** base |
| POST 🔑 | `/items` | `ItemIn` requires `sku, name_he, category_id, base_uom_code, display_uom_code, reorder_point`; if `display ≠ base`, `units` (the hierarchy) is required in the same request; creates `item_uom` rows; `201` |
| GET | `/items/facets` | same filters as `/items`; per facet option the count it leaves given the other facets (backlog IF3) |
| GET | `/items/{id}` | `ItemOut` incl. `units`, `stat` |
| PATCH 🔑 v | `/items/{id}` | partial; `sku` change allowed only if no moves (`409 item.sku_locked`); audit diff |
| DELETE | `/items/{id}` | hard delete only when no `document_line`/`stock_move` references it, else `409 item.in_use` with hint `set is_active=false` |
| GET | `/items/{id}/units` | tree, each node `{uom_code, parent_uom_code, factor_to_parent, factor_to_base, rounding, sort}` |
| PUT 🔑 v | `/items/{id}/units` | replaces the whole hierarchy atomically; recomputes `factor_to_base`; posted lines/moves untouched (test) |
| GET | `/items/{id}/availability` | `{on_hand, reserved, available}` in base + display, plus per-location breakdown |
| GET | `/items/{id}/moves` | cursor list of `StockMoveOut` (rendered in `uom_code` with `qty_display` and in base) |
| GET | `/items/{id}/explain` | `ExplainNumber`: `{available, arithmetic: [{label_he, qty_base, qty_display}], reservations: [], last_moves: [..10]}` |
| POST 🔑 | `/items/{id}/publish` · `/items/{id}/unpublish` | sets `is_published/published_at`; emits `item.updated` |

### 6.4 Partners

`GET /customers` (filters `q`, `kind`, `is_active`) · `POST 🔑 /customers` · `GET/PATCH 🔑/DELETE /customers/{id}` (DELETE `409 customer.in_use` when documents reference it). Same shape for `/suppliers`.

### 6.5 Documents (commands)

| Method | Path | Notes |
| --- | --- | --- |
| POST 🔑 | `/receipts` | `ReceiptIn {supplier_id, external_ref?, occurred_at?, notes?, lines: [{item_id, qty>0, uom_code, expected_qty?, weight_kg?, note?}]}` → `201 ReceiptOut` (status `draft`). Duplicate `external_ref` check runs at **create and at post**. |
| POST 🔑 | `/shipments` | `ShipmentIn {customer_id, external_ref?, occurred_at?, notes?, lines: [...]}` |
| POST 🔑 | `/adjustments` | `AdjustmentIn {reason_code, occurred_at?, notes?, lines: [{item_id, qty≠0, uom_code, note?}]}`; unknown or inactive reason ⇒ `422 adjustment.reason_unknown`; a reason with `requires_note` ⇒ `notes` required (`422 adjustment.reason_note_required`) |
| GET | `/documents` | filters `kind`, `status`, `partner_id`, `item_id`, `occurred_from/to`; cursor |
| GET | `/documents/{id}` | discriminated `DocumentOut`; posted documents include `moves: [...]` per line |
| PATCH 🔑 v | `/documents/{id}` | draft only (`409 document.not_draft`); header fields partial; `lines` if present **replaces all lines atomically**; bumps `version`; audit |
| DELETE | `/documents/{id}` | draft only; `409 document.immutable` otherwise |
| POST 🔑 v | `/documents/{id}/approve` | only when `rules.require_approval_before_post`; `draft→approved` |
| POST 🔑 v | `/documents/{id}/post` | the ledger transaction (§7). `draft|approved → posted`; allocates `number`; `200 DocumentOut` with moves |
| POST 🔑 v | `/documents/{id}/cancel` | `draft|approved → cancelled` |
| POST 🔑 | `/documents/{id}/reverse` | posted only; creates a mirrored document (`ref_document_id`, `source=reversal`), posts it, links `reverses_move_id`; second call `409 document.already_reversed`; returns the new document |

### 6.6 Ledger & admin

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/locations` | list (default + system) |
| GET · POST 🔑 | `/adjustment-reasons` | the tenant's editable reason list; `PATCH 🔑 /adjustment-reasons/{code}` (name, `requires_note`, `is_active`, `sort`); `DELETE` only when unused (`409 adjustment_reason.in_use`) |
| GET | `/moves` | filters `item_id`, `document_id`, `document_kind`, `user_id`, `occurred_from/to`, `location_id`; cursor |
| GET | `/audit` | `entity`, `entity_id` required; cursor |
| POST 🔑 | `/admin/ledger/rebuild` | runs §7.4 synchronously (EX1 data sizes), returns `BalanceCheckOut` |
| GET | `/admin/ledger/checks` | last 20 checks |
| POST | `/admin/idempotency/purge` | deletes rows older than 48 h; returns count (EX1 stand-in for the scheduled job) |

### 6.7 Principal & tenant resolution

- `get_principal()` → `Principal {user_id, tenant_id, role}`. `AUTH_MODE=dev`: resolves `settings.dev_user_email` within `settings.dev_tenant_slug` (both default to the seed values) — **refused at startup if `APP_ENV=production`**. `AUTH_MODE=session` (B2): the principal comes from the `pplus_session` cookie (`<tenant id>.<token>`; only the token's SHA-256 is stored in `session`); no or a dead session is `401 auth.unauthenticated`; mutating requests need a matching `X-CSRF-Token` (`403 auth.csrf_invalid`). A session of a user with TOTP starts pending (`session.mfa_verified_at IS NULL`) and is `401 auth.mfa_required` everywhere but the four MFA routes (B3). `require_role("admin")` (B4) guards tenant settings, `/admin/*`, users and invitations with `403 auth.forbidden`; it holds assistant delegation-token principals to their user's live role, and `AUTH_MODE=dev` bypasses it.
- `get_tenant_ctx()` → `TenantContext {tenant_id, capabilities: frozenset[Capability], rules: Rules, terminology}` loaded once per request (cached per request, not globally).
- `get_uow()` yields a `UnitOfWork` bound to the principal's tenant; the transaction is opened lazily on first use and committed on handler success, rolled back on any exception.

---

## 7. Core algorithms (normative)

### 7.1 Unit hierarchy (`modules/catalog/units.py`)

Pure functions, fully unit-tested:

```python
def resolve_factors(nodes: list[UnitNodeIn], base: str) -> dict[str, Decimal]:
    """Return factor_to_base per uom_code. Raises UnitTreeError(code) on: missing base,
    base with parent, cycle, orphan parent, factor <= 0, duplicate code."""
def to_base(qty: Decimal, factor_to_base: Decimal) -> Decimal:   # exact Decimal multiply, no rounding
def to_display(qty_base: Decimal, factor_to_base: Decimal, precision: int, rounding: Rounding) -> Decimal
```

`qty_base = qty × factor_to_base`, quantised to 6 places with `ROUND_HALF_EVEN`. Display rounding uses the `uom.precision` and the `item_uom.rounding` mode. `kg` units (`uom.is_weight`) are rejected as a line `uom_code` (`422 uom.weight_not_countable`).

### 7.2 Planner (`modules/documents/planner.py`)

`plan(doc: Document, ctx: TenantContext, locations: LocationIndex) -> list[MovePlan]` — pure.

| Kind | Move |
| --- | --- |
| receipt | `supplier_location → default_internal`, qty_base = line.qty × factor |
| shipment | `default_internal → customer_location` |
| adjustment | qty > 0: `adjustment_location → default_internal`; qty < 0: `default_internal → adjustment_location`, `abs(qty)` |
| reversal | each original move mirrored (`from↔to`), `reverses_move_id` set |

Each `MovePlan` carries `line_id, item_id, qty_base, qty_display, uom_code, uom_factor_snapshot, location_from_id, location_to_id, reason_code`.

### 7.3 Posting (`modules/ledger/service.py::post_document`) — the `03 §5` algorithm, verbatim in behaviour

```
async with uow:                                                # one transaction, tenant bound
    doc = await docs.lock(doc_id)                              # SELECT … FOR UPDATE
    guards.assert_postable(doc, ctx)                           # status, version, lines ≥ 1, items active,
                                                               # uom defined for item, dup external_ref, approval rule
    factors = await catalog.factors_for(doc.lines)             # snapshot NOW
    moves = planner.plan(doc, ctx, locations)
    deltas = aggregate_by_balance_key(moves)                   # {(tenant,item,location,lot): Δ}, keys SORTED
    await balances.ensure_rows(deltas.keys())                  # INSERT … ON CONFLICT DO NOTHING
    rows = await balances.lock(deltas.keys())                  # SELECT … FOR UPDATE NOWAIT in sorted order
    for key, delta in deltas.items():
        guards.assert_not_negative(rows[key], delta, ctx, location_kind)   # only internal locations
        await balances.apply(key, delta)                       # UPDATE on_hand = on_hand + Δ, version+1
    number = await numbering.allocate(doc.kind)                # document_counter FOR UPDATE
    for m in moves:
        await moves_repo.insert(m, idempotency_key=f"{doc.id}:{m.line_id}")
        await lines.stamp(m.line_id, qty_base, uom_factor_snapshot)
    await stats.refresh(affected_item_ids)                     # item_stat upsert from stock_balance (internal only)
    doc.mark_posted(principal, number)                         # status, posted_at/by, version+1
    audit.record(document, post)
    outbox.emit(DocumentPosted(...)); outbox.emit(*low_stock_events(stats_before, stats_after, ctx))
```

- `asyncpg.exceptions.LockNotAvailableError` (SQLSTATE `55P03`) anywhere in the block → rollback → `409 stock.busy`.
- Negative guard applies to **internal** locations only; supplier/customer/adjustment locations are allowed to go negative by design (they are counterparties).
- Low stock: after refresh, for each affected item, if `available < reorder_point` and `low_since IS NULL` → set `low_since`, emit `item.low_stock`; if `available ≥ reorder_point` and `low_since IS NOT NULL` → clear. (`computed` reorder policy is EX3.)

### 7.4 Rebuild (`modules/ledger/rebuild.py`)

Inside one transaction: `WITH ledger AS (SELECT item_id, location_id, lot_id, SUM(CASE WHEN location_to_id = location_id THEN qty_base ELSE -qty_base END) …)` recomputed from `stock_move` into a temp table; `FULL OUTER JOIN stock_balance`; rows where the values differ (or one side missing with non-zero) → `drift`. Writes `balance_check`, emits `balance.drift` when `drift_count > 0`. **Never** corrects `stock_balance` automatically (the ledger wins; a drift is a bug report). Returns the check.

### 7.5 Idempotency (`api/deps.py::idempotent`)

Dependency used by every 🔑 route: read the key (`428` if missing/invalid UUID); compute `request_hash`; `INSERT … ON CONFLICT DO NOTHING RETURNING`; if a row exists and `completed_at IS NULL` → `409 idempotency.in_progress`; if exists and hash differs → `422 idempotency.mismatch`; if exists and hash equal → return stored response with `Idempotency-Replayed: true`. On handler success store `(status, body)` and `completed_at` **in the same transaction as the handler**; on handler error delete the row (so the client can retry with the same key).

---

## 8. Testing

### 8.1 Infrastructure

- `tests/conftest.py`: session-scoped Postgres 16 via `testcontainers[postgres]`; if `TEST_DATABASE_URL` is set (CI service container, or a developer's local DB), use it instead and skip the container. Migrations run once per session **as `pplus_migrator`**; the app under test connects **as `pplus_app`** (so RLS and the `stock_move` grants are exercised by every test).
- Per-test isolation: `TRUNCATE … CASCADE` of all tenant tables after each test (fast at this size and compatible with the concurrency tests that need real commits); the tenant + admin user + locations + base uoms are re-seeded by a fixture from the same YAML the seed command uses.
- `client` fixture: `httpx.AsyncClient(transport=ASGITransport(app), base_url="http://test")` with a helper `post(path, json, key=None)` that auto-generates an `Idempotency-Key`.
- `factories.py`: `make_item(...)`, `make_receipt(...)` etc. returning `*Out` models, so tests never hand-build JSON twice.
- No network, no AI calls, no sleeps longer than needed; deterministic clock via the injectable `clock`.

### 8.2 Unit tests (pure functions, table-driven)

- `units.py`: factor resolution for the 3-level hierarchy (יח׳ → גליל → קרטון → משטח), cycles, orphans, base-with-parent, duplicate codes, rounding modes, precision, Decimal exactness (`0.1 + 0.2` style cases must not drift).
- `planner.py`: every kind + reversal mirror; adjustment sign handling.
- `guards.py`: negative stock allowed/blocked by rule; internal-only rule; postable states; approval rule.
- `capabilities.py`: profile resolution, on/off precedence, dependency validation error names the missing capability.
- `Rules` / `ItemSpec` / `Address` / `Contact` schemas: `extra="forbid"`, Decimal coercion from strings, tax-id checksum.
- Pagination cursor encode/decode round trip.
- `test_no_floats.py`: greps `app/` for `float` usage outside an allowlist.

### 8.3 Integration tests (API through the ASGI app, real Postgres)

Must-have list (each is a named test; CI fails if any is skipped):

1. CRUD for categories, uoms, items, customers, suppliers: create `201` + `Location`; get; patch; delete `204`; get after delete `404 not_found`; invalid body `422 validation.failed` with `errors[].loc`; `DELETE` of an in-use entity → `409 *.in_use`.
2. **First receipt of a brand-new item succeeds** (no pre-existing `stock_balance` row) and the balance equals `qty × factor`.
3. Post a receipt → `document.status = posted`, `number` allocated and sequential per kind, moves exist with snapshots, `item_stat.on_hand` correct, `outbox` has `document.posted`, `audit_log` has `post` — all visible in one read after the request (same transaction).
4. Shipment exceeding available → `422 stock.negative`; set `rules.allow_negative_stock=true` → succeeds and `on_hand` is negative.
5. Adjustment with negative qty reduces stock; `reason_code=other` without notes → `422`.
6. **Idempotency**: same key + same body → identical response + `Idempotency-Replayed: true` and **exactly one** document created; same key + different body → `422 idempotency.mismatch`; missing key → `428`.
7. **Version conflict**: two clients patch the same draft; second gets `409 version.conflict` with `current_version` and `changed_by`.
8. **Editing a UoM factor leaves every posted move's display quantity unchanged** (`qty_display` and `uom_factor_snapshot` are frozen; `GET /items/{id}/moves` renders old values).
9. **Duplicate delivery note**: same supplier + `external_ref` (case-insensitive) → `409 receipt.duplicate_external_ref`; after cancelling the first, the second posts.
10. **Reverse**: posting a reversal mirrors every move, balances return to the prior values, second reverse → `409 document.already_reversed`.
11. **Concurrency / deadlock**: receipt touching items `[A, B]` and shipment touching `[B, A]` posted concurrently 100× (asyncio.gather on two real connections): zero deadlocks, all succeed or fail only with `409 stock.busy`, and the final balances equal the serial expectation. A targeted test with a held lock yields exactly one `409 stock.busy`.
12. **Immutability**: raw `UPDATE stock_move …` and `DELETE FROM stock_move` as the app role fail (trigger + missing grant).
13. **RLS**: a query outside a UoW (no `app.tenant_id`) returns zero rows; a second tenant seeded in the same DB cannot see the first tenant's items through the API.
14. **Rebuild**: after N random posted documents (Hypothesis, N ≤ 50 in CI), `POST /admin/ledger/rebuild` reports `drift_count = 0`; after a manual tampering of `stock_balance` (as migrator), it reports exactly that row.
15. `/health` is `200` without DB; `/readyz` is `503` when migrations are behind (simulate by pointing the app at an empty schema) and `200` otherwise.
16. Capability guard: calling a `lots`-only route with `lots` off → `404 capability.off`; enabling `lots` without `locations` → `422 capability.dependency_missing`.
17. Cursor pagination on `/items` walks all rows exactly once with `limit=2`.
18. OpenAPI snapshot equals the committed file (`make openapi-check`).

### 8.4 Coverage gates

`pytest --cov=app --cov-report=term-missing --cov-fail-under=85`; additionally `modules/ledger` and `modules/documents` ≥ 90 % (enforced by a tiny script in `make check` that reads `coverage.json`).

---

## 9. Packaging, running, documentation

### 9.1 Dockerfile (`backend/Dockerfile`)

- Stage 1 `builder`: `ghcr.io/astral-sh/uv:python3.12-bookworm-slim`, `uv sync --frozen --no-dev --no-install-project`, then copy `app/`, `alembic/`, `alembic.ini`, `scripts/`, `seed/`, `uv sync --frozen --no-dev`.
- Stage 2 `runtime`: `python:3.12-slim-bookworm`, copy `/app/.venv` and sources, create user `app` (uid 10001), `USER app`, `ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PATH=/app/.venv/bin:$PATH`, `EXPOSE 8000`, `HEALTHCHECK CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health').status==200 else 1)"`.
- `ENTRYPOINT ["scripts/entrypoint.sh"]`, `CMD ["uvicorn","app.main:app","--host","0.0.0.0","--port","8000","--proxy-headers"]`. `entrypoint.sh`: waits for DB (`scripts/wait_for_db.py`, 60 s), runs `alembic upgrade head` when `RUN_MIGRATIONS=true` (default `true`; set `false` when a separate migration step is used), then `exec "$@"`.
- Image labels (`org.opencontainers.image.*`), `.dockerignore` (tests, docs, .git, .venv, caches).

### 9.2 `compose.yaml` and Makefile

`compose.yaml` (repository root, so EX2/EX3 services join the same file): `db` (`postgres:16-alpine`, named volume `pplus_pgdata`, healthcheck `pg_isready`, `POSTGRES_USER=pplus_migrator`), `api` (build `./backend`, `depends_on: db: condition: service_healthy`, `env_file: .env`, port `8000:8000`, `restart: unless-stopped`). Profile `tools` with a `seed` one-shot service (`python -m app.seed`). Compose is required only in EX3, but it is the documented one-command path already now; the README also gives the plain `docker run` path required by EX1.

Makefile targets (every README instruction maps to one): `install` (`uv sync`), `dev` (uvicorn reload on `:8000`), `db-up`/`db-down` (compose db only), `migrate`, `migration name=…` (autogenerate + reminder to review), `seed`, `lint` (ruff check + format --check), `type` (mypy), `test`, `test-fast` (unit only), `check` (lint + type + test + coverage gate + import-linter + openapi-check), `openapi-snapshot`, `openapi-check`, `build` (docker build), `up`/`down`/`logs` (compose), `restart-check` (the §9.4 procedure as a script that creates an item, restarts, reads it back, and exits non-zero on mismatch).

### 9.3 Configuration (`settings.py`, `.env.example`)

```
APP_ENV=development            # development|test|production
AUTH_MODE=dev                  # dev|session  (dev refused when APP_ENV=production)
DEV_USER_EMAIL=admin@pplus.local
DEV_TENANT_SLUG=pplus
DATABASE_URL=postgresql+asyncpg://pplus_app:app@db:5432/pplus
MIGRATION_DATABASE_URL=postgresql+asyncpg://pplus_migrator:migrator@db:5432/pplus
DB_POOL_SIZE=5
LOG_LEVEL=INFO
LOG_FORMAT=console             # console|json
CORS_ORIGINS=["http://localhost:3000"]
IDEMPOTENCY_TTL_HOURS=48
```

`Settings` fails fast on missing required values (`DATABASE_URL`, `MIGRATION_DATABASE_URL`) with a one-line message naming the variable; secrets are `SecretStr` and never logged (`__repr__` test). `.env` is git-ignored; `.env.example` is complete and commented.

### 9.4 Documented restart / persistence procedure (the grader runs this)

```
make up                 # db + api, migrations applied
make seed               # tenant, admin user, locations, uoms, 14 items, 2 customers, 1 supplier
curl -X POST …/items    # or: make restart-check
make down               # containers stop; volume pplus_pgdata survives
make up
curl …/items/{id}       # the record is still there
```

`make down-volumes` is the only command that destroys data and the README says so in bold.

### 9.5 README structure (root `README.md`; `backend/README.md` holds the detailed developer guide)

1. What this is (two paragraphs; links to `docs/design/`).
2. Architecture at a glance (the three-service diagram with EX1 scope highlighted; backend is the only owner of data).
3. Quick start — Docker (`make up`, `make seed`, open `/api/v1/docs`) and local (`uv`, `make db-up`, `make migrate`, `make dev`).
4. Run the tests — `make test` (needs Docker for testcontainers, or `TEST_DATABASE_URL`), what they cover, coverage gate.
5. Persistence and restart procedure (§9.4) and the one destructive command.
6. API tour — six `curl` examples in order: create item → receipt draft → post → availability → shipment that fails on negative stock → reverse. Each with the expected status code.
7. Configuration table (every variable in `.env.example`).
8. Project layout and conventions (links to `CLAUDE.md`, ADRs).
9. Evidence record (the course's suggested block: repository, revision, environment, check, expected, observed, limits) — filled in for the submitted commit.
10. AI-use note (tools used, help received, checks performed) — required by the course.
11. Open-source contributions evidence table (empty header row now, filled by EX3).
12. Roadmap: EX2 frontend, EX3 AI service + compose + CI gates.

### 9.6 CI (`.github/workflows/ci.yml`)

Jobs on push and PR: `lint` (ruff), `type` (mypy), `test` (Postgres 16 service container, `TEST_DATABASE_URL` set, `uv sync --frozen`, `make test`, coverage artefact), `migrations` (`alembic upgrade head` → `downgrade base` → `upgrade head` on a fresh DB), `docker` (build image, run it against the service DB, `curl /api/v1/readyz`), `audit` (`pip-audit` on `uv export`), `openapi` (`make openapi-check`). `concurrency` group per branch; `uv` cache.

---

## 10. Seed data (`backend/app/seed/data/*.yaml`, validated by the same Pydantic schemas)

- Tenant `pplus` (`profile: business`), rules default, business hours Sun–Thu 08:00–17:00 Israel, terminology defaults.
- Admin user `admin@pplus.local` (`owner`).
- Adjustment reasons: the six defaults (§5.4).
- UoMs: `unit` (יח׳), `roll` (גליל), `carton` (קרטון), `pallet` (משטח), `kg` (ק״ג, `is_weight`).
- Categories: שקיות אשפה, שקיות לצואת כלבים, גלילי ניילון, אחר.
- 14 items with realistic specs (e.g. `BAG-75x90-28-LD`: 75×90 cm, 28 micron, LD, black; hierarchy unit→roll(25)→carton(10)→pallet(48); display `carton`; reorder point 20 cartons). Six of them `is_published`.
- 2 customers (עיריית חולון — municipality; בית חולים וולפסון — healthcare), 1 supplier (פלסטופק, lead time 7 d).
- One posted opening-balance **adjustment** (`reason_code=count_error`, note "יתרת פתיחה") so lists are not empty and `availability` has numbers on first run.
- Seed is idempotent: re-running updates by natural key (`slug`, `code`, `sku`, name) and never duplicates.

---

## 11. Phases, checkpoints, and Done-when

Time budget: Thu evening → Mon. Phases 0–4 are the EX1 minimum; 5–6 make it production-grade; 7 is submission. If Sunday evening arrives and Phase 6 is not done, ship 7 and move 6's leftovers to the backlog **with the tests that would have proven them marked `xfail(strict=True)`**, not deleted.

### Phase 0 — Bootstrap (≈1 h)

Create `backend/` skeleton, `pyproject.toml` (deps, ruff, mypy, pytest, coverage, import-linter config), `uv.lock`, `Makefile`, `.gitignore`, `.dockerignore`, `CLAUDE.md` (Appendix A), `docs/specs/backlog.md`, `docs/adr/0001-record-architecture-decisions.md`, `app/main.py` with `create_app()`, `settings.py`, `logging.py`, request-id middleware, problem-details handlers, `/health`. Minimal `tests/unit/test_health.py`.

**Done when:** `make check` green; `make dev` serves `GET /api/v1/health → 200`; `uv.lock` committed; `docker build` succeeds (image runs `/health` without a DB).

### Phase 1 — Platform & tenant (≈3 h)

`db.py` (engine from `DATABASE_URL`, `UnitOfWork` with per-transaction `set_config`), `ids.py`, `orm.py` mixins, Alembic configured with `MIGRATION_DATABASE_URL`; revisions `0001_roles`, `0002_tenant_identity` (tenant, user, with RLS + policies), `0003_extensions` (`pg_trgm`, `citext`); `tenant` module (models, `Capability/Profile/Rules/BusinessHours/Terminology`, service, `shape` + capabilities + rules endpoints); `identity` module + `Principal` dep (`AUTH_MODE`); `audit` and `outbox` modules (write side); `idempotency` dependency; `/readyz`; test infrastructure (§8.1) with the seeded tenant fixture; `seed` command for tenant + user.

**Done when:** integration tests 6 (idempotency), 13 (RLS zero rows), 15 (`readyz`), 16 (capabilities) pass; `make migrate` on an empty DB then `make seed` then `GET /tenant/shape` returns the seeded profile; `alembic downgrade base` works.

### Phase 2 — Catalog (≈4 h)

Revision `0004_catalog`; `uom`, `category`, `item`, `item_uom` models; `units.py` pure functions + unit tests; CRUD endpoints; search; pagination; `PUT /items/{id}/units`; `ItemSpec`, `price_tiers` typed JSON; audit on item changes; seed YAML for uoms/categories/items.

**Done when:** integration test 1 (catalog part), 17 (pagination), unit tests for `units.py`; `make seed` loads 14 items; `GET /items?q=75` finds the right items; `openapi.snapshot.json` committed.

### Phase 3 — Partners & locations (≈1.5 h)

Revision `0005_partners_locations`; customers/suppliers CRUD with typed JSON contacts/addresses and tax-id validation; `location` with per-tenant seeding (tenant service creates the four locations; migration backfills for the existing tenant); `GET /locations`.

**Done when:** integration test 1 (partners part); every tenant has exactly one default internal location (test); seed loads partners.

### Phase 4 — Documents & ledger (≈8 h, the core)

Revision `0006_documents_ledger` (document, document_line, document_counter, adjustment_reason, stock_move + immutability trigger + grants, stock_balance, item_stat, balance_check); `planner.py`, `guards.py`, `numbering.py`; `balances.py` (ensure/lock/apply); `post_document`, `cancel`, `reverse`, `delete draft`, `patch draft`; `item_stat` refresh; low-stock events; `/items/{id}/availability|moves|explain`; `/moves`; `/admin/ledger/rebuild|checks`; `rebuild.py`; ADRs 0002 (locking), 0003 (UoM hierarchy).

**Done when:** integration tests 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 14 pass; coverage ≥ 90 % on `modules/ledger` and `modules/documents`; the seed's opening adjustment posts; the six README `curl` examples work exactly as written.

### Phase 5 — Hardening (≈3 h)

Problem-details completeness (every code in Appendix C has a test asserting shape + Hebrew message), `X-Request-Id` + structlog context, CORS, `import-linter` contracts enforced in `make check`, `test_no_floats`, settings `__repr__` secret test, `make restart-check` script, idempotency purge endpoint, OpenAPI tags/descriptions/examples on every route (the grader will read `/docs`).

**Done when:** `make check` green with all gates; `/docs` shows examples for every request body; Appendix C fully covered.

### Phase 6 — Ops & CI (≈3 h)

Final Dockerfile (multi-stage, non-root, healthcheck), `entrypoint.sh`, `compose.yaml` with named volume, `.env.example` complete, CI workflow with all six jobs green on GitHub, `backend/README.md` developer guide, ADR 0004 (dev auth), ADR 0005 (Postgres-only tests).

**Done when:** on a clean clone: `cp .env.example .env && make up && make seed && make restart-check` passes; CI green on `main`; `docker run` path from the README works without compose.

### Phase 7 — Submission (≈2 h, Monday)

Root `README.md` per §9.5 incl. the evidence record for the exact commit (`git rev-parse HEAD`), AI-use note, `v0.1.0-ex1` tag, repository pushed to `EASS-PART-A-2026-X/<name>`, grader access verified from a signed-out/other account, submission through the instructor's channel.

**Done when:** the five grader checks in §1 are each executed by you (not Claude) from a fresh clone on your machine and recorded in the README evidence block with observed output.

---

## 12. Definition of Done (applies to every phase)

- [ ] `make check` green locally: ruff, mypy strict, import-linter, pytest with coverage gates, openapi-check.
- [ ] No `TODO` without a backlog entry link; no commented-out code; no `print`.
- [ ] Every new endpoint: request/response examples in OpenAPI, at least one happy-path and one failure-path integration test, Hebrew + English messages for every error it can raise.
- [ ] Every migration: reviewed by hand, has a downgrade, CI migration job green.
- [ ] README commands re-run after the change if they could be affected.
- [ ] Conventional commit on a phase branch, squash-merged to `main`.

---

## Appendix A — `CLAUDE.md` (repository root; Phase 0 writes this verbatim)

```markdown
# Pplus — working agreement for Claude Code

Read `docs/specs/ex1-backend-spec.md` before touching `backend/`. The spec wins over `docs/design/03-backend.md` for EX1; log any deviation in `docs/specs/backlog.md`.

## Stack (do not substitute)
Python 3.12 · uv · FastAPI · Pydantic v2 · pydantic-settings · SQLAlchemy 2.0 async + asyncpg · Alembic · PostgreSQL 16 · structlog · pytest + testcontainers · ruff · mypy --strict.

## Commands
`make check` must be green before every commit (ruff, mypy, import-linter, pytest + coverage gates, openapi-check). Use `make` targets, not raw commands, and keep the Makefile and README in sync.

## Non-negotiables
- Decimal for every quantity and money value. `float` is forbidden in `app/`.
- Timezone-aware UTC datetimes only; use `app.platform.clock.utcnow()`.
- Routers → services → repos. Routers never import models or repos; modules never import another module's `models.py`.
- Stock changes only through `ledger.service.post_document` inside a Unit-of-Work. No `UPDATE stock_balance` or `INSERT stock_move` anywhere else.
- Every mutating endpoint takes `Idempotency-Key`; documents carry `version`.
- Errors are RFC 9457 problem+json with a stable `code` from Appendix C of the spec and Hebrew + English messages from `app/platform/messages.py`.
- Every tenant table has RLS (`ENABLE` + `FORCE`), `tenant_id`, timestamps, UUIDv7 ids.
- Migrations are hand-reviewed and reversible. Never edit a merged migration; add a new one.
- Tests: no network, no AI calls, no paid APIs. Unit tests for pure functions; integration tests through the ASGI app against real Postgres.

## Process
- One phase per session; start by printing the phase's Done-when list, end by verifying each item with a command.
- Ask one precise question (PARD) when the spec is ambiguous about the data model; otherwise decide, note it in `docs/specs/backlog.md`, continue.
- Conventional commits on `feat/ex1-phase-N-*` branches; squash-merge to `main`. Never commit secrets or `.env`.
- When you add an error code, an env var, a Makefile target or an endpoint: update Appendix C / `.env.example` / README in the same commit.
```

## Appendix B — ruff configuration (in `pyproject.toml`)

```toml
[tool.ruff]
line-length = 100
target-version = "py312"
src = ["app", "tests"]

[tool.ruff.lint]
select = ["E","F","W","I","N","UP","B","A","C4","DTZ","T10","T20","SIM","PTH","RUF","ERA","PL","ASYNC","S","ANN","TRY","PERF","FBT","ISC","PIE","RET","ARG"]
ignore = ["ANN401","PLR0913","TRY003","S101","FBT001","FBT002"]
[tool.ruff.lint.per-file-ignores]
"tests/**" = ["S","PLR2004","ANN","ARG"]
"alembic/**" = ["ERA001","ANN"]
[tool.ruff.lint.isort]
known-first-party = ["app"]
required-imports = ["from __future__ import annotations"]
[tool.ruff.lint.flake8-tidy-imports.banned-api]
"datetime.datetime.now".msg = "use app.platform.clock.utcnow()"
"datetime.datetime.utcnow".msg = "use app.platform.clock.utcnow()"
"uuid.uuid4".msg = "use app.ids.uuid7()"
```

mypy: `strict = true`, `plugins = ["pydantic.mypy"]`, `warn_unreachable = true`, `files = ["app", "tests"]`, `[[tool.mypy.overrides]] module = "tests.*" disallow_untyped_decorators = false`.

import-linter contracts: `layers` (`app.api` → `app.modules` → `app.platform`); `forbidden` (`app.modules.*` may not import `app.api`); `independence` across `app.modules.<name>.models`.

## Appendix C — Error codes (EX1)

| HTTP | `code` | When |
| --- | --- | --- |
| 400 | `request.malformed` | unparsable JSON, invalid UUID in path |
| 404 | `not_found` | entity missing (with `entity` in `detail`) |
| 404 | `capability.off` | route of an inactive capability |
| 409 | `version.conflict` | stale `version`; `{current_version, changed_by, changed_at}` |
| 409 | `stock.busy` | balance row lock collision |
| 409 | `idempotency.in_progress` | same key, request still running |
| 409 | `document.not_draft` · `document.immutable` · `document.already_reversed` · `document.already_posted` | state machine violations |
| 409 | `receipt.duplicate_external_ref` | with `existing_document_id` |
| 409 | `item.in_use` · `item.sku_locked` · `category.in_use` · `uom.in_use` · `customer.in_use` · `supplier.in_use` · `adjustment_reason.in_use` | referential protection |
| 409 | `location.not_empty` | retiring a location (or a slot removed from a layout) that still holds stock; `{location_id, item_ids}` |
| 409 | `location.protected` | changing/retiring a default or system location, or a rack slot outside its layout |
| 409 | `dock.taken` | another truck holds the dock in that warehouse; `{location_id, dock_id}` |
| 409 | `vehicle.in_use` | deleting a vehicle that a shipment line names (retire it with `is_active: false`) |
| 422 | `validation.failed` | Pydantic request validation (`errors[]` populated) |
| 422 | `location.not_internal` · `location.inactive` · `location.not_warehouse` | location rules (lines, transfers, layouts; `detail` = location id) |
| 422 | `dock.unknown` | the dock id is not in the warehouse's saved plan (`detail` = dock id; checked only when the warehouse has a plan) |
| 422 | `document.kind_mismatch` | the document is not a shipment (`detail` = its kind) |
| 422 | `vehicle.inactive` | a shipment line names a retired vehicle (`detail` = vehicle id) |
| 422 | `shipment.overweight` · `shipment.over_capacity` | posting would put a vehicle over its payload or pallet spots; `{vehicle_id, weight_kg, payload_kg}` / `{vehicle_id, pallets, pallet_spots}` |
| 422 | `stock.negative` | would make an internal balance negative; `{item_id, location_id, resulting_on_hand}` |
| 422 | `uom.not_defined_for_item` · `uom.cycle` · `uom.parent_missing` · `uom.base_missing` · `uom.weight_not_countable` · `uom.factor_invalid` | unit hierarchy |
| 422 | `document.no_lines` · `document.item_inactive` · `document.partner_mismatch` · `adjustment.reason_note_required` · `adjustment.reason_unknown` · `document.approval_required` | posting guards |
| 422 | `capability.dependency_missing` · `capability.unknown` | tenant capabilities |
| 422 | `idempotency.mismatch` | same key, different body |
| 401 | `auth.invalid_credentials` | `POST /auth/login` with an unknown tenant or email, a wrong password or a deactivated user (one uniform answer) |
| 401 | `auth.unauthenticated` | `AUTH_MODE=session`: no session cookie, or the session is unknown, revoked, idle for 12 h or older than 30 days |
| 403 | `auth.csrf_invalid` | `AUTH_MODE=session`: a `POST`/`PUT`/`PATCH`/`DELETE` made with the session cookie whose `X-CSRF-Token` header is missing or differs from the session's token (delegation-token requests and `POST /auth/login` are exempt) |
| 401 | `auth.mfa_required` | `AUTH_MODE=session`: the session was made by a login of a user with two-step verification and has not yet answered it; only `POST /auth/totp`, `POST /auth/recovery`, `POST /auth/logout` and `GET /auth/me` accept it |
| 422 | `auth.mfa_invalid` | a wrong TOTP or recovery code (`POST /auth/totp`, `/auth/recovery`, `/auth/totp/confirm`); the fifth miss on a pending session revokes it |
| 403 | `auth.forbidden` | the caller's role is not allowed on the route (tenant settings, `/admin/*`, users and invitations need `admin`; also for an assistant delegation token of an `owner`); `AUTH_MODE=dev` acts as every role |
| 409 | `auth.last_admin` | `PATCH /users/{id}` would demote or deactivate the last active admin |
| 409 | `auth.totp_already_enabled` · `auth.totp_not_enrolled` | `POST /auth/totp/enroll` or `/confirm` when TOTP is already on; `/confirm` without a pending enrolment |
| 404 | `auth.reset_invalid` · `invitation.invalid` | a reset token or an invitation token that is unknown, used, revoked or older than 24 h |
| 409 | `user.email_taken` | an invitation for, or its acceptance by, an email that already has a user |
| 401 | `assistant.token_invalid` | a `Bearer pda1.…` delegation token that is malformed, badly signed, expired, or names no active user of its tenant |
| 403 | `assistant.scope_denied` | a delegation token used on a route outside the assistant allow-list (`/admin/*` except the read-only ledger check, `/audit` reads aside, tenant settings, deletes except a truck's dock un-assignment, `/assistant/*`) |
| 404 | `assistant.conversation_not_found` | the conversation does not exist, or belongs to another user |
| 404 | `assistant.message_not_found` | feedback on a message that is not an assistant answer of the caller's conversation |
| 409 | `assistant.cancel_not_allowed` | `POST …/cancel` while a decision batch (approved writes may be executing) is running; it is never stopped |
| 409 | `assistant.action_expired` · `assistant.action_not_pending` · `assistant.turn_in_progress` | a proposed action older than its TTL; an action already decided or executed; a message or decision batch sent while the previous turn still streams, or while an action is leased for execution; also `DELETE` of a conversation in that state |
| 422 | `assistant.batch_incomplete` | a decision request that does not cover every pending action of the turn |
| 429 | `assistant.daily_limit` | `ASSISTANT_MAX_TURNS_PER_DAY` reached for the calling user |
| 429 | `rate_limit.exceeded` | the Postgres token bucket of the caller is empty (`RATE_LIMIT_AUTH_PER_MINUTE` per address on login, `RATE_LIMIT_ASSISTANT_PER_MINUTE` per user on assistant turns); carries `Retry-After` (whole seconds, at least 1) and `X-RateLimit-Limit` / `X-RateLimit-Remaining: 0` |
| 503 | `assistant.unavailable` | `ASSISTANT_TOKEN_SECRET` is not configured, so no turn can start. When the ai-service is down or its circuit breaker is open the response is already a 200 stream and the code arrives as a stream `error` event |
| 428 | `idempotency.required` | missing/invalid `Idempotency-Key` |
| 503 | `not_ready` | `/readyz` failure, with the failing check named |
| 500 | `internal` | unexpected; `detail` is the request id only, never the exception |

### Stream event codes (EX3)

Sent only as an SSE `error` event (`{code, message_he, message_en}`) mid-stream, never as problem+json; they are not part of the table above.

| Code | When |
|---|---|
| `assistant.turn_limit` | the model used its 8 tool calls and still wanted more, or the turn used up its 90 s budget |
| `assistant.model_unavailable` | the model or ai-service failed or timed out during the turn |
| `assistant.busy` | every model slot was taken and the wait line was full, or the wait ran out (`QUEUE_MAX_LENGTH`, `QUEUE_MAX_WAIT_SECONDS`); nothing ran, try again |
| `assistant.model_mismatch` | `MODEL_DIGEST` is pinned and the model server serves other weights; the assistant is refused until the pin or the model is fixed |

## Appendix D — Kick-off prompt for Claude Code (Phase 0)

> Read `CLAUDE.md` if it exists; otherwise read `docs/specs/ex1-backend-spec.md` fully. We are starting **Phase 0**. First print the Phase 0 Done-when list. Then create `CLAUDE.md` from Appendix A verbatim, bootstrap `backend/` exactly per §3 and §4.1 (uv, pyproject with Appendix B config, Makefile with the §9.2 targets as stubs where a later phase fills them, `app/main.py` with `create_app()`, settings, structlog, request-id middleware, problem-details handlers, `/api/v1/health`), add `tests/unit/test_health.py`, a minimal Dockerfile, `.gitignore`, `.dockerignore`, `docs/specs/backlog.md`, and ADR 0001. Run `make check` and `docker build`, show me the output, and stop. Do not start Phase 1.

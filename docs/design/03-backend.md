# 03 — Unified backend

One backend serves the public site (`01`), the owner application (`02`) and the tender agent (`04`). Python 3.12, **FastAPI**, **Pydantic v2** for every boundary, **Pydantic AI** for every model call — run in a separate, stateless **AI service** (§8) — and PostgreSQL as the only store of record.

> **v2.1 (2026-11-07):** the Pydantic AI agents moved out of the backend into `ai-service`, a separate FastAPI application called over HTTP. The EASS course requires the AI functionality to be an independent application service ("an agent class inside the backend does not count"), and the split is good design regardless: model calls are slow, failure-prone and resource-hungry, and keeping them out of the process that owns the ledger keeps stock posting fast and available when a model is down. Requirements: `docs/specs/backend-requirements.md` §3.13, §4.3.

Source research: `docs/research/מחקר בקנד למערכת ניהול מלאי ומחסן.docx` (ledger-first design, capabilities engine, reliability rules) and `docs/research/מכרזים בישראל – דוח מחקר מקיף.docx` §9 (agent data schema). The site research supplies the "one source of truth" requirement.

---

## 1. Principles

1. **The ledger is the truth; balances are a view.** Stock changes only through append-only `stock_move` rows written by one service. Corrections are reversing moves. Balances can be rebuilt from the ledger at any time and the rebuild is a scheduled check.
2. **Commands, not CRUD, for anything that changes stock.** There is no `PUT /stock`. There is `POST /receipts/{id}/post`. Every change carries a document, a reason and a user.
3. **Capabilities live in the backend.** The tenant's profile and flags change validation and required fields in the service layer. The schema is always complete; turning a capability on is a config change, not a migration.
4. **AI is an advisor, out of process.** Pydantic AI agents run in a separate stateless service and return typed drafts and scores with confidence and provenance. The backend validates every response, owns every byte of persistent data, and persists nothing an agent produced as fact without a human command. Everything except AI-assisted features keeps working when the AI service is down.
5. **Idempotent by construction.** Every mutating request carries an `Idempotency-Key`; every balance write is optimistically locked.
6. **One source of truth for content.** Products, documents and commercial terms are read by the site from the same tables the owners edit.
7. **Boring infrastructure.** Modular monolith, Postgres, an outbox table instead of a message broker, a single worker process for jobs. Nothing the course project can't run in Docker Compose on a laptop and in one small VM in production.

---

## 2. Architecture

```
                    ┌──────────────────────────────────────────────┐
  Landing (Next.js) │  FastAPI app (uvicorn)                       │
  ───────────────►  │  /api/v1/public/*   rate-limited, cached     │
                    │  /api/v1/*          authenticated            │
  Admin (Next.js)   │                                              │
  ───────────────►  │  modules/                                    │
                    │   ├ identity     users, sessions, 2FA, roles │
                    │   ├ tenant       profile, capabilities, rules, terminology
                    │   ├ catalog      items, uom, categories, site content
                    │   ├ documents    receipt / shipment / adjustment / count / PO / order
                    │   ├ ledger       stock_move, stock_balance, reservations, rebuild
                    │   ├ partners     customers, suppliers
                    │   ├ leads        RFQs, samples, contact, rota, auto-reply
                    │   ├ files        uploads, PDF generation, tender-kit zip
                    │   ├ ai_client    typed HTTP client → ai-service, circuit breaker, ai_call log
                    │   ├ tenders      sources, pipeline, matching, tracking (see 04) — future phase
                    │   └ notifications  outbox consumers → email, push, site revalidation
                    │                                              │
                    │  worker (same codebase, `python -m app.worker`)
                    │   ├ outbox relay            every 2 s
                    │   ├ scheduler (APScheduler)  crawls, reminders, expiry, rebuild, suggestions
                    │   └ job queue (Postgres SKIP LOCKED)  AI extraction, PDF, zip
                    └───────────────┬──────────────────────┬───────┘
                                    │                      │ HTTP (validated schemas,
                                    │                      │ shared secret, 60 s timeout)
                    ┌───────────────▼──────────────┐   ┌───▼──────────────────────────┐
                    │ PostgreSQL 16                 │   │ ai-service (FastAPI)          │
                    │ (data, outbox, jobs, search)  │   │  Pydantic AI agents, prompts, │
                    │  ← only the backend touches   │   │  evals · stateless: no DB,    │
                    └──────────────────────────────┘   │  no storage · model provider  │
                    ┌──────────────┐                    │  or local Ollama / TestModel  │
                    │ Object store │                    └───────────────────────────────┘
                    │ (S3/MinIO)   │
                    └──────────────┘
```

Three application services: the frontends, this backend, and `ai-service`. Data flows user → frontend → backend → AI service; the AI service never reads the database and calls the backend only through `mcp-server`, as the user, within the assistant scope (a short-lived delegation token with an endpoint allow-list; writes only after the user approves a card).

- **No Redis, no broker in v1.** Postgres handles the outbox, the job queue (`FOR UPDATE SKIP LOCKED`) and rate-limit counters. Add Redis only if measured.
- Modules communicate through Python interfaces and domain events on the outbox, never by importing each other's ORM models. `ledger` exposes `post_moves(...)`; `documents` calls it inside its own transaction.
- One Postgres schema, one Alembic migration history.

### Repository layout

```
backend/
  app/
    main.py                 FastAPI factory, routers, middleware
    settings.py             pydantic-settings; env-driven
    db.py                   async engine, session, UoW
    api/
      v1/
        public/             catalog, documents, facts, leads (unauth)
        ...                 one router per module
      deps.py               auth, tenant, idempotency, capability guards
      errors.py             RFC 9457 problem details
    modules/<name>/
      models.py             SQLAlchemy 2.0 (mapped dataclasses)
      schemas.py            Pydantic request/response models
      service.py            use-cases; the only place that writes
      repo.py               queries
      events.py             domain events (Pydantic)
    ai_client/
      client.py             httpx client, retries, circuit breaker
      schemas.py            request/response models (mirrors ai-service OpenAPI; contract-tested)
    worker/
      outbox.py, scheduler.py, jobs.py
  alembic/
  tests/
    unit/ integration/ e2e/ (testcontainers-postgres)
  pyproject.toml            ruff, mypy --strict, pytest
  Dockerfile
ai-service/
  app/
    main.py                 FastAPI factory; /health; /v1/* agent endpoints
    settings.py             model names, provider keys, AI_MODE=real|test
    schemas.py              the contract (published as OpenAPI)
    agents/                 one file per agent (pydantic_ai.Agent)
    prompts/                versioned prompt files
  evals/                    datasets + scoring scripts + dated results
  tests/                    TestModel / FunctionModel only — no paid calls
  pyproject.toml, Dockerfile
compose.yaml                (repository root) all services
```

---

## 3. Tenancy, profiles and capabilities

A single `tenant` row for the parents' business, but the model is multi-tenant from day one (every business table has `tenant_id`; row-level security policy in Postgres enforces it). This costs little now and keeps the course project honest as "a product".

RLS has to be done correctly or it is worse than nothing, because async connections are pooled:

- Two database roles: `pplus_app` (runtime; non-superuser, **not** the table owner) and `pplus_migrator` (Alembic; owns the tables). Table owners bypass RLS unless `FORCE ROW LEVEL SECURITY` is set, so every tenant table gets both `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`.
- The tenant is set **per transaction, never per session**: the Unit-of-Work opens a transaction and runs `SELECT set_config('app.tenant_id', :tid, true)` (`is_local = true`), so the setting dies with the transaction and cannot leak to the next request that borrows the same pooled connection. Policies read `current_setting('app.tenant_id', true)::uuid`.
- A missing setting makes every policy evaluate to false (no rows), which is the safe failure; an integration test asserts that a query outside a UoW returns nothing.

```python
class Capability(StrEnum):
    multi_uom = "multi_uom"
    reservations = "reservations"
    photo_receiving = "photo_receiving"
    suppliers = "suppliers"
    computed_reorder = "computed_reorder"
    barcode = "barcode"
    locations = "locations"
    lots = "lots"
    abc_counting = "abc_counting"
    api_webhooks = "api_webhooks"
    custom_fields = "custom_fields"
    tenders = "tenders"

PROFILES: dict[Profile, frozenset[Capability]] = {
    Profile.basic:    {multi_uom},
    Profile.business: {multi_uom, reservations, photo_receiving, suppliers, computed_reorder, barcode, tenders},
    Profile.advanced: all,
}

DEPENDS_ON = {lots: {locations}, abc_counting: {suppliers}, ...}
```

- `tenant.capabilities` is the resolved set (profile ∪ manual on − manual off), validated against `DEPENDS_ON` in the service; the API returns `422` with the missing dependency named.
- Every request resolves `TenantContext(capabilities, rules, terminology)` once (dependency) and services read it. Example: `ReceiptLineIn.lot_no` is `Optional`; the service raises `missing_lot` only when `lots` is on.
- **Rules** (`tenant.rules`, JSONB validated by a Pydantic model): `allow_negative_stock: bool`, `count_recount_threshold_pct: Decimal`, `picking_policy: "fifo"|"fefo"`, `reorder_policy: "manual"|"computed"`, `reservation_window_days: int = 14`, `weight_tolerance_pct: Decimal = 3`, `quote_validity_days: int = 30`, `vat_rate: Decimal`, `ai_min_confidence: Decimal = 0.7`.
- **Business hours** (`tenant.business_hours`): working days and hours, a holiday calendar (Israeli public and Jewish holidays and eves, seeded per year and editable), and an `override: {active, back_on, reason}`. A single utility `business_minutes_between(a, b)` is the only way elapsed response time is computed anywhere — the lead timer, the public KPI and the site's promise strip all call it.
- **Terminology** (`tenant.terminology`): the dictionary the UIs render (`item: "מוצר"` vs `"מק״ט"`). Profile defaults with overrides.
- `GET /api/v1/tenant/shape` returns capabilities, rules, terminology and the field requirements per document type so the admin UI renders only what applies and a technical user can build their own client.

---

## 4. Data model

All quantities are `NUMERIC(18,6)` in the item's **base unit**. Money is `NUMERIC(14,2)` ILS, VAT-exclusive. Times are `timestamptz`. IDs are UUIDv7 (time-ordered). Every table: `tenant_id`, `created_at`, `updated_at`, `created_by`.

### Catalog

| Table | Key columns |
| --- | --- |
| `category` | slug, name_he, name_en, sort, photo_file_id |
| `item` | sku (unique per tenant), name_he, name_en, category_id, base_uom, display_uom, barcode, spec JSONB (`size_w_cm, size_h_cm, micron, material, color, volume_l, compatible_bins_he[], search_aliases_he[], standards[], recycled_pct, units_per_roll, rolls_per_carton, cartons_per_pallet, net_weight_g (per base unit; entered or derived), weight_tolerance_pct`), spec_pdf_file_id (pre-rendered), reorder_point, safety_stock, lead_time_days, reorder_policy, is_active, is_published, published_at, photos[], price_tiers JSONB `[{min_qty, uom, price_from, price_to}]`, sector_tags[], search_tsv (generated) |
| `uom` | code, name_he, precision |
| `item_uom` | item_id, uom_code, **parent_uom_code** (null for the base unit), **factor_to_parent** `NUMERIC(18,6)`, **factor_to_base** `NUMERIC(18,6)` (derived, stored), rounding, sort. Every unit is anchored to the base unit; the owner edits `factor_to_parent` on one row and the service recomputes `factor_to_base` for that row and all descendants in the same transaction. Pairwise `from → to` tables are explicitly rejected: they either need graph traversal on every conversion or drift into contradiction the first time someone edits one pair. `qty_base = qty × factor_to_base`, always. A `kg` unit may exist with `factor_to_base` derived from `spec.net_weight_g` (`is_weight = true`), used for reconciliation only — never as the counted quantity. |
| `custom_field_def` / values in `item.custom JSONB` | schema per tenant (advanced) |
| `item_supplier` | item_id, supplier_id, supplier_sku, lead_time_days, min_order_qty_base, is_preferred (at most one per item). The preferred supplier's lead time drives reorder maths and purchase-order prefill; `item.lead_time_days` is the fallback when no supplier is linked. |

### Partners

| Table | Key columns |
| --- | --- |
| `customer` | name, kind (`municipality|healthcare|landscaping|institution|other`), tax_id, payment_terms, addresses JSONB, contacts JSONB, default_quote_validity_days |
| `supplier` | name, lead_time_days, contacts JSONB |

### Documents (the only thing users edit)

| Table | Key columns |
| --- | --- |
| `document` | kind (`receipt|shipment|adjustment|count|purchase_order|sales_order|transfer|quote`), number (per-kind sequence; quotes `2026-00042`), status (`draft|approved|posted|cancelled` for stock documents; `draft|sent|accepted|rejected|expired` for quotes; `draft|sent|partially_received|received|closed|cancelled` for purchase orders; `draft|open|partially_shipped|shipped|closed|cancelled` for sales orders), **valid_until**, **subtotal / vat_rate / vat_amount / total** (quotes, orders), **accounting_doc_number / accounting_doc_file_id** (shipments: the official תעודת משלוח issued by the accounting provider, when connected), **expected_at** (purchase orders), partner_id, external_ref (delivery-note / PO number), ref_document_id, dates, notes, attachments[], source (`manual|photo|po|site`), ai_draft JSONB (raw extraction + confidence, immutable), posted_at, posted_by, version |
| `document_line` | document_id, line_no, item_id (nullable while unmatched), qty, uom, **uom_factor_snapshot** `NUMERIC(18,6)` (the `factor_to_base` in force when the line was posted — never re-read from `item_uom`), qty_base (derived), expected_qty_base, **weight_kg** (optional, from weight receiving; stored for invoice reconciliation), **counted_breakdown** JSONB (count lines: `{משטחים: 1, קרטונים: 12, גלילים: 4}`), **unit_price**, **line_total** (quotes and sales orders), **scheduled_for** (sales-order lines), **reservation_state** (`none|scheduled|reserved|consumed`), location_from/to, lot_id, reason_code, note, ai_confidence, **deviation_acknowledged** (receipt lines more than 20 % off their PO line), **recount_breakdown** / **recount_by** (count lines) |
| `adjustment_reason` | code, name_he, name_en, requires_note, is_active, sort — the tenant-editable reason list, seeded with shrinkage, damage, count error, typing error, samples, other (requires note). Referenced reasons are deactivated, never deleted. |
| `document_attachment` | document_id, file_id, kind (`source_photo|signed_delivery|supplier_invoice|other`), added_by, added_at — **append-only and allowed in any document status**, because the customer-signed delivery copy arrives after the shipment is posted |

Unique partial index: `(tenant_id, kind='receipt', partner_id, external_ref) WHERE status <> 'cancelled'` — the duplicate-delivery-note guard.

**Quote lifecycle**: `lead` → `document(kind=quote)` (lines, prices from `customer_price` else `item.price_tiers`, validity) → `sent` (stamps `lead.first_response_at`, renders and stores the PDF, emails it) → `accepted` (creates `sales_order` carrying the quoted prices and `scheduled_for`; writes `customer_price` rows with `source=quote`) or `rejected` / `expired` (nightly job). A quote is a commercial document, not a bookkeeping document, so it carries no sequential-numbering or registration obligations.

**Purchase-order lifecycle**: `draft` → `sent` (emailed to the supplier or marked sent) → `partially_received` → `received`; or `cancelled` (before any receipt) / `closed` (owner short-closes a partly received PO). A receipt created with `purchase_order_id` copies the open quantity of each line; posting it advances the PO. A receipt line whose quantity differs from its PO line by more than 20 % cannot post unless `deviation_acknowledged` is set (`422 receipt.deviation_unconfirmed`). A PO draft can be created from a set of items (a shortfall or low-stock rows): one draft per preferred supplier, quantity suggested as `max(reorder_point + scheduled demand within lead time − available, supplier min order)`.

**Sales-order lifecycle**: `draft` → `open` (*confirm*: reservations created per §5) → `partially_shipped` → `shipped` (advanced by posting shipments created from the order, which copy each line's unshipped quantity) → `closed`; or `cancelled` (any state before `shipped`; releases every reservation). *Close* short-closes a partly shipped order and releases the rest.

**Sample requests**: a `lead(kind=sample)` carries a delivery address and up to 3 products. *Send samples* creates a shipment draft (zero price, `source=sample`) linked to the lead; posting it moves the stock and sets the lead to `samples_sent`.

### Ledger

| Table | Key columns |
| --- | --- |
| `location` | parent_id, kind (`internal|supplier|customer|loss|adjustment|transit`), name, is_default. Basic profile has one internal location, created at tenant setup, hidden by the UI. |
| `lot` | item_id, lot_no, expiry_date |
| `stock_move` | item_id, qty_base (always positive, direction given by from/to), **uom** and **uom_factor_snapshot** (so the move can always be rendered in the display unit *as it was on the day it was posted* — if a supplier changes packaging from 10 to 12 rolls per carton next year, last year's receipt of 100 cartons still reads as 100 cartons, not 83.33), location_from_id, location_to_id, lot_id, reason_code, document_id, line_id, user_id, occurred_at, idempotency_key (unique), reverses_move_id |
| `stock_balance` | item_id, location_id, lot_id, on_hand, version (int; informational — see §5 for how balances are actually serialised). Primary key `(tenant_id, item_id, location_id, lot_id)` with `lot_id` defaulting to a sentinel UUID so the key is total. Rows are created lazily by upsert on first use (§5); there is no row until stock has touched that key. |
| `reservation` | sales_order_line_id, item_id, location_id, qty_base, **activates_at** (the date the line entered the horizon), expires_at, released_at, consumed_by_move_id. Only *active* reservations reduce availability. |
| `scheduled_demand` (view) | Sales-order lines with `reservation_state = scheduled`: item, qty_base, scheduled_for. Feeds reorder computation and the Today queue; never subtracted from `available`. |
| `customer_price` | customer_id, item_id, unit_price, uom, valid_from, valid_to, source (`contract|quote|order`), note — the customer's contract or last-agreed price per item |
| `balance_check` | run_at, drift JSONB — output of the rebuild comparison |

`stock_move` has no `UPDATE`/`DELETE` grants for the application role; the trigger `stock_move_immutable` raises on either. The app role can only `INSERT`.

Availability is a view: `available = on_hand − Σ open reservations`, exposed as `v_item_availability` and materialised per item in `item_stat` (refreshed by the ledger service in the same transaction as the move).

### Leads and site

| Table | Key columns |
| --- | --- |
| `lead` | kind (`rfq|sample|contact`), reference (human-readable `Q-2026-00042`), org_name, org_kind, customer_id (matched), contact JSONB, delivery_address JSONB (samples), lines JSONB `[{sku, qty, uom}]`, free_text, intent_signals JSONB (session event counts — `documents_downloaded`, `calculator_used`, `products_compared`, `samples_requested`; no PII), assigned_to, status, first_response_at, **first_response_kind** (`quote_sent|contact_logged`), **response_business_minutes** (computed by the business-hours calendar at the moment of first response and frozen), quote_document_id, converted_order_id, turnstile_ok, ip_hash |
| `lead_settings` | one row per tenant: rota rules (assignee by `org_kind` and weekday, fallback assignee), auto-reply template (he/en, with `{reference}`, `{assignee}`, `{promise}` placeholders), WhatsApp number |
| `site_content` | key, value JSONB, updated_by — commercial terms, hours, sector copy, calculator table, case studies (with `permission_file_id`) |
| `public_document` | title, kind, file_id, valid_until, is_published, updated_at |
| `public_fact_snapshot` | computed nightly: on_time_pct, lead_time_days, response_time_hours, institutions_count, sample sizes |

### Infrastructure

| Table | Purpose |
| --- | --- |
| `outbox` | id, event_type, payload JSONB, created_at, published_at, attempts. Written in the same transaction as the change. |
| `job` | kind, payload, status, run_after, attempts, locked_by, **locked_at**, heartbeat_at, last_error — the Postgres job queue. A reaper in the scheduler resets `running` jobs whose `locked_at` (or last heartbeat for long jobs) is older than 5 minutes back to `queued`, so a worker that dies mid-OCR on a 60-page tender leaves nothing stuck forever. |
| `idempotency` | key, user_id, request_hash, response_status, response_body, created_at (TTL 48 h) |
| `audit_log` | entity, entity_id, action, diff JSONB, user_id, at — field-level history for items, settings, documents |
| `file` | storage_key, mime, size, sha256, kind, owner entity |
| `user`, `session`, `totp_secret`, `recovery_code` (hashed, single use), `invitation`, `password_reset`, `api_key` | identity |
| `notification` | user_id, kind, entity, entity_id, payload, created_at, read_at — the bell's history; SSE delivers the same rows live |

Tender tables are in `04 §5`.

---

## 5. Ledger service (the core)

```python
class LedgerService:
    async def post_document(self, doc_id: UUID, *, user: User, key: IdemKey) -> PostResult:
        async with self.uow:                       # one transaction
            doc = await self.repo.lock_document(doc_id)           # SELECT … FOR UPDATE
            self.guard.assert_postable(doc, self.ctx)             # status, lines matched, caps, rules
            moves = self.planner.plan(doc, self.ctx)              # pure function → list[MovePlan]
            deltas = aggregate_by_balance_key(moves)              # {(tenant, item, location, lot): Δ}, keys SORTED ascending
            await self.balances.ensure_rows(deltas.keys())        # INSERT … ON CONFLICT DO NOTHING (creates missing rows)
            rows = await self.balances.lock(deltas.keys())        # SELECT … FOR UPDATE NOWAIT, in the same sorted order
            for key_, delta in deltas.items():
                self.guard.assert_not_negative(rows[key_], delta, self.ctx)
                await self.balances.apply(key_, delta)            # plain UPDATE on the locked row
            for m in moves:
                await self.repo.insert_move(m, key=key.for_line(m.line_id))
            await self.reservations.on_posted(doc)                # release / consume
            doc.mark_posted(user)
            self.outbox.emit(DocumentPosted(...), *self.alerts.low_stock(moves))
```

Why the balance step looks like this (two bugs the simpler `UPDATE … WHERE version = :v` version has):

1. **The first receipt of any item would fail.** A conditional `UPDATE` on a `stock_balance` row that does not exist yet matches zero rows, which the simple code reads as a version conflict — every new item, location or lot would be blocked on its very first movement. Hence `ensure_rows` (an idempotent upsert) *before* locking.
2. **Two documents touching the same two items in opposite order deadlock.** Receipt A locks item 1 then wants item 2; shipment B locks item 2 then wants item 1. Postgres detects it and kills one, after both did their work. Hence: aggregate the document's deltas per balance key, **sort the keys**, and lock them in that order — every transaction then acquires locks in the same global order and cannot deadlock. `NOWAIT` turns a genuinely concurrent collision into an immediate, clean `409 stock.busy` the UI can retry, instead of a wait.

With rows locked explicitly, the `version` column is no longer what protects balances; it stays on `document` (the "who changed this draft" UX) and is informational on `stock_balance`.

Rules implemented here, nowhere else:

- **Negative stock**: computed resulting `on_hand` < 0 → `422 stock.negative` unless `rules.allow_negative_stock`.
- **Unit conversion**: `qty_base = qty × item_uom.factor_to_base`; the factor is copied to `document_line.uom_factor_snapshot` and `stock_move.uom_factor_snapshot` at post time and never re-derived; rounding per `uom.precision`; mismatched UoM for the item → `422 uom.not_defined_for_item`. Editing `factor_to_parent` recomputes descendants' `factor_to_base` in one transaction and never touches posted lines or moves.
- **Weight receiving** (`weight_receiving` on): a receipt line may carry `weight_kg`; the service converts via `spec.net_weight_g` and compares with the counted `qty_base`; a difference beyond `spec.weight_tolerance_pct` is a warning finding on the line (`receipt.weight_mismatch`), never a block. The counted quantity is what posts.
- **Lots**: when `lots` is on, receipts require `lot_no` for items flagged `tracks_lots`; shipments pick by FEFO unless specified.
- **Reservations are time-phased**: on `sales_order` save, a line whose `scheduled_for` is within `rules.reservation_window_days` (default 14) of today gets an active `reservation` row (`reservation_state = reserved`); a later line is `scheduled` — visible as scheduled demand, counted in reorder maths, **not** subtracted from `available`. The daily `reservations.activate` job promotes scheduled lines as they enter the window (and emits `item.short_for_scheduled` when the activation would exceed availability). Manual `reserve now` / `release to scheduled` overrides are commands with an audit entry. Shipment post consumes up to the reserved qty first; cancel ⇒ release. Reservations may `expires_at` (configurable, default none).
- **Reverse**: `POST /documents/{id}/reverse` creates a mirrored document, posts it, links `reverses_move_id`. Reversing twice is blocked.
- **Rebuild**: `ledger.rebuild(tenant)` recomputes `stock_balance` from `stock_move` into a temp table, diffs, writes `balance_check`, and alerts on drift. Scheduled nightly and runnable from the admin UI. The ledger wins; a drift is a bug report, not a data fix.

Low-stock events: after each move, for affected items compare `available` with `reorder_point` (manual) or `avg_daily_demand × lead_time_days + safety_stock + scheduled_demand_within_lead_time` (computed; demand window 90 days from shipments, plus scheduled demand due before the supplier could deliver) and emit `item.low_stock` once per crossing (debounced via `item_stat.low_since`).

---

## 6. API

Base `/api/v1`. JSON, UTF-8, `Content-Language` honours `Accept-Language` for messages only (data is locale-neutral). OpenAPI is the contract: the frontends generate their clients from it in CI and the build fails on drift.

### Conventions

- **Mutations**: `POST` with `Idempotency-Key: <uuid>` (required; `428` if missing). Same key + same body ⇒ replay stored response; same key + different body ⇒ `422 idempotency.mismatch`.
- **Optimistic concurrency**: responses carry `version`; posting/approving sends it back (`If-Match` semantics in the body); mismatch ⇒ `409 version.conflict` with `{current_version, changed_by, changed_at}` so the UI can say *who* changed it. This protects **documents** (drafts edited by two people). Balances are protected by row locks (§5); a lock collision surfaces as `409 stock.busy`, which the client retries once automatically before showing it.
- **Errors**: RFC 9457 `application/problem+json` — `{type, title, status, detail, code, errors: [{loc, code, message_he, message_en}]}`. Codes are stable strings (`stock.negative`, `uom.not_defined_for_item`, `capability.off`, `tender.source_unreachable`).
- **Pagination**: cursor-based (`?cursor=&limit=`), sorted by UUIDv7 or an explicit sort key; `X-Total-Count` only when cheap.
- **Filtering**: explicit query params per list; free-text `q` uses the Postgres `tsvector` + `pg_trgm` index.
- **Capability guard**: routes for an off capability return `404 capability.off` (not 403) with the capability name in `detail`.

### Public (unauthenticated, read-mostly)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/public/catalog` | Published items (each with its unit hierarchy — code, name, factor to base — so the quote basket can convert rolls, cartons and pallets) + categories, ETag, `Cache-Control: s-maxage=300`. The landing build fetches this. |
| GET | `/public/products/{slug}` | Full published record |
| GET | `/public/products/{slug}/spec.pdf` | `302` to the **pre-rendered** PDF in object storage (`item.spec_pdf_file_id`, rebuilt by the worker on `item.updated`). Never rendered inside the request: a crawler fetching every spec sheet at once must cost the API nothing. `404` while the first render is pending. |
| GET | `/public/documents` | Tender kit list (published, unexpired) |
| GET | `/public/documents/{id}/download` | Signed redirect to object store; logs `document_downloaded` |
| GET | `/public/documents.zip` | `302` to the current pre-built zip in object storage (rebuilt by the worker on every `public_document` change and on expiry) |
| GET | `/public/facts` | `public_fact_snapshot`; fields with `n < 20` omitted |
| GET | `/public/site-content` | Commercial terms, hours, sector copy, calculator table |
| POST | `/public/leads` | RFQ / sample (requires `delivery_address`, at most 3 products) / contact, with optional `intent_signals`. Turnstile token verified server-side; honeypot; rate limit 10/h per IP and 3/h per email. Returns `{reference, assigned_name, promise_text}` and enqueues the auto-reply. |

### Catalog

`GET/POST /items`, `GET/PATCH/DELETE /items/{id}` (delete only if never used), `POST /items/{id}/publish`, `POST /items/{id}/unpublish`, `GET/PUT /items/{id}/units` (the unit hierarchy; a PUT recomputes `factor_to_base` down the tree), `GET /items/{id}/availability`, `GET /items/{id}/moves`, `GET /items/{id}/explain` (the `ExplainNumber` payload: arithmetic, reservations, last N moves — one call), `POST /items/import` (CSV, dry-run flag), `GET /items?barcode=` (exact match, at most one result — for scanning), `POST /items/bulk` (set reorder point / active / publish for up to 500 ids; all-or-nothing, idempotent), `GET /items.csv` · `GET /moves.csv` · `GET /documents.csv` (UTF-8 with BOM, same filters as the lists), `GET/PUT /items/{id}/suppliers`; `GET/POST /categories`, `GET/PATCH/DELETE /categories/{id}`; `GET/POST /uoms`, `GET/PATCH/DELETE /uoms/{code}`; `GET/POST /adjustment-reasons`, `PATCH/DELETE /adjustment-reasons/{code}`.

### Documents (commands)

| Command | Path |
| --- | --- |
| Create draft | `POST /receipts`, `POST /shipments`, `POST /adjustments`, `POST /counts`, `POST /purchase-orders`, `POST /sales-orders`, `POST /quotes` (optionally `from_lead_id`; prices pre-filled from `customer_price` then `price_tiers`) |
| Quote lifecycle | `POST /quotes/{id}/send` (renders PDF, emails, stamps the lead), `POST /quotes/{id}/accept` → creates the sales order and `customer_price` rows, `POST /quotes/{id}/reject`; `GET /quotes/{id}.pdf` |
| Customer prices | `GET /customers/{id}/prices`, `PUT /customers/{id}/prices/{item_id}` (contract price with validity); `GET /customers/{id}/last-price?item=` |
| Read | `GET /documents` (filters `kind`, `status`, `partner_id`, `item_id`, `occurred_from/to`), `GET /documents/{id}`, `GET /locations`, `GET /moves` (filters `item_id`, `document_id`, `document_kind`, `user_id`, `location_id`, `occurred_from/to`), `GET /jobs/{id}` |
| Delete draft | `DELETE /documents/{id}` (drafts only) |
| Edit draft | `PATCH /documents/{id}` (lines replaced atomically, `version` required) |
| From photo | `POST /receipts/from-photo` (multipart) → `202 {job_id}`; poll `GET /jobs/{id}` or receive `receipt.draft_ready` via SSE `/events` |
| Approve | `POST /documents/{id}/approve` (optional step per tenant rule) |
| Post | `POST /documents/{id}/post` |
| Cancel draft | `POST /documents/{id}/cancel` |
| Reverse posted | `POST /documents/{id}/reverse` |
| Shipment documents | `GET /shipments/{id}/packing-slip.pdf` (internal תעודת אריזה / ליקוט — never titled תעודת משלוח); when the accounting integration is connected, `POST /shipments/{id}/post` also calls the provider to issue the official תעודת משלוח and stores `accounting_doc_number` / file; `GET /shipments/{id}/accounting-document` streams it. See §9 *Accounting documents*. |
| Count sheet | `POST /counts/{id}/lines/{line}/count` (one line at a time from the phone; idempotent) · `POST /counts/{id}/post` |
| Recount | `POST /counts/{id}/lines/{line}/recount` (opens a second tally; the first is kept on the line) |
| Purchase orders | `POST /purchase-orders` (or `{from_items: [...]}` → one draft per preferred supplier with suggested quantities), `POST /purchase-orders/{id}/send`, `POST /purchase-orders/{id}/close` (short-close), `POST /documents/{id}/cancel`; receive with `POST /receipts {purchase_order_id}` (prefills open quantities) |
| Sales orders | `POST /sales-orders/{id}/confirm` (draft → open; reserves), `POST /sales-orders/{id}/cancel` (before shipped; releases), `POST /sales-orders/{id}/close` (short-close); ship with `POST /shipments {sales_order_id}` (prefills unshipped quantities) |
| Attachments | `GET /documents/{id}/attachments`, `POST /documents/{id}/attachments` (any status; append-only; audited) |

Reservations: `GET /reservations?item=`, `GET /scheduled-demand?item=`, `POST /sales-orders/{id}/lines/{line}/reserve-now`, `POST /sales-orders/{id}/lines/{line}/release-to-scheduled`, `DELETE /reservations/{id}` (release). Order save/cancel and the daily activation job manage them otherwise.

### Tenant, identity, leads, files

`GET /tenant/shape`, `GET/PATCH /tenant/capabilities` (validates dependencies), `GET/PATCH /tenant/rules`, `GET/PATCH /tenant/terminology`, `GET/PUT /site-content/{key}`, `GET/PUT /tenant/business-hours` (calendar + holidays), `POST /tenant/business-hours/override` (the vacation / emergency toggle with a back-on date), `GET/POST/PATCH /public-documents`, `GET/PUT /tenant/lead-settings` (rota, auto-reply template, WhatsApp number), `GET /leads`, `PATCH /leads/{id}`, `POST /leads/{id}/send-samples` (no-charge shipment draft linked to the lead), `POST /leads/{id}/reply`, `POST /leads/{id}/log-contact` (stamps first response when it is the first), `GET /leads/{id}`, `POST /files` (direct-to-store presigned upload), `GET /files/{id}` (302 to a short-lived signed URL), `GET /audit?entity=`, `GET/POST /customers`, `GET/PATCH/DELETE /customers/{id}`, `GET/POST /suppliers`, `GET/PATCH/DELETE /suppliers/{id}`, `GET /today` (the owner's work queue in a fixed priority order — see `02 §4`), `GET /search?q=` (up to 5 each: items, documents by number, customers, suppliers), `GET /notifications`, `POST /notifications/{id}/read`, `POST /notifications/read-all`, `GET /admin/jobs?status=dead`, `POST /admin/jobs/{id}/retry`, `POST /admin/jobs/{id}/discard`, `POST /admin/ledger/rebuild`, `GET /admin/ledger/checks`, `POST /admin/idempotency/purge`. The complete per-endpoint reference (auth, release, purpose) is `docs/specs/api-endpoints.md`.

Auth: `POST /auth/login` → challenge → `POST /auth/totp`; `POST /auth/logout`; `GET /auth/me` (current user, role, CSRF token); `GET /auth/sessions`, `DELETE /auth/sessions/{id}`; `POST /auth/recovery` (a recovery code → set a new password and re-enrol TOTP); `GET /users`, `PATCH /users/{id}` (role, active); `POST /invitations`, `POST /invitations/{token}/accept` (set password, enrol TOTP, receive recovery codes); `POST /users/{id}/reset-link` (admin; single use, 24 h); `GET/POST /api-keys`, `DELETE /api-keys/{id}` (advanced capability; scoped, hashed).

Realtime: `GET /events` (SSE, per-user): `job.done`, `receipt.draft_ready`, `item.low_stock`, `item.short_for_scheduled`, `lead.created`, `tender.deadline_soon`, `balance.drift`. SSE connections live in the **API** process while events are produced by the **worker** process, so an in-memory queue cannot connect them: the outbox relay issues `NOTIFY pplus_events, '<json>'` after publishing, and the API process holds one dedicated `LISTEN pplus_events` connection that fans out to open SSE streams by user. Payloads over 8 KB carry only the event id; the API re-reads the row.

Webhooks (advanced): subscriptions on outbox event types, HMAC-signed, retried with backoff, delivery log.

---

## 7. Pydantic usage

- **Schemas, not models, cross the boundary.** `schemas.py` defines `XxxIn`, `XxxOut`, `XxxPatch` with `model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)`. ORM models never serialise directly.
- **Validators encode domain, not capability.** A `ReceiptLineIn` validates `qty > 0` and `uom` format; whether `lot_no` is required is decided in the service against `TenantContext`. This keeps schemas stable across profiles and the OpenAPI honest.
- **Discriminated unions** for document kinds (`kind: Literal["receipt"]` …) so one `/documents/{id}` response is typed per kind.
- **Decimal everywhere** for quantities and money (`condecimal(max_digits=18, decimal_places=6)`); never float.
- **`pydantic-settings`** for configuration: `DATABASE_URL`, `OBJECT_STORE_*`, `AI_MODEL_PRIMARY`, `AI_MODEL_VISION`, `AI_DAILY_BUDGET_ILS`, `TURNSTILE_SECRET`, `SMTP_*`, `PUBLIC_RATE_LIMITS`, `SITE_REVALIDATE_URL`, `SENTRY_DSN`. Fails fast on missing required values; secrets never logged.
- **JSONB columns are typed**: `item.spec`, `tenant.rules`, `lead.lines`, `document.ai_draft` each have a Pydantic model used on read and write (`TypeDecorator` that validates).
- **Domain events** (`events.py`) are Pydantic models; the outbox stores `event.model_dump_json()` with a `schema_version`.
- **Terminology-aware messages**: error `message_he` is rendered from templates with the tenant's terms (`"{item} לא נמצא"` → `"מוצר לא נמצא"`).

---

## 8. Pydantic AI usage — the AI service

All model calls run in **`ai-service`**, a separate FastAPI application. Each agent is a `pydantic_ai.Agent` with a typed `output_type`, explicit `deps`, a system prompt stored as a versioned file, and an eval set. Models are configured by name in the AI service's settings (primary: a strong text model; vision: a vision-capable model); the provider is swappable, a free local model (Ollama) works for real runs, and `AI_MODE=test` swaps every agent to a deterministic `TestModel`/`FunctionModel`.

**Scope.** EX3 ships one agent, `DeliveryNoteExtractor`. The tender agents, `LeadTriage` and `SuggestionWriter` are a **future phase** (decided 2026-11-07); their rows below are kept as design.

**EX3 chat assistant (rule relaxed).** The EX3 agent is the chat assistant, not the extractor. The original "AI service never calls back" rule is relaxed to: the AI service calls the backend only through the internal `mcp-server`, as the user, within the assistant scope (a 180 s delegation token limited to an endpoint allow-list; every write waits for an approved card). It still has no database and no storage. See `docs/superpowers/specs/2026-12-11-ex3-ai-chat-design.md` and `docs/runbook-assistant.md`.

**Contract.** One endpoint per agent under `/v1/` (`extract/delivery-note`, `triage/lead`, `classify/tender`, `extract/tender`, `match/tender-narrative`, `summarise/clarification`, `write/suggestion`), plus `GET /health`. Request and response bodies are Pydantic models published as OpenAPI; the backend's `ai_client/schemas.py` mirrors them and a contract test fails CI on drift. Every response carries `agent`, `prompt_version`, `model`, `usage` and `latency_ms`.

**Division of labour.**

| Backend (`ai_client` + worker) | AI service |
| --- | --- |
| Decides when to call, enforces the daily budget, masks PII, assembles inputs (page-tagged text, images, catalog snapshot) | Runs the agent, validates structured output, retries on validation failure |
| Persists inputs, raw outputs (`document.ai_draft`, `tender.facts`) and the `ai_call` log | Holds no state: no database, no object storage, no cache that outlives a request |
| Runs every **deterministic** check: quote-on-page verification, threshold/guarantee/date findings, confidence thresholds | Produces drafts, scores and narratives only |
| Survives AI failure: timeout 60 s, one retry on transport errors, circuit breaker (5 failures → open for 60 s), manual fallback | Reachable only on the Compose network, authenticated by a shared-secret header |

| Agent | Input | Output type | Used by | Guardrails |
| --- | --- | --- | --- | --- |
| `DeliveryNoteExtractor` | image(s) of a delivery note + the tenant's item list (name, sku, aliases, uoms) as deps | `ReceiptDraft { supplier_guess, external_ref, date, lines: [ { raw_text, item_id\|None, candidates: [(item_id, score)], qty, uom, confidence } ], warnings[] }` | `POST /receipts/from-photo` | The backend sends a catalog snapshot (active items: id, sku, names, aliases, units) in the request; the agent's tool `search_items(q)` does fuzzy search over that snapshot only, and the model may only choose from returned candidates. The backend re-checks that every returned `item_id` exists and is active. Output below `rules.ai_min_confidence` is flagged, never auto-matched. Images stored; raw output stored in `document.ai_draft` for audit and evals. |
| `LeadTriage` | lead text + lines | `LeadTriage { org_kind, urgency, suggested_items[], summary_he }` | leads inbox | Advisory chips only. |
| `TenderClassifier` | tender title/summary + business profile | `Relevance { score 0–100, reasons[], categories[] }` | `04` pipeline | Cheap model; batch. |
| `TenderExtractor` | the whole booklet + clarifications in one page-tagged context (section-mapped windowing only for 150+ page omnibus tenders) | `TenderFacts` (deadlines, guarantee, threshold conditions, samples, minimum commitment, indexation, lots, quantities, specs) with a `SourcedValue` per field | `04` pipeline | Every field carries page + quote; **backend code verifies the quote exists on the cited page before saving** and downgrades it otherwise; UI shows the quote; unverified fields cannot drive reminders. |
| `TenderMatcher` | `TenderFacts` + business profile + availability | `MatchReport { fit_score, blocking_conditions[], missing_documents[], spec_match[], go_no_go_notes }` | `04` | Deterministic checks (dates, amounts, held documents) run in the backend first and are sent as input; the model explains and fills gaps and cannot override a blocking finding. |
| `ClarificationSummariser` | clarification file text + current `TenderFacts` | `list[FactPatch]` — atomic per-field patches, each with its own quote and page | `04` tracking loop | Patches apply only to the named `field_path`; untouched fields keep their human verification. |
| `SuggestionWriter` | usage pattern stats | `Suggestion { capability, message_he }` | Today card | Rate-limited to one per capability per 30 days. |

Operational rules:

- **Structured outputs only**; retries on validation failure up to 2 with the validation error fed back (`ModelRetry`).
- **Cost control**: per-tenant daily budget in the backend's settings; the worker refuses jobs past budget and emits `ai.budget_exhausted`. The backend logs every call from the response metadata (`ai_call` table: agent, prompt version, model, tokens, latency, cost, outcome).
- **Evals in CI**: `ai-service/evals/` holds 20–50 golden examples per agent (anonymised delivery-note photos, real tender PDFs); a nightly job scores field accuracy and blocks prompt changes that regress below threshold. Prompts are versioned and the version is stored on every output.
- **No PII to the model beyond need**: lead triage receives text with phone/email masked.
- **Timeouts and fallbacks**: 60 s per call; on failure the receipt still opens as a manual draft with the photo attached; tenders stay `enriched: false` with a retry.
- **Tests make no paid calls**: the AI service's tests use `TestModel`/`FunctionModel`; the backend's tests use a stub AI service (or `AI_MODE=test`). Real-model runs are separate, documented, and labelled in eval results.

---

## 9. Security

- **Auth**: Argon2id passwords, mandatory TOTP, httpOnly `Secure` `SameSite=Lax` session cookies, CSRF double-submit token on state-changing requests from browsers, 12 h idle / 30 d absolute. Admin invitation links single-use, 24 h. **Recovery**: 10 single-use recovery codes (hashed) issued at TOTP enrolment, plus an admin-issued single-use reset link; every reset revokes the user's sessions and is audited. No magic-link sign-in in v1. The last active admin cannot be deactivated or demoted.
- **Authorisation**: roles `owner`, `admin`; route-level dependency; Postgres RLS by `tenant_id` as a second wall.
- **Public endpoints**: rate limits (token bucket in Postgres; `429` with `Retry-After`), Turnstile on writes, request size limits, strict CORS (landing + admin origins only), no public lead lookup in v1 (the reference travels on the confirmation page and in the auto-reply), so there is nothing to enumerate.
- **Headers**: HSTS, CSP (nonce-based for the admin app), `X-Content-Type-Options`, `Referrer-Policy`.
- **Files**: uploads come only from the three authenticated users (delivery-note photos, tender PDFs, certificates), never from the public site. Validation is therefore strict typing rather than a resident antivirus: magic-byte check against the declared type, images re-encoded through Pillow (which discards any embedded payload, strips EXIF and bounds dimensions), PDFs parsed with a hardened reader and rejected if they contain JavaScript or embedded files; size limits per kind. A ClamAV daemon holds ~1.2–1.6 GB of signatures in RAM, which on the single small VM this runs on would starve Postgres and the worker — so it is **not** part of the deployment; an external scanning API can be added behind the same hook later if the threat model changes. Downloads via short-lived signed URLs.
- **Accounting documents**: official תעודות משלוח and invoices are bookkeeping documents under הוראות ניהול ספרים (sequential numbering, מקור/העתק, software registration with the Tax Authority, uniform audit export). This backend does not issue them. Shipments either call the business's accounting provider's API (`accounting` module: adapter interface with one implementation per provider — Morning/GreenInvoice, Rivhit, Priority, חשבשבת — chosen in settings) to issue the official document and store its number and PDF, or produce an internal packing slip titled תעודת אריזה / ליקוט. Quotes are not bookkeeping documents and are issued natively. **To confirm with the business's accountant before launch.**
- **Secrets**: environment only; `.env.example` committed, `.env` never.
- **Dependencies**: `pip-audit` in CI; Dependabot.
- **Privacy** (Israeli Privacy Protection Law, amendment 13): leads data retention 24 months then anonymised; audit log of access to leads; a documented database registration decision.
- **Backups**: nightly `pg_dump` to the object store, 30-day retention, quarterly restore drill documented.

---

## 10. Jobs, scheduling and events

| Job / schedule | Cadence | Does |
| --- | --- | --- |
| `outbox.relay` | every 2 s | Publishes events to consumers: email (auto-reply, alerts), site revalidation webhook (`catalog.updated`, `document.updated`, `site_content.updated` → Next.js on-demand ISR), webhooks (advanced), pre-render triggers, and `NOTIFY pplus_events` for the API's SSE fan-out |
| `job.reaper` | every minute | Requeues `running` jobs with a stale `locked_at` / heartbeat (> 5 min) |
| `reservations.activate` | daily 00:30 and on order save | Promotes scheduled sales-order lines entering the reservation window into active reservations; emits shortfalls |
| `quotes.expire` | daily 00:15 | Marks sent quotes past `valid_until` as expired; Today-queue item once |
| `ai.extract_receipt` | on demand | `DeliveryNoteExtractor` |
| `pdf.render` | **event-driven, ahead of demand** | Spec sheet on `item.updated` (published items), quote PDF on send, packing slip on shipment post, tender-kit zip on any `public_document` change — WeasyPrint from HTML templates sharing the site's tokens, written to object storage; public endpoints only redirect. WeasyPrint is memory-hungry (tens of MB per render), which is exactly why it never runs inside a request. |
| `facts.snapshot` | nightly 02:00 | `public_fact_snapshot` |
| `ledger.rebuild_check` | nightly 02:30 | Drift detection |
| `documents.expiry_alerts` | daily 08:00 | Tender-kit docs expiring ≤ 30 d; unpublish on expiry |
| `reorder.recompute` | daily 03:00 | Demand averages, computed reorder points, low-stock events |
| `suggestions.detect` | weekly | Patterns → `SuggestionWriter` |
| `tenders.*` | see `04 §7` | Crawl, enrich, track, remind — **future phase** |

Jobs are idempotent (keyed), retried with exponential backoff (max 5), and dead-lettered with the error visible in the admin's Settings → תחזוקה page.

---

## 11. Observability and operations

- `structlog` JSON logs with `request_id`, `tenant_id`, `user_id`; no PII in logs.
- OpenTelemetry traces (FastAPI, SQLAlchemy, httpx, Pydantic AI) exported to the chosen backend; Sentry for exceptions.
- `/healthz` (process), `/readyz` (DB + object store + worker heartbeat ≤ 60 s; the AI service's health is reported but does **not** fail readiness, since the backend is designed to run without it), `/metrics` (Prometheus: request latency, job queue depth, outbox lag, AI cost/day, ledger drift count).
- SLOs: API p95 < 300 ms for reads, < 800 ms for posts; outbox lag < 10 s; zero ledger drift.
- Runbook in `docs/ops/` (to be written): restore from backup, rotate secrets, re-run a failed job, rebuild balances.

---

## 12. Testing and CI

- **Unit**: planners and validators are pure functions — table-driven tests for UoM conversion, negative-stock rule, reservation consumption, FEFO picking, capability dependency resolution.
- **Integration** (testcontainers Postgres): post a receipt and assert ledger + balance + outbox in one transaction; **the first receipt of a brand-new item succeeds** (no pre-existing balance row); a receipt touching items `[1, 2]` and a shipment touching `[2, 1]` run concurrently 200 times with zero deadlocks; a true collision yields exactly one `409 stock.busy`; idempotent replay returns the stored response; editing a UoM factor leaves every posted move's display quantity unchanged; a scheduled order line does not reduce availability until the activation job runs; a query outside a Unit-of-Work returns no rows (RLS); rebuild finds zero drift after 1 000 random documents (property test with Hypothesis).
- **Contract**: OpenAPI snapshot committed; the frontends' generated clients diffed in CI.
- **AI evals**: nightly, with a regression gate on PRs that touch prompts.
- **AI contract and outage**: a contract test diffs `ai_client/schemas.py` against `ai-service`'s OpenAPI; a failure test stops `ai-service` and asserts CRUD and posting still work, a photo receipt opens as a manual draft, and the circuit breaker opens and recovers.
- **E2E**: Playwright against Compose (backend + both frontends) for the flows in `02 §15`.
- **CI** (GitHub Actions): ruff, mypy strict, pytest with coverage ≥ 85 % on `modules/ledger` and `modules/documents`, pip-audit, Docker build, migration check (`alembic upgrade head` on a fresh DB and `downgrade -1`).
- **Deploy**: one image, `alembic upgrade head` as a pre-start step, blue/green not required at this scale — a 10-second restart window is acceptable and documented.

---

## 13. Local development

`compose.yaml` (repository root): `db` (postgres:16), `minio`, `mailpit`, `api`, `worker`, `ai-service` (default `AI_MODE=test`), an optional `ollama` profile for free local real runs, `web`, `admin`, plus a `mock-accounting` stub that implements the adapter interface so the connected shipment mode can be tested without a real provider. `make dev` seeds a tenant with the business profile, 14 items with real-looking specs, two customers, one supplier, and a sample delivery-note photo so the receipt-from-photo flow works on first run. Seed data lives in `backend/seed/` as YAML validated by the same Pydantic schemas.

---

## Open questions

1. **Accounting integration — now a prerequisite, not a nice-to-have.** Which software issues the business's official תעודות משלוח and invoices today (חשבשבת, Priority, Rivhit, Morning/GreenInvoice)? Does it have an API? The answer picks the adapter to build first; until then shipments run in packing-slip mode. Confirm the compliance reading in §9 with the business's accountant.
2. **Email sending domain** for auto-replies and alerts (needs SPF/DKIM on the business domain).
3. **Hosting**: a single VM with Compose, or a managed Postgres + container service? The design works for both; backups differ.
4. **Model provider** for Pydantic AI and the daily budget the business is comfortable with.

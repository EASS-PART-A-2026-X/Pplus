# EX1 Backend Implementation Plan — Phases 2–7 (step level)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Take the EX1 backend from "platform + tenant" (Phase 1) to a submitted, dockerised, CI-gated catalog / partners / documents / ledger service.

Continues `2026-11-07-ex1-backend.md`; its Global Constraints, Decisions (D1–D7), Open items (O1–O4) and Review Focus apply. Where this file and that one differ, the controller rulings in `.superpowers/sdd/2026-11-07-ex1-backend/progress.md` win, in particular:

- **No `make` locally (R1).** Every Makefile target named below must still be written (POSIX sh recipes); verification steps run the underlying `uv run …` commands. CI (Phase 6) is the first place `make` runs.
- **No git (R13).** No commits, branches, merges, tags or pushes in any step. Each phase ends with a *Done-when verification* step only. Git actions are listed in Phase 7 as user-only steps.
- **`uv.lock` is git-ignored (R8/O1).** No `--frozen` anywhere (Dockerfile, CI, Makefile). No cache key on `uv.lock`.
- **No company names, hosts or registry URLs in any repository file (R8).** Mirror/CA reach Docker builds only through the optional BuildKit secrets `ca_cert` / `uv_env` (R11).
- **Platform code lives in `app/platform/` (D1).**
- **Imports of Phase 1 types** (`Principal`, `TenantContext`, `UnitOfWork`, `Idempotency`, `AuditService`, `OutboxService`, `PydanticJSON`, `Page`, `PageParams`, `encode_cursor`, `decode_cursor`, `AppError`, `NotFound`, `Conflict`, `Unprocessable`, `BadRequest`, `seed.loader.load`, fixtures `client`, `client_factory`, `second_user_client`, `second_tenant_client`, `key()`, `app_engine`, `migrator_engine`, `uow_factory`, `seeded_tenant`, `fresh_db_url`, `empty_schema_url`, `client_nodb`) use whatever module path Phase 1 actually chose; this plan names the types.

**Already built before this plan was written — the code wins over this file:**

- **Task 2.1 (`units.py`) is done and reviewed.** Do not re-implement. Differences from D17/D18 below: `UnitNodeIn.factor_to_parent` keeps `Factor` (`gt=0`, so a 0/negative factor is `422 validation.failed`); `uom.factor_invalid` is raised for cumulative factors that overflow NUMERIC(18,6) or round to 0, and by `to_base` when the base quantity overflows; duplicate `uom_code` in a tree → `uom.cycle`; base node with a parent → `uom.base_missing`; display rounding nearest = `ROUND_HALF_EVEN` (up = CEILING, down = FLOOR). Tests that assert `uom.factor_invalid` for a submitted `factor_to_parent: 0` must instead assert `validation.failed`; Appendix C coverage for `uom.factor_invalid` uses an overflowing chain.
- **Task 3.2 (`partners/schemas.py` value types, `tax_id.py`) is done.** Task 3.3 consumes `Address`, `Contact`, `Addresses`, `Contacts`, `IlTaxId`, `CustomerKind`, `PaymentTerms` from there; email is regex-validated (no `email-validator` dependency).
- **Task 1.3 (`tenant/capabilities.py`, `rules.py`, `schemas.py`) is done**; `document_requirements` lives in `rules.py`.
- **RLS predicate** is `NULLIF(current_setting('app.tenant_id', true), '')::uuid` in every policy (Task 1.2) — copy that form in migrations 0004–0006.
- **Task 1.4 interfaces as built:** `seed.loader.load(...)` is **async** (`await load(...)`); `load_with_engine(engine, data_dir, only=...)` also exists and is what the conftest reseed uses. `key()` is a plain function imported from `tests.conftest` (not a fixture). `UowDep` commits before the response is sent (`Depends(get_uow, scope="function")`). `app/modules/registry.py` imports every `models.py` — add new model modules there. `Principal` is in `app/modules/identity/schemas.py`, `TenantContext` in `app/modules/tenant/context.py`. Re-running the seed overwrites tenant rules/capabilities (document in README).
- **Every FK between tenant tables is composite** `(tenant_id, <fk>) → parent(tenant_id, id)` (parents carry `UNIQUE (tenant_id, id)`), because PostgreSQL FK checks bypass RLS — a single-column FK lets one tenant reference another tenant's row (ruling R27, Task 2.2 review). Applies to 0004 (`item.category_id`, `item_uom.item_id`, `item_stat.item_id`) and to every FK in 0005/0006 (`document.partner_id` is service-enforced; `document_line.document_id`, `document_line.item_id`, `stock_move.*_id`, `stock_balance.*`, `location.parent_id`, etc. are composite). Each migration gets a test that a cross-tenant reference fails.

All commands run from `backend/` with uv on `PATH` (R2). "PASS"/"FAIL" means pytest's summary line.

## New decisions (D8+) — log each in `docs/specs/backlog.md` → *Deviations from design* in the task that implements it

| # | Spec is silent / ambiguous | Plan does | Why |
| --- | --- | --- | --- |
| D8 | Services need the request id for `AuditService.record` | `@dataclass(frozen=True) class Actor: principal: Principal; request_id: UUID \| None`, produced by `get_actor()` in `app/api/deps.py` (Task 2.3). Every mutating service method takes `actor: Actor`. | One parameter instead of two on ~40 service methods. |
| D9 | `GET /items` must return `on_hand/reserved/available` and filter `below_reorder_point` in Phase 2, but `item_stat` is in `0006` | `item_stat` is created by `0004_catalog`; its ORM model lives in `app/modules/ledger/models.py` from Phase 2; only the ledger writes it. `catalog/repo.py` reads it through a Core `table("item_stat", …)` stub with `LEFT JOIN … COALESCE(…, 0)`. | Lets list rows, filters and pagination be built once, in SQL. |
| D10 | §7.3 names `ledger.service.post_document` (and Appendix A makes it the only stock writer) but it calls `docs.lock`, `guards`, `planner`, `numbering` from the documents module, while `documents.service` must call the ledger | Dependency inversion: `app/modules/ledger/ports.py` defines `PostingPort` (Protocol); `DocumentService` implements it and calls `LedgerService.post_document(uow, ctx, actor, doc_id, version=…, port=…)`. Ledger imports no other module. Order of steps inside is §7.3 verbatim (Task 4.5). Direction of service imports: `documents → ledger, catalog, partners`; `catalog → ledger`; `ledger → (none)`. | Keeps the spec's function name and step order without an import cycle. |
| D11 | Reversal document details | The reversal has the **same `kind`** as the original, `source="reversal"`, `ref_document_id=original.id`, same partner, `external_ref = NULL` (otherwise the receipt duplicate-ref index would reject it), lines copied 1:1; its moves mirror the original moves (not re-planned from lines) and carry `reverses_move_id`. It takes the next number of its kind. The original stays `posted` and gets `reversed_by_document_id`. The negative-stock guard applies to the reversal. | Spec says "mirrored document"; these are the choices that keep every other invariant true. |
| D12 | Codes for state-machine violations are listed but not mapped to commands | `PATCH` non-draft → `409 document.not_draft`; `approve` non-draft → `409 document.not_draft`; `DELETE` non-draft → `409 document.immutable`; `post` posted → `409 document.already_posted`; `post` cancelled → `409 document.immutable`; `cancel` posted/cancelled → `409 document.immutable`; `reverse` non-posted → `409 document.immutable`; `reverse` already reversed → `409 document.already_reversed`. `approve` when `require_approval_before_post` is off is **allowed** (draft → approved; harmless). | One table, tested in Task 4.6. |
| D13 | `version.conflict` needs `changed_by`, but `document`/`item` have no `updated_by` | `changed_by` = `user_id` of the newest `audit_log` row for that entity (fallback `created_by`); `changed_at` = the row's `updated_at`. | Uses data already written in the same transaction. |
| D14 | Unit of `reorder_point`, `safety_stock` in the API | Base units (like every quantity column). Seed YAML states them in base units with a comment in display units. | §5 "all quantity columns in base unit". |
| D15 | Duplicate natural keys (category `slug`, uom `code`, item `sku`/`barcode`, reason `code`) have no Appendix C code | `422 validation.failed` with `errors = [{loc: ["body", "<field>"], code: "duplicate", …}]`; `MESSAGES["duplicate"]` added. | Stays inside Appendix C. |
| D16 | Unknown id referenced in a request body (`category_id`, line `item_id`) | `404 not_found`, `detail` = entity name (`"category"`, `"item"`). Exception: a document's partner of the wrong kind or missing → `422 document.partner_mismatch`. | Appendix C: `not_found` "with `entity` in `detail`". |
| D17 | `UnitNodeIn.factor_to_parent` type | Plain `Decimal \| None` (max 18 digits / 6 places, **no** `gt=0`), so `≤ 0` reaches `resolve_factors` and yields `422 uom.factor_invalid`. Duplicate codes in a tree → `UnitTreeError("validation.failed")`. A non-base node without a parent → `uom.parent_missing`; a base node with a parent → `uom.base_missing`; a base node with a factor or a non-base node without one → `uom.factor_invalid`. | Makes every Appendix C `uom.*` code reachable and distinct. |
| D18 | Rounding modes for display | `nearest` = `ROUND_HALF_UP`, `up` = `ROUND_CEILING`, `down` = `ROUND_FLOOR`; `to_base` quantises with `ROUND_HALF_EVEN` (spec). | Human-expected display; spec-exact base. |
| D19 | Search semantics for `q` | `search_text ILIKE '%' \|\| q \|\| '%'` (q escaped) **OR** `q <% search_text` (pg_trgm word similarity), ordered by `id` so cursors stay stable. | `q=75` must find substrings; trigram index serves both operators. |
| D20 | Pagination order and small lists | Cursor lists (`/items`, `/customers`, `/suppliers`) ascend by `id`; event-like lists (`/documents`, `/moves`, `/items/{id}/moves`, `/audit`) descend by `id`. Reference lists (`/categories`, `/uoms`, `/locations`, `/adjustment-reasons`, `/admin/ledger/checks`) return `Page` with all rows and `next_cursor: null`. | Small lists need no cursor; newest-first for histories. |
| D21 | Seed file layout and `only=` sections | `data/tenant.yaml` (tenant, user), `data/items.yaml` (`uoms`, `categories`, `items`, `opening`), `data/partners.yaml` (`customers`, `suppliers`). Sections: `tenant`, `uoms`, `categories`, `items`, `partners`, `opening`. The per-test reseed uses `only={"tenant", "uoms"}` (tenant service also creates locations and adjustment reasons). The opening adjustment has `source="seed"`; re-seed skips it if a `source="seed"` document exists. | §8.1 reseeds "tenant + admin user + locations + base uoms". |
| D22 | Default locations / adjustment reasons for tenants created before their migration | `0005` and `0006` backfill per existing tenant; inside the migration `ALTER TABLE … NO FORCE ROW LEVEL SECURITY` on the touched tables, insert, then `FORCE` again (all in the migration transaction). Hebrew default names come from `app/platform/messages.py` (`DEFAULT_LOCATIONS`, `DEFAULT_ADJUSTMENT_REASONS`). | Under `FORCE` RLS the owner cannot read `tenant` without a bound tenant. |
| D23 | Where the Hebrew message of a problem appears | Every problem body gains the extension member `message_he` (= `MESSAGES[code][0]`); `title` stays English (Task 5.1). | §5 Done-when: "shape + Hebrew message" needs a top-level Hebrew field; RFC 9457 allows extensions. |
| D24 | `make seed` against compose vs local | `make seed` runs the compose `seed` service (grader path, §9.4); `make seed-local` runs `uv run python -m app.seed` (Phase 1's recipe moves there). | §9.4 runs `make seed` right after `make up`. |
| D25 | `item.updated` emission points | Emitted on item `PATCH`, `PUT /units`, `publish`, `unpublish`; payload `ItemUpdated(item_id, fields)`. `unpublish` sets `published_at = NULL`. | Downstream consumer (EX3 spec-sheet render) needs every content change. |
| D26 | ADR list in §4.6 includes "RLS-per-transaction" but no phase writes it | ADR `0006-rls-per-transaction.md` in Task 6.4. | Completes §4.6. |

---

## Phase 2 — Catalog

### Task 2.1: `units.py` pure functions

**Files:**
- Create: `backend/app/modules/catalog/__init__.py`, `backend/app/modules/catalog/units.py`, `backend/app/modules/catalog/schemas.py` (unit-node schemas only in this task)
- Test: `backend/tests/unit/test_units.py`

**Interfaces:**
- Consumes: `Factor`, `QtyNonNeg` (`app/platform/types.py`), `AppError`.
- Produces:
  - `UomCode = Annotated[str, Field(pattern=r"^[a-z_]{1,16}$")]` (in `app/platform/types.py`).
  - `Rounding = Literal["nearest", "up", "down"]`.
  - `class UnitNodeIn(BaseModel, extra="forbid")`: `uom_code: UomCode`, `parent_uom_code: UomCode | None = None`, `factor_to_parent: Annotated[Decimal, Field(max_digits=18, decimal_places=6)] | None = None` (D17), `rounding: Rounding = "nearest"`.
  - `class UnitNodeOut(BaseModel)` (`*Out` config): `uom_code`, `parent_uom_code`, `factor_to_parent`, `factor_to_base: Decimal`, `rounding`, `sort: int`.
  - `class UnitTreeError(Unprocessable)`: `UnitTreeError(code: str, detail: str)`.
  - `resolve_factors(nodes: list[UnitNodeIn], base: str) -> dict[str, Decimal]` (§7.1, codes per D17).
  - `to_base(qty: Decimal, factor_to_base: Decimal) -> Decimal` — product quantised to `Decimal("0.000001")` with `ROUND_HALF_EVEN` inside `localcontext(prec=38)`.
  - `to_display(qty_base: Decimal, factor_to_base: Decimal, precision: int, rounding: Rounding) -> Decimal` — quotient quantised to `Decimal(1).scaleb(-precision)` with the D18 mode.

- [ ] **Step 1: Write the failing tests**

```python
# tests/unit/test_units.py
N = UnitNodeIn
D = Decimal
HIER = [
    N(uom_code="unit"),
    N(uom_code="roll", parent_uom_code="unit", factor_to_parent=D("25")),
    N(uom_code="carton", parent_uom_code="roll", factor_to_parent=D("10")),
    N(uom_code="pallet", parent_uom_code="carton", factor_to_parent=D("48")),
]

def test_three_level_hierarchy_factors():
    assert resolve_factors(HIER, "unit") == {"unit": D("1"), "roll": D("25"), "carton": D("250"), "pallet": D("12000")}

def test_node_order_does_not_matter():
    assert resolve_factors(list(reversed(HIER)), "unit")["pallet"] == D("12000")

def test_fractional_factors_stay_exact():
    nodes = [N(uom_code="unit"), N(uom_code="pack", parent_uom_code="unit", factor_to_parent=D("2.5")),
             N(uom_code="box", parent_uom_code="pack", factor_to_parent=D("0.4"))]
    assert resolve_factors(nodes, "unit")["box"] == D("1")

@pytest.mark.parametrize(("nodes", "code"), [
    ([], "uom.base_missing"),
    ([N(uom_code="unit", parent_uom_code="roll", factor_to_parent=D("1")),
      N(uom_code="roll", parent_uom_code="unit", factor_to_parent=D("2"))], "uom.base_missing"),
    ([N(uom_code="unit"), N(uom_code="roll", parent_uom_code="carton", factor_to_parent=D("2")),
      N(uom_code="carton", parent_uom_code="roll", factor_to_parent=D("3"))], "uom.cycle"),
    ([N(uom_code="unit"), N(uom_code="carton", parent_uom_code="box", factor_to_parent=D("10"))], "uom.parent_missing"),
    ([N(uom_code="unit"), N(uom_code="box")], "uom.parent_missing"),
    ([N(uom_code="unit"), N(uom_code="roll", parent_uom_code="unit", factor_to_parent=D("0"))], "uom.factor_invalid"),
    ([N(uom_code="unit"), N(uom_code="roll", parent_uom_code="unit", factor_to_parent=D("-1"))], "uom.factor_invalid"),
    ([N(uom_code="unit"), N(uom_code="roll", parent_uom_code="unit")], "uom.factor_invalid"),
    ([N(uom_code="unit", factor_to_parent=D("2"))], "uom.factor_invalid"),
    ([N(uom_code="unit"), N(uom_code="roll", parent_uom_code="unit", factor_to_parent=D("25")),
      N(uom_code="roll", parent_uom_code="unit", factor_to_parent=D("30"))], "validation.failed"),
])
def test_tree_errors(nodes, code):
    with pytest.raises(UnitTreeError) as e:
        resolve_factors(nodes, "unit")
    assert e.value.code == code

def test_to_base_decimal_exactness():
    assert to_base(D("0.1") + D("0.2"), D("3")) == D("0.900000")
    assert to_base(D("1.5"), D("12000")) == D("18000")

def test_to_base_half_even_at_sixth_place():
    assert to_base(D("0.0000005"), D("1")) == D("0.000000")
    assert to_base(D("0.0000015"), D("1")) == D("0.000002")

@pytest.mark.parametrize(("qty_base", "factor", "precision", "rounding", "expected"), [
    (D("5000"), D("250"), 0, "nearest", D("20")),
    (D("5100"), D("250"), 0, "nearest", D("20")),
    (D("5125"), D("250"), 0, "nearest", D("21")),      # 20.5 → HALF_UP (D18)
    (D("5100"), D("250"), 0, "up", D("21")),
    (D("5100"), D("250"), 0, "down", D("20")),
    (D("5125"), D("250"), 1, "nearest", D("20.5")),
    (D("-250"), D("250"), 0, "nearest", D("-1")),
])
def test_to_display(qty_base, factor, precision, rounding, expected):
    assert to_display(qty_base, factor, precision, rounding) == expected

def test_unit_node_rejects_bad_code():
    with pytest.raises(ValidationError):
        UnitNodeIn(uom_code="Carton")
```

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_units.py -v` → FAIL (`ModuleNotFoundError: app.modules.catalog.units`).
- [ ] **Step 3: Implement.** `resolve_factors`: (1) duplicate codes → `validation.failed`; (2) locate the node with `uom_code == base`; absent or with a parent → `uom.base_missing`; with a factor → `uom.factor_invalid`; (3) every other node: no parent → `uom.parent_missing`; factor `None` or `≤ 0` → `uom.factor_invalid`; parent not in the set → `uom.parent_missing`; (4) iterative DFS from the base over a `children` map; nodes never reached after the walk → `uom.cycle`. Factor of a child = parent's `factor_to_base × factor_to_parent` (exact, no quantise — inputs have ≤ 6 places; result quantised to 6 places only when stored).
- [ ] **Step 4: Run** the same command → PASS.

### Task 2.2: Migration `0004_catalog` and models

**Files:**
- Create: `backend/alembic/versions/0004_catalog.py`
- Create: `backend/app/modules/catalog/models.py`, `backend/app/modules/ledger/__init__.py`, `backend/app/modules/ledger/models.py` (`ItemStat` only, D9)
- Modify: `backend/alembic/env.py` (import the new model modules), `backend/tests/conftest.py` (add the four tables to the truncation list)
- Test: `backend/tests/integration/test_catalog_schema.py`

**Interfaces:**
- Consumes: `Base`, `TenantMixin`, `TimestampMixin`, `VersionMixin`, `IdMixin`, `PydanticJSON`; `set_updated_at()` trigger function from `0003`.
- Produces (columns exactly per spec §5.2):
  - `category`: `id`, `tenant_id`, `slug text NN`, `name_he text NN`, `name_en text`, `sort int NN default 0`, `photo_file_id uuid`, `created_at`, `updated_at`, `created_by uuid`. Unique `(tenant_id, slug)`.
  - `uom`: `id`, `tenant_id`, `code text NN CHECK (code ~ '^[a-z_]{1,16}$')`, `name_he NN`, `name_en`, `precision smallint NN default 0 CHECK (precision BETWEEN 0 AND 6)`, `is_weight bool NN default false`, timestamps. Unique `(tenant_id, code)` (target of composite FKs).
  - `item`: all §5.2 columns; `spec jsonb NN default '{}'`, `price_tiers jsonb NN default '[]'`, `sector_tags text[] NN default '{}'`, `reorder_policy text NN default 'manual' CHECK (reorder_policy IN ('manual','computed'))`, `version int NN default 1`. FKs: `category_id → category(id) ON DELETE RESTRICT`; `(tenant_id, base_uom_code)` and `(tenant_id, display_uom_code) → uom(tenant_id, code) ON DELETE RESTRICT`. Unique indexes: `item_sku_ci_uq (tenant_id, lower(sku))`; `item_barcode_uq (tenant_id, barcode) WHERE barcode IS NOT NULL`. `search_text text` + trigger `item_search_text` (BEFORE INSERT OR UPDATE) setting it to `name_he || ' ' || coalesce(name_en,'') || ' ' || sku || ' ' || coalesce(barcode,'') || ' ' || coalesce(array_to_string(ARRAY(SELECT jsonb_array_elements_text(coalesce(NEW.spec->'search_aliases_he','[]'::jsonb))), ' '), '')`; index `item_search_trgm` `USING gin (search_text gin_trgm_ops)`.
  - `item_uom`: `id`, `tenant_id`, `item_id NN → item(id) ON DELETE CASCADE`, `uom_code NN`, `parent_uom_code`, `factor_to_parent numeric(18,6)`, `factor_to_base numeric(18,6) NN`, `rounding text NN default 'nearest' CHECK (rounding IN ('nearest','up','down'))`, `sort int NN`, timestamps. FK `(tenant_id, uom_code) → uom(tenant_id, code) RESTRICT`. Unique `(item_id, uom_code)`; partial unique `item_uom_one_base (item_id) WHERE parent_uom_code IS NULL`.
  - `item_stat` (D9): `tenant_id`, `item_id → item(id) ON DELETE CASCADE`, `on_hand numeric(18,6) NN default 0`, `reserved NN default 0`, `available NN default 0`, `low_since timestamptz`, `last_move_at timestamptz`, `updated_at NN`; PK `(tenant_id, item_id)`.
  - All five: `ENABLE` + `FORCE ROW LEVEL SECURITY`, policy `tenant_isolation`; `updated_at` trigger on the four with `updated_at` maintained by SQLAlchemy too.
  - ORM: `Category`, `Uom`, `Item` (`spec: Mapped[ItemSpec]` via `PydanticJSON(ItemSpec)`, `price_tiers: Mapped[list[PriceTier]]` via `PydanticJSON(TypeAdapter(list[PriceTier]))`), `ItemUom`, `ItemStat`. `ItemSpec`/`PriceTier` are defined in this task in `catalog/schemas.py` (fields in Task 2.4).

- [ ] **Step 1: Write the failing tests**

```python
# tests/integration/test_catalog_schema.py
CATALOG = ("category", "uom", "item", "item_uom", "item_stat")

async def test_catalog_tables_force_rls(migrator_engine):
    rows = await fetch(migrator_engine, "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class "
                                        "WHERE relname = ANY(:t)", t=list(CATALOG))
    assert len(rows) == 5 and all(r.relrowsecurity and r.relforcerowsecurity for r in rows)

async def test_search_text_maintained_by_trigger(uow_factory, seeded_tenant):
    async with uow_factory(seeded_tenant) as uow:
        item_id = await insert_min_item(uow, sku="BAG-1", name_he="שקית 75", barcode="7290000000011",
                                        spec={"search_aliases_he": ["שקית לפח"]})
        txt = (await uow.session.execute(text("SELECT search_text FROM item WHERE id = :i"), {"i": item_id})).scalar_one()
    assert txt == "שקית 75  BAG-1 7290000000011 שקית לפח"

async def test_sku_unique_case_insensitive(uow_factory, seeded_tenant):
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant) as uow:
            await insert_min_item(uow, sku="abc-1"); await insert_min_item(uow, sku="ABC-1")

async def test_only_one_base_row_per_item(uow_factory, seeded_tenant):
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant) as uow:
            item_id = await insert_min_item(uow, sku="X-1")              # helper inserts the base row "unit"
            await insert_item_uom(uow, item_id, uom_code="roll", parent=None, factor_to_base=Decimal("25"))
```

`insert_min_item` / `insert_item_uom` are test helpers in `tests/integration/sql_helpers.py` (raw SQL through `uow.session`; they create a category on first use; base uoms `unit, roll, carton, pallet, kg` exist from the reseed once Task 2.8 adds them — until then the helper inserts `unit`/`roll` itself).

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_catalog_schema.py tests/integration/test_migrations.py -v` → FAIL (relations missing).
- [ ] **Step 3: Implement** the revision by hand (`op.create_table` + `op.execute` for RLS, triggers, partial/functional indexes); `downgrade` drops triggers, the trigger function `item_search_text_fn`, then tables in reverse FK order.
- [ ] **Step 4: Run** the same command → PASS (`test_upgrade_downgrade_upgrade` now covers `0004`).

### Task 2.3: Categories and UoMs CRUD (+ test helpers, `Actor`)

**Files:**
- Create: `backend/app/modules/catalog/repo.py`, `backend/app/modules/catalog/service.py`, `backend/app/api/v1/catalog.py`
- Modify: `backend/app/api/deps.py` (`Actor`, `get_actor`), `backend/app/api/v1/router.py`, `backend/app/platform/messages.py` (`"duplicate"`), `backend/app/modules/audit/…` (no change; `AuditEntity` already has `category`, `uom`)
- Create: `backend/tests/helpers.py`, `backend/tests/factories.py`
- Test: `backend/tests/integration/test_categories_uoms.py`

**Interfaces:**
- Consumes: `UnitOfWork`, `Idempotency.respond`, `AuditService.record`, `diff`, `NotFound`, `Conflict`, `Unprocessable`.
- Produces:
  - `Actor` / `get_actor(principal, request) -> Actor` (D8).
  - Schemas: `CategoryIn {slug: Annotated[str, Field(pattern=r"^[a-z0-9-]{1,64}$")], name_he: str (1–200), name_en: str | None, sort: int = 0}`; `CategoryPatch` (every `CategoryIn` field optional, `slug` included with the same pattern); `CategoryOut {id, slug, name_he, name_en, sort, created_at, updated_at}`. `UomIn {code: UomCode, name_he, name_en: str | None, precision: int = Field(0, ge=0, le=6), is_weight: bool = False}`; `UomPatch {name_he?, name_en?, precision?, is_weight?}` (no `code`); `UomOut {code, name_he, name_en, precision, is_weight}`.
  - `CategoryService.list(uow) -> Page[CategoryOut]` (sorted `sort, name_he`, D20), `get(uow, id) -> CategoryOut`, `create(uow, actor, data) -> CategoryOut`, `patch(uow, actor, id, data) -> CategoryOut`, `delete(uow, actor, id) -> None`. `UomService` same shape keyed by `code: str`.
  - Mapping helper `app/platform/db_errors.py`: `fk_violation(e: IntegrityError) -> bool` (SQLSTATE `23503`), `unique_violation(e) -> str | None` (`23505`, returns constraint name). Services map: FK on delete → `Conflict("category.in_use")` / `Conflict("uom.in_use")`; unique → `Unprocessable("validation.failed", errors=[{loc: ["body", field], code: "duplicate", …}])` (D15). Deletes/inserts run `await uow.session.flush()` inside `try` so the error surfaces in the service.
  - Routes: `GET /categories`, `POST 🔑 /categories` (`201`, `Location: /api/v1/categories/{id}`), `GET/PATCH 🔑/DELETE /categories/{id}`; `GET /uoms`, `POST 🔑 /uoms` (`Location: /api/v1/uoms/{code}`), `GET/PATCH 🔑/DELETE /uoms/{code}`. Audit: entity `category`/`uom`, actions `create|update|delete`.
  - `tests/helpers.py`: `assert_problem(r: httpx.Response, status: int, code: str) -> dict[str, Any]` (status, `application/problem+json`, the 7 keys, `body["code"] == code`; Task 5.1 extends it); `fetch(engine, sql, **params)`.
  - `tests/factories.py`: `make_category(client, **over) -> CategoryOut`, `make_uom(client, **over) -> UomOut` (later tasks add more builders here).

- [ ] **Step 1: Write the failing tests** (spec §8.3 test 1, catalog part a/b)

```python
# tests/integration/test_categories_uoms.py
async def test_crud_categories(client):
    r = await client.post("/api/v1/categories", json={"slug": "trash-bags", "name_he": "שקיות אשפה", "sort": 1}, headers=key())
    assert r.status_code == 201
    cid = r.json()["id"]
    assert r.headers["Location"] == f"/api/v1/categories/{cid}"
    assert (await client.get(f"/api/v1/categories/{cid}")).json()["name_he"] == "שקיות אשפה"
    r = await client.patch(f"/api/v1/categories/{cid}", json={"name_en": "Trash bags"}, headers=key())
    assert r.status_code == 200 and r.json()["name_en"] == "Trash bags"
    assert (await client.delete(f"/api/v1/categories/{cid}")).status_code == 204
    assert_problem(await client.get(f"/api/v1/categories/{cid}"), 404, "not_found")
    r = await client.post("/api/v1/categories", json={"slug": "Bad Slug!", "name_he": "x"}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "slug"]

async def test_crud_uoms(client):
    r = await client.post("/api/v1/uoms", json={"code": "box", "name_he": "קופסה", "precision": 0}, headers=key())
    assert r.status_code == 201 and r.headers["Location"] == "/api/v1/uoms/box"
    r = await client.patch("/api/v1/uoms/box", json={"precision": 2}, headers=key())
    assert r.json()["precision"] == 2
    assert (await client.delete("/api/v1/uoms/box")).status_code == 204
    assert_problem(await client.get("/api/v1/uoms/box"), 404, "not_found")
    r = await client.post("/api/v1/uoms", json={"code": "Box", "name_he": "x"}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "code"]

async def test_categories_sorted_by_sort_then_name(client):
    await make_category(client, slug="b", name_he="ב", sort=2); await make_category(client, slug="a", name_he="א", sort=1)
    assert [c["slug"] for c in (await client.get("/api/v1/categories")).json()["items"]] == ["a", "b"]

async def test_duplicate_slug_is_422_duplicate(client):
    await make_category(client, slug="dup")
    r = await client.post("/api/v1/categories", json={"slug": "dup", "name_he": "x"}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0] == {**ANY_MESSAGES, "loc": ["body", "slug"], "code": "duplicate"}

async def test_patch_code_on_uom_is_rejected(client):
    r = await client.patch("/api/v1/uoms/unit", json={"code": "piece"}, headers=key())
    assert_problem(r, 422, "validation.failed")

async def test_invalid_uuid_in_path_is_400(client):
    assert_problem(await client.get("/api/v1/categories/not-a-uuid"), 400, "request.malformed")

async def test_category_create_requires_key(client):
    assert_problem(await client.post("/api/v1/categories", json={"slug": "k", "name_he": "k"}), 428, "idempotency.required")

async def test_category_changes_are_audited(client):   # audit rows read as migrator
    c = await make_category(client, slug="aud")
    await client.patch(f"/api/v1/categories/{c.id}", json={"sort": 5}, headers=key())
    assert await audit_actions("category", c.id) == ["create", "update"]
```

`ANY_MESSAGES` = `{"message_he": ANY, "message_en": ANY}` (`unittest.mock.ANY`). `audit_actions(entity, id)` lives in `tests/helpers.py` (migrator query ordered by `at`).

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_categories_uoms.py -v` → FAIL (404 on routes).
- [ ] **Step 3: Implement.** Router functions are three lines each (parse → service → `idem.respond`/schema). Delete is not keyed (D7).
- [ ] **Step 4: Run** → PASS.

### Task 2.4: Items CRUD (`ItemSpec`, `price_tiers`, audit, in-use)

**Files:**
- Modify: `backend/app/modules/catalog/schemas.py`, `repo.py`, `service.py`, `backend/app/api/v1/catalog.py`
- Test: `backend/tests/unit/test_catalog_schemas.py`, `backend/tests/integration/test_items_crud.py`

**Interfaces:**
- Consumes: `resolve_factors`, `to_display` (2.1), `Actor`, D13 helper `AuditService.last_change(uow, entity, entity_id) -> tuple[UUID | None, datetime | None]` (add to audit service here).
- Produces:
  - `class ItemSpec(BaseModel, extra="forbid")`: `size_w_cm, size_h_cm, micron, volume_l, recycled_pct, net_weight_g, weight_tolerance_pct: Decimal | None`; `units_per_roll, rolls_per_carton, cartons_per_pallet: int | None`; `material, color: str | None`; `compatible_bins_he, search_aliases_he, standards: list[str] = []`.
  - `class PriceTier(BaseModel, extra="forbid")`: `min_qty: Qty`, `uom: UomCode`, `price_from: Money`, `price_to: Money | None = None`; validator `price_to is None or price_to >= price_from`.
  - `ItemIn {sku: str (1–64, pattern ^[A-Za-z0-9._-]+$), name_he, name_en?, category_id: UUID, base_uom_code: UomCode, display_uom_code: UomCode, barcode: str | None (pattern ^[0-9]{8,14}$), spec: ItemSpec = ItemSpec(), reorder_point: QtyNonNeg, safety_stock: QtyNonNeg = 0, lead_time_days: int = Field(0, ge=0), reorder_policy: Literal["manual","computed"] = "manual", is_active: bool = True, price_tiers: list[PriceTier] = [], sector_tags: list[str] = [], tracks_lots: bool = False, units: list[UnitNodeIn] | None = None}`; model validator: `display_uom_code != base_uom_code and units is None` → error at loc `units`.
  - `ItemPatch {version: int, …every ItemIn field optional except base_uom_code and units}`.
  - `ItemStatOut {on_hand, reserved, available, on_hand_display, reserved_display, available_display: Decimal, display_uom_code: str, low_since: datetime | None}`.
  - `ItemSummaryOut` (all scalar `ItemIn` fields + `id, is_published, published_at, version, created_at, updated_at, stat: ItemStatOut`); `ItemOut(ItemSummaryOut)` adds `units: list[UnitNodeOut]`.
  - `ItemService.create(uow, actor, data: ItemIn) -> ItemOut` (category exists else `NotFound("category")`, D16; every unit code exists in `uom` else `Unprocessable("validation.failed")` with `errors[].code = "unknown"`; `display_uom_code` must be a node → `Unprocessable("uom.not_defined_for_item")`; with `units is None` creates the single base row), `get(uow, id) -> ItemOut`, `patch(uow, actor, id, data: ItemPatch) -> ItemOut` (version check → `Conflict("version.conflict", extra={current_version, changed_by, changed_at})`, D13; bumps `version`; audit `update` with `diff`; emits `ItemUpdated`, D25), `delete(uow, actor, id) -> None` (FK `23503` → `Conflict("item.in_use", detail="set is_active=false")`).
  - Repo: `get_item_row(session, id) -> Row` joining `item_stat` (Core stub, D9) and the display `item_uom` + `uom.precision` for display conversion.
  - Routes: `POST 🔑 /items` (`201`, `Location: /api/v1/items/{id}`), `GET /items/{id}`, `PATCH 🔑 /items/{id}`, `DELETE /items/{id}`.
  - `tests/factories.py`: `HIER_CARTON` (unit → roll 25 → carton 10), `make_item(client, *, sku=None, display="carton", units=HIER_CARTON, reorder_point="0", **over) -> ItemOut` (category auto-created once per test).

- [ ] **Step 1: Write the failing tests**

```python
# tests/unit/test_catalog_schemas.py
def test_item_spec_forbids_extra():
    with pytest.raises(ValidationError): ItemSpec(weight=1)
def test_item_spec_decimal_from_string(): assert ItemSpec(micron="28").micron == Decimal("28")
def test_price_tier_to_below_from_rejected():
    with pytest.raises(ValidationError): PriceTier(min_qty="1", uom="carton", price_from="10.00", price_to="9.99")
def test_item_in_requires_units_when_display_differs():
    with pytest.raises(ValidationError): ItemIn(sku="A", name_he="א", category_id=uuid7(), base_uom_code="unit",
                                               display_uom_code="carton", reorder_point="0")

# tests/integration/test_items_crud.py
ITEM = lambda cid: {
    "sku": "BAG-75x90-28-LD", "name_he": "שקית אשפה 75×90 28 מיקרון", "category_id": str(cid),
    "base_uom_code": "unit", "display_uom_code": "carton", "reorder_point": "5000",
    "units": [{"uom_code": "unit"}, {"uom_code": "roll", "parent_uom_code": "unit", "factor_to_parent": "25"},
              {"uom_code": "carton", "parent_uom_code": "roll", "factor_to_parent": "10"}],
    "spec": {"size_w_cm": "75", "size_h_cm": "90", "micron": "28", "material": "LD", "color": "black"},
}

async def test_crud_items(client):
    cat = await make_category(client)
    r = await client.post("/api/v1/items", json=ITEM(cat.id), headers=key())
    assert r.status_code == 201
    item = r.json(); iid = item["id"]
    assert r.headers["Location"] == f"/api/v1/items/{iid}"
    assert item["version"] == 1 and item["spec"]["micron"] == "28"
    assert {u["uom_code"]: u["factor_to_base"] for u in item["units"]} == {"unit": "1", "roll": "25", "carton": "250"}
    assert item["stat"] == {"on_hand": "0", "reserved": "0", "available": "0", "on_hand_display": "0",
                            "reserved_display": "0", "available_display": "0", "display_uom_code": "carton", "low_since": None}
    r = await client.patch(f"/api/v1/items/{iid}", json={"version": 1, "name_en": "Trash bag 75x90"}, headers=key())
    assert r.status_code == 200 and r.json()["version"] == 2
    assert await audit_diff("item", iid, "update") == {"name_en": {"from": None, "to": "Trash bag 75x90"}}
    assert (await client.delete(f"/api/v1/items/{iid}")).status_code == 204
    assert_problem(await client.get(f"/api/v1/items/{iid}"), 404, "not_found")
    r = await client.post("/api/v1/items", json={**ITEM(cat.id), "reorder_point": "-1"}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "reorder_point"]

async def test_patch_item_stale_version_is_409(client):
    item = await make_item(client)
    await client.patch(f"/api/v1/items/{item.id}", json={"version": 1, "name_en": "a"}, headers=key())
    r = await client.patch(f"/api/v1/items/{item.id}", json={"version": 1, "name_en": "b"}, headers=key())
    body = assert_problem(r, 409, "version.conflict")
    assert body["current_version"] == 2 and body["changed_by"] == str(ADMIN_ID) and body["changed_at"]

async def test_unknown_category_is_404(client):
    assert_problem(await client.post("/api/v1/items", json=ITEM(uuid7()), headers=key()), 404, "not_found")

async def test_display_unit_not_in_units_is_422(client):
    cat = await make_category(client)
    body = {**ITEM(cat.id), "display_uom_code": "pallet"}
    assert_problem(await client.post("/api/v1/items", json=body, headers=key()), 422, "uom.not_defined_for_item")

async def test_duplicate_barcode_is_422_duplicate(client):
    await make_item(client, sku="A-1", barcode="7290000000011")
    r = await client.post("/api/v1/items", json={**ITEM((await make_category(client, slug="c2")).id), "sku": "A-2",
                                                  "barcode": "7290000000011"}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["code"] == "duplicate"

async def test_sku_change_allowed_without_moves(client):
    item = await make_item(client, sku="OLD-1")
    r = await client.patch(f"/api/v1/items/{item.id}", json={"version": 1, "sku": "NEW-1"}, headers=key())
    assert r.status_code == 200 and r.json()["sku"] == "NEW-1"

async def test_delete_category_in_use_is_409(client):
    item = await make_item(client)
    assert_problem(await client.delete(f"/api/v1/categories/{item.category_id}"), 409, "category.in_use")

async def test_delete_uom_in_use_is_409(client):
    await make_item(client)                                     # references unit, roll, carton
    assert_problem(await client.delete("/api/v1/uoms/roll"), 409, "uom.in_use")

async def test_item_patch_emits_item_updated(client):
    item = await make_item(client)
    await client.patch(f"/api/v1/items/{item.id}", json={"version": 1, "is_active": False}, headers=key())
    assert await outbox_payloads("item.updated") == [{"item_id": str(item.id), "fields": ["is_active"]}]
```

`ADMIN_ID`, `audit_diff`, `outbox_payloads` are helpers in `tests/helpers.py` (`ADMIN_ID` resolved from the seeded user by email).

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_catalog_schemas.py tests/integration/test_items_crud.py -v` → FAIL.
- [ ] **Step 3: Implement.** `sku_locked` is not checked yet (no moves table); Task 4.7 adds it.
- [ ] **Step 4: Run** → PASS.

### Task 2.5: `GET/PUT /items/{id}/units`

**Files:**
- Modify: `backend/app/modules/catalog/schemas.py`, `service.py`, `repo.py`, `backend/app/api/v1/catalog.py`
- Test: `backend/tests/integration/test_item_units.py`

**Interfaces:**
- Produces:
  - `UnitsPut {version: int, units: list[UnitNodeIn] (min_length=1)}`.
  - `ItemService.get_units(uow, item_id) -> list[UnitNodeOut]` (ordered by `sort`), `put_units(uow, actor, item_id, data: UnitsPut) -> list[UnitNodeOut]`: version check (D13); `resolve_factors(data.units, item.base_uom_code)`; display unit must remain a node (`uom.not_defined_for_item`); delete all `item_uom` rows of the item then insert new ones (`sort` = input index) in the same UoW; `version += 1`; audit `update` with diff `{"units": {from: [...], to: [...]}}`; `ItemUpdated(fields=["units"])`. Never touches `document_line`/`stock_move` (proved by test 8 in Task 4.7).
  - Routes: `GET /items/{id}/units`, `PUT 🔑 /items/{id}/units` → `200 list[UnitNodeOut]`.
  - `factors_for(uow, pairs: Iterable[tuple[UUID, str]]) -> dict[tuple[UUID, str], Decimal]` on `ItemService` (raises `Unprocessable("uom.not_defined_for_item")` naming the first missing pair; consumed by Phase 4) and `uom_info(uow, codes) -> dict[str, UomInfo]` (`UomInfo(precision: int, is_weight: bool)`).

- [ ] **Step 1: Write the failing tests**

```python
PALLET = HIER_CARTON + [{"uom_code": "pallet", "parent_uom_code": "carton", "factor_to_parent": "48"}]

async def test_put_units_recomputes_factor_to_base(client):
    item = await make_item(client)
    r = await client.put(f"/api/v1/items/{item.id}/units", json={"version": 1, "units": PALLET}, headers=key())
    assert r.status_code == 200
    got = {u["uom_code"]: u["factor_to_base"] for u in (await client.get(f"/api/v1/items/{item.id}/units")).json()}
    assert got == {"unit": "1", "roll": "25", "carton": "250", "pallet": "12000"}
    assert (await client.get(f"/api/v1/items/{item.id}")).json()["version"] == 2

@pytest.mark.parametrize(("units", "code"), [
    ([{"uom_code": "unit"}, {"uom_code": "roll", "parent_uom_code": "carton", "factor_to_parent": "2"},
      {"uom_code": "carton", "parent_uom_code": "roll", "factor_to_parent": "3"}], "uom.cycle"),
    ([{"uom_code": "unit"}, {"uom_code": "carton", "parent_uom_code": "pallet", "factor_to_parent": "10"}], "uom.parent_missing"),
    ([{"uom_code": "roll", "parent_uom_code": "carton", "factor_to_parent": "1"}], "uom.base_missing"),
    ([{"uom_code": "unit"}, {"uom_code": "roll", "parent_uom_code": "unit", "factor_to_parent": "0"}], "uom.factor_invalid"),
])
async def test_put_units_tree_errors(client, units, code):
    item = await make_item(client, display="unit", units=None)
    r = await client.put(f"/api/v1/items/{item.id}/units", json={"version": 1, "units": units}, headers=key())
    assert_problem(r, 422, code)

async def test_put_units_must_keep_display_unit(client):
    item = await make_item(client)                               # display carton
    r = await client.put(f"/api/v1/items/{item.id}/units", json={"version": 1, "units": [{"uom_code": "unit"}]}, headers=key())
    assert_problem(r, 422, "uom.not_defined_for_item")

async def test_put_units_stale_version_is_409(client):
    item = await make_item(client)
    await client.put(f"/api/v1/items/{item.id}/units", json={"version": 1, "units": PALLET}, headers=key())
    r = await client.put(f"/api/v1/items/{item.id}/units", json={"version": 1, "units": PALLET}, headers=key())
    assert assert_problem(r, 409, "version.conflict")["current_version"] == 2
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_item_units.py -v` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.

### Task 2.6: Items list — search, filters, cursor pagination, `X-Total-Count`

**Files:**
- Modify: `backend/app/platform/pagination.py` (add helper), `backend/app/modules/catalog/repo.py`, `service.py`, `schemas.py`, `backend/app/api/v1/catalog.py`
- Test: `backend/tests/integration/test_items_list.py`

**Interfaces:**
- Consumes: `PageParams`, `Page`, `encode_cursor`, `decode_cursor`.
- Produces:
  - `apply_cursor(stmt: Select[Any], id_col: ColumnElement[UUID], params: PageParams, *, descending: bool = False) -> Select[Any]` (adds `WHERE id > :c` / `< :c`, `ORDER BY id`, `LIMIT limit + 1`) and `page_from_rows(rows: list[T], limit: int, id_of: Callable[[T], UUID]) -> Page[T]` (`next_cursor` = encoded id of the last returned row when `limit + 1` rows came back).
  - `ItemFilters(BaseModel)`: `q: str | None = Field(None, min_length=1, max_length=100)`, `barcode: str | None`, `category_id: UUID | None`, `is_active: bool | None`, `is_published: bool | None`, `below_reorder_point: bool | None`; route takes `Annotated[ItemFilters, Query()]` and `Annotated[PageParams, Query()]`.
  - `ItemService.list(uow, filters, page) -> tuple[Page[ItemSummaryOut], int]` (the int is the total for `X-Total-Count`, same filters, no cursor). `below_reorder_point=true` ⇔ `COALESCE(item_stat.available, 0) < item.reorder_point`. `q` per D19 (escape `\`, `%`, `_`; `ESCAPE '\'`). `barcode` exact (returns ≤ 1 row by the unique index).
  - Route `GET /items` → `Page[ItemSummaryOut]` with header `X-Total-Count`.

- [ ] **Step 1: Write the failing tests**

```python
async def test_items_cursor_walks_all_rows_once(client):                       # spec test 17
    ids = {(await make_item(client, sku=f"P-{i}")).id for i in range(5)}
    seen, sizes, cursor = [], [], None
    while True:
        r = await client.get("/api/v1/items", params={"limit": 2, **({"cursor": cursor} if cursor else {})})
        assert r.headers["X-Total-Count"] == "5"
        page = r.json(); sizes.append(len(page["items"])); seen += [UUID(i["id"]) for i in page["items"]]
        cursor = page["next_cursor"]
        if cursor is None: break
    assert sizes == [2, 2, 1] and len(seen) == 5 and set(seen) == ids

async def test_limit_over_200_is_422(client):
    assert_problem(await client.get("/api/v1/items", params={"limit": 201}), 422, "validation.failed")

async def test_barcode_filter_is_exact(client):
    await make_item(client, sku="B-1", barcode="7290000000011"); await make_item(client, sku="B-2", barcode="7290000000012")
    items = (await client.get("/api/v1/items", params={"barcode": "7290000000011"})).json()["items"]
    assert [i["sku"] for i in items] == ["B-1"]

async def test_q_matches_sku_substring(client):
    await make_item(client, sku="BAG-75x90-28-LD"); await make_item(client, sku="BAG-50x60-20-LD")
    assert [i["sku"] for i in (await client.get("/api/v1/items", params={"q": "75x90"})).json()["items"]] == ["BAG-75x90-28-LD"]

async def test_hebrew_names_roundtrip_and_search(client):                     # Review Focus 5
    name = "שקית ק״ג יח׳ – בדיקה"
    item = await make_item(client, sku="HE-1", name_he=name)
    assert (await client.get(f"/api/v1/items/{item.id}")).json()["name_he"] == name
    assert [i["sku"] for i in (await client.get("/api/v1/items", params={"q": "ק״ג"})).json()["items"]] == ["HE-1"]

async def test_filters_category_active_published(client):
    a = await make_item(client, sku="F-1"); await make_item(client, sku="F-2", is_active=False)
    assert [i["sku"] for i in (await client.get("/api/v1/items", params={"is_active": "false"})).json()["items"]] == ["F-2"]
    assert [i["sku"] for i in (await client.get("/api/v1/items", params={"category_id": str(a.category_id), "is_active": "true"})).json()["items"]] == ["F-1"]

async def test_below_reorder_point(client):
    await make_item(client, sku="R-1", reorder_point="10"); await make_item(client, sku="R-0", reorder_point="0")
    assert [i["sku"] for i in (await client.get("/api/v1/items", params={"below_reorder_point": "true"})).json()["items"]] == ["R-1"]
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_items_list.py -v` → FAIL.
- [ ] **Step 3: Implement.** Count query reuses the filtered `Select` wrapped in `select(func.count()).select_from(stmt.subquery())` before cursor/limit are applied.
- [ ] **Step 4: Run** → PASS.

### Task 2.7: Publish / unpublish

**Files:**
- Modify: `backend/app/modules/catalog/service.py`, `backend/app/api/v1/catalog.py`
- Test: `backend/tests/integration/test_item_publish.py`

**Interfaces:**
- Produces: `ItemService.publish(uow, actor, item_id) -> ItemOut` (`is_published = True`, `published_at = utcnow()`, `version += 1`, audit `update`, `ItemUpdated(fields=["is_published", "published_at"])`); `unpublish` (`False`, `published_at = None`, D25). Routes `POST 🔑 /items/{id}/publish`, `POST 🔑 /items/{id}/unpublish` → `200 ItemOut`. Neither takes `version` (spec marks no `v`).

- [ ] **Step 1: Write the failing tests**

```python
async def test_publish_and_unpublish(client, frozen_clock):        # frozen_clock: set_clock(lambda: T0) fixture, T0 = 2026-11-08T08:00:00Z
    item = await make_item(client)
    r = await client.post(f"/api/v1/items/{item.id}/publish", headers=key())
    assert r.status_code == 200 and r.json()["is_published"] is True and r.json()["published_at"] == "2026-11-08T08:00:00Z"
    r = await client.post(f"/api/v1/items/{item.id}/unpublish", headers=key())
    assert r.json()["is_published"] is False and r.json()["published_at"] is None
    assert [p["fields"] for p in await outbox_payloads("item.updated")] == [["is_published", "published_at"]] * 2

async def test_publish_replay_does_not_emit_twice(client):
    item = await make_item(client); k = key()
    await client.post(f"/api/v1/items/{item.id}/publish", headers=k)
    r = await client.post(f"/api/v1/items/{item.id}/publish", headers=k)
    assert r.headers["Idempotency-Replayed"] == "true" and len(await outbox_payloads("item.updated")) == 1

async def test_publish_unknown_item_is_404(client):
    assert_problem(await client.post(f"/api/v1/items/{uuid7()}/publish", headers=key()), 404, "not_found")
```

`frozen_clock` fixture goes in `tests/conftest.py` (yields `T0`, resets with `set_clock(None)`). Datetimes serialise with `Z` (configure in `*Out` serializer if Phase 1 did not; assert whatever single format Phase 1 fixed — the test pins it).

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_item_publish.py -v` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.

### Task 2.8: Catalog seed, OpenAPI paths + snapshot, second-tenant RLS test, Phase 2 Done-when

**Files:**
- Create: `backend/app/seed/data/items.yaml`; Modify: `backend/app/seed/loader.py` (sections `uoms`, `categories`, `items`, D21), `backend/tests/conftest.py` (reseed `only={"tenant", "uoms"}`; fixture `seeded_catalog` = `load(app_url, DATA_DIR, only={"categories", "items"})`)
- Modify: `backend/app/main.py` (`FastAPI(openapi_url="/api/v1/openapi.json", docs_url="/api/v1/docs", redoc_url=None)` — deferred minor from Task 0.3)
- Create: `backend/scripts/openapi_snapshot.py`, `backend/openapi.snapshot.json`
- Modify: `backend/Makefile` (`openapi-snapshot`, `openapi-check`, `seed` unchanged until D24)
- Test: `backend/tests/integration/test_seed_catalog.py`, `backend/tests/integration/test_rls_api.py`, `backend/tests/unit/test_openapi.py`

**Interfaces:**
- Produces:
  - `items.yaml` validated by `UomSeed`, `CategorySeed`, `ItemSeed` (= `ItemIn` minus `category_id` plus `category_slug`, plus `published: bool`). UoMs: `unit` (יח׳, precision 0), `roll` (גליל), `carton` (קרטון), `pallet` (משטח), `kg` (ק״ג, precision 3, `is_weight: true`). Categories: `trash-bags` שקיות אשפה (1), `dog-waste-bags` שקיות לצואת כלבים (2), `nylon-rolls` גלילי ניילון (3), `other` אחר (4). Items (14; published marked ★; only items 1–2 contain "75" anywhere in `search_text`; barcodes `72900000000N1`-style values without the substring "75"):

| # | sku | category | hierarchy (factor_to_parent) | display | reorder_point (base) |
| --- | --- | --- | --- | --- | --- |
| 1★ | `BAG-75x90-28-LD` | trash-bags | unit→roll 25→carton 10→pallet 48 | carton | 5000 (20 cartons) |
| 2★ | `BAG-75x90-40-HD` | trash-bags | unit→roll 20→carton 10→pallet 40 | carton | 4000 |
| 3 | `BAG-50x60-20-LD` | trash-bags | unit→roll 30→carton 20→pallet 60 | carton | 6000 |
| 4★ | `BAG-90x110-50-LD` | trash-bags | unit→roll 10→carton 10→pallet 36 | carton | 2000 |
| 5 | `BAG-100x120-60-HD` | trash-bags | unit→roll 10→carton 8 | carton | 800 |
| 6 | `BAG-60x70-25-BLUE` | trash-bags | unit→roll 25→carton 12 | carton | 3000 |
| 7 | `BAG-120x140-80-LD` | trash-bags | unit→roll 10→carton 6 | carton | 600 |
| 8★ | `DOG-20x30-15-BIO` | dog-waste-bags | unit→roll 20→carton 40 | carton | 8000 |
| 9 | `DOG-22x33-18-HD` | dog-waste-bags | unit→roll 20→carton 50 | carton | 5000 |
| 10 | `DOG-DISP-BOX` | dog-waste-bags | unit | unit | 20 |
| 11★ | `NYL-200x100-100` | nylon-rolls | roll | roll | 10 |
| 12 | `NYL-150x80-80` | nylon-rolls | roll | roll | 10 |
| 13★ | `STR-50-23` | nylon-rolls | roll→carton 6 | carton | 60 |
| 14 | `TIE-300-BLK` | other | unit→carton 100 | carton | 1000 |

  - `scripts/openapi_snapshot.py`: `main(argv) -> int`; writes `json.dumps(spec, indent=2, sort_keys=True, ensure_ascii=False) + "\n"` of `create_app(<dummy settings>).openapi()` with `info.version` replaced by `"snapshot"`; `--check` compares to `openapi.snapshot.json`, prints a unified diff and returns 1 on mismatch. Makefile: `openapi-snapshot` = `uv run python scripts/openapi_snapshot.py`; `openapi-check` = `uv run python scripts/openapi_snapshot.py --check`. Every later task that adds or changes a route re-runs `openapi-snapshot`.

- [ ] **Step 1: Write the failing tests**

```python
# tests/integration/test_seed_catalog.py
async def test_seed_loads_14_items_idempotently(app_url, client):
    load(app_url, DATA_DIR, only={"categories", "items"}); load(app_url, DATA_DIR, only={"categories", "items"})
    r = await client.get("/api/v1/items", params={"limit": 50})
    assert r.headers["X-Total-Count"] == "14"
    assert sum(i["is_published"] for i in r.json()["items"]) == 6

async def test_get_items_q_75_finds_the_75x90_bags(client, seeded_catalog):
    skus = sorted(i["sku"] for i in (await client.get("/api/v1/items", params={"q": "75"})).json()["items"])
    assert skus == ["BAG-75x90-28-LD", "BAG-75x90-40-HD"]

async def test_seed_hierarchy_of_bag_75(client, seeded_catalog):
    item = (await client.get("/api/v1/items", params={"q": "BAG-75x90-28-LD"})).json()["items"][0]
    units = {u["uom_code"]: u["factor_to_base"] for u in (await client.get(f"/api/v1/items/{item['id']}/units")).json()}
    assert units == {"unit": "1", "roll": "25", "carton": "250", "pallet": "12000"}

# tests/integration/test_rls_api.py   (spec test 13, part 2)
async def test_second_tenant_cannot_see_first_tenant_items(client, second_tenant_client):
    item = await make_item(client, sku="T1-ONLY")
    assert (await second_tenant_client.get("/api/v1/items")).json()["items"] == []
    assert_problem(await second_tenant_client.get(f"/api/v1/items/{item.id}"), 404, "not_found")
    r = await second_tenant_client.patch(f"/api/v1/items/{item.id}", json={"version": 1, "name_en": "x"}, headers=key())
    assert_problem(r, 404, "not_found")

# tests/unit/test_openapi.py   (spec test 18)
def test_openapi_snapshot_matches_committed():
    assert openapi_snapshot.main(["--check"]) == 0

async def test_openapi_served_under_api_v1(client_nodb):
    assert (await client_nodb.get("/api/v1/openapi.json")).json()["openapi"].startswith("3.1")
    assert (await client_nodb.get("/api/v1/docs")).status_code == 200
    assert (await client_nodb.get("/openapi.json")).status_code == 404
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_seed_catalog.py tests/integration/test_rls_api.py tests/unit/test_openapi.py -v` → FAIL.
- [ ] **Step 3: Implement**, then generate the snapshot: `uv run python scripts/openapi_snapshot.py`.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Phase 2 Done-when verification** (no commit, R13):

```bash
uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run lint-imports
#   → "All checks passed!", "N files already formatted", "Success: no issues found", "Contracts: N kept, 0 broken."
uv run pytest --cov=app --cov-report=term-missing --cov-report=json --cov-fail-under=85
#   → all passed (tests 1a–1c, 13b, 17, 18 + units unit tests among them), "Required test coverage of 85% reached"
uv run python scripts/openapi_snapshot.py --check          # → exit 0, no output
docker compose -f ../compose.yaml up -d db
uv run alembic upgrade head && uv run python -m app.seed   # → SeedReport lists 14 items
uv run uvicorn app.main:app --port 8000 &                  # .env points DATABASE_URL at localhost
curl -s "localhost:8000/api/v1/items?q=75"                 # → exactly BAG-75x90-28-LD and BAG-75x90-40-HD
uv run alembic downgrade base && uv run alembic upgrade head   # → both succeed
```

Record the outputs in the ledger. `openapi.snapshot.json` exists in `backend/` (committed by the user later).

---

## Phase 3 — Partners & locations

### Task 3.1: Migration `0005_partners_locations` with backfill

**Files:**
- Create: `backend/alembic/versions/0005_partners_locations.py`, `backend/app/modules/partners/__init__.py`, `backend/app/modules/partners/models.py`
- Modify: `backend/app/modules/ledger/models.py` (`Location`), `backend/app/platform/messages.py` (`DEFAULT_LOCATIONS`), `backend/alembic/env.py`, `backend/tests/conftest.py` (truncate list)
- Test: `backend/tests/integration/test_partners_schema.py`

**Interfaces:**
- Produces (spec §5.3/§5.5):
  - `customer`: `id`, `tenant_id`, `name text NN`, `kind text NN CHECK (kind IN ('municipality','healthcare','landscaping','institution','other'))`, `tax_id text CHECK (tax_id ~ '^[0-9]{9}$')`, `payment_terms text CHECK (payment_terms IN ('immediate','net30','net45','net60','net90'))`, `addresses jsonb NN default '[]'`, `contacts jsonb NN default '[]'`, `default_quote_validity_days int`, `is_active bool NN default true`, timestamps, `created_by`.
  - `supplier`: `id`, `tenant_id`, `name NN`, `lead_time_days int NN default 0 CHECK (>= 0)`, `contacts jsonb NN default '[]'`, `is_active NN default true`, timestamps, `created_by`.
  - `location`: `id`, `tenant_id`, `parent_id → location(id)`, `kind text NN CHECK (kind IN ('internal','supplier','customer','loss','adjustment','transit'))`, `name NN`, `is_default bool NN default false`, `is_system bool NN default false`, timestamps; `CHECK (NOT is_default OR kind = 'internal')`; partial unique `location_one_default (tenant_id) WHERE is_default`; partial unique `location_system_kind (tenant_id, kind) WHERE is_system`.
  - RLS forced + policy on all three.
  - Backfill (D22): `upgrade()` → `NO FORCE` on `tenant`, `location`; for each `tenant.id` insert the four `DEFAULT_LOCATIONS` rows with `uuid7()` ids; `FORCE` again. `DEFAULT_LOCATIONS = [("internal", "מחסן ראשי", True, False), ("supplier", "ספקים", False, True), ("customer", "לקוחות", False, True), ("adjustment", "התאמות", False, True)]` (kind, name, is_default, is_system).

- [ ] **Step 1: Write the failing tests**

```python
async def test_partner_and_location_tables_force_rls(migrator_engine):
    rows = await fetch(migrator_engine, "SELECT relforcerowsecurity FROM pg_class WHERE relname = ANY(:t)",
                       t=["customer", "supplier", "location"])
    assert len(rows) == 3 and all(r.relforcerowsecurity for r in rows)

async def test_0005_backfills_four_locations_for_existing_tenant(fresh_db_url):
    alembic("upgrade", "0004", url=fresh_db_url)
    tid = await insert_tenant_as_migrator(fresh_db_url, slug="old")
    alembic("upgrade", "head", url=fresh_db_url)
    rows = await fetch_url(fresh_db_url, "SELECT kind, is_default, is_system FROM location WHERE tenant_id = :t ORDER BY kind", t=tid)
    assert [(r.kind, r.is_default, r.is_system) for r in rows] == [
        ("adjustment", False, True), ("customer", False, True), ("internal", True, False), ("supplier", False, True)]

async def test_second_default_location_rejected(uow_factory, seeded_tenant):
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant) as uow:
            await uow.session.execute(text("INSERT INTO location (id, tenant_id, kind, name, is_default, created_at, updated_at) "
                                           "VALUES (:i, :t, 'internal', 'שני', true, now(), now())"), {"i": uuid7(), "t": seeded_tenant})
```

(`test_second_default_location_rejected` needs the seeded tenant to have its default location — true after Task 3.4; until then it passes because the backfill ran on the migrated test DB only if a tenant existed. Write it now; it must PASS at the end of Task 3.4.)

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_partners_schema.py tests/integration/test_migrations.py -v` → FAIL.
- [ ] **Step 3: Implement**; downgrade drops `location`, `supplier`, `customer`.
- [ ] **Step 4: Run** → PASS (except the default-location test, see note).

### Task 3.2: `Address`, `Contact`, Israeli tax-id checksum (pure)

**Files:**
- Create: `backend/app/modules/partners/schemas.py` (value objects in this task), `backend/app/platform/tax_id.py`
- Test: `backend/tests/unit/test_partner_schemas.py`

**Interfaces:**
- Produces:
  - `is_valid_il_tax_id(value: str) -> bool`: exactly 9 digits; weights `1,2,1,2,1,2,1,2,1`; each product > 9 → subtract 9; sum % 10 == 0.
  - `TaxId = Annotated[str, AfterValidator(_check)]` raising `PydanticCustomError("tax_id_invalid", "invalid Israeli company/dealer number")`.
  - `class Address(BaseModel, extra="forbid")`: `label: str | None`, `street: str` (1–200), `city: str` (1–100), `zip: str | None` (pattern `^[0-9]{5,7}$`), `notes: str | None`.
  - `class Contact(BaseModel, extra="forbid")`: `name: str` (1–200), `role: str | None`, `phone: str | None` (pattern `^\+?[0-9 -]{7,20}$`), `email: str | None` (pattern `^[^@\s]+@[^@\s]+\.[^@\s]+$`; no `email-validator` dependency).

- [ ] **Step 1: Write the failing tests**

```python
@pytest.mark.parametrize("v", ["123456782", "500250006", "000000018"])
def test_valid_tax_ids(v): assert is_valid_il_tax_id(v)

@pytest.mark.parametrize("v", ["123456789", "12345678", "1234567890", "12345678a", ""])
def test_invalid_tax_ids(v): assert not is_valid_il_tax_id(v)

def test_address_forbids_extra():
    with pytest.raises(ValidationError): Address(street="הרצל 1", city="חולון", floor=2)
def test_contact_email_format():
    with pytest.raises(ValidationError): Contact(name="דנה", email="not-an-email")
def test_contact_phone_ok(): assert Contact(name="דנה", phone="+972 50-1234567").phone == "+972 50-1234567"
```

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_partner_schemas.py -v` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.

### Task 3.3: Customers and suppliers CRUD

**Files:**
- Create: `backend/app/modules/partners/repo.py`, `service.py`, `backend/app/api/v1/partners.py`
- Modify: `backend/app/modules/partners/schemas.py`, `backend/app/api/v1/router.py`, `backend/tests/factories.py` (`make_customer`, `make_supplier`)
- Test: `backend/tests/integration/test_partners_crud.py`

**Interfaces:**
- Produces:
  - `CustomerIn {name: str (1–200), kind: Literal[...5], tax_id: TaxId | None = None, payment_terms: Literal["immediate","net30","net45","net60","net90"] | None = None, addresses: list[Address] = [], contacts: list[Contact] = [], default_quote_validity_days: int | None = Field(None, ge=1, le=365), is_active: bool = True}`; `CustomerPatch` (all optional); `CustomerOut` (+ `id, created_at, updated_at`). `SupplierIn {name, lead_time_days: int = Field(0, ge=0), contacts: list[Contact] = [], is_active: bool = True}`; `SupplierPatch`; `SupplierOut`.
  - `CustomerFilters {q: str | None, kind: … | None, is_active: bool | None}`; `SupplierFilters {q, is_active}` (`q` = `name ILIKE %q%`).
  - `CustomerService.list(uow, filters, page) -> Page[CustomerOut]` (ascending id, D20), `get`, `create(uow, actor, data)`, `patch(uow, actor, id, data)`, `delete(uow, actor, id)`; `exists(uow, id) -> bool` (used by documents). `SupplierService` same. Audit entities `customer`/`supplier`.
  - Routes: `GET /customers`, `POST 🔑 /customers` (`201`, `Location: /api/v1/customers/{id}`), `GET/PATCH 🔑/DELETE /customers/{id}`; same for `/suppliers`. `customer.in_use`/`supplier.in_use` checks are added in Task 4.4 (documents do not exist yet).

- [ ] **Step 1: Write the failing tests** (spec test 1, partners part d/e)

```python
HOLON = {"name": "עיריית חולון", "kind": "municipality", "payment_terms": "net60",
         "addresses": [{"street": "דרך ירושלים 58", "city": "חולון"}], "contacts": [{"name": "רכש", "phone": "03-5027777"}]}

async def test_crud_customers(client):
    r = await client.post("/api/v1/customers", json=HOLON, headers=key())
    assert r.status_code == 201
    cid = r.json()["id"]; assert r.headers["Location"] == f"/api/v1/customers/{cid}"
    assert (await client.get(f"/api/v1/customers/{cid}")).json()["addresses"][0]["city"] == "חולון"
    r = await client.patch(f"/api/v1/customers/{cid}", json={"tax_id": "500250006"}, headers=key())
    assert r.status_code == 200 and r.json()["tax_id"] == "500250006"
    assert (await client.delete(f"/api/v1/customers/{cid}")).status_code == 204
    assert_problem(await client.get(f"/api/v1/customers/{cid}"), 404, "not_found")
    r = await client.post("/api/v1/customers", json={**HOLON, "tax_id": "123456789"}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "tax_id"]

async def test_crud_suppliers(client):
    r = await client.post("/api/v1/suppliers", json={"name": "פלסטופק", "lead_time_days": 7}, headers=key())
    assert r.status_code == 201
    sid = r.json()["id"]; assert r.headers["Location"] == f"/api/v1/suppliers/{sid}"
    r = await client.patch(f"/api/v1/suppliers/{sid}", json={"lead_time_days": 10}, headers=key())
    assert r.json()["lead_time_days"] == 10
    assert (await client.delete(f"/api/v1/suppliers/{sid}")).status_code == 204
    assert_problem(await client.get(f"/api/v1/suppliers/{sid}"), 404, "not_found")
    r = await client.post("/api/v1/suppliers", json={"name": "x", "lead_time_days": -1}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "lead_time_days"]

async def test_customer_filters(client):
    await make_customer(client, name="עיריית חולון", kind="municipality")
    await make_customer(client, name="בית חולים וולפסון", kind="healthcare", is_active=False)
    names = lambda r: [c["name"] for c in r.json()["items"]]
    assert names(await client.get("/api/v1/customers", params={"kind": "healthcare"})) == ["בית חולים וולפסון"]
    assert names(await client.get("/api/v1/customers", params={"q": "חולון"})) == ["עיריית חולון"]
    assert names(await client.get("/api/v1/customers", params={"is_active": "true"})) == ["עיריית חולון"]
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_partners_crud.py -v` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.

### Task 3.4: Location seeding, `GET /locations`, partners seed, Phase 3 Done-when

**Files:**
- Create: `backend/app/modules/ledger/repo.py`, `backend/app/modules/ledger/service.py` (`LocationService` part), `backend/app/modules/ledger/schemas.py`, `backend/app/api/v1/ledger.py`, `backend/app/seed/data/partners.yaml`
- Modify: `backend/app/modules/tenant/service.py` (`TenantService.ensure` calls `LocationService.ensure_defaults`), `backend/app/seed/loader.py` (section `partners`), `backend/app/api/v1/router.py`
- Test: `backend/tests/integration/test_locations.py`, `backend/tests/integration/test_seed_partners.py`

**Interfaces:**
- Produces:
  - `LocationService.ensure_defaults(uow, tenant_id) -> None` (inserts any of the four `DEFAULT_LOCATIONS` missing by `(kind, is_system/is_default)`; idempotent). Note: `tenant` service → `ledger` service import is allowed (ledger imports nothing back).
  - `LocationService.list(uow) -> Page[LocationOut]` (D20; ordered: default first, then `kind`); `LocationOut {id, parent_id, kind, name, is_default, is_system}`.
  - `LocationService.index(uow) -> LocationIndex` (consumed by Phase 4; `LocationIndex` defined in `app/modules/ledger/types.py` now: `default_internal: UUID`, `supplier: UUID`, `customer: UUID`, `adjustment: UUID`, `kind_of: Mapping[UUID, str]`).
  - Route `GET /locations`.
  - `partners.yaml`: customers `עיריית חולון` (municipality, net60) and `בית חולים וולפסון` (healthcare, net30), no `tax_id`; supplier `פלסטופק` (`lead_time_days: 7`). Natural key = `name`.

- [ ] **Step 1: Write the failing tests**

```python
async def test_get_locations_lists_default_and_system(client):
    items = (await client.get("/api/v1/locations")).json()["items"]
    assert [(l["kind"], l["name"], l["is_default"], l["is_system"]) for l in items] == [
        ("internal", "מחסן ראשי", True, False), ("adjustment", "התאמות", False, True),
        ("customer", "לקוחות", False, True), ("supplier", "ספקים", False, True)]

async def test_every_tenant_has_exactly_one_default_internal_location(client, second_tenant_client, migrator_engine):
    rows = await fetch(migrator_engine, "SELECT t.id, count(l.id) AS n FROM tenant t LEFT JOIN location l "
                                        "ON l.tenant_id = t.id AND l.is_default AND l.kind = 'internal' GROUP BY t.id")
    assert len(rows) == 2 and all(r.n == 1 for r in rows)

async def test_ensure_defaults_is_idempotent(app_url, migrator_engine):
    load(app_url, DATA_DIR, only={"tenant"}); load(app_url, DATA_DIR, only={"tenant"})
    assert (await fetch(migrator_engine, "SELECT count(*) AS n FROM location"))[0].n == 4

async def test_seed_loads_partners_idempotently(app_url, client):
    load(app_url, DATA_DIR, only={"partners"}); load(app_url, DATA_DIR, only={"partners"})
    assert len((await client.get("/api/v1/customers")).json()["items"]) == 2
    assert [s["name"] for s in (await client.get("/api/v1/suppliers")).json()["items"]] == ["פלסטופק"]
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_locations.py tests/integration/test_seed_partners.py tests/integration/test_partners_schema.py -v` → FAIL.
- [ ] **Step 3: Implement**; regenerate the OpenAPI snapshot.
- [ ] **Step 4: Run** → PASS (including `test_second_default_location_rejected`).
- [ ] **Step 5: Phase 3 Done-when verification:**

```bash
uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run lint-imports     # clean
uv run pytest --cov=app --cov-report=term-missing --cov-report=json --cov-fail-under=85     # all passed; 1d, 1e, default-location tests among them
uv run python scripts/openapi_snapshot.py --check                                           # exit 0
uv run alembic downgrade base && uv run alembic upgrade head && uv run python -m app.seed  # SeedReport: 2 customers, 1 supplier, 4 locations
curl -s localhost:8000/api/v1/locations                                                     # four rows, one is_default
```

---

## Phase 4 — Documents & ledger

Shared test vocabulary for this phase (in `tests/factories.py`, added in Task 4.4): `make_item(...)` from Phase 2 (default hierarchy unit → roll 25 → carton 10, display `carton`); `make_supplier`, `make_customer`; `make_receipt(client, supplier_id, lines, external_ref=None) -> ReceiptOut`, `make_shipment(client, customer_id, lines) -> ShipmentOut`, `make_adjustment(client, reason_code, lines, notes=None) -> AdjustmentOut` where `lines` is a list of `(item_id, qty: str, uom_code)`; `post_doc(client, doc) -> httpx.Response` (`POST /documents/{id}/post` with `{"version": doc.version}` and a fresh key); `stock_in(client, item_id, qty, uom) -> None` (receipt from an auto-created supplier, posted, asserts 200); `on_hand(client, item_id) -> str` (`GET /items/{id}/availability` → `on_hand`, base units). Decimal strings in responses are normalised (`"500"`, not `"500.000000"`) — see Task 4.5 Step 3.

### Task 4.1: Migration `0006_documents_ledger`

**Files:**
- Create: `backend/alembic/versions/0006_documents_ledger.py`, `backend/app/modules/documents/__init__.py`, `backend/app/modules/documents/models.py`
- Modify: `backend/app/modules/ledger/models.py` (`StockMove`, `StockBalance`, `BalanceCheck`), `backend/app/platform/messages.py` (`DEFAULT_ADJUSTMENT_REASONS`), `backend/alembic/env.py`, `backend/tests/conftest.py` (truncate list: all new tables; `TRUNCATE` does not fire the row-level immutability trigger)
- Test: `backend/tests/integration/test_documents_schema.py`

**Interfaces:**
- Produces (spec §5.4/§5.5, names exact):
  - Types: `CREATE TYPE document_kind AS ENUM ('receipt','shipment','adjustment','count','purchase_order','sales_order','transfer','quote')`; `CREATE TYPE document_status AS ENUM ('draft','approved','posted','cancelled')`.
  - `document_counter (tenant_id uuid NN, kind document_kind NN, next_number int NN default 1, PRIMARY KEY (tenant_id, kind))`.
  - `adjustment_reason (tenant_id NN, code text NN CHECK (code ~ '^[a-z_]{1,32}$'), name_he NN, name_en, requires_note bool NN default false, is_active bool NN default true, sort int NN, created_at, updated_at, PRIMARY KEY (tenant_id, code))`.
  - `document`: `id`, `tenant_id`, `kind document_kind NN`, `number int`, `status document_status NN default 'draft'`, `partner_kind text NN CHECK (partner_kind IN ('supplier','customer','none'))`, `partner_id uuid`, `external_ref text`, `ref_document_id → document(id)`, `occurred_at timestamptz NN`, `notes text`, `source text NN default 'manual' CHECK (source IN ('manual','photo','po','site','reversal','seed'))`, `ai_draft jsonb`, `reason_code text`, `posted_at`, `posted_by uuid`, `cancelled_at`, `cancelled_by uuid`, `reversed_by_document_id → document(id)`, `version int NN default 1`, timestamps, `created_by`. Constraints: `UNIQUE (tenant_id, kind, number)`; `document_partner_kind_ck CHECK ((kind = 'receipt' AND partner_kind = 'supplier') OR (kind = 'shipment' AND partner_kind = 'customer') OR (kind = 'adjustment' AND partner_kind = 'none') OR kind NOT IN ('receipt','shipment','adjustment'))`; FK `(tenant_id, reason_code) → adjustment_reason(tenant_id, code) ON DELETE RESTRICT`; unique partial `document_receipt_external_ref_uq (tenant_id, partner_id, lower(external_ref)) WHERE kind = 'receipt' AND status <> 'cancelled' AND external_ref IS NOT NULL`; index `(tenant_id, kind, status)`.
  - `document_line`: `id`, `tenant_id`, `document_id NN → document(id) ON DELETE CASCADE`, `line_no int NN`, `item_id NN → item(id) ON DELETE RESTRICT`, `qty numeric(18,6) NN CHECK (qty <> 0)`, `uom_code text NN` (FK `(tenant_id, uom_code) → uom(tenant_id, code) RESTRICT`), `uom_factor_snapshot numeric(18,6)`, `qty_base numeric(18,6)`, `expected_qty_base numeric(18,6)`, `weight_kg numeric(18,6)`, `location_from_id → location(id)`, `location_to_id → location(id)`, `lot_id uuid`, `note text`, `ai_confidence numeric(5,4)`, timestamps; `UNIQUE (document_id, line_no)`.
  - `stock_move`: `id`, `tenant_id`, `item_id NN → item(id) RESTRICT`, `qty_base numeric(18,6) NN CHECK (qty_base > 0)`, `uom_code NN`, `uom_factor_snapshot numeric(18,6) NN`, `qty_display numeric(18,6) NN`, `location_from_id NN → location(id)`, `location_to_id NN → location(id)`, `CHECK (location_to_id <> location_from_id)`, `lot_id`, `reason_code`, `document_id NN → document(id)`, `line_id NN → document_line(id)`, `user_id NN`, `occurred_at NN`, `idempotency_key text NN UNIQUE`, `reverses_move_id → stock_move(id)`, unique partial `(reverses_move_id) WHERE reverses_move_id IS NOT NULL`, `created_at NN`. Indexes `(tenant_id, item_id, id DESC)`, `(tenant_id, document_id)`.
  - Trigger: `CREATE FUNCTION stock_move_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'stock_move is append-only' USING ERRCODE = 'P0001'; END $$;` + `CREATE TRIGGER stock_move_immutable BEFORE UPDATE OR DELETE ON stock_move FOR EACH ROW EXECUTE FUNCTION stock_move_immutable()`.
  - Grants: `REVOKE UPDATE, DELETE ON stock_move FROM pplus_app;` (default privileges from `0001` granted them).
  - `stock_balance (tenant_id NN, item_id NN → item(id) RESTRICT, location_id NN → location(id), lot_id uuid NN default '00000000-0000-0000-0000-000000000000', on_hand numeric(18,6) NN default 0, version int NN default 0, updated_at NN, PRIMARY KEY (tenant_id, item_id, location_id, lot_id))`.
  - `balance_check (id, tenant_id NN, run_at NN, drift jsonb NN, drift_count int NN, triggered_by text CHECK (triggered_by IN ('manual','scheduled')))`.
  - RLS `ENABLE` + `FORCE` + `tenant_isolation` on all seven tables.
  - Backfill (D22): for each existing tenant insert `DEFAULT_ADJUSTMENT_REASONS` = `[("shrinkage","פחת",False,1), ("damage","נזק",False,2), ("count_error","טעות ספירה",False,3), ("typing_error","טעות הקלדה",False,4), ("samples","דוגמאות ללקוח",False,5), ("other","אחר",True,6)]` (code, name_he, requires_note, sort), with `NO FORCE`/`FORCE` around it.
  - Downgrade: drop trigger + function, tables in reverse FK order, then both enum types.
  - ORM: `Document`, `DocumentLine`, `DocumentCounter`, `AdjustmentReason` (documents module); `StockMove`, `StockBalance`, `BalanceCheck` (ledger module).

- [ ] **Step 1: Write the failing tests**

```python
LEDGER_TABLES = ["document", "document_line", "document_counter", "adjustment_reason",
                 "stock_move", "stock_balance", "balance_check"]

async def test_document_and_ledger_tables_force_rls(migrator_engine):
    rows = await fetch(migrator_engine, "SELECT relforcerowsecurity FROM pg_class WHERE relname = ANY(:t)", t=LEDGER_TABLES)
    assert len(rows) == 7 and all(r.relforcerowsecurity for r in rows)

async def test_app_role_stock_move_privileges(migrator_engine):
    row = (await fetch(migrator_engine,
        "SELECT has_table_privilege('pplus_app','stock_move','UPDATE') AS u, "
        "has_table_privilege('pplus_app','stock_move','DELETE') AS d, "
        "has_table_privilege('pplus_app','stock_move','INSERT') AS i"))[0]
    assert (row.u, row.d, row.i) == (False, False, True)

async def test_partner_kind_check(uow_factory, seeded_tenant):
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant) as uow:
            await insert_document(uow, kind="receipt", partner_kind="customer")      # sql_helpers

async def test_0006_backfills_six_reasons(fresh_db_url):
    alembic("upgrade", "0005", url=fresh_db_url)
    tid = await insert_tenant_as_migrator(fresh_db_url, slug="old")
    alembic("upgrade", "head", url=fresh_db_url)
    rows = await fetch_url(fresh_db_url, "SELECT code, requires_note FROM adjustment_reason WHERE tenant_id = :t ORDER BY sort", t=tid)
    assert [(r.code, r.requires_note) for r in rows] == [("shrinkage", False), ("damage", False), ("count_error", False),
                                                         ("typing_error", False), ("samples", False), ("other", True)]
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_documents_schema.py tests/integration/test_migrations.py -v` → FAIL.
- [ ] **Step 3: Implement** (hand-written DDL for enums, trigger, partial/functional indexes, grants, RLS).
- [ ] **Step 4: Run** → PASS.

### Task 4.2: `planner.py`, `guards.py`, balance-key aggregation (pure)

**Files:**
- Modify: `backend/app/modules/ledger/types.py` (add `MovePlan`, `BalanceKey`, `SENTINEL_LOT`, `StatRow`)
- Create: `backend/app/modules/ledger/balances.py` (pure part), `backend/app/modules/documents/planner.py`, `backend/app/modules/documents/guards.py`, `backend/app/modules/documents/types.py`
- Test: `backend/tests/unit/test_planner.py`, `backend/tests/unit/test_guards.py`, `backend/tests/unit/test_balances_pure.py`, `backend/tests/unit/_builders.py`

**Interfaces:**
- Produces:
  - `SENTINEL_LOT = UUID("00000000-0000-0000-0000-000000000000")`.
  - `@dataclass(frozen=True) class MovePlan`: `line_id: UUID`, `item_id: UUID`, `qty_base: Decimal` (> 0), `qty_display: Decimal` (> 0, as entered, absolute), `uom_code: str`, `uom_factor_snapshot: Decimal`, `location_from_id: UUID`, `location_to_id: UUID`, `reason_code: str | None`, `reverses_move_id: UUID | None = None`, `lot_id: UUID | None = None`.
  - `class BalanceKey(NamedTuple)`: `tenant_id: UUID`, `item_id: UUID`, `location_id: UUID`, `lot_id: UUID`.
  - `aggregate_by_balance_key(tenant_id: UUID, moves: Sequence[MovePlan]) -> dict[BalanceKey, Decimal]` — `-qty_base` at `from`, `+qty_base` at `to`, `lot_id or SENTINEL_LOT`; the returned dict is insertion-ordered by **sorted key** (Python `UUID` ordering = Postgres `uuid` ordering); keys whose net is 0 are kept (they still take the lock).
  - `@dataclass(frozen=True) StatRow(item_id: UUID, available: Decimal, low_since: datetime | None)`; `low_stock_changes(rows: Sequence[StatRow], reorder_points: Mapping[UUID, Decimal], now: datetime) -> tuple[dict[UUID, datetime | None], list[UUID]]` — new `low_since` for each item whose value changes, and the ids that **became** low (§7.3 last bullet).
  - `documents/types.py`: `PlanLine(id, item_id, qty: Decimal, uom_code, factor_to_base: Decimal)`; `OriginalMove(id, line_id, item_id, qty_base, qty_display, uom_code, uom_factor_snapshot, location_from_id, location_to_id, reason_code)`; `PlanDocument(id, kind: Literal["receipt","shipment","adjustment"], source: str, reason_code: str | None, lines: tuple[PlanLine, ...], original_moves: tuple[OriginalMove, ...] = ())`; `PostableDoc(id, kind, status: Literal["draft","approved","posted","cancelled"], version: int, line_count: int, inactive_item_ids: tuple[UUID, ...], source: str)` — all frozen dataclasses.
  - `plan(doc: PlanDocument, ctx: TenantContext, locations: LocationIndex) -> list[MovePlan]` — §7.2 table. Reversal (`source == "reversal"`): mirror `original_moves[i]` (`from ↔ to`, same `qty_base`, `qty_display`, `uom_code`, `uom_factor_snapshot`), `reverses_move_id = original.id`, `line_id = doc.lines[i].id` (lines were copied 1:1 in the original's order). Moves are emitted in line order.
  - `assert_postable(doc: PostableDoc, ctx: TenantContext, *, expected_version: int) -> None`, checks in this order: `posted` → `Conflict("document.already_posted")`; `cancelled` → `Conflict("document.immutable")`; `version != expected_version` → `Conflict("version.conflict")` (the port adds D13 extras); `ctx.rules.require_approval_before_post and status == "draft"` → `Unprocessable("document.approval_required")`; `line_count == 0` → `Unprocessable("document.no_lines")`; `inactive_item_ids` → `Unprocessable("document.item_inactive", extra={"item_id": …})`. UoM-defined and duplicate-external-ref checks need the DB and run in the port (Task 4.5).
  - `assert_not_negative(on_hand: Decimal, delta: Decimal, *, location_kind: str, ctx: TenantContext, item_id: UUID, location_id: UUID) -> None` → `Unprocessable("stock.negative", extra={"item_id", "location_id", "resulting_on_hand": str(on_hand + delta)})` iff `location_kind == "internal"` and `on_hand + delta < 0` and not `ctx.rules.allow_negative_stock`.

- [ ] **Step 1: Write the failing tests**

```python
# tests/unit/test_planner.py   (LOC = LocationIndex with fixed uuids SUP, CUS, ADJ, MAIN; CTX = default-rules TenantContext)
def line(qty, uom="carton", f="250", lid=L1, item=A):
    return PlanLine(id=lid, item_id=item, qty=Decimal(qty), uom_code=uom, factor_to_base=Decimal(f))

def test_receipt_moves_supplier_to_default():
    [m] = plan(PlanDocument(id=DOC, kind="receipt", source="manual", reason_code=None, lines=(line("2"),)), CTX, LOC)
    assert (m.location_from_id, m.location_to_id, m.qty_base, m.qty_display, m.uom_factor_snapshot) == (
        SUP, MAIN, Decimal("500"), Decimal("2"), Decimal("250"))

def test_shipment_moves_default_to_customer():
    [m] = plan(PlanDocument(id=DOC, kind="shipment", source="manual", reason_code=None, lines=(line("1"),)), CTX, LOC)
    assert (m.location_from_id, m.location_to_id, m.qty_base) == (MAIN, CUS, Decimal("250"))

@pytest.mark.parametrize(("qty", "frm", "to", "base"), [("5", ADJ, MAIN, "5"), ("-3", MAIN, ADJ, "3")])
def test_adjustment_sign_handling(qty, frm, to, base):
    [m] = plan(PlanDocument(id=DOC, kind="adjustment", source="manual", reason_code="damage",
                            lines=(line(qty, uom="unit", f="1"),)), CTX, LOC)
    assert (m.location_from_id, m.location_to_id, m.qty_base, m.qty_display, m.reason_code) == (
        frm, to, Decimal(base), Decimal(base), "damage")

def test_reversal_mirrors_every_original_move():
    originals = (
        OriginalMove(id=M1, line_id=L1, item_id=A, qty_base=Decimal("500"), qty_display=Decimal("2"), uom_code="carton",
                     uom_factor_snapshot=Decimal("250"), location_from_id=SUP, location_to_id=MAIN, reason_code=None),
        OriginalMove(id=M2, line_id=L2, item_id=B, qty_base=Decimal("10"), qty_display=Decimal("10"), uom_code="unit",
                     uom_factor_snapshot=Decimal("1"), location_from_id=SUP, location_to_id=MAIN, reason_code=None))
    doc = PlanDocument(id=REV, kind="receipt", source="reversal", reason_code=None,
                       lines=(line("2", lid=L1R), line("10", uom="unit", f="1", lid=L2R, item=B)), original_moves=originals)
    assert [(m.line_id, m.location_from_id, m.location_to_id, m.qty_base, m.uom_factor_snapshot, m.reverses_move_id)
            for m in plan(doc, CTX, LOC)] == [
        (L1R, MAIN, SUP, Decimal("500"), Decimal("250"), M1), (L2R, MAIN, SUP, Decimal("10"), Decimal("1"), M2)]

# tests/unit/test_guards.py
@pytest.mark.parametrize(("kind", "allow", "raises"), [
    ("internal", False, True), ("internal", True, False), ("customer", False, False), ("supplier", False, False)])
def test_negative_guard(kind, allow, raises):
    ctx = ctx_with(allow_negative_stock=allow)
    def call(): assert_not_negative(Decimal("100"), Decimal("-150"), location_kind=kind, ctx=ctx, item_id=A, location_id=MAIN)
    if raises:
        with pytest.raises(AppError) as e: call()
        assert e.value.code == "stock.negative" and e.value.extra["resulting_on_hand"] == "-50"
    else:
        call()

def test_negative_guard_allows_exact_zero():
    assert_not_negative(Decimal("100"), Decimal("-100"), location_kind="internal", ctx=CTX, item_id=A, location_id=MAIN)

@pytest.mark.parametrize(("doc", "rules", "code"), [
    (pdoc(status="posted"), {}, "document.already_posted"),
    (pdoc(status="cancelled"), {}, "document.immutable"),
    (pdoc(version=2), {}, "version.conflict"),
    (pdoc(status="draft"), {"require_approval_before_post": True}, "document.approval_required"),
    (pdoc(line_count=0), {}, "document.no_lines"),
    (pdoc(inactive_item_ids=(A,)), {}, "document.item_inactive"),
])
def test_assert_postable_rejects(doc, rules, code):
    with pytest.raises(AppError) as e: assert_postable(doc, ctx_with(**rules), expected_version=1)
    assert e.value.code == code

@pytest.mark.parametrize(("status", "rules"), [("draft", {}), ("approved", {"require_approval_before_post": True}), ("approved", {})])
def test_assert_postable_accepts(status, rules):
    assert_postable(pdoc(status=status), ctx_with(**rules), expected_version=1)

# tests/unit/test_balances_pure.py
def test_aggregate_nets_and_sorts_keys():
    moves = [mp(item=B, frm=SUP, to=MAIN, q="5"), mp(item=A, frm=SUP, to=MAIN, q="2"), mp(item=A, frm=SUP, to=MAIN, q="3")]
    deltas = aggregate_by_balance_key(T, moves)
    assert list(deltas) == sorted(deltas) and len(deltas) == 4
    assert deltas[BalanceKey(T, A, MAIN, SENTINEL_LOT)] == Decimal("5")
    assert deltas[BalanceKey(T, A, SUP, SENTINEL_LOT)] == Decimal("-5")

def test_low_stock_changes_once_per_crossing():
    now = datetime(2026, 11, 8, tzinfo=UTC)
    rp = {A: Decimal("300"), B: Decimal("300"), C: Decimal("300")}
    rows = [StatRow(A, Decimal("250"), None), StatRow(B, Decimal("150"), now), StatRow(C, Decimal("400"), now)]
    assert low_stock_changes(rows, rp, now) == ({A: now, C: None}, [A])
```

(`pdoc(**over)` → `PostableDoc(status="draft", version=1, line_count=1, inactive_item_ids=(), kind="receipt", source="manual", id=DOC)` with overrides; `ctx_with(**rules)` → `TenantContext` with `Rules(**rules)`; `mp(...)` → `MovePlan`; fixed uuids `A, B, C, T, DOC, REV, L1, L2, L1R, L2R, M1, M2, SUP, CUS, ADJ, MAIN` — all in `tests/unit/_builders.py`.)

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_planner.py tests/unit/test_guards.py tests/unit/test_balances_pure.py -v` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.

### Task 4.3: `numbering.py` and adjustment-reasons CRUD

**Files:**
- Create: `backend/app/modules/documents/numbering.py`, `backend/app/modules/documents/repo.py`, `backend/app/modules/documents/service.py` (`AdjustmentReasonService`), `backend/app/modules/documents/schemas.py` (reason schemas), `backend/app/api/v1/documents.py`
- Modify: `backend/app/modules/tenant/service.py` (`TenantService.ensure` → `AdjustmentReasonService.ensure_defaults`), `backend/app/api/v1/router.py`
- Test: `backend/tests/unit/test_numbering.py`, `backend/tests/integration/test_numbering.py`, `backend/tests/integration/test_adjustment_reasons.py`

**Interfaces:**
- Produces:
  - `PREFIX = {"receipt": "RCT", "shipment": "SHP", "adjustment": "ADJ"}`; `display_number(kind: str, number: int | None) -> str | None` → `f"{PREFIX[kind]}-{number:06d}"`.
  - `allocate(session: AsyncSession, tenant_id: UUID, kind: str) -> int`:

```sql
INSERT INTO document_counter (tenant_id, kind, next_number) VALUES (:t, :k, 1) ON CONFLICT DO NOTHING;
SELECT next_number FROM document_counter WHERE tenant_id = :t AND kind = :k FOR UPDATE;   -- value returned
UPDATE document_counter SET next_number = next_number + 1 WHERE tenant_id = :t AND kind = :k;
```

  - `AdjustmentReasonIn {code: Annotated[str, Field(pattern=r"^[a-z_]{1,32}$")], name_he: str, name_en: str | None = None, requires_note: bool = False, sort: int = 0}`; `AdjustmentReasonPatch {name_he?, name_en?, requires_note?, is_active?, sort?}`; `AdjustmentReasonOut {code, name_he, name_en, requires_note, is_active, sort}`.
  - `AdjustmentReasonService.ensure_defaults(uow, tenant_id) -> None`, `list(uow) -> Page[AdjustmentReasonOut]` (all, by `sort`, D20), `create(uow, actor, data)` (duplicate → D15), `patch(uow, actor, code, data)`, `delete(uow, actor, code)` (FK `23503` → `Conflict("adjustment_reason.in_use")`), `get_active(uow, code) -> AdjustmentReasonOut | None`.
  - Routes: `GET /adjustment-reasons`, `POST 🔑 /adjustment-reasons` (`201`, `Location: /api/v1/adjustment-reasons/{code}`), `PATCH 🔑 /adjustment-reasons/{code}`, `DELETE /adjustment-reasons/{code}`.

- [ ] **Step 1: Write the failing tests**

```python
# tests/unit/test_numbering.py
def test_display_number():
    assert display_number("receipt", 7) == "RCT-000007" and display_number("adjustment", None) is None

# tests/integration/test_numbering.py
async def test_allocate_is_sequential_per_kind(uow_factory, seeded_tenant):
    async with uow_factory(seeded_tenant) as uow:
        got = [await allocate(uow.session, seeded_tenant, k) for k in ("receipt", "receipt", "adjustment", "receipt")]
    assert got == [1, 2, 1, 3]

# tests/integration/test_adjustment_reasons.py
async def test_reasons_seeded_in_order(client):
    items = (await client.get("/api/v1/adjustment-reasons")).json()["items"]
    assert [(r["code"], r["requires_note"]) for r in items] == [
        ("shrinkage", False), ("damage", False), ("count_error", False),
        ("typing_error", False), ("samples", False), ("other", True)]

async def test_reason_crud(client):
    r = await client.post("/api/v1/adjustment-reasons", json={"code": "theft", "name_he": "גניבה", "sort": 7}, headers=key())
    assert r.status_code == 201 and r.headers["Location"] == "/api/v1/adjustment-reasons/theft"
    assert (await client.patch("/api/v1/adjustment-reasons/theft", json={"is_active": False}, headers=key())).json()["is_active"] is False
    assert (await client.delete("/api/v1/adjustment-reasons/theft")).status_code == 204
    r = await client.post("/api/v1/adjustment-reasons", json={"code": "damage", "name_he": "x"}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["code"] == "duplicate"
```

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_numbering.py tests/integration/test_numbering.py tests/integration/test_adjustment_reasons.py -v` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.

### Task 4.4: Drafts — create / get / list / patch / delete

**Files:**
- Modify: `backend/app/modules/documents/schemas.py`, `repo.py`, `service.py`, `backend/app/api/v1/documents.py`, `backend/app/modules/partners/repo.py` + `service.py` (in-use check), `backend/tests/factories.py`
- Test: `backend/tests/integration/test_document_drafts.py`, `backend/tests/integration/test_in_use.py`

**Interfaces:**
- Consumes: `ItemService.factors_for`, `ItemService.uom_info`, `ItemService.get` (D16), `CustomerService.exists`, `SupplierService.exists`, `AdjustmentReasonService.get_active`, `AuditService.last_change` (D13).
- Produces:
  - `LineIn {item_id: UUID, qty: Qty, uom_code: UomCode, expected_qty: QtyNonNeg | None = None, weight_kg: QtyNonNeg | None = None, note: str | None = Field(None, max_length=500)}`; `AdjustmentLineIn {item_id, qty: QtySigned, uom_code, note}` with validator `qty != 0`.
  - `ReceiptIn {supplier_id: UUID, external_ref: str | None = Field(None, max_length=64), occurred_at: AwareDatetime | None = None, notes: str | None = Field(None, max_length=2000), lines: list[LineIn] = Field(default_factory=list, max_length=500)}`; `ShipmentIn` (same with `customer_id`); `AdjustmentIn {reason_code: str, occurred_at?, notes?, lines: list[AdjustmentLineIn]}`. Empty `lines` is allowed on a draft (posting it fails with `document.no_lines`).
  - `DocumentPatch {version: int, partner_id: UUID | None = None, external_ref?, occurred_at?, notes?, reason_code?, lines: list[AdjustmentLineIn] | None = None}` — the service enforces `qty > 0` on receipt/shipment lines (`Unprocessable("validation.failed", errors=[{loc: ["body","lines",i,"qty"], code: "greater_than", …}])`).
  - `VersionIn {version: int}` (approve/post/cancel bodies).
  - Out: `StockMoveOut {id, item_id, document_id, document_kind, document_number: str | None, line_id, qty_base, qty_display, uom_code, uom_factor_snapshot, location_from_id, location_to_id, reason_code, user_id, occurred_at, reverses_move_id}`; `LineOut {id, line_no, item_id, qty, uom_code, uom_factor_snapshot, qty_base, expected_qty_base, weight_kg, note, moves: list[StockMoveOut]}`; shared fields `{id, number, display_number, status, external_ref, occurred_at, notes, source, ref_document_id, reversed_by_document_id, posted_at, posted_by, cancelled_at, version, created_at, updated_at, lines}`; `ReceiptOut {kind: Literal["receipt"], supplier_id, …}`; `ShipmentOut {kind: Literal["shipment"], customer_id, …}`; `AdjustmentOut {kind: Literal["adjustment"], reason_code, …}`; `DocumentOut = Annotated[ReceiptOut | ShipmentOut | AdjustmentOut, Field(discriminator="kind")]`; `DocumentSummaryOut {id, kind, status, number, display_number, partner_id, external_ref, occurred_at, line_count, version}`.
  - `DocumentFilters {kind?, status?, partner_id?, item_id?, occurred_from: AwareDatetime | None, occurred_to: AwareDatetime | None}`.
  - `DocumentService.create(uow, actor, kind, data) -> DocumentOut`: partner exists and is of the right kind (else `Unprocessable("document.partner_mismatch")`); per line: item exists (`NotFound("item")`), `uom_info[code].is_weight` → `Unprocessable("uom.weight_not_countable")`, `(item_id, uom_code)` in `factors_for` (`uom.not_defined_for_item`), decimal places ≤ `uom.precision` (`validation.failed`, `errors[].code = "precision"`); adjustments: reason active (`adjustment.reason_unknown`), `requires_note` with blank `notes` (`adjustment.reason_note_required`); receipts with `external_ref`: existing non-cancelled receipt from the same supplier with the same `lower(external_ref)` → `Conflict("receipt.duplicate_external_ref", extra={"existing_document_id": …})` (a racing insert's `23505` on `document_receipt_external_ref_uq` maps to the same); `expected_qty_base = expected_qty × current factor_to_base`; `occurred_at` default `utcnow()`; `line_no` 1..n; audit `create`.
  - `get(uow, id) -> DocumentOut` (moves per line when posted), `list(uow, filters, page) -> Page[DocumentSummaryOut]` (descending id, D20; `item_id` via `EXISTS` on lines), `patch(uow, actor, id, data) -> DocumentOut` (`draft` only → `Conflict("document.not_draft")`; version check D13; header fields partial; `lines` present → delete all lines and insert the new set with create's validation; `version += 1`; audit `update` with header diff + `"lines": {"from": n_old, "to": n_new}`), `delete(uow, actor, id) -> None` (`draft` only → `Conflict("document.immutable")`; audit `delete`).
  - Routes: `POST 🔑 /receipts`, `POST 🔑 /shipments`, `POST 🔑 /adjustments` (each `201 DocumentOut`, `Location: /api/v1/documents/{id}`), `GET /documents`, `GET /documents/{id}`, `PATCH 🔑 /documents/{id}`, `DELETE /documents/{id}`.
  - Partners in-use: `referenced_by_document(session, partner_id) -> bool` in `partners/repo.py` via a Core stub `table("document", column("partner_id"))` (`EXISTS`); `CustomerService.delete` / `SupplierService.delete` → `Conflict("customer.in_use")` / `Conflict("supplier.in_use")`.

- [ ] **Step 1: Write the failing tests**

```python
# tests/integration/test_document_drafts.py
def lines_json(*ls): return [{"item_id": str(i), "qty": q, "uom_code": u} for i, q, u in ls]

async def test_create_get_list_receipt_draft(client):
    item = await make_item(client); sup = await make_supplier(client)
    r = await client.post("/api/v1/receipts", json={"supplier_id": str(sup.id), "external_ref": "DN-1",
                          "lines": lines_json((item.id, "2", "carton"))}, headers=key())
    assert r.status_code == 201
    d = r.json()
    assert r.headers["Location"] == f"/api/v1/documents/{d['id']}"
    assert (d["kind"], d["status"], d["number"], d["display_number"], d["version"]) == ("receipt", "draft", None, None, 1)
    assert [(l["line_no"], l["qty"], l["qty_base"], l["uom_factor_snapshot"], l["moves"]) for l in d["lines"]] == [(1, "2", None, None, [])]
    assert (await client.get(f"/api/v1/documents/{d['id']}")).json()["supplier_id"] == str(sup.id)
    lst = (await client.get("/api/v1/documents", params={"kind": "receipt", "status": "draft", "item_id": str(item.id)})).json()
    assert [(x["id"], x["line_count"]) for x in lst["items"]] == [(d["id"], 1)]

async def test_idempotent_receipt_create_exactly_one_document(client):                     # spec test 6
    item = await make_item(client); sup = await make_supplier(client); k = key()
    body = {"supplier_id": str(sup.id), "lines": lines_json((item.id, "1", "carton"))}
    r1 = await client.post("/api/v1/receipts", json=body, headers=k)
    r2 = await client.post("/api/v1/receipts", json=body, headers=k)
    assert (r1.status_code, r2.status_code) == (201, 201) and r2.json() == r1.json()
    assert r2.headers["Idempotency-Replayed"] == "true"
    assert len((await client.get("/api/v1/documents")).json()["items"]) == 1
    assert_problem(await client.post("/api/v1/receipts", json={**body, "notes": "x"}, headers=k), 422, "idempotency.mismatch")
    assert_problem(await client.post("/api/v1/receipts", json=body), 428, "idempotency.required")

async def test_patch_replaces_lines_atomically_and_bumps_version(client):
    item = await make_item(client); sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton"), (item.id, "3", "roll")])
    r = await client.patch(f"/api/v1/documents/{doc.id}", json={"version": 1, "notes": "עודכן",
                           "lines": lines_json((item.id, "5", "unit"))}, headers=key())
    d = r.json()
    assert r.status_code == 200 and d["version"] == 2 and d["notes"] == "עודכן"
    assert [(l["line_no"], l["qty"], l["uom_code"]) for l in d["lines"]] == [(1, "5", "unit")]

async def test_patch_receipt_negative_qty_is_422(client):
    item = await make_item(client); sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    r = await client.patch(f"/api/v1/documents/{doc.id}", json={"version": 1, "lines": lines_json((item.id, "-1", "carton"))}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "lines", 0, "qty"]

async def test_two_clients_patch_same_draft_second_gets_version_conflict(client, second_user_client):   # spec test 7
    item = await make_item(client); sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    assert (await client.patch(f"/api/v1/documents/{doc.id}", json={"version": 1, "notes": "a"}, headers=key())).status_code == 200
    r = await second_user_client.patch(f"/api/v1/documents/{doc.id}", json={"version": 1, "notes": "b"}, headers=key())
    body = assert_problem(r, 409, "version.conflict")
    assert body["current_version"] == 2 and body["changed_by"] == str(ADMIN_ID) and body["changed_at"]

async def test_delete_draft(client):
    item = await make_item(client); sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    assert (await client.delete(f"/api/v1/documents/{doc.id}")).status_code == 204
    assert_problem(await client.get(f"/api/v1/documents/{doc.id}"), 404, "not_found")

async def test_receipt_with_customer_as_supplier_is_partner_mismatch(client):
    item = await make_item(client); cus = await make_customer(client)
    r = await client.post("/api/v1/receipts", json={"supplier_id": str(cus.id), "lines": lines_json((item.id, "1", "carton"))}, headers=key())
    assert_problem(r, 422, "document.partner_mismatch")

async def test_line_uom_not_defined_for_item_is_422(client):
    item = await make_item(client); sup = await make_supplier(client)                       # HIER_CARTON has no pallet
    r = await client.post("/api/v1/receipts", json={"supplier_id": str(sup.id), "lines": lines_json((item.id, "1", "pallet"))}, headers=key())
    assert_problem(r, 422, "uom.not_defined_for_item")

async def test_line_in_weight_uom_is_422(client):
    item = await make_item(client); sup = await make_supplier(client)
    r = await client.post("/api/v1/receipts", json={"supplier_id": str(sup.id), "lines": lines_json((item.id, "1", "kg"))}, headers=key())
    assert_problem(r, 422, "uom.weight_not_countable")

async def test_line_unknown_item_is_404(client):
    sup = await make_supplier(client)
    r = await client.post("/api/v1/receipts", json={"supplier_id": str(sup.id), "lines": lines_json((uuid7(), "1", "unit"))}, headers=key())
    assert assert_problem(r, 404, "not_found")["detail"] == "item"

async def test_line_qty_beyond_uom_precision_is_422(client):
    item = await make_item(client); sup = await make_supplier(client)                       # carton precision 0
    r = await client.post("/api/v1/receipts", json={"supplier_id": str(sup.id), "lines": lines_json((item.id, "1.5", "carton"))}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["code"] == "precision"

@pytest.mark.parametrize("reason", ["teleport", "inactive_one"])
async def test_adjustment_unknown_or_inactive_reason_is_422(client, reason):
    await client.post("/api/v1/adjustment-reasons", json={"code": "inactive_one", "name_he": "ל"}, headers=key())
    await client.patch("/api/v1/adjustment-reasons/inactive_one", json={"is_active": False}, headers=key())
    item = await make_item(client)
    r = await client.post("/api/v1/adjustments", json={"reason_code": reason, "lines": lines_json((item.id, "1", "unit"))}, headers=key())
    assert_problem(r, 422, "adjustment.reason_unknown")

async def test_adjustment_zero_qty_is_422(client):
    item = await make_item(client)
    r = await client.post("/api/v1/adjustments", json={"reason_code": "damage", "lines": lines_json((item.id, "0", "unit"))}, headers=key())
    assert_problem(r, 422, "validation.failed")

# tests/integration/test_in_use.py
async def test_delete_partner_and_reason_in_use_is_409(client):
    item = await make_item(client); sup = await make_supplier(client); cus = await make_customer(client)
    await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    await make_shipment(client, cus.id, [(item.id, "1", "carton")])
    await make_adjustment(client, "damage", [(item.id, "-1", "unit")])
    assert_problem(await client.delete(f"/api/v1/suppliers/{sup.id}"), 409, "supplier.in_use")
    assert_problem(await client.delete(f"/api/v1/customers/{cus.id}"), 409, "customer.in_use")
    assert_problem(await client.delete("/api/v1/adjustment-reasons/damage"), 409, "adjustment_reason.in_use")
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_document_drafts.py tests/integration/test_in_use.py -v` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.

### Task 4.5: `balances.py`, `post_document` (§7.3), `item_stat`, low-stock events

**Files:**
- Create: `backend/app/modules/ledger/ports.py`
- Modify: `backend/app/modules/ledger/balances.py` (SQL part), `repo.py`, `service.py`, `schemas.py`; `backend/app/modules/documents/service.py` (`DocumentPostingPort`, `DocumentService.post`), `backend/app/modules/documents/repo.py` (`lock`, `stamp_lines`); `backend/app/modules/catalog/service.py` (`reorder_points`); `backend/app/modules/outbox/events.py`; `backend/app/platform/types.py` (`DecimalStr` serializer); `backend/app/api/v1/documents.py`, `catalog.py`
- Test: `backend/tests/integration/test_posting.py`

**Interfaces:**
- Consumes: Task 4.2 pure functions, `numbering.allocate`, `LocationService.index`, `ItemService.factors_for`, `AuditService.record`, `OutboxService.emit`.
- Produces:
  - Events (`events.py`): `DocumentPosted(document_id: UUID, kind: str, number: int, item_ids: list[UUID], occurred_at: datetime)`; `DocumentReversed(document_id: UUID, reversal_document_id: UUID, kind: str)`; `ItemLowStock(item_id: UUID, available: Decimal, reorder_point: Decimal)`; `BalanceDrift(check_id: UUID, drift_count: int)`.
  - `ItemService.reorder_points(uow, item_ids: Sequence[UUID]) -> dict[UUID, Decimal]`.
  - `PostingPort(Protocol)` in `ledger/ports.py` (D10):
    - `async def lock(self, uow: UnitOfWork, doc_id: UUID) -> PostableDoc` — `SELECT … FROM document WHERE id = :id FOR UPDATE`; missing → `NotFound("document")`
    - `def assert_postable(self, doc: PostableDoc, ctx: TenantContext, *, expected_version: int) -> None` — Task 4.2 guard; on `version.conflict` adds D13 extras (the port pre-loads them in `lock`)
    - `async def snapshot(self, uow: UnitOfWork, doc: PostableDoc) -> PlanDocument` — re-reads lines and runs `ItemService.factors_for` **now** (§7.3 "snapshot NOW"); re-runs the duplicate-external-ref check for receipts; for reversals loads `original_moves` via `LedgerService.moves_for_document`
    - `def plan(self, doc: PlanDocument, ctx: TenantContext, locations: LocationIndex) -> list[MovePlan]`
    - `async def allocate_number(self, uow: UnitOfWork, kind: str) -> int`
    - `async def stamp_lines(self, uow: UnitOfWork, moves: Sequence[MovePlan]) -> None` — sets `document_line.uom_factor_snapshot`, `qty_base`, `location_from_id`, `location_to_id`
    - `async def mark_posted(self, uow: UnitOfWork, actor: Actor, doc: PostableDoc, number: int, item_ids: list[UUID]) -> None` — `status='posted'`, `posted_at`, `posted_by`, `number`, `version += 1`, audit `post`, emits `DocumentPosted`
    - `async def reorder_points(self, uow: UnitOfWork, item_ids: Sequence[UUID]) -> dict[UUID, Decimal]`
  - `balances.ensure_rows(session, keys: Sequence[BalanceKey], now: datetime) -> None` — one multi-row `INSERT INTO stock_balance (tenant_id, item_id, location_id, lot_id, on_hand, version, updated_at) VALUES (…in sorted order…) ON CONFLICT DO NOTHING`.
  - `balances.lock(session, keys: Sequence[BalanceKey]) -> dict[BalanceKey, Decimal]` — **one statement per key, in sorted order**: `SELECT on_hand FROM stock_balance WHERE tenant_id = :t AND item_id = :i AND location_id = :l AND lot_id = :lot FOR UPDATE NOWAIT`.
  - `balances.apply(session, key: BalanceKey, delta: Decimal, now: datetime) -> None` — `UPDATE stock_balance SET on_hand = on_hand + :d, version = version + 1, updated_at = :now WHERE <key>`.
  - `LedgerRepo.insert_move(session, m: MovePlan, *, tenant_id: UUID, document_id: UUID, user_id: UUID, occurred_at: datetime, idempotency_key: str) -> UUID`.
  - `LedgerService.refresh_stats(uow, item_ids: Sequence[UUID], reorder_points: Mapping[UUID, Decimal], now: datetime) -> list[ItemLowStock]`:

```sql
INSERT INTO item_stat (tenant_id, item_id, on_hand, reserved, available, last_move_at, updated_at)
SELECT b.tenant_id, b.item_id, SUM(b.on_hand), 0, SUM(b.on_hand), :now, :now
  FROM stock_balance b JOIN location l ON l.id = b.location_id AND l.kind = 'internal'
 WHERE b.item_id = ANY(:ids)
 GROUP BY b.tenant_id, b.item_id
ON CONFLICT (tenant_id, item_id) DO UPDATE
   SET on_hand = EXCLUDED.on_hand,
       available = EXCLUDED.on_hand - item_stat.reserved,
       last_move_at = EXCLUDED.last_move_at,
       updated_at = EXCLUDED.updated_at
RETURNING item_id, available, low_since;
```

    then `low_stock_changes(rows, reorder_points, now)` → `UPDATE item_stat SET low_since = :v WHERE tenant_id = :t AND item_id = :i` per change → one `ItemLowStock` per newly-low item. (The `low_since` returned is the pre-update value, so `RETURNING` gives "stats before" for the debounce and `available` gives "stats after".)
  - `LedgerService.post_document(uow, ctx, actor, doc_id, *, version: int, port: PostingPort) -> PostResult` where `PostResult(document_id: UUID, number: int, move_ids: list[UUID])`. **Step order — §7.3, verbatim in behaviour:**
    1. `doc = await port.lock(uow, doc_id)` — `SELECT … FOR UPDATE`
    2. `port.assert_postable(doc, ctx, expected_version=version)`
    3. `pdoc = await port.snapshot(uow, doc)` — factors snapshotted now
    4. `locations = await LocationService.index(uow)`; `moves = port.plan(pdoc, ctx, locations)`
    5. `deltas = aggregate_by_balance_key(ctx.tenant_id, moves)` — keys sorted
    6. `await balances.ensure_rows(session, list(deltas), now)` — upsert, sorted
    7. `rows = await balances.lock(session, list(deltas))` — `FOR UPDATE NOWAIT`, sorted
    8. for each `(key, delta)` in order: `assert_not_negative(rows[key], delta, location_kind=locations.kind_of[key.location_id], ctx=ctx, item_id=key.item_id, location_id=key.location_id)` then `await balances.apply(session, key, delta, now)`
    9. `number = await port.allocate_number(uow, doc.kind)` — counter `FOR UPDATE`; the global lock order is therefore document → balances (sorted) → counter → item_stat
    10. for each move: `await LedgerRepo.insert_move(…, idempotency_key=f"{doc.id}:{m.line_id}")`; then `await port.stamp_lines(uow, moves)`
    11. `low = await LedgerService.refresh_stats(uow, item_ids, await port.reorder_points(uow, item_ids), now)` — internal locations only
    12. `await port.mark_posted(uow, actor, doc, number, item_ids)` — status, posted_at/by, version+1, audit `post`, `DocumentPosted`
    13. `for e in low: await OutboxService.emit(uow, e)`
    - Error mapping: steps 6–13 run inside `try/except DBAPIError as e`; `getattr(e.orig, "sqlstate", None) == "55P03"` → `raise Conflict("stock.busy")` (the UoW rolls back; the idempotency claim is released per D4). Every other error re-raises.
  - `DocumentService.post(uow, ctx, actor, doc_id, data: VersionIn) -> DocumentOut` = `LedgerService.post_document(…, port=DocumentPostingPort())` then `get`. Route `POST 🔑 /documents/{id}/post` → `200 DocumentOut`.
  - `GET /items/{id}/availability` is implemented here (needed by the `on_hand` test helper); its shape is `AvailabilityOut` from Task 4.7, which adds its dedicated tests.

- [ ] **Step 1: Write the failing tests**

```python
# tests/integration/test_posting.py
async def test_first_receipt_of_new_item_creates_balance(client, migrator_engine):                       # spec test 2
    item = await make_item(client); sup = await make_supplier(client)
    assert await fetch(migrator_engine, "SELECT 1 FROM stock_balance WHERE item_id = :i", i=item.id) == []
    doc = await make_receipt(client, sup.id, [(item.id, "2", "carton")])
    assert (await post_doc(client, doc)).status_code == 200
    rows = await fetch(migrator_engine, "SELECT b.on_hand FROM stock_balance b JOIN location l ON l.id = b.location_id "
                                        "WHERE b.item_id = :i AND l.is_default", i=item.id)
    assert [r.on_hand for r in rows] == [Decimal("500")]                              # 2 × 250

async def test_post_receipt_full_effects_in_one_transaction(client, migrator_engine):                   # spec test 3
    item = await make_item(client); sup = await make_supplier(client)
    d1 = await make_receipt(client, sup.id, [(item.id, "2", "carton")])
    d2 = await make_receipt(client, sup.id, [(item.id, "1", "roll")])
    r1 = await post_doc(client, d1); r2 = await post_doc(client, d2)
    adj = await make_adjustment(client, "count_error", [(item.id, "5", "unit")]); r3 = await post_doc(client, adj)
    assert [(r.json()["status"], r.json()["number"], r.json()["display_number"]) for r in (r1, r2, r3)] == [
        ("posted", 1, "RCT-000001"), ("posted", 2, "RCT-000002"), ("posted", 1, "ADJ-000001")]
    [line] = r1.json()["lines"]; [m] = line["moves"]
    assert (line["uom_factor_snapshot"], line["qty_base"]) == ("250", "500")
    assert (m["qty_display"], m["qty_base"], m["uom_code"], m["uom_factor_snapshot"]) == ("2", "500", "carton", "250")
    locs = {l["kind"]: l["id"] for l in (await client.get("/api/v1/locations")).json()["items"]}
    assert (m["location_from_id"], m["location_to_id"]) == (locs["supplier"], locs["internal"])
    assert await on_hand(client, item.id) == "530"                                     # 500 + 25 + 5
    stat = await fetch(migrator_engine, "SELECT on_hand FROM item_stat WHERE item_id = :i", i=item.id)
    assert stat[0].on_hand == Decimal("530")
    assert [p["document_id"] for p in await outbox_payloads("document.posted")] == [str(d1.id), str(d2.id), str(adj.id)]
    assert await audit_actions("document", d1.id) == ["create", "post"]

async def test_shipment_exceeding_available_is_422_then_allowed_by_rule(client):                         # spec test 4
    item = await make_item(client); cus = await make_customer(client)
    await stock_in(client, item.id, "1", "carton")                                      # 250
    shp = await make_shipment(client, cus.id, [(item.id, "2", "carton")])
    body = assert_problem(await post_doc(client, shp), 422, "stock.negative")
    assert body["item_id"] == str(item.id) and body["resulting_on_hand"] == "-250"
    assert (await client.patch("/api/v1/tenant/rules", json={"allow_negative_stock": True}, headers=key())).status_code == 200
    assert (await post_doc(client, shp)).status_code == 200                              # failed post did not bump version
    assert await on_hand(client, item.id) == "-250"

async def test_adjustment_negative_reduces_stock_and_other_requires_note(client):                        # spec test 5
    item = await make_item(client); await stock_in(client, item.id, "2", "carton")        # 500
    r = await post_doc(client, await make_adjustment(client, "damage", [(item.id, "-10", "unit")]))
    assert r.status_code == 200 and await on_hand(client, item.id) == "490"
    [m] = r.json()["lines"][0]["moves"]
    locs = {l["kind"]: l["id"] for l in (await client.get("/api/v1/locations")).json()["items"]}
    assert (m["location_from_id"], m["location_to_id"], m["qty_base"]) == (locs["internal"], locs["adjustment"], "10")
    r = await client.post("/api/v1/adjustments", json={"reason_code": "other",
                          "lines": [{"item_id": str(item.id), "qty": "-1", "uom_code": "unit"}]}, headers=key())
    assert_problem(r, 422, "adjustment.reason_note_required")

async def test_low_stock_event_once_per_crossing(client):
    item = await make_item(client, reorder_point="300"); cus = await make_customer(client)
    await stock_in(client, item.id, "2", "carton")                                      # 500 ≥ 300 → no event
    for qty, uom in (("1", "carton"), ("4", "roll")):                                   # 250 (< 300, event) then 150 (still low)
        assert (await post_doc(client, await make_shipment(client, cus.id, [(item.id, qty, uom)]))).status_code == 200
    assert len(await outbox_payloads("item.low_stock")) == 1
    await stock_in(client, item.id, "1", "carton")                                      # 400 → low_since cleared
    await post_doc(client, await make_shipment(client, cus.id, [(item.id, "1", "carton")]))   # 150 → second event
    events = await outbox_payloads("item.low_stock")
    assert len(events) == 2 and events[-1] == {"item_id": str(item.id), "available": "150", "reorder_point": "300"}

async def test_posting_snapshots_factor_at_post_time(client):
    item = await make_item(client); sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    await client.put(f"/api/v1/items/{item.id}/units", json={"version": 1, "units": [
        {"uom_code": "unit"}, {"uom_code": "roll", "parent_uom_code": "unit", "factor_to_parent": "25"},
        {"uom_code": "carton", "parent_uom_code": "roll", "factor_to_parent": "12"}]}, headers=key())
    assert (await post_doc(client, doc)).json()["lines"][0]["uom_factor_snapshot"] == "300"
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_posting.py -v` → FAIL.
- [ ] **Step 3: Implement.** Decimal rendering: one `DecimalStr` serializer in `app/platform/types.py` (`format(d.normalize(), "f")`, never exponent notation) applied to every Decimal field of every `*Out` (via the `Qty`/`QtyNonNeg`/`QtySigned`/`Money`/`Factor` aliases' `PlainSerializer`). If Phase 1 already fixed another rendering, change the literals in Phase 2–4 tests once, here, and note it in the ledger. Migrator-side SQL checks compare `Decimal` values, which are rendering-independent.
- [ ] **Step 4: Run** → PASS.

### Task 4.6: Approve, cancel, reverse; state machine

**Files:**
- Modify: `backend/app/modules/documents/service.py`, `backend/app/modules/ledger/service.py` (`moves_for_document`), `backend/app/api/v1/documents.py`
- Test: `backend/tests/integration/test_document_states.py`, `backend/tests/integration/test_reverse.py`

**Interfaces:**
- Produces:
  - `DocumentService.approve(uow, ctx, actor, id, data: VersionIn) -> DocumentOut` — `draft` only (else `document.not_draft`); version check; `status = approved`; `version += 1`; audit `update` diff `{"status": {"from": "draft", "to": "approved"}}`; allowed with the rule off (D12).
  - `cancel(uow, ctx, actor, id, data: VersionIn) -> DocumentOut` — `draft|approved → cancelled`, else `document.immutable`; version check; `cancelled_at/by`; audit `cancel`.
  - `reverse(uow, ctx, actor, id) -> DocumentOut` (D11): lock the original `FOR UPDATE`; not `posted` → `document.immutable`; `reversed_by_document_id` set → `document.already_reversed`; insert reversal document (`draft`, same kind and partner, `source="reversal"`, `ref_document_id`, `external_ref NULL`) + lines copied 1:1; `LedgerService.post_document(…, doc_id=reversal.id, version=1, port=…)`; set `original.reversed_by_document_id`; audit `reverse` on the original; emit `DocumentReversed(document_id=original.id, reversal_document_id=reversal.id, kind)`. Returns the reversal.
  - `LedgerService.moves_for_document(uow, document_id) -> list[OriginalMove]` (ordered by the line's `line_no`).
  - Routes: `POST 🔑 /documents/{id}/approve`, `POST 🔑 /documents/{id}/cancel` (body `VersionIn`), `POST 🔑 /documents/{id}/reverse` (no body) → `200 DocumentOut`.

- [ ] **Step 1: Write the failing tests**

```python
# tests/integration/test_document_states.py
async def posted_receipt(client):
    item = await make_item(client); sup = await make_supplier(client)
    return (await post_doc(client, await make_receipt(client, sup.id, [(item.id, "1", "carton")]))).json()

async def draft_receipt(client):
    item = await make_item(client); sup = await make_supplier(client)
    return item, await make_receipt(client, sup.id, [(item.id, "1", "carton")])

async def test_post_twice_is_already_posted(client):
    d = await posted_receipt(client)
    r = await client.post(f"/api/v1/documents/{d['id']}/post", json={"version": d["version"]}, headers=key())
    assert_problem(r, 409, "document.already_posted")

async def test_patch_posted_document_is_not_draft(client):
    d = await posted_receipt(client)
    r = await client.patch(f"/api/v1/documents/{d['id']}", json={"version": d["version"], "notes": "x"}, headers=key())
    assert_problem(r, 409, "document.not_draft")

async def test_delete_and_cancel_posted_are_immutable(client):
    d = await posted_receipt(client)
    assert_problem(await client.delete(f"/api/v1/documents/{d['id']}"), 409, "document.immutable")
    r = await client.post(f"/api/v1/documents/{d['id']}/cancel", json={"version": d["version"]}, headers=key())
    assert_problem(r, 409, "document.immutable")

async def test_post_stale_version_is_409(client):
    _, doc = await draft_receipt(client)
    r = await client.post(f"/api/v1/documents/{doc.id}/post", json={"version": 7}, headers=key())
    assert assert_problem(r, 409, "version.conflict")["current_version"] == 1

async def test_post_without_lines_is_422(client):
    sup = await make_supplier(client)
    assert_problem(await post_doc(client, await make_receipt(client, sup.id, [])), 422, "document.no_lines")

async def test_post_with_inactive_item_is_422(client):
    item, doc = await draft_receipt(client)
    await client.patch(f"/api/v1/items/{item.id}", json={"version": 1, "is_active": False}, headers=key())
    assert_problem(await post_doc(client, doc), 422, "document.item_inactive")

async def test_approval_rule_requires_approve_before_post(client):
    await client.patch("/api/v1/tenant/rules", json={"require_approval_before_post": True}, headers=key())
    _, doc = await draft_receipt(client)
    assert_problem(await post_doc(client, doc), 422, "document.approval_required")
    r = await client.post(f"/api/v1/documents/{doc.id}/approve", json={"version": 1}, headers=key())
    assert (r.json()["status"], r.json()["version"]) == ("approved", 2)
    r = await client.post(f"/api/v1/documents/{doc.id}/post", json={"version": 2}, headers=key())
    assert r.status_code == 200 and r.json()["status"] == "posted"

async def test_cancel_draft(client):
    _, doc = await draft_receipt(client)
    r = await client.post(f"/api/v1/documents/{doc.id}/cancel", json={"version": 1}, headers=key())
    assert r.status_code == 200 and r.json()["status"] == "cancelled" and r.json()["cancelled_at"]

async def test_reverse_draft_is_immutable(client):
    _, doc = await draft_receipt(client)
    assert_problem(await client.post(f"/api/v1/documents/{doc.id}/reverse", headers=key()), 409, "document.immutable")

async def test_duplicate_delivery_note_blocked_until_first_cancelled(client):                            # spec test 9
    item = await make_item(client); sup = await make_supplier(client); other = await make_supplier(client, name="ספק ב")
    first = await make_receipt(client, sup.id, [(item.id, "1", "carton")], external_ref="DN-1001")
    body = {"supplier_id": str(sup.id), "external_ref": "dn-1001",
            "lines": [{"item_id": str(item.id), "qty": "1", "uom_code": "carton"}]}
    r = await client.post("/api/v1/receipts", json=body, headers=key())
    assert assert_problem(r, 409, "receipt.duplicate_external_ref")["existing_document_id"] == str(first.id)
    assert (await client.post("/api/v1/receipts", json={**body, "supplier_id": str(other.id)}, headers=key())).status_code == 201
    assert (await client.post(f"/api/v1/documents/{first.id}/cancel", json={"version": 1}, headers=key())).status_code == 200
    r = await client.post("/api/v1/receipts", json=body, headers=key())
    assert r.status_code == 201
    r = await client.post(f"/api/v1/documents/{r.json()['id']}/post", json={"version": 1}, headers=key())
    assert r.status_code == 200

# tests/integration/test_reverse.py
async def test_reverse_mirrors_moves_restores_balances_and_blocks_second(client):                         # spec test 10
    item = await make_item(client); cus = await make_customer(client)
    await stock_in(client, item.id, "4", "carton")                                      # 1000
    shp = (await post_doc(client, await make_shipment(client, cus.id, [(item.id, "1", "carton")]))).json()
    assert await on_hand(client, item.id) == "750"
    r = await client.post(f"/api/v1/documents/{shp['id']}/reverse", headers=key())
    rev = r.json()
    assert r.status_code == 200
    assert (rev["kind"], rev["source"], rev["status"], rev["ref_document_id"], rev["number"]) == (
        "shipment", "reversal", "posted", shp["id"], 2)
    [orig_move] = shp["lines"][0]["moves"]; [rev_move] = rev["lines"][0]["moves"]
    assert (rev_move["location_from_id"], rev_move["location_to_id"]) == (orig_move["location_to_id"], orig_move["location_from_id"])
    assert (rev_move["qty_base"], rev_move["reverses_move_id"]) == ("250", orig_move["id"])
    assert await on_hand(client, item.id) == "1000"
    assert (await client.get(f"/api/v1/documents/{shp['id']}")).json()["reversed_by_document_id"] == rev["id"]
    assert_problem(await client.post(f"/api/v1/documents/{shp['id']}/reverse", headers=key()), 409, "document.already_reversed")
    assert [p["reversal_document_id"] for p in await outbox_payloads("document.reversed")] == [rev["id"]]

async def test_reverse_receipt_after_stock_left_is_stock_negative(client):
    item = await make_item(client); cus = await make_customer(client); sup = await make_supplier(client)
    rct = (await post_doc(client, await make_receipt(client, sup.id, [(item.id, "1", "carton")]))).json()
    await post_doc(client, await make_shipment(client, cus.id, [(item.id, "1", "carton")]))
    assert_problem(await client.post(f"/api/v1/documents/{rct['id']}/reverse", headers=key()), 422, "stock.negative")
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_document_states.py tests/integration/test_reverse.py -v` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.

### Task 4.7: Item stock views, `/moves`, `/audit`, `sku_locked`, `item.in_use`

**Files:**
- Modify: `backend/app/modules/ledger/repo.py`, `service.py`, `schemas.py`; `backend/app/modules/audit/service.py` (`list`); `backend/app/modules/catalog/service.py` (`sku_locked`); `backend/app/api/v1/catalog.py`, `ledger.py`, `router.py`; `backend/app/platform/messages.py` (`EXPLAIN_LABELS = {"on_hand": "במלאי", "reserved": "שמור", "available": "זמין"}`)
- Create: `backend/app/api/v1/admin.py` (`/audit` here; Task 4.8 adds the ledger admin routes)
- Test: `backend/tests/integration/test_item_stock_views.py`, `backend/tests/integration/test_moves_audit.py`

**Interfaces:**
- Produces:
  - `AvailabilityOut {item_id, base_uom_code, display_uom_code, on_hand, reserved, available, on_hand_display, reserved_display, available_display, locations: list[LocationQtyOut]}`; `LocationQtyOut {location_id, name, on_hand, on_hand_display}` (internal locations that have a balance row). Display values use the **current** display factor, `uom.precision` and the display `item_uom.rounding`.
  - `ExplainRow {label_he: str, qty_base: Decimal, qty_display: Decimal}`; `ExplainNumber {available: Decimal, available_display: Decimal, arithmetic: list[ExplainRow], reservations: list[dict[str, str]], last_moves: list[StockMoveOut]}` — rows `on_hand`, `reserved`, `available` (labels from `EXPLAIN_LABELS`), `reservations` always `[]` in EX1, `last_moves` = newest 10.
  - `MoveFilters {item_id?, document_id?, document_kind?, user_id?, location_id? (matches from or to), occurred_from?, occurred_to?}`.
  - `LedgerService.availability(uow, item_id) -> AvailabilityOut`, `explain(uow, item_id) -> ExplainNumber`, `item_moves(uow, item_id, page) -> Page[StockMoveOut]`, `list_moves(uow, filters, page) -> Page[StockMoveOut]` (descending id, D20; `document_kind` and `document_number` via a Core stub join on `document` in `ledger/repo.py`), `item_has_moves(uow, item_id) -> bool`. Moves always render from their own `uom_code`/`qty_display`/`uom_factor_snapshot` — never re-read from `item_uom`.
  - `AuditFilters {entity: AuditEntity, entity_id: UUID}` (both required); `AuditOut {id, entity, entity_id, action, diff, user_id, request_id, at}`; `AuditService.list(uow, filters, page) -> Page[AuditOut]` (descending).
  - `ItemService.patch`: `sku` changes and `LedgerService.item_has_moves` → `Conflict("item.sku_locked")`. `ItemService.delete`: FK from `document_line`/`stock_move`/`stock_balance` → `Conflict("item.in_use", detail="set is_active=false")` (mapping from Task 2.4, now exercised).
  - Routes: `GET /items/{id}/availability`, `GET /items/{id}/moves`, `GET /items/{id}/explain`, `GET /moves`, `GET /audit`.

- [ ] **Step 1: Write the failing tests**

```python
# tests/integration/test_item_stock_views.py
async def test_uom_factor_edit_leaves_posted_moves_unchanged(client):                                      # spec test 8
    item = await make_item(client); sup = await make_supplier(client)
    doc = (await post_doc(client, await make_receipt(client, sup.id, [(item.id, "4", "carton")]))).json()
    r = await client.put(f"/api/v1/items/{item.id}/units", json={"version": 1, "units": [
        {"uom_code": "unit"}, {"uom_code": "roll", "parent_uom_code": "unit", "factor_to_parent": "25"},
        {"uom_code": "carton", "parent_uom_code": "roll", "factor_to_parent": "12"}]}, headers=key())
    assert r.status_code == 200
    [m] = (await client.get(f"/api/v1/items/{item.id}/moves")).json()["items"]
    assert (m["qty_display"], m["uom_code"], m["uom_factor_snapshot"], m["qty_base"]) == ("4", "carton", "250", "1000")
    line = (await client.get(f"/api/v1/documents/{doc['id']}")).json()["lines"][0]
    assert (line["uom_factor_snapshot"], line["qty_base"]) == ("250", "1000")
    a = (await client.get(f"/api/v1/items/{item.id}/availability")).json()
    assert (a["on_hand"], a["on_hand_display"]) == ("1000", "3")                          # 1000 / 300, precision 0, nearest

async def test_availability_shape_with_location_breakdown(client):
    item = await make_item(client); await stock_in(client, item.id, "2", "carton")
    a = (await client.get(f"/api/v1/items/{item.id}/availability")).json()
    assert {k: a[k] for k in ("on_hand", "reserved", "available", "on_hand_display", "display_uom_code")} == {
        "on_hand": "500", "reserved": "0", "available": "500", "on_hand_display": "2", "display_uom_code": "carton"}
    assert [(l["name"], l["on_hand"], l["on_hand_display"]) for l in a["locations"]] == [("מחסן ראשי", "500", "2")]

async def test_explain_arithmetic_and_last_10_moves(client):
    item = await make_item(client)
    for _ in range(12):
        await stock_in(client, item.id, "1", "unit")
    e = (await client.get(f"/api/v1/items/{item.id}/explain")).json()
    assert e["available"] == "12" and e["reservations"] == []
    assert [(r["label_he"], r["qty_base"]) for r in e["arithmetic"]] == [("במלאי", "12"), ("שמור", "0"), ("זמין", "12")]
    assert len(e["last_moves"]) == 10 and e["last_moves"][0]["id"] > e["last_moves"][-1]["id"]

async def test_sku_change_after_moves_is_locked(client):
    item = await make_item(client); await stock_in(client, item.id, "1", "unit")
    r = await client.patch(f"/api/v1/items/{item.id}", json={"version": 1, "sku": "NEW-SKU"}, headers=key())
    assert_problem(r, 409, "item.sku_locked")

async def test_delete_item_referenced_by_document_is_in_use(client):
    item = await make_item(client); sup = await make_supplier(client)
    await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    assert "is_active=false" in assert_problem(await client.delete(f"/api/v1/items/{item.id}"), 409, "item.in_use")["detail"]

# tests/integration/test_moves_audit.py
async def test_moves_filters(client):
    item = await make_item(client); cus = await make_customer(client)
    await stock_in(client, item.id, "2", "carton")
    await post_doc(client, await make_shipment(client, cus.id, [(item.id, "1", "carton")]))
    r = await client.get("/api/v1/moves", params={"item_id": str(item.id), "document_kind": "shipment"})
    assert [(m["document_kind"], m["qty_base"], m["document_number"]) for m in r.json()["items"]] == [("shipment", "250", "SHP-000001")]
    assert len((await client.get("/api/v1/moves", params={"item_id": str(item.id)})).json()["items"]) == 2

async def test_audit_requires_entity_and_lists_document_history(client):
    assert_problem(await client.get("/api/v1/audit"), 422, "validation.failed")
    item = await make_item(client); sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")]); await post_doc(client, doc)
    r = await client.get("/api/v1/audit", params={"entity": "document", "entity_id": str(doc.id)})
    assert [a["action"] for a in r.json()["items"]] == ["post", "create"]
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_item_stock_views.py tests/integration/test_moves_audit.py -v` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.

### Task 4.8: `rebuild.py` and `/admin/ledger/rebuild|checks`

**Files:**
- Create: `backend/app/modules/ledger/rebuild.py`
- Modify: `backend/app/modules/ledger/service.py`, `schemas.py`, `backend/app/api/v1/admin.py`
- Test: `backend/tests/integration/test_rebuild.py`

**Interfaces:**
- Produces:
  - `DriftRow {item_id, location_id, lot_id, ledger_on_hand: Decimal, balance_on_hand: Decimal}`; `BalanceCheckOut {id, run_at, drift: list[DriftRow], drift_count, triggered_by}`.
  - `compute_drift(session: AsyncSession) -> list[DriftRow]` — §7.4 (RLS on `stock_move`/`stock_balance` limits it to the bound tenant; `pplus_app` has `TEMP` through `PUBLIC`):

```sql
CREATE TEMP TABLE ledger_calc ON COMMIT DROP AS
SELECT item_id, location_id, lot_id, SUM(delta) AS on_hand
  FROM (SELECT item_id, location_to_id AS location_id,
               COALESCE(lot_id, '00000000-0000-0000-0000-000000000000'::uuid) AS lot_id, qty_base AS delta
          FROM stock_move
        UNION ALL
        SELECT item_id, location_from_id,
               COALESCE(lot_id, '00000000-0000-0000-0000-000000000000'::uuid), -qty_base
          FROM stock_move) m
 GROUP BY item_id, location_id, lot_id;

SELECT COALESCE(l.item_id, b.item_id)         AS item_id,
       COALESCE(l.location_id, b.location_id) AS location_id,
       COALESCE(l.lot_id, b.lot_id)           AS lot_id,
       COALESCE(l.on_hand, 0)                 AS ledger_on_hand,
       COALESCE(b.on_hand, 0)                 AS balance_on_hand
  FROM ledger_calc l
  FULL OUTER JOIN stock_balance b USING (item_id, location_id, lot_id)
 WHERE COALESCE(l.on_hand, 0) <> COALESCE(b.on_hand, 0)
 ORDER BY 1, 2, 3;
```

  - `LedgerService.rebuild(uow, actor, triggered_by: Literal["manual","scheduled"] = "manual") -> BalanceCheckOut`: `compute_drift` → insert `balance_check` (`run_at = utcnow()`, `drift` as JSON with Decimal strings) → `BalanceDrift(check_id, drift_count)` only when `drift_count > 0`. **Never** writes `stock_balance`.
  - `LedgerService.list_checks(uow) -> Page[BalanceCheckOut]` (newest 20, D20).
  - Routes: `POST 🔑 /admin/ledger/rebuild` → `200 BalanceCheckOut`; `GET /admin/ledger/checks`.

- [ ] **Step 1: Write the failing tests**

```python
async def test_rebuild_clean_ledger_reports_zero_drift(client):
    item = await make_item(client); await stock_in(client, item.id, "2", "carton")
    r = await client.post("/api/v1/admin/ledger/rebuild", headers=key())
    assert r.status_code == 200 and (r.json()["drift_count"], r.json()["drift"]) == (0, [])
    assert await outbox_payloads("balance.drift") == []

async def test_rebuild_reports_exactly_the_tampered_row(client, migrator_engine):                         # spec test 14, part b
    item = await make_item(client); await stock_in(client, item.id, "2", "carton")
    main = next(l["id"] for l in (await client.get("/api/v1/locations")).json()["items"] if l["is_default"])
    await execute(migrator_engine, "UPDATE stock_balance SET on_hand = on_hand + 1 WHERE item_id = :i AND location_id = :l", i=item.id, l=main)
    c = (await client.post("/api/v1/admin/ledger/rebuild", headers=key())).json()
    assert c["drift_count"] == 1
    assert c["drift"] == [{"item_id": str(item.id), "location_id": main, "lot_id": "00000000-0000-0000-0000-000000000000",
                           "ledger_on_hand": "500", "balance_on_hand": "501"}]
    assert [p["drift_count"] for p in await outbox_payloads("balance.drift")] == [1]
    rows = await fetch(migrator_engine, "SELECT on_hand FROM stock_balance WHERE item_id = :i AND location_id = :l", i=item.id, l=main)
    assert rows[0].on_hand == Decimal("501")                                              # never auto-corrected

async def test_checks_lists_newest_first(client):
    for _ in range(2):
        await client.post("/api/v1/admin/ledger/rebuild", headers=key())
    items = (await client.get("/api/v1/admin/ledger/checks")).json()["items"]
    assert len(items) == 2 and items[0]["run_at"] >= items[1]["run_at"]
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_rebuild.py -v` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.

### Task 4.9: Concurrency (100× opposite order), immutability, Hypothesis rebuild

**Files:**
- Test: `backend/tests/integration/test_concurrency.py`, `backend/tests/integration/test_immutability.py`, `backend/tests/integration/test_rebuild_property.py`
- Modify only if a test exposes a bug: `backend/app/modules/ledger/balances.py`, `service.py`

**Interfaces:** Consumes Tasks 4.4–4.8. The app under test uses its pooled engine (`DB_POOL_SIZE=5`), so the two `asyncio.gather`ed ASGI requests run on **two real Postgres connections**, each in its own UoW transaction (plus the short idempotency-claim transactions of D4).

- [ ] **Step 1: Write the tests**

```python
# tests/integration/test_concurrency.py                                                                  # spec test 11
async def test_opposite_order_documents_never_deadlock(client, migrator_engine):
    deadlocks_at_start = (await fetch(migrator_engine, "SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()"))[0].deadlocks
    a = await make_item(client, sku="CC-A", display="unit", units=None)
    b = await make_item(client, sku="CC-B", display="unit", units=None)
    sup = await make_supplier(client); cus = await make_customer(client)
    for it in (a, b):
        await stock_in(client, it.id, "1000", "unit")
    ok_r = ok_s = 0
    for _ in range(100):
        rct = await make_receipt(client, sup.id, [(a.id, "1", "unit"), (b.id, "1", "unit")])
        shp = await make_shipment(client, cus.id, [(b.id, "1", "unit"), (a.id, "1", "unit")])
        r1, r2 = await asyncio.gather(post_doc(client, rct), post_doc(client, shp))
        for r in (r1, r2):
            assert r.status_code in (200, 409), r.text                                  # a deadlock (40P01) would surface as 500
            if r.status_code == 409:
                assert r.json()["code"] == "stock.busy"
        assert 200 in (r1.status_code, r2.status_code)                                   # sorted locks: the first locker always wins
        ok_r += r1.status_code == 200; ok_s += r2.status_code == 200
    expected = str(1000 + ok_r - ok_s)
    assert (await on_hand(client, a.id), await on_hand(client, b.id)) == (expected, expected)
    assert (await client.post("/api/v1/admin/ledger/rebuild", headers=key())).json()["drift_count"] == 0
    deadlocks_now = (await fetch(migrator_engine, "SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()"))[0].deadlocks
    assert deadlocks_now == deadlocks_at_start

async def test_held_balance_lock_yields_exactly_one_stock_busy(client, app_engine, seeded_tenant):
    item = await make_item(client, display="unit", units=None); await stock_in(client, item.id, "10", "unit")
    cus = await make_customer(client); shp = await make_shipment(client, cus.id, [(item.id, "1", "unit")])
    async with app_engine.connect() as conn, conn.begin():
        await conn.execute(text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(seeded_tenant)})
        await conn.execute(text("SELECT on_hand FROM stock_balance WHERE item_id = :i FOR UPDATE"), {"i": item.id})
        assert_problem(await post_doc(client, shp), 409, "stock.busy")
    r = await post_doc(client, shp)                                                      # same version, fresh key, lock released
    assert r.status_code == 200 and await on_hand(client, item.id) == "9"

# tests/integration/test_immutability.py                                                                 # spec test 12
async def test_stock_move_update_and_delete_fail(client, uow_factory, migrator_engine, seeded_tenant):
    item = await make_item(client, display="unit", units=None); await stock_in(client, item.id, "1", "unit")
    for sql in ("UPDATE stock_move SET qty_base = 2", "DELETE FROM stock_move"):
        with pytest.raises(DBAPIError) as e:                                             # app role: no grant
            async with uow_factory(seeded_tenant) as uow:
                await uow.session.execute(text(sql))
        assert e.value.orig.sqlstate == "42501"
        with pytest.raises(DBAPIError) as e:                                             # owner: trigger
            await execute(migrator_engine, sql)
        assert e.value.orig.sqlstate == "P0001"
    assert [r.qty_base for r in await fetch(migrator_engine, "SELECT qty_base FROM stock_move")] == [Decimal("1")]

# tests/integration/test_rebuild_property.py                                                             # spec test 14, part a
OPS = st.lists(st.tuples(st.sampled_from(["receipt", "shipment", "adjustment"]), st.integers(0, 1),
                         st.integers(1, 40), st.sampled_from(["unit", "roll"])), min_size=1, max_size=50)

@settings(max_examples=int(os.environ.get("HYPOTHESIS_EXAMPLES", "5")), deadline=None,
          suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(ops=OPS)
async def test_random_posted_documents_leave_zero_drift(client, ops):
    items = await ensure_items(client, ["RP-0", "RP-1"])           # idempotent by sku; unit → roll 25, display unit
    sup, cus = await ensure_partners(client)
    await client.patch("/api/v1/tenant/rules", json={"allow_negative_stock": True}, headers=key())
    for kind, idx, qty, uom in ops:                                # N ≤ 50 posted documents per example
        line = [(items[idx].id, str(qty), uom)]
        if kind == "receipt":
            doc = await make_receipt(client, sup.id, line)
        elif kind == "shipment":
            doc = await make_shipment(client, cus.id, line)
        else:
            doc = await make_adjustment(client, "count_error", [(items[idx].id, str(qty if qty % 2 else -qty), uom)])
        assert (await post_doc(client, doc)).status_code == 200
    assert (await client.post("/api/v1/admin/ledger/rebuild", headers=key())).json()["drift_count"] == 0
```

(Async `@given` runs through pytest-asyncio's Hypothesis support. CI leaves `HYPOTHESIS_EXAMPLES` unset → 5 examples × ≤ 50 documents.)

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_concurrency.py tests/integration/test_immutability.py tests/integration/test_rebuild_property.py -v` → expected PASS (the behaviour exists since Task 4.5).
- [ ] **Step 3: Prove the concurrency test can fail.** Temporarily make `aggregate_by_balance_key` return keys in reverse order for receipts only; run `uv run pytest tests/integration/test_concurrency.py::test_opposite_order_documents_never_deadlock -v` → FAIL (a `500` or a deadlock-count increase). Restore; run again → PASS. Record both outcomes in the ledger.

### Task 4.10: Seed opening adjustment, ADRs 0002/0003, API tour, coverage gate, Phase 4 Done-when

**Files:**
- Modify: `backend/app/seed/data/items.yaml` (`opening` section), `backend/app/seed/loader.py` (section `opening`, D21)
- Create: `docs/adr/0002-ledger-locking.md`, `docs/adr/0003-uom-hierarchy.md`
- Create: `backend/scripts/coverage_gate.py`; Modify: `backend/Makefile` (`lint-imports`, `coverage-gate`; `check` = `lint type lint-imports test coverage-gate openapi-check`)
- Modify: `backend/README.md` (section "API tour")
- Test: `backend/tests/integration/test_seed_opening.py`, `backend/tests/integration/test_api_tour.py`, `backend/tests/unit/test_coverage_gate.py`

**Interfaces:**
- Produces:
  - `opening:` `{reason_code: count_error, notes: "יתרת פתיחה", lines: [{sku, qty, uom}]}` — one line per seeded item in its display unit; quantities chosen so 12 items end at/above `reorder_point` and exactly `BAG-50x60-20-LD` and `TIE-300-BLK` end below. Loader: a document with `source = 'seed'` exists → skip; else `DocumentService.create(kind="adjustment", …, source="seed")` and `DocumentService.post`.
  - `scripts/coverage_gate.py`: `main(argv: list[str]) -> int`; usage `coverage_gate.py coverage.json --min 90 app/modules/ledger app/modules/documents`; per prefix sums `summary.num_statements` and `summary.covered_lines` over files whose path (with `\` normalised to `/`) starts with the prefix; prints `app/modules/ledger: 93.4% (min 90)`; returns 1 if any prefix is below `--min` or has 0 statements. Makefile `coverage-gate` = `uv run python scripts/coverage_gate.py coverage.json --min 90 app/modules/ledger app/modules/documents`; `lint-imports` = `uv run lint-imports`.
  - ADR 0002: problem (first-receipt failure of conditional `UPDATE`; opposite-order deadlock), decision (upsert-then-lock; sorted `FOR UPDATE NOWAIT`; `409 stock.busy`; lock order document → balances → counter → item_stat; `PostingPort`, D10), consequences. ADR 0003: tree anchored at the base unit, stored `factor_to_base`, snapshots on lines and moves, pairwise tables rejected.
  - README "API tour" (prerequisites `curl`, `jq`; base `http://localhost:8000/api/v1`; each command uses a fixed `Idempotency-Key` literal so re-running replays; expected status in a comment): (1) `POST /items` (sku `TOUR-1`, unit → roll 25 → carton 10, display carton) → `201`; (2) `POST /receipts` 10 cartons → `201`; (3) `POST /documents/$RCT/post` `{"version":1}` → `200`; (4) `GET /items/$ITEM/availability` → `200`, `on_hand` `"2500"`; (5) `POST /shipments` 20 cartons → `201`, then post → `422 stock.negative`; (6) `POST /documents/$RCT/reverse` → `200`.

- [ ] **Step 1: Write the failing tests**

```python
# tests/integration/test_seed_opening.py
async def test_seed_opening_adjustment_posts_once(app_url, client):
    load(app_url, DATA_DIR); load(app_url, DATA_DIR)
    docs = (await client.get("/api/v1/documents", params={"kind": "adjustment"})).json()["items"]
    assert [(d["status"], d["display_number"]) for d in docs] == [("posted", "ADJ-000001")]
    low = (await client.get("/api/v1/items", params={"below_reorder_point": "true"})).json()["items"]
    assert sorted(i["sku"] for i in low) == ["BAG-50x60-20-LD", "TIE-300-BLK"]

# tests/integration/test_api_tour.py — the six README steps through the ASGI client with the README's exact bodies
async def test_readme_api_tour(client):
    cat = await make_category(client)
    item = await client.post("/api/v1/items", json=TOUR_ITEM(cat.id), headers=key()); assert item.status_code == 201
    rct = await client.post("/api/v1/receipts", json=TOUR_RECEIPT(item.json()["id"]), headers=key()); assert rct.status_code == 201
    r = await client.post(f"/api/v1/documents/{rct.json()['id']}/post", json={"version": 1}, headers=key()); assert r.status_code == 200
    a = await client.get(f"/api/v1/items/{item.json()['id']}/availability"); assert a.json()["on_hand"] == "2500"
    shp = await client.post("/api/v1/shipments", json=TOUR_SHIPMENT(item.json()["id"]), headers=key()); assert shp.status_code == 201
    assert_problem(await client.post(f"/api/v1/documents/{shp.json()['id']}/post", json={"version": 1}, headers=key()), 422, "stock.negative")
    assert (await client.post(f"/api/v1/documents/{rct.json()['id']}/reverse", headers=key())).status_code == 200

# tests/unit/test_coverage_gate.py
def test_gate_passes_and_fails(tmp_path):
    cov = {"files": {"app\\modules\\ledger\\service.py": {"summary": {"num_statements": 10, "covered_lines": 9}},
                     "app/modules/documents/service.py": {"summary": {"num_statements": 10, "covered_lines": 8}}}}
    p = tmp_path / "coverage.json"; p.write_text(json.dumps(cov))
    assert coverage_gate.main([str(p), "--min", "90", "app/modules/ledger"]) == 0
    assert coverage_gate.main([str(p), "--min", "90", "app/modules/documents"]) == 1
    assert coverage_gate.main([str(p), "--min", "90", "app/modules/nothing"]) == 1
```

(`TOUR_ITEM`, `TOUR_RECEIPT`, `TOUR_SHIPMENT` are module constants holding the README's JSON bodies; the README and this file are edited together.)

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_seed_opening.py tests/integration/test_api_tour.py tests/unit/test_coverage_gate.py -v` → FAIL.
- [ ] **Step 3: Implement**; regenerate the OpenAPI snapshot; add D8–D22 lines to `docs/specs/backlog.md` if not added by their tasks.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Phase 4 Done-when verification:**

```bash
uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run lint-imports          # clean
uv run pytest --cov=app --cov-report=term-missing --cov-report=json --cov-fail-under=85 -rs
#   → all passed, no "SKIPPED" in the short summary; tests 2,3,4,5,7,8,9,10,11,12,14 among them
uv run python scripts/coverage_gate.py coverage.json --min 90 app/modules/ledger app/modules/documents
#   → "app/modules/ledger: NN.N% (min 90)" and "app/modules/documents: NN.N% (min 90)", both ≥ 90, exit 0
uv run python scripts/openapi_snapshot.py --check                                                  # exit 0
uv run alembic downgrade base && uv run alembic upgrade head && uv run python -m app.seed          # opening adjustment ADJ-000001 posted
uv run uvicorn app.main:app --port 8000 &
#   then run the six README curl commands verbatim → 201, 201, 200, 200 (on_hand "2500"), 201 + 422 stock.negative, 200
```

---

## Phase 5 — Hardening

### Task 5.1: Appendix C completeness (shape + Hebrew)

**Files:**
- Modify: `backend/app/api/errors.py` (`problem()` adds `message_he`, D23), `backend/tests/helpers.py` (`assert_problem` checks it), every earlier test that asserts a problem code without `assert_problem` (Phase 0/1 tests: switch them to `assert_problem`)
- Test: `backend/tests/unit/test_problem_catalogue.py`

**Interfaces:**
- Produces:
  - Problem body: `{type, title, status, detail, code, instance, errors, message_he}` + per-code extension members (`current_version`, `changed_by`, `changed_at`, `existing_document_id`, `item_id`, `location_id`, `resulting_on_hand`, `capability`, `missing`).
  - `assert_problem(r, status, code) -> dict[str, Any]` now also asserts `body["title"] == MESSAGES[code][1]`, `body["message_he"] == MESSAGES[code][0]`, `re.search(r"[֐-׿]", body["message_he"])`, `body["type"].endswith(code)`.
  - `APPENDIX_C: list[tuple[int, str]]` in `tests/unit/test_problem_catalogue.py` — the 39 `(status, code)` pairs of spec Appendix C, parsed from `docs/specs/ex1-backend-spec.md` at test time (regex over the Appendix C table rows, splitting `·`), so the list cannot drift from the spec.

- [ ] **Step 1: Write the failing tests**

```python
SPEC = Path(__file__).resolve().parents[3] / "docs" / "specs" / "ex1-backend-spec.md"

def appendix_c_codes() -> set[str]:
    section = SPEC.read_text(encoding="utf-8").split("## Appendix C")[1].split("## Appendix D")[0]
    return {c for row in re.findall(r"^\| (\d{3}) \| (.+?) \|", section, re.M) for c in re.findall(r"`([a-z_.]+)`", row[1])}

def test_appendix_c_parsed():
    assert len(appendix_c_codes()) == 39

def test_every_appendix_c_code_has_he_and_en_message():
    for code in appendix_c_codes():
        he, en = MESSAGES[code]
        assert re.search(r"[֐-׿]", he) and en

def test_every_appendix_c_code_is_asserted_by_some_test():
    tests_root = Path(__file__).resolve().parents[1]
    asserted = set()
    for path in tests_root.rglob("test_*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Call) and getattr(node.func, "id", None) == "assert_problem" and len(node.args) >= 3:
                if isinstance(node.args[2], ast.Constant):
                    asserted.add(node.args[2].value)
            if isinstance(node, ast.Call) and getattr(node.func, "id", None) == "assert_problem_raw":
                asserted.add(node.args[1].value)
    assert appendix_c_codes() - asserted == set()

async def test_problem_has_hebrew_message(client_nodb):
    r = await client_nodb.get("/api/v1/nope")
    assert_problem(r, 404, "not_found")
```

`assert_problem_raw(body: dict, code: str)` is the same check for bodies that never pass through the ASGI client (e.g. the `internal` 500 test that uses `raise_app_exceptions=False`); add it next to `assert_problem`.

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_problem_catalogue.py -v` → FAIL (`message_he` missing; some codes asserted only with raw `==`).
- [ ] **Step 3: Implement** the handler change; convert remaining raw code assertions in `tests/` to `assert_problem`/`assert_problem_raw`; regenerate the OpenAPI snapshot if the error schema is documented there.
- [ ] **Step 4: Run** `uv run pytest -v` → PASS (whole suite: every converted test still green).

### Task 5.2: Structured request logging and CORS

**Files:**
- Modify: `backend/app/api/middleware.py` (bind `request_id`, `method`, `path` on entry; `tenant_id`, `user_id` bound by `get_principal`; emit one `request.completed` event with `status` and `duration_ms`), `backend/app/api/deps.py`, `backend/app/main.py` (CORS `expose_headers=["X-Request-Id", "Idempotency-Replayed", "X-Total-Count", "Location"]`)
- Test: `backend/tests/integration/test_logging_cors.py`

**Interfaces:**
- Produces: log event `request.completed` with keys `request_id, method, path, status, duration_ms, tenant_id, user_id` (the last two absent on unauthenticated routes). No request/response bodies and no settings values are logged.

- [ ] **Step 1: Write the failing tests**

```python
async def test_request_completed_log_carries_context(client):
    with structlog.testing.capture_logs() as logs:
        r = await client.get("/api/v1/tenant/rules")
    [ev] = [e for e in logs if e["event"] == "request.completed"]
    assert ev["request_id"] == r.headers["X-Request-Id"] and ev["status"] == 200 and ev["path"] == "/api/v1/tenant/rules"
    assert ev["tenant_id"] and ev["user_id"] and isinstance(ev["duration_ms"], int)

async def test_cors_preflight_allows_configured_origin(client):
    r = await client.options("/api/v1/items", headers={"Origin": "http://localhost:3000", "Access-Control-Request-Method": "POST"})
    assert r.status_code == 200 and r.headers["access-control-allow-origin"] == "http://localhost:3000"

async def test_cors_rejects_other_origin(client):
    r = await client.options("/api/v1/items", headers={"Origin": "http://evil.test", "Access-Control-Request-Method": "POST"})
    assert "access-control-allow-origin" not in r.headers

async def test_cors_exposes_custom_headers(client):
    r = await client.get("/api/v1/health", headers={"Origin": "http://localhost:3000"})
    exposed = {h.strip().lower() for h in r.headers["access-control-expose-headers"].split(",")}
    assert {"x-request-id", "idempotency-replayed", "x-total-count", "location"} <= exposed
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_logging_cors.py -v` → FAIL.
- [ ] **Step 3: Implement.** `duration_ms` uses `time.perf_counter_ns()` (monotonic; not wall-clock, so `clock.utcnow` is not involved).
- [ ] **Step 4: Run** → PASS.

### Task 5.3: Gates — import-linter, `test_no_floats`, settings messages, `make check`

**Files:**
- Modify: `backend/pyproject.toml` (final import-linter contracts), `backend/app/platform/settings.py` (`load_settings()`), `backend/app/main.py` (use it), `backend/Makefile` (`check` final)
- Create: `backend/tests/unit/test_no_floats.py`, `backend/tests/unit/test_import_contracts.py`
- Modify: `backend/tests/unit/test_settings.py`

**Interfaces:**
- Produces:
  - Import-linter contracts (names exact, so CI output is stable): `layers` "API → modules → platform" (`app.api`, `app.modules`, `app.platform`); `forbidden` "modules never import api" (`app.modules` ↛ `app.api`); `independence` "module models are independent" over `app.modules.tenant.models, app.modules.identity.models, app.modules.catalog.models, app.modules.partners.models, app.modules.documents.models, app.modules.ledger.models, app.modules.audit.models, app.modules.outbox.models, app.modules.idempotency.models`; `forbidden` "ledger imports no other module" (`app.modules.ledger` ↛ `app.modules.documents`, `app.modules.catalog`, `app.modules.partners`) — guards D10.
  - `class ConfigError(Exception)`; `load_settings() -> Settings` — catches `ValidationError` for missing required fields and raises `ConfigError("Missing required setting: DATABASE_URL")` (first missing variable, upper-case env name, one line; deferred minor from Task 0.3). `create_app()` without explicit settings uses it.
  - `test_no_floats.py`: tokenises every `app/**/*.py` with `tokenize`, collects `NAME` tokens equal to `float` (comments/strings excluded by construction); `ALLOWLIST: dict[str, int] = {}`; asserts `found == ALLOWLIST`.
  - Makefile: `check: lint type lint-imports test coverage-gate openapi-check`.

- [ ] **Step 1: Write the failing tests**

```python
# tests/unit/test_no_floats.py
def test_no_float_in_app():
    found = {}
    for path in sorted(APP_DIR.rglob("*.py")):
        with path.open("rb") as f:
            n = sum(1 for t in tokenize.tokenize(f.readline) if t.type == tokenize.NAME and t.string == "float")
        if n: found[path.relative_to(APP_DIR.parent).as_posix()] = n
    assert found == ALLOWLIST

# tests/unit/test_settings.py (additions)
def test_missing_setting_message_is_one_line(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("MIGRATION_DATABASE_URL", "postgresql+asyncpg://m:m@h/d")
    with pytest.raises(ConfigError) as e:
        load_settings(_env_file=None)
    assert str(e.value) == "Missing required setting: DATABASE_URL"

# tests/unit/test_import_contracts.py
def test_import_contracts_kept():
    r = subprocess.run(["lint-imports"], capture_output=True, text=True, cwd=BACKEND_DIR, check=False)
    assert r.returncode == 0, r.stdout
    assert "Contracts: 4 kept, 0 broken." in r.stdout
```

(`test_secrets_not_in_repr` already exists from Task 0.3 and stays.)

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_no_floats.py tests/unit/test_settings.py tests/unit/test_import_contracts.py -v` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; `uv run lint-imports` → `Contracts: 4 kept, 0 broken.`

### Task 5.4: `/admin/idempotency/purge` and `make restart-check`

**Files:**
- Modify: `backend/app/modules/idempotency/service.py`, `repo.py`, `backend/app/api/v1/admin.py`
- Create: `backend/scripts/restart_check.py`; Modify: `backend/Makefile` (`restart-check`)
- Test: `backend/tests/integration/test_idempotency_purge.py`, `backend/tests/unit/test_restart_check.py`

**Interfaces:**
- Produces:
  - `IdempotencyService.purge(uow, *, now: datetime, ttl_hours: int) -> int` — `DELETE FROM idempotency WHERE created_at < :now - make_interval(hours => :ttl) RETURNING 1` (RLS limits it to the principal's tenant); `PurgeOut {deleted: int}`. Route `POST /admin/idempotency/purge` (not keyed, D7) → `200 PurgeOut`.
  - `scripts/restart_check.py`: `main(argv) -> int`. Flags `--base-url` (default `http://localhost:8000/api/v1`), `--compose-file` (default `../compose.yaml`), `--timeout` (default 90 s). Steps: wait for `/readyz` 200 → `GET /categories` (first id) → `POST /items` with sku `RESTART-<uuid7 hex[:8]>` and a fresh `Idempotency-Key` → `docker compose -f … down` → `docker compose -f … up -d` → wait for `/readyz` → `GET /items/{id}` → compare `sku`, `name_he`, `version` → print `restart-check: OK <id>` and return 0, or print the mismatch and return 1. Standard library only (`urllib.request`, `subprocess`, `json`, `uuid`); pure helper `compare(before: dict, after: dict) -> list[str]` (names of differing fields).
  - Makefile `restart-check` = `uv run python scripts/restart_check.py`.

- [ ] **Step 1: Write the failing tests**

```python
# tests/integration/test_idempotency_purge.py
async def test_purge_deletes_only_rows_older_than_ttl(client, migrator_engine):
    await client.patch("/api/v1/tenant/rules", json={"vat_rate": "17"}, headers=key())
    await client.patch("/api/v1/tenant/rules", json={"vat_rate": "18"}, headers=key())
    await execute(migrator_engine, "UPDATE idempotency SET created_at = now() - interval '49 hours' "
                                   "WHERE key = (SELECT key FROM idempotency ORDER BY created_at LIMIT 1)")
    r = await client.post("/api/v1/admin/idempotency/purge")
    assert (r.status_code, r.json()) == (200, {"deleted": 1})
    assert (await fetch(migrator_engine, "SELECT count(*) AS n FROM idempotency"))[0].n == 1

# tests/unit/test_restart_check.py
def test_compare_reports_changed_fields():
    assert restart_check.compare({"sku": "A", "name_he": "א", "version": 1}, {"sku": "A", "name_he": "ב", "version": 1}) == ["name_he"]
    assert restart_check.compare({"sku": "A", "name_he": "א", "version": 1}, {"sku": "A", "name_he": "א", "version": 1}) == []
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_idempotency_purge.py tests/unit/test_restart_check.py -v` → FAIL.
- [ ] **Step 3: Implement**; regenerate the OpenAPI snapshot.
- [ ] **Step 4: Run** → PASS. (The script's end-to-end run is part of Phase 6's Done-when.)

### Task 5.5: OpenAPI tags, summaries, examples; Phase 5 Done-when

**Files:**
- Modify: every router in `backend/app/api/v1/` (`tags=[…]`, `summary`, `description`, `responses` for documented error codes), every `*In`/`*Patch`/`VersionIn`/`UnitsPut` schema (`model_config = ConfigDict(…, json_schema_extra={"examples": [ … ]})` with realistic Hebrew/English data), `backend/openapi.snapshot.json` (regenerated)
- Test: `backend/tests/unit/test_openapi_docs.py`

**Interfaces:**
- Produces: tags `platform`, `tenant`, `catalog`, `partners`, `documents`, `ledger`, `admin`; every operation has `summary` and at least one non-2xx entry in `responses` referencing a `Problem` schema component (`ProblemOut {type, title, status, detail, code, instance, errors, message_he}`); every request body schema has `examples` with at least one element that validates against the schema.

- [ ] **Step 1: Write the failing tests**

```python
def operations(spec):
    for path, item in spec["paths"].items():
        for method, op in item.items():
            yield path, method, op

def test_every_operation_has_tag_summary_and_problem_response():
    spec = create_app(dummy_settings()).openapi()
    for path, method, op in operations(spec):
        assert op.get("tags") and op.get("summary"), (method, path)
        assert any(code.startswith(("4", "5")) for code in op["responses"]), (method, path)

def test_every_request_body_has_a_valid_example():
    app = create_app(dummy_settings()); spec = app.openapi()
    for path, method, op in operations(spec):
        if "requestBody" not in op: continue
        ref = op["requestBody"]["content"]["application/json"]["schema"]["$ref"].split("/")[-1]
        examples = spec["components"]["schemas"][ref].get("examples")
        assert examples, (method, path)
        model = SCHEMAS_BY_NAME[ref]                       # name → Pydantic class, built from app.routes' body fields
        for ex in examples: model.model_validate(ex)

def test_documents_tour_routes_are_tagged_documents():
    spec = create_app(dummy_settings()).openapi()
    assert spec["paths"]["/api/v1/documents/{id}/post"]["post"]["tags"] == ["documents"]
```

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_openapi_docs.py -v` → FAIL.
- [ ] **Step 3: Implement**; `uv run python scripts/openapi_snapshot.py`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Phase 5 Done-when verification:**

```bash
uv run ruff check . && uv run ruff format --check . && uv run mypy                                  # clean
uv run lint-imports                                                                                 # "Contracts: 4 kept, 0 broken."
uv run pytest --cov=app --cov-report=term-missing --cov-report=json --cov-fail-under=85 -rs         # all passed, none skipped
uv run python scripts/coverage_gate.py coverage.json --min 90 app/modules/ledger app/modules/documents   # exit 0
uv run python scripts/openapi_snapshot.py --check                                                   # exit 0
uv run pytest tests/unit/test_problem_catalogue.py -v                                               # 39 codes covered
uv run uvicorn app.main:app --port 8000 &   # open http://localhost:8000/api/v1/docs → every request body shows an example
```

---

## Phase 6 — Ops & CI

### Task 6.1: Final Dockerfile, `entrypoint.sh`, `wait_for_db.py`

**Files:**
- Modify: `backend/Dockerfile`, `backend/.dockerignore`
- Create: `backend/scripts/entrypoint.sh` (LF, `chmod +x` recorded via `git update-index --chmod=+x` **by the user at commit time**; the Dockerfile also runs `chmod 0755` so the image never depends on it), `backend/scripts/wait_for_db.py`
- Test: `backend/tests/unit/test_wait_for_db.py`, `backend/tests/integration/test_wait_for_db.py`

**Interfaces:**
- Produces:
  - `wait_for_db.main(argv: list[str]) -> int`: reads `MIGRATION_DATABASE_URL` if `RUN_MIGRATIONS=true`, else `DATABASE_URL`; converts `postgresql+asyncpg://` → plain DSN; retries `asyncpg.connect(...)` + `SELECT 1` every 1 s until `--timeout` (default 60) → prints `database ready after Ns` / `database not reachable after 60s` (never the URL) and returns 0 / 1.
  - `entrypoint.sh` (POSIX sh):

```sh
#!/bin/sh
set -eu
python scripts/wait_for_db.py --timeout "${DB_WAIT_TIMEOUT:-60}"
if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
    alembic upgrade head
fi
exec "$@"
```

  - Dockerfile final (changes vs. Phase 0): keep `ARG BASE_REGISTRY=""`, both optional secret mounts (`ca_cert`, `uv_env`) on both `uv sync` steps, `uv sync --no-dev --no-install-project` then `uv sync --no-dev` (**no `--frozen`**, R8); builder copies `pyproject.toml` (and `uv.lock*` glob so a lock is used when present), `app/`, `alembic/`, `alembic.ini`, `scripts/`; runtime copies `.venv`, `app/` (includes `app/seed/data`), `alembic/`, `alembic.ini`, `scripts/` with `--chown=app:app`, `RUN chmod 0755 /app/scripts/entrypoint.sh`; `ARG GIT_SHA=""` → `ENV GIT_SHA=$GIT_SHA` (read by `app_version()`); labels `org.opencontainers.image.title="pplus-api"`, `.source`, `.revision=$GIT_SHA`, `.licenses`; `ENV RUN_MIGRATIONS=true`; `HEALTHCHECK --start-period=20s` with the §9.1 command; `ENTRYPOINT ["scripts/entrypoint.sh"]`; `CMD ["uvicorn","app.main:app","--host","0.0.0.0","--port","8000","--proxy-headers"]`. `.dockerignore` adds `tests/`, `coverage.json`, `.coverage`, `openapi.snapshot.json`, `.import_linter_cache`.

- [ ] **Step 1: Write the failing tests**

```python
# tests/unit/test_wait_for_db.py
def test_unreachable_database_fails_after_timeout(monkeypatch, capsys):
    monkeypatch.setenv("RUN_MIGRATIONS", "false")
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://u:secret@127.0.0.1:1/x")
    assert wait_for_db.main(["--timeout", "2"]) == 1
    out = capsys.readouterr().out
    assert "database not reachable after 2s" in out and "secret" not in out

# tests/integration/test_wait_for_db.py
def test_reachable_database_returns_zero(monkeypatch, pg_urls):
    migrator_url, _ = pg_urls
    monkeypatch.setenv("RUN_MIGRATIONS", "true"); monkeypatch.setenv("MIGRATION_DATABASE_URL", migrator_url)
    assert wait_for_db.main(["--timeout", "5"]) == 0
```

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_wait_for_db.py tests/integration/test_wait_for_db.py -v` → FAIL.
- [ ] **Step 3: Implement**; build: `docker build -t pplus-api .` (add `--secret id=ca_cert,src=… --secret id=uv_env,src=…` only on a machine that needs a mirror; the paths stay outside the repo, R11).
- [ ] **Step 4: Run** the tests → PASS. Container check against the compose DB (Phase 1 compose `db` service; host networking is avoided because Docker Desktop does not support it reliably):

```bash
docker compose -f ../compose.yaml up -d --wait db
docker run --rm -d --name pplus-smoke --network pplus_default -p 8000:8000 --env-file .env pplus-api   # .env uses host "db"
curl -s localhost:8000/api/v1/readyz        # → {"status":"ready"}  (migrations ran in the entrypoint)
docker inspect --format '{{.Config.User}}' pplus-smoke   # → app
docker stop pplus-smoke
```

(Until Task 6.2 adds `name: pplus` to `compose.yaml`, use the network name `docker network ls` shows for the compose project.)

### Task 6.2: `compose.yaml`, `.env.example`, compose Makefile targets

**Files:**
- Modify: `compose.yaml` (repo root), `backend/.env.example`, `backend/Makefile` (`up`, `down`, `down-volumes`, `logs`, `seed` (D24), `seed-local`, `db-up`, `db-down`)
- Create: `.env.example` at the repo root is **not** added; compose reads `backend/.env` (`env_file: ./backend/.env`) so there is one env file.
- Test: `backend/tests/unit/test_env_example.py`

**Interfaces:**
- Produces:
  - `compose.yaml`:
    - Top level `name: pplus` (fixed project name → network `pplus_default`, independent of the checkout directory).
    - `db`: `image: ${BASE_REGISTRY:-}postgres:16-alpine`, `environment: {POSTGRES_USER: pplus_migrator, POSTGRES_DB: pplus}`, `env_file: ./backend/.env` (supplies `POSTGRES_PASSWORD`; compose `${…}` interpolation is not used for it because it would read a root `.env`), `volumes: [pplus_pgdata:/var/lib/postgresql/data]`, `ports: ["5432:5432"]`, `healthcheck: {test: ["CMD-SHELL", "pg_isready -U pplus_migrator -d pplus"], interval: 5s, timeout: 3s, retries: 20}`.
    - `api`: `build: {context: ./backend, args: {BASE_REGISTRY: "${BASE_REGISTRY:-}", GIT_SHA: "${GIT_SHA:-}"}}`, `image: pplus-api:local`, `depends_on: {db: {condition: service_healthy}}`, `env_file: ./backend/.env`, `environment: {RUN_MIGRATIONS: "true"}`, `ports: ["8000:8000"]`, `restart: unless-stopped`.
    - `seed`: `image: pplus-api:local`, `profiles: [tools]`, `depends_on: {api: {condition: service_healthy}}`, `env_file: ./backend/.env`, `environment: {RUN_MIGRATIONS: "false"}`, `command: ["python", "-m", "app.seed"]`, `restart: "no"`.
    - `volumes: {pplus_pgdata: {name: pplus_pgdata}}` (explicit name, so the volume is literally `pplus_pgdata` as §9.2 says).
  - `.env.example`: every §9.3 variable with comments, `DATABASE_URL`/`MIGRATION_DATABASE_URL` using host `db` (compose), a commented alternative with `localhost` for local runs, plus `POSTGRES_PASSWORD=migrator` (must match `MIGRATION_DATABASE_URL`), `RUN_MIGRATIONS=true`, `DB_WAIT_TIMEOUT=60`, `GIT_SHA=` (optional). No real secrets; example passwords only.
  - Makefile (from `backend/`, compose file `../compose.yaml`): `up` = `docker compose -f ../compose.yaml up -d --build --wait api`; `down` = `docker compose -f ../compose.yaml down`; `down-volumes` = `docker compose -f ../compose.yaml down -v` (README marks it as the only destructive command); `logs` = `docker compose -f ../compose.yaml logs -f api`; `seed` = `docker compose -f ../compose.yaml --profile tools run --rm seed`; `seed-local` = `uv run python -m app.seed`; `db-up` = `docker compose -f ../compose.yaml up -d --wait db`; `db-down` = `docker compose -f ../compose.yaml stop db`.

- [ ] **Step 1: Write the failing test**

```python
def test_env_example_lists_every_setting_field():
    keys = {line.split("=", 1)[0] for line in ENV_EXAMPLE.read_text(encoding="utf-8").splitlines()
            if line and not line.startswith("#") and "=" in line}
    assert {f.upper() for f in Settings.model_fields} <= keys
    assert {"POSTGRES_PASSWORD", "RUN_MIGRATIONS", "DB_WAIT_TIMEOUT"} <= keys
```

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_env_example.py -v` → FAIL (new keys missing).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; then, from the repo root with `cp backend/.env.example backend/.env`:

```bash
docker compose -f compose.yaml config --quiet                   # → exit 0
docker compose -f compose.yaml up -d --build --wait api         # → db healthy, api healthy
docker compose -f compose.yaml --profile tools run --rm seed    # → SeedReport (14 items, 2 customers, 1 supplier, opening ADJ-000001)
curl -s localhost:8000/api/v1/readyz                            # → {"status":"ready"}
```

### Task 6.3: CI workflow

**Files:**
- Create: `.github/workflows/ci.yml`

**Interfaces:**
- Produces (§9.6, with R8 adjustments): `on: {push: {branches: ["**"]}, pull_request: {}}`; `concurrency: {group: "ci-${{ github.ref }}", cancel-in-progress: true}`; `defaults: {run: {working-directory: backend}}`; every job: `actions/checkout@v4`, `astral-sh/setup-uv@v6` with `enable-cache: true` and `cache-dependency-glob: "backend/pyproject.toml"` (**not** `uv.lock`), `python-version: "3.12"`, then `uv sync` (**no `--frozen`**). Jobs:
  - `lint`: `make lint` and `make lint-imports`.
  - `type`: `make type`.
  - `test`: service `postgres:16-alpine` (`POSTGRES_USER: pplus_migrator`, `POSTGRES_PASSWORD: migrator`, `POSTGRES_DB: pplus`, port 5432, `--health-cmd "pg_isready -U pplus_migrator -d pplus"`); env `TEST_DATABASE_URL=postgresql+asyncpg://pplus_migrator:migrator@localhost:5432/pplus`; `make test coverage-gate`; `actions/upload-artifact@v4` with `backend/coverage.json` (`if: always()`).
  - `migrations`: same service; env `MIGRATION_DATABASE_URL` (migrator URL) and `DATABASE_URL=postgresql+asyncpg://pplus_app:app@localhost:5432/pplus`; `uv run alembic upgrade head && uv run alembic downgrade base && uv run alembic upgrade head`.
  - `docker`: same service; `docker build --build-arg GIT_SHA=${{ github.sha }} -t pplus-api:ci .`; `docker run -d --network host -e DATABASE_URL=… -e MIGRATION_DATABASE_URL=… --name api pplus-api:ci`; loop 60× `curl -fsS localhost:8000/api/v1/readyz && exit 0; sleep 1`; on failure `docker logs api` and exit 1.
  - `audit`: `uv export --no-dev --no-hashes --format requirements-txt -o requirements.txt` then `uv run pip-audit -r requirements.txt --strict`.
  - `openapi`: `make openapi-check`.
  - No secrets, no registry mirrors, no company hosts in the file (R8).

- [ ] **Step 1: Validate locally** (no GitHub run is possible before the user pushes): `uv run python -c "import yaml,sys; d=yaml.safe_load(open('../.github/workflows/ci.yml', encoding='utf-8')); assert set(d['jobs'])=={'lint','type','test','migrations','docker','audit','openapi'}; print('ok')"` → `ok`. Then `grep -n -- "--frozen\|uv.lock" ../.github/workflows/ci.yml` → no output.
- [ ] **Step 2: Dry-run the job commands locally** in `backend/`: `uv run ruff check . && uv run ruff format --check . && uv run lint-imports && uv run mypy && uv run python scripts/openapi_snapshot.py --check` → clean; `uv export --no-dev --no-hashes --format requirements-txt -o "$TMP/req.txt" && uv run pip-audit -r "$TMP/req.txt" --strict` → `No known vulnerabilities found` (if a CVE is reported, stop and ask the user: upgrade vs. documented ignore).

### Task 6.4: `backend/README.md`, ADRs 0004/0005/0006, Phase 6 Done-when

**Files:**
- Modify: `backend/README.md` (developer guide)
- Create: `docs/adr/0004-dev-auth-mode.md`, `docs/adr/0005-postgres-only-tests.md`, `docs/adr/0006-rls-per-transaction.md` (D26)
- Modify: `docs/specs/backlog.md` (D23–D26, O1 still open)

**Interfaces:**
- Produces: `backend/README.md` sections: prerequisites (Docker, uv, GNU make, `jq` for the tour), env setup (`cp .env.example .env`; local runs switch host `db` → `localhost`), every Makefile target with one line each (must match the Makefile's target list exactly), database roles and production role creation (ops create `pplus_migrator` / `pplus_app`; `0001_roles` is a no-op when they exist), migrations workflow (`make migration name=…` → review → `make migrate`), running tests (`make test`, `TEST_DATABASE_URL`), coverage gates, the API tour (from Task 4.10), the plain `docker run` path (build, run with `--network`/env, `RUN_MIGRATIONS`), optional build secrets `ca_cert`/`uv_env` described generically ("a private package mirror and its CA"), troubleshooting (`/readyz` 503 → `make migrate`; `stock.busy` → retry once).
- A test keeps README and Makefile in sync:

```python
# tests/unit/test_readme_targets.py
def test_backend_readme_mentions_every_make_target():
    targets = set(re.findall(r"^([a-z][a-z-]+):", MAKEFILE.read_text(encoding="utf-8"), re.M)) - {"help"}
    readme = README.read_text(encoding="utf-8")
    assert {t for t in targets if f"make {t}" not in readme} == set()
```

- [ ] **Step 1: Run** `uv run pytest tests/unit/test_readme_targets.py -v` → FAIL. **Step 2: Write** the README and ADRs. **Step 3: Run** → PASS.
- [ ] **Step 4: Phase 6 Done-when verification** — from a **fresh copy of the working tree** (simulates a clean clone without git: `robocopy`/`cp -r` the repo excluding `.venv`, `backend/.env`, caches into `%TEMP%\pplus-clean`), in `backend/`:

```bash
cp .env.example .env
docker compose -f ../compose.yaml up -d --build --wait api      # = make up
docker compose -f ../compose.yaml --profile tools run --rm seed # = make seed
uv run python scripts/restart_check.py                          # = make restart-check → "restart-check: OK <id>", exit 0
docker compose -f ../compose.yaml stop api                      # free port 8000 for the plain docker-run path
docker build -t pplus-api . && docker run --rm -d --name pplus-plain --network pplus_default -p 8000:8000 --env-file .env pplus-api
curl -s localhost:8000/api/v1/readyz                            # README docker-run path → {"status":"ready"}
curl -s "localhost:8000/api/v1/items?q=75"                      # → the two 75x90 bags (data persisted in pplus_pgdata)
docker stop pplus-plain && docker compose -f ../compose.yaml down
docker volume ls --filter name=pplus_pgdata --format '{{.Name}}'   # → pplus_pgdata (survives down)
```

"CI green on `main`" (spec Done-when) cannot be verified before the user pushes; it moves to Phase 7 user step U3.

---

## Phase 7 — Submission

Part A's 7.2 ("resolve O1/O4, tag") and 7.3 are re-cut because of R13: everything involving git, the lock decision (O1) or the repository name (O4) is a user step (Task 7.3); Task 7.2 keeps only the checks Claude can run.

### Task 7.1: Root `README.md` (§9.5)

**Files:**
- Create: `README.md` (repo root)
- Test: `backend/tests/unit/test_root_readme.py`

**Interfaces:**
- Produces: sections in this order, headings exact:
  1. `## What this is` — two paragraphs; links to `docs/design/`.
  2. `## Architecture at a glance` — text diagram of the three services (backend, frontend EX2, ai-service EX3) with EX1 scope marked; "the backend is the only owner of data".
  3. `## Quick start` — Docker: `cd backend && cp .env.example .env && make up && make seed`, open `http://localhost:8000/api/v1/docs`; Local: `make install`, `make db-up`, `make migrate`, `make seed-local`, `make dev`.
  4. `## Run the tests` — `make test` (Docker for testcontainers, or `TEST_DATABASE_URL`); what is covered (unit + integration lists, §8.3 tests by number); coverage gates (85 % total, 90 % ledger/documents).
  5. `## Persistence and restart` — §9.4 procedure with `make up / make seed / make restart-check / make down / make up`; **`make down-volumes` is the only command that destroys data.**
  6. `## API tour` — the six `curl` examples from `backend/README.md`, with expected status codes.
  7. `## Configuration` — table of every variable in `backend/.env.example` (name, default, meaning).
  8. `## Project layout and conventions` — links to `CLAUDE.md`, `docs/adr/`, `docs/specs/`.
  9. `## Evidence record` — block to be filled by the user:

```text
Repository:   https://github.com/EASS-PART-A-2026-X/<name>
Revision:     <git rev-parse HEAD>
Environment:  <OS, Docker version, uv version, Python version>
Check 1 CRUD: <command>        Expected: 201/200/204/404/422     Observed: <paste>
Check 2 Persistence: make restart-check                         Expected: restart-check: OK      Observed: <paste>
Check 3 Tests: make test                                        Expected: all passed, ≥85 %       Observed: <paste>
Check 4 Docker: docker build … && docker run …                  Expected: /health 200             Observed: <paste>
Check 5 Instructions: fresh clone, README only                  Expected: all steps work          Observed: <paste>
Limits:       <anything not verified>
```

  10. `## AI-use note` — tools used (Claude Code for planning, implementation and review under the rules in `CLAUDE.md`), help received (which phases/tasks were AI-drafted), checks performed (every phase's Done-when run by command; reviews per task; the five grader checks run by the author from a fresh clone), and that no AI or paid API is called by the code or tests.
  11. `## Open-source contributions` — table header only: `| Project | Contribution | Link | Status |`.
  12. `## Roadmap` — EX2 frontend + auth; EX3 ai-service, outbox relay, compose additions, CI gates.
- No company names, hosts or registry URLs (R8).

- [ ] **Step 1: Write the failing test**

```python
HEADINGS = ["What this is", "Architecture at a glance", "Quick start", "Run the tests", "Persistence and restart",
            "API tour", "Configuration", "Project layout and conventions", "Evidence record", "AI-use note",
            "Open-source contributions", "Roadmap"]

def test_root_readme_sections_in_order():
    found = re.findall(r"^## (.+)$", ROOT_README.read_text(encoding="utf-8"), re.M)
    assert [h for h in found if h in HEADINGS] == HEADINGS

def test_root_readme_configuration_covers_env_example():
    text = ROOT_README.read_text(encoding="utf-8")
    keys = {l.split("=", 1)[0] for l in ENV_EXAMPLE.read_text(encoding="utf-8").splitlines() if l and not l.startswith("#")}
    assert {k for k in keys if f"`{k}`" not in text} == set()

def test_api_tour_identical_in_both_readmes():
    tour = lambda p: p.read_text(encoding="utf-8").split("## API tour")[1].split("\n## ")[0].strip()
    assert tour(ROOT_README) == tour(BACKEND_README)
```

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_root_readme.py -v` → FAIL. **Step 3: Write** the README. **Step 4: Run** → PASS.

### Task 7.2: Pre-submission checks Claude can run; Phase 7 Done-when (Claude's part)

**Files:** none new. Modify `docs/specs/backlog.md` (close or carry O1–O4).

- [ ] **Step 1: Full local gate** (in `backend/`):

```bash
uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run lint-imports
uv run pytest --cov=app --cov-report=term-missing --cov-report=json --cov-fail-under=85 -rs
uv run python scripts/coverage_gate.py coverage.json --min 90 app/modules/ledger app/modules/documents
uv run python scripts/openapi_snapshot.py --check
```

Expected: all clean, all passed, no skips, both gates exit 0.

- [ ] **Step 2: Repository hygiene scan** — `rg -n -i "<company name>|<internal domain>|<registry host>" --hidden -g '!**/.venv/**' .` (the controller supplies the literal patterns from its environment notes; they are not written into any repo file) → no matches outside git history. `rg -n "TODO" backend/app` → each has a backlog link. `rg -n "print\(" backend/app` → none.
- [ ] **Step 3: Hand the user the list below** and stop. No git commands.

### Task 7.3: Steps only the user can do

These are listed for the user; Claude does not run them.

| # | Step | Detail |
| --- | --- | --- |
| U1 | **Resolve O1 — lock file** | Decide whether to commit `backend/uv.lock`. If yes: on a machine using public PyPI, `uv lock` → verify no private index URL in it (`rg -n "url = " backend/uv.lock` shows only `pypi.org`/`files.pythonhosted.org`), remove `backend/uv.lock` from `.gitignore`, then optionally restore `--frozen` in Dockerfile/CI (and the CI cache key on `uv.lock`). If no: leave as is; the README's "Limits" line in the evidence block says dependencies are resolved at install time. |
| U2 | Resolve O4 + history | Agree the repository name with the instructor; decide whether to rewrite the author identity of the first local commit (progress ledger, "Open" note) before any push. |
| U3 | Commit and push | Commit the working tree (structure into phase commits if wanted), push `main` to `https://github.com/EASS-PART-A-2026-X/<name>`, confirm CI is green on `main` (all seven jobs). |
| U4 | Tag | `git tag v0.1.0-ex1 && git push origin v0.1.0-ex1` on the commit CI passed. |
| U5 | Grader checks from a fresh clone | On your machine, signed out or as another account: clone, then run the five checks of spec §1 using only the README (CRUD + 422 + 404; persistence via restart procedure; `make test`; `docker build` + `docker run` with persistent storage; setup instructions), and paste observed output into the README evidence block (Revision = the tagged commit). Commit + push the evidence update. |
| U6 | Access and submission | Verify grader access from a signed-out/other account; submit through the instructor's channel. |

Phase 7 Done-when (spec §11): satisfied only after U5 — the five grader checks executed by the user, recorded with observed output.

---

## Coverage tables

### Spec §8.3 integration tests → owning test

| # | Task | Test (file::name) |
| --- | --- | --- |
| 1a categories CRUD | 2.3 | `test_categories_uoms.py::test_crud_categories` |
| 1b uoms CRUD | 2.3 | `test_categories_uoms.py::test_crud_uoms` |
| 1c items CRUD | 2.4 | `test_items_crud.py::test_crud_items` |
| 1d customers CRUD | 3.3 | `test_partners_crud.py::test_crud_customers` |
| 1e suppliers CRUD | 3.3 | `test_partners_crud.py::test_crud_suppliers` |
| 1f `DELETE` in use → `409 *.in_use` | 2.4 / 4.4 / 4.7 | `test_items_crud.py::test_delete_category_in_use_is_409`, `::test_delete_uom_in_use_is_409`; `test_in_use.py::test_delete_partner_and_reason_in_use_is_409`; `test_item_stock_views.py::test_delete_item_referenced_by_document_is_in_use` |
| 2 | 4.5 | `test_posting.py::test_first_receipt_of_new_item_creates_balance` |
| 3 | 4.5 | `test_posting.py::test_post_receipt_full_effects_in_one_transaction` |
| 4 | 4.5 | `test_posting.py::test_shipment_exceeding_available_is_422_then_allowed_by_rule` |
| 5 | 4.5 | `test_posting.py::test_adjustment_negative_reduces_stock_and_other_requires_note` |
| 6 | 4.4 | `test_document_drafts.py::test_idempotent_receipt_create_exactly_one_document` (mechanism first proven in Phase 1 Task 1.6 `test_idempotency.py`) |
| 7 | 4.4 | `test_document_drafts.py::test_two_clients_patch_same_draft_second_gets_version_conflict` |
| 8 | 4.7 | `test_item_stock_views.py::test_uom_factor_edit_leaves_posted_moves_unchanged` |
| 9 | 4.6 | `test_document_states.py::test_duplicate_delivery_note_blocked_until_first_cancelled` |
| 10 | 4.6 | `test_reverse.py::test_reverse_mirrors_moves_restores_balances_and_blocks_second` |
| 11a 100× opposite order | 4.9 | `test_concurrency.py::test_opposite_order_documents_never_deadlock` |
| 11b held lock → one `stock.busy` | 4.9 | `test_concurrency.py::test_held_balance_lock_yields_exactly_one_stock_busy` |
| 12 | 4.9 | `test_immutability.py::test_stock_move_update_and_delete_fail` |
| 13a zero rows outside UoW | 1.2 | `test_rls.py::test_query_outside_uow_returns_zero_rows` |
| 13b second tenant via API | 2.8 | `test_rls_api.py::test_second_tenant_cannot_see_first_tenant_items` |
| 14a Hypothesis, drift 0 | 4.9 | `test_rebuild_property.py::test_random_posted_documents_leave_zero_drift` |
| 14b tampering reported | 4.8 | `test_rebuild.py::test_rebuild_reports_exactly_the_tampered_row` |
| 15 | 1.7 | `test_readyz.py::test_readyz_503_when_migrations_behind` (+ `test_readyz_ok_at_head`, Phase 0 `test_health_ok_without_db`) |
| 16 | 1.6 | `test_capability_guard.py::test_lots_route_off_is_404_capability_off` + `test_tenant_api.py::test_enable_lots_without_locations_is_422` |
| 17 | 2.6 | `test_items_list.py::test_items_cursor_walks_all_rows_once` |
| 18 | 2.8 | `tests/unit/test_openapi.py::test_openapi_snapshot_matches_committed` (+ CI `openapi` job) |

### Spec §8.2 unit-test bullets → owning tests

| Bullet | Task | Tests |
| --- | --- | --- |
| `units.py` (3-level hierarchy, cycles, orphans, base-with-parent, duplicates, rounding, precision, Decimal exactness) | 2.1 | `test_units.py::test_three_level_hierarchy_factors`, `::test_tree_errors`, `::test_to_display`, `::test_to_base_decimal_exactness`, `::test_to_base_half_even_at_sixth_place`, `::test_fractional_factors_stay_exact` |
| `planner.py` (every kind + reversal; adjustment sign) | 4.2 | `test_planner.py::test_receipt_moves_supplier_to_default`, `::test_shipment_moves_default_to_customer`, `::test_adjustment_sign_handling`, `::test_reversal_mirrors_every_original_move` |
| `guards.py` (negative allowed/blocked; internal-only; postable states; approval rule) | 4.2 | `test_guards.py::test_negative_guard`, `::test_negative_guard_allows_exact_zero`, `::test_assert_postable_rejects`, `::test_assert_postable_accepts` |
| `capabilities.py` | 1.3 | `test_capabilities.py::test_resolve`, `::test_lots_without_locations_names_missing`, `::test_unknown_capability` |
| `Rules` schema | 1.3 | `test_rules.py::test_rules_defaults_match_spec`, `::test_rules_forbid_extra`, `::test_rules_decimal_from_string` |
| `ItemSpec` schema | 2.4 | `test_catalog_schemas.py::test_item_spec_forbids_extra`, `::test_item_spec_decimal_from_string` |
| `Address` / `Contact` / tax-id checksum | 3.2 | `test_partner_schemas.py::test_valid_tax_ids`, `::test_invalid_tax_ids`, `::test_address_forbids_extra`, `::test_contact_email_format` |
| Pagination cursor round trip | 1.1 | `test_pagination.py::test_cursor_roundtrip` |
| `test_no_floats.py` | 5.3 | `test_no_floats.py::test_no_float_in_app` |

### Spec Appendix C codes → asserting test

| Code | Task | Test |
| --- | --- | --- |
| `request.malformed` | 2.3 | `test_categories_uoms.py::test_invalid_uuid_in_path_is_400` (body case: 1.6 `test_malformed_body_on_keyed_route`) |
| `not_found` | 2.3 | `test_categories_uoms.py::test_crud_categories` |
| `capability.off` | 1.6 | `test_capability_guard.py::test_lots_route_off_is_404_capability_off` |
| `version.conflict` | 4.4 | `test_document_drafts.py::test_two_clients_patch_same_draft_second_gets_version_conflict` |
| `stock.busy` | 4.9 | `test_concurrency.py::test_held_balance_lock_yields_exactly_one_stock_busy` |
| `idempotency.in_progress` | 1.6 | `test_idempotency.py::test_in_flight_duplicate_gets_409` |
| `document.not_draft` | 4.6 | `test_document_states.py::test_patch_posted_document_is_not_draft` |
| `document.immutable` | 4.6 | `test_document_states.py::test_delete_and_cancel_posted_are_immutable` |
| `document.already_reversed` | 4.6 | `test_reverse.py::test_reverse_mirrors_moves_restores_balances_and_blocks_second` |
| `document.already_posted` | 4.6 | `test_document_states.py::test_post_twice_is_already_posted` |
| `receipt.duplicate_external_ref` | 4.6 | `test_document_states.py::test_duplicate_delivery_note_blocked_until_first_cancelled` |
| `item.in_use` | 4.7 | `test_item_stock_views.py::test_delete_item_referenced_by_document_is_in_use` |
| `item.sku_locked` | 4.7 | `test_item_stock_views.py::test_sku_change_after_moves_is_locked` |
| `category.in_use` | 2.4 | `test_items_crud.py::test_delete_category_in_use_is_409` |
| `uom.in_use` | 2.4 | `test_items_crud.py::test_delete_uom_in_use_is_409` |
| `customer.in_use` · `supplier.in_use` · `adjustment_reason.in_use` | 4.4 | `test_in_use.py::test_delete_partner_and_reason_in_use_is_409` |
| `validation.failed` | 2.3 | `test_categories_uoms.py::test_crud_categories` |
| `stock.negative` | 4.5 | `test_posting.py::test_shipment_exceeding_available_is_422_then_allowed_by_rule` |
| `uom.not_defined_for_item` | 4.4 | `test_document_drafts.py::test_line_uom_not_defined_for_item_is_422` |
| `uom.cycle` · `uom.parent_missing` · `uom.base_missing` · `uom.factor_invalid` | 2.5 | `test_item_units.py::test_put_units_tree_errors` (parametrised; unit level in 2.1 `test_tree_errors`) |
| `uom.weight_not_countable` | 4.4 | `test_document_drafts.py::test_line_in_weight_uom_is_422` |
| `document.no_lines` | 4.6 | `test_document_states.py::test_post_without_lines_is_422` |
| `document.item_inactive` | 4.6 | `test_document_states.py::test_post_with_inactive_item_is_422` |
| `document.partner_mismatch` | 4.4 | `test_document_drafts.py::test_receipt_with_customer_as_supplier_is_partner_mismatch` |
| `adjustment.reason_note_required` | 4.5 | `test_posting.py::test_adjustment_negative_reduces_stock_and_other_requires_note` |
| `adjustment.reason_unknown` | 4.4 | `test_document_drafts.py::test_adjustment_unknown_or_inactive_reason_is_422` |
| `document.approval_required` | 4.6 | `test_document_states.py::test_approval_rule_requires_approve_before_post` |
| `capability.dependency_missing` | 1.6 | `test_tenant_api.py::test_enable_lots_without_locations_is_422` |
| `capability.unknown` | 1.6 | `test_tenant_api.py::test_unknown_capability_is_422` |
| `idempotency.mismatch` | 1.6 | `test_idempotency.py::test_same_key_different_body_is_mismatch` |
| `idempotency.required` | 1.6 | `test_idempotency.py::test_missing_key_is_428` |
| `auth.not_implemented` | 1.6 | `test_principal.py::test_session_auth_mode_returns_501` |
| `not_ready` | 1.7 | `test_readyz.py::test_readyz_503_when_migrations_behind` |
| `internal` | 0.3 | `test_errors.py::test_unhandled_exception_hides_details` (converted to `assert_problem_raw` in 5.1) |

Task 5.1's `test_every_appendix_c_code_is_asserted_by_some_test` enforces this table mechanically.

### Spec §6 endpoints → task

| Endpoint group | Task |
| --- | --- |
| `/health`, `/healthz`, `/readyz` | 0.3, 1.7 |
| `/openapi.json`, `/docs` under `/api/v1` + snapshot | 2.8 (examples 5.5) |
| `/tenant/shape`, `/tenant/capabilities`, `/tenant/rules`, `/lots` (D5) | 1.6 |
| `/categories`, `/uoms` | 2.3 |
| `POST/GET/PATCH/DELETE /items[/{id}]` | 2.4 (in-use/sku_locked completed 4.7) |
| `GET /items` (search, filters, cursor, `X-Total-Count`) | 2.6 |
| `GET/PUT /items/{id}/units` | 2.5 |
| `/items/{id}/publish`, `/unpublish` | 2.7 |
| `/items/{id}/availability` | 4.5 (route) / 4.7 (tests) |
| `/items/{id}/moves`, `/items/{id}/explain` | 4.7 |
| `/customers`, `/suppliers` | 3.3 (in-use 4.4) |
| `/receipts`, `/shipments`, `/adjustments`, `GET /documents[/{id}]`, `PATCH/DELETE /documents/{id}` | 4.4 |
| `/documents/{id}/post` | 4.5 |
| `/documents/{id}/approve`, `/cancel`, `/reverse` | 4.6 |
| `/locations` | 3.4 |
| `/adjustment-reasons[/{code}]` | 4.3 |
| `/moves`, `/audit` | 4.7 |
| `/admin/ledger/rebuild`, `/admin/ledger/checks` | 4.8 |
| `/admin/idempotency/purge` | 5.4 |

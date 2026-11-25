# Warehouse ↔ Truck Loading (one world) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trucks, pallets and forklifts live inside the warehouse map's 3D scene; tapping a ramp or a shipment flies the one camera into the truck and opens a loading panel, from `/warehouse` and from the shipment editor alike.

**Architecture:** Backend gains a `dock_assignment` table (fleet module) recording the warehouse + dock of each (shipment, truck). Frontend moves the truck drawing out of `yard-scene.ts` into a shared truck model, mounts it into `WarehouseScene` as a scene extension (`scene.use(ext)`), adds a pure forklift planner plus a forklift extension that animates it, and hosts the single `WarehouseScene` in an app-shell-level `SceneHost` that screens acquire and release. The editor's line state + autosave become a shared hook so `/warehouse` can edit drafts too.

**Tech Stack:** Python 3.12 · FastAPI · SQLAlchemy 2 async · Alembic · pytest+testcontainers (backend) · React 19 · TanStack Query · three.js · Vitest + Testing Library · Playwright (admin).

**Spec:** `docs/superpowers/specs/2026-11-24-warehouse-truck-loading-design.md` (read it first; this plan argues from it). Backend rules: `CLAUDE.md`, `docs/specs/ex1-backend-spec.md`.

## Global Constraints

- `CLAUDE.md` non-negotiables apply to backend work: Decimal only, `utcnow()`, routers → services → repos, RLS `ENABLE`+`FORCE`, `tenant_id`, timestamps, UUIDv7, `Idempotency-Key` on mutations, problem+json with stable codes and Hebrew+English messages in `app/platform/messages.py`, reversible hand-reviewed migration (new `0009`, never edit `0008`).
- Every new error code → Appendix C of `docs/specs/ex1-backend-spec.md`; every endpoint → backend README + `make openapi-snapshot`; decisions → `docs/specs/backlog.md` (new section "Ramps and forklift loading", ids `L1…`) — all in the same commit as the code.
- `make check` (in `backend/`) green before each backend commit; admin: `npm run typecheck`, `npm run test:vitest`, `npm run test:unit`, `npm run test:e2e` green before each admin commit.
- UI copy is Hebrew, exactly as in the spec: "משלוחים", "משלוח חדש ברמפה {label}", "חזרה למחסן", "שגר משאית", "חזרה למוצרים", "החזק כדי להציץ", "אין רמפה פנויה", "{n} בדרך", "+{n} חורגים", "אין מספיק על המדפים", "מסך מלא", "מחסן", Settings: section "אנימציות", switch "טעינה במלגזה".
- Numbers from the spec: fly-in ≈1200 ms eased; forklift trip 2000–4000 ms scaled by route length; max 3 forklifts concurrently; autosave coalescing ≈300 ms; scene idle disposal 60 s; narrow-screen editor preview 200 px high; amber at ≥90 % of a limit (existing `loadState`).
- The animation is never the source of truth: lines/meters update on tap; save/post never wait for forklifts.
- three.js stays out of React components; scenes render only when dirty.
- Conventional commits on branch `feat/warehouse-truck-loading`.

## Review Focus

1. **Removing a pallet while its forklift is mid-trip** → forklift aborts (before pick) or returns the pallet (after pick); no pallet lands in a deleted spot. Test in Task 6 (`cancel before pickup aborts`, `cancel after pickup returns to shelf`).
2. **Five quick `+` taps on an item with stock on one shelf only** → first trip(s) from that shelf until its pallets are allocated, rest from staging, row shows "אין מספיק על המדפים". Test in Task 6 (`allocation never draws more pallets than a slot holds`).
3. **Two devices claim the same ramp** → one wins, the other gets `dock.taken` and re-chooses; "first free" requests never collide. Test in Task 1 (`concurrent first-free claims get different docks`).
4. **A ramp deleted from the map while a truck is assigned to it** → truck shows in staging flagged "needs a ramp", no crash. Test in Task 5 (`truck with unknown dock parks in staging`).
5. **Leaving the truck / route change mid-trip** → `finishAll()` snaps every pallet; acquiring the host after idle disposal rebuilds a fresh scene with no extensions from the previous screen. Tests in Task 7 (`finishAll snaps pallets`) and Task 9 (`acquire after dispose rebuilds clean`).

---

## File map

Backend (`backend/`):
- Create `alembic/versions/0009_dock_assignment.py`; `app/modules/fleet/docks.py` (model `DockAssignment`), `app/modules/fleet/dock_repo.py`, `app/modules/fleet/dock_service.py`, `app/modules/fleet/dock_schemas.py`; `app/api/v1/docks.py`; `tests/integration/test_docks.py`.
- Modify `app/api/v1/router.py`, `app/modules/documents/service.py` (release on post/cancel/delete), `app/platform/messages.py`, `app/platform/openapi_examples.json`, `alembic/env.py`, `README.md`, `openapi.snapshot.json`.

Admin (`apps/admin/src/`):
- Create `lib/motion-prefs.ts`; `features/shipping/truck-model.ts`; `features/shipping/loading-ext.ts`; `features/shipping/forklift-plan.ts`; `features/shipping/forklift-ext.ts`; `features/shipping/loading-panel.tsx`; `features/shipping/loading-view.tsx`; `features/shipping/use-docks.ts`; `features/documents/use-shipment-draft.ts`; `features/warehouse/scene-host.ts`; `features/warehouse/shipments-overlay.tsx`; tests beside each.
- Modify `features/warehouse/scene.ts` (dim API, `SceneHost`-friendly attach/detach), `components/shell.tsx` (host mount), `pages/warehouse.tsx`, `features/documents/editor.tsx`, `pages/settings.tsx`, `api/schema.d.ts`, `api/hooks.ts`, `README.md`.
- Delete at the end: `features/shipping/yard-scene.ts`, `features/shipping/load-planner.tsx` (their tests move).

---

### Task 1: Backend — dock assignments

**Files:**
- Create: `backend/alembic/versions/0009_dock_assignment.py`, `backend/app/modules/fleet/docks.py`, `dock_repo.py`, `dock_service.py`, `dock_schemas.py`, `backend/app/api/v1/docks.py`, `backend/tests/integration/test_docks.py`
- Modify: `backend/app/api/v1/router.py`, `backend/alembic/env.py`, `backend/app/modules/documents/service.py` (`post`, `cancel`, `delete`), `backend/app/platform/messages.py`, `docs/specs/ex1-backend-spec.md` (Appendix C), `docs/specs/backlog.md`, `backend/README.md`, `backend/openapi.snapshot.json`

**Interfaces:**
- Produces (HTTP):
  - `GET /api/v1/docks?location_id=<uuid>` → `200 [{document_id, document_number|null, partner_name|null, document_date, vehicle_id, location_id, dock_id|null}]` — every assignment of **draft** shipments in that warehouse (dock_id null = staging).
  - `PUT /api/v1/documents/{document_id}/trucks/{vehicle_id}/dock` 🔑 body `{location_id, dock_id: str|null, candidates: list[str] (max 100)}` → `200` the row. `dock_id` given → claim exactly it; `dock_id` null → server takes the first of `candidates` not occupied in that location (under `SELECT … FOR UPDATE` on the location's rows), or stores null (staging) if none free.
  - `DELETE /api/v1/documents/{document_id}/trucks/{vehicle_id}/dock` 🔑 → `204`.
- Errors (new, Appendix C): `409 dock.taken` (`{location_id, dock_id}`), `422 dock.unknown` (dock id not in the location's `warehouse_layout.docks`, only checked when that location has a layout). Reused: `409 document.not_draft`, `422 vehicle.inactive`, `404 not_found`, `422` when the document is not a shipment (`document.kind_mismatch` if it exists in Appendix C, else add it).
- Table `dock_assignment`: `id` UUIDv7, `tenant_id`, `document_id` (FK tenant-scoped, `ON DELETE CASCADE`), `vehicle_id` (FK), `location_id` (FK `location`), `dock_id text NULL`, timestamps. Unique `(tenant_id, document_id, vehicle_id)`; partial unique `(tenant_id, location_id, dock_id) WHERE dock_id IS NOT NULL`. RLS ENABLE+FORCE.
- `DockService.release(uow, document_id) -> None` deletes the document's rows; called from `DocumentService.post`, `cancel`, `delete` (service-to-service call, no models import).

- [ ] **Step 1: Write failing integration tests** in `tests/integration/test_docks.py` using the existing factories (`make_vehicle`, `make_shipment`, `post_doc`, `key`, `assert_problem`):
  - `test_first_free_dock_and_staging`: candidates `["d1","d2"]`; truck A → `d1`; truck B (other shipment) → `d2`; truck C → `dock_id is None`.
  - `test_explicit_claim_taken`: B claims `d1` held by A → `assert_problem(r, 409, "dock.taken")`.
  - `test_concurrent_first_free_claims_get_different_docks`: two PUTs gathered with `asyncio.gather` on two shipments, candidates `["d1","d2"]` → set of dock ids == `{"d1","d2"}`.
  - `test_unknown_dock_against_server_layout`: location with a saved layout whose docks are `[d1]`; claim `d9` → `422 dock.unknown`.
  - `test_post_cancel_delete_release`: after `post_doc`, `GET /docks` no longer lists it and `d1` is claimable again; same for delete of a draft.
  - `test_not_draft`: PUT on a posted shipment → `409 document.not_draft`.
  - `test_rls_isolation`: other tenant's GET returns `[]` (follow the pattern in existing RLS tests).
  - `test_idempotent_put`: same `Idempotency-Key` twice → same body, one row.
- [ ] **Step 2: Run** `cd backend && make test-fast` (or `uv run pytest tests/integration/test_docks.py -v` via the Makefile's test target) — expect FAIL (404 routes).
- [ ] **Step 3: Implement** migration `0009` (up/down), model, repo, schemas (`DockAssignmentIn{location_id: UUID, dock_id: str|None, candidates: list[str]}`, `DockAssignmentOut`, `DockRow` for GET), service (`assign`, `unassign`, `list_for_location`, `release`), router, messages (he+en for `dock.taken`, `dock.unknown`), release calls in `DocumentService`. Free-dock selection: lock the location's assignment rows `FOR UPDATE`, compute occupied set, pick first candidate not in it; rely on the partial unique index as the last guard and map its `IntegrityError` to `dock.taken`.
- [ ] **Step 4: Run** `cd backend && make check` — expect all green, coverage gate included; `make openapi-snapshot` then `make openapi-check` green.
- [ ] **Step 5: Docs** — Appendix C rows, README endpoint list, backlog `L1` (table + rules), `L2` (candidates come from the client's layout; validated only when the server holds a layout; tenants without one use their default location).
- [ ] **Step 6: Commit** `feat(backend): store the ramp each shipment truck loads at`

---

### Task 2: Admin — API types and dock hooks

**Files:**
- Modify: `apps/admin/src/api/schema.d.ts` (`npm run api:types`), `apps/admin/src/api/hooks.ts`
- Create: `apps/admin/src/features/shipping/use-docks.ts`, `use-docks.test.tsx`

**Interfaces:**
- Produces:
  - `qk.docks(locationId: string)` query key.
  - `useDocks(locationId: string | undefined): UseQueryResult<DockRow[]>` (refetch on window focus, `staleTime` 15 s).
  - `useAssignDock(): UseMutationResult<DockRow, ApiError, {documentId: string; vehicleId: string; locationId: string; dockId: string | null; candidates: string[]}>` — sends `Idempotency-Key`, invalidates `qk.docks`.
  - `useUnassignDock()` same shape minus dock fields.
  - `dockOccupancy(rows: DockRow[], docks: Dock[]): { byDock: Map<string, DockRow>; staging: DockRow[] }` — pure; a row whose `dock_id` is not in `docks` goes to `staging` (Review Focus 4).
  - `useYardLayout()` (existing) additionally returns `locationId: string` (server site id, or the tenant default location id for local/template plans).
- [ ] **Step 1: Failing tests** — `dockOccupancy` puts unknown dock ids and nulls in `staging`; `useAssignDock` on `409 dock.taken` rejects with `code === 'dock.taken'` (mocked fetch, existing `api/client.test.ts` pattern).
- [ ] **Step 2: Run** `npm run test:vitest -- use-docks` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; `npm run typecheck` green.
- [ ] **Step 5: Commit** `feat(admin): dock assignment hooks`

---

### Task 3: Admin — forklift animation setting

**Files:**
- Create: `apps/admin/src/lib/motion-prefs.ts`, `motion-prefs.test.ts`
- Modify: `apps/admin/src/pages/settings.tsx` (`ProfileTab`), `pages/settings.test.tsx`

**Interfaces:**
- Produces: `getForkliftAnimation(): boolean`, `setForkliftAnimation(on: boolean): void`, `useForkliftAnimation(): [boolean, (on: boolean) => void]` (subscribes; changes reach every subscriber without reload). Storage key `pplus.motion.forklift.v1`; default `!matchMedia('(prefers-reduced-motion: reduce)').matches`; all storage access in try/catch.
- [ ] **Step 1: Failing tests** — default true; default false under reduced-motion mock; set → second hook instance updates; storage throwing → still returns default. Settings test: Profile tab shows heading "אנימציות" and a switch named "טעינה במלגזה" that toggles the stored value.
- [ ] **Step 2: Run** `npm run test:vitest -- motion-prefs settings` — FAIL.
- [ ] **Step 3: Implement** (use the existing Radix switch component used elsewhere in settings).
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(admin): setting to turn the forklift animation off`

---

### Task 4: Admin — shared truck model (extract from yard scene)

**Files:**
- Create: `apps/admin/src/features/shipping/truck-model.ts`, `truck-model.test.ts`
- Modify: `apps/admin/src/features/shipping/yard-scene.ts` (import from the new module; behaviour unchanged)

**Interfaces:**
- Produces (moved, same behaviour as today's private functions in `yard-scene.ts`):
  - `export interface TruckSpec` (= today's `YardTruck`), `export interface TruckPallet` (= `YardPallet`).
  - `export class TruckModel { constructor(spec: TruckSpec, kit: TruckKit); root: THREE.Group; bx1: number; update(spec: TruckSpec): void; spotWorld(spot: number): THREE.Vector3; pickables(): THREE.Object3D[]; setGhost(spot: number | null, state: 'ok'|'over'): void; setReserved(spots: number[], overSpots: number[]): void; setCurtains(open: number /*0..1*/): void; driveOff(onDone: () => void): void; tick(now: number): boolean /*still animating*/; setMuted(on: boolean): void; dispose(): void }`
  - `export function truckKit(theme: 'light'|'dark'): TruckKit` (materials, textures, tire geometry — shared, disposed once).
  - `export function spotPlace(t: TruckSpec, spot: number): {x: number; z: number}` (moved).
- [ ] **Step 1: Move `yard-scene.test.ts` assertions that cover truck geometry/spot placement** into `truck-model.test.ts` (they must fail on import before the move).
- [ ] **Step 2: Run** `npm run test:vitest -- truck-model` — FAIL.
- [ ] **Step 3: Extract** — `yard-scene.ts` now composes `TruckModel`; add `setReserved`, `setMuted`, ghost `state` (new: red pulse when `'over'`).
- [ ] **Step 4: Run** `npm run test:vitest -- truck-model yard-scene load-planner` — PASS (old planner still works).
- [ ] **Step 5: Commit** `refactor(admin): truck model shared by the yard and the warehouse map`

---

### Task 5: Admin — loading extension for the warehouse scene

**Files:**
- Create: `apps/admin/src/features/shipping/loading-ext.ts`, `loading-ext.test.ts`
- Modify: `apps/admin/src/features/warehouse/scene.ts` (add `setDim(keep: ((rackId: string) => boolean) | null): void`, `edgeArrows`-ready `isOnScreen(p: THREE.Vector3): boolean`, expose `layout` getter if not present)

**Interfaces:**
- Consumes: `TruckModel`, `truckKit` (Task 4); `WarehouseScene.use/fly/pickAt/toScreen/makeLabel/three` (existing); `dockOccupancy` (Task 2).
- Produces: `createLoadingExt(scene: WarehouseScene, cb: LoadingCallbacks): LoadingExt` where
  - `LoadingExt extends SceneExt` plus `setTrucks(list: DockTruck[]): void` (`DockTruck = TruckSpec & { dockId: string | null; documentId: string; editable: boolean; mine: boolean; badge: string }`), `enter(vehicleId: string, opts?: { instant?: boolean }): void` (≈1200 ms flight to the loading camera: raised ¾ view framing the cargo box and the last ~8 m of aisle in front of the dock), `leave(opts?: { instant?: boolean }): void` (reverse to `scene.home()`), `inside(): string | null`, `setView(v: 'load' | 'inside' | 'top'): void` (today's truck/inside/top views; `load` is the default ¾ loading camera), `setFocusRacks(rackIds: Set<string> | null): void` (calls `scene.setDim`), `pulseSlots(refs: SlotRef[]): { offscreen: { ref: SlotRef; angle: number }[] }`, `glance(ref: SlotRef | null): void` (fly to the slot while held; `null` flies back), `truckAt(vehicleId): TruckModel | undefined`, `dockWorld(dockId): THREE.Vector3`.
  - `LoadingCallbacks { onTruckTap(vehicleId: string): void; onEmptyDockTap(dockId: string, screen: {x: number; y: number}): void; onPalletTap(vehicleId: string, itemId: string, screen: {x:number;y:number}): void; onHoverPallet(vehicleId: string | null, itemId: string | null): void }`
  - Trucks park backed onto their dock (`dockWorld`); `dockId` null or unknown → staging lane in front of the building (Review Focus 4). Empty docks get a dashed bay + `+` marker. Non-`mine` trucks in editor mode: `setMuted(true)`, tag with lock, never a drop target.
- [ ] **Step 1: Failing tests** (three.js runs headless in Vitest with the scene's existing test setup — follow `features/warehouse/scene.test.ts`): `truck with unknown dock parks in staging`; `enter sets inside() and leave clears it`; `instant enter places camera without animation`; `muted trucks are not returned by drop picking`; `setFocusRacks dims racks not in the set`; `pulseSlots reports off-screen slots with an angle`.
- [ ] **Step 2: Run** `npm run test:vitest -- loading-ext` — FAIL.
- [ ] **Step 3: Implement.** Reduced motion → flights instant (scene already exposes `motionOk`).
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(admin): trucks at the ramps of the warehouse map`

---

### Task 6: Admin — forklift planner (pure)

**Files:**
- Create: `apps/admin/src/features/shipping/forklift-plan.ts`, `forklift-plan.test.ts`

**Interfaces:**
- Consumes: `pickRoute`, `dockPoint`, `floorGrid` from `features/warehouse/tools.ts`; `slotsOfItem`, `StockMap`, `Layout`, `SlotRef` from `features/warehouse/model.ts`.
- Produces:
  - `allocate(layout: Layout, stock: StockMap, palletFactorOf: (itemId: string) => number | null, alreadyLoaded: Map<string, number> /*itemId → pallets on open drafts*/, itemId: string): SlotRef | 'staging'` — fullest slot first; a slot gives at most `floor(qty / palletFactor)` pallets (part pallet counts as one if `qty % factor > 0`) minus those already allocated (Review Focus 2).
  - `type TripKind = 'load' | 'return' | 'transfer'`; `interface Trip { id: string; kind: TripKind; itemId: string; lineKey: string; vehicleId: string; spot: number | null; from: SlotRef | 'staging' | { dockId: string }; to: SlotRef | 'staging' | { dockId: string } }`
  - `interface Leg { phase: 'drive' | 'lift' | 'lower' | 'wait' | 'enter' | 'exit'; path: [number, number][]; t0: number; t1: number; forkY0: number; forkY1: number }`
  - `planTrip(layout: Layout, trip: Trip, park: {x: number; z: number}): { legs: Leg[]; pickupAt: number; dropAt: number; duration: number }` — total duration scaled linearly with path metres into `[2000, 4000]` ms; fork heights from the slot level (`LEVEL_H`).
  - `class ForkliftDispatcher { constructor(opts: { max: 3; now: () => number }); enqueue(trip: Trip, plan: ReturnType<typeof planTrip>): void; cancel(lineKey: string, spot: number | null): 'aborted' | 'returning' | 'none'; finishAll(): Trip[]; tick(now: number): { active: ActiveTrip[]; done: Trip[]; queued: number }; }` — at most 3 active; dock+truck is single-occupancy per dock: a trip whose next leg is `enter` waits at the dock waiting point while another trip at the same dock is in `enter`/`exit` (inserting a `wait` leg); cancel before `pickupAt` → `'aborted'` (forklift drives back to park); after → `'returning'` (a `return` trip from the dock to the source slot replaces it). Source slots are fixed at `enqueue` (refetch never reroutes an active trip).
- [ ] **Step 1: Failing tests:** `allocation never draws more pallets than a slot holds`; `allocation falls back to staging when shelves are empty`; `trip duration is clamped to 2000..4000 ms`; `dispatcher runs at most 3 trips at once`; `second forklift waits outside the dock while the first is inside`; `cancel before pickup aborts`; `cancel after pickup returns to shelf`; `finishAll completes every queued and active trip`; `active trip keeps its source slot after reallocation`.
- [ ] **Step 2: Run** `npm run test:vitest -- forklift-plan` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(admin): plan forklift trips from the shelves to the trucks`

---

### Task 7: Admin — forklift extension (rendering)

**Files:**
- Create: `apps/admin/src/features/shipping/forklift-ext.ts`, `forklift-ext.test.ts`

**Interfaces:**
- Consumes: `ForkliftDispatcher`, `planTrip`, `Trip` (Task 6); `LoadingExt.truckAt/dockWorld` (Task 5).
- Produces: `createForkliftExt(scene: WarehouseScene, loading: LoadingExt, opts: { enabled: () => boolean; onLanded(trip: Trip): void; onQueue(n: number): void }): ForkliftExt` with `ForkliftExt extends SceneExt` plus `load(trip: Trip): void`, `cancel(lineKey: string, spot: number | null): void`, `finishAll(): void`, `dispose(): void`. When `enabled()` is false, `load` calls `onLanded` immediately (today's bounce in `TruckModel`). Low-poly forklift (merged geometry, shared materials, ≤ 3 instances + 1 pooled). Forklifts drive with a lane offset of ~0.35 m to the right of the path. `frame()` marks the scene dirty only while a trip is active.
- [ ] **Step 1: Failing tests:** `disabled setting lands pallets instantly`; `finishAll snaps pallets` (all `onLanded` fired, no active forklifts); `onQueue reports queued count`; `scene is not dirtied when idle`.
- [ ] **Step 2: Run** `npm run test:vitest -- forklift-ext` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(admin): forklifts carry pallets from the shelves into the truck`

---

### Task 8: Admin — shared shipment-draft hook

**Files:**
- Create: `apps/admin/src/features/documents/use-shipment-draft.ts`, `use-shipment-draft.test.tsx`
- Modify: `apps/admin/src/features/documents/editor.tsx` (use the hook for lines + autosave + 409 reload; behaviour unchanged), `apps/admin/src/lib/forms.ts` (`useAutosave` gains optional `coalesceMs`)

**Interfaces:**
- Produces: `useShipmentDraft(documentId: string): { doc: Doc | undefined; lines: Line[]; add(itemId: string, vehicleId: string): string /*lineKey*/; setQty(lineKey: string, qty: string): void; remove(lineKey: string): void; move(lineKey: string, vehicleId: string): void; replace(lines: {item_id: string; qty: string; uom_code: string; vehicle_id: string}[]): void; post(): Promise<void>; status: AutosaveStatus; conflict: boolean }`. Saves go through `useAutosave` (one in flight, latest wins — already true) with `coalesceMs: 300`; each request carries the version the previous save returned. On `409` the hook refetches the doc, re-applies the pending operations (op log since the last successful save) onto the fresh lines and saves again once; if that also fails it sets `conflict: true` and adopts the server copy.
  - `add` follows today's `plannerAdd` rule (one pallet, or one display unit when the item has no pallet unit).
- [ ] **Step 1: Failing tests:** `ten quick adds produce one PATCH per in-flight window with increasing versions`; `409 from another writer re-applies pending adds once`; `second 409 sets conflict and adopts server lines`; existing `editor.test.tsx` and `editor-gaps.test.tsx` still pass unchanged.
- [ ] **Step 2: Run** `npm run test:vitest -- use-shipment-draft editor` — new tests FAIL.
- [ ] **Step 3: Implement; refactor editor onto the hook.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `refactor(admin): shipment draft state and autosave as a shared hook`

---

### Task 9: Admin — scene host

**Files:**
- Create: `apps/admin/src/features/warehouse/scene-host.ts`, `scene-host.test.ts`
- Modify: `apps/admin/src/components/shell.tsx` (mount one hidden host element outside `<Outlet />`), `apps/admin/src/features/warehouse/scene.ts` (support moving its canvas to a new container: `attach(container: HTMLElement): void`, `detach(): void`, callbacks swappable via `setCallbacks(cb: SceneCallbacks)`), `apps/admin/src/pages/warehouse.tsx` (use the host instead of `new WarehouseScene`)

**Interfaces:**
- Produces: `sceneHost.acquire(container: HTMLElement, cb: SceneCallbacks): Promise<WarehouseScene>`; `sceneHost.release(container: HTMLElement): void` (removes every extension registered through `sceneHost.use(container, ext)` and resets selection/editing); `sceneHost.use(container: HTMLElement, ext: SceneExt): () => void`; idle disposal 60 s after the last release; `useHostedScene(ref: RefObject<HTMLElement>, cb: SceneCallbacks): WarehouseScene | null` React hook.
- [ ] **Step 1: Failing tests:** `acquire twice returns the same scene`; `release removes that holder's extensions only`; `acquire after dispose rebuilds clean` (fake timers, 60 s); `release then acquire within 60 s keeps the WebGL renderer`.
- [ ] **Step 2: Run** `npm run test:vitest -- scene-host` — FAIL.
- [ ] **Step 3: Implement; switch `/warehouse` to the host.**
- [ ] **Step 4: Run** `npm run test:vitest -- scene-host warehouse` and `npm run test:e2e -- warehouse` — PASS (map behaviour unchanged).
- [ ] **Step 5: Commit** `feat(admin): one warehouse scene kept alive across screens`

---

### Task 10: Admin — loading panel

**Files:**
- Create: `apps/admin/src/features/shipping/loading-panel.tsx`, `loading-panel.test.tsx`
- Reuse (move, don't copy) from `load-planner.tsx`: `summarize`, `TruckSummary`, product shelf/search, meters (`Meter`, `Plate`, `kgText` from `fleet-parts.tsx`), pallet popover body, fleet drawer launch, auto-split.

**Interfaces:**
- Consumes: `useShipmentDraft` (Task 8); `useForkliftAnimation` (Task 3).
- Produces: `<LoadingPanel draft={ReturnType<typeof useShipmentDraft>} truckId={string} trucks={string[]} mode={'side' | 'sheet'} queued={number} overflow={number} selectedPallet={{vehicleId: string; itemId: string} | null} shortOnShelves={Set<string>} onSelectTruck={(id) => void} onHoverItem={(itemId: string | null) => void} onFinishTrips={() => void} onBack={() => void} onDispatch={() => void} onClearPallet={() => void} />`
  - Products list: picture, name, on-hand, `+` button (keyboard reachable), drag source (pointer logic moved from `load-planner.tsx`); "אין מספיק על המדפים" under rows in `shortOnShelves`.
  - Queue chip "{n} בדרך" when `queued > 0` (button → `onFinishTrips`); overflow badge "+{n} חורגים".
  - `mode='sheet'` and `selectedPallet` set → sheet content is the pallet details with "חזרה למוצרים" (→ `onClearPallet`); `mode='side'` keeps the popover (rendered by the view, Task 11).
  - Footer: "חזרה למחסן" (→ `onBack`), "שגר משאית" (→ `onDispatch`, behind the same confirm the editor's post uses).
- [ ] **Step 1: Failing tests:** `plus adds a pallet via draft.add`; `queue chip finishes trips`; `sheet shows pallet details with back button`; `dispatch asks to confirm then posts`; `over-limit meter is red and dispatch is blocked` (existing rule).
- [ ] **Step 2: Run** `npm run test:vitest -- loading-panel` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(admin): loading panel beside the truck`

---

### Task 11: Admin — the loading view on `/warehouse`

**Files:**
- Create: `apps/admin/src/features/shipping/loading-view.tsx` (glue: scene + loading/forklift extensions + panel + URL), `apps/admin/src/features/warehouse/shipments-overlay.tsx` (the "משלוחים" button + list, empty-dock "משלוח חדש ברמפה {label}" popover with partner picker and truck select), tests beside each; `apps/admin/e2e/specs/truck-loading.spec.ts`
- Modify: `apps/admin/src/pages/warehouse.tsx` (toolbar button, overlay, `?load=<documentId>&truck=<vehicleId>` handling, Esc/back, breadcrumb)

**Interfaces:**
- Consumes: Tasks 2, 5, 6, 7, 8, 9, 10.
- Produces: `<LoadingView scene={WarehouseScene} documentId={string} vehicleId={string} layout={Layout} locationId={string} stock={StockMap} mode={'warehouse' | 'editor'} onLeave={() => void} />`.
  - Enter: URL set → `loading.enter(vehicleId, { instant: firstLoad })`; panel slides in over the same 1200 ms.
  - Leave: Esc, back, breadcrumb `{warehouse} › רמפה {dock} › משלוח #{n}`, or "חזרה למחסן" → `forklift.finishAll()`, `loading.leave()`, URL param removed.
  - Add: `draft.add` → `allocate` → `forklift.load(trip)`; reserved outline on the target spot; over-limit pallet's outline red; no free spot → overflow count.
  - Remove/move while in transit → `forklift.cancel` (Review Focus 1).
  - Hover product → `pulseSlots`; off-screen results render edge arrows; press-and-hold → `loading.glance(ref)`, release → `glance(null)`; tap → hint "החזק כדי להציץ"; Space held on a focused arrow = hold.
  - Inside a truck: `setFocusRacks(racks holding this shipment's items)`.
  - Empty-dock popover confirm → create draft (existing create endpoint) → `useAssignDock` with that `dockId` → navigate to `?load=…`; on `dock.taken` show "the ramp was just taken" and refresh the list.
  - Opening a shipment with no truck → `useAssignDock` with `dockId: null` and candidates = layout docks in x order; null result → staging + "אין רמפה פנויה".
  - Truck label menu "העבר לרמפה…" lists free docks only → `useAssignDock` with that `dockId`; `dock.taken` → message + refreshed list.
  - Dispatch → `draft.post()` → `truck.driveOff` → `leave()`.
- [ ] **Step 1: Failing component tests:** `URL with load param opens the panel and calls enter`; `Esc leaves and clears the param`; `empty dock popover creates a draft at that dock`; `dock.taken shows the message and refreshes`; `move to ramp lists only free docks`; `removing a pallet mid-trip cancels its forklift`.
- [ ] **Step 2: Failing e2e** `truck-loading.spec.ts` (desktop + mobile projects, seeded data): open `/warehouse`, tap "משלוחים", pick a draft → URL has `load=`; press `+` on a product → line count increases immediately; press "חזרה למחסן" → overview; settings switch off → pallet appears without forklift (assert via test id on the truck's pallet count).
- [ ] **Step 3: Run** `npm run test:vitest -- loading-view shipments-overlay` and `npm run test:e2e -- truck-loading` — FAIL.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** both — PASS; `npm run typecheck` green.
- [ ] **Step 6: Commit** `feat(admin): load trucks from the warehouse map`

---

### Task 12: Admin — the shipment editor uses the same world

**Files:**
- Modify: `apps/admin/src/features/documents/editor.tsx` (replace `<LoadPlanner>` with a framed host container + `<LoadingView mode="editor">`), `editor.test.tsx`, `apps/admin/e2e/specs/truck-loading.spec.ts`

**Interfaces:**
- Consumes: Task 11's `LoadingView`, Task 9's `useHostedScene`.
- Behaviour: frame starts inside this shipment's truck (`instant`); "מחסן" button → `leave()` shows the overview (this shipment's truck + dock tag primary colour, others muted with lock, not drop targets; tapping another truck offers to open that shipment); expand → full-screen overlay hosting the same scene. Under 768 px: a 200 px preview card (never smaller) with "מסך מלא" → full-screen with the bottom sheet. Lines table and header stay in sync via the shared draft hook (one hook instance passed down, not two).
- [ ] **Step 1: Failing tests:** `editor shows the hosted scene frame for shipments`; `narrow screen shows 200px preview with full-screen button`; `other shipments' trucks are muted in the editor overview`; e2e: from `/shipments/<id>` press "מחסן" then navigate to `/warehouse` → no loading skeleton (scene reused; assert the canvas element is the same node via a test id + `elementHandle` equality).
- [ ] **Step 2: Run** `npm run test:vitest -- editor` and `npm run test:e2e -- truck-loading` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(admin): shipment editor opens in the warehouse world`

---

### Task 13: Retire the old yard, docs, full verification

**Files:**
- Delete: `apps/admin/src/features/shipping/yard-scene.ts`, `yard-scene.test.ts`, `load-planner.tsx`, `load-planner.test.tsx` (every assertion still meaningful has moved to Tasks 4, 10, 11 — check by grepping old test names)
- Modify: `apps/admin/README.md` (loading from the map, the setting), `docs/specs/backlog.md` (L3: forklift is cosmetic; L4: scene host lifetime; L5: spring-loaded glance), `apps/admin/e2e/specs/` any spec that referenced the old planner

- [ ] **Step 1: Delete; run** `grep -rn "yard-scene\|load-planner\|LoadPlanner" apps/admin/src apps/admin/e2e` — expect no hits.
- [ ] **Step 2: Run everything:** `cd apps/admin && npm run typecheck && npm run test:vitest && npm run test` and `cd backend && make check` — all green.
- [ ] **Step 3: Manual check in the browser preview** (desktop + mobile preset, light + dark): overview → ramp → truck flight is continuous; three quick `+` → three forklifts, a fourth queues with "1 בדרך"; remove mid-trip; setting off; editor → "מחסן" → `/warehouse` without rebuild. Screenshot each.
- [ ] **Step 4: Commit** `chore(admin): retire the separate truck yard`

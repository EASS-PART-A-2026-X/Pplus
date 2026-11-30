# Warehouse ↔ truck loading — one world — design

Status: for approval · 2026-11-24 · branch `feat/fleet-truck-loading`

## Intent

Today the warehouse map (`/warehouse`) and the shipment's truck yard (the load planner in the
shipment editor) are two separate 3D worlds. The user wants them to be **one**: you stand in the
warehouse, see the ramps (docks), tap a ramp or a shipment and the camera flies seamlessly into the
truck parked there, with the products to load beside it. Loading should feel like a game —
direct, satisfying, obvious — while staying a real planning tool: a forklift drives each pallet
from its shelf to the truck. The forklift animation can be switched off in Settings.

Two kinds of user, both supported:
- **On the floor** (tablet), loading today's trucks → starts from the warehouse map.
- **In the office**, planning a shipment → starts from the shipment document.

## Goals

1. One three.js world for both entry points: the warehouse map scene gains trucks, pallets and
   forklifts; the shipment editor shows that same scene (compact frame, expandable to full screen).
2. Seamless camera flight overview → ramp → truck (≈1.2 s, eased), reversible (Esc, back,
   breadcrumb). The URL reflects where you are, so refresh/share lands in the truck.
3. Loading panel beside the truck: products to load, tap or drag to add a pallet; fill & weight
   meters; pallet popover (qty / move to another truck / remove) — everything the planner does now.
4. Forklift animation: each added pallet is fetched from its rack slot along the aisles and set
   in its spot in the truck; removals go back to the shelf; moves go ramp to ramp.
5. Settings › Profile › "Animations" → **Forklift loading** on/off, per device.

## Non-goals

- No change to posting rules, weight/spot checks, or the ledger. Stock still changes only when the
  shipment is posted.
- No real-time multi-user sync of the yard (other people's edits show on refetch, as today).
- No physics, collision between forklifts, or realistic driving speed.
- No new mobile-only screen: the phone layout is the same world with a bottom sheet.

## Anti-goals (would be a failure even if it works)

- **The animation is ever the source of truth or ever blocks work.** Lines, meters, save and post
  update the instant you tap; the forklift is decoration on top.
- A visible cut/crossfade between "warehouse" and "truck" — the whole point is one camera.
- Two warehouse renderers drifting apart again.
- Waiting for animations: queueing must never make the user wait to keep working; "finish now"
  is always one tap away.
- Jank on a mid-range tablet (target: 60 fps idle-to-loading, ≥30 fps with 3 forklifts moving).

## Approaches considered

1. **One world: trucks as an extension of the warehouse map scene — CHOSEN.** Move the truck
   building, pallets, curtains, ghost spot and drive-off out of `features/shipping/yard-scene.ts`
   into a shared truck module, and mount it into `features/warehouse/scene.ts` through the
   existing extension mechanism (`scene.use(ext)`, `SceneExt.frame/pointerDown/…`, `fly`,
   `pickAt`, `makeLabel`, `material`). The shipment editor embeds the warehouse scene.
   *Trade-off:* the most rework, but the only option with a single continuous camera, real stock
   colours on the racks (needed for the forklift fetching from the right shelf) and one renderer.
2. *Yard scene becomes the shared world* (put it on `/warehouse`, teach it racks + stock) —
   rejected: duplicates what the map already does (stock colours, furniture, labels, search,
   labs); two renderers drift.
3. *Keep both scenes, crossfade at matching cameras* — rejected: the scenes draw the warehouse
   differently so the cut shows, and two WebGL contexts are heavy on tablets.

## The experience (decided with the user)

### 1. Warehouse overview (`/warehouse`)
- Every dock gets a floor marker. A dock holding a truck from an **open shipment draft** shows the
  truck backed in, with a badge `D2 · 7/10 משטחים` (pallets used / spots).
- Empty docks show a dashed bay with `+`. Tapping one shows a **"משלוח חדש ברמפה D2"** button;
  the draft is created only when that button is pressed (never on the tap itself). *(Claude's call.)*
- A **"משלוחים"** button in the map's toolbar opens a short list of today's open shipment drafts
  (customer, truck(s), fill). Picking one = tapping its ramp.

### 2. The fly-in
- ≈1.2 s eased flight from the overview through the dock door to the loading camera. Rack/zone
  labels and map chrome that are irrelevant fade out; the racks stay as context. The loading
  panel slides in during the flight (same duration, same easing).
- Reverse: Esc, browser back, the breadcrumb `מחסן ראשי › רמפה D2 › משלוח #1042`, or "חזרה למחסן".
- URL: `/warehouse?load=<documentId>&truck=<vehicleId>` (exact param names are the builder's call).
  Opening that URL lands directly in the truck (no flight on first load; flight on navigation).
- `prefers-reduced-motion`: flights are instant (the scene already honours this).

### 3. Loading camera
- Raised three-quarter view: the open cargo box **and** the last aisles leading to the dock are
  both in frame, so arriving forklifts are visible. The existing truck/inside/top views remain as
  view buttons.

### 4. Loading panel (side panel; bottom sheet on phones)
- Products to load: picture, name, on-hand, `+`. Search. Tap `+` or drag onto the truck → one
  pallet (or one display unit for an item without a pallet unit) — same rule as `plannerAdd` today.
- When a product is hovered/selected, its rack slots on the map pulse ("where to pick it").
- Meters per truck: pallets/spots and kg/payload; amber within 10 %, red over (existing
  `loadState`). Over-limit still blocks posting; auto-split stays.
- Pallet popover on tap (existing): change quantity, move to another truck, remove.
- Fleet drawer (existing) to add/remove trucks for this shipment.
- **"חזרה למחסן"** flies back to the overview; the shipment stays a draft and the truck stays open
  at its ramp. The words "close"/"dispatch" are kept for posting only: **"שגר משאית"** in the panel
  posts the shipment (same confirmation as the editor's post), then curtains close and the truck
  drives out of the ramp — today's ending.

### 5. Shipment editor entry
- The editor's planner area shows the same warehouse scene in its frame, starting inside this
  shipment's truck. A **"מחסן"** button flies out to the overview (other shipments' trucks visible,
  read-only from here), and **expand** makes the frame full screen. Everything else in the editor
  (lines table, header fields, posting) is unchanged and stays in sync with the scene.

## Forklift loading (decided with the user)

- **Trip on add:** a forklift starts at a parking spot by the dock, drives to the item's slot
  holding the most stock (from the map's derived `StockMap`; `slotsOfItem`), raises its forks to the
  slot's level, pulls the pallet, lowers, drives to the dock, backs into the truck, sets the pallet
  on its spot, reverses out and parks. Route: the aisle path from `features/warehouse/tools.ts`
  (`pickRoute`/A* on `floorGrid`, `dockPoint`) — never through racks.
- **No rack slot for the item:** the pallet comes from a staging area next to the dock.
- **Game speed:** a whole trip lasts ≈2–4 s scaled by route length (clamped).
- **State is instant:** the line and meters update on tap. The pallet's target spot shows a faint
  outline ("reserved") until the forklift drops the pallet. Saving/posting never wait.
- **Concurrency:** up to 3 forklifts at once; further trips queue. A chip "4 בדרך" shows the
  queue; tapping it finishes all trips instantly (pallets snap in).
- **Remove:** a forklift carries the pallet from the truck back to its shelf.
  **Move to another truck:** carried dock to dock.
- **Leaving the truck / navigating away** mid-trip: remaining trips complete instantly (no
  half-carried pallets left in the world).
- **Off (setting) or reduced motion:** pallets drop into their spot with today's short bounce.

## Settings

- Settings › Profile gets an **"אנימציות"** section with one switch: **"טעינה במלגזה"** (forklift loading).
- Stored per device in `localStorage` (a slow warehouse tablet may turn it off while the office
  PC keeps it on). Default: on, except off when `prefers-reduced-motion: reduce`.
- Read through a tiny hook/store so the scene reacts without a reload. Camera fly-ins are **not**
  governed by this switch (they keep you oriented); they follow reduced-motion only.

## Constraints

- Mostly frontend: `apps/admin` (React 19, TanStack Query, three.js lazily loaded as its own chunk,
  Tailwind tokens, Hebrew RTL UI, light/dark themes). Backend (stored dock, below) follows the stack and rules in `CLAUDE.md`.

- `make check` green (ruff, mypy, import-linter, pytest+coverage, openapi-check) plus the admin
  app's own lint/type/test/e2e. Unit tests for pure logic (routes, trip timing, queue, dock
  assignment); component tests through the existing test harness; three.js stays out of React.
- Keep the scene "render only when something changed": idle yard costs nothing; forklifts mark
  the scene dirty only while moving.
- Labels and copy in Hebrew, numbers in tabular figures; problem+json errors unchanged.
- The existing `load-planner.test.tsx`, `yard-scene.test.ts`, `fleet-drawer.test.tsx` behaviours
  are carried over (tests move with the code, not deleted).
- Keyboard: every scene action has a non-pointer path (product `+` buttons, truck tabs, Esc).

## Where a truck loads (decided with the user: stored)

Each truck on a shipment stores **the warehouse and the dock it loads at**, so every device shows
it in the same place and it never jumps when other drafts change.

- Backend: a new tenant table, one row per (shipment document, vehicle): `document_id`,
  `vehicle_id`, `location_id` (the warehouse), `dock_id` (the dock's id in that warehouse's layout),
  following every `CLAUDE.md` rule (RLS ENABLE+FORCE, `tenant_id`, timestamps, UUIDv7, reversible
  hand-reviewed migration, `version` on the document, `Idempotency-Key` on mutations). Table
  name, endpoint shape and whether it rides on the document payload are the builder's call; log
  the decision in `docs/specs/backlog.md` and update Appendix C / README / OpenAPI in the same commit.
- Rules: one dock holds at most one truck of open drafts in a warehouse (a second claim is refused
  with a new stable error code, Hebrew + English message). Posting or deleting the draft frees the
  dock. A dock id that no longer exists in the layout (the dock was removed on the map) shows the
  truck in the yard's staging lane, flagged "needs a ramp", until it is given a free one.
- Choosing: adding a truck to a shipment puts it at the first free dock of the warehouse being
  viewed (on `/warehouse`: the warehouse on screen; in the editor: the warehouse last used for
  this shipment, else the device's last-viewed warehouse). The truck's dock can be changed from the
  truck's label ("move to ramp…"), offering only free docks.
- Existing drafts without rows: their trucks show in the staging lane until placed; nothing is
  migrated automatically.

## Review round 1 (user's review, decisions)

Engineering:
- **Forklifts at the dock:** the dock door and the truck are a single-occupancy zone. A forklift
  heading in waits at a dock waiting point just outside the door while another is inside or
  reversing out, then goes. Pure logic (testable), no physics. In the aisles, forklifts keep to
  their own lane offset (right-hand side of the path) so two passing don't overlap; exact offset is
  the builder's call.
- **Which shelf a pallet comes from:** allocation is computed, not remembered: the slot stock
  (`StockMap`) minus the pallets of that item already on open drafts' trucks, taken from the fullest
  slot first. It is a pure function of data both devices share, so five quick taps go to five
  pallets on the right shelves, and two tablets agree. When the shelves run out, the forklift
  comes from the staging area and the product row says "not enough on the shelves".
- **Saving bursts:** the shared autosave hook keeps at most one save in flight per draft; changes
  made meanwhile are coalesced (short debounce, ~300 ms) and sent with the version the previous
  save returned. A 409 then means someone else changed the draft (handled as described below).
- **One scene across screens:** the warehouse scene lives in a host owned by the app shell and is
  moved (reparented) into whichever screen shows it, so going from the shipment editor to
  `/warehouse` and back never rebuilds it. When no screen has used it for ~60 s it is disposed
  to free GPU memory.

UX:
- **Focus while loading:** inside a truck, racks not involved in this shipment are dimmed and
  desaturated; the dock, the truck and the racks holding this shipment's products stay at full
  colour.
- **Touch accuracy:** a glowing outline marks the pallet under the finger/cursor before anything
  opens. On tablets and phones, a tapped pallet's details (qty / move / remove) replace the
  bottom sheet's content with a "חזרה למוצרים" back button instead of a popover over the 3D.
  Desktop keeps the popover.
- **Over-limit is tied to the pallet:** the reserved outline of the pallet that pushes a truck over
  its weight or spots pulses red immediately, so the red meter points at a specific pallet. Pallets
  with no free spot are shown as one red overflow stack by the door with a counter (`+3 חורגים`),
  never as several pallets on the ramp (round 2).
- **Product hover with shelves off-screen:** slots inside the camera view pulse; slots outside it get
  a small direction arrow at the screen edge. Press-and-hold the arrow flies the camera to the
  shelf; releasing flies back to the truck (spring-loaded glance, round 2). A plain tap shows the
  hint "החזק כדי להציץ". Keyboard: Space held on the focused arrow does the same.

## Review round 2 (user's review, decisions)

Engineering:
- **Scene host lifecycle:** `SceneHost.acquire(container): Promise<WarehouseScene>` returns the live
  scene, or builds a new one if it was disposed. `release(container)` detaches it and removes
  every extension and listener the releasing screen added, so the editor never inherits
  `/warehouse` edit state. Idle disposal (~60 s with no holder) stays.
- **Dock claim race:** the client normally does not choose a dock id when adding a truck: it asks
  the server for "the first free dock in warehouse X", and the server picks it under a row lock, so
  two devices cannot get the same dock. An explicit choice ("move to ramp…") that loses a race
  gets the `dock.taken` error; the client then re-reads the free docks and shows "the ramp was just
  taken" with the list again. With no free dock, the truck goes to the staging lane with the
  message "אין רמפה פנויה" — never a dead end.
- **Allocation vs. refetch:** a trip's source shelf is fixed when the trip is queued. Background
  refetches recompute allocation only for trips queued after them; a forklift already on its
  way never changes course.
- **Cancel in transit:** if a pallet is removed while its forklift is on the way: before pick-up →
  the forklift aborts and returns to parking; after pick-up → it turns around and puts the pallet
  back on its shelf. A forklift never sets down into a spot that no longer exists.

UX:
- **Glance:** press-and-hold, as above.
- **Overflow:** one stack with a counter, as above.
- **Whose truck:** in the shipment editor's overview, this shipment's truck and dock tag use
  the primary brand colour; other shipments' trucks are muted (partly transparent) with a small
  lock on their tag, and refuse drops (the ghost stays off over them).
- **Shipment editor on narrow screens:** the scene shows as a preview card (~200 px high,
  never squashed), with a prominent "מסך מלא" button that opens the full loading experience with
  the bottom sheet.

## Calls made after the builder check (Claude's, correctable)

- **Which shipments show on the map:** every open (unposted) shipment draft of the warehouse
  being viewed, whatever its date. A draft with no truck takes no dock; it still appears in the
  "משלוחים" list, marked "no truck yet", and opening it adds the first free truck at a free dock.
  The list is sorted with today's drafts first.
- **Saving from `/warehouse`:** each change saves the draft immediately, the same way the editor's
  autosave does. The editor's line state and autosave (with `version`) are pulled out into a shared
  hook that both the editor and the map use. On a 409 version conflict, the map re-fetches the draft
  and re-applies the pending change (add, qty, move and remove are each re-applicable to the
  fresh lines). If that fails, it shows the existing conflict message and the refreshed state.
- **"משלוח חדש ברמפה D2":** opens a small popover on the map asking for the customer (the
  existing partner picker) and the truck (defaults to the first free active truck). Confirm creates
  the draft at that dock and flies straight into the truck. Cancel leaves nothing behind.
- **Editing rights follow the shipment, not the camera:** in the shipment editor, this
  shipment's own truck stays editable when you fly out to the overview; other shipments' trucks
  are read-only there (tapping one offers to open that shipment). On `/warehouse`, every open draft
  is editable.

## Left to the builder

- Module split and names (shared truck module, loading extension, forklift extension), and how
  the shipment editor hosts the warehouse scene (likely the same `WarehouseScene` with a
  "compact" inset and editing disabled).
- Exact URL params, easing curves, forklift model detail (low-poly, merged geometry, shared
  materials), parking/staging positions, route smoothing at corners.
- How `yard-scene.ts` is retired (fully replaced; delete once its tests have moved).
- Performance tactics (instancing pallets, one shadow caster, LOD for forklifts in overview).

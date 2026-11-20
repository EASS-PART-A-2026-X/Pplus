# Pplus admin — storage management UI

The owners' warehouse app from [`docs/design/02-storage-management-ui.md`](../../docs/design/02-storage-management-ui.md), built on the tokens and rules in [`00-design-system.md`](../../docs/design/00-design-system.md). Hebrew-first, RTL-first. It talks only to the FastAPI backend (`/api/v1`); it never touches the database.

## Run it

Needs Node 20+ and the backend running on `http://localhost:8005` (see `backend/README.md`: `make up && make seed`, or `make dev`).

```bash
cd apps/admin
npm install
npm run dev          # http://localhost:3000  (/api is proxied to :8005)
```

Port 3000 matches the backend's default `CORS_ORIGINS`, and the dev proxy makes the calls same-origin anyway. To point at another backend: `PPLUS_API_ORIGIN=http://host:8005 npm run dev`.

Optional — 60 days of realistic receipts, shipments and adjustments so the charts and the Today queue have something to show. Run once, right after `make seed`, against an empty history:

```bash
npm run demo         # node scripts/demo-activity.mjs [--api http://localhost:8005/api/v1] [--days 60]
```

It writes only through the public API. It moves the seed's opening balance to the start of the history (posts it backdated and reverses the seed document, so the ledger shows the pair) and leaves two drafts open.

| Script | What |
| --- | --- |
| `npm run dev` | Vite dev server on :3000 |
| `npm run build` | Type-check, then production build to `dist/` |
| `npm run typecheck` | `tsc` only |
| `npm run api:types` | Regenerate `src/api/schema.d.ts` from `backend/openapi.snapshot.json` — run after any API change |
| `npm run demo` | Demo activity (above) |
| `npm test` | Whole test suite: unit + desktop E2E + mobile E2E |
| `npm run test:unit` / `npm run test:e2e` | Only the unit tests / only the browser tests |
| `npm run test:ui` | Playwright's interactive runner (watch, time-travel debugging) |
| `npm run test:report` | Open the last HTML report (written on CI runs) |

## Tests

Playwright drives the real app in a browser against **an in-memory mock of the API** (`e2e/mock/`), so the suite needs no backend, database or network. The mock keeps state across requests (create → post → reverse works end to end), derives every balance from the moves it records, and answers errors as RFC 9457 problem+json like the backend. Each test starts from the same seed (`e2e/mock/db.ts`; the balances the specs rely on are listed at the bottom of that file).

```bash
npm test                                  # starts Vite on :4317 by itself
npx playwright test e2e/specs/items.spec.ts -g "CSV"   # one file / one test
```

- **Browser:** the system Microsoft Edge (`channel: 'msedge'`), so nothing is downloaded from the public Playwright CDN. `PW_CHANNEL=chrome` uses Chrome; `PW_CHANNEL=none` uses a Playwright-managed Chromium (CI images that ship one). `PW_PORT` changes the port.
- **Layout:** `e2e/specs/*.spec.ts` — one file per screen, every button, filter, tab, dialog and shortcut, at 1600×1000 (desktop split views on); `mobile.spec.ts` runs on a Pixel 7 viewport. `e2e/unit/` — `src/lib` formatting and stock maths, and the bidi guard, with no browser.
- **Writing a spec:** use `test`/`expect` from `e2e/fixtures.ts`. Change `api.db` before `app.goto()` to shape the data; assert requests with `api.callsTo(method, path)`; inject failures with `api.failNext({ method, path, status, body })`, `api.offlineNext(...)` or pause one with `api.hold(...)`. A test fails if the app calls an endpoint the mock does not implement — add it to `e2e/mock/server.ts` when the API grows.
- **Known bugs** are pinned as `test.fail(true, 'BUG: …')`: they pass while the bug exists and fail once it is fixed, as a reminder to drop the annotation.

## What is in it

| Route | Screen |
| --- | --- |
| `/` | Redirects to `/warehouse` — the map is the default screen |
| `/today` | The queue (out of stock, open drafts, below reorder point — one action each), stock of the top movers with a gauge against the reorder point and **days of cover** computed from 30 days of shipments, a 30-day pulse, recent postings |
| `/items` | Catalog with search (name, SKU, barcode, `75×90`), quick filters, sorting, CSV export, J/K row navigation |
| `/items/:id` | KPIs (on hand / reserved / available / days of cover / reorder point), 90-day stock level and in/out charts, moves with running balance, spec editor, unit hierarchy with converter, reorder point with the computed suggestion and its formula, publish toggle, audit history |
| `/items/new` | Six required fields; unit chain builder with a live conversion check |
| `/receipts`, `/shipments`, `/adjustments` | Lists with status filters and CSV |
| `…/new`, `/documents/:id` | One document anatomy for all kinds: header, lines with item picker (barcode-scanner friendly), per-line *after posting* balance, negative-stock block, expected-vs-received delta with the >20 % acknowledgement, confirm dialog that names the consequence, reverse, print. Lines become cards on a phone |
| `/warehouse` | The warehouse map: a 3D model of the floor (three.js, loaded on demand). Search an item to see every slot it sits in, drill from zone to rack to slot, colour by item / zone / fill. Edit mode also edits the building itself (floor size, zones — name, colour, place, size — and loading docks; *מבנה המחסן* at the top of the side panel) and keeps a whole rack or one level for a product even when it has no stock (*שמירת מקום למוצר* in the rack panel). Each product's look on the map — colour and packaging (cartons, sacks, or nylon-wrapped bundles of bags) — is set in the slot panel (*מראה במפה*) and stored per device (`pplus.warehouse.looks.v1`). **Several warehouses:** the tabs above the map switch between saved warehouses (*מחסן חדש*: from the sample floor, an empty floor, or a copy of the current one without products; rename and delete from the ⋯ menu), and *כל המחסנים* shows all of them side by side, read-only — choosing a rack there and pressing *ערוך פריסה* opens its warehouse in edit mode. Plans are stored per device (`pplus.warehouse.sites.v1`; a plan saved before warehouses existed becomes the first one). Edit mode: drag racks on a 0.5 m grid (or arrow keys), resize, rotate, add and remove them, assign items to slots or auto-place, undo, save. On a desktop the page fits the window (no page scroll; the side panel scrolls on its own). **Full-window mode** (*מסך מלא*, in the header or under the zoom buttons; `Esc` leaves it) gives the map the whole window, with the title, warehouse tabs, toolbar and side panel as floating widgets that fold away; the camera frames the floor in the part the widgets leave uncovered. The sample floor is 48 × 30 m with ~4 m aisles. Quantities come from `/items`; the floor plan and the item → slot plan are stored in the browser until the API can hold them (see `docs/specs/backlog.md`, *Warehouse map*) |
| `/moves` | The append-only ledger with filters; reversal pairs linked both ways |
| `/customers`, `/suppliers` (+ `/:id`) | Lists, create/edit, history |
| `/settings/*` | Capabilities, business rules, adjustment reasons, ledger rebuild-and-compare, user guide (show / hide, progress, chapters) |

**Desktop mode.** The same design, laid out for big screens. Pages widen to 1,760 px from 1,536 px up. Table columns appear by the table's own width (CSS container queries), so the same table works full-width, beside a side panel, and on a phone.
- **Items:** from 1,400 px wide, a list on one side and a preview pane on the other (three figures, days of cover, 60-day chart, last moves). Click selects, double-click or `Enter` opens, `J`/`K` move the selection. The pane can be hidden, and the choice is remembered per device. Wide tables add the SKU, category, reserved, a 30-day sparkline per item, days of cover and the site columns.
- **Today:** three columns from 1,536 px — the queue as an inbox, stock with sparklines, the 30-day pulse and recent postings.
- **Item page:** a sticky side card with the facts that otherwise sit behind tabs (identifiers, last receipt and shipment, unit chain, reorder settings).
- **Documents:** a sticky summary of what posting will do — totals per unit, each item's balance before → after against its reorder point (flags a line that drops below it or brings it back above), and a checklist of what is still missing.
- **Ledger:** filters become a sticky rail, with in/out/net totals when one item is selected.
- **Density:** the top bar's row-density toggle switches tables to 36 px rows, so the whole catalog fits on one screen.

**"Why this number."** Every stock figure is a control (dotted underline). Clicking it, or pressing `E` on it, opens the drawer: the literal arithmetic (on hand − reserved = available), the same stock in each unit, reservations, and the moves that produced the number with the balance after each one.

**Keyboard.** `Ctrl/⌘ K` search and commands · `/` focuses the page filter · `N` then `R` / `S` / `A` / `I` creates a receipt / shipment / adjustment / item · `J` / `K` move through table rows, `Enter` opens.

### User guide (מדריך למשתמש)

A guided tour in Hebrew of every screen. It has 13 chapters and is built in `src/features/guide/`.

- **Files:**
  - `content.ts`: the text, with one target selector per step.
  - `state.ts`: the pure state rules.
  - `guide.tsx`: the card, the spotlight, the pill and the contents list.
- **First visit:** an invitation offers «התחל סיור» / «אחר כך» / «אל תציג».
- **During the tour:** the card is non-modal, so the page stays usable. A ring spotlights the element each step describes, and the guide moves to that step's screen.
- **Pause:** the pause button or `Esc` closes the card and keeps the place. A «המשך המדריך» pill then resumes from the same step, even after a reload.
- **Hide:** «הסתר את המדריך» (✕ on the open card or on the pill) or «אל תציג» on the invitation hides the guide, with an undo. Progress is kept.
- **Settings → מדריך** (`/settings/guide`, also «מדריך למשתמש» in `Ctrl+K`):
  - shows or hides the guide;
  - shows progress;
  - opens any chapter;
  - restarts the guide.
- **Storage:** state is kept per device in `localStorage` key `pplus.guide.v1`. Tabs stay in sync.
- **Keeping it accurate:** when a screen's labels change, update `content.ts`. `e2e/specs/guide.spec.ts` walks every step and fails if a step lands on the wrong screen, or if a target not marked `optional` is missing. The other specs start with the guide hidden (fixture option `guide`, default `'hidden'`).

### Warehouse map build mode

Edit mode works like a building game (`src/features/warehouse/build/`; the active tool is one shared store, `build/tool.ts`):

- **Build bar** (bottom of the map): select (`V`), draw zone (`Z`), product brush (`B`), eraser (`E`), and catalogs of rack presets, furniture and docks. A ghost follows the pointer, green when it fits and red with the reason when it doesn't; `R` rotates, click places, `Shift`+click keeps placing, `Esc` or right-click cancels.
- **The building on the map**: drag a rectangle to draw a zone; select a zone to get resize handles (corners and edges) and drag it to move; drag the right/front wall handles to resize the floor; slide docks along the front wall. While dragging, distances to the nearest rack, furniture or wall are shown in metres. The number fields in *מבנה המחסן* stay as the precise alternative.
- **Products**: paint a product across slots with the brush (one undo step per stroke; `Shift` paints a straight run), erase the same way, drag a product from *מוצרים לשיבוץ* onto a slot, or let it suggest slots (fast movers near the docks, low levels first).
- **Furniture** for orientation: offices, kitchen, restrooms, packing tables, pallet scale, forklift charging, recycling, pillars, stairs, doors, fire points and signs (`fixtures` on the layout; rules in `fixtures.ts`). Racks and furniture can't overlap; pick routes walk around furniture; signs, doors and fire points don't block aisles.
- **Undo / redo**: `Ctrl+Z`, `Ctrl+Shift+Z` or `Ctrl+Y`.

### Warehouse map labs (experimental, switchable)

Nine game-inspired map features live in `src/features/warehouse/labs/`, one file each, and can be switched on or off from the **ניסיוני** button on the map (per browser, `localStorage` key `pplus.warehouse.labs.v1`; all on by default):

| Lab | What it does | Keys |
| --- | --- | --- |
| `xray` | Racks between the camera and the selection turn see-through; level slicer | `X`, `PgUp` / `PgDn` |
| `lenses` | Six colour lenses: item, zone, fill, low stock, pick frequency (30 days of shipments), idle stock (no move in 60 days) | `1`–`6` |
| `placement` | While dragging a rack: alignment guides and magnet, forklift-aisle bands, narrow-aisle warning | — |
| `plan` | In edit mode, shows what changed against the saved layout; save opens a summary that counts pallets that would have to move | — |
| `multiselect` | Shift+drag box select, Shift+click, select all; move, rotate, delete, align and distribute together | `Ctrl+A`, arrows, `R`, `Del` |
| `copy` | Copy, paste, duplicate a rack; repeat it as a row at a fixed spacing | `Ctrl+C` / `Ctrl+V` / `Ctrl+D` |
| `radial` | Right-click radial action menu on a rack or slot; shortcut sheet | `?` |
| `route` | Pick route for an open shipment draft: walk from the dock through each slot (A* over the aisles), with distance | — |
| `live` | Floating `+N` / `−N` when stock changes, slot pulse, selection glow, racks settle when dropped; refreshes stock every 20 s | — |

The scene exposes one extension point (`SceneExt` / `scene.use()` in `scene.ts`); pure logic is in `tools.ts` (unit-tested in `e2e/unit/warehouse-tools.spec.ts`). **To remove a lab for good:** delete its file (and its `.css` / `e2e/specs/warehouse-lab-<id>.spec.ts`), its entry in `LABS` in `labs/registry.tsx`, and the line marked `// lab: <id>` in `src/pages/warehouse.tsx`.

## How it is built

React 19 + TypeScript (strict), Vite, Tailwind v4 with the design tokens as `@theme` variables (`src/index.css`), Radix primitives, TanStack Query, `openapi-fetch` with types generated from the backend's OpenAPI snapshot, `cmdk`, Lucide, `sonner`. IBM Plex Sans Hebrew is self-hosted via `@fontsource`. Charts are hand-built SVG (`src/components/charts.tsx`). The choice of Vite over Next.js for this app is [ADR 0007](../../docs/adr/0007-admin-spa-vite.md).

- `src/api/` — typed client, Idempotency-Key on every mutation, RFC 9457 errors surfaced with the backend's Hebrew message; query hooks.
- `src/lib/` — formatting (`Intl` he-IL, `d.M.yyyy`, units with Hebrew singular/plural), stock maths (signed moves, running balances, coverage), labels.
- `src/components/` — primitives (`Button`, `Field`, `Chip`, `Stamp`, `SpecDimension`, `Drawer`, …), shell, command palette, item picker, charts, `BidiText` (every `N×M` in an LTR island so `75×90` can never render as `90×75`).
- `src/features/explain.tsx` — the drawer and the `Qty` control. `item-preview.tsx` and `doc-summary.tsx` are the desktop side panels; `src/lib/use-media.ts` holds the breakpoint and density hooks.
- `src/pages/` — one file per area.

Every list and page has loading (skeletons), empty and error states. Optimistic-lock conflicts (`409 version.conflict`) refresh the draft in place; `stock.negative` names the item; `stock.busy` offers a retry.

## Not yet (needs backend work first)

Login and roles (`AUTH_MODE=session`), quotes and orders with reservations, leads, counts, photo receiving through the AI service, tenders, notifications, and the Today endpoint (`GET /today` — the queue is computed in the client from items and drafts until then). The shell, the queue and the document anatomy are laid out for them; add their routes and nav items as the endpoints land.

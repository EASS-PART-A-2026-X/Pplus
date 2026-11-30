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
| `npm run test:vitest` | Component and logic tests in jsdom (Vitest + Testing Library), `src/**/*.test.ts(x)` |
| `npm run test:vitest:coverage` | The same, with a v8 coverage report (`coverage/`) and the thresholds in `vitest.config.ts` |

## Tests

### Component and logic tests (Vitest)

`src/**/*.test.ts(x)` run in Node with jsdom through Testing Library (`@testing-library/react`, `user-event`, `jest-dom`); setup in `src/test/setup.ts`, config in `vitest.config.ts`. They cover the pure modules in `src/lib`, `src/api`, every component in `src/components`, and most of `src/features` (including the warehouse's pure rules and several of its components). The browser suite below is separate and unchanged. The test files are typechecked by `tsconfig.test.json` (the `typecheck` script), and kept out of the app build.

Coverage is a regression floor, not a claim of completeness. Page screens (`src/pages`) are covered through a fake API that answers the real endpoints (`src/test/fakeApi.ts`). Not yet covered: the 3D warehouse scene (WebGL), most warehouse and documents React components, and the guide overlay. `npm run test:vitest:coverage` prints the gaps.

### End-to-end tests (Playwright)

Playwright drives the real app in a browser against **an in-memory mock of the API** (`e2e/mock/`), so the suite needs no backend, database or network. The mock keeps state across requests (create → post → reverse works end to end), derives every balance from the moves it records, and answers errors as RFC 9457 problem+json like the backend. Each test starts from the same seed (`e2e/mock/db.ts`; the balances the specs rely on are listed at the bottom of that file).

```bash
npm test                                  # starts Vite on :4317 by itself
npx playwright test e2e/specs/items.spec.ts -g "CSV"   # one file / one test
```

- **Browser:** the system Microsoft Edge (`channel: 'msedge'`), so nothing is downloaded from the public Playwright CDN. `PW_CHANNEL=chrome` uses Chrome; `PW_CHANNEL=none` uses a Playwright-managed Chromium (CI images that ship one). `PW_PORT` changes the port.
- **Layout:** `e2e/specs/*.spec.ts` — one file per screen, every button, filter, tab, dialog and shortcut, at 1600×1000 (desktop split views on); `mobile*.spec.ts` (`mobile`, `mobile-today`, `mobile-documents`, `mobile-partners`, `mobile-warehouse`, and `mobile-warehouse-layout`: the phone map at 375×667 and 390×844 — map share, sheet snap points, tap targets, rotation, axe; `mobile-warehouse-modes`: phone landscape, touch tablets and building on a phone) run on a Pixel 7 viewport. Cross-cutting specs: `shortcuts`, `user-menu`, `notifications`, `not-found`, `guide`, and `a11y` (below). `e2e/unit/` — pure logic with no browser: `src/lib` formatting, stock maths, dates, table helpers (`table`), forms and autosave (`forms`), the shared building blocks (`building-blocks`), documents, partners, item page, item suggestions, settings search, product look, warehouse geometry, and the bidi guard.
- **Accessibility:** `e2e/specs/a11y.spec.ts` runs axe (`@axe-core/playwright`, WCAG 2.1 A/AA rules) on every screen — Today, items, an item, new item, the three document lists, a new, a draft and a posted document, moves, customers and a customer, suppliers and a supplier, every Settings tab, the warehouse map and the 404 — in light **and** dark mode, and fails on any serious or critical violation. The 3D canvas itself is excluded (its content is repeated in the side panel). When you add a screen, add it to `SCREENS` there.
- **Writing a spec:** use `test`/`expect` from `e2e/fixtures.ts`. Change `api.db` before `app.goto()` to shape the data; assert requests with `api.callsTo(method, path)`; inject failures with `api.failNext({ method, path, status, body })`, `api.offlineNext(...)` or pause one with `api.hold(...)`. A test fails if the app calls an endpoint the mock does not implement — add it to `e2e/mock/server.ts` when the API grows.
- **Load:** the `mobile` project runs at most 4 workers at a time (`workers` on the project in `playwright.config.ts`): its specs drive the WebGL warehouse map, and a dozen at once starve each other until `page.goto` times out. The desktop project uses every worker. In CI (`.github/workflows/frontend-ci.yml`, job `admin-e2e`) the suite runs as four shards side by side (`npm run test:e2e -- --shard=N/4`), each under a 20-minute limit.
- **Timing-sensitive input:** a hardware scanner is emulated inside the page (`scan()` in `document-editor.spec.ts`), not with `keyboard.type`, whose per-key round trips outgrow the editor's 50 ms scanner window on a loaded machine.
- **Known bugs** are pinned as `test.fail(true, 'BUG: …')`: they pass while the bug exists and fail once it is fixed, as a reminder to drop the annotation.

## What is in it

| Route | Screen |
| --- | --- |
| `/` | Redirects to `/warehouse` — the map is the default screen |
| `/today` | The queue (out of stock, open drafts, below reorder point — one action each; several out-of-stock items get one *צור טיוטת קבלה לכולם* draft). Each card can be snoozed until tomorrow or ignored, with undo (`pplus.today.hidden.v1`, per device). *Since your last visit* (`pplus.today.visit.v1`) lists what changed. Stock of the top movers with a gauge against the reorder point and **days of cover** from 30 days of shipments; the 30-day pulse shows Δ against the previous 30 days, every bar has a tooltip and opens that day in the ledger; recent postings. On a phone the sections are cards |
| `/items` | Catalog: search by name, SKU, barcode, `75×90`, and an **icon filter panel** (ITM-8: category drawn as its product, a size shelf drawn to scale, stock and website, thickness, colour — each with a live count; a ✓ on an icon selects all its products; *צריך להזמין* beside the search; logic in `src/lib/item-facets.ts`), URL state (`?q=&category=&size=&mic=&color=&stock=&web=&sort=`; the old `filter=low|published` still works), the product picture is the row's checkbox (Shift for a range), sort on every header, **column picker** (`pplus.items.columns.v1`), **saved views** (`pplus.items.views.v1`), row actions on hover (receipt / shipment / adjustment), multi-select with a floating bar (a receipt for all of them, deactivate with undo), CSV in ⋯, J/K, camera barcode scan where the browser has `BarcodeDetector`. Preview: closed by default, a click (or Space) opens it — from 1,280 px a resizable column (400 px by default, `pplus.items.preview.v2`), below that a drawer. On a phone: cards, the icon filters in the *סינון* sheet and the *מוצר חדש* FAB |
| `/items/:id` | KPI row (on hand / reserved / available / days of cover / reorder point, units switchable), stock chart for 30 / 90 / 365 days, moves with running balance; values edit **in place** (click a value, Enter saves, Esc cancels, undo toast). ⋯: duplicate (`/items/new?from=`), print a label (60×40 Code128), copy link, publish / unpublish, deactivate. Previous / next through the list it was opened from (`pplus.items.nav.v1`), also `J` / `K`. Unit hierarchy with converter, reorder point with the computed suggestion and its formula, audit history |
| `/items/new` | Name and SKU suggestion, SKU / barcode uniqueness checked while typing, the unit chain as a live sentence, a folded *מראה* (look) section, reorder point required. Sticky actions *צור מוצר* and *צור והוסף עוד*; `?from=<id>` starts as a copy |
| `/transfers` (+ `/transfers/new`) | Stock moved between internal locations (shelves or warehouses), under the `locations` capability: the same list and editor as the other documents, with *מאיפה* / *לאן* on the header (one route per document, applied to every line) instead of a partner; posting leaves the item's total unchanged. `G X` / `N T` |
| `/receipts`, `/shipments`, `/adjustments` | Lists on `DataTable`: search, status chips with counts, partner and date filters (presets or from / to) under *סינון*, URL state, a summary line (documents, lines, totals per unit), drafts pinned, CSV in ⋯, *new* as the primary action (a FAB on a phone) |
| `…/new`, `/documents/:id` | One document anatomy for all kinds. Drafts **autosave** (1.5 s, with `version`; *נשמר · לפני רגע*), `Ctrl+S` saves now, `Ctrl+Enter` posts. A barcode scanner works anywhere on the page; the item picker takes a scanned barcode too. Prefill from the URL: `?item=<id>` (repeatable) or `?items=a,b`, and `?copy=<id>` (duplicate a document). Quick start: copy the supplier's last receipt / repeat the customer's last shipment. Per-line *after posting* balance, negative-stock block, *השווה לכמות צפויה* opens the expected column with the >20 % acknowledgement; the post dialog sums up the impact per item (before → after, reorder-point crossings). Posted: reverse, duplicate, an A4 print (`Ctrl+P`) whose header uses the business details from Settings (name, logo, tax id, address) when they are set. On a phone: a focus-mode task screen (the bottom tabs step back; `src/lib/focus-mode.ts`), lines as cards, a big *סרוק ברקוד* button whose dialog also uses the camera where `BarcodeDetector` exists |
| Shipments: loading | `/shipments/new` and shipment drafts open with **העמסה**: a 3D yard of the real warehouse (the map's plan: walls, racks, a door per dock) with the shipment's trucks backed onto the docks, loaded with wrapped pallets (`src/features/shipping/`). Products are added by the pallet: tap a product in the strip, or drag it onto any truck (a see-through pallet shows where it lands; on touch, hold to lift). Click a pallet to change its quantity, move it to another truck or remove it. Each truck shows weight against its payload and pallets against its floor spots (amber within 10 %, red over); posting is blocked over a limit, and *חלק אוטומטית* spreads the load. Views: truck, inside the box, from above, the whole yard. *צי המשאיות* manages the fleet (`/vehicles`). After posting the curtains close and the trucks drive out |
| `/warehouse` | The warehouse map (details in the sections below). **View / edit split:** viewing shows the map, search, *צביעה: מוצר ▾* (one lens menu) and one overview panel (no tabs, no *התראות* tab); the build tools, zoom steps and side-panel tabs appear in edit mode (*ערוך פריסה*). Opens **from above** by default (`pplus.warehouse.view.v1`); a 3-step onboarding card on the first visit (`pplus.warehouse.onboarding.v1`). With the `locations` capability the plan is **saved on the server** (`/warehouses/{id}/layout`; the first local warehouse migrates to the default one and a local copy is kept); without it, per device. Active warehouse: `pplus.warehouse.active.v1`. The map-app layout is used on a phone (portrait and landscape) and on a touch tablet up to 1199 px wide; a mouse window keeps the desktop layout. A phone can build too: *ערוך פריסה* is in the ☰ menu and an edit strip (save, undo, redo, leave) sits under the bar. It is laid out like a map app (`src/features/warehouse/mobile-map.tsx`): the map fills the screen; over it a slim bar (☰ menu with the warehouses, labs and *צא ממסך מלא*; search; hide-all), chips for view angle and colouring, round buttons (show all, multi-select) and a bottom sheet with the details panel that drags between peek (title and count), half and 90 %. A tap on a rack or cell opens the sheet half way and centres it above the sheet; panning or zooming folds the sheet and slides the bar away until the next tap. Labs are hidden unless enabled (below) |
| `/moves` | The append-only ledger: one filter bar on top (item, kind, dates) with URL state, **grouped by document** by default (expand a group for its lines), and with one item chosen a **stock card** with a running balance and in / out / net. Reversal pairs linked both ways. CSV in ⋯, *טען עוד 100* |
| `/customers`, `/suppliers` (+ `/:id`) | Lists with 90-day figures (documents, last activity), a *רדום* (dormant) chip, CSV in ⋯. A partner page has KPIs, contact actions (call, WhatsApp, mail), a timeline of documents, notes (on the server, with author; `pplus.partner-notes.v1` is imported once) and audit; editing keeps every contact |
| `/settings/*` | Search across all settings with deep links (`/settings/rules#rule-vat`). Tabs: capabilities (locked state explained, undo), business details (name, tax id, address on the server via `/tenant/profile`; the logo per device, `pplus.business.v1`; used by the print header), categories & units, rules, adjustment reasons, users (coming soon), ledger rebuild-and-compare, user guide |
| capability-gated screens | `/suppliers` needs `suppliers`, `/transfers` needs `locations` (`src/lib/capability-gate.tsx`). When the capability is off the screen leaves the sidebar, the *חדש* menu, the palette and the `G`/`N` keys, and its URL shows *המסך כבוי* with a link to the capability in Settings |
| any other address | 404 with search and recent pages (`pplus.recent.v1`). A record that does not exist (a dead link, or an API 404 on an item, document, customer or supplier) gets a page that names the record type and links to its list |

**Desktop mode.** The same design, laid out for big screens. Pages widen to 1,760 px from 1,536 px up. Table columns appear by the table's own width (CSS container queries), so the same table works full-width, beside a side panel, and on a phone.
- **Items:** the preview pane is closed until a row is clicked (or Space); from 1,280 px it is a column beside the list, 400 px wide by default and resizable by its edge (remembered per device, `pplus.items.preview.v2`), below that a drawer. It shows three figures, days of cover, a 60-day chart and the last moves. Double-click or `Enter` opens the item, `J`/`K` move the selection, `Esc` closes the pane. Wide tables add the columns chosen in the column picker (SKU, category, reserved, a 30-day sparkline, days of cover, site).
- **Today:** three columns from 1,536 px — the queue as an inbox, stock with sparklines, the 30-day pulse and recent postings.
- **Item page:** a sticky side card with the facts that otherwise sit behind tabs (identifiers, last receipt and shipment, unit chain, reorder settings).
- **Documents:** a sticky summary of what posting will do — totals per unit, each item's balance before → after against its reorder point (flags a line that drops below it or brings it back above), and a checklist of what is still missing.
- **Ledger:** filters become a sticky rail, with in/out/net totals when one item is selected.
- **Density:** the top bar's row-density toggle switches tables to 36 px rows, so the whole catalog fits on one screen.

**"Why this number."** Every stock figure is a control (dotted underline). Clicking it, or pressing `E` on it, opens the drawer: the literal arithmetic (on hand − reserved = available), the same stock in each unit, reservations, and the moves that produced the number with the balance after each one.

**Keyboard** (`src/components/shortcuts.tsx`; `?` shows them all):
- `Ctrl/⌘ K` search and commands (each command shows its shortcut) · `?` the shortcut sheet · `/` focuses the page filter (`Esc` clears it) · `Esc` closes a dialog or menu.
- `G` then `T` / `W` / `I` / `R` / `S` / `A` / `X` / `M` / `C` / `P` / `H` goes to Today / warehouse / items / receipts / shipments / adjustments / transfers / moves / customers / suppliers / settings.
- `N` then `R` / `S` / `A` / `T` / `I` creates a receipt / shipment / adjustment / transfer / item.
- Keys for a screen whose capability is off do nothing and are left out of the `?` sheet.
- Tables: `J` / `K` move through rows, `Enter` opens, `X` selects; `E` on a figure explains it.
- Forms and documents: `Ctrl+S` saves, `Ctrl+Enter` runs the primary action (posts a document).
- Single-key shortcuts never fire while typing, inside a dialog, or while the warehouse map (`role="application"`) has focus — the map owns its keys there (with the labs on, it has its own `?` sheet).

**Top bar.** The bell (`src/components/notifications.tsx`) counts what needs attention — items below the reorder point, drafts open for more than 24 hours — each with a link to act; what was seen is remembered (`pplus.notifications.seen.v1`). The user menu (the avatar) shows the user and the business and has settings, shortcuts, the guide, the **theme** (light / dark / system, `pplus.theme.v1`; `src/lib/theme.ts`, which the 3D scene follows too) and sign-out. *מצב פיתוח* shows as a thin strip in dev builds.

**On the server since phase B1:** business name, company number and address (`/tenant/profile`; values a browser kept under `pplus.business.v1` are sent once, the logo stays there) and partner notes (`/customers|suppliers/{id}/notes`; `pplus.partner-notes.v1` is imported once and removed). The user menu reads `GET /me`.

**Stored per device (localStorage)** until the API can hold it: `pplus.theme.v1`, `pplus.density`, `pplus.sidebar`, `pplus.recent.v1`, `pplus.notifications.seen.v1`, `pplus.guide.v1`, `pplus.business.v1` (logo only), `pplus.today.hidden.v1`, `pplus.today.visit.v1`, `pplus.items.preview.v2`, `pplus.items.columns.v1`, `pplus.items.views.v1`, `pplus.items.nav.v1`, `pplus.unit.<key>` (a chosen display unit); for the map `pplus.warehouse.sites.v1`, `pplus.warehouse.layout.v2` (legacy, migrated), `pplus.warehouse.active.v1`, `pplus.warehouse.view.v1`, `pplus.warehouse.onboarding.v1`, `pplus.warehouse.looks.v1`, `pplus.warehouse.brush.recent.v1`, `pplus.warehouse.tab.view` / `pplus.warehouse.tab.edit`, `pplus.warehouse.labs.v1`, `pplus.warehouse.views.v1` (minimap lab). `pplus.labs` = `1` (or `?labs=1` in the URL) turns the map labs on.

### User guide (מדריך למשתמש)

A guided tour in Hebrew of every screen. It has 12 chapters and is built in `src/features/guide/`.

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

Game-inspired map features live in `src/features/warehouse/labs/`, one file each. They are **hidden from customers** (WH-2): they exist only with `?labs=1` in the URL or `localStorage` `pplus.labs` = `1`. Then the **ניסיוני** button on the map switches each one on or off (per browser, `pplus.warehouse.labs.v1`; all on by default). Multi-select graduated from the labs and is always on (Shift / Ctrl+click, Shift+drag, `Ctrl+A`, the *בחירה מרובה* button).

| Lab | What it does | Keys |
| --- | --- | --- |
| `xray` | Racks between the camera and the selection turn see-through; level slicer | `X`, `PgUp` / `PgDn` |
| `lenses` | Six colour lenses: item, zone, fill, low stock, pick frequency (30 days of shipments), idle stock (no move in 60 days) | `1`–`6` |
| `placement` | While dragging a rack: alignment guides and magnet, forklift-aisle bands, narrow-aisle warning | — |
| `plan` | In edit mode, shows what changed against the saved layout; save opens a summary that counts pallets that would have to move | — |
| `minimap` | A floor plan in the stage corner with the camera's footprint (click or drag to move the view); up to nine saved camera views (`pplus.warehouse.views.v1`) | `Alt+Shift+1`–`9` save, `Alt+1`–`9` recall |
| `copy` | Copy, paste, duplicate a rack; repeat it as a row at a fixed spacing | `Ctrl+C` / `Ctrl+V` / `Ctrl+D` |
| `radial` | Right-click radial action menu on a rack or slot; shortcut sheet | `?` |
| `route` | Pick route for an open shipment draft: walk from the dock through each slot (A* over the aisles), with distance | — |
| `live` | Floating `+N` / `−N` when stock changes, slot pulse, selection glow, racks settle when dropped; refreshes stock every 20 s | — |

The scene exposes one extension point (`SceneExt` / `scene.use()` in `scene.ts`); pure logic is in `tools.ts` (unit-tested in `e2e/unit/warehouse-tools.spec.ts`). **To remove a lab for good:** delete its file (and its `.css` / `e2e/specs/warehouse-lab-<id>.spec.ts`), its entry in `LABS` in `labs/registry.tsx`, and the line marked `// lab: <id>` in `src/pages/warehouse.tsx`.

## How it is built

React 19 + TypeScript (strict), Vite, Tailwind v4 with the design tokens as `@theme` variables (`src/index.css`), Radix primitives, TanStack Query, `openapi-fetch` with types generated from the backend's OpenAPI snapshot, `cmdk`, Lucide, `sonner`. IBM Plex Sans Hebrew is self-hosted via `@fontsource`. Charts are hand-built SVG (`src/components/charts.tsx`). The choice of Vite over Next.js for this app is [ADR 0007](../../docs/adr/0007-admin-spa-vite.md).

- `src/api/` — typed client, Idempotency-Key on every mutation, RFC 9457 errors surfaced with the backend's Hebrew message; query hooks.
- `src/lib/` — formatting (`Intl` he-IL, `d.M.yyyy`, units with Hebrew singular/plural), stock maths (signed moves, running balances, coverage), labels.
- `src/components/` — primitives (`Button`, `Field`, `Chip`, `Stamp`, `SpecDimension`, `Drawer`, …), shell, command palette, item picker, charts, `BidiText` (every `N×M` in an LTR island that never wraps, so `75×90` can never render as `90×75`). Shared building blocks every page uses:
  - `data-table.tsx` — `DataTable` + `useTableState` / `useTableRows`: one filter bar (search, quick chips, a *סינון* popover, active-filter chips, *נקה הכול*), sort / search / filters in the URL, a sticky header with `aria-sort`, row actions, multi-select with a floating bar, skeletons, empty and no-results states, *הצג עוד* (rows already loaded) and *טען עוד* (the next server page).
  - `ui.tsx` — `PageHeader` (title, meta, one primary action that becomes a FAB under 768 px, a ⋯ `OverflowMenu` for CSV and the rest).
  - `numbers.tsx` — `Delta` (▲12% against the previous period), `UnitToggle`, `UnitQty`, `useUnitPref`.
  - `form-status.tsx` — `AutosaveStatusText`, `UnsavedChangesDialog` / `UnsavedGuardDialog`. Also `notifications.tsx`, `user-menu.tsx`, `shortcuts.tsx`.
- `src/lib/` helpers added with the UX overhaul: `undo.ts` (`toastUndo` — act at once, *בטל* for 6 s, the request goes out on commit), `forms.ts` (`useAutosave`, `useHotkeys`, `useUnsavedGuard`), `table.ts` (pure sort / search / URL helpers), `dates.ts` (day keys, ranges and presets in Israel time), `theme.ts`, `business.ts`, `recent.ts`, `item-nav.ts`, `items-view.ts`, `settings-index.ts`, `focus-mode.ts`. In `src/features/`: `inline-edit.tsx` (click-to-edit values with undo), `barcode-scan.tsx` (the camera through `BarcodeDetector`, hidden where it is missing), `barcode-label.tsx` (the 60×40 Code128 label).
- **Copy rules:** *ביטול* closes a dialog without acting; *בטל* (in a toast) undoes what was just done; *נקה הכול* clears the filter bar, *נקה סינון* is the way out of an empty result; *הצג עוד* reveals rows already loaded, *טען עוד* fetches the next page; *ייצוא CSV* is always in ⋯. Colours: `ink-3` is the lightest text allowed (≥ 4.5:1); text on a solid accent fill uses `text-on-accent`, never `text-white`.
- `src/features/explain.tsx` — the drawer and the `Qty` control. `item-preview.tsx` and `doc-summary.tsx` are the desktop side panels; `src/lib/use-media.ts` holds the breakpoint and density hooks.
- `src/pages/` — one file per area.

Every list and page has loading (skeletons), empty and error states. Optimistic-lock conflicts (`409 version.conflict`) refresh the draft in place; `stock.negative` names the item; `stock.busy` offers a retry.

**New-document prefill.** `/receipts/new`, `/shipments/new`, `/adjustments/new` and `/transfers/new` take `?items=<id>,<id>` (the old repeatable `?item=` still works), `?copy=<documentId>`, and on receipts and shipments `?partner=<supplierOrCustomerId>` — the supplier and customer pages use it. An approved document that should not be posted is cancelled (*בטל מסמך*, `POST /documents/{id}/cancel`); a draft is deleted; a posted document is reversed.

## Not yet (needs backend work first)

Login and roles (`AUTH_MODE=session`), quotes and orders with reservations, leads, counts, photo receiving through the AI service, tenders, server notifications (the bell is computed in the client), a tenant profile (business details live per device), and the Today endpoint (`GET /today` — the queue and the KPIs are computed in the client from items, drafts and moves until then). Every API gap the UI works around is listed in `docs/specs/backlog.md`, *Admin UX overhaul*. The shell, the queue and the document anatomy are laid out for them; add their routes and nav items as the endpoints land.

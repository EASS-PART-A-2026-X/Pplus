# 00 — Design system

Shared foundations for the landing page (`01`) and the storage management app (`02`). The tender agent UI (`04`) lives inside the management app and inherits this document through it.

The working brand name used throughout is **Pplus**. Replace it once the parents' business name is confirmed (see Open questions).

---

## 1. Brand direction

### Who we are designing for

Two audiences share one visual language, in two registers:

| Audience | Where | What they need to feel | Register |
| --- | --- | --- | --- |
| Procurement manager at a municipality, hospital, landscaping company or institution | Landing site | *"Choosing this supplier is the safe choice, and I can prove it to my committee."* | Calm, documented, exact |
| The two owners (non-technical) and Itay | Management app | *"I can trust this number, and I can see why it is what it is."* | Plain, fast, forgiving |

The research is unambiguous about the buyer's emotion: fear of a mistake outweighs excitement about value, and visual design is the single most cited credibility signal in a first impression formed within ~50 ms. So the brand does not try to impress. It tries to look like a supplier who has already done this a hundred times.

### The idea: the spec sheet is the brand

The product is polyethylene. Its vernacular is numbers: `75×90 ס״מ`, `28 מיקרון`, `LD`, `25 יח׳ בגליל`, `ת״י 944`. Tenders are written in exactly this language. Instead of hiding the numbers behind marketing, we make them the visual identity: tabular figures, aligned columns, dense but breathable rows, standards badges that look like the stamps on a certificate rather than SaaS pills.

What this rules out:

- Hero gradients, floating 3D blobs, stock photos of smiling warehouse workers.
- "Premium quality, uncompromising service" copy. If it has no number or no document behind it, it is not on the page.
- Identical rounded cards with the same shadow under everything. Containers encode hierarchy; a product card and a KPI tile should not look like the same object.
- Tracked-out uppercase eyebrow labels and "A · B · C" meta strings as decoration. Hebrew has no uppercase; the Latin locale follows the Hebrew rules.

### One memorable element per surface

- **Landing:** the hero's live **spec finder** — a procurement manager types `75×90` or picks a thickness and sees matching products before scrolling. It is the catalog, the search and the promise of transparency in one object.
- **Management app:** the **"why this number" drawer** — every stock figure opens the ledger moves that produced it. It is the product's honesty made visible.

Everything else on both surfaces stays quiet.

---

## 2. Color

Five named colors plus white. All are chosen for contrast on white and on the mist surface, and they avoid the two clichés of generated design (warm cream + terracotta; near-black + acid accent).

| Token | Hex | Role | Notes |
| --- | --- | --- | --- |
| `--color-ink` | `#16202A` | Primary text, headings, primary buttons on light surfaces | A cool, slightly blue-black. Not `#000`, not `#111`. |
| `--color-bag` | `#0F6E56` | Brand green: links, primary actions, active states, the standards stamp | The colour of a municipal refuse bag and of "green procurement". 5.9:1 on white. |
| `--color-mist` | `#EEF2F1` | Secondary surfaces, table header rows, input backgrounds | Cool grey-green; keeps white areas reading as "paper". |
| `--color-line` | `#C9D3CF` | **Decorative** rules only: table row dividers, card separators, section rules | 1.53:1 on white — deliberately quiet, and therefore **never** the boundary of a control. Slightly green so rules feel related to the brand. |
| `--color-control` | `#6E7D77` | Borders of inputs, selects, checkboxes, radios, chips that toggle, and any control a user must find by its edge | 4.3:1 on white, 3.7:1 on mist — meets WCAG 1.4.11 (3:1 for UI component boundaries), which matters on a phone in a sunlit warehouse. |
| `--color-signal` | `#B9770E` | Attention: low stock, pending approvals, tender deadlines within 7 days | Amber tuned dark enough for 4.6:1 on white as text. Used sparingly; it is a warning, not an accent. |
| `--color-paper` | `#FFFFFF` | Page background | |

Derived tokens (do not invent new ones in components):

```css
:root {
  --color-ink: #16202A;
  --color-ink-2: #4A5660;        /* secondary text: 7.2:1 on white */
  --color-ink-3: #7B8790;        /* placeholder, disabled: 4.5:1 on white */
  --color-bag: #0F6E56;
  --color-bag-hover: #0B5A46;
  --color-bag-tint: #E3F1EC;     /* selected rows, success backgrounds */
  --color-mist: #EEF2F1;
  --color-line: #C9D3CF;         /* decorative rules only: 1.5:1 */
  --color-line-strong: #9DAAA4;  /* emphasised rules, table header underline: 2.4:1 — still not for controls */
  --color-control: #6E7D77;      /* input / checkbox / toggle borders: 4.3:1 on white */
  --color-signal: #B9770E;
  --color-signal-tint: #FBF1DF;
  --color-danger: #A32D2D;       /* destructive actions, posting errors */
  --color-danger-tint: #F9E7E7;
  --color-paper: #FFFFFF;
  --color-focus: #1F5EFF;        /* focus ring only; never decorative */
}
```

Semantic use in the management app (never use raw colors for status):

| State | Text | Background | Where |
| --- | --- | --- | --- |
| Draft | `ink-2` | `mist` | Document status chips |
| Approved (not yet posted) | `bag` | `bag-tint` | Document status chips |
| Posted | `ink` | none, with a check icon | Document status chips |
| Below reorder point | `signal` | `signal-tint` | Item rows, alerts |
| Negative / blocked | `danger` | `danger-tint` | Validation, failed post |

Dark mode is **not** in scope for v1. The research audience uses these screens in offices and warehouses in daylight; one well-tuned light theme beats two mediocre ones. The token structure allows a dark theme later without touching components.

---

## 3. Typography

Two families, clearly distinct, both with full Hebrew coverage and tabular figures.

| Role | Family | Why |
| --- | --- | --- |
| Display (landing headlines, section titles, the big number in a KPI) | **Frank Ruhl Libre** (Google Fonts) | A Hebrew serif with the authority of a newspaper masthead and an official notice. It is what a tender announcement looks like. Weights 500 and 700 only. |
| Text and UI (everything else, and *all* of the management app) | **IBM Plex Sans Hebrew** (Google Fonts) | Designed for data: open counters, strong tabular numerals, excellent at 13–15 px. Weights 400, 500, 600. |

The management app uses Plex alone. Serif display in a working tool is noise.

Numerals: always `font-variant-numeric: tabular-nums` in tables, specs, prices and KPIs. Hebrew and Latin digits are the same glyphs; no Arabic-Indic forms.

### Scale

Based on a 1.25 ratio from a 16 px body, rounded to whole pixels. Line heights are unitless.

| Token | Size / line-height | Family | Use |
| --- | --- | --- | --- |
| `display-xl` | 48 / 1.22 | Frank Ruhl 700 | Landing hero headline (desktop). Hebrew needs more leading than Latin at display sizes: lamed (ל) rises above the cap height and final letters (ך ן ף ץ) and qof (ק) descend deeply, so 1.1 produces glyph collisions on a two-line headline. |
| `display-l` | 36 / 1.25 | Frank Ruhl 700 | Landing section titles |
| `display-m` | 28 / 1.2 | Frank Ruhl 500 | Landing sub-sections, case study quote |
| `title-l` | 24 / 1.25 | Plex 600 | App page titles |
| `title-m` | 20 / 1.3 | Plex 600 | App card/drawer titles |
| `title-s` | 16 / 1.4 | Plex 600 | Table section headers, form groups |
| `body-l` | 18 / 1.6 | Plex 400 | Landing paragraphs |
| `body` | 16 / 1.55 | Plex 400 | Default |
| `body-s` | 14 / 1.5 | Plex 400 | Table cells, secondary text, app default in dense tables |
| `caption` | 13 / 1.4 | Plex 500 | Chips, helper text, column headers |
| `kpi` | 40 / 1 | Plex 600 tabular | App KPI figures |

Mobile: `display-xl` → 34, `display-l` → 28, everything else unchanged.

Line length: body text containers max out at `64ch` for Hebrew (Hebrew words are shorter; 64ch ≈ 70–75 characters of Latin reading comfort). Tables and spec grids are exempt.

Hebrew-specific rules:

- Letter-spacing is never applied to Hebrew. Not in headlines, not in chips.
- No faux bold/italic. Plex Sans Hebrew has no italic; emphasis is weight 600 or the `bag` colour, never slanted.
- Niqqud is not used. Geresh and gershayim use the real characters (`׳`, `״`), not ASCII quotes: `ס״מ`, `יח׳`, `מק״ט`, `ת״י`.
- Mixed-direction strings (`ISO 9001:2015`, SKU codes, phone numbers) are wrapped in `<bdi>` or given `unicode-bidi: isolate` so surrounding punctuation doesn't flip.
- **Dimensions are a special case and get their own primitive.** `<bdi>` isolates a string from its neighbours but does not change how the bidi algorithm resolves *inside* it: in an RTL paragraph, digits act as RTL when resolving the neutral `×` between them, so `75×90` can render as `90×75` — a silent w×h error on a product spec, not a cosmetic one. All dimensions render through `SpecDimension`, which puts the numeric part in an explicit LTR island and the unit outside it: `<span class="spec-dim"><span dir="ltr">75×90</span> ס״מ</span>`, always with the real multiplication sign (U+00D7), never the letter `x`. The same primitive formats micron (`28 מיקרון`), volume (`100 ל׳`) and pack counts.

---

## 4. Layout, spacing, shape

### Grid

- Base unit **4 px**; spacing tokens `space-1 … space-16` = 4, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128 px.
- Landing: 12-column grid, 1200 px max content width, 24 px gutters desktop / 16 px mobile.
- App: full-bleed fluid layout; content area min 960 px before horizontal scroll inside tables; sidebar 248 px (collapsible to 64 px icon rail).
- Breakpoints: `sm 640`, `md 768`, `lg 1024`, `xl 1280`. Design mobile-first; the landing must be complete at 360 px wide.

### Direction

- `<html lang="he" dir="rtl">` is the baseline. Layout is authored with logical properties (`margin-inline-start`, `inset-inline-end`, `text-align: start`) exclusively; `left`/`right` appear only inside explicitly LTR islands (code, URLs, phone numbers).
- Icons that encode direction (chevrons, arrows, "back") flip under RTL. Icons that encode an object (search, trash, phone) do not.
- Numbers, SKUs, URLs, emails and phone numbers are LTR islands (`dir="ltr"` with `unicode-bidi: isolate`).
- The English locale (`lang="en" dir="ltr"`) is generated from the same components; no component may assume a side.

### Radius and elevation

Shape encodes hierarchy. Three radii, no more:

| Token | Value | Applies to |
| --- | --- | --- |
| `radius-s` | 4 px | Inputs, chips, table cells with backgrounds, buttons |
| `radius-m` | 8 px | Cards, drawers, popovers |
| `radius-l` | 16 px | The landing hero spec-finder panel, modal sheets on mobile |

Elevation is used for things that float (drawers, menus, toasts), not for things that sit on the page. Cards on the page are separated by `1px solid var(--color-line)` and background, not shadow.

```css
--shadow-float: 0 8px 24px rgba(22, 32, 42, 0.12), 0 1px 2px rgba(22, 32, 42, 0.08);
```

That is the only shadow.

---

## 5. Motion

- Default transition: `150ms cubic-bezier(0.2, 0, 0, 1)` for color/opacity; `220ms` for layout (drawer open, row expand).
- Motion only answers a user action: opening the quote basket, expanding "why this number", confirming a post. No scroll-triggered fade-ins on landing sections; no hover lift on cards.
- The one orchestrated moment on the landing page: when the spec finder returns results, rows appear in a 40 ms stagger. That is the entire budget.
- `@media (prefers-reduced-motion: reduce)` disables all non-essential transitions and the stagger.

---

## 6. Accessibility floor

Public bodies in Israel can and do check this; it is a sales requirement, not a nicety. Both surfaces ship with:

- **WCAG 2.1 AA** and **IS 5568** (Israeli web accessibility standard) compliance. Landing publishes an accessibility statement page (`/accessibility`) with the contact of the accessibility coordinator, as required.
- The accessibility statement also covers the **physical premises**: Israeli service-accessibility regulations expect a business's statement to describe the accessibility arrangements of its physical service points, not only the website. For this business that is one paragraph: whether the warehouse is open to the public for pickup (and its accessible parking / entrance / counter if so), or an explicit declaration that all deliveries are made to the customer's site and the premises are not a public service point. The text lives in `SiteContent.accessibility_physical` and is confirmed with the accessibility coordinator before launch.
- Contrast: all text ≥ 4.5:1; large text ≥ 3:1; **the boundary of every control ≥ 3:1** (WCAG 1.4.11) — which is why controls use `--color-control`, not `--color-line`. New colors are checked with a contrast tool before merge, and the check is part of the Stylelint config (a `border-color: var(--color-line)` on an interactive element fails lint).
- Keyboard: every interactive element reachable and operable; visible focus ring (`2px solid var(--color-focus)`, `2px` offset) on all elements, never removed. Focus is trapped in drawers and modals and returned on close.
- Screen readers: semantic landmarks (`header`, `nav`, `main`, `aside`, `footer`), one `h1` per page, tables with `<th scope>`, live regions (`aria-live="polite"`) for the quote basket count and for background post results in the app.
- Touch targets ≥ 44 × 44 px on mobile and in the app's warehouse views.
- Forms: labels always visible (no placeholder-as-label), errors announced and linked with `aria-describedby`, error text names the fix ("Enter a quantity greater than 0"), not the mood.
- Text can zoom to 200% without horizontal scroll on the landing; tables in the app may scroll horizontally inside their container.
- Automated check in CI (axe-core on key routes) plus a manual keyboard pass per release.

---

## 7. Component vocabulary

Shared primitives are built once (React + TypeScript, Tailwind v4 with the tokens above as CSS variables, Radix primitives for a11y behaviour). Names are the names used in both UI docs.

| Component | Variants | Rules |
| --- | --- | --- |
| `Button` | `primary` (bag bg, white text), `secondary` (ink text, line border), `quiet` (text only), `danger`; sizes `m` 40 px, `s` 32 px, `l` 48 px (landing CTAs, mobile) | Label is a verb naming the outcome: "שלח בקשה", "רשום קבלה", "הורד מפרט". Never "אישור"/"שלח" alone. Loading state replaces label with spinner + same width; disabled is `ink-3` text, never low-opacity. |
| `IconButton` | same | Always has `aria-label`. |
| `Input`, `Textarea`, `Select`, `Combobox` | default, error, disabled | Label above, helper/error below. Border `1px solid var(--color-control)` (never `--color-line`); error border `--color-danger`. Numeric inputs are `inputmode="decimal"`, LTR island, tabular. Units shown as a suffix inside the field (`מיקרון`, `יח׳`). |
| `SpecDimension` | `size`, `micron`, `volume`, `pack` | The only way a dimension is rendered anywhere (site, app, PDFs). Numeric part in a `dir="ltr"` island, real `×` (U+00D7), unit outside the island. See §3. |
| `Money` | — | Renders ILS through `Intl.NumberFormat('he-IL')`: `1,240 ₪`. See §8. |
| `Field` | — | Wrapper that wires label, description, error, `aria-*`. |
| `Chip` | `status` (semantic colours from §2), `filter` (toggleable), `tag` | Status chips are never clickable; filter chips always are. |
| `Stamp` | `standard` (ת״י 944, ISO 9001), `fact` | The brand's badge: 1 px `bag` border, `bag` text, square corners (`radius-s`), optional small check mark. Reads as a stamp, not a pill. |
| `SpecTable` | `compact`, `full` | Two-column key/value in RTL, keys in `ink-2`, values tabular. Rows alternate `paper`/`mist`. |
| `DataTable` | sortable, selectable, dense | Sticky header, column header is `caption` weight 500 `ink-2`, numeric columns end-aligned. Row height 44 px (dense 36 px). Keyboard row navigation. |
| `KPI` | — | Big tabular number (`kpi` token), label under it in `body-s ink-2`, optional delta chip. No icon. No sparkline unless there is a time series behind it. |
| `Drawer` | `end` (default, anchored to `inset-inline-end: 0` — the **left** edge in RTL, the right edge in LTR — so it never overlaps the navigation sidebar, which sits on `inline-start`), `bottom` (mobile) | 480 px wide desktop; full width mobile. Has title, close, and a sticky footer for actions. |
| `Sheet` / `Dialog` | confirm, form | Confirm dialogs state the consequence in the body and name the action in the button ("רשום 3 שורות ללדג׳ר"). |
| `Toast` | success, error, info | Bottom-start. Error toasts persist until dismissed and offer a "נסה שוב" action when the operation is retryable. |
| `EmptyState` | — | One sentence of what belongs here + one primary action. No illustrations. |
| `Skeleton` | — | Matches the final layout's shape; used for anything > 300 ms. |
| `Stepper` | — | Only for real sequences (RFQ form steps, receipt review). |
| `QuoteBasketBar` | — | Landing-only; see `01`. |
| `ExplainNumber` | — | App-only; see `02`. |

Iconography: Lucide, 20 px in UI, 1.75 px stroke, `currentColor`. Landing uses icons only in the trust strip and footer contact row.

---

## 8. Copy rules

- Hebrew, sentence case, plain verbs. Terminology comes from procurement, not software: `הצעת מחיר`, `מק״ט`, `תעודת משלוח`, `קבלת סחורה`, `שוטף+60`, `ערבות`, `תנאי סף`.
- The app shows the **terminology layer** the backend serves (`basic` profile says "מוצר", `advanced` says "מק״ט"). Strings are never hard-coded in components; they are keys resolved against the tenant's dictionary.
- Every state has a sentence: loading ("טוען מלאי…"), empty ("עדיין אין קבלות. רשום את הראשונה או צלם תעודת משלוח."), error ("הרישום נכשל: היתרה השתנתה בינתיים. רענן ונסה שוב.").
- Errors say what happened and what to do. They do not apologise.
- Dates: `d.M.yyyy` for display, relative ("לפני 3 שעות") only within the last 24 h, with the absolute date in a `title`. Times in `Asia/Jerusalem`.
- Currency and numbers: always through `Intl.NumberFormat('he-IL', …)` — comma thousands separators, `₪` as the currency symbol, tabular figures: `1,240 ₪`, `0.42 ₪`. Never thin-space separators: they are unfamiliar in Israeli ERP/tender forms and screen readers announce `1 240` as two numbers. Quantities always with their unit.

---

## 9. Performance and delivery budgets

Both surfaces measure against these in CI (Lighthouse CI on landing; Web Vitals reporting in the app):

| Metric | Landing (mobile, slow 4G) | App (desktop) |
| --- | --- | --- |
| LCP | ≤ 2.0 s | ≤ 2.5 s first load |
| INP | ≤ 200 ms | ≤ 200 ms |
| CLS | ≤ 0.05 | ≤ 0.05 |
| JS shipped (gzipped) | ≤ 90 KB on the home page | ≤ 250 KB initial, route-split |
| Fonts | 2 families, Hebrew + Latin subsets only, `font-display: swap`, preloaded, self-hosted | 1 family |
| Images | AVIF/WebP, width-descriptor `srcset`, lazy below the fold, real product photos only | Icons only |

The research ranks "slow site" as the #2 pain of B2B buyers; the landing page is a static site with islands of interactivity, not an SPA.

---

## 10. Stack decisions (shared)

| Concern | Decision | Rationale |
| --- | --- | --- |
| Framework | **Next.js (App Router), TypeScript strict** | Landing needs SSG + SEO in Hebrew; the app needs client routing and auth. One repo, two apps (`apps/web`, `apps/admin`) sharing `packages/ui` and `packages/api-client`. |
| Styling | Tailwind v4 with the tokens above as `@theme` variables | Tokens live in CSS, enforceable by lint. |
| Primitives | Radix UI | Focus management, ARIA, RTL-aware. |
| Forms | react-hook-form + zod schemas generated from the backend's OpenAPI | The same validation on both sides. |
| Data | TanStack Query; typed client generated from OpenAPI (`openapi-typescript` + `openapi-fetch`) | No hand-written fetchers. |
| Tables | TanStack Table | Headless, virtualised when > 200 rows. |
| i18n | `next-intl`, `he` default, `en` secondary; ICU messages | Plural rules and RTL handled centrally. |
| Testing | Vitest + Testing Library for components; Playwright for flows (RTL screenshots on both locales); axe in Playwright | |
| Lint | ESLint + `eslint-plugin-jsx-a11y`, Stylelint rule forbidding physical properties (`left`, `margin-left`, …) outside `[dir=ltr]` islands | RTL regressions caught at commit. |

---

## Open questions

1. **Brand name and existing identity.** Does the parents' business have a name, logo, colour or lettering already in use on invoices, trucks or bags? If so, `--color-bag` should be tuned toward it rather than replaced.
2. **Photography.** Real photos of the product, warehouse and delivery truck are required by the research (stock imagery reads as evasive). Who shoots them and when?
3. **Standards actually held.** Which of ת״י 944, ISO 9001, ת״י 15344 (recycled PE) does the business hold today? The `Stamp` component only ever shows what can be downloaded.

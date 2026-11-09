# 01 — Landing page (customer site)

Customer-facing B2B site for procurement managers at municipalities, hospitals and health institutions, landscaping/gardening companies, and private institutions. Built on the foundations in `00-design-system.md`; reads catalog, documents and commercial terms from the shared backend (`03-backend.md`).

Source research: `docs/research/דוח מחקר צד הלקוח באתר B2B למנהלי רכש.docx`. The one-line brief from that report: *the procurement manager isn't looking for the most impressive supplier; they're looking for the choice nobody will blame them for.*

---

## 1. Goals and success metrics

The site has exactly one conversion: a **quote request** (בקשת הצעת מחיר). Everything else on the site exists to make that request feel safe, fast and defensible.

| Metric | Target at launch | Measured how |
| --- | --- | --- |
| Quote-request conversion (submits ÷ RFQ form views) | 3–5 % | Analytics event `rfq_submitted` ÷ `rfq_form_viewed` |
| First response time to an RFQ | < 1 business hour (promise on page: 2 business hours) | Backend: elapsed **business minutes** between `lead.created_at` and `lead.first_response_at`, computed by the business-hours calendar (`03 §10`), never wall-clock. "First response" means a priced quote was sent or a human contact was logged — the automatic acknowledgement email does not count. |
| Tender-kit and spec-PDF downloads | Tracked monthly; strong intent signal | `document_downloaded` |
| WhatsApp taps vs form submits | Tracked monthly | `whatsapp_clicked` |
| Mobile LCP | ≤ 2.0 s on slow 4G | Lighthouse CI |
| Organic Hebrew product queries (`שקיות אשפה 75/90`, `שקיות אשפה למוסדות`, `שקיות לצואת כלבים סיטונאי`) | Rising trend | Search Console |

Before launch: usability test with 2–3 real procurement managers from existing customers. Task: *"Find a 75×90 bag, 28 micron, and download its spec sheet."* Watch where they stall.

---

## 2. The buyer, in one paragraph

They arrive already in pain: the current supplier missed a delivery, failed quality, or doesn't carry something they now need. They will decide mostly before calling anyone (67 % prefer a rep-free process), but 69 % will still want to verify with a human at a key moment. They compare spec against spec in the language of tenders (`75×90, 28 מיקרון, LD, 25 יח׳`), they must justify the choice to a boss or committee with documents, and 78 % treat payment terms as a central consideration. A slow or dated site reads to them as a supplier who will fumble a delivery. They are busy, so every missing fact is work they'll do with the next supplier instead.

Three design consequences:

1. **Reduce risk, don't impress.** Every section answers "is it safe to choose this supplier?"
2. **Let them justify the choice.** Documents, not adjectives. Everything downloadable.
3. **Transparent commerce.** Minimum order, delivery lead time, delivery areas, payment terms and price *ranges* — on the page, not "contact us for pricing".

---

## 3. Information architecture

```
/                       Home
/products               Catalog (filterable)
/products/[slug]        Product page
/sectors/municipalities עיריות ורשויות
/sectors/healthcare     בתי חולים ומוסדות בריאות
/sectors/landscaping    גננים ונוף
/sectors/institutions   עסקים ומוסדות
/tender-kit             ערכת מכרז — all downloadable documents
/calculator             מחשבון כמויות
/samples                הזמנת ערכת דוגמאות
/about                  מי אנחנו (company facts, people, warehouse, truck)
/contact                יצירת קשר (form + phone + WhatsApp + map)
/quote                  The quote request flow (basket → details → sent)
/accessibility          הצהרת נגישות
/privacy, /terms        Legal
/en/*                   English mirror of the above (secondary)
```

Global elements on every page:

- **Header** (sticky, 64 px): logo (start), nav (`מוצרים`, `לפי ענף`, `ערכת מכרז`, `מחשבון`, `אודות`, `צור קשר`), phone number as a tappable LTR island, `QuoteBasketBar` trigger showing item count, primary button **בקשת הצעת מחיר**. On mobile: logo, phone icon, basket, hamburger.
- **Response promise strip** under the header on the home, product and quote pages: *"הצעת מחיר תוך שעתיים בשעות העבודה · א׳–ה׳ 8:00–17:00"*. This is a real operational commitment (see Open questions); do not ship the strip without the operation behind it. The strip is driven by the backend's **business-hours calendar** (`GET /public/site-content` → `business_hours`): working days and hours, Israeli public and Jewish holidays and holiday eves (short days), and a **vacation / emergency override** the owners flip from the app (`02 §11`, "חופשה / עומס חריג"). When the calendar says "closed", the strip says when the clock resumes: *"נענה ביום א׳ 9.11 מ-8:00"*. The promise is counted in business minutes everywhere — on the page, in the app's lead timer, and in the public KPI — so a Thursday-afternoon RFQ answered Sunday morning is a 2-hour response, not a 40-hour one.
- **Footer**: company legal name, ח.פ., full address, landline (LTR island), email, hours, delivery areas, links to accessibility statement, privacy, terms; standards stamps; "last updated" date on the tender kit.

---

## 4. Home page

Section order follows the sequence of the buyer's own questions: *who are you → is it safe → what do you have → how much and when → how do I order.*

### Wireframe (desktop, RTL — read right to left)

```
┌───────────────────────────────────────────────────────────────────────┐
│ [בקשת הצעת מחיר] [סל 0]   03-000-0000   צור קשר  אודות  מחשבון  ערכת מכרז  לפי ענף  מוצרים   LOGO │
├───────────────────────────────────────────────────────────────────────┤
│ הצעת מחיר תוך שעתיים בשעות העבודה · א׳–ה׳ 8:00–17:00                    │
├───────────────────────────────────────────────────────────────────────┤
│  ┌─────────────────────────────┐   שקיות אשפה ושקיות לצואת כלבים       │
│  │  מצא מוצר לפי מפרט          │   למוסדות — אספקה בזמן,                │
│  │  [מידה ▾] [עובי ▾] [חומר ▾] │   מסמכי מכרז מוכנים.                   │
│  │  ─────────────────────────  │                                        │
│  │  75×90 · 28 מיקרון · LD    │   מספקים לעיריות, לבתי חולים            │
│  │  25 יח׳ בגליל     [+ לסל]  │   ולגננים מאז 20XX. כל מוצר עם          │
│  │  75×90 · 35 מיקרון · LD    │   מפרט להורדה ומק״ט למכרז.              │
│  │  25 יח׳ בגליל     [+ לסל]  │                                        │
│  │  … (max 5, then "כל 14")   │   [בקשת הצעת מחיר]  [וואטסאפ]          │
│  └─────────────────────────────┘                                        │
├───────────────────────────────────────────────────────────────────────┤
│  [ת״י 944] [ISO 9001:2015]   40 מוסדות   אספקה תוך 3 ימי עסקים   מאז 20XX │
├───────────────────────────────────────────────────────────────────────┤
│  למי אנחנו מספקים                                                      │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐                    │
│  │ עיריות    │ │ בתי חולים│ │ גננים    │ │ מוסדות   │                    │
│  │ ורשויות  │ │ ובריאות  │ │ ונוף     │ │ ועסקים   │                    │
│  └──────────┘ └──────────┘ └──────────┘ └──────────┘                    │
├───────────────────────────────────────────────────────────────────────┤
│  קטגוריות מוצרים (4–6 category cards with 3-line mini-spec)            │
├───────────────────────────────────────────────────────────────────────┤
│  שלוש עובדות:   98 % הזמנות בזמן  ·  3 ימי עסקים  ·  2 שעות למענה      │
├───────────────────────────────────────────────────────────────────────┤
│  ערכת מכרז — banner → /tender-kit                                       │
├───────────────────────────────────────────────────────────────────────┤
│  מקרה בוחן אחד (quote, name, role, institution, number)                 │
├───────────────────────────────────────────────────────────────────────┤
│  מידע מסחרי: מינימום הזמנה · אזורי חלוקה · תנאי תשלום · ערבות החלפה     │
├───────────────────────────────────────────────────────────────────────┤
│  טופס קצר (שם, ארגון, מייל, מוצר/כמות, טלפון אופציונלי)                 │
├───────────────────────────────────────────────────────────────────────┤
│  פוטר                                                                  │
└───────────────────────────────────────────────────────────────────────┘
```

Alignment: all text is start-aligned (right in Hebrew). Nothing is centred except the three-facts row.

### 4.1 Hero

Two columns on `lg+`; stacked on mobile with the headline first and the spec finder immediately after (not below the fold — the finder *is* the proof of transparency).

- **Headline** (`display-xl`, Frank Ruhl 700): *"שקיות אשפה ושקיות לצואת כלבים למוסדות — אספקה בזמן, מסמכי מכרז מוכנים."* Two clauses, both measurable promises. No single-word colour accent.
- **Sub** (`body-l`, max 48ch): who we supply, since when, and the two things every product has (spec PDF and SKU).
- **CTAs**: primary `Button l` **בקשת הצעת מחיר** (opens `/quote` with the basket, or the short form if the basket is empty); secondary `Button l secondary` **וואטסאפ** (deep link `https://wa.me/972…?text=` with a pre-filled Hebrew greeting; opens in a new tab; tracked).
- **Spec finder** (`radius-l` panel, `mist` background, 1 px `line` border):
  - Three `Select`s — מידה (size), עובי (micron), חומר (LD/HD/ממוחזר) — plus a free-text `Combobox` that understands `75/90`, `75×90`, `75X90`, `28 מיקרון`, a SKU, or a product name. Parsing is client-side over the catalog JSON (≤ 50 products ⇒ a few KB, shipped with the page).
  - **Buyers also search by container, not only by bag dimensions.** Hospital housekeeping, school administrators and gardening contractors ask for "שקית ל-100 ליטר", "פח 240", "עגלה 1100" or "שקיות גזם". The search index therefore includes `volume_l` and `compatible_bins_he[]` from the product record (`§9`), and a quick-filter row of `Chip filter`s sits under the inputs with the most common asks: `פח 1100 · פח 360 · פח 240 · 100 ליטר · שקיות גזם · שקיות לצואת כלבים · ת״י 944`. Tapping a chip sets the matching filter and is tracked as `spec_finder_used {via: chip}`. The chip list is content (`SiteContent.finder_chips`), so the owners can reorder it by what customers actually ask for.
  - All dimensions in results render through `SpecDimension` (`00 §3`), so `75×90` never flips to `90×75` in the RTL table.
  - Results render as rows, not cards: `name · size · micron · material · units/roll` and a `+ לסל` quiet button. Max 5 rows, then "כל N המוצרים" → `/products?…` with the filters preserved in the query string.
  - Empty result: *"אין מוצר במידה הזו בקטלוג. ספרו לנו מה אתם צריכים — נבדוק אם אפשר לייצר."* + link to the form with the query pre-filled. This converts a miss into a lead.
  - Rows stagger in at 40 ms (the page's one motion moment), disabled under reduced motion.
  - Fully keyboard operable; results announced via `aria-live="polite"` ("נמצאו 4 מוצרים").

### 4.2 Trust strip

One row, `mist` background, 64 px tall: standards `Stamp`s (only the ones actually held, each linking to the certificate PDF), then three facts with real numbers: institutions served, delivery lead time, year founded. No logos until written permission from each customer exists (the research flags unpermitted logos as a liability). When permissions exist, a second row of up to 8 monochrome logos, grouped by sector.

### 4.3 Sector selection

Four `Stamp`-bordered tiles (square corners, `radius-s`, not rounded cards), each with the sector name, a one-line "what they usually buy" and 2–3 named example customers once permission exists. Links to `/sectors/*`. Order: municipalities, healthcare, landscaping, institutions — by expected volume.

### 4.4 Product categories

4–6 category cards. Each card shows the category photo (real product on a clean background), name, and a **3-line mini `SpecTable`** (size range · micron range · units per roll/carton). Click → `/products?category=…`. Cards are `paper` on `paper` separated by 1 px `line`; no shadow.

### 4.5 Three facts

Centred row, `kpi` numerals in Frank Ruhl: on-time delivery %, delivery lead time in business days, quote response time. Values come from the backend's `public_facts` endpoint, which is computed from real data (ledger shipments vs. promised dates, lead timestamps) — so the page cannot overclaim. If a fact has fewer than 20 data points it is hidden rather than shown.

### 4.6 Tender kit banner

Full-width, `ink` background, white Frank Ruhl `display-m`: *"ערכת מכרז: כל המסמכים שוועדת מכרזים מבקשת, מוכנים להורדה."* One secondary button **לערכת המכרז**. Below the title a small line: *"עודכן לאחרונה: 12.10.2026"* (from backend). This is the Israeli differentiator the research ranked #1 by impact-to-effort.

### 4.7 Case study / quote

One quote in `display-m` Frank Ruhl 500, attributed with full name, role, institution, and one number (e.g. "0 איחורים ב-14 הזמנות ב-2026"). If no permissioned quote exists at launch, the section is omitted — not filled with a placeholder.

### 4.8 Commercial information

A four-cell `SpecTable full` on `mist`:

| מינימום הזמנה | אזורי חלוקה | תנאי תשלום | ערבות החלפה |
| --- | --- | --- | --- |
| e.g. 10 קרטונים או 1 משטח | מפה + רשימת אזורים | שוטף+30 / שוטף+60 למוסדות ציבוריים, לפי אישור | מוצר פגום מוחלף תוך 48 שעות |

Values are content, editable by the owners from the management app (`02`, Settings → אתר). Price *ranges* per quantity tier appear on product pages, not here.

### 4.9 Short form

Inline version of the quote request (§6), five fields max. Under it, the response promise again, and the WhatsApp alternative.

---

## 5. Product pages

### 5.1 Catalog `/products`

- Filters in a sidebar (desktop) / bottom sheet (mobile): category, size, micron range (dual slider with numeric inputs), material (LD / HD / recycled %), color, units per roll/carton, standard (ת״י 944 yes/no). Filters are URL state; back button works; filtered URLs are indexable only for category + material (others `noindex` to avoid thin pages).
- Results as a `DataTable` on desktop (this audience compares rows), cards on mobile. **Nine columns, not twelve**: compare checkbox, product, size (`SpecDimension`), micron, material, **אריזה** (one structured packaging column rendered as `25 יח׳ · 10 גל׳ · 48 קר׳` with a tooltip spelling out units per roll / rolls per carton / cartons per pallet), standard stamp, price range (from–to per unit at the smallest and largest tiers), `+ לסל`. Inside the 1200 px container minus the 240 px filter sidebar that leaves ~100 px per column, enough for 14 px tabular Hebrew without wrapping. A column-visibility menu lets a buyer swap `אריזה` for the three raw packaging columns when they are filling a tender form that asks for them separately; the choice persists in `localStorage`.
- Below `lg`, the filter sidebar becomes a sticky horizontal filter bar (there are only seven facets) so the table keeps the full width.
- **Compare**: select up to 4 rows → sticky "השווה 3 מוצרים" bar → `/products/compare?ids=…` renders the same `SpecTable` side by side, differences highlighted in `bag-tint`. The research lists spec-vs-spec comparison as differentiator #4.
- Sort: by size, micron, price per unit. Default: category then size.

### 5.2 Product page `/products/[slug]`

```
┌───────────────────────────────────────────────────────────────────┐
│ מוצרים › שקיות אשפה › 75×90 · 28 מיקרון · LD                        │
│                                                                   │
│  ┌────────────┐   שקית אשפה 75×90 ס״מ, 28 מיקרון, LD, שחור          │
│  │  photo     │   מק״ט PP-7590-28-LD                                │
│  │  (clean    │   [ת״י 944] [ISO 9001]                              │
│  │   bg)      │                                                     │
│  │            │   ┌─────────────── מפרט ──────────────┐             │
│  ├────────────┤   │ מידה             75×90 ס״מ         │             │
│  │  photo     │   │ עובי             28 מיקרון         │             │
│  │  (in use)  │   │ חומר             LDPE              │             │
│  └────────────┘   │ נפח משוער        ~100 ליטר         │             │
│                   │ יחידות בגליל     25                │             │
│                   │ גלילים בקרטון    10                │             │
│                   │ קרטונים במשטח    48                │             │
│                   │ צבע              שחור              │             │
│                   │ תקן              ת״י 944           │             │
│                   │ תכולת ממוחזר     30 %              │             │
│                   └────────────────────────────────────┘             │
│                                                                   │
│   מחיר לפי כמות (ליחידה, לפני מע״מ)                                 │
│   ┌──────────────┬──────────────┬──────────────┐                    │
│   │ 1–9 קרטונים  │ 10–47 קרטונים│ משטח ומעלה   │                    │
│   │ 0.42–0.46 ₪  │ 0.38–0.41 ₪  │ לפי הצעה     │                    │
│   └──────────────┴──────────────┴──────────────┘                    │
│   [+ הוסף לבקשת הצעה]  [הורד מפרט PDF]  [הזמן דוגמה]                 │
│                                                                   │
│   מתאים ל: עיריות (פחי 1100 ל׳ …), בתי חולים (…)                    │
│   מוצרים דומים: 75×90 · 35 מיקרון / 90×110 · 28 מיקרון              │
└───────────────────────────────────────────────────────────────────┘
```

- The `SpecTable full` is the page's centre of gravity. The keys and order are fixed across all products so that a buyer scanning five tabs sees the same rows in the same places.
- **Spec PDF** is generated by the backend from the same record (one source of truth), branded, with the SKU, standards, and the company's ח.פ. — ready to attach to a tender file. It is **pre-rendered** by the worker whenever the product changes and stored in object storage; the public URL only redirects to the stored file (`03 §6`), so a crawler hitting every spec sheet at once costs the server nothing.
- **Price tiers** show ranges; the exact quote comes from the RFQ. If the owners choose not to publish a tier it shows *"לפי הצעה"*, but at least the first tier must be published — the research puts price opacity as the #1 pain (40 %).
- **הזמן דוגמה** adds the product to a samples request (`/samples`), a short form that de-risks switching suppliers.
- Structured data: `Product` + `Offer` (price range, `priceCurrency: ILS`, `businessFunction: B2B`) + `Organization` JSON-LD. 45 % of buyers use generative AI to research suppliers; structured product content is what gets cited.

---

## 6. Quote request flow

The site has no checkout. The **quote basket** (סל הצעת מחיר) replaces the cart; the basket submits an RFQ.

### 6.1 Basket

- Client-side state in `localStorage` (wrapped in try/catch; degrades to in-memory). Shape: `{ items: [{sku, qty, unit}], note }`.
- `QuoteBasketBar`: header trigger with live count (`aria-live`). Opens a `Drawer` listing items with editable quantity (unit selector: גלילים / קרטונים / משטחים — conversions come from the product record), remove, and a primary **המשך לבקשת הצעה**.
- Empty basket drawer: *"הסל ריק. הוסיפו מוצרים מהקטלוג, או תארו לנו מה אתם צריכים."* + link to the short form.

### 6.2 `/quote` — two steps, one page

`Stepper` with two steps (it is a real sequence):

1. **מה** — the basket contents, editable, plus a free-text line "מוצר שלא בקטלוג?".
2. **מי** — the form:

| Field | Required | Notes |
| --- | --- | --- |
| שם מלא | yes | |
| ארגון | yes | `Combobox` with suggestions from known institutions (a static list of Israeli municipalities, regional councils and hospitals shipped with the landing app — no backend call) to reduce typing; free text allowed |
| אימייל | yes | Validated; public bodies need a written record |
| טלפון | **no** | The research is explicit: mandatory phone is a top abandonment cause. Helper text: *"אם תשאירו טלפון, נתקשר במקום לשלוח מייל."* |
| סוג מוסד | yes | Radio: עירייה/רשות · בית חולים/בריאות · גננות/נוף · עסק/מוסד אחר. Drives routing and the auto-reply |
| הערות / תאריך אספקה רצוי | no | |

Under the button: *"נשלח הצעת מחיר תוך שעתיים בשעות העבודה (א׳–ה׳ 8:00–17:00). מחוץ לשעות — בבוקר העסקים הבא."*

3. **נשלח** — confirmation page: reference number, a summary of what was requested, the name of the person who will reply (from backend rota), and a WhatsApp deep link "to add anything". Triggers the auto-reply email with the same reference and the contact's name — the research's "immediate auto-reply with a named contact" differentiator.

Validation: zod schema shared with the backend's Pydantic model via OpenAPI; errors inline, first error focused.

Anti-abuse: Cloudflare Turnstile (invisible), honeypot field, rate limit per IP on the backend (`03 §9`). No CAPTCHA puzzle — it costs conversions.

Offline / failure: if the POST fails, the form keeps its state, shows a persistent error toast with **נסה שוב**, and offers the WhatsApp fallback with the request pre-serialised into the message text so no lead is lost.

---

## 7. Tender kit `/tender-kit`

The page the research ranked as the single highest-impact differentiator. It is a documents table, not a marketing page.

```
ערכת מכרז
כל המסמכים שוועדות מכרזים ברשויות ובבתי חולים מבקשים — מעודכנים ומוכנים לצירוף לתיק הספק.
עודכן לאחרונה: 12.10.2026        [הורד הכול כ-ZIP]

┌──────────────────────────────────────────────┬──────────┬───────────┬────────┐
│ מסמך                                          │ תוקף עד  │ עודכן     │        │
├──────────────────────────────────────────────┼──────────┼───────────┼────────┤
│ אישור ניהול ספרים                              │ 31.3.2027│ 1.10.2026 │ [PDF]  │
│ אישור ניכוי מס במקור                           │ 31.3.2027│ 1.10.2026 │ [PDF]  │
│ תעודת ISO 9001:2015                            │ 14.6.2027│ 15.6.2026 │ [PDF]  │
│ אישור עמידה בת״י 944                           │ —        │ 3.2.2026  │ [PDF]  │
│ פרופיל חברה                                    │ —        │ 1.9.2026  │ [PDF]  │
│ מפרטים טכניים — כל המוצרים                     │ —        │ אוטומטי   │ [PDF]  │
│ תצהיר העסקת עובדים כדין (נוסח)                  │ —        │ 1.9.2026  │ [DOCX] │
│ הצהרת היעדר קרבה (נוסח)                         │ —        │ 1.9.2026  │ [DOCX] │
│ התחייבות לאספקה בשעת חירום (נוסח)               │ —        │ 1.9.2026  │ [DOCX] │
│ נתוני קיימות: תכולת ממוחזר לפי מוצר              │ —        │ אוטומטי   │ [PDF]  │
└──────────────────────────────────────────────┴──────────┴───────────┴────────┘

חסר לכם מסמך? כתבו לנו מה המכרז דורש — נשלח תוך יום עסקים.
```

- Documents and their expiry dates are managed from the management app (`02`, Settings → ערכת מכרז). An expired document is hidden from the public page automatically and the owners are alerted 30 days before expiry — a stale certificate on a public page is worse than none.
- Every download fires `document_downloaded {doc, source: tender_kit}`; a download of 3+ documents in a session is the strongest intent signal the site has and is surfaced in the leads view of the management app.
- The "all as ZIP" is rebuilt by the worker whenever a public document is published, replaced or expires, and stored in object storage; the download link redirects to the current build. Nothing is zipped or rendered inside a public request.

---

## 8. Supporting pages

- **Sector pages** (`/sectors/*`): same template — a sector-specific headline, the typical products for that sector (pre-filtered catalog rows), the standards and documents that sector's tenders ask for (e.g. municipalities: ת״י 944 + emergency-supply commitment; hospitals: ISO 9001 + colour-coded bags), permissioned customers from that sector, one case study, the short form with `סוג מוסד` pre-selected. Sector-level SEO titles in Hebrew.
- **Calculator** (`/calculator`): choose institution type and a driver (number of bins / beds / employees / parks), get an estimated monthly consumption in rolls and cartons, and a one-click "add this to the quote basket". The maths lives in a small client-side table the owners can edit (consumption per driver per product). Output is a card the procurement manager can screenshot for their boss — personal value.
- **Samples** (`/samples`): pick up to 3 products, address, contact. Free. Confirmation states the dispatch time.
- **About**: year founded, ח.פ., the two owners by name with real photos, the warehouse and the truck. Facts, not a story.
- **Contact**: phone (LTR island, `tel:`), WhatsApp, email, address with an embedded map (lazy-loaded, static image placeholder until interaction to keep LCP), hours, and the short form.
- **Accessibility statement**: required under IS 5568 — conformance level, known gaps, coordinator name and contact, date, **and the physical-premises paragraph** from `SiteContent.accessibility_physical` (`00 §6`): either the accessibility arrangements of the warehouse/pickup counter or the declaration that the premises are not a public service point and all deliveries are to the customer's site.

---

## 9. Content model (read from backend)

The site is statically generated and revalidated on content change (Next.js ISR with on-demand revalidation triggered by the backend's outbox events `catalog.updated`, `document.updated`, `site_content.updated`).

| Entity | Fields used by the site |
| --- | --- |
| `Product` | slug, name_he/en, category, size_cm (w×h), micron, material, color, units_per_roll, rolls_per_carton, cartons_per_pallet, volume_l, **compatible_bins_he[]** (e.g. `פח 1100`, `עגלה 240`), **search_aliases_he[]**, standards[], recycled_pct, photos[], price_tiers[], is_published, spec_pdf_url (pre-rendered) |
| `Category` | slug, name, description, photo, spec summary ranges (computed) |
| `PublicDocument` | title, kind, file, valid_until, updated_at, is_published |
| `SiteContent` | commercial terms, response promise hours, facts overrides, sector page copy, case studies (with permission flag), calculator table |
| `PublicFacts` (computed) | on_time_pct, lead_time_days, response_time_business_hours (median, business-minutes basis), institutions_count; min sample size enforced server-side |
| `SiteContent.business_hours` | Working days/hours, holiday calendar, vacation override flag and its "back on" date |
| `SiteContent.finder_chips` | Ordered list of quick-filter chips for the spec finder |
| `SiteContent.accessibility_physical` | Premises accessibility paragraph for `/accessibility` |

The site never embeds credentials; it calls only the public, rate-limited `/api/v1/public/*` endpoints.

---

## 10. SEO, GEO and analytics

- Hebrew `<title>`/`<meta description>` per page, written for queries procurement managers type. `hreflang` he/en. Canonicals on filtered catalog URLs.
- JSON-LD: `Organization` (with `taxID` = ח.פ., `address`, `telephone`, `openingHours`), `Product`/`Offer`, `BreadcrumbList`, `FAQPage` on the tender-kit page.
- Sitemap and `robots.txt` generated; `/en` mirrored.
- Analytics: privacy-respecting, cookie-less by default (Plausible or Umami, self-hosted); events: `spec_finder_used`, `product_viewed`, `added_to_quote`, `rfq_form_viewed`, `rfq_submitted`, `whatsapp_clicked`, `phone_clicked`, `document_downloaded`, `calculator_used`, `samples_requested`. No consent banner is needed if no identifying cookies are set; if a marketing pixel is ever added, a consent layer is required by Israeli privacy law.

---

## 11. States and edge cases

| Situation | Behaviour |
| --- | --- |
| Catalog endpoint down at build/revalidate | Serve the last successful build; log an alert. Never render an empty catalog. |
| A product is unpublished while in someone's basket | Basket row shows "המוצר אינו זמין כרגע" and is excluded from submission; the RFQ note records it. |
| Out of business hours, holiday, or owners' vacation override on | Response promise strip switches to *"נענה ביום א׳ 9.11 מ-8:00"* using the next open slot from the business-hours calendar served by the backend (not a client-side weekday check, which would miss holidays and the override). |
| Hebrew/English toggle | Preserves route and basket; English copy is a true translation of the same facts, never a different promise. |
| JS disabled | Catalog table, product pages, tender kit, and the short form all work (server-rendered, progressive enhancement). Spec finder and basket require JS and are hidden gracefully. |
| Print | Product and tender-kit pages have a print stylesheet: no header/footer chrome, spec table and stamps intact, URL and date in the footer. Procurement managers print for committees. |

---

## 12. Things we deliberately do not build

- Online ordering or payments. Institutional buyers order by PO; the site's job is the RFQ.
- Chatbot at launch. A FAQ-grounded assistant is the research's #8 (high effort) and can come later, fed by the same catalog.
- Customer portal / re-order. Research #7; phase 2, after the management app's orders module exists.
- Hero video, sliders, background animation. They cost LCP and signal nothing to this buyer.

---

## Open questions

1. **Can the operation keep a 2-business-hour quote promise?** If not, the promise becomes "same business day". The number on the page must be one the owners will hit > 90 % of the time, because the site also measures it (in business minutes, with the vacation override — so the question is about normal working days, not holidays or emergencies).
2. **Which customers will give written permission** for logos, names and a quote? The trust strip, sector pages and case study are gated on this.
3. **Price tiers**: will the owners publish at least the first tier per product? The design assumes yes.
4. **Recycled content and ת״י 944 status per product** — needed for the sustainability line and the stamps.
5. **Delivery areas** — a list of regions, or nationwide with surcharges?

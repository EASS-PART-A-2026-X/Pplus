# 02 — Storage management application (owner UI)

The internal web application the two owners (and Itay) use to run stock, receive goods, ship orders, answer quote requests from the site, and work the tender agent. Foundations: `00-design-system.md`. Data and commands: `03-backend.md`. Tender screens are specified in `04-contracts-agent.md` and mount inside this app's shell.

Source research: `docs/research/מחקר בקנד למערכת ניהול מלאי ומחסן.docx`. Its thesis drives this UI: *the ledger is the truth, the balance is a view; "in stock" is not "available"; simplicity is a display and validation layer over a complete model, not a smaller model.*

---

## 1. Who uses it and what they must get

| User | Device | Typical moment | Must get in ≤ 2 clicks |
| --- | --- | --- | --- |
| Owner A (handles orders and customers) | Laptop, phone | A municipality calls: *"can you deliver 40 cartons of 75×90 next week?"* | Available (not just on-hand) quantity for one item, and a way to reserve it |
| Owner B (handles the warehouse) | Phone in the warehouse, laptop in the evening | A delivery arrives; a count doesn't match | Receive from a photo; see *why* a number is what it is |
| Itay (admin) | Laptop | Setting up, fixing data, turning on capabilities | Settings, ledger, export |

Neither owner will "learn a system". The research's warning — ~60 % of WMS projects overrun because of adoption, not code — means: few screens, strong defaults, every number explainable, no action without an obvious undo (which in a ledger means a reversing move, never an edit).

The app ships with the **עסקי (business) profile** on: multiple units of measure, reservations from customer orders, photo-to-draft receiving, suppliers with computed reorder points, one hidden location. Locations, lots/expiry, ABC counting, webhooks are present in the model and hidden until switched on (§11).

---

## 2. Design principles specific to this app

1. **Every number has a "why".** Any stock figure anywhere — a KPI, a table cell, a line in a receipt — is a control that opens the `ExplainNumber` drawer with the moves that produced it. This is the memorable element of the app (see `00 §1`).
2. **Drafts are safe, posting is deliberate.** Documents (receipt, shipment, adjustment, count) live as drafts the user can edit freely. **רשום** (post) is a confirm step that names the consequence: *"ירשום 3 תנועות ללדג׳ר ויעדכן יתרות. לא ניתן לערוך לאחר מכן — רק לתקן בתנועה הפוכה."*
3. **Two numbers, always labelled.** *במלאי* (on hand) and *זמין* (available = on hand − reserved) never appear without their label and never share a column.
4. **Input validation at entry beats any report.** Unit mismatches, quantities wildly off the PO, duplicate receipts — caught in the form, with the fix in the message.
5. **Human confirms AI.** A draft produced from a delivery-note photo is visibly a draft, with per-line confidence; nothing reaches the ledger until a person posts it.
6. **Terminology comes from the tenant dictionary.** The business profile says *מוצר*, *קבלת סחורה*, *משלוח*; nothing in the UI says GRN, SKU, or "post" in English.

---

## 3. Application shell

```
┌───────────────────────────────────────────────────────────────────────────┐
│ ┌──────────┐  ┌──────────────────────────────────────────────────────────┐ │
│ │ Pplus    │  │ [⌘K חיפוש]                      🔔 3     אורית ▾            │ │
│ │          │  ├──────────────────────────────────────────────────────────┤ │
│ │ היום     │  │                                                          │ │
│ │ מוצרים   │  │                      page content                        │ │
│ │ קבלות    │  │                                                          │ │
│ │ הצעות    │  │                                                          │ │
│ │ הזמנות   │  │                                                          │ │
│ │ משלוחים  │  │                                                          │ │
│ │ התאמות   │  │                                                          │ │
│ │ ספירות   │  │                                                          │ │
│ │ ──────   │  │                                                          │ │
│ │ פניות    │  │                                                          │ │
│ │ מכרזים   │  │                                                          │ │
│ │ ──────   │  │                                                          │ │
│ │ תנועות   │  │                                                          │ │
│ │ ספקים    │  │                                                          │ │
│ │ הגדרות   │  │                                                          │ │
│ └──────────┘  └──────────────────────────────────────────────────────────┘ │
└───────────────────────────────────────────────────────────────────────────┘
```

- **Sidebar** on the inline-start edge (right in RTL), 248 px, `mist` background, collapsible to a 64 px icon rail (state remembered per device). Three groups: *work* (today, items, receipts, quotes, orders, shipments, adjustments, counts), *inbound* (leads from the site, tenders), *records* (moves ledger, customers, suppliers, settings). Items hidden by capability flags simply don't render.
- **Top bar**: global search / command palette (`⌘K` / `Ctrl+K`): items by name/SKU/barcode, documents by number, customers, tenders; also commands ("קבלה חדשה", "התאמה"). Notification bell (low stock, pending drafts, tender deadlines, new leads) with a `Drawer` list. User menu.
- **Mobile (< 768)**: sidebar becomes a bottom tab bar with four tabs — היום, מוצרים, קבלה (camera-first), עוד. The warehouse owner's phone flow is the priority on mobile; §10.
- **Routes** are plain and bookmarkable: `/today`, `/items`, `/items/[id]`, `/receipts`, `/receipts/[id]`, `/orders`, `/orders/[id]`, `/shipments/[id]`, `/adjustments/new`, `/counts/[id]`, `/moves`, `/leads`, `/tenders/*`, `/customers`, `/customers/[id]`, `/suppliers`, `/settings/*`.

---

## 4. היום — Today (home)

Not a "dashboard" of charts. A short list of what needs a human now, then the state of stock.

```
היום, יום ה׳ 5.11.2026

דורש טיפול
┌─────────────────────────────────────────────────────────────────────┐
│ ● 2 מוצרים מתחת לנקודת הזמנה            75×90·28 LD  ·  90×110·35 HD │ → הזמן מספק
│ ● קבלה מצילום ממתינה לאישור             תעודה 48812 · 6 שורות · 2 לבדיקה │ → בדוק
│ ● 3 פניות חדשות מהאתר                   עיריית חולון · בי״ח וולפסון · …  │ → ענה
│ ● מכרז בעקבה: מועד הבהרות מחר            ת״א 134/2026                  │ → פתח
└─────────────────────────────────────────────────────────────────────┘

יוצא היום (2)                          נכנס השבוע (1)
┌───────────────────────────┐          ┌───────────────────────────┐
│ משלוח 1042 · עיריית חולון  │          │ הזמנת רכש 77 · פלסטופק     │
│ 40 קרטונים 75×90·28        │          │ צפוי ג׳ 10.11 · 2 משטחים   │
│ [סמן כנשלח]               │          └───────────────────────────┘
│ משלוח 1043 · גנים ונוף     │
│ …                          │
└───────────────────────────┘

מלאי                                                   [לכל המוצרים]
┌────────────────────────────┬──────────┬──────────┬──────────┬────────┐
│ מוצר                        │ במלאי    │ משוריין  │ זמין     │ מצב    │
├────────────────────────────┼──────────┼──────────┼──────────┼────────┤
│ 75×90 · 28 מיקרון · LD      │ 140 קר׳  │ 60 קר׳   │  80 קר׳  │ ● נמוך │
│ 90×110 · 35 מיקרון · HD     │  32 קר׳  │  0       │  32 קר׳  │ ● נמוך │
│ צואת כלבים 20×30 · גליל 50  │ 400 גל׳  │ 100 גל׳  │ 300 גל׳  │        │
└────────────────────────────┴──────────┴──────────┴──────────┴────────┘
```

- "דורש טיפול" is an ordered queue: items below reorder point, drafts awaiting review (especially AI-generated ones), new leads, tender deadlines within 7 days, failed posts. Each row has one action. Empty: *"הכול מטופל. אין פריטים מתחת למינימום, אין טיוטות פתוחות."*
- Stock table shows the top 10 items by movement in the last 30 days (per-user pinning is a later addition). The queue comes from `GET /today`, which returns it already ordered: failed posts, AI drafts awaiting review, leads near or past the response promise, items below reorder point, other open drafts, shipments due today, purchase orders expected this week. Each quantity cell opens `ExplainNumber`.
- Quantities display in the item's **display unit** (cartons for bags, rolls for dog-waste bags), chosen per item in settings; the base unit is always available on hover and in the drawer.

---

## 5. The `ExplainNumber` drawer

Opened from any quantity. Title names the item and the number clicked.

```
75×90 · 28 מיקרון · LD — זמין: 80 קרטונים
במלאי 140  −  משוריין 60  =  זמין 80           (במחסן ראשי)

משוריין (60)
  הזמנה 2031 · עיריית חולון · 40 קר׳ · לאספקה 12.11      [פתח]
  הזמנה 2035 · בי״ח וולפסון · 20 קר׳ · לאספקה 19.11      [פתח]

תנועות אחרונות שהובילו ל-140 במלאי
  5.11 09:12  קבלה 48812      +100 קר׳   ספק → מחסן ראשי   אורית   [פתח]
  3.11 16:40  משלוח 1039       −30 קר׳   מחסן ראשי → לקוח   דני     [פתח]
  1.11 08:05  התאמה 211        −2 קר׳    פחת: קרטון קרוע    דני     [פתח]
  29.10 …
                                                   [כל התנועות לפריט]
```

- The arithmetic line is literal: on hand − reserved = available, with the location when locations are on.
- Reservations list with the order they belong to.
- Moves are the ledger rows (`03 §5`), newest first, with user, reason and source document. Unlimited scroll inside the drawer; "כל התנועות" goes to `/moves?item=…`.
- Posting a correction from here: **תקן יתרה** opens a new adjustment pre-filled with the item and the location, reason required.

---

## 6. מוצרים — Items

### 6.1 List `/items`

`DataTable` with: name, מק״ט (SKU, LTR island), category, on hand, reserved, available, reorder point, status chip, display unit. Filters: category, below reorder point, published on site, with open drafts. Search matches name, SKU, barcode and spec tokens (`75×90`, `28`). Bulk: export CSV, set reorder point, publish/unpublish on site.

Row click → item page. Every quantity → `ExplainNumber`.

**Import, bulk and export.** *ייבוא מ-CSV* opens a three-step sheet: upload, dry-run report (every row error listed with its line number; nothing written), confirm. Bulk actions run as one all-or-nothing request (`POST /items/bulk`) and show how many items changed. *ייצוא CSV* downloads the current filtered list; the moves ledger (§8) and document lists export the same way.

### 6.2 Item page `/items/[id]`

Tabs: **מלאי** (default), **מפרט**, **יחידות מידה**, **ספקים ונקודת הזמנה**, **אתר**, **היסטוריה**.

- **מלאי**: on hand / reserved / available KPIs in the display unit; moves table for this item; open documents touching it.
- **מפרט**: the same `SpecTable` the site renders, editable. Changing a published spec shows a banner: *"השינוי יופיע באתר ובמפרט ה-PDF אחרי שמירה."* The site and the app read one record — the research's "no contradictions" rule.
- **יחידות מידה**: base unit (יחידה) and a **hierarchy** of units, each defined by its parent — `1 גליל = 25 יח׳`, `1 קרטון = 10 גלילים`, `1 משטח = 48 קרטונים`. The backend stores every unit's exact factor to the base unit and recomputes the chain when a parent changes (`03 §4`), so the owner edits one number and never produces a contradictory table. Rounding mode per unit. The most likely stock error in this business is a wrong conversion; the form previews: *"100 קרטונים = 1,000 גלילים = 25,000 יח׳"*. Changing a factor shows: *"ישפיע על מסמכים חדשים בלבד. תנועות שכבר נרשמו ימשיכו להציג את הכמות כפי שהייתה ביום הרישום."* — historical moves keep the factor they were posted with.
- **משקל (ק״ג)** — a unit that is not a count. Extruders and importers commonly invoice and ship polyethylene bags by kilogram, while the business stocks and sells by roll and carton. When the capability `weight_receiving` is on, the item carries `net_weight_g` per base unit (entered, or derived from `width × length × 2 × micron × density` and shown with its derivation) and a tolerance band (default ±3 %, extrusion variance). A receipt line can then be entered as *"480 ק״ג"* beside the counted cartons; the app converts to the base unit, shows both, and flags a line whose weight and count disagree beyond the tolerance (*"480 ק״ג ≈ 98 קר׳; נספרו 100 — סטייה 2 %, בתחום"*). The ledger always stores the counted base quantity; the weight is kept on the line for reconciliation with the supplier invoice.
- **ספקים ונקודת הזמנה**: supplier(s), lead time, average daily demand (computed, shown with its window), safety stock, reorder point (manual or computed — toggle with the formula shown: `ביקוש יומי ממוצע × זמן אספקה + מלאי ביטחון`). Change history.
- **אתר**: published toggle, photos, price tiers, standards, recycled %, sector tags — i.e. the site's content model for this product. Preview link opens the public product page.
- **היסטוריה**: audit of field changes (who/when/what).

New item: a single form, 6 required fields (name, category, base unit, display unit, one conversion if display ≠ base, reorder point). Everything else optional and collapsed.

---

## 7. Documents

All four document types share one page anatomy so the owners learn it once:

```
┌─ header ─────────────────────────────────────────────────────────────┐
│ קבלה 48812            [טיוטה]        נוצר 5.11 09:02 · אורית          │
│ ספק: פלסטופק · תעודת משלוח 48812 · הזמנת רכש 77                       │
├─ lines ──────────────────────────────────────────────────────────────┤
│ #  מוצר                      כמות   יחידה     בהזמנה   הפרש   ביטחון │
│ 1  75×90 · 28 · LD           100    קרטונים   100      0      ✓ 0.98 │
│ 2  90×110 · 35 · HD           48    קרטונים    50     −2      ✓ 0.96 │
│ 3  "שקית 60/80 שחור"           20    ?          —       —      ⚠ 0.41 │ ← לא זוהה: בחר מוצר
│ [+ שורה]                                                              │
├─ attachments ────────────────────────────────────────────────────────┤
│ 📎 תעודת משלוח 48812.jpg   (מקור הצילום, לחיצה מגדילה)                 │
├─ footer (sticky) ────────────────────────────────────────────────────┤
│ [מחק טיוטה]                                  [שמור טיוטה] [רשום קבלה] │
└──────────────────────────────────────────────────────────────────────┘
```

Status chips: **טיוטה** → **מאושר** (optional, for two-person flows) → **נרשם**. After posting, the page is read-only, the footer offers **תנועה הפוכה** (reverse) and **הדפס**, and the ledger rows are linked from each line.

### 7.1 קבלת סחורה — Receipts `/receipts`

Three ways to start, in order of preference on mobile:

1. **צלם תעודת משלוח** — camera/file upload → the backend sends it to the AI service's delivery-note extraction (`03 §8`), which returns a **draft** with lines, supplier guess, document number, date, and per-line confidence. The UI:
   - Shows the photo beside the lines (split view desktop; swipeable on mobile).
   - Lines with confidence < 0.7 or no matched item are flagged `signal` with the action inline: *"בחר מוצר"* `Combobox`. Posting is blocked while any line is unmatched; the button explains why.
   - A line whose quantity differs from the open purchase order is highlighted with the delta (as in the wireframe). Large deltas (> 20 %) require a tick: *"אישרתי שהכמות שונה מההזמנה"*.
   - The original image stays attached to the receipt forever (audit).
2. **מהזמנת רכש** — pick an open PO; lines pre-filled with ordered quantities; the user edits received quantities.
3. **ידני** — blank lines.

Posting creates `StockMove`s supplier → main location and closes/partially closes the PO.

Duplicate protection: entering a supplier + delivery-note number that already exists shows *"תעודה 48812 כבר נרשמה ב-5.11 (קבלה 48812)"* with a link; the user must change the number or open the existing one.

### 7.2 הזמנות לקוח ושריונים — Orders & reservations `/orders`

Orders arrive as POs by email or by phone; the app records them. Minimal fields: customer (institution), their PO number, requested delivery date (`scheduled_for`), lines with quantities and units, notes. An order usually starts from an accepted **quote** (§7.6) — *"צור הזמנה מהצעה 2026-00042"* copies the lines and the quoted prices.

**Reservations are time-phased.** Saving an order reserves stock on each line only when the requested delivery date is within the tenant's **reservation horizon** (`rules.reservation_window_days`, default 14): the item's *זמין* drops immediately — the thing that stops promising the same pallet to two municipalities. A line due *beyond* the horizon is recorded as **ביקוש עתידי** (scheduled demand): it does not touch *זמין* today, it feeds the reorder calculation (so the supplier alert fires in time), and the worker converts it into a live reservation automatically when it enters the window (daily job, `03 §10`) — with a Today-queue item if availability will be short on that day. Without this, a municipality's framework PO for 200 cartons over six weeks would zero out availability for tomorrow's 30-carton order.

- Each line shows which state it is in: `משוריין` (chip, `bag-tint`) or `ביקוש עתידי · ייכנס לשריון ב-24.11` (chip, `mist`).
- An owner can override per line: **שריין עכשיו** (e.g. a customer who insists on dedicated stock) or **שחרר לביקוש עתידי**; both are logged.
- The `ExplainNumber` drawer lists live reservations under *משוריין* and scheduled demand under a separate *ביקוש עתידי (לא מנוכה מהזמין)* heading, so the two are never confused.

- Line shows `זמין לפני שריון` and turns `signal` when the order exceeds availability: *"זמין 80 קר׳, ההזמנה 100. חסרים 20 — הזמן מספק או פצל אספקה."* with a one-click "צור הזמנת רכש".
- Order statuses: פתוחה → נשלחה חלקית → נשלחה → סגורה / בוטלה. Cancelling releases reservations automatically.
- An order's page has **צור משלוח** which creates a shipment draft for the remaining lines.
- Customers are a light entity (name, type, contacts, payment terms, delivery address); linked to leads from the site (§9).

### 7.3 משלוח / ניפוק — Shipments

From an order or standalone. Lines, quantities, driver/date. Posting moves main location → customer, releases the reservation, and advances the order status.

**The statutory delivery note is not ours to print.** A תעודת משלוח that travels with goods is a bookkeeping document under הוראות ניהול ספרים: it must be sequentially numbered without gaps, marked מקור once and העתק thereafter, and produced by software registered with the Tax Authority that supports the uniform audit export. This app is not that software and will not pretend to be. Two modes, chosen in Settings → חשבונאות (`03 §6`):

| Mode | What **רשום משלוח** does | What the driver carries |
| --- | --- | --- |
| **מחובר להנהלת חשבונות** (preferred) | Posts the ledger move, then calls the business's accounting provider's API to issue the official תעודת משלוח for the same lines; stores the returned document number and PDF on the shipment | The official תעודת משלוח from the accounting software, printed from the app |
| **לא מחובר** | Posts the ledger move and prints an internal **תעודת אריזה / ליקוט** (packing slip) clearly titled as such, with the Pplus shipment number, lines, and the customer's PO number — and a reminder on screen: *"הפק תעודת משלוח רשמית במערכת הנהלת החשבונות"* | The packing slip plus the official document the owners produce in their accounting software |

Either way the signed copy (customer signature on delivery) is uploaded to the shipment for later disputes, and the shipment page shows the accounting document number when there is one. Which accounting provider the business uses is `03` Open question 1 and a prerequisite for the connected mode; the disconnected mode ships first so nothing blocks the ledger.

### 7.4 התאמת מלאי — Adjustments

Always with a **required reason** from a list the owners can extend: פחת, נזק, טעות ספירה, טעות הקלדה, דוגמאות ללקוח, אחר (free text required). Quantity can be ± ; the resulting on hand is previewed before posting. Negative resulting stock is blocked unless the tenant rule allows it, with the message naming the rule.

### 7.5 ספירת מלאי — Counts

Create a count for a set of items (all, a category, or the ABC class when enabled). The count sheet is optimised for the phone: one item at a time, the system quantity hidden by default (blind count) with a reveal toggle.

**The count card is multi-unit.** Stock on a warehouse floor sits as "1 sealed pallet + 12 closed cartons + 4 loose rolls", and asking the owner to type `60.4 קרטונים` is asking them to do the arithmetic the app exists to do. Each item's card shows one big stepper per unit in its hierarchy, largest first, and sums them live:

```
75×90 · 28 מיקרון · LD
משטחים   [ − ]  1  [ + ]
קרטונים  [ − ] 12  [ + ]
גלילים   [ − ]  4  [ + ]
─────────────────────────
סה״כ  60 קרטונים ו-4 גלילים  (604 גלילים)
                                   [הבא ←]
```

Units with a zero count are collapsed to a single tap; the per-unit tallies are stored on the count line (`counted_breakdown`) so a recount can see what was counted how. On completion, a review table shows system vs counted vs difference; differences above the tenant's threshold ask for a recount of that line. Posting writes one adjustment move per differing line with reason *ספירה*.

### 7.6 הצעת מחיר — Quotes `/quotes`

The document institutions actually need before they can raise a PO: a numbered, dated, signed-looking price quote with a validity date, VAT and the supplier's ח.פ. An email body is not something a municipal procurement system can attach to a purchase order. A quote is a first-class document (`kind = quote`), not a tax document, so it carries no bookkeeping obligations.

```
הצעת מחיר 2026-00042                 [טיוטה]        נוצר 5.11 10:30 · אורית
לכבוד: עיריית חולון · מחלקת רכש · לידי: רונית לוי      מקור: פנייה Q-2026-00042 מהאתר
בתוקף עד: 5.12.2026 (30 יום)         תנאי תשלום: שוטף+45      אספקה: עד 5 ימי עסקים

#  מוצר                     כמות   יחידה     מחיר ליחידה   מחיר אחרון ללקוח זה   סה״כ
1  75×90 · 28 · LD           40    קרטונים   0.41 ₪ ליח׳    0.40 ₪ (3.9.2026) ⓘ   4,100.00 ₪
2  90×110 · 35 · HD          10    קרטונים   0.58 ₪ ליח׳    —                     2,784.00 ₪
                                                     לפני מע״מ   6,884.00 ₪
                                                     מע״מ 18 %   1,239.12 ₪
                                                     סה״כ        8,123.12 ₪
הערות: כולל הובלה לכתובת העירייה. המחירים תקפים להזמנה אחת.

[שמור טיוטה]  [שלח הצעה (PDF במייל + וואטסאפ)]  [צור הזמנה מההצעה]
```

- **Created from** a lead (`§9`, one click, lines copied), from a customer page, or blank.
- **Prices are pre-filled from the customer's price memory first, the public tier second.** For each line the app shows *מחיר אחרון ללקוח זה* (last price sold or quoted to this customer for this item, with the date) beside the tier price, and the owner picks or types. Repeat institutional customers negotiate fixed prices for 12–24 months; making Owner A dig through old emails for what Holon was promised is exactly the kind of friction that produces inconsistent quotes. Customer-level **contract prices** with a validity range (`customer_price`) are editable on the customer page and win over everything.
- **Statuses**: טיוטה → נשלחה → התקבלה / נדחתה / פג תוקף. "נשלחה" stamps `first_response_at` on the originating lead — this, not the auto-reply, is what the 2-hour promise measures.
- **PDF** matches the spec-sheet style (`00`), is pre-rendered on send, stored on the document, and attached to the email; the WhatsApp action sends a short text with a link to the PDF.
- **צור הזמנה מההצעה** creates a sales order carrying the quoted prices and the delivery date, and reserves stock per §7.2. Accepting also records the quoted price as the customer's new *last price*.
- Validity: expired quotes show in the list under `פג תוקף`; a lead whose quote expired without an answer resurfaces in the Today queue once (*"הצעה 2026-00042 פגה — לבדוק עם הלקוח?"*).

---

### 7.7 לקוחות — Customers `/customers`

List: name, type, open orders, last order date, open quote count, contact. Filters: type, active. Customer page tabs:

- **פרטים** — type, ח.פ. (validated), payment terms, addresses, contacts, default quote validity.
- **מחירים** — contract prices per item with validity ranges (`customer_price`), editable; beside each, the last price quoted or sold with its date. Contract prices win over everything when a quote or order is priced (§7.6).
- **היסטוריה** — orders, quotes, shipments and leads for this customer, newest first.

Suppliers (`/suppliers`) use the same layout with a **מוצרים** tab listing the items they supply (supplier SKU, lead time, preferred flag) instead of prices.

## 8. תנועות — Moves ledger `/moves`

The full append-only ledger, filterable by item, document type, user, date range, location. Columns: time, item, quantity (signed, in base unit, display unit in parentheses), from → to, reason, document, user. Export CSV. No edit, no delete, anywhere in the UI — the only correction is a reversing document, and the ledger shows pairs linked.

A **בדיקת יתרות** action (admin) runs the backend's rebuild-and-compare; any drift is listed with the ledger value marked as correct.

---

## 9. פניות — Leads from the site `/leads`

Inbox of RFQs, sample requests and contact-form messages from the landing page, with the response-time promise made visible.

- List: reference, organisation, institution type, items requested, received at, **time to first response** (live counter in **business minutes** from the business-hours calendar — the clock pauses outside working hours, on holidays and while the vacation override is on; `signal` after 90 business minutes, `danger` after 2 business hours), owner, status (חדש · בטיפול · נשלחה הצעה · הפך להזמנה · סגור).
- "First response" is the first of: a quote sent (§7.6), or a logged human contact — **נוצר קשר טלפוני / וואטסאפ** button on the lead card, which the owner taps after calling. The automatic acknowledgement email never counts.
- Intent signals from the site: documents downloaded, calculator used, compare used — shown as small chips.
- Lead page: the request, intent signals, the customer's history if the organisation matches an existing customer (last orders, last prices), a WhatsApp deep link, **נוצר קשר** (logs the contact), and the primary action **צור הצעת מחיר** → §7.6 with the lines and customer pre-filled. Plain email replies without a quote are possible from the same page but do not stop the clock.
- Auto-assignment rota and the auto-reply template live in Settings → פניות.
- **Sample requests** show the requested products and delivery address. **שלח דוגמאות** creates a no-charge shipment draft linked to the lead; posting it moves the stock and sets the lead to *נשלחו דוגמאות*.

---

## 10. Mobile and warehouse mode

The warehouse owner's phone is the second primary device. The bottom tab bar's third tab opens the camera directly ("קבלה"). Design rules for all phone screens:

- Touch targets ≥ 48 px; numeric inputs use the native decimal keypad; quantity steppers with big ± buttons.
- One task per screen; back always returns to where you were with state intact.
- **Offline queue** (phase 2 flag): actions taken without signal are queued with their idempotency keys and replayed; a persistent banner shows "3 פעולות ממתינות לשליחה". Until then, the UI blocks posting without connectivity and says so.
- Barcode scanning (business capability) via the camera: scanning an item opens its stock card; scanning inside a count fills the line.

---

## 11. הגדרות — Settings `/settings/*`

| Page | What | Who |
| --- | --- | --- |
| **פרופיל ויכולות** | Profile selector (בסיסי / עסקי / מתקדם) with a plain-language description of each; below it the capability list as toggles with dependencies explained (*"אצוות דורשות מיקומים"*) — dependencies are enforced by the backend, the UI just explains. Turning a capability **off** shows: *"הנתונים נשמרים; רק יוסתרו."* | Itay |
| **כללים** | Allow negative stock, count-difference threshold, FIFO/FEFO (when lots on), reorder policy default, **reservation horizon** (`reservation_window_days`, default 14), weight tolerance % for weight receiving, default quote validity days | Itay |
| **מינוח** | The terminology dictionary (read-only view of the profile's terms, with overrides) | Itay |
| **יחידות מידה** | Global units list | Owners |
| **אתר** | Commercial terms, response promise hours, sector page copy, case studies with permission flag, calculator table; "פתח תצוגה מקדימה" | Owners |
| **ערכת מכרז** | Public documents table with validity dates; upload, replace, publish; 30-day expiry alerts | Owners |
| **פניות ושעות פעילות** | Auto-reply template, rota, WhatsApp number; **business-hours calendar** (working days and hours, Israeli public and Jewish holidays and eves pre-loaded, editable) and the **חופשה / עומס חריג** override — one toggle with a "back on" date, also reachable from the Today page and the mobile "עוד" tab, because it is flipped while unloading a container, not at a desk. The override pauses the lead clock and changes the site's promise strip. | Owners |
| **חשבונאות** | Delivery-note mode (connected to the accounting provider via API, or packing-slip mode — §7.3), provider credentials, document-number mapping | Itay |
| **מכרזים** | Business profile for matching (see `04 §6`), sources, reminders | Itay / Owner A |
| **משתמשים** | Owners and admin, roles (owner, admin), sessions, 2FA | Itay |
| **ייצוא וגיבוי** | CSV export of items, moves, documents; backup status | Itay |

**Smart suggestions** (research: usage-based progressive disclosure): when the backend detects a pattern — repeated adjustments on one item, counts disagreeing in a way that suggests two storage places — it emits a suggestion event; the app shows a dismissible card on Today: *"נראה שאותו מוצר נספר בשני מקומות. להדליק מיקומים במחסן?"* with "הדלק" and "לא עכשיו".

---

## 12. States, errors and concurrency

| Case | UI |
| --- | --- |
| Optimistic-lock conflict on post (`409`) | Toast: *"היתרה של 75×90 השתנתה בינתיים (דני רשם משלוח). רענן את הטיוטה ונסה שוב."* — the draft is refreshed in place; nothing is lost. |
| Duplicate command (idempotency replay) | Treated as success; the UI navigates to the already-created document. |
| Negative stock blocked (`422`) | Inline on the line: *"יגרום ליתרה שלילית (−20 קר׳). מותר רק אם הכלל 'מלאי שלילי' דלוק."* |
| Capability off for a field | Field not rendered; API ignores it. If a link arrives to a hidden feature (e.g. a lot page), show *"היכולת 'אצוות' כבויה. הדלק בהגדרות כדי לצפות."* |
| AI extraction failed | Receipt opens as a manual draft with the photo attached and a banner: *"לא הצלחנו לקרוא את התעודה. מלא את השורות ידנית."* |
| Session expired | Modal re-login that preserves the unsaved draft in memory. |
| Loading | Skeletons shaped like the table/document; never a full-page spinner. |

Every destructive or ledger-writing action is keyboard-confirmable (`Enter` confirms only when the confirm button is focused), and the confirm dialog body states the quantity and item.

---

## 13. Keyboard and speed

- `⌘K` palette; `N` then `R/Q/S/A/C` for new receipt/quote/shipment/adjustment/count; `/` focuses the table filter; `J/K` row navigation; `Enter` opens; `E` opens `ExplainNumber` on the focused quantity.
- Tables virtualise above 200 rows; item search is debounced 150 ms against the backend's trigram index.
- All list routes prefetch on hover; document pages cache the last 10 opened.

---

## 14. Auth and roles

- Email + password with mandatory TOTP 2FA for all users (there are three; the data is the business). Account recovery: ten one-time recovery codes shown at TOTP enrolment, and an admin-issued single-use reset link (`03 §9`). No magic-link sign-in in v1.
- Roles: `owner` (everything except capabilities/users), `admin` (everything). No per-field permissions in v1.
- Sessions: httpOnly cookies, 12 h idle timeout, device list in settings.

---

## 15. Testing checklist (per release)

- Playwright flows in Hebrew: photo → draft → fix unmatched line → post → `ExplainNumber` shows the move; lead → quote → order → reservation reduces available → shipment releases it; an order dated beyond the horizon shows as scheduled demand and becomes a reservation when the date enters the window; a count card with pallets + cartons + rolls sums correctly; count with a recount; capability toggle hides/shows UI without data loss.
- Axe on every route; keyboard-only pass on the receipt flow.
- Concurrency test: two browsers post against the same item; the second gets the `409` toast and recovers.
- Mobile viewport 360×640 for Today, Items, Receipt-from-photo, Count.

---

## Open questions

1. **One warehouse or more today?** Decides whether `locations` is on at launch.
2. **Any lot/expiry requirement** (hospitals sometimes ask)? Decides `lots`.
3. **Where does the current stock baseline come from** — Excel, accounting system, memory? Determines the opening-balance import (a one-time "ספירה פותחת" count document).
4. **Do the owners want a two-person approval** (draft → approved → posted) or is draft → posted enough? The design supports both; default is the shorter path.
5. **Do the suppliers invoice and ship by kilogram?** Decides whether `weight_receiving` is on at launch and what density/weight figures to seed per item.
6. **Which accounting software issues the official delivery notes and invoices today?** Decides the shipment mode (§7.3) and whether an API integration is in phase 1.
7. **Typical quote validity** (30 days?) and whether institutional customers have negotiated contract prices that should be seeded into `customer_price`.

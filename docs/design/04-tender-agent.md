# 04 — Contracts (tender) finder agent

> **Status: future phase** (decided 2026-11-07). The current focus is the public API for the landing site and the storage-management system. This design is kept so the data model and module boundaries stay compatible; nothing here is scheduled for EX1–EX3. Before it is built, it needs an API section (the owner's actions on a tender have no endpoints yet) — see `docs/specs/use-cases.md`.

An AI agent that continuously finds Israeli public tenders relevant to the business, extracts what matters from their documents, scores the fit, keeps watching tracked tenders for postponements and clarifications, and reminds the owners when to decide and act. It runs inside the backend (`03`) and is operated from the `מכרזים` section of the owner app (`02`).

Source research: `docs/research/מכרזים בישראל – דוח מחקר מקיף.docx`, especially §3 (where tenders are), §4 (why bids get disqualified), §5 (go/no-go), §6 (fake / rigged / phantom tenders), §9 (monitoring architecture and data schema).

---

## 1. What the agent is for — and what it never does

| The agent does | The agent never does |
| --- | --- |
| Collects tenders and exemption notices from official sources and permitted alert emails | Submits a bid, registers on a portal, or signs anything |
| Normalises and de-duplicates across sources | Treats an extracted date, amount or threshold condition as true without a human mark of verification |
| Extracts deadlines, guarantees, threshold conditions, lots, quantities and specs with a quote and page reference for each | Bypasses bot blocks, CAPTCHAs or terms of use; re-fetches blocked sources |
| Scores fit against the business profile and explains the score | Hides a tender because the score is low — low-score tenders are visible, just sorted down |
| Watches tracked tenders for postponements, clarification files and condition changes | Decides go/no-go — it prepares the card; a person decides |
| Checks inventory availability for quantities a tender asks for | Contacts a competitor, a committee or anyone |
| Reminds: clarification deadline, go/no-go day, guarantee order day, early-submission day | Delays a reminder because a model call failed — reminders run on verified dates stored in Postgres |

The research's line for this: *the collection is the easy part; the part that saves money is extracting dates and threshold conditions, and the loop that re-checks tracked tenders — because that is where postponements and clarifications appear.*

---

## 2. The business profile the agent matches against

Kept in Settings → מכרזים (`02 §11`) and stored as `tender_profile` (Pydantic-validated JSONB):

```python
class TenderProfile(BaseModel):
    keywords_he: list[str]            # "שקיות אשפה", "שקי אשפה", "שקיות לצואת כלבים", "חומרי ניקיון", "מוצרי פלסטיק"
    negative_keywords_he: list[str]   # "פינוי אשפה", "איסוף אשפה" (services, not goods)
    product_specs: list[ItemSpecRef]  # link to catalog items → size, micron, material, standard
    regions: list[str]                # delivery areas
    publishers_watch: list[str]       # specific municipalities/hospitals to always surface
    years_in_business: int
    annual_turnover_band: TurnoverBand   # for threshold-condition checks (band, not the figure)
    employees_band: EmployeesBand
    held_documents: list[HeldDocument]   # ISO 9001 (valid_until), ת״י 944, ניהול ספרים, …  ← synced from public_document
    max_guarantee_ils: Decimal        # the bank line available for bid guarantees
    min_contract_ils: Decimal         # below this, not worth the preparation cost
    max_share_of_turnover_pct: int = 50
    supplier_registries: list[Registry]  # which municipal supplier lists the business is registered in
```

`held_documents` syncs from the tender-kit table so an expired certificate automatically becomes a *missing document* on every match report.

---

## 3. Sources

Three tiers, in order of trust. Each source is an adapter implementing `fetch_new() -> list[RawNotice]` and `fetch_updates(tracked) -> list[RawUpdate]`.

| Tier | Source | Access | Adapter notes |
| --- | --- | --- | --- |
| 1 — official data | **data.gov.il** (CKAN): the government procurement tenders and exemptions datasets | `package_search` to locate, `datastore_search` with `q`/`filters`/`sort`; no key | Primary feed for state tenders, exemption notices and sole-supplier intentions. Resource IDs and refresh cadence are unverified (research §10.4) — the adapter discovers them by `package_search` at startup and alerts if they change. |
| 1 — official sites | Publisher websites: Tel Aviv (`DocLib4` tenders, `Documents` postponements/clarifications, `Transparency/DocLib3` protocols), and 10–20 municipalities / hospitals the business sells to | HTTP fetch of listing pages, new-file detection by URL + SHA-256 | One adapter class per site, configured by selectors in YAML; a broken adapter raises `tender.source_unreachable` and shows on the sources page. |
| 1 — official | **mr.gov.il** | Blocks simple automation (research §9.2) | **Not crawled.** Linked to from every state tender for the human to open. The data.gov.il dataset covers the same publications. |
| 2 — permitted email | A dedicated mailbox receiving alerts from a commercial service (מכרזי ישראל / OptiMatch / יפעת) the business subscribes to | IMAP | Parsed for title, publisher, link, deadline. Terms of service checked before enabling; content is used only for the business's own tracking. |
| 3 — manual | Owner pastes a link or uploads a PDF | UI | Enters the same pipeline from the enrich step. |

Politeness and limits, enforced in code: one request per second per host, `If-None-Match`/`If-Modified-Since`, 24 h minimum between full listing crawls per source, daily budget of requests per host, honours `robots.txt`, identifies itself with a stable `User-Agent` naming the business, never follows a CAPTCHA or login wall. A source that returns `403`/`429` is paused for 24 h and surfaced to the admin.

---

## 4. Pipeline

```
 collect ──► normalise/dedupe ──► enrich (fetch docs, extract) ──► match & score ──► notify
                                                                                       │
          ┌────────────────────────── track loop (daily; 2×/day in final week) ◄──────┘
          │   re-fetch listing + tracked tender pages → new file? (hash) → extract clarification
          │   → diff facts (deadline, guarantee validity, conditions) → update + alert → reminders recomputed
          └──────────────────────────────────────────────────────────────────────────────────────
```

### 4.1 Collect

Scheduler runs each adapter daily (06:00) and writes `RawNotice` rows: source, source_id, url, title, publisher, published_at, procedure_type guess, raw payload, content hash.

### 4.2 Normalise and de-duplicate

- Canonical key: `(publisher_normalised, tender_number)` when a number is parseable (`134/2026`, `4000619902`); otherwise a fuzzy key on `(publisher, title trigram ≥ 0.85, published_at ± 3 d)`.
- One `tender` row per real tender; `tender_source` rows keep every place it was seen. The mr.gov.il publication number is stored as the primary key for state tenders when present (research: same format as the bid-object id in the submission gateway).

### 4.3 Enrich

1. Fetch the tender's documents (booklet, forms, clarifications) → `tender_file` with hash, page count, extracted text (pdfplumber; OCR fallback via Tesseract `heb+eng` for scanned PDFs; the OCR flag lowers downstream confidence).
2. `TenderClassifier` (cheap model) on title + first pages: relevance 0–100 against `keywords_he` / `negative_keywords_he`. Below 20 → stored as `ignored` (still searchable), no extraction cost.
3. `TenderExtractor` (strong model) on the **whole booklet in one call**, producing `TenderFacts`. A tender booklet is one legal instrument whose meaning spans pages: the invitation on page 5 says *"מועד אחרון להגשה: כפי שמפורט בטבלת המועדים בסעיף 2.4"* (page 9); the threshold conditions on page 8 defer to appendix A on page 41; clarification file 2 amends section 6.2. Page-by-page chunking either misses the cross-reference or extracts a superseded clause. So:
   - Text is assembled with explicit boundary markers (`--- [FILE: booklet.pdf | PAGE 7] ---`) so the model can cite pages, then the booklet **plus every clarification and postponement file in chronological order** is sent as one context. A 60-page Hebrew booklet is roughly 25–35k tokens; the single-call path is used whenever the total is ≤ 100k tokens.
   - Above that (omnibus multi-lot tenders of 150+ pages), the extractor first builds a **document map** from the table of contents and section headings, then extracts per *section* with the map and the invitation pages always in context — never by arbitrary page windows.
   - Clarification files are passed with the instruction that they supersede the booklet; the model must cite the clarification page for any superseded value.

```python
class SourcedValue[T](BaseModel):
    value: T
    quote: str            # verbatim text the value came from
    file_id: UUID
    page: int
    confidence: float
    verified_by: UUID | None = None   # set only by a human in the UI
    verified_at: datetime | None = None

class TenderFacts(BaseModel):
    procedure_type: SourcedValue[ProcedureType]      # פומבי / דו-שלבי / מסגרת / זוטא / פטור / כוונה לספק יחיד
    clarification_deadline: SourcedValue[datetime] | None
    submission_deadline: SourcedValue[datetime]
    bidders_conference: SourcedValue[Conference] | None   # datetime, mandatory: bool
    document_fee_ils: SourcedValue[Decimal] | None
    bid_guarantee: SourcedValue[Guarantee] | None         # amount, valid_until, exact wording required
    performance_guarantee_pct: SourcedValue[Decimal] | None
    contract_term: SourcedValue[Term] | None              # base months, options
    expansion_right_pct: SourcedValue[Decimal] | None     # "עד 50%"
    minimum_commitment_pct: SourcedValue[Decimal] | None  # share of the estimated scope the buyer commits to; 0 is common and dangerous
    indexation_mechanism: SourcedValue[str] | None        # הצמדה: מדד / מחיר חומר גלם / none
    dedicated_emergency_stock_required: SourcedValue[bool] | None   # מלאי חירום ייעודי
    samples: SourcedValue[SampleRequirement] | None       # physical rolls per item, deadline, delivery location, lab report required (מכון התקנים)
    retention_pct: SourcedValue[Decimal] | None           # עיכבון
    payment_terms: SourcedValue[str] | None
    price_floor_rule: SourcedValue[str] | None            # e.g. disqualify > 25% below max
    scoring: SourcedValue[Scoring] | None                 # price %, quality %
    threshold_conditions: list[SourcedValue[ThresholdCondition]]   # kind: years / turnover / experience / standard / registry / licence; text; numeric
    required_documents: list[SourcedValue[str]]
    lots: list[SourcedValue[Lot]]                         # סלים / אזורים / פרקים; multi-winner / split rights
    line_items: list[SourcedValue[LineItem]]              # description, size, micron, material, units, est. annual qty
    submission_channel: SourcedValue[str]                 # physical box / digital gateway; file limits
    allows_subcontractors: SourcedValue[bool] | None
    allows_joint_bid: SourcedValue[bool] | None
    local_preference: SourcedValue[bool] | None           # העדפת תוצרת הארץ
```

Every field carries its quote and page; the UI always shows the quote next to the value. Fields with `confidence < 0.6` render as *"לא בטוח — בדוק במסמך"*.

4. **Deterministic quote verification — before anything is saved.** For every `SourcedValue` the extractor returns, plain Python checks that `quote` actually occurs in the extracted text of `tender_file.pages[page]` (whitespace-normalised; fuzzy ratio ≥ 0.85 to tolerate OCR noise and hyphenation). A quote that is not found on the cited page — the model paraphrased, hallucinated, or cited the wrong page — has its `confidence` forced to `0.3` and gets the flag `quote_unverified`, rendered in the UI as *"ציטוט לא אומת בדף המצוין — בדוק ידנית"*; such fields can never drive a reminder. This turns provenance from a prompt instruction into a guarantee the code enforces, and it is the single most valuable check in the pipeline.

4. **Authenticity check** (deterministic, before any AI): source domain ends with `gov.il` / `muni.il` or is in the publisher allow-list; the tender appears on an official source (not only in an email); any payment instruction in the text names the publisher itself; no urgency language typical of fraud. Fails → `authenticity: suspect` banner with the research's 5-minute checklist and a *"דווח למוקד 119"* link. Suspect tenders never generate reminders.

### 4.4 Match and score

Two layers, in this order:

1. **Deterministic checks** (code, no model), each producing a `Finding { severity: blocking|warning|info, code, message_he, source }`:
   - threshold conditions vs profile bands (years, turnover band, employees), held documents (with validity on submission date), registries;
   - `bid_guarantee.amount ≤ max_guarantee_ils`;
   - estimated contract value vs `min_contract_ils` and vs `max_share_of_turnover_pct`;
   - a mandatory bidders' conference already passed → blocking;
   - **physical samples required** (`samples`) with a deadline at or before submission → a `samples_prep` reminder at −7 days and a checklist item naming the quantity, item and delivery address; a samples deadline already passed → blocking. Refuse-bag tenders almost universally require physical rolls at the tender box, sometimes with a Standards Institute test report (micron, dart impact, tensile), and a missed samples deadline is an automatic disqualification;
   - **zero-commitment framework**: `procedure_type = framework` and (`minimum_commitment_pct` is 0 or missing) and a bid guarantee or `dedicated_emergency_stock_required` → warning *"מסגרת ללא התחייבות להיקף + ערבות/מלאי ייעודי — סיכון מימוני"*, surfaced on the go/no-go card;
   - **no indexation on a long contract**: `contract_term` with options > 12 months and `indexation_mechanism` null or "ללא הצמדה" → warning naming the exposure (polyethylene resin prices move with oil and FX);
   - submission deadline passed or < 3 business days → blocking / warning;
   - guarantee validity shorter than the (postponed) deadline requires → warning;
   - **spec match**: each `line_item` matched to catalog items by size/micron/material (`±2 micron` tolerance flagged, standard ת״י 944 required vs held); unmatched items listed;
   - **availability**: for each matched line, `GET /items/{id}/availability` and the computed monthly demand → *"זמין 80 קר׳; המכרז דורש ~150 קר׳/חודש — נדרש הזמנה מספק"* (the research's natural link between the agent and the stock layer);
   - **go/no-go questions** from research §5.2 rendered as a checklist with the automatic answers pre-filled where derivable.
2. `TenderMatcher` (model) turns facts + findings into the narrative `MatchReport`: fit score 0–100 with the reasons, the blocking conditions in plain Hebrew, missing documents, and notes for the go/no-go card. The model cannot override a blocking finding; it can only explain.

Score bands: ≥ 70 מתאים · 40–69 לבדיקה · < 40 כנראה לא · blocking → "חסום: <reason>" regardless of score.

### 4.5 Notify

Events on the outbox: `tender.new_relevant` (score ≥ 40 or publisher in watch list), `tender.suspect`, `tender.changed` (from the track loop), `tender.deadline_soon`. Consumers: the app's notification drawer, SSE, daily digest email at 08:00 (one email, grouped), and push (phase 2).

---

## 5. Data model (adds to `03 §4`)

| Table | Key columns |
| --- | --- |
| `tender_source_config` | kind (`ckan|site|imap|manual`), name, config JSONB (selectors, dataset ids, mailbox), enabled, last_run_at, last_status, paused_until |
| `raw_notice` | source_config_id, source_id, url, title, publisher_raw, published_at, hash, payload JSONB, tender_id (after dedupe) |
| `tender` | canonical_key, publisher_id, number, title, procedure_type, category_tags[], status (`new|ignored|reviewing|tracking|preparing|submitted|won|lost|cancelled|expired`), relevance_score, fit_score, decision (`none|go|no_go`), decision_by/at, decision_note, authenticity (`ok|suspect|verified`), facts JSONB (`TenderFacts`), findings JSONB, match_report JSONB, extractor_version, owner_user_id |
| `publisher` | name_normalised, kind (`state|corporation|municipality|hospital|university|other`), domains[], supplier_registry_registered: bool, notes |
| `tender_file` | tender_id, kind (`booklet|form|clarification|postponement|protocol|other`), url, storage_key, sha256, pages, text_extracted, ocr_used, fetched_at, first_seen_at |
| `tender_event` | tender_id, kind (`created|file_added|deadline_changed|condition_changed|clarification|status_changed|verified|note`), diff JSONB, at, by (user or `agent`) — the tender's timeline |
| `tender_reminder` | tender_id, kind (`clarification|go_no_go|guarantee|samples_prep|submit_early|conference`), due_at, basis (`verified|extracted`), sent_at, dismissed_by |
| `tender_checklist_item` | tender_id, text, source (`required_documents|go_no_go|manual`), done, done_by, file_id |
| `tender_intel` | kind (`exemption|sole_supplier_intent|protocol|award`), publisher_id, supplier_name, scope_ils, period_end, url, notes — the "hidden market" layer (research §3.2–3.3) |
| `ai_call` | shared with `03 §8`. All agents in this document run in `ai-service` (`03 §8`); collection, de-duplication, text extraction/OCR, quote verification, deterministic findings and reminders run in the backend worker. |

Reminders are computed from **verified** dates when present, otherwise from extracted dates but labelled *"על בסיס חילוץ אוטומטי — אמת במסמך"*; the research is explicit that one wrong extracted date can cost a whole tender.

---

## 6. Agent UI (inside the owner app)

Routes under `/tenders`. Terminology: מכרז, תנאי סף, ערבות, הבהרות, go/no-go is rendered as **החלטה: ניגשים / לא ניגשים**.

### 6.1 Inbox `/tenders`

```
מכרזים                                              [+ הוסף קישור / PDF]   [הגדרות]
[חדשים 7] [במעקב 3] [בהכנה 1] [הוגשו 2] [הכול]        סינון: מפרסם ▾  סוג ▾  ציון ▾  מועד ▾

┌────┬──────────────────────────────────────────┬─────────────┬──────────┬───────────┬────────────┐
│ציון│ מכרז                                      │ מפרסם       │ הגשה     │ הבהרות    │ מצב        │
├────┼──────────────────────────────────────────┼─────────────┼──────────┼───────────┼────────────┤
│ 86 │ 134/2026 אספקת שקיות אשפה וחומרי ניקיון    │ עיריית ת״א  │ 24.11 ⚠︎ │ 10.11     │ חדש        │
│ 71 │ 12/2026 שקיות לצואת כלבים לגינות ציבוריות  │ עיריית חולון│ 2.12     │ 18.11     │ במעקב      │
│ 55 │ מסגרת לחומרי ניקיון — סל 3: שקיות          │ בי״ח וולפסון│ 15.12    │ —         │ חדש        │
│ —  │ חסום: דורש ISO 14001                       │ מועצה אזורית│ 9.12     │ 20.11     │ חדש        │
│ ⚠︎ │ חשד: פורסם רק במייל, דומיין לא רשמי         │ "משרד …"    │ מחר      │ —         │ לבדיקה     │
└────┴──────────────────────────────────────────┴─────────────┴──────────┴───────────┴────────────┘

מודיעין (3 חדשים)   פטור: עיריית רמת גן — ספק שקיות נוכחי, התקשרות מסתיימת 31.3.2027   [פתח]
```

- Sorted by fit score, blocking last, suspect flagged on top of their row with the warning stamp.
- Deadline cell turns `signal` ≤ 14 days, `danger` ≤ 7; a postponed deadline shows the previous date struck through.
- Row actions on hover/focus: עקוב, התעלם, פתח במקור.
- The **מודיעין** strip surfaces exemption notices, sole-supplier intents and awards relevant to the keywords — where more than half the public spend lives, per the research.

### 6.2 Tender page `/tenders/[id]`

Three-column on desktop (facts · documents · decision), stacked on mobile.

```
134/2026 · עיריית תל אביב-יפו · אספקת שקיות אשפה וחומרי ניקיון                    [עקוב ✓] [במקור ↗]
ציון התאמה 86  ·  מכרז פומבי  ·  מקור: data.gov.il + tel-aviv.gov.il  ·  אומת: מועד הגשה (אורית, 6.11)

┌─ מועדים ─────────────────────┐ ┌─ מסמכים (4) ─────────────────┐ ┌─ החלטה ─────────────────────┐
│ שאלות הבהרה  10.11 14:00  ✓ │ │ חוברת המכרז        PDF 48 עמ׳ │ │ ○ ניגשים  ○ לא ניגשים       │
│   "…עד יום ב׳ 10.11.2026 בשעה │ │ נספח ב׳ — הצעת מחיר  DOCX   │ │ הערה: ______________        │
│    14:00" (עמ׳ 3)            │ │ הבהרה 1 (6.11)  ● חדש        │ │                              │
│ כנס מציעים   —  (רשות)       │ │ דחיית מועד 1 (6.11) ● חדש    │ │ רשימת go/no-go               │
│ הגשה  24.11 12:00 (היה 17.11)│ │                              │ │ ☑ עומדים בכל תנאי הסף בעצמנו │
│   ✓ אומת                      │ │ [הורד הכול]                  │ │ ☑ יש מסמכים לכל תנאי        │
│ תוקף ערבות  28.2.2027  ⚠︎     │ └──────────────────────────────┘ │ ☐ היקף ≤ 50% מהמחזור  (?)    │
│   לא השתנה עם הדחייה          │                                  │ ☑ ערבות 20,000 ₪ ≤ קו אשראי  │
└──────────────────────────────┘                                  │ ☐ רווחי גם בהיקף מינימלי      │
                                                                   │ ☐ מבינים את מבנה הניקוד       │
┌─ תנאי סף (5) ─────────────────────────────────────────────────┐ │ [שמור החלטה]                 │
│ ✓ ותק 3 שנים בתחום                "…ניסיון של 3 שנים לפחות…" ע׳ 7│ └──────────────────────────────┘
│ ✓ ISO 9001:2015 בתוקף              בתוקף עד 14.6.2027             │
│ ⚠︎ מחזור ≥ 1.5 מ׳ ₪ בכל אחת מ-3 שנים  "…" ע׳ 7   — מעל התקרה בחוק ללא הנמקה? [שאל בהבהרות]│
│ ✓ אישור ניהול ספרים                                              │
│ ✗ ת״י 944 — לא נמצא בערכת המכרז     [העלה תעודה]                 │
└──────────────────────────────────────────────────────────────────┘

┌─ מפרט מול קטלוג ─────────────────────────────────────────────────────────────────┐
│ שורה במכרז                      │ מוצר תואם           │ זמין   │ דרוש/חודש │ הערה │
│ שקית 75/90 ס״מ, 25 יח׳, ≥28 מיק׳ │ 75×90 · 28 · LD ✓   │ 80 קר׳ │ ~150 קר׳  │ הזמן מספק │
│ שקית 90/110, ≥35 מיק׳            │ 90×110 · 35 · HD ✓  │ 32 קר׳ │ ~40 קר׳   │          │
│ שקית 60/80 שחור                  │ — אין מוצר תואם     │        │           │ [בקש הצעה מספק] │
└───────────────────────────────────────────────────────────────────────────────────┘

┌─ תנאים מסחריים ──────────────────────────────────────────────────────────────────┐
│ דוגמאות: 2 גלילים מכל פריט עד 20.11 12:00 למחסן העירייה ⚠︎ · דוח מכון התקנים: נדרש      │
│ התחייבות מינימלית: 0 % ⚠︎ · מלאי חירום ייעודי: 10 % מההיקף השנתי ⚠︎                      │
│ היקף: שנה + 3 אופציות · הרחבה עד 50 % · עיכבון 5 % · תשלום שוטף+45 · ללא הצמדה ⚠︎ │
│ סלים: 3 — אפשר להגיש לסל אחד ✓ · זוכים מרובים: "עד 3" · זכות פיצול: כן           │
└───────────────────────────────────────────────────────────────────────────────────┘

┌─ מסמכים להגשה (9) ─────────────┐  ┌─ ציר זמן ───────────────────────────────────┐
│ ☑ אישור ניהול ספרים   (מהערכה) │  │ 6.11 הדחייה 1: הגשה 17.11 → 24.11 (agent)   │
│ ☑ ISO 9001            (מהערכה) │  │ 6.11 הבהרה 1: שינוי בתנאי סף מחזור (agent)   │
│ ☐ ערבות בנקאית 20,000 ₪        │  │ 6.11 אימות מועד הגשה (אורית)                │
│ ☐ תצהיר אי-תיאום (נוסח במכרז)  │  │ 3.11 נמצא ב-data.gov.il (agent)             │
│ ☐ … [הוסף]                     │  └──────────────────────────────────────────────┘
└────────────────────────────────┘
```

Behaviours:

- **Verify** control on every date/amount/condition: clicking the ✓ records the user as verifier; reminders switch to `basis: verified`. Clicking the quote opens the PDF at that page in a side panel.
- **Postponement** shows old → new date, and the explicit note from research §2.4: *"תוקף הערבות לא השתנה — בדוק מול הבנק"* when the guarantee validity is now within 30 days of the new deadline.
- Threshold conditions above the statutory ceilings (years > 5, turnover > 2× annual scope, experience > 1 identical job) are flagged with *"מעל התקרה בחוק ללא הנמקה?"* and a one-click *"נסח שאלת הבהרה"* that drafts the question with the legal basis (section 2א) for the owner to send — the research's recommended lever.
- **Decision** is a form; saving records who/when/why and moves status to `preparing` or `no_go`. The decision is required before the submission reminder fires.
- **Checklist** is seeded from `required_documents`, with held documents auto-ticked and linked; the rest are tasks with file upload.
- **Timeline** is the `tender_event` log; agent and human entries are visually distinct.

### 6.3 Calendar `/tenders/calendar`

Month view of all reminders and deadlines for tracked tenders, colour by kind, click → tender. Exports an `.ics` feed per user so the owners see deadlines in their phone calendars.

### 6.4 Sources and health `/tenders/settings`

Each source with enabled toggle, last run, last status, items found in the last 7 days, and the pause reason if any. Adding a publisher site adapter is a form (base URL, listing URLs, file-type filters). The business profile (§2) is edited here, and a *"בדוק התאמה מחדש"* button re-runs matching on open tenders after a profile change.

---

## 7. Scheduling and the tracking loop

| Job | Cadence | Notes |
| --- | --- | --- |
| `tenders.collect` | daily 06:00 | All enabled adapters; staggered per host |
| `tenders.enrich` | queue | After collect; respects AI budget; OCR fallback |
| `tenders.match` | queue, and on profile change | Deterministic layer always runs; model layer only if relevance ≥ 20 |
| `tenders.track` | daily 07:00; **2×/day (07:00, 15:00) for tenders with submission ≤ 7 days** | Re-fetch tracked tender pages and known file URLs; new hash → `tender_file` + `ClarificationSummariser` → **atomic fact patches** (below) → `tender_event` + `tender.changed` |
| `tenders.remind` | hourly | Fires due reminders: clarification deadline −2 d; go/no-go at −14 d; guarantee at −7 d; samples −7 d; early submission at −2 d; mandatory conference −1 d. Each is sent once, to the tender owner, with the quote and the verification state |
| `tenders.intel` | daily | Exemption notices and sole-supplier intents matching keywords; contract end dates become `tender_intel` with a reminder 60 days before |
| `tenders.expire` | daily | Tenders past deadline without a submission → `expired`; keeps files for price-intelligence (protocols) |

**How a clarification changes the facts without destroying human work.** `ClarificationSummariser` never re-extracts the whole `TenderFacts`; it returns `list[FactPatch]`:

```python
class FactPatch(BaseModel):
    field_path: str                 # "submission_deadline" or "threshold_conditions[2].numeric"
    old_value: Any | None
    new_sourced_value: SourcedValue # with its own quote + page in the clarification file
    change_summary_he: str
```

The service applies each patch to exactly that `field_path`, clears `verified_by` **only on patched fields**, runs the deterministic quote check on each new value, records the exact before/after in `tender_event.diff`, and leaves every untouched field — and its human verification — as it was. A patch to a deadline re-plans the reminders that depend on it and emits `tender.changed`. The UI shows patched fields with a *"עודכן בהבהרה 2 — אמת מחדש"* chip until re-verified.

Failure handling: a failed adapter never blocks others; AI failures leave the tender at `enriched: false` with a retry; the reminder job depends only on Postgres and runs even if every model call is down.

---

## 8. Quality bar for extraction

- **Golden set**: 30 real tender booklets (Tel Aviv, Arad, Yavne, Ashkelon and others cited in the research) annotated by hand for every `TenderFacts` field, including at least 10 with clarification files that change a deadline or a threshold condition. CI gate: date fields ≥ 98 % exact; amounts ≥ 95 %; threshold conditions ≥ 90 % recall; **quote-verification pass rate ≥ 97 %** (a quote that fails the deterministic check counts as an extraction failure even when the value is right); clarification patches must touch only the fields the annotator marked as changed; any regression blocks a prompt change.
- **Per-field confidence calibration** reviewed monthly: if fields marked ≥ 0.9 are wrong more than 3 % of the time, the threshold for *"בדוק במסמך"* rises.
- **Human feedback loop**: every verify/correct action in the UI writes `(field, extracted, corrected)` to the eval set candidates; Itay reviews and promotes them.
- **Explainability**: nothing is shown without its quote and page. If the extractor cannot find a quote, the field is empty — never guessed.

---

## 9. Legal and ethical guardrails baked in

- Only official sources and a mailbox the business owns; no scraping of commercial services' sites; no circumvention of blocks.
- The agent never drafts anything addressed to a competitor and includes, on the tender page, the research's warning: *"פנייה ממתחרה בנוגע למכרז — לסרב ולתעד"*, because coordination is a criminal offence.
- Not legal advice: the tender page footer states that statutory amounts (e.g. מכרז זוטא bands, which are CPI-linked and updated monthly) must be checked against the current text on Nevo or with a lawyer before a material submission.
- Submission remains manual by design: government identification, authorised signatures and sworn affidavits are human acts.

---

## 10. Phasing

1. **Phase 1 — find and extract**: CKAN adapter, 3 municipal site adapters, manual upload; classify, extract, deterministic match; inbox and tender page; email digest.
2. **Phase 2 — track and remind**: tracking loop, postponement/clarification diffs, reminders, calendar, availability link to the ledger.
3. **Phase 3 — intel and scale**: exemptions / sole-supplier / awards intelligence, IMAP ingestion from a commercial subscription, clarification-question drafting, price intelligence from protocols.

---

## Open questions

1. **Which publishers matter most** — the 10–20 municipalities and hospitals the business already sells to, to prioritise site adapters.
2. **Is the business registered in any municipal supplier lists** today? (It is the only way to receive מכרז זוטא invitations; the agent can track registration expiry.)
3. **Will the business subscribe to a commercial alert service** (99–300 ₪/month)? If yes, the IMAP tier moves to phase 1.
4. **Bank guarantee line** — the `max_guarantee_ils` value drives a blocking check; who sets it?
5. **data.gov.il dataset/resource IDs** must be confirmed before building the adapter (flagged as unverified in the research).

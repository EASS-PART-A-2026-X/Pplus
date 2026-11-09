# Pplus — use cases and specification coverage

**Date:** 2026-11-07 · **Traced against:** `backend-requirements.md` (SRS v1.1), `docs/design/00–04` (v2.2), `ex1-backend-spec.md`.

106 use cases: **79 fully specified**, **3 partly specified**, **0 not specified**, **24 deferred**. Focus: public API + storage management; the tender agent is a future phase. A use case is *fully specified* when it has a requirement, an API endpoint and a screen.

Diagram notation: plain ellipse = fully specified; amber dashed = partly specified; red bold = not specified; grey dotted = deferred. Admin inherits every Owner use case (generalization arrow).

## Changes on 7 Nov (v2.2)

- **Tender agent moved to a future phase** (Scope) — Focus is the public API for the landing site and the storage-management system. The tender pipeline stays designed; its owner-facing API is the first thing to write when it resumes. Use cases: T01, T04, T06, T07.
- **EX1 slice aligned** (R1) — Adjustment reasons are now a tenant-editable list, /moves filters by user and document type, items support exact barcode lookup, and 03 §6 lists the category, unit, customer and supplier CRUD. Use cases: I12, I15, C17, C08, S13.
- **Account recovery and user management** (R2) — Recovery codes at TOTP enrolment, an admin reset link, user list/role/deactivate, session revoke and invitation endpoints. Magic-link sign-in is out of v1. Use cases: A05, A04, A02, A03, A06.
- **Order lifecycles and the item–supplier link** (R2) — Purchase orders and sales orders now have state machines and commands; receipts and shipments prefill from them; shortfalls become PO drafts per preferred supplier. Use cases: I03, I04, S10, S11, S12, C09.
- **Public lead contract** (R2) — Units in the public catalog, sample address and fulfilment, intent signals, lead settings, a static organisation list. The public status lookup is out of v1. Use cases: P05, P07, P12, P13, P14, S15, S16.
- **Operator surfaces** (R2–R3) — Today queue, global search, stored notifications, failed-job retry, bulk edit, CSV export, import screen, attachments after posting, recount, customers screen. Use cases: O09, O10, O11, O13, C11, C12, C13, I11, I14, S14.

## Public site

What an anonymous procurement buyer can do on the landing site, served by /api/v1/public/*.

![Public site use case diagram](use-cases/public.svg)

13 specified · 0 partly · 0 not specified

| ID | Use case | Actors | Requirements | API | Screen | Rel | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P01 | Browse and filter catalog | Buyer | FR-PUB-01 | `GET /public/catalog` | 01 §5.1 | R2 | Fully specified |
| P02 | Compare up to 4 products | Buyer | FR-PUB-01 | `client-side, from catalog` | 01 §5.1 | R2 | Fully specified |
| P03 | View a product page | Buyer | FR-PUB-02 | `GET /public/products/{slug}` | 01 §5.2 | R2 | Fully specified |
| P04 | Download spec sheet PDF | Buyer, Worker | FR-PUB-03 | `GET /public/products/{slug}/spec.pdf` | 01 §5.2 | R3 | Fully specified |
| P05 | Build quote basket in any unit | Buyer | FR-PUB-01 | `GET /public/catalog (items carry units[])` | 01 §6.1 | R2 | Fully specified |
| P06 | Submit a quote request (RFQ) | Buyer, Worker, Turnstile | FR-LEA-01..03 | `POST /public/leads` | 01 §6.2 | R2 | Fully specified |
| P07 | Request free samples | Buyer, Worker | FR-LEA-01/12 | `POST /public/leads (kind=sample, delivery_address)` | 01 §8 | R2 | Fully specified |
| P08 | Send a contact message | Buyer, Worker | FR-LEA-01 | `POST /public/leads (kind=contact)` | 01 §8 | R2 | Fully specified |
| P09 | Download tender-kit documents | Buyer, Worker | FR-PUB-04/05 | `GET /public/documents, …/{id}/download, /public/documents.zip` | 01 §7 | R2–R3 | Fully specified |
| P10 | See facts, hours and response promise | Buyer | FR-PUB-06/07, FR-TEN-08 | `GET /public/facts, GET /public/site-content` | 01 §2, §4.5 | R2–R3 | Fully specified |
| P11 | Estimate consumption with calculator | Buyer | FR-PUB-07 | `site-content calculator table` | 01 §8 | R2 | Fully specified |
| P12 | Pick organisation from suggestions | Buyer | 01 §6.2 (frontend data) | `none needed: static list in the landing app` | 01 §6.2 | R2 | Fully specified |
| P13 | Check the status of my request | Buyer | FR-LEA-07 | — | — | R2 | Deferred |
| P14 | Share intent signals with the request | Buyer | FR-LEA-10 | `POST /public/leads (intent_signals)` | 01 §7, 02 §9 | R2 | Fully specified |

**Findings**

- **P13 Check the status of my request** (deferred): Descoped from v1: the reference travels on the confirmation page and in the auto-reply (FR-LEA-07). *Fix:* 

## Catalog and items

Maintaining the single product record that the warehouse, the site and the tender matcher all read.

![Catalog and items use case diagram](use-cases/catalog.svg)

16 specified · 0 partly · 0 not specified

| ID | Use case | Actors | Requirements | API | Screen | Rel | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C01 | Search items by name, SKU, spec | Owner | FR-CAT-08 | `GET /items?q=` | 02 §6.1 | R1 | Fully specified |
| C02 | Create item with unit hierarchy | Owner | FR-CAT-02..05 | `POST /items` | 02 §6.2 | R1 | Fully specified |
| C03 | Edit item and specification | Owner | FR-CAT-02/03 | `PATCH /items/{id}` | 02 §6.2 | R1 | Fully specified |
| C04 | Edit unit hierarchy | Owner | FR-CAT-04..07 | `GET/PUT /items/{id}/units` | 02 §6.2 | R1 | Fully specified |
| C05 | Deactivate or delete an item | Owner | FR-CAT-09 | `PATCH, DELETE /items/{id}` | 02 §6 | R1 | Fully specified |
| C06 | Publish or unpublish on the site | Owner, Worker | FR-CAT-10, FR-PUB-08 | `POST /items/{id}/publish, /unpublish` | 02 §6.2 | R1–R3 | Fully specified |
| C07 | Manage photos and price tiers | Owner | FR-CAT-11, FR-FIL-01 | `PATCH /items/{id}, POST /files` | 02 §6.2 | R2 | Fully specified |
| C08 | Manage categories and units | Owner | FR-CAT-01 | `/categories, /uoms (03 §6, EX1 spec §6.3)` | 02 §11 | R1 | Fully specified |
| C09 | Link an item to its suppliers | Owner | FR-CAT-14 | `GET/PUT /items/{id}/suppliers` | 02 §6.2, §7.7 | R2 | Fully specified |
| C10 | Set reorder point and policy | Owner, Worker | FR-LED-11/12 | `PATCH /items/{id}` | 02 §6.2 | R1–R3 | Fully specified |
| C11 | Bulk-edit items | Owner | FR-CAT-15 | `POST /items/bulk` | 02 §6.1 | R2 | Fully specified |
| C12 | Import items from CSV | Owner | FR-CAT-12 | `POST /items/import` | 02 §6.1 | R2 | Fully specified |
| C13 | Export items, moves, documents | Owner | FR-CAT-16 | `GET /items.csv, /moves.csv, /documents.csv` | 02 §6.1, §8, §11 | R2 | Fully specified |
| C14 | See stock and explain a number | Owner | FR-LED-08/09 | `GET /items/{id}/availability, /explain` | 02 §5 | R1 | Fully specified |
| C15 | View item change history | Owner | FR-AUD-02 | `GET /audit?entity=item` | 02 §6.2 | R1 | Fully specified |
| C16 | Pin items to Today | Owner | — | — | 02 §4 | R2 | Deferred |
| C17 | Scan a barcode to open an item | Owner | FR-CAT-08 | `GET /items?barcode= (exact)` | 02 §10 | R2 | Fully specified |

**Findings**

- **C16 Pin items to Today** (deferred): Descoped from v1: Today shows the top 10 items by movement; per-user pinning comes later (02 §4). *Fix:* 

## Inventory operations

Every stock change: receiving, shipping, adjusting and counting, all posted through the ledger.

![Inventory operations use case diagram](use-cases/inventory.svg)

17 specified · 0 partly · 0 not specified

| ID | Use case | Actors | Requirements | API | Screen | Rel | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| I01 | Receive goods manually | Owner | FR-DOC-01..06 | `POST /receipts` | 02 §7.1 | R1 | Fully specified |
| I02 | Receive from a delivery-note photo | Owner, AI service, Worker | FR-DOC-14, FR-AI-02..05 | `POST /receipts/from-photo, GET /jobs/{id}, SSE` | 02 §7.1 | R3 | Fully specified |
| I03 | Receive against a purchase order | Owner | FR-DOC-12/15 | `POST /purchase-orders, …/send, …/close, POST /receipts {purchase_order_id}` | 02 §7.1, §4 | R2 | Fully specified |
| I04 | Confirm a large quantity deviation | Owner | FR-DOC-15 | `line.deviation_acknowledged + post guard` | 02 §7.1 | R2 | Fully specified |
| I05 | Edit a draft, match unmatched lines | Owner | FR-DOC-03 | `PATCH /documents/{id}` | 02 §7 | R1 | Fully specified |
| I06 | Approve a document | Owner | FR-DOC-07 | `POST /documents/{id}/approve` | 02 §7 | R1 | Fully specified |
| I07 | Post a document to the ledger | Owner | FR-LED-01..07 | `POST /documents/{id}/post` | 02 §7 | R1 | Fully specified |
| I08 | Reverse a posted document | Owner | FR-DOC-08 | `POST /documents/{id}/reverse` | 02 §7 | R1 | Fully specified |
| I09 | Ship goods to a customer | Owner | FR-DOC-01, FR-ORD-05 | `POST /shipments, …/post` | 02 §7.3, §4 | R1 | Fully specified |
| I10 | Print a packing slip | Owner, Worker | FR-FIL-04 | `GET /shipments/{id}/packing-slip.pdf` | 02 §7.3 | R3 | Fully specified |
| I11 | Attach the signed delivery copy | Owner | FR-DOC-13 | `POST /documents/{id}/attachments` | 02 §7.3 | R2 | Fully specified |
| I12 | Adjust stock with a reason | Owner | FR-DOC-05 | `POST /adjustments, /adjustment-reasons` | 02 §7.4, §5 | R1 | Fully specified |
| I13 | Count stock (multi-unit, blind) | Owner | FR-DOC-10/11 | `POST /counts, …/lines/{line}/count, …/post` | 02 §7.5 | R2 | Fully specified |
| I14 | Request a recount of a line | Owner | FR-DOC-10 | `POST /counts/{id}/lines/{line}/recount` | 02 §7.5 | R2 | Fully specified |
| I15 | Browse the moves ledger | Owner | FR-LED-02 | `GET /moves (+user_id, document_kind)` | 02 §8 | R1 | Fully specified |
| I16 | Run a balance check | Admin | FR-LED-10 | `POST /admin/ledger/rebuild, GET /admin/ledger/checks` | 02 §8 | R1 | Fully specified |
| I17 | Issue the official delivery note | Owner, Accounting provider | FR-ACC-01/02 | `POST /shipments/{id}/post → provider API` | 02 §7.3 | R4 | Fully specified |
| I18 | Transfer between locations | Owner | FR-LED-14 | — | — | R4 | Deferred |

**Findings**

- **I18 Transfer between locations** (deferred): Planned with the locations capability (R4). *Fix:* 

## Sales and customers

From a request on the site to a quote, a sales order with reservations, and a shipment.

![Sales and customers use case diagram](use-cases/sales.svg)

16 specified · 0 partly · 0 not specified

| ID | Use case | Actors | Requirements | API | Screen | Rel | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S01 | Work the leads inbox | Owner | FR-LEA-05/06 | `GET /leads, PATCH /leads/{id}` | 02 §9 | R2 | Fully specified |
| S02 | Log the first contact | Owner | FR-LEA-05 | `POST /leads/{id}/log-contact` | 02 §9 | R2 | Fully specified |
| S03 | Reply to a lead by email | Owner, Email (SMTP) | FR-LEA-11 | `POST /leads/{id}/reply` | 02 §9 | R2 | Fully specified |
| S04 | See AI triage on a lead | Owner, AI service | FR-LEA-08 | `worker job` | — | R3 | Deferred |
| S05 | Create a quote | Owner | FR-QUO-01/02, FR-PRT-06 | `POST /quotes` | 02 §7.6, §9 | R2 | Fully specified |
| S06 | Send a quote by email and WhatsApp | Owner, Worker, Email (SMTP) | FR-QUO-04 | `POST /quotes/{id}/send` | 02 §7.6 | R2–R3 | Fully specified |
| S07 | Accept or reject a quote | Owner | FR-QUO-03/05 | `POST /quotes/{id}/accept, /reject` | 02 §7.6 | R2 | Fully specified |
| S08 | Create and edit a sales order | Owner | FR-ORD-01/02/07 | `POST /sales-orders, PATCH /documents/{id}` | 02 §7.2 | R2 | Fully specified |
| S09 | Override a line's reservation | Owner | FR-ORD-04 | `POST …/reserve-now, …/release-to-scheduled` | 02 §7.2 | R2 | Fully specified |
| S10 | Cancel or close an order | Owner | FR-ORD-08 | `POST /sales-orders/{id}/confirm, /cancel, /close` | 02 §7.2 | R2 | Fully specified |
| S11 | Create a shipment from an order | Owner | FR-ORD-09 | `POST /shipments {sales_order_id}` | 02 §7.2 | R2 | Fully specified |
| S12 | Turn a shortfall into a purchase order | Owner | FR-ORD-10 | `POST /purchase-orders {from_items}` | 02 §7.2, §4 | R2 | Fully specified |
| S13 | Manage customers and suppliers | Owner | FR-PRT-01..04 | `/customers, /suppliers CRUD (03 §6)` | 02 §7.7 | R1 | Fully specified |
| S14 | Manage contract prices | Owner | FR-PRT-05/06 | `GET /customers/{id}/prices, PUT …/{item_id}` | 02 §7.7 | R2 | Fully specified |
| S15 | Dispatch requested samples | Owner | FR-LEA-12 | `POST /leads/{id}/send-samples` | 02 §9 | R2 | Fully specified |
| S16 | Configure rota and auto-reply | Owner | FR-LEA-13 | `GET/PUT /tenant/lead-settings` | 02 §11 | R2 | Fully specified |
| S17 | Expire quotes, resurface leads | Worker | FR-QUO-06 | `job quotes.expire` | 02 §7.6 | R3 | Fully specified |

**Findings**

- **S04 See AI triage on a lead** (deferred): Future phase (decided 2026-11-07). AI lead triage is not in EX3. *Fix:* 

## Tender agent (future)

Moved to a future phase on 7 Nov 2026. The pipeline is specified; the owner's actions on a tender still need an API before this is built.

![Tender agent (future) use case diagram](use-cases/tenders.svg)

0 specified · 0 partly · 0 not specified

| ID | Use case | Actors | Requirements | API | Screen | Rel | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T01 | Edit the tender business profile | Owner | FR-TND-01 | — | 04 §2, §6.4 | R3 | Deferred |
| T02 | Manage sources, see their health | Admin, Tender sources | FR-TND-02/03 | — | 04 §6.4 | R3 | Deferred |
| T03 | Add a tender by link or PDF | Owner, Worker | FR-TND-02 | — | 04 §6.1 | R3 | Deferred |
| T04 | Browse and filter the tender inbox | Owner | FR-TND-06 | — | 04 §6.1 | R3 | Deferred |
| T05 | Follow or ignore a tender | Owner | — | — | 04 §6.1 | R3 | Deferred |
| T06 | Review facts and verify fields | Owner | FR-TND-12 | — | 04 §6.2 | R3 | Deferred |
| T07 | Decide go / no-go | Owner | — | — | 04 §6.2 | R3 | Deferred |
| T08 | Work the submission checklist | Owner | — | — | 04 §6.2 | R3 | Deferred |
| T09 | Draft a clarification question | Owner, AI service | — | — | 04 §6.2 | R4 | Deferred |
| T10 | Ask a supplier to quote a missing line | Owner | — | — | 04 §6.2 | R4 | Deferred |
| T11 | View the deadline calendar / .ics | Owner | — | — | 04 §6.3 | R3 | Deferred |
| T12 | Re-run matching after a profile edit | Owner, Worker | FR-TND-10 | — | 04 §6.4, §7 | R3 | Deferred |
| T13 | Review market intelligence | Owner | — | — | 04 §6.1, §7 | R4 | Deferred |
| T14 | Collect and de-duplicate notices | Worker, Tender sources | FR-TND-02..04 | `job tenders.collect` | 04 §4.1–4.2 | R3 | Deferred |
| T15 | Classify, extract, verify quotes | Worker, AI service | FR-TND-05..09 | `job tenders.enrich` | 04 §4.3 | R3 | Deferred |
| T16 | Match and score against profile | Worker, AI service | FR-TND-10/11 | `job tenders.match` | 04 §4.4 | R3 | Deferred |
| T17 | Track changes, apply fact patches | Worker, Tender sources, AI service | FR-TND-13 | `job tenders.track` | 04 §7 | R4 | Deferred |
| T18 | Send reminders and daily digest | Worker, Email (SMTP) | FR-TND-14, FR-NOT-03 | `jobs tenders.remind, digest` | 04 §4.5, §7 | R3–R4 | Deferred |

**Findings**

- **T01 Edit the tender business profile** (deferred): Future phase (decided 2026-11-07). When resumed: No endpoint for the profile. *Fix:* Write a tender API section (none exists in 03 §6 or 04): GET /tenders (filters), GET /tenders/{id} (+files, events), PATCH status, POST /tenders/{id}/verify {field_path}, POST /tenders/{id}/decision, checklist CRUD, POST /tenders/manual, GET/PUT /tender-profile, /tender-sources, /tenders/calendar.ics.
- **T02 Manage sources, see their health** (deferred): Future phase (decided 2026-11-07). When resumed: No endpoint for sources or their health. *Fix:* Write a tender API section (none exists in 03 §6 or 04): GET /tenders (filters), GET /tenders/{id} (+files, events), PATCH status, POST /tenders/{id}/verify {field_path}, POST /tenders/{id}/decision, checklist CRUD, POST /tenders/manual, GET/PUT /tender-profile, /tender-sources, /tenders/calendar.ics.
- **T03 Add a tender by link or PDF** (deferred): Future phase (decided 2026-11-07). When resumed: Manual intake is a requirement with no endpoint. *Fix:* Write a tender API section (none exists in 03 §6 or 04): GET /tenders (filters), GET /tenders/{id} (+files, events), PATCH status, POST /tenders/{id}/verify {field_path}, POST /tenders/{id}/decision, checklist CRUD, POST /tenders/manual, GET/PUT /tender-profile, /tender-sources, /tenders/calendar.ics.
- **T04 Browse and filter the tender inbox** (deferred): Future phase (decided 2026-11-07). When resumed: No list endpoint, filters or sort contract. *Fix:* Write a tender API section (none exists in 03 §6 or 04): GET /tenders (filters), GET /tenders/{id} (+files, events), PATCH status, POST /tenders/{id}/verify {field_path}, POST /tenders/{id}/decision, checklist CRUD, POST /tenders/manual, GET/PUT /tender-profile, /tender-sources, /tenders/calendar.ics.
- **T05 Follow or ignore a tender** (deferred): Future phase (decided 2026-11-07). When resumed: Status transitions (new → tracking / ignored …) have neither a requirement nor an endpoint. *Fix:* Add FR-TND-16 for the tender state machine. Write a tender API section (none exists in 03 §6 or 04): GET /tenders (filters), GET /tenders/{id} (+files, events), PATCH status, POST /tenders/{id}/verify {field_path}, POST /tenders/{id}/decision, checklist CRUD, POST /tenders/manual, GET/PUT /tender-profile, /tender-sources, /tenders/calendar.ics.
- **T06 Review facts and verify fields** (deferred): Future phase (decided 2026-11-07). When resumed: Verification is required but has no endpoint. *Fix:* Write a tender API section (none exists in 03 §6 or 04): GET /tenders (filters), GET /tenders/{id} (+files, events), PATCH status, POST /tenders/{id}/verify {field_path}, POST /tenders/{id}/decision, checklist CRUD, POST /tenders/manual, GET/PUT /tender-profile, /tender-sources, /tenders/calendar.ics.
- **T07 Decide go / no-go** (deferred): Future phase (decided 2026-11-07). When resumed: The decision form (who, when, why; gates the submission reminder) has no requirement or endpoint. *Fix:* Add FR-TND-17 (decision recorded and required before the submission reminder). Write a tender API section (none exists in 03 §6 or 04): GET /tenders (filters), GET /tenders/{id} (+files, events), PATCH status, POST /tenders/{id}/verify {field_path}, POST /tenders/{id}/decision, checklist CRUD, POST /tenders/manual, GET/PUT /tender-profile, /tender-sources, /tenders/calendar.ics.
- **T08 Work the submission checklist** (deferred): Future phase (decided 2026-11-07). When resumed: The checklist (seeded from required documents, held ones auto-ticked, file upload) has no requirement or endpoint. *Fix:* Add FR-TND-18. Write a tender API section (none exists in 03 §6 or 04): GET /tenders (filters), GET /tenders/{id} (+files, events), PATCH status, POST /tenders/{id}/verify {field_path}, POST /tenders/{id}/decision, checklist CRUD, POST /tenders/manual, GET/PUT /tender-profile, /tender-sources, /tenders/calendar.ics.
- **T09 Draft a clarification question** (deferred): Future phase (decided 2026-11-07). When resumed: "Draft clarification question" needs an agent that is not in the 03 §8 agent table, and no requirement covers it. *Fix:* Add a ClarificationQuestionDrafter agent to 03 §8 and an FR, or move the button to phase 3 explicitly.
- **T10 Ask a supplier to quote a missing line** (deferred): Future phase (decided 2026-11-07). When resumed: The spec-vs-catalog table offers "request a quote from a supplier" for unmatched lines; nothing defines it. *Fix:* Define it (email to a supplier from item_supplier, logged on the tender timeline) or remove the button.
- **T11 View the deadline calendar / .ics** (deferred): Future phase (decided 2026-11-07). When resumed: Calendar view and a per-user .ics feed have no requirement or endpoint; the feed needs its own secret-token auth. *Fix:* Add FR-TND-19 and GET /tenders/calendar.ics?token= (revocable per-user token).
- **T12 Re-run matching after a profile edit** (deferred): Future phase (decided 2026-11-07). When resumed: 04 §7 re-runs matching on profile change; the SRS and API don't say so. *Fix:* Add the trigger to FR-TND-10 and POST /tenders/rematch.
- **T13 Review market intelligence** (deferred): Future phase (decided 2026-11-07). When resumed: The intelligence strip (exemptions, sole-supplier intents, contract ends) has a job and a table but no requirement or endpoint. *Fix:* Add FR-TND-20 and GET /tender-intel.
- **T14 Collect and de-duplicate notices** (deferred): Future phase (decided 2026-11-07). Pipeline is specified. *Fix:* 
- **T15 Classify, extract, verify quotes** (deferred): Future phase (decided 2026-11-07). Pipeline is specified. *Fix:* 
- **T16 Match and score against profile** (deferred): Future phase (decided 2026-11-07). Pipeline is specified. *Fix:* 
- **T17 Track changes, apply fact patches** (deferred): Future phase (decided 2026-11-07). Pipeline is specified. *Fix:* 
- **T18 Send reminders and daily digest** (deferred): Future phase (decided 2026-11-07). Pipeline is specified. *Fix:* 

## Identity and access

Signing in, sessions and user management for the three people who run the business.

![Identity and access use case diagram](use-cases/access.svg)

5 specified · 1 partly · 0 not specified

| ID | Use case | Actors | Requirements | API | Screen | Rel | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A01 | Sign in with password and TOTP | Owner | FR-IAM-02/03/07 | `POST /auth/login, /auth/totp` | 02 §14 | R2 | Fully specified |
| A02 | Sign out and revoke sessions | Owner | FR-IAM-05 | `POST /auth/logout, GET/DELETE /auth/sessions` | 02 §11 | R2 | Fully specified |
| A03 | Invite a user | Admin, Email (SMTP) | FR-IAM-06 | `POST /invitations, …/{token}/accept` | 02 §11 | R2 | Fully specified |
| A04 | Change a role or deactivate a user | Admin | FR-IAM-11 | `GET /users, PATCH /users/{id}` | 02 §11 | R2 | Fully specified |
| A05 | Recover a password or lost TOTP | Owner, Email (SMTP) | FR-IAM-10 | `POST /auth/recovery, POST /users/{id}/reset-link` | 02 §14 | R2 | Fully specified |
| A06 | Sign in with a magic link | Owner, Email (SMTP) | FR-IAM-12 | — | 02 §14 | R2 | Deferred |
| A07 | Use an API key (machine client) | Admin | FR-IAM-09 | `GET/POST /api-keys, DELETE /api-keys/{id}` | — | R4 | Partly specified |

**Findings**

- **A06 Sign in with a magic link** (deferred): Descoped from v1 (FR-IAM-12); recovery codes and the admin reset link cover lost access. *Fix:* 
- **A07 Use an API key (machine client)** (partly specified): Endpoints are specified; there is no settings screen yet. Scheduled for R4. *Fix:* Add an API-keys page to 02 §11 when R4 starts.

## Settings and operations

Configuring the tenant and running the system day to day.

![Settings and operations use case diagram](use-cases/settings.svg)

12 specified · 2 partly · 0 not specified

| ID | Use case | Actors | Requirements | API | Screen | Rel | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| O01 | Set profile and capabilities | Admin | FR-TEN-03..05 | `GET/PATCH /tenant/capabilities` | 02 §11 | R1 | Fully specified |
| O02 | Set operating rules | Admin | FR-TEN-06 | `GET/PATCH /tenant/rules` | 02 §11 | R1 | Fully specified |
| O03 | Edit terminology | Admin | FR-TEN-10 | `GET/PATCH /tenant/terminology` | 02 §11 | R2 | Fully specified |
| O04 | Edit business hours and holidays | Owner | FR-TEN-08 | `GET/PUT /tenant/business-hours` | 02 §11 | R2 | Fully specified |
| O05 | Switch the vacation override | Owner | FR-TEN-08/09 | `POST /tenant/business-hours/override` | 02 §11, §4 | R2 | Fully specified |
| O06 | Edit public site content | Owner, Worker | FR-PUB-07/08 | `GET/PUT /site-content/{key}` | 02 §11 | R2 | Fully specified |
| O07 | Manage tender-kit documents | Owner, Worker | FR-PUB-04 | `GET/POST/PATCH /public-documents` | 02 §11 | R2 | Fully specified |
| O08 | Configure the accounting provider | Admin, Accounting provider | FR-ACC-01 | — | 02 §11 | R4 | Partly specified |
| O09 | See the work queue on Today | Owner | FR-OPS-01 | `GET /today` | 02 §4 | R2 | Fully specified |
| O10 | Get notifications (bell) | Owner, Worker | FR-OPS-03, FR-NOT-06 | `GET /notifications, …/read, SSE /events` | 02 §3 | R3 | Fully specified |
| O11 | Search everything (Ctrl+K) | Owner | FR-OPS-02 | `GET /search?q=` | 02 §3 | R2 | Fully specified |
| O12 | Accept or dismiss a suggestion | Owner, AI service, Worker | — | — | 02 §11 | R4 | Deferred |
| O13 | Review and retry failed jobs | Admin, Worker | FR-OPS-04 | `GET /admin/jobs?status=dead, …/retry, …/discard` | 02 §11 | R3 | Fully specified |
| O14 | View the audit log | Admin | FR-AUD-01/02 | `GET /audit` | 02 §6.2 | R1 | Fully specified |
| O15 | Export data, see backup status | Admin | FR-OPS-05 | — | 02 §11 | R4 | Partly specified |

**Findings**

- **O08 Configure the accounting provider** (partly specified): Mode, provider and credentials are set in a screen, but there is no endpoint and no rule for storing credentials. *Fix:* Add GET/PUT /tenant/accounting with credentials encrypted at rest.
- **O12 Accept or dismiss a suggestion** (deferred): Future phase (decided 2026-11-07). Smart suggestions depend on the AI service (FR-OPS-06). *Fix:* 
- **O15 Export data, see backup status** (partly specified): The requirement now exists (R4); the endpoint depends on where backups run, which waits for the hosting decision (SRS Q3). *Fix:* Specify GET /admin/backups once hosting is decided.

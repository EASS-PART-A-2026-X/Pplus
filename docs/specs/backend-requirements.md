# Pplus backend — System Requirements Specification (SRS)

**Version:** 1.1 · **Date:** 2026-11-07 · **Owner:** Itay
**Covers:** the shared backend (API + worker) and its contract with the AI service, for the whole product. Not limited to EX1.
**Derived from:** `docs/design/03-backend.md` (v2), `04-contracts-agent.md` (v2), `01-landing-page.md`, `02-storage-management-ui.md`, `00-design-system.md`, the EASS Class X course requirements, and `docs/specs/ex1-backend-spec.md`.

> **How to read this document.** Every requirement has a stable ID, a priority, a target release and a verification method. *Shall* = mandatory; *should* = expected unless a recorded decision says otherwise; *may* = optional. The design docs explain **why**; this document states **what** must be true and how we will know. Where they disagree, §1.5 lists the resolution.

---

## 1. Introduction

### 1.1 Purpose

Pplus is a B2B system for a family business that sells trash bags and dog-waste bags to municipalities, hospitals, landscaping companies and institutions. The backend is the single source of truth for the catalog, stock, commercial documents, customer requests and public tenders, and it serves three clients: the public landing site, the owners' management app, and the tender-finding agent's UI.

This SRS is the contract against which the backend is built, tested and graded.

### 1.2 Scope

In scope: the HTTP API, the background worker, the PostgreSQL data model, integrations (AI service, email, object storage, accounting provider, tender sources), and all non-functional qualities.

Out of scope: the two web frontends (specified in `01` and `02`), the internal design of the AI service's prompts (only its contract is specified here), and the business's accounting software.

### 1.3 Releases

| Release | Course milestone | Date | Backend theme |
| --- | --- | --- | --- |
| **R1** | EX1 — Backend | Mon 9 Nov 2026 | Catalog, partners, stock documents, ledger, tenancy, idempotency, audit, Docker image, tests |
| **R2** | EX2 — Frontend + backend | Mon 30 Nov 2026 | Authentication, public API for the landing site, leads, sales orders and reservations, quotes, files |
| **R3** | EX3 — Complete product | Mon 11 Jan 2027 | Separate AI service, worker (outbox, jobs, scheduler), delivery-note extraction, Docker Compose, CI, evaluations, failure tests |
| **R4** | Production launch (post-course) | TBD | Accounting integration, webhooks, API keys, lots/locations, backups and monitoring at production grade |
| **F** | Future phase | TBD | Tender agent (all of §3.14), AI lead triage, smart suggestions. Decided 2026-11-07: the current focus is the public API for the landing site and the storage-management system. |

### 1.4 Definitions

| Term | Meaning |
| --- | --- |
| Tenant | A business using the system. One real tenant (the parents' business); the model is multi-tenant. |
| Base unit | The smallest unit an item is counted in (e.g. a single bag). Every quantity is stored in it. |
| Unit hierarchy | Units defined by their parent (bag → roll → carton → pallet), each with an exact factor to the base unit. |
| Ledger / stock move | The append-only record of every stock change. Balances are derived from it. |
| Document | A user-edited business record: receipt, shipment, adjustment, count, purchase order, sales order, quote. |
| Posting | The command that turns a draft document into ledger moves. Irreversible except by a reversing document. |
| Reservation | Stock held for a sales-order line within the reservation horizon; reduces *available*. |
| Scheduled demand | Sales-order lines beyond the horizon; feeds reorder maths, does not reduce *available*. |
| Capability | A feature switch per tenant (e.g. `lots`, `reservations`) resolved from a profile plus overrides. |
| Lead | A request from the public site: RFQ (quote request), sample request, or contact. |
| Tender | A public procurement notice (מכרז) tracked by the agent. |
| SourcedValue | An AI-extracted value with its verbatim quote, file and page. |
| Business minutes | Elapsed time counted only inside the tenant's working hours and excluding holidays. |
| AI service | The separate application service that runs all Pydantic AI agents (§1.5). |

### 1.5 Resolved conflicts between sources

| # | Conflict | Resolution |
| --- | --- | --- |
| C1 | `03 §2/§8` place the Pydantic AI agents inside the backend (`app/ai`). The course requires "an independent application service with a clear contract… An agent class inside the backend does not count." | **The course wins.** All model calls run in a separate FastAPI service (`ai-service`). The backend calls it over HTTP with validated inputs/outputs, owns all persistence, and keeps the deterministic checks (quote verification, matching rules). `03` updated accordingly in v2.1 (2026-11-07). |
| C2 | `03 §9` specifies Argon2id + TOTP login; EX1 is graded before any frontend exists. | R1 uses a development principal (`AUTH_MODE=dev`, refused in production); real authentication is an R2 requirement. |
| C3 | `03 §2` includes an object store (S3/MinIO); the course says to add infrastructure only when justified. | Object storage is introduced in R2 with the first file upload. No file flows in R1. |
| C4 | Course allows SQLite; `03` requires PostgreSQL (RLS, row locks, trigram search, triggers). | PostgreSQL 16 everywhere, including tests. |

### 1.6 References

- EASS Class X course guide and submission-evidence guide (eass-part-a-2026-x.github.io/lecture-notes)
- RFC 9457 (Problem Details), RFC 9110 (HTTP semantics), draft-ietf-httpapi-idempotency-key-header
- Israeli Privacy Protection Law, Amendment 13; הוראות מס הכנסה (ניהול פנקסי חשבונות); IS 5568 (accessibility, frontend)
- Research reports in `docs/research/` (backend/warehouse, B2B buyers, tenders in Israel)

---

## 2. Overall description

### 2.1 System context

```
 Procurement buyer ─► Landing site ─┐
                                    │  /api/v1/public/*  (anonymous, rate-limited)
 Owners (2) + admin ─► Owner app ───┼─► BACKEND API ─────────┬─► PostgreSQL 16  (only store of record)
                                    │  /api/v1/*  (session)  ├─► Object storage (files, PDFs)
                                    │                         ├─► AI service (HTTP, stateless)
                    Worker ◄────────┘  same codebase          ├─► SMTP (auto-replies, alerts, digests)
                    (outbox, jobs, scheduler)                 ├─► Accounting provider API (R4)
                                                              └─► Tender sources (data.gov.il, municipal sites, IMAP)
```

Data flows user → frontend → backend → AI service. **Only the backend reads or writes persistent storage.**

### 2.2 Actors

| Actor | Description | Access |
| --- | --- | --- |
| Anonymous buyer | Procurement manager on the public site | Public endpoints only |
| Owner (×2) | The parents; daily operations | All business functions except users and capabilities |
| Admin (×1) | Itay; configuration and maintenance | Everything |
| Worker | Background process, same codebase | Internal; acts as `system` user in audit |
| AI service | Stateless model runner | Called by the backend; never calls the backend's database |
| Grader | Course staff | Clones, runs, tests per README |

### 2.3 Constraints

| ID | Constraint |
| --- | --- |
| CON-01 | Python 3.12, FastAPI, Pydantic v2, Pydantic AI (in the AI service), PostgreSQL 16, Docker. (Course-required stack.) |
| CON-02 | Three application services: frontend(s), backend, AI service. A database, cache or proxy container does not count as a service. |
| CON-03 | All services start with one command: `docker compose up --build` (R3). |
| CON-04 | No paid account, cloud service or GPU is required to run, test or grade the system. A free local model (e.g. Ollama) must work for real AI runs. |
| CON-05 | Automated tests make no network calls to paid APIs; AI is tested with deterministic substitutes (`TestModel` / `FunctionModel`). |
| CON-06 | Must run on a single small VM (≈ 2 vCPU, 4 GB RAM) in production. No Redis, message broker or Kubernetes unless a measurement justifies it. |
| CON-07 | The repository lives in the `EASS-PART-A-2026-X` GitHub organization; one repository for R1–R3. |
| CON-08 | The backend does not issue bookkeeping documents (official delivery notes, invoices). |
| CON-09 | Hebrew is the primary locale for every user-facing message; English is secondary. |

### 2.4 Assumptions and dependencies

- A-01: One tenant in production; ≤ 5 concurrent authenticated users; ≤ 2,000 items; ≤ 50,000 stock moves per year; ≤ 500 leads per month; ≤ 300 tender notices per day collected.
- A-02: The business confirms its accounting provider before R4 (open question Q1).
- A-03: An SMTP sending domain with SPF/DKIM is available by R2 (Q2).
- A-04: Tender data sources keep their current public access terms.

---

## 3. Functional requirements

Priority: **M** = must, **S** = should, **C** = could. Verification: **T** = automated test, **D** = demonstration, **I** = inspection, **A** = analysis/measurement.

### 3.1 Tenancy, capabilities and rules (TEN)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-TEN-01 | Every business record shall belong to exactly one tenant; no API call shall return or modify another tenant's data. | M | R1 | T |
| FR-TEN-02 | Creating a tenant shall create its default internal location and the system locations (supplier, customer, adjustment). | M | R1 | T |
| FR-TEN-03 | The system shall resolve a tenant's capabilities as `profile defaults ∪ manual on − manual off` for profiles `basic`, `business`, `advanced`. | M | R1 | T |
| FR-TEN-04 | Enabling a capability whose dependency is off shall be rejected with `422 capability.dependency_missing` naming the dependency (e.g. `lots` requires `locations`). | M | R1 | T |
| FR-TEN-05 | Routes belonging to an inactive capability shall return `404 capability.off` naming the capability. | M | R1 | T |
| FR-TEN-06 | Tenant rules shall be a validated, fully-defaulted object: negative-stock policy, recount threshold, picking policy (FIFO/FEFO), reorder policy, reservation horizon (default 14 days), weight tolerance (3 %), quote validity (30 days), VAT rate, AI minimum confidence (0.7), approval-before-post. | M | R1 | T |
| FR-TEN-07 | `GET /tenant/shape` shall return capabilities, rules, terminology and per-document field requirements so a client can render only what applies. | M | R1 | T |
| FR-TEN-08 | The system shall hold a business-hours calendar: working days and hours, Israeli public and Jewish holidays and eves (seeded yearly, editable), and a vacation/emergency override with a back-on date. | M | R2 | T |
| FR-TEN-09 | All elapsed-response-time calculations shall use one function, `business_minutes_between(a, b)`, based on the calendar in FR-TEN-08. | M | R2 | T |
| FR-TEN-10 | Tenant terminology (e.g. "מוצר" vs "מק״ט") shall be configurable and used when rendering Hebrew error messages. | S | R2 | T |
| FR-TEN-11 | Changes to capabilities, rules, hours and terminology shall be audited (FR-AUD-01). | M | R1 | T |

### 3.2 Identity and access (IAM)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-IAM-01 | Users shall have one of the roles `owner` or `admin`; `owner` may do everything except manage users and capabilities. | M | R2 | T |
| FR-IAM-02 | Login shall require email + password (Argon2id hash) followed by a TOTP code; TOTP is mandatory for every user. | M | R2 | T |
| FR-IAM-03 | Sessions shall use httpOnly, Secure, SameSite=Lax cookies with a 12 h idle and 30 d absolute timeout. | M | R2 | T |
| FR-IAM-04 | State-changing browser requests shall carry a valid CSRF double-submit token. | M | R2 | T |
| FR-IAM-05 | A user shall be able to list and revoke their active sessions. | S | R2 | T |
| FR-IAM-06 | New users shall join only by a single-use invitation link valid for 24 h, created by an admin. | M | R2 | T |
| FR-IAM-07 | Repeated failed logins shall be throttled per account and per IP (≥ 5 failures → exponential delay). | M | R2 | T |
| FR-IAM-08 | In R1, a development principal (`AUTH_MODE=dev`) shall resolve the seeded admin; the application shall refuse to start with `AUTH_MODE=dev` when `APP_ENV=production`. | M | R1 | T |
| FR-IAM-09 | Admins may create, list and revoke scoped, hashed API keys for machine clients when the `api_webhooks` capability is on. | C | R4 | T |
| FR-IAM-10 | Each user shall receive 10 single-use recovery codes when enrolling TOTP; an admin may issue a single-use, 24 h reset link that sets a new password and re-enrols TOTP. Every reset is audited and revokes the user's sessions. | M | R2 | T |
| FR-IAM-11 | Admins shall list users, change a role and deactivate a user; deactivation revokes all sessions immediately. The last active admin cannot be deactivated or demoted. | M | R2 | T |
| FR-IAM-12 | There shall be no magic-link sign-in in v1. | M | R2 | I |

### 3.3 Catalog (CAT)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-CAT-01 | The system shall provide create, read, update, delete and list for categories, units of measure and items. | M | R1 | T |
| FR-CAT-02 | An item shall have a SKU unique per tenant (case-insensitive), Hebrew name, optional English name, category, base unit, display unit, optional barcode (unique when present), reorder point, safety stock, lead time, and active/published flags. | M | R1 | T |
| FR-CAT-03 | An item's specification (size, micron, material, colour, volume, compatible bins, search aliases, standards, recycled %, pack structure, net weight, weight tolerance) shall be stored as a validated structure, not free text. | M | R1 | T |
| FR-CAT-04 | Each item shall have a unit hierarchy in which every unit except the base names a parent and a factor to that parent; the system shall compute and store each unit's exact factor to the base unit. | M | R1 | T |
| FR-CAT-05 | Replacing the unit hierarchy shall recompute every factor to base in one transaction and shall reject cycles, orphans, a missing base unit, a base unit with a parent, and factors ≤ 0. | M | R1 | T |
| FR-CAT-06 | Changing a unit factor shall not change any posted document line or stock move (historical quantities keep the factor in force when they were posted). | M | R1 | T |
| FR-CAT-07 | Weight units (kg) shall be usable only for reconciliation, never as a counted line quantity. | M | R1 | T |
| FR-CAT-08 | Item search shall match Hebrew/English name, SKU, barcode, spec tokens (e.g. `75×90`, `28`) and search aliases, tolerant to partial input. Exact barcode lookup shall be a separate filter returning at most one item. | M | R1 | T |
| FR-CAT-09 | An item referenced by any document line or stock move shall not be deletable (`409 item.in_use`); it may be deactivated. Its SKU becomes immutable after the first move. | M | R1 | T |
| FR-CAT-10 | Publishing and unpublishing an item shall be explicit commands that set the publication timestamp and trigger site revalidation (FR-NOT-03). | M | R1 (cmd) / R3 (revalidation) | T |
| FR-CAT-11 | Items shall carry price tiers (minimum quantity, unit, price range) and sector tags for the public site. | M | R2 | T |
| FR-CAT-12 | Bulk item import from CSV shall support a dry run that reports every row error without writing. | S | R2 | T |
| FR-CAT-13 | Custom fields per tenant shall be supported when the `custom_fields` capability is on. | C | R4 | T |
| FR-CAT-14 | An item may be linked to one or more suppliers with the supplier's SKU, lead time, minimum order and a preferred flag (at most one); the preferred supplier's lead time drives reorder maths and purchase-order prefill. | M | R2 | T |
| FR-CAT-15 | Owners shall bulk-update selected items (reorder point, active, publish/unpublish) in one all-or-nothing, idempotent request of at most 500 items. | S | R2 | T |
| FR-CAT-16 | The items, moves and documents lists shall be exportable as UTF-8 CSV (with BOM, for Excel) using the same filters as the list. | S | R2 | T |

### 3.4 Partners (PRT)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-PRT-01 | The system shall provide CRUD and list for customers and suppliers. | M | R1 | T |
| FR-PRT-02 | A customer shall have a kind (municipality, healthcare, landscaping, institution, other), optional tax id validated by the Israeli check-digit rule, payment terms, addresses and contacts. | M | R1 | T |
| FR-PRT-03 | A supplier shall have contacts and a default lead time. | M | R1 | T |
| FR-PRT-04 | A partner referenced by a document shall not be deletable (`409 *.in_use`); it may be deactivated. | M | R1 | T |
| FR-PRT-05 | The system shall store customer-specific contract prices per item with a validity range, and record the last quoted/sold price per customer and item. | M | R2 | T |
| FR-PRT-06 | Price resolution for a customer shall be: valid contract price → last agreed price → public tier. | M | R2 | T |

### 3.5 Stock documents (DOC)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-DOC-01 | The system shall support documents of kind receipt, shipment and adjustment (R1); count, purchase order, sales order and quote (R2); transfer (R4). | M | R1–R4 | T |
| FR-DOC-02 | Stock documents shall follow the state machine `draft → (approved) → posted`, with `draft/approved → cancelled`. Posted documents are immutable. | M | R1 | T |
| FR-DOC-03 | Editing a draft shall replace its lines atomically and require the current `version`; a stale version shall return `409 version.conflict` with the current version, who changed it and when. | M | R1 | T |
| FR-DOC-04 | Each document kind shall receive a gapless sequential number per tenant at posting time (quotes at creation of the sent version). | M | R1 | T |
| FR-DOC-05 | A receipt shall reference a supplier; a shipment a customer; an adjustment no partner but a mandatory reason from the tenant's editable reason list (seeded: shrinkage, damage, count error, typing error, samples, other); reasons flagged *requires note* require free-text notes. A reason in use can be deactivated, not deleted. | M | R1 | T |
| FR-DOC-06 | A second non-cancelled receipt with the same supplier and delivery-note number (case-insensitive) shall be rejected with `409 receipt.duplicate_external_ref` and the existing document's id. | M | R1 | T |
| FR-DOC-07 | When the tenant rule requires approval, posting an unapproved document shall be rejected. | S | R1 | T |
| FR-DOC-08 | A posted document shall be reversible exactly once by a system-created mirror document that is itself posted and linked to the original. | M | R1 | T |
| FR-DOC-09 | A receipt line may carry a weight in kg; when it differs from the counted quantity by more than the item's tolerance, the line shall carry a warning finding, never a block. | S | R2 | T |
| FR-DOC-10 | A count shall cover a selected set of items, record per-unit tallies (`counted_breakdown`), support blind counting, require a recount above the threshold (an explicit command that keeps both tallies on the line), and post one adjustment move per differing line with reason "count". | M | R2 | T |
| FR-DOC-11 | Individual count lines shall be recordable one at a time from a phone, idempotently. | M | R2 | T |
| FR-DOC-12 | A purchase order shall follow `draft → sent → partially_received → received`, or `cancelled` (before any receipt) / `closed` (short-closed by an owner). It carries a supplier, lines and an expected delivery date, and is received through receipts created from it that copy the open quantities, tracking received vs ordered per line. | M | R2 | T |
| FR-DOC-13 | Every document shall keep its attachments (e.g. the delivery-note photo) for its lifetime. Attachments may be added in any status, including after posting (e.g. the customer-signed delivery copy); they are append-only and audited. | M | R2 | T |
| FR-DOC-14 | A receipt shall be creatable from a delivery-note photo (FR-AI-02); the result is always a draft. | M | R3 | D/T |
| FR-DOC-15 | A receipt line whose quantity differs from its purchase-order line by more than 20 % shall not post unless the line is marked `deviation_acknowledged` (`422 receipt.deviation_unconfirmed`). | M | R2 | T |

### 3.6 Ledger and stock (LED)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-LED-01 | Stock shall change only by posting a document. No endpoint shall set a balance directly. | M | R1 | I/T |
| FR-LED-02 | Each posted line shall create stock moves recording item, base quantity (> 0), entered quantity and unit, factor snapshot, from/to location, document, line, user, business time and an idempotency key. | M | R1 | T |
| FR-LED-03 | Stock moves shall be append-only: the database shall reject UPDATE and DELETE on them, and the application role shall hold no such privilege. | M | R1 | T |
| FR-LED-04 | Posting shall be atomic: document status, number, moves, balances, availability, audit entry and outbox events are committed together or not at all. | M | R1 | T |
| FR-LED-05 | Posting shall succeed for an item/location/lot that has never had stock (balance rows are created on first use). | M | R1 | T |
| FR-LED-06 | Concurrent postings touching the same items in any order shall never deadlock; a genuine lock collision shall fail fast with `409 stock.busy`. | M | R1 | T |
| FR-LED-07 | Posting that would make an internal-location balance negative shall be rejected with `422 stock.negative` (item, location, resulting quantity) unless the tenant allows negative stock. | M | R1 | T |
| FR-LED-08 | The system shall expose per item: on hand, reserved, available (= on hand − active reservations), in base and display units, with a per-location breakdown. | M | R1 | T |
| FR-LED-09 | `GET /items/{id}/explain` shall return the arithmetic behind *available*: on hand, each active reservation, scheduled demand listed separately, and the last 10 moves. | M | R1 | T |
| FR-LED-10 | The system shall rebuild balances from the ledger, compare them with stored balances, record any drift and raise `balance.drift`. It shall never auto-correct balances. Rebuild runs nightly (R3) and on demand (R1). | M | R1 | T |
| FR-LED-11 | When available stock crosses below the reorder point the system shall emit one `item.low_stock` event per crossing and clear the state when stock recovers. | M | R1 | T |
| FR-LED-12 | With the `computed_reorder` capability, the reorder point shall be `average daily demand (90 days) × lead time + safety stock + scheduled demand due within the lead time`, recomputed daily. | S | R3 | T |
| FR-LED-13 | With `lots` on, receipts of lot-tracked items shall require a lot number and shipments shall pick by FEFO unless a lot is specified. | C | R4 | T |
| FR-LED-14 | With `locations` on, users shall manage a location tree and transfer stock between internal locations. | C | R4 | T |

### 3.7 Sales orders and reservations (ORD)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-ORD-01 | A sales order shall record customer, customer PO number, lines with quantity, unit, price and requested delivery date. | M | R2 | T |
| FR-ORD-02 | Saving an order shall reserve stock for each line due within the reservation horizon; lines due later shall be scheduled demand that does not reduce availability. | M | R2 | T |
| FR-ORD-03 | A daily job shall promote scheduled lines entering the horizon into reservations and emit `item.short_for_scheduled` when availability is insufficient. | M | R3 | T |
| FR-ORD-04 | Owners shall be able to force "reserve now" or "release to scheduled" per line; both are audited. | S | R2 | T |
| FR-ORD-05 | A shipment from an order shall consume reservations first; cancelling an order shall release all its reservations. | M | R2 | T |
| FR-ORD-06 | Order status shall progress open → partially shipped → shipped → closed, or cancelled. | M | R2 | T |
| FR-ORD-07 | An order line exceeding availability shall be accepted but flagged with the shortfall. | M | R2 | T |
| FR-ORD-08 | Sales orders shall follow `draft → open → partially_shipped → shipped → closed`, or `cancelled`. Commands: *confirm* (draft → open; creates reservations), *cancel* (any state before shipped; releases reservations), *close* (short-close a partly shipped order; releases the rest). Posting a shipment advances the status. | M | R2 | T |
| FR-ORD-09 | A shipment draft shall be creatable from a sales order, pre-filled with each line's unshipped quantity. | M | R2 | T |
| FR-ORD-10 | A purchase-order draft shall be creatable from a set of items (a shortfall or low-stock rows): one draft per preferred supplier, with suggested quantities. | S | R2 | T |

### 3.8 Quotes (QUO)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-QUO-01 | A quote shall be creatable blank, from a customer, or from a lead (lines copied), with prices pre-filled per FR-PRT-06. | M | R2 | T |
| FR-QUO-02 | A quote shall carry number, validity date, subtotal, VAT rate, VAT amount and total, computed in Decimal with ILS rounding to agorot. | M | R2 | T |
| FR-QUO-03 | Quote statuses shall be draft → sent → accepted / rejected / expired. | M | R2 | T |
| FR-QUO-04 | Sending a quote shall render and store its PDF, email it to the contact, and stamp the originating lead's first response if not yet stamped. | M | R2 (stamp) / R3 (PDF, email) | T |
| FR-QUO-05 | Accepting a quote shall create a sales order with the quoted prices and delivery date and record the prices as the customer's last agreed prices. | M | R2 | T |
| FR-QUO-06 | Sent quotes past their validity shall be marked expired by a daily job. | M | R3 | T |

### 3.9 Leads from the public site (LEA)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-LEA-01 | The public API shall accept RFQ, sample and contact leads with organisation, organisation kind, contact, requested lines (SKU, quantity, unit) and free text. | M | R2 | T |
| FR-LEA-02 | Lead submission shall verify a Cloudflare Turnstile token server-side, reject a filled honeypot field, and rate-limit to 10 per hour per IP and 3 per hour per email. | M | R2 | T |
| FR-LEA-03 | A successful submission shall return a human-readable reference (`Q-2026-00042`), the assigned person's name from the rota, and the promise text from the business-hours calendar. | M | R2 | T |
| FR-LEA-04 | An auto-reply email with the same reference and contact name shall be sent within 60 seconds; it does not count as first response. | M | R3 | A |
| FR-LEA-05 | First response shall be recorded only when a quote is sent or a human contact is logged; its duration shall be frozen in business minutes at that moment. | M | R2 | T |
| FR-LEA-06 | Leads shall be matched to existing customers by organisation and email when possible. | S | R2 | T |
| FR-LEA-07 | There shall be no public lead lookup in v1; the confirmation page and the auto-reply carry the reference. Any future lookup shall require both the reference and the email. | M | R2 | I |
| FR-LEA-08 | Lead triage suggestions (organisation kind, urgency, suggested items, Hebrew summary) may be produced by the AI service on masked text and shown as advisory only. | C | F | T |
| FR-LEA-09 | Lead personal data shall be anonymised 24 months after the last activity. | M | R4 | T |
| FR-LEA-10 | A lead request may carry intent signals from the visitor's session (documents downloaded, calculator used, products compared, samples requested) as event counts with no personal data; they are stored on the lead and shown to owners. | S | R2 | T |
| FR-LEA-11 | Owners shall send a plain email reply from a lead; a reply without a quote shall not count as first response. | M | R2 | T |
| FR-LEA-12 | A sample request shall carry a delivery address and at most 3 products. Owners fulfil it with a no-charge shipment linked to the lead; posting it sets the lead to `samples_sent`. | M | R2 | T |
| FR-LEA-13 | Owners shall configure the lead rota (assignee by organisation kind and weekday, with a fallback), the auto-reply template and the WhatsApp number. | M | R2 | T |

### 3.10 Public content API (PUB)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-PUB-01 | `GET /public/catalog` shall return published items (each with its unit hierarchy: code, Hebrew name, factor to base) and categories with ETag and `Cache-Control: s-maxage=300`. | M | R2 | T |
| FR-PUB-02 | `GET /public/products/{slug}` shall return the full published record; unpublished or unknown → `404`. | M | R2 | T |
| FR-PUB-03 | Spec-sheet PDFs and the tender-kit zip shall be served by redirect to pre-rendered files; the request path shall never render a PDF or build a zip. A pending first render returns `404`. | M | R3 | T |
| FR-PUB-04 | The system shall manage public documents (certificates, licences, forms) with validity dates; expired documents are unpublished automatically and alerted 30 days before expiry. | M | R2 (CRUD) / R3 (jobs) | T |
| FR-PUB-05 | Document downloads shall go through short-lived signed URLs and be logged as `document_downloaded`. | M | R3 | T |
| FR-PUB-06 | `GET /public/facts` shall return on-time delivery %, delivery lead time, median response time (business hours) and institutions served, computed nightly from real data; any fact with fewer than 20 data points shall be omitted. | M | R3 | T |
| FR-PUB-07 | `GET /public/site-content` shall return commercial terms, business hours and current open/closed state, sector copy, calculator table and permitted case studies. | M | R2 | T |
| FR-PUB-08 | Content changes (catalog, public documents, site content) shall trigger on-demand revalidation of the static site. | M | R3 | T |

### 3.11 Files and generated documents (FIL)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-FIL-01 | Authenticated users shall upload files via presigned direct upload; the backend records storage key, MIME type, size, SHA-256, kind and owning entity. | M | R2 | T |
| FR-FIL-02 | Uploads shall be validated by magic bytes against the declared type and by per-kind size limits; images shall be re-encoded (EXIF stripped, dimensions bounded); PDFs containing JavaScript or embedded files shall be rejected. | M | R2 | T |
| FR-FIL-03 | The worker shall render spec sheets, quote PDFs and packing slips from HTML templates sharing the site's design tokens. | M | R3 | D |
| FR-FIL-04 | A shipment shall produce an internal packing slip titled "תעודת אריזה / ליקוט", never "תעודת משלוח". | M | R3 | T |

### 3.12 Accounting integration (ACC)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-ACC-01 | The backend shall define an accounting adapter interface (issue delivery note for a shipment, fetch document PDF) with one implementation per provider, chosen in settings. | M | R4 | T |
| FR-ACC-02 | In connected mode, posting a shipment shall post the ledger move and then issue the official delivery note through the provider, storing its number and PDF. A provider failure shall leave the shipment posted and queue a retry with a visible pending state. | M | R4 | T |
| FR-ACC-03 | A mock accounting provider shall exist for development and tests. | M | R4 | T |

### 3.13 AI functionality (AI) — contract between backend and AI service

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-AI-01 | All language-model calls shall be made by a separate AI service exposing a versioned HTTP API with Pydantic request/response schemas published as OpenAPI; the backend shall validate every response against the same schemas. | M | R3 | T/I |
| FR-AI-02 | **Replaced in EX3 by the chat assistant** (delivery-note extraction stays with the backend's receipt scan, `SCAN_*`; see `docs/superpowers/specs/2026-12-11-ex3-ai-chat-design.md`). Original: **Delivery-note extraction:** given image(s) and the tenant's candidate item list, the AI service shall return a `ReceiptDraft` (supplier guess, delivery-note number, date, lines with raw text, candidate items with scores, quantity, unit, confidence, warnings). | M | R3 | T |
| FR-AI-03 | **Replaced in EX3:** the assistant's tools return only tenant data through the backend API as the user, and writes need an approved card. Original: The model shall only choose items from candidates supplied by the backend; any line below the tenant's minimum confidence, or unmatched, shall be flagged and never auto-matched. | M | R3 | T |
| FR-AI-04 | **Replaced in EX3:** every assistant turn and model call is recorded in `message` / `ai_call`. Original: The raw AI output shall be stored immutably on the draft document for audit and evaluation. | M | R3 | T |
| FR-AI-05 | **Replaced in EX3:** if ai-service or the model fails, the chat shows `assistant.unavailable` / `assistant.model_unavailable` and the rest of the backend is unaffected (timeout 90 s, circuit breaker). Original: If the AI service fails or times out (60 s), the receipt shall still open as a manual draft with the photo attached and a visible reason. | M | R3 | T |
| FR-AI-06 | The backend shall continue to serve all non-AI functions (CRUD, posting, public API) while the AI service is down. | M | R3 | T |
| FR-AI-07 | Each AI call shall be logged with agent, model, prompt version, tokens, latency, cost estimate and outcome. | M | R3 | T |
| FR-AI-08 | **EX3: turn cap.** A per-tenant daily limit on assistant turns (`ASSISTANT_MAX_TURNS_PER_DAY`, default 500) and at most 8 tool calls per turn are enforced (`assistant.daily_limit`, `assistant.turn_limit`); a money budget returns with a paid provider. | S | R3 | T |
| FR-AI-09 | **Deferred to the cloud phase:** EX3 uses only a local Ollama model, and any non-local provider is rejected by configuration until masking exists. Personal data (phone numbers, emails) shall be masked before any text is sent to a model. | M | R3 | T |
| FR-AI-10 | Structured-output validation failures shall be retried at most twice with the validation error fed back. | M | R3 | T |
| FR-AI-11 | The AI service shall be runnable against a free local model and against a deterministic test model selected by configuration. | M | R3 | D |
| FR-AI-12 | AI results are advisory: nothing produced by the AI service shall be written to the ledger, sent to a customer or submitted to a tender without a human command. | M | R3 | I/T |

### 3.14 Tender agent (TND) — backend side

> **Future phase** (decided 2026-11-07). Kept so the data model and module boundaries stay compatible; not scheduled in R1–R4.

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-TND-01 | The tenant shall maintain a validated tender profile: keywords, negative keywords, linked catalog items, regions, watched publishers, years in business, turnover and employee bands, held documents (synced from public documents), maximum guarantee, minimum contract value, maximum share of turnover, supplier registries. | M | F | T |
| FR-TND-02 | Source adapters shall collect notices daily from data.gov.il (CKAN), configured municipal/hospital sites, and manual upload; IMAP alert ingestion is R4. | M | F | T |
| FR-TND-03 | Crawling shall honour robots.txt, ≤ 1 request/second per host, conditional requests, ≥ 24 h between full listing crawls, a daily per-host budget and an identifying User-Agent; a `403`/`429` pauses the source for 24 h. Sources that block automation (mr.gov.il) shall not be crawled. | M | F | T |
| FR-TND-04 | Notices shall be de-duplicated into one tender by `(publisher, tender number)` or, failing that, a fuzzy key on publisher, title similarity ≥ 0.85 and publication date ± 3 days. | M | F | T |
| FR-TND-05 | The backend shall fetch tender files, store them with hash and page count, and extract per-page text (OCR fallback for scans, which lowers confidence). | M | F | T |
| FR-TND-06 | Relevance classification (0–100) shall run before extraction; tenders below 20 are stored as ignored, remain searchable, and incur no extraction cost. | M | F | T |
| FR-TND-07 | Fact extraction (`TenderFacts`) shall run on the whole booklet plus clarifications in chronological order with page markers, in one call when ≤ 100k tokens. | M | F | T |
| FR-TND-08 | **Before saving**, the backend shall verify deterministically that every extracted quote occurs on its cited page (normalised, fuzzy ≥ 0.85); failures are downgraded to confidence 0.3 and flagged `quote_unverified`. | M | F | T |
| FR-TND-09 | An authenticity check (official domain/allow-list, presence on an official source, payment instructions name the publisher) shall run before AI; suspect tenders are flagged and never generate reminders. | M | F | T |
| FR-TND-10 | Deterministic match checks shall produce findings (blocking/warning/info): threshold conditions vs profile, held documents valid at submission, guarantee vs limit, contract value vs limits, passed mandatory conference, samples deadline, zero-commitment framework risk, missing indexation on long contracts, deadline proximity, spec match to catalog, and stock availability vs required monthly volume. | M | F | T |
| FR-TND-11 | The model-produced match narrative shall not override a blocking finding. | M | F | T |
| FR-TND-12 | Users shall verify or correct each extracted field; only verified values, or clearly labelled extracted values, may drive reminders. | M | F | T |
| FR-TND-13 | Tracked tenders shall be re-checked daily (twice daily in the final 7 days); new files produce field-level fact patches that clear verification only on patched fields and record a before/after diff. | M | F | T |
| FR-TND-14 | Reminders (clarification −2 d, go/no-go −14 d, guarantee −7 d, samples −7 d, early submission −2 d, mandatory conference −1 d) shall fire once each from data in PostgreSQL, independently of AI availability. | M | F | T |
| FR-TND-15 | The system shall never submit a bid, register on a portal, sign, or contact any third party. | M | all | I |

### 3.15 Audit (AUD)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-AUD-01 | Every create, update, delete and command on items, units, categories, partners, documents, tenant settings, prices, leads and tenders shall write an audit entry with entity, id, action, field-level before/after diff, user, request id and time, in the same transaction. | M | R1 | T |
| FR-AUD-02 | Audit history shall be queryable per entity, newest first. | M | R1 | T |
| FR-AUD-03 | Read access to lead personal data shall be audited. | M | R2 | T |

### 3.16 Events, jobs and notifications (NOT)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-NOT-01 | Domain events shall be written to an outbox table in the same transaction as the change, with type, schema version and validated payload. | M | R1 | T |
| FR-NOT-02 | A worker shall publish outbox events at least once within 10 s, retrying with backoff and recording attempts and last error. | M | R3 | T |
| FR-NOT-03 | Event consumers shall cover: emails (auto-reply, alerts, daily digest), site revalidation, PDF/zip pre-rendering, real-time UI events, and (R4) signed webhooks. Consumers shall be idempotent. | M | R3 | T |
| FR-NOT-04 | Background jobs shall use a PostgreSQL queue (`SKIP LOCKED`) with keyed idempotency, exponential backoff (max 5 attempts) and a dead-letter state visible in the admin UI. | M | R3 | T |
| FR-NOT-05 | Jobs whose lock or heartbeat is older than 5 minutes shall be requeued by a reaper. | M | R3 | T |
| FR-NOT-06 | The API shall push per-user server-sent events (`job.done`, `receipt.draft_ready`, `item.low_stock`, `lead.created`, `tender.deadline_soon`, `balance.drift`, …) bridged from the worker through PostgreSQL `LISTEN/NOTIFY`. | S | R3 | T |
| FR-NOT-07 | Scheduled jobs shall run at the cadences in `03 §10` and `04 §7` (Israel time). | M | R3 | T |

### 3.17 Operator support (OPS)

| ID | Requirement | P | Rel | Ver |
| --- | --- | --- | --- | --- |
| FR-OPS-01 | `GET /today` shall return the owner's work queue in a fixed priority order: failed posts, AI drafts awaiting review, leads near or past the response promise, items below reorder point, other open drafts, shipments due today, purchase orders expected this week. Each entry carries the target of its single action. | M | R2 | T |
| FR-OPS-02 | Global search (`GET /search?q=`) shall return up to 5 matches each from items, documents by number, customers and suppliers, in < 300 ms at the load in A-01. | S | R2 | T/A |
| FR-OPS-03 | Notifications (low stock, AI draft ready, new lead, ledger drift, failed job) shall be stored per user with read state, listed newest first, and marked read one by one or all at once; live delivery uses SSE (FR-NOT-06). | S | R3 | T |
| FR-OPS-04 | Admins shall list dead-lettered jobs with their last error and retry or discard each one. | M | R3 | T |
| FR-OPS-05 | Admins shall see backup status: last run, size, result and the date of the last restore drill. | S | R4 | T |
| FR-OPS-06 | Usage-based smart suggestions are a future-phase feature. | C | F | — |

---

## 4. External interface requirements

### 4.1 HTTP API (IF-API)

| ID | Requirement | P | Rel |
| --- | --- | --- | --- |
| IF-API-01 | All endpoints shall be under `/api/v1`, JSON UTF-8, with OpenAPI 3.1 served and a committed snapshot that CI diffs; frontends generate their clients from it. | M | R1 |
| IF-API-02 | Errors shall be RFC 9457 `application/problem+json` with a stable `code` and per-field errors carrying Hebrew and English messages (`Accept-Language` selects `detail`). | M | R1 |
| IF-API-03 | Every creating or command `POST` shall require an `Idempotency-Key` (UUID). Missing → `428`; same key + same body → stored response replayed with `Idempotency-Replayed: true`; same key + different body → `422`; same key still running → `409`. Keys live 48 h. | M | R1 |
| IF-API-04 | Status codes: `201` + `Location` on create, `204` on delete, `200` on commands, `404` for missing, `409` for state/concurrency conflicts, `422` for domain validation, `429` + `Retry-After` for rate limits. | M | R1 |
| IF-API-05 | Lists shall use opaque cursor pagination (`cursor`, `limit` default 50, max 200) and explicit typed filters. | M | R1 |
| IF-API-06 | Every response shall carry `X-Request-Id` (incoming valid UUID honoured). | M | R1 |
| IF-API-07 | Health: `GET /health` (process, no dependencies), `GET /readyz` (DB reachable and schema at the expected migration; from R3 also object storage and worker heartbeat ≤ 60 s), `GET /metrics` (R3, Prometheus format, not public). | M | R1/R3 |
| IF-API-08 | Breaking changes require a new major path (`/api/v2`); additive changes only within `v1`. | M | all |
| IF-API-09 | Public endpoints (`/api/v1/public/*`) shall be the only unauthenticated routes besides health. | M | R2 |

### 4.2 Database (IF-DB)

| ID | Requirement | P | Rel |
| --- | --- | --- | --- |
| IF-DB-01 | PostgreSQL 16 is the only store of record. Schema changes only through reviewed, reversible Alembic migrations. | M | R1 |
| IF-DB-02 | Two roles: a migrator role that owns objects, and an application role that does not own tables and cannot UPDATE/DELETE stock moves. | M | R1 |
| IF-DB-03 | Row-level security shall be enabled **and forced** on every tenant table; the tenant is bound per transaction (`set_config(..., true)`), so a query without a bound tenant returns no rows. | M | R1 |
| IF-DB-04 | Quantities `NUMERIC(18,6)` in base units, money `NUMERIC(14,2)` ILS VAT-exclusive, times `timestamptz`, ids UUIDv7. | M | R1 |
| IF-DB-05 | Data shall survive container replacement and host restart via a named volume, following the README's documented procedure. | M | R1 |
| IF-DB-06 | The database shall initialise itself (migrations + idempotent seed) on first start. | M | R3 |

### 4.3 AI service (IF-AI)

| ID | Requirement | P | Rel |
| --- | --- | --- | --- |
| IF-AI-01 | Endpoints (EX3 extract: the chat-turn streaming endpoints and `GET /health`; the delivery-note endpoint is replaced, see FR-AI-02). Original: `POST /v1/extract/delivery-note` and `GET /health` (R3). Future phase: `classify/tender`, `extract/tender`, `match/tender-narrative`, `summarise/clarification`, `triage/lead`. | M | R3 |
| IF-AI-02 | The AI service is stateless: no database, no file storage. Inputs (text, image bytes or short-lived URLs, candidate lists) are supplied per request. | M | R3 |
| IF-AI-03 | Every response includes `agent`, `prompt_version`, `model`, `usage` (tokens) and `latency_ms`. | M | R3 |
| IF-AI-04 | The backend authenticates to the AI service with a shared secret header; the AI service is not exposed outside the Compose network. | M | R3 |
| IF-AI-05 | The backend calls with a timeout (60 s), one retry on transport errors, and a circuit breaker that stops calls for 60 s after 5 consecutive failures. | M | R3 |

### 4.4 Other integrations

| ID | Interface | Requirement | P | Rel |
| --- | --- | --- | --- | --- |
| IF-EXT-01 | SMTP | Outgoing email via configurable SMTP; Mailpit in development; SPF/DKIM on the sending domain in production. | M | R3 |
| IF-EXT-02 | Object storage | S3-compatible API (MinIO locally); private bucket; signed URLs ≤ 15 min. | M | R2 |
| IF-EXT-03 | Cloudflare Turnstile | Server-side token verification on public writes; a test secret in development. | M | R2 |
| IF-EXT-04 | Landing site | Signed on-demand revalidation webhook. | M | R3 |
| IF-EXT-05 | data.gov.il CKAN | `package_search` to discover resources at startup (alert on change), `datastore_search` to read. | M | F |
| IF-EXT-06 | Accounting provider | Adapter per FR-ACC-01 (Morning/GreenInvoice, Rivhit, Priority or חשבשבת — Q1). | M | R4 |
| IF-EXT-07 | Webhooks | HMAC-signed, retried with backoff, delivery log. | C | R4 |

---

## 5. Non-functional requirements

### 5.1 Performance and capacity (NFR-PER)

| ID | Requirement | Rel | Ver |
| --- | --- | --- | --- |
| NFR-PER-01 | API p95 latency < 300 ms for reads and < 800 ms for document posting, at the load in A-01, on the reference VM. | R3 | A |
| NFR-PER-02 | Public catalog p95 < 100 ms when served from cache; spec/zip downloads are redirects (< 50 ms). | R3 | A |
| NFR-PER-03 | Outbox lag < 10 s at p95. | R3 | A |
| NFR-PER-04 | The full stack (API, worker, DB, AI service with a remote model) shall run within 4 GB RAM. PDF rendering and OCR run only in the worker. | R3 | A |
| NFR-PER-05 | Item search returns in < 200 ms for 2,000 items. | R1 | T |

### 5.2 Reliability and data integrity (NFR-REL)

| ID | Requirement | Rel | Ver |
| --- | --- | --- | --- |
| NFR-REL-01 | **Zero ledger drift**: nightly rebuild must report 0 differences; any drift is treated as a P1 bug. | R1 | T |
| NFR-REL-02 | All mutating requests are idempotent (IF-API-03); retried client requests never create duplicates. | R1 | T |
| NFR-REL-03 | No float arithmetic on quantities or money anywhere in the backend. | R1 | T/I |
| NFR-REL-04 | Failure of the AI service, SMTP, object storage or any tender source shall degrade only the dependent feature; posting and CRUD keep working. | R3 | T |
| NFR-REL-05 | Reminders and deadline alerts depend only on PostgreSQL and the worker. | R4 | T |
| NFR-REL-06 | Availability target 99.5 % monthly during business hours (Sun–Thu 08:00–17:00 Israel); a deploy restart ≤ 10 s is acceptable. | R4 | A |
| NFR-REL-07 | Backups: nightly `pg_dump` to object storage, 30-day retention (RPO 24 h); documented restore with RTO ≤ 4 h (proposed); restore drill quarterly. | R4 | D |
| NFR-REL-08 | Graceful shutdown: in-flight requests complete (≤ 30 s), jobs release their locks. | R3 | T |

### 5.3 Security (NFR-SEC)

| ID | Requirement | Rel | Ver |
| --- | --- | --- | --- |
| NFR-SEC-01 | Defence in depth for tenancy: route-level authorisation **and** database RLS (IF-DB-03). | R1 | T |
| NFR-SEC-02 | Secrets only from environment/secret store; `.env.example` lists every variable without values; secrets never logged or returned. | R1 | T/I |
| NFR-SEC-03 | Strict CORS allow-list (landing and admin origins); HSTS, `X-Content-Type-Options`, `Referrer-Policy`, and a nonce-based CSP for HTML responses. | R2 | T |
| NFR-SEC-04 | Request body size limits per route; JSON depth limits; uploads per FR-FIL-02. | R2 | T |
| NFR-SEC-05 | Public rate limits stored in PostgreSQL (token bucket) with `429` + `Retry-After`. | R2 | T |
| NFR-SEC-06 | Containers run as non-root with read-only root filesystem where possible; images pinned by version. | R1 | I |
| NFR-SEC-07 | `pip-audit` (or equivalent) in CI; Dependabot enabled; no known high/critical vulnerabilities at release. | R3 | I |
| NFR-SEC-08 | Unexpected errors return `500` with only the request id; stack traces never reach clients. | R1 | T |
| NFR-SEC-09 | The AI service is reachable only from the backend (IF-AI-04); model prompts never contain secrets. | R3 | I |

### 5.4 Privacy and compliance (NFR-PRV)

| ID | Requirement | Rel | Ver |
| --- | --- | --- | --- |
| NFR-PRV-01 | Comply with the Israeli Privacy Protection Law (Amendment 13): purpose-limited collection, access audit (FR-AUD-03), 24-month retention for leads (FR-LEA-09), documented database-registration decision. | R4 | I |
| NFR-PRV-02 | No personal data in logs; IPs stored only as salted hashes. | R2 | T/I |
| NFR-PRV-03 | Personal data masked before reaching any model (FR-AI-09). | R3 | T |
| NFR-PRV-04 | Tests, seed data, demos and the recorded video use synthetic data only. | R1 | I |
| NFR-PRV-05 | The backend does not issue bookkeeping documents (CON-08); the compliance reading is confirmed with the business's accountant before launch. | R4 | I |
| NFR-PRV-06 | The tender agent uses only official sources and owned mailboxes and never circumvents access controls (FR-TND-03, FR-TND-15). | R3 | I |

### 5.5 Observability (NFR-OBS)

| ID | Requirement | Rel | Ver |
| --- | --- | --- | --- |
| NFR-OBS-01 | Structured JSON logs with request id, tenant id and user id on every line. | R1 | I |
| NFR-OBS-02 | Metrics: request latency, job queue depth, outbox lag, AI cost per day, ledger drift count, source health. | R3 | I |
| NFR-OBS-03 | Traces across API, DB, HTTP clients and AI calls (OpenTelemetry); exception reporting (Sentry or equivalent, optional). | R4 | I |
| NFR-OBS-04 | Admin UI data for maintenance: dead-lettered jobs, last balance checks, source health, AI spend. | R3 | D |

### 5.6 Maintainability and quality (NFR-MNT)

| ID | Requirement | Rel | Ver |
| --- | --- | --- | --- |
| NFR-MNT-01 | Modular monolith: routers → services → repositories; modules interact only through service interfaces and events; enforced by import-linter in CI. | R1 | T |
| NFR-MNT-02 | ruff (lint + format) and mypy `--strict` pass with no unexplained suppressions. | R1 | T |
| NFR-MNT-03 | Test coverage ≥ 85 % overall and ≥ 90 % on ledger and documents modules. | R1 | T |
| NFR-MNT-04 | Every migration has a working downgrade; CI runs upgrade → downgrade → upgrade on an empty database. | R1 | T |
| NFR-MNT-05 | Architecture decisions recorded as ADRs in `docs/adr/`. | R1 | I |
| NFR-MNT-06 | Dependencies pinned with `uv.lock`, committed. | R1 | I |
| NFR-MNT-07 | AI prompts are versioned files; the version is stored on every output. | R3 | I |

### 5.7 Portability and deployability (NFR-DEP)

| ID | Requirement | Rel | Ver |
| --- | --- | --- | --- |
| NFR-DEP-01 | Backend Dockerfile: multi-stage, non-root, health check, migrations on start (switchable). | R1 | D |
| NFR-DEP-02 | `docker compose up --build` starts DB, API, worker, AI service, object storage and mail catcher from a clean clone after copying `.env.example`. | R3 | D |
| NFR-DEP-03 | Runs on Windows (WSL), macOS and Linux developer machines. | R1 | D |
| NFR-DEP-04 | CI (GitHub Actions): lint, types, tests with PostgreSQL, migration check, Docker build + readiness check, dependency audit, OpenAPI diff; green on the submitted revision. | R3 (R1 partial) | D |
| NFR-DEP-05 | A short runbook covers: start/stop, restart vs reset vs restore, rotating secrets, re-running a failed job, rebuilding balances, recovering from an AI outage. | R3 | I |

### 5.8 Localisation (NFR-L10N)

| ID | Requirement | Rel | Ver |
| --- | --- | --- | --- |
| NFR-L10N-01 | Data is locale-neutral; only messages are localised (Hebrew default, English secondary). | R1 | T |
| NFR-L10N-02 | Hebrew text (names, search, aliases) is stored and searched correctly, including niqqud-free matching and the gershayim forms (״, ׳) as well as ASCII quote substitutes. | R1 | T |
| NFR-L10N-03 | Dates and times are stored in UTC and evaluated for business rules in `Asia/Jerusalem`. | R1 | T |

---

## 6. Quality of AI (QA-AI)

| ID | Requirement | Rel | Ver |
| --- | --- | --- | --- |
| QA-AI-01 | Each agent has an evaluation dataset (≥ 20 synthetic or anonymised cases for EX3; target 30 tender booklets for the extractor) with expected outputs, stored in the repository. | R3 | I |
| QA-AI-02 | An evaluation run records date, model, configuration, prompt version and per-field results, and labels whether a real or deterministic model was used. | R3 | D |
| QA-AI-03 | Tender extractor targets: dates ≥ 98 % exact, amounts ≥ 95 %, threshold-condition recall ≥ 90 %, quote-verification pass rate ≥ 97 %. | R4 | A |
| QA-AI-04 | **Replaced in EX3** by the assistant eval set (`ai-service/evals`). Original: Delivery-note extractor target: ≥ 90 % of lines with correct item and quantity on the evaluation set; 0 % auto-matched below the confidence threshold. | R3 | A |
| QA-AI-05 | A prompt or model change that regresses below target is blocked from merging. | R4 | T |

---

## 7. Course acceptance criteria (traceability)

| Course requirement | Covered by |
| --- | --- |
| EX1: CRUD API with Pydantic validation | FR-CAT-01, FR-PRT-01, FR-DOC-*, IF-API-02/04 |
| EX1: persistent data | IF-DB-01/05, NFR-DEP-01 |
| EX1: tests | NFR-MNT-03, every `T` verification in R1 |
| EX1: backend Dockerfile | NFR-DEP-01 |
| EX1: setup/run/test instructions | NFR-DEP-03, README (per `ex1-backend-spec.md §9.5`) |
| EX2: browser UI integrated with backend, error states | IF-API-01/02, FR-IAM-*, FR-PUB-*, FR-LEA-* |
| EX3: three application services, Pydantic AI | CON-02, FR-AI-01…12, IF-AI-* |
| EX3: Docker Compose, persistent data initialisation | NFR-DEP-02, IF-DB-06 |
| EX3: automated and failure tests | NFR-REL-04, FR-AI-05/06 |
| EX3: basic CI | NFR-DEP-04 |
| EX3: AI evaluation dataset with results | QA-AI-01/02 |
| EX3: runbook, live demo, recorded video | NFR-DEP-05 |
| Recommended: `/health`, lockfile, `.env.example`, no paid calls in tests | IF-API-07, NFR-MNT-06, NFR-SEC-02, CON-05 |

---

## 8. Release summary

| Release | Requirement groups |
| --- | --- |
| **R1 — EX1** | TEN-01…07, 11 · IAM-08 · CAT-01…10 · PRT-01…04 · DOC-01…08 (receipt/shipment/adjustment) · LED-01…11 · AUD-01/02 · NOT-01 · IF-API-01…08 · IF-DB-01…05 · NFR: REL-01…03, SEC-01/02/06/08, MNT-01…06, DEP-01/03, L10N-* |
| **R2 — EX2** | TEN-08…10 · IAM-01…07, 10…12 · CAT-11/12, 14…16 · PRT-05/06 · DOC-09…13, 15 · ORD-01/02/04…10 · QUO-01…05 · LEA-01…03, 05…07, 10…13 · PUB-01/02/04/07 · FIL-01/02 · AUD-03 · OPS-01/02 · IF-API-09 · IF-EXT-02/03 · NFR: SEC-03…05, PRV-02 |
| **R3 — EX3** | DOC-14 · LED-12 · ORD-03 · QUO-06 · LEA-04 · PUB-03…06/08 · FIL-03/04 · AI-01…12 · OPS-03/04 · NOT-02…07 · IF-AI-* · IF-EXT-01/04/05 · IF-DB-06 · NFR: PER-*, REL-04/08, SEC-07/09, PRV-03/06, OBS-01/02/04, MNT-07, DEP-02/04/05 · QA-AI-01/02/04 |
| **R4 — Launch** | IAM-09 · CAT-13 · LED-13/14 · LEA-09 · ACC-* · OPS-05 · IF-EXT-06/07 · NFR: REL-05…07, PRV-01/05, OBS-03 · QA-AI-05 |
| **F — Future** | TND-* · LEA-08 · OPS-06 · IF-EXT-05 · QA-AI-03 (tender extractor targets) |

---

## 9. Open questions

| # | Question | Blocks |
| --- | --- | --- |
| Q1 | Which accounting software issues the business's official delivery notes and invoices, and does it have an API? | FR-ACC-* (R4) |
| Q2 | Email sending domain and provider. | FR-LEA-04, FR-QUO-04 (R3) |
| Q3 | Hosting: single VM with Compose, or managed PostgreSQL + container service? | NFR-REL-06/07 (R4) |
| Q4 | Model provider for real runs and the daily AI budget the business accepts. | FR-AI-08, QA-AI-03 |
| Q5 | Product repository name agreed with the instructor in `EASS-PART-A-2026-X`. | R1 submission |
| Q6 | Confirm the proposed RTO (4 h) and availability target with the owners. | NFR-REL-06/07 |

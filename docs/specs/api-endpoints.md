# Pplus backend — API endpoint reference

**Version:** 1.0 · **Date:** 2026-11-07 · **Scope:** public API for the landing site + the storage-management system. The tender agent is a future phase (§16).
**Sources:** `docs/design/03-backend.md` §6 (v2.2), `docs/specs/backend-requirements.md` (SRS v1.1), `docs/specs/ex1-backend-spec.md`. Where they differ on a detail, the EX1 spec wins for R1 and this file is updated with it.

---

## 0. Conventions (apply to every endpoint)

| Topic | Rule |
| --- | --- |
| Base path | `/api/v1`. All paths below are relative to it. JSON, UTF-8. OpenAPI 3.1 at `/api/v1/openapi.json`, docs at `/api/v1/docs`. |
| Auth | **Public** = no session. **Owner** = signed-in user with role `owner` or `admin`. **Admin** = role `admin` only. **Internal** = Compose network only. In R1, `AUTH_MODE=dev` resolves the seeded admin. |
| Idempotency | Every `POST`, `PUT`, `PATCH` and `DELETE` requires `Idempotency-Key: <uuid>` (missing → `428 idempotency.required`), **except** `/auth/*` and `/events`. Replays return the stored response with `Idempotency-Replayed: true`; same key + different body → `422 idempotency.mismatch`. Keys live 48 h. |
| Versioning | Rows marked **v** require the current `version` in the body; stale → `409 version.conflict` with `{current_version, changed_by, changed_at}`. |
| Status codes | `201` + `Location` on create · `200` on commands and updates · `202` for async jobs · `204` on delete · `302` for redirects to stored files. |
| Errors | RFC 9457 `application/problem+json` with a stable `code` and `errors[]` carrying Hebrew and English messages. Full list: EX1 spec Appendix C. |
| Lists | Cursor pagination `?cursor=&limit=` (default 50, max 200) → `{items, next_cursor}`. Filters are explicit typed query params. |
| Capabilities | A route whose capability is off → `404 capability.off`. |
| Headers | Every response carries `X-Request-Id`. Browser mutations carry the CSRF double-submit token (R2). |

Release key: **R1** = EX1 (9 Nov) · **R2** = EX2 (30 Nov) · **R3** = EX3 (11 Jan) · **R4** = launch · **F** = future phase.

---

## 1. Health and platform

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| GET | `/health` | Public | Process liveness, no dependencies. `{status, version}` | R1 |
| GET | `/healthz` | Public | Alias of `/health` | R1 |
| GET | `/readyz` | Public | DB reachable and schema at head; from R3 also object storage and worker heartbeat ≤ 60 s. AI service health reported, never fails readiness. `503 not_ready` names the failing check | R1 |
| GET | `/openapi.json` · `/docs` | Public | The contract; snapshot diffed in CI | R1 |
| GET | `/metrics` | Internal | Prometheus: latency, queue depth, outbox lag, AI cost/day, drift count | R3 |

## 2. Public API — landing site (`/public/*`)

Unauthenticated, rate-limited, cached. The site never calls anything outside this group.

| Method | Path | Purpose | Rel |
| --- | --- | --- | --- |
| GET | `/public/catalog` | Published items with spec, price tiers, sector tags and **unit hierarchy** (code, name, factor to base), plus categories. ETag, `s-maxage=300` | R2 |
| GET | `/public/products/{slug}` | One published product; unknown or unpublished → `404` | R2 |
| GET | `/public/products/{slug}/spec.pdf` | `302` to the pre-rendered spec sheet; `404` while the first render is pending | R3 |
| GET | `/public/documents` | Tender-kit documents: published and unexpired, with validity dates | R2 |
| GET | `/public/documents/{id}/download` | `302` to a short-lived signed URL; logs `document_downloaded` | R3 |
| GET | `/public/documents.zip` | `302` to the current pre-built zip of all kit documents | R3 |
| GET | `/public/facts` | On-time %, lead time, median response time (business hours), institutions served; facts with n < 20 omitted | R3 |
| GET | `/public/site-content` | Commercial terms, business hours with current open/closed state and next open slot, sector copy, calculator table, permitted case studies | R2 |
| POST | `/public/leads` | RFQ, sample (requires `delivery_address`, ≤ 3 products) or contact, with optional `intent_signals`. Turnstile + honeypot; 10/h per IP, 3/h per email → `429`. Returns `{reference, assigned_name, promise_text}` | R2 |

No public lead lookup in v1 (FR-LEA-07).

## 3. Authentication, users and sessions

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| POST | `/auth/login` | Public | Email + password → TOTP challenge. Throttled per account and IP | R2 |
| POST | `/auth/totp` | Public (challenge) | TOTP code → session cookie + CSRF token | R2 |
| POST | `/auth/logout` | Owner | End the current session | R2 |
| GET | `/auth/me` | Owner | Current user, role, tenant, CSRF token — the app's bootstrap call | R2 |
| GET | `/me` | Owner | Current user (id, email, display name, role) and tenant (id, slug, name). Built ahead of auth in phase B1 (works with `AUTH_MODE=dev`); `/auth/me` adds the CSRF token | R1 |
| GET | `/auth/sessions` | Owner | My active sessions (device, last seen) | R2 |
| DELETE | `/auth/sessions/{id}` | Owner | Revoke one of my sessions | R2 |
| POST | `/auth/recovery` | Public | Recovery code → set a new password and re-enrol TOTP; revokes all sessions | R2 |
| POST | `/invitations` | Admin | Invite by email and role; single-use link valid 24 h | R2 |
| POST | `/invitations/{token}/accept` | Public (token) | Set password, enrol TOTP, receive 10 recovery codes | R2 |
| GET | `/users` | Admin | List users with role and status | R2 |
| PATCH | `/users/{id}` | Admin | Change role or deactivate (revokes sessions); last active admin protected | R2 |
| POST | `/users/{id}/reset-link` | Admin | Single-use 24 h reset link (password + TOTP re-enrolment) | R2 |
| GET | `/api-keys` | Admin | List machine keys (prefix, scopes, last used) | R4 |
| POST | `/api-keys` | Admin | Create a scoped key; secret shown once. Capability `api_webhooks` | R4 |
| DELETE | `/api-keys/{id}` | Admin | Revoke | R4 |

## 4. Tenant configuration

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| GET | `/tenant/shape` | Owner | Capabilities, rules, terminology and per-document field requirements in one call | R1 |
| GET | `/tenant/capabilities` | Owner | Resolved capabilities, profile, manual on/off | R1 |
| PATCH | `/tenant/capabilities` | Admin | `{on?, off?}`; unmet dependency → `422 capability.dependency_missing` | R1 |
| GET | `/tenant/rules` | Owner | Operating rules | R1 |
| PATCH | `/tenant/rules` | Admin | Partial update | R1 |
| GET | `/tenant/profile` | Owner | Business name (he/en), company number, address — printed on documents. No logo until the file store (backlog D3) | R1 |
| PATCH | `/tenant/profile` | Admin | Partial update; `tax_id` check-digit validated; null clears `name_en` / `tax_id` / `address`, never `name_he`. Audited | R1 |
| GET | `/tenant/terminology` | Owner | Terms dictionary | R2 |
| PATCH | `/tenant/terminology` | Admin | Overrides | R2 |
| GET | `/tenant/business-hours` | Owner | Working days/hours, holidays, override state | R2 |
| PUT | `/tenant/business-hours` | Owner | Replace the calendar | R2 |
| POST | `/tenant/business-hours/override` | Owner | Vacation / heavy-load switch `{active, back_on, reason}` | R2 |
| GET | `/tenant/lead-settings` | Owner | Rota, auto-reply template, WhatsApp number | R2 |
| PUT | `/tenant/lead-settings` | Owner | Replace | R2 |
| GET | `/site-content/{key}` | Owner | One site-content block | R2 |
| PUT | `/site-content/{key}` | Owner | Replace a block; triggers site revalidation | R2 |
| GET | `/public-documents` | Owner | All tender-kit documents incl. unpublished and expired | R2 |
| POST | `/public-documents` | Owner | Add (file + validity + publish flag) | R2 |
| PATCH | `/public-documents/{id}` | Owner | Replace file, change validity, publish/unpublish | R2 |

## 5. Catalog

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| GET | `/categories` | Owner | List, sorted | R1 |
| POST | `/categories` | Owner | Create | R1 |
| GET | `/categories/{id}` | Owner | Read | R1 |
| PATCH | `/categories/{id}` | Owner | Update | R1 |
| DELETE | `/categories/{id}` | Owner | `409 category.in_use` if referenced | R1 |
| GET | `/uoms` | Owner | Global units list | R1 |
| POST | `/uoms` | Owner | Create | R1 |
| GET | `/uoms/{code}` | Owner | Read | R1 |
| PATCH | `/uoms/{code}` | Owner | Update | R1 |
| DELETE | `/uoms/{code}` | Owner | `409 uom.in_use` if referenced | R1 |
| GET | `/items` | Owner | List with stock figures. Filters: `q`, `barcode` (exact, ≤ 1), `category_id`, `is_active`, `is_published`, `below_reorder_point` | R1 |
| POST | `/items` | Owner | Create, including the unit hierarchy when display ≠ base | R1 |
| GET | `/items/{id}` | Owner | Item with units and stock | R1 |
| PATCH | `/items/{id}` | Owner · v | Partial update; SKU locked after the first move | R1 |
| DELETE | `/items/{id}` | Owner | Only if never used, else `409 item.in_use` (deactivate instead) | R1 |
| GET | `/items/{id}/units` | Owner | Unit tree with factors | R1 |
| PUT | `/items/{id}/units` | Owner · v | Replace the tree; recomputes factors; posted history untouched | R1 |
| GET | `/items/{id}/availability` | Owner | On hand / reserved / available, base + display, per location | R1 |
| GET | `/items/{id}/moves` | Owner | This item's ledger rows | R1 |
| GET | `/items/{id}/explain` | Owner | The arithmetic behind *available*: reservations, scheduled demand, last 10 moves | R1 |
| POST | `/items/{id}/publish` | Owner | Show on the site; triggers revalidation (R3) | R1 |
| POST | `/items/{id}/unpublish` | Owner | Hide from the site | R1 |
| GET | `/items/{id}/suppliers` | Owner | Linked suppliers (SKU, lead time, min order, preferred) | R2 |
| PUT | `/items/{id}/suppliers` | Owner | Replace links; at most one preferred | R2 |
| POST | `/items/import` | Owner | CSV upload; `dry_run=true` reports row errors without writing | R2 |
| POST | `/items/bulk` | Owner | Reorder point / active / publish for ≤ 500 ids; all-or-nothing | R2 |
| GET | `/items.csv` | Owner | Export with the list filters (UTF-8 + BOM) | R2 |

## 6. Partners

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| GET | `/customers` | Owner | List. Filters: `q`, `kind`, `is_active` | R1 |
| POST | `/customers` | Owner | Create (tax id check-digit validated) | R1 |
| GET | `/customers/{id}` | Owner | Read | R1 |
| PATCH | `/customers/{id}` | Owner | Update | R1 |
| DELETE | `/customers/{id}` | Owner | `409 customer.in_use` if referenced | R1 |
| GET | `/customers/{id}/notes` | Owner | Notes, newest first, with author name. Same under `/suppliers/{id}/notes` (backlog D2) | R1 |
| POST | `/customers/{id}/notes` | Owner | `{body}` (1–2,000 chars); caller is the author. Same for suppliers | R1 |
| DELETE | `/customers/{id}/notes/{note_id}` | Owner | Soft delete; a note of another partner is `404`. Same for suppliers | R1 |
| GET | `/customers/{id}/prices` | Owner | Contract prices with validity | R2 |
| PUT | `/customers/{id}/prices/{item_id}` | Owner | Set a contract price and validity range | R2 |
| GET | `/customers/{id}/last-price?item=` | Owner | Last quoted or sold price with date | R2 |
| GET | `/suppliers` | Owner | List. Filters: `q`, `is_active` | R1 |
| POST | `/suppliers` | Owner | Create | R1 |
| GET | `/suppliers/{id}` | Owner | Read | R1 |
| PATCH | `/suppliers/{id}` | Owner | Update | R1 |
| DELETE | `/suppliers/{id}` | Owner | `409 supplier.in_use` if referenced | R1 |
| GET | `/vehicles` | Owner | The fleet. Filter: `is_active`; each row has `pallet_spots` | R1 (backlog F1) |
| POST | `/vehicles` | Owner | Add a truck: plate, kind, payload kg, inside cargo size | R1 (backlog F1) |
| GET | `/vehicles/{id}` | Owner | Read | R1 (backlog F1) |
| PATCH | `/vehicles/{id}` | Owner | Update; `is_active: false` retires | R1 (backlog F1) |
| DELETE | `/vehicles/{id}` | Owner | `409 vehicle.in_use` if a shipment line names it | R1 (backlog F1) |

A customer's or supplier's history is `GET /documents?partner_id=`.

## 7. Documents — shared commands

Apply to every document kind unless the kind's own section says otherwise.

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| GET | `/documents` | Owner | List. Filters: `kind`, `status`, `partner_id`, `item_id`, `occurred_from/to` | R1 |
| GET | `/documents/{id}` | Owner | One document, typed by `kind`; posted ones include their moves | R1 |
| PATCH | `/documents/{id}` | Owner · v | Edit a draft; `lines` replaces all lines atomically. Not a draft → `409 document.not_draft` | R1 |
| DELETE | `/documents/{id}` | Owner | Delete a draft only | R1 |
| POST | `/documents/{id}/approve` | Owner · v | `draft → approved` when the tenant requires approval | R1 |
| POST | `/documents/{id}/post` | Owner · v | Write to the ledger; allocates the number. `422 stock.negative`, `409 stock.busy`, `422 receipt.deviation_unconfirmed` (R2) | R1 |
| POST | `/documents/{id}/cancel` | Owner · v | Cancel a draft/approved stock document or purchase order | R1 |
| POST | `/documents/{id}/reverse` | Owner | Mirror and post a posted document, once only | R1 |
| GET | `/documents/{id}/attachments` | Owner | List attachments | R2 |
| POST | `/documents/{id}/attachments` | Owner | Add a file in **any** status (e.g. signed delivery copy); append-only | R2 |
| GET | `/documents.csv` | Owner | Export with the list filters | R2 |

## 8. Receiving

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| POST | `/receipts` | Owner | Create a receipt draft (supplier, delivery-note number, lines). With `purchase_order_id`, lines are prefilled with open quantities (R2). Duplicate delivery note → `409 receipt.duplicate_external_ref` | R1 |
| POST | `/receipts/from-photo` | Owner | Multipart photo(s) → `202 {job_id}`; the AI service drafts the receipt | R3 |
| GET | `/jobs/{id}` | Owner | Async job status and result link | R3 |
| POST | `/purchase-orders` | Owner | Create a PO draft; or `{from_items: [...]}` → one draft per preferred supplier with suggested quantities | R2 |
| POST | `/purchase-orders/{id}/send` | Owner | `draft → sent` (email or mark sent) | R2 |
| POST | `/purchase-orders/{id}/close` | Owner | Short-close a partly received PO | R2 |

## 9. Shipping, sales orders and reservations

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| POST | `/shipments` | Owner | Create a shipment draft; with `sales_order_id`, prefilled with unshipped quantities (R2) | R1 |
| GET | `/shipments/{id}/packing-slip.pdf` | Owner | Internal packing slip (תעודת אריזה), never titled תעודת משלוח | R3 |
| GET | `/shipments/{id}/accounting-document` | Owner | Official delivery note from the accounting provider, when connected | R4 |
| POST | `/sales-orders` | Owner | Create a sales-order draft | R2 |
| POST | `/sales-orders/{id}/confirm` | Owner · v | `draft → open`; reserves lines inside the horizon | R2 |
| POST | `/sales-orders/{id}/cancel` | Owner · v | Before shipped; releases every reservation | R2 |
| POST | `/sales-orders/{id}/close` | Owner · v | Short-close a partly shipped order; releases the rest | R2 |
| POST | `/sales-orders/{id}/lines/{line}/reserve-now` | Owner | Force a reservation now (audited) | R2 |
| POST | `/sales-orders/{id}/lines/{line}/release-to-scheduled` | Owner | Back to scheduled demand (audited) | R2 |
| GET | `/reservations?item=` | Owner | Active reservations | R2 |
| DELETE | `/reservations/{id}` | Owner | Release one reservation | R2 |
| GET | `/scheduled-demand?item=` | Owner | Order lines beyond the horizon | R2 |

## 10. Adjustments and counts

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| POST | `/adjustments` | Owner | Create an adjustment draft; reason from the tenant list, notes when the reason requires them | R1 |
| GET | `/adjustment-reasons` | Owner | The editable reason list | R1 |
| POST | `/adjustment-reasons` | Owner | Add a reason | R1 |
| PATCH | `/adjustment-reasons/{code}` | Owner | Rename, `requires_note`, activate/deactivate, sort | R1 |
| DELETE | `/adjustment-reasons/{code}` | Owner | Only if unused, else `409 adjustment_reason.in_use` | R1 |
| POST | `/counts` | Owner | Create a count for a set of items (all, a category, or ABC class) | R2 |
| POST | `/counts/{id}/lines/{line}/count` | Owner | Record one line's per-unit tally from the phone | R2 |
| POST | `/counts/{id}/lines/{line}/recount` | Owner | Open a second tally; the first is kept | R2 |
| POST | `/counts/{id}/post` | Owner · v | Post one adjustment move per differing line | R2 |

## 11. Ledger

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| GET | `/locations` | Owner | Default, system and internal locations (`parent_id`, `include_retired` filters) | R1 |
| GET · POST · PATCH | `/locations[/{id}]` | Owner | Warehouses/areas: create, rename, retire (refused while stocked), reactivate — `locations` capability | R2 |
| GET | `/warehouses` · `/warehouses/{id}/layout` | Owner | Warehouses and their floor plan (warehouse map) — `locations` capability | R2 |
| PUT | `/warehouses/{id}/layout` **v** | Owner | Save the floor plan; creates/retires rack-slot locations | R2 |
| GET | `/stock/balances` | Owner | On-hand per item × location under a location, one call | R2 |
| POST | `/transfers` | Owner | Internal → internal move document (slot to slot) | R2 |

Contract details for the warehouse map rows: `docs/specs/warehouse-map-api.md`.
| GET | `/moves` | Owner | The ledger. Filters: `item_id`, `document_id`, `document_kind`, `user_id`, `location_id`, `occurred_from/to` | R1 |
| GET | `/moves.csv` | Owner | Export with the same filters | R2 |
| POST | `/admin/ledger/rebuild` | Admin | Rebuild balances from the ledger and report drift; never auto-corrects | R1 |
| GET | `/admin/ledger/checks` | Admin | Last 20 balance checks | R1 |

## 12. Quotes

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| POST | `/quotes` | Owner | Create a quote; optional `from_lead_id` copies the lead's lines; prices from contract → last price → tier | R2 |
| POST | `/quotes/{id}/send` | Owner · v | Render the PDF, email it, stamp the lead's first response | R2 (stamp) / R3 (PDF, email) |
| POST | `/quotes/{id}/accept` | Owner · v | Create the sales order and record the customer's prices | R2 |
| POST | `/quotes/{id}/reject` | Owner · v | Mark rejected | R2 |
| GET | `/quotes/{id}.pdf` | Owner | The stored PDF | R3 |

Quote edits use `PATCH /documents/{id}`; the list is `GET /documents?kind=quote`.

## 13. Leads

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| GET | `/leads` | Owner | Inbox. Filters: `status`, `kind`, `assigned_to`, `org_kind`; includes the live business-minutes timer | R2 |
| GET | `/leads/{id}` | Owner | One lead with intent signals and matched customer history (read is audited) | R2 |
| PATCH | `/leads/{id}` | Owner | Assign, change status | R2 |
| POST | `/leads/{id}/log-contact` | Owner | Record a phone/WhatsApp contact; stamps first response if first | R2 |
| POST | `/leads/{id}/reply` | Owner | Plain email reply; does not stop the response clock | R2 |
| POST | `/leads/{id}/send-samples` | Owner | Create a no-charge shipment draft linked to the lead | R2 |

## 14. Files, work queue, search, notifications, events

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| POST | `/files` | Owner | Presigned direct upload; validated by magic bytes and size on completion | R2 |
| GET | `/files/{id}` | Owner | `302` to a short-lived signed URL | R2 |
| GET | `/today` | Owner | Work queue in fixed priority order, each entry with its action target | R2 |
| GET | `/search?q=` | Owner | Up to 5 each: items, documents by number, customers, suppliers | R2 |
| GET | `/notifications` | Owner | My notifications, newest first, with read state | R3 |
| POST | `/notifications/{id}/read` | Owner | Mark one read | R3 |
| POST | `/notifications/read-all` | Owner | Mark all read | R3 |
| GET | `/events` | Owner | Server-sent events: `job.done`, `receipt.draft_ready`, `item.low_stock`, `item.short_for_scheduled`, `lead.created`, `balance.drift` | R3 |
| GET | `/audit?entity=&entity_id=` | Owner | Field-level history of one record | R1 |

## 15. Administration

| Method | Path | Auth | Purpose | Rel |
| --- | --- | --- | --- | --- |
| GET | `/admin/jobs?status=dead` | Admin | Dead-lettered jobs with last error | R3 |
| POST | `/admin/jobs/{id}/retry` | Admin | Requeue | R3 |
| POST | `/admin/jobs/{id}/discard` | Admin | Drop it | R3 |
| POST | `/admin/idempotency/purge` | Admin | Delete idempotency rows older than 48 h (scheduled job from R3) | R1 |

Not yet specified (R4): accounting-provider settings, backup status (waits for the hosting decision), webhook subscriptions.

## 16. Future phase — tender agent

No endpoints are scheduled. When the tender agent resumes, its API needs to cover: tender list and detail, status changes (follow / ignore), field verification, go/no-go decision, submission checklist, manual intake by link or PDF, the business profile, sources and their health, re-matching, and a per-user calendar feed. See `docs/specs/use-cases.md`, section *Tender agent*.

## AI service (internal, not part of the backend's public contract)

The backend calls the separate `ai-service` over the Compose network with a shared-secret header.

| Method | Path | Purpose | Rel |
| --- | --- | --- | --- |
| POST | `/v1/extract/delivery-note` | Photo(s) + catalog snapshot → `ReceiptDraft` | R3 |
| GET | `/health` | Liveness | R3 |

---

## Totals

| Group | Endpoints | R1 | R2 | R3 | R4 |
| --- | --- | --- | --- | --- | --- |
| Health and platform | 6 | 5 | — | 1 | — |
| Public API | 9 | — | 5 | 4 | — |
| Auth, users, sessions | 15 | — | 12 | — | 3 |
| Tenant configuration | 17 | 5 | 12 | — | — |
| Catalog | 27 | 22 | 5 | — | — |
| Partners | 13 | 10 | 3 | — | — |
| Documents (shared) | 11 | 8 | 3 | — | — |
| Receiving | 6 | 1 | 3 | 2 | — |
| Shipping, sales orders, reservations | 12 | 1 | 9 | 1 | 1 |
| Adjustments and counts | 9 | 5 | 4 | — | — |
| Ledger | 5 | 4 | 1 | — | — |
| Quotes | 5 | — | 4 | 1 | — |
| Leads | 6 | — | 6 | — | — |
| Files, queue, search, notifications, events | 9 | 1 | 4 | 4 | — |
| Administration | 4 | 1 | — | 3 | — |
| **Total** | **154** | **63** | **71** | **16** | **4** |

`/openapi.json` and `/docs` are counted as two endpoints. `/quotes/{id}/send` is counted in R2.

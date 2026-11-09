# Design documents

Design specifications for the three product surfaces and the shared backend. Each document is written to be built from directly: it names the screens, states, data contracts, and quality bars, and it cites the research in `docs/research/` that justifies each decision.

| File | Covers | Primary reader |
| --- | --- | --- |
| [00-design-system.md](00-design-system.md) | Shared foundations: brand direction, color/type/spacing tokens, RTL rules, accessibility floor, component vocabulary, performance budgets | Everyone building UI |
| [01-landing-page.md](01-landing-page.md) | Customer-facing B2B site for procurement managers: pages, sections, copy, quote basket, tender kit, SEO, analytics | Frontend |
| [02-storage-management-ui.md](02-storage-management-ui.md) | Owner-facing warehouse/inventory application: navigation, every screen, document flows, AI-assisted receiving, mobile | Frontend |
| [03-backend.md](03-backend.md) | Unified FastAPI backend and the separate AI service: modules, data model, command API, Pydantic/Pydantic AI usage, reliability, security, ops | Backend |
| [04-contracts-agent.md](04-contracts-agent.md) | Tender-finding agent: sources, pipeline, extraction and matching with Pydantic AI, tracking loop, reminders, agent UI | Backend + Frontend |

## Reading order

1. `00-design-system.md` — the vocabulary everything else uses.
2. `03-backend.md` — the data model; the two UIs and the agent are views and producers of it.
3. The surface you are building.

## Ground rules that apply to every document

- **One source of truth.** The public site, the management app and the agent read the same catalog, the same stock ledger and the same documents. The research found 69% of buyers hit contradictions between a website and a sales rep; a shared backend is how we never contradict ourselves.
- **Hebrew-first, RTL-first.** English is a secondary locale, never the layout baseline.
- **Numbers over adjectives.** Copy states a measurable fact ("quote within 2 business hours") or it is cut.
- **Nothing is written to the ledger or submitted to a tender without a person approving it.** AI produces drafts, scores and summaries; people post, decide and sign.
- **Production floor, not demo floor.** Every screen has loading, empty, error and permission states; every public page meets WCAG 2.1 AA and Israeli accessibility regulations (IS 5568); every API call is idempotent where it mutates.

## Status

| Doc | Status | Last reviewed |
| --- | --- | --- |
| 00 | Draft v2 (audit patches applied) | 2026-11-05 |
| 01 | Draft v2 (audit patches applied) | 2026-11-05 |
| 02 | Draft v2 (audit patches applied) | 2026-11-05 |
| 03 | Draft v2.2 (site + storage gaps closed) | 2026-11-07 |
| 04 | Draft v2 — **future phase** | 2026-11-07 |

## Change v2.1 → v2.2 (2026-11-07)

Focus set on the public API for the landing site and the storage-management system; the tender agent (`04`) moved to a future phase. The use-case validation (`docs/specs/use-cases.md`) found actions designed in the UI with no requirement or endpoint; for those two areas they are now specified: item–supplier link, bulk edit, CSV export, exact barcode lookup, editable adjustment reasons, purchase-order and sales-order lifecycles, attachments on posted documents, recount, sample requests, lead settings, a customers screen, account recovery and user management, the Today queue, global search, persisted notifications and failed-job retry. Removed from v1: public lead lookup, magic-link sign-in, per-user pinned items.

## Change v2 → v2.1 (2026-11-07)

The Pydantic AI agents moved out of the backend into a separate stateless `ai-service` (`03 §2, §8, §11–13`): the course requires the AI to be an independent application service, and it isolates slow, failure-prone model calls from the process that owns the ledger. The backend keeps all persistence and every deterministic check (quote verification, tender findings). Full requirements: `docs/specs/backend-requirements.md`.

## Changes from the architectural audit (v1 → v2)

An external architectural and design audit of Draft v1 (`Pplus Architectural & Design Audit Report`, 5 Nov 2026) raised 19 findings. All were accepted; two were re-graded in severity (weight receiving and contract pricing are P1 pending confirmation with the owners). Applied in the audit's priority order:

| Audit ref | Where | What changed |
| --- | --- | --- |
| P0-1 | `03 §4–5`, `02 §6.2` | Units of measure are a hierarchy anchored to the base unit (`item_uom.factor_to_base`), not pairwise conversions; `uom_factor_snapshot` stored on every line and move so history renders as posted; optional weight (ק״ג) receiving with tolerance. |
| P0-2 | `03 §5` | Balance posting upserts missing rows, aggregates deltas per balance key, locks in sorted order with `FOR UPDATE NOWAIT`. Fixes the first-receipt false `409` and the two-document deadlock. |
| P0-3 | `02 §7.2`, `03 §4–5, §10` | Time-phased reservations: a reservation horizon (14 days); later order lines are scheduled demand that feeds reorder maths without reducing today's availability; daily activation job. |
| P0-4 | `02 §7.6`, `03 §4, §6` | Formal quote (הצעת מחיר) document with number, validity, VAT, PDF; customer price memory (`customer_price`); quote → sales order. "First response" redefined as quote sent or contact logged. |
| P0-5 | `02 §7.3`, `03 §9` | Official delivery notes are issued through the accounting provider's API or replaced by an internal packing slip (תעודת אריזה); the app does not produce bookkeeping documents. Accounting integration is now a prerequisite question. |
| P0-6 | `04 §4.3`, `03 §8` | Whole-document extraction with page markers (section-mapped windowing only for very large booklets); deterministic verification that every cited quote exists on the cited page. |
| P1-1 | `00 §2–3, §7–8` | Drawer anchored to `inset-inline-end`; Hebrew display line-heights 1.22/1.25; `SpecDimension` primitive with an LTR island so `75×90` cannot flip; comma-separated ILS via `Intl`; `--color-control` (4.3:1) for all control borders. |
| P1-2 | `01 §3–5, §7`, `03 §6, §10` | Catalog table consolidated to nine columns; business-hours calendar with holidays and a vacation override drives the promise strip, the lead timer and the public KPI; spec PDFs and the tender-kit zip are pre-rendered by the worker and only redirected to. |
| P1-3 | `02 §7.5` | Multi-unit count card (pallets + cartons + rolls summed by the app). |
| P1-4 | `03 §3, §4, §6, §9, §10` | RLS scoped per transaction with separate app/migrator roles and `FORCE ROW LEVEL SECURITY`; job reaper on stale `locked_at`; worker → API SSE bridge via `LISTEN/NOTIFY`; ClamAV dropped in favour of strict typing and re-encoding. |
| P1-5 | `04 §4.3–4.4, §7` | `samples`, `minimum_commitment_pct`, `indexation_mechanism`, `dedicated_emergency_stock_required` in `TenderFacts` with matching deterministic checks and a samples reminder; clarifications applied as atomic `FactPatch`es that preserve untouched verifications. |
| P2-1 | `00 §6`, `01 §4.1, §8` | Physical-premises paragraph in the accessibility statement; bin-volume vocabulary and quick-filter chips in the spec finder. |
| — | `02 §9`, `02 §11` | Contract/last-price surfacing on quotes; vacation override reachable from Today and mobile. |

Open questions that block implementation are collected at the end of each document under **Open questions**.

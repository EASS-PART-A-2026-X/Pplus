# Pplus MCP server

Internal FastMCP service that exposes the Pplus backend REST API as MCP tools for the AI
assistant. It is stateless: every request carries the caller's delegation token and execution
context in its headers, and the server calls the backend as that user.

## Commands

`make install` · `make lint` · `make type` · `make test` · `make check` · `make dev`
(`make lock` prints how to resolve `uv.lock` against public PyPI.)

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `BACKEND_URL` | `http://api:8000` | Base URL of the backend API |
| `PREVIEW_SECRET` | (required) | Secret shared with ai-service |
| `PORT` | `8200` | Listen port |
| `ADJUST_MULTI_MAX_LINES` | `20` | Most lines on one `adjust_stock_multi` approval card |

## Endpoints

- `POST /mcp` — MCP streamable HTTP (stateless).
- `GET /health` — `{"status":"ok"}`, used by the container healthcheck.
- `POST /internal/preview` — not an MCP tool. Body `{"tool": str, "args": {...}}`, headers
  `Authorization: Bearer <delegation token>` and `X-Preview-Secret` (must equal `PREVIEW_SECRET`;
  an empty configured secret rejects everything). Returns `200` with the deterministic
  `{title_he, title_en, lines: [{label_he, before, after}], bound_versions, invalidates,
  confirm_label_he, danger}` for the write tool, built from backend `GET` calls only. A bad secret is `403`;
  invalid arguments or an id that does not resolve is `422 {code, message_he}` (`validation.failed`
  or `not_found`), so no approval card is offered. An unreachable backend is `503
  backend.unavailable`.

## Tools (56)

Every tool declares `meta.group` (`core`, `items`, `stock`, `documents`, `partners`, `setup`,
`reports`); `core` is the seven reads that are always loaded. Irreversible document tools also carry
`meta.irreversible`.

- core: `search_items` (name, barcode, category, published, active), `get_item`, `get_stock`,
  `search_partners`, `search_documents` (+ item, until), `get_document`, `today_summary`.
- reads: `explain_stock`, `list_low_stock`, `list_moves` (+ document, kind, location, until),
  `get_location_stock`, `list_lots`, `list_categories`, `list_locations`, `list_units`,
  `list_adjustment_reasons`, `list_vehicles`, `list_docks`, `get_business_rules` (read only),
  `get_partner`, `list_partner_notes`, `get_partner_summary`, `get_audit_history`,
  `get_ledger_check`, `who_am_i`.
- writes (always an approval card): `create_item`, `update_item`, `update_item_units`,
  `publish_item`, `unpublish_item`, `adjust_stock`, `adjust_stock_multi`, `create_receipt`,
  `create_shipment`, `create_transfer` (notes, delivery-note number, date), `update_draft_document`,
  `approve_document`, `post_document`, `cancel_document`, `reverse_document`, `create_customer`,
  `create_supplier`, `update_partner`, `add_partner_note`, `create_vehicle`, `update_vehicle`,
  `set_truck_dock`, `clear_truck_dock`, `create_location`, `update_location`, `create_category`,
  `update_category`, `create_uom`, `update_uom`, `create_adjustment_reason`,
  `update_adjustment_reason`.

Never exposed: deletes of data (deactivate instead; the only DELETE is the reversible `clear_truck_dock`), users, roles, permissions, tenant
capabilities, business profile and rules writes, ledger rebuild, idempotency purge, layout save,
delivery-note scan, secrets. `danger: true` cards (post, cancel, reverse, deactivate an item or a
partner) carry a bilingual warning line and the confirm label "אישור פעולה בלתי הפיכה"; ai-service
refuses to batch them with another write.

## Tool result codes

Write tools return `{ok, id, document_number, error: {code, message_he}, invalidates}`. Besides the
backend's Appendix C codes, `error.code` can be `backend.unavailable`. It is generated here and is
not a backend code. It means the backend timed out or sent an unreadable reply after the draft was
created, so the document may or may not have been posted. In that case `invalidates` includes
`stock` as well as `documents` when the failure happened at the post step.

## Request headers

`Authorization: Bearer <delegation token>`; for write tools also
`X-Assistant-Conversation-Id`, `X-Assistant-Tool-Call-Id` and `X-Assistant-Bound-Versions`
(JSON object). Idempotency keys are derived deterministically (`uuid5`) from the conversation id,
tool call id and step, so a retried call replays instead of writing twice.

## How it is tested

The unit tests run against `httpx.MockTransport` and the OpenAPI conformance harness (every
backend call is checked against the backend's OpenAPI snapshot), not against a real backend. The
real path (token, scope, preview, write, replay) is covered by `scripts/stack_smoke.py`, which CI
runs as the `stack-smoke` job. The `uuid5` replay of derived idempotency keys against a real
backend is covered only in parts: the smoke test replays an approved decision, and the unit tests
check the derived keys.

## Regenerating uv.lock

Resolve against public PyPI, off the private network:
`UV_NO_CONFIG=1 uv lock --default-index https://pypi.org/simple`.

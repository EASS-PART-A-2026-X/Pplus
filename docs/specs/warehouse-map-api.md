# Warehouse map — API contract (backlog W1–W4, W7–W9)

**Status:** v1, 2026-11-10 · **Migration:** `0007_warehouse_map` · **Consumers:** admin SPA `/warehouse` (`apps/admin/src/features/warehouse/`)

This is the server side of the 3D warehouse map. It replaces the per-device `localStorage` keys (`pplus.warehouse.sites.v1`, `pplus.warehouse.layout.v2`) and the client's derived "≈" per-slot quantities with shared, ledger-backed data. Every route below lives under `/api/v1`, follows the API conventions of the EX1 spec §4.4 (problem+json, `Idempotency-Key` on mutations, decimals as strings) and needs the **`locations` capability** (off → `404 capability.off`; turn it on with `PATCH /tenant/capabilities {"on": ["locations"]}`). The admin app can read `GET /tenant/shape` → `capabilities` and keep its local mode while `locations` is off.

## Model

| Concept | Server representation |
| --- | --- |
| Warehouse (site, W8) | An active `internal` **root** location (`parent_id = null`). The tenant's default location (`מחסן ראשי`) is the first warehouse. More: `POST /locations {name, code?}`. |
| Floor plan (W1, W9) | One `warehouse_layout` row per warehouse: size, zones, racks, docks, fixtures (with `locked`), `slot_capacity`, plus an optimistic `version`. |
| Slot (W2) | An `internal` child location of the warehouse with `rack_id`, `level`, `bay` (1-based), `code` = `name` = `{rack.code}-{level}-{bay:02d}` (e.g. `A-01-2-03`, same as the UI's `slotCode`). Created, renamed, retired and reactivated **by the layout PUT** — never directly. |
| Putaway plan / reservation (W7) | `slot_assignment`: slot → item, one item per slot. Sent and returned as `plan.assign` (`"rack_id/level/bay" → item_id`, the UI's `slotKey`). Dropped automatically when the item is deleted. |
| Quantity per slot (W3) | Real `stock_balance` rows per slot location, read in one call with `GET /stock/balances`. |
| Moving a pallet (W4) | A `transfer` document (internal → internal), posted through the ledger like every other document. |

## Endpoints

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/locations?parent_id=&include_retired=` | Now returns `code, is_active, retired_at, rack_id, level, bay`. Retired locations hidden unless `include_retired=true`. Not capability-guarded (existing route). |
| GET | `/locations/{id}` | One location, active or retired. |
| POST 🔑 | `/locations` | `{name, parent_id?, code?}` → `201`. Root = new warehouse; otherwise an area under an active internal location. |
| PATCH 🔑 | `/locations/{id}` | `{name?, code?, is_active?}`. Retire (`is_active=false`) cascades to active children; refused with `409 location.not_empty` while any holds stock. Default/system locations and slots → `409 location.protected`. |
| GET | `/warehouses` | Active warehouses with `layout_version` (null = no plan saved yet). |
| GET | `/warehouses/{location_id}/layout` | `LayoutOut`; `404 not_found` (`detail = "warehouse_layout"`) before the first save. |
| PUT 🔑 v | `/warehouses/{location_id}/layout` | Body `{version, plan}`; `version = 0` creates. Reconciles slots, replaces assignments, bumps `version`. |
| GET | `/stock/balances?location_id=&item_id=&include_children=true` | Non-zero on-hand per item × location under the location (lots summed), base and display units. |
| POST 🔑 | `/transfers` | Transfer draft; post with `POST /documents/{id}/post {version}`. |
| POST 🔑 | `/receipts`, `/shipments` | Lines optionally carry `location_to_id` (receipt: putaway slot) / `location_from_id` (shipment: pick slot). Without them the default location is used, as before. |

### `plan` (request and response)

```json
{
  "width": "40", "depth": "24", "slot_capacity": "40",
  "zones":    [{"id": "z1", "name": "אחסון", "color": "#4f7cac", "x": "10", "z": "6", "w": "20", "d": "10"}],
  "racks":    [{"id": "a-01", "code": "A-01", "zone_id": "z1", "kind": "rack", "x": "8.5", "z": "6", "rot": 0, "bays": 6, "levels": 3}],
  "docks":    [{"id": "d1", "label": "רמפה 1", "x": "6"}],
  "fixtures": [{"id": "f1", "kind": "pillar", "x": "10", "z": "12", "rot": 0, "label": null, "locked": true}],
  "assign":   {"a-01/1/1": "<item uuid>"}
}
```

Mapping from the UI `Layout`: `slotCapacity → slot_capacity`, `zoneId → zone_id`; geometry is metres. Numbers may be sent as JSON numbers or strings; responses return decimal **strings** (API-wide rule: no binary floats). `rot` ∈ {0, 90, 180, 270}; `bays` 1–14, `levels` 1–6; rack/zone/dock/fixture ids are unique and may not contain `/`. Fixture `kind` is an open lower-case code (new UI kinds need no backend change). The combined multi-site view (`Layout.sites`) is client-side only and is not stored.

### `LayoutOut`

`{location_id, version, plan, slots: [{key, location_id, rack_id, level, bay, code}], updated_at, updated_by}` — `slots` maps every UI `slotKey` to its location id, so `GET /stock/balances` rows (by `location_id`) map back onto slots.

### Rules and errors

| Situation | Response |
| --- | --- |
| Stale `version` on PUT | `409 version.conflict` `{current_version, changed_by, changed_at}` — reload and re-apply |
| A removed rack / level / bay still holds stock | `409 location.not_empty` `{location_id, item_ids}` — move the stock out with a transfer first (the UI already refuses this locally: "פנו אותם קודם") |
| Duplicate id, `assign` key not on a rack, unknown item | `422 validation.failed` with `errors[].loc` pointing into `plan` |
| Location is not an active internal root | `422 location.not_warehouse` |
| Line / transfer location is retired / not internal / unknown | `422 location.inactive` / `422 location.not_internal` / `404 not_found` |
| Transfer would empty a slot below zero | `422 stock.negative` `{item_id, location_id, resulting_on_hand}` |

A removed rack's slots are **retired**, not deleted (moves reference them); adding the same rack id back reactivates the same slot ids, so their history continues. Postings lock their line locations `FOR SHARE` and a layout PUT locks the slots `FOR UPDATE`, both in id order, so a slot cannot be retired while a posting is putting stock into it.

## Switching the admin app (suggested order)

1. If `locations` is on: `GET /warehouses`; for each, `GET /warehouses/{id}/layout` (404 → keep the local template, mark it a proposal). Save with `PUT` carrying the last `version`.
2. Replace `distribute()` with `GET /stock/balances?location_id=<warehouse>` and `LayoutOut.slots` (location id → slot key). Drop the "≈" marker for slots that have real rows.
3. Dragging a pallet: `POST /transfers` (one line, `location_from_id` → `location_to_id`) then `POST /documents/{id}/post`.
4. Receiving into a slot: send `location_to_id` per receipt line (suggest the slot from `plan.assign`).
5. Regenerate types: `npm run api:types` in `apps/admin` after the backend runs with this revision.

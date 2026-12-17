"""Compact, model-facing projections of backend payloads. Never raw API responses.

Versions, audit timestamps and other bookkeeping stay out: the model must not see them.
"""

from __future__ import annotations

import json
from decimal import Decimal
from typing import Any


def _pick(raw: dict[str, Any], keys: tuple[str, ...]) -> dict[str, Any]:
    return {key: raw[key] for key in keys if key in raw}


def compact_category(raw: dict[str, Any]) -> dict[str, Any]:
    return _pick(raw, ("id", "slug", "name_he"))


def _stock_text(stat: dict[str, Any], base: str) -> str:
    """ "3600 unit = 6 cartons": both figures in one phrase, so an answer can quote either."""
    shown = Decimal(str(stat["on_hand_display"]))
    unit = str(stat["display_uom_code"])
    plural = "" if shown == 1 or unit == base else "s"
    base_part = format(Decimal(str(stat["on_hand"])), "f")
    if unit == base:
        return f"{base_part} {base}"
    return f"{base_part} {base} = {format(shown, 'f')} {unit}{plural}"


def compact_item(raw: dict[str, Any]) -> dict[str, Any]:
    """Stock is in base units; ``on_hand_text`` is the same stock in the item's display unit."""
    stat = raw["stat"]
    on_hand = Decimal(str(stat["on_hand"]))
    reorder = Decimal(str(raw["reorder_point"]))
    out: dict[str, Any] = {
        "id": raw["id"],
        "sku": raw["sku"],
        "name_he": raw["name_he"],
        "base_unit": raw["base_uom_code"],
        "on_hand": str(stat["on_hand"]),
        "on_hand_text": _stock_text(stat, raw["base_uom_code"]),
        "reorder_point": str(raw["reorder_point"]),
        "published": raw.get("is_published"),
    }
    if on_hand < reorder:
        out["below_reorder_by"] = format(reorder - on_hand, "f")
    return out


def compact_move(raw: dict[str, Any]) -> dict[str, Any]:
    return _pick(
        raw,
        (
            "id",
            "item_id",
            "occurred_at",
            "qty_base",
            "qty_display",
            "uom_code",
            "document_kind",
            "document_number",
            "location_from_id",
            "location_to_id",
            "reason_code",
        ),
    )


def compact_stock(raw: dict[str, Any]) -> dict[str, Any]:
    return _pick(
        raw,
        (
            "item_id",
            "base_uom_code",
            "display_uom_code",
            "on_hand",
            "reserved",
            "available",
            "on_hand_display",
            "reserved_display",
            "available_display",
            "locations",
        ),
    )


def compact_explain(raw: dict[str, Any]) -> dict[str, Any]:
    return {
        "available": raw["available"],
        "available_display": raw["available_display"],
        "arithmetic": raw["arithmetic"],
        "reservations": raw["reservations"],
        "last_moves": [compact_move(m) for m in raw["last_moves"]],
    }


def _compact_line(raw: dict[str, Any]) -> dict[str, Any]:
    return _pick(
        raw,
        (
            "line_no",
            "item_id",
            "qty",
            "uom_code",
            "qty_base",
            "location_from_id",
            "location_to_id",
            "note",
        ),
    )


def compact_document(raw: dict[str, Any]) -> dict[str, Any]:
    """Works for a list row (``partner_id``, ``line_count``) and a full document (``lines``)."""
    out = _pick(
        raw,
        (
            "id",
            "kind",
            "status",
            "display_number",
            "external_ref",
            "occurred_at",
            "posted_at",
            "notes",
            "line_count",
        ),
    )
    partner = raw.get("partner_id") or raw.get("supplier_id") or raw.get("customer_id")
    if partner is not None:
        out["partner_id"] = partner
    if "lines" in raw:
        out["lines"] = [_compact_line(line) for line in raw["lines"]]
    return out


def compact_partner(raw: dict[str, Any], kind: str) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": raw["id"],
        "name": raw["name"],
        "kind": kind,
        "is_active": raw["is_active"],
    }
    if kind == "customer":
        out["sector"] = raw.get("kind")
        out["tax_id"] = raw.get("tax_id")
    else:
        out["lead_time_days"] = raw.get("lead_time_days")
    out["contacts"] = [
        _pick(c, ("name", "role", "phone", "email")) for c in raw.get("contacts", [])
    ]
    return out


def compact_location(raw: dict[str, Any]) -> dict[str, Any]:
    return _pick(
        raw, ("id", "name", "code", "kind", "parent_id", "is_default", "is_active", "is_system")
    )


def compact_unit(raw: dict[str, Any]) -> dict[str, Any]:
    """Global ``/uoms`` row (``code``) or per-item ``/units`` node (``uom_code`` + factors)."""
    if "uom_code" in raw:
        return {
            "code": raw["uom_code"],
            "parent_uom_code": raw["parent_uom_code"],
            "factor_to_parent": raw["factor_to_parent"],
            "factor_to_base": raw["factor_to_base"],
        }
    return _pick(raw, ("code", "name_he", "precision", "is_weight"))


def compact_reason(raw: dict[str, Any]) -> dict[str, Any]:
    return _pick(raw, ("code", "name_he", "requires_note"))


def compact_vehicle(raw: dict[str, Any]) -> dict[str, Any]:
    return _pick(
        raw,
        (
            "id",
            "name",
            "plate",
            "kind",
            "payload_kg",
            "cargo_length_m",
            "cargo_width_m",
            "cargo_height_m",
            "pallet_spots",
            "driver_name",
            "is_active",
        ),
    )


def compact_balance(raw: dict[str, Any], names: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """A stock-balance row; ``names`` maps item id to the item (sku, name) when it is known."""
    out: dict[str, Any] = {"item_id": raw["item_id"]}
    known = names.get(str(raw["item_id"]))
    if known is not None:
        out["sku"] = known["sku"]
        out["name_he"] = known["name_he"]
    out["on_hand"] = raw["on_hand"]
    out["on_hand_display"] = raw["on_hand_display"]
    out["display_uom_code"] = raw["display_uom_code"]
    return out


def compact_note(raw: dict[str, Any]) -> dict[str, Any]:
    """Note text is user data (fenced by the caller); the author is a name, never a user id."""
    return _pick(raw, ("id", "body", "author_name", "created_at"))


def compact_dock(raw: dict[str, Any], vehicles: dict[str, dict[str, Any]]) -> dict[str, Any]:
    out = _pick(raw, ("dock_id", "document_id", "document_number", "document_date", "partner_name"))
    vehicle = vehicles.get(str(raw["vehicle_id"]))
    out["vehicle_id"] = raw["vehicle_id"]
    if vehicle is not None:
        out["vehicle_name"] = vehicle.get("name")
        out["plate"] = vehicle.get("plate")
    return out


MAX_DIFF_CHARS = 400


def compact_audit(raw: dict[str, Any]) -> dict[str, Any]:
    """An audit event without user ids or request ids: when, what, and whether via the assistant."""
    out = _pick(raw, ("at", "action", "entity", "via"))
    diff = json.dumps(raw.get("diff") or {}, ensure_ascii=False, default=str)
    out["diff"] = diff if len(diff) <= MAX_DIFF_CHARS else diff[:MAX_DIFF_CHARS] + "..."
    return out

# ruff: noqa: RUF001, E501
"""A small fake backend: two similar bags, a roll item, partners and the standard lookups."""

from __future__ import annotations

from typing import Any

import httpx

from tests.conftest import Responses

BAG28 = "018f0000-0000-7000-8000-000000000001"
BAG40 = "018f0000-0000-7000-8000-000000000002"
ROLL = "018f0000-0000-7000-8000-000000000003"
SUP = "018f0000-0000-7000-8000-000000000030"
CUS = "018f0000-0000-7000-8000-000000000031"
LOC_A = "018f0000-0000-7000-8000-000000000041"
LOC_B = "018f0000-0000-7000-8000-000000000042"
CAT = "018f0000-0000-7000-8000-000000000100"
DOC = "018f0000-0000-7000-8000-000000000050"


def item(
    item_id: str,
    sku: str,
    name: str,
    *,
    base: str = "unit",
    display: str = "carton",
    on_hand: str = "7500",
    shown: str = "30",
    reorder: str = "5000",
    version: int = 3,
) -> dict[str, Any]:
    return {
        "id": item_id,
        "sku": sku,
        "name_he": name,
        "name_en": None,
        "base_uom_code": base,
        "display_uom_code": display,
        "category_id": CAT,
        "reorder_point": reorder,
        "safety_stock": "0",
        "is_active": True,
        "is_published": True,
        "barcode": None,
        "lead_time_days": 1,
        "version": version,
        "stat": {
            "on_hand": on_hand,
            "on_hand_display": shown,
            "display_uom_code": display,
            "available": on_hand,
            "reserved": "0",
        },
    }


ITEMS = [
    item(BAG28, "BAG-75x90-28-LD", "שקית אשפה 75×90 ס״מ, 28 מיקרון"),
    item(BAG40, "BAG-75x90-40-HD", "שקית אשפה 75×90 ס״מ, 40 מיקרון", on_hand="6000", shown="24"),
    item(
        ROLL, "NYL-200x100-100", "גליל ניילון 200×100", base="roll", display="roll",
        on_hand="25", shown="25", reorder="10",
    ),
]  # fmt: skip

UNITS: dict[str, list[dict[str, Any]]] = {
    BAG28: [("unit", "1"), ("roll", "25"), ("carton", "250"), ("pallet", "12000")],  # type: ignore[list-item]
    BAG40: [("unit", "1"), ("roll", "20"), ("carton", "200"), ("pallet", "8000")],  # type: ignore[list-item]
    ROLL: [("roll", "1"), ("pallet", "12")],  # type: ignore[list-item]
}


def _units(rows: Any) -> list[dict[str, Any]]:
    return [
        {"uom_code": c, "factor_to_base": f, "factor_to_parent": f, "parent_uom_code": None}
        for c, f in rows
    ]


UOMS = {
    "items": [
        {"code": "unit", "name_he": "יח׳", "name_en": "Unit", "is_weight": False, "precision": 0},
        {"code": "roll", "name_he": "גליל", "name_en": "Roll", "is_weight": False, "precision": 0},
        {"code": "carton", "name_he": "קרטון", "name_en": "Carton", "is_weight": False, "precision": 0},
        {"code": "pallet", "name_he": "משטח", "name_en": "Pallet", "is_weight": False, "precision": 0},
    ]
}  # fmt: skip
REASONS = {
    "items": [
        {"code": c, "name_he": h, "name_en": c, "is_active": True, "requires_note": c == "other"}
        for c, h in (("shrinkage", "פחת"), ("damage", "נזק"), ("count_error", "טעות ספירה"), ("other", "אחר"))
    ]
}  # fmt: skip
SUPPLIERS = [
    {"id": SUP, "name": "פלסטופק", "is_active": True, "lead_time_days": 7, "contacts": []},
]
CUSTOMERS = [
    {"id": CUS, "name": "עיריית חולון", "kind": "municipality", "is_active": True, "tax_id": None, "contacts": []},
    {"id": "018f0000-0000-7000-8000-000000000032", "name": "בית חולים וולפסון", "kind": "healthcare", "is_active": True, "tax_id": None, "contacts": []},
]  # fmt: skip
LOCATIONS = {
    "items": [
        {"id": LOC_A, "name": "מחסן ראשי", "code": "WH1", "kind": "warehouse", "parent_id": None, "is_default": True, "is_active": True},
        {"id": LOC_B, "name": "מחסן צפון", "code": "WH2", "kind": "warehouse", "parent_id": None, "is_default": False, "is_active": True},
    ]
}  # fmt: skip


def _matches(q: str, *texts: str) -> bool:
    return q.lower() in " ".join(texts).lower()


def _items_search(request: httpx.Request) -> httpx.Response:
    q = request.url.params.get("q")
    below = request.url.params.get("below_reorder_point") == "true"
    rows = [
        i
        for i in ITEMS
        if q is None or _matches(q, i["sku"], i["name_he"], i["name_he"].replace("×", "x"))
    ]
    if below:
        rows = [i for i in rows if float(i["stat"]["on_hand"]) < float(i["reorder_point"])]
    return httpx.Response(200, json={"items": rows, "next_cursor": None})


def _partners(rows: list[dict[str, Any]]) -> Any:
    def handler(request: httpx.Request) -> httpx.Response:
        q = request.url.params.get("q")
        out = [r for r in rows if q is None or _matches(q, r["name"])]
        return httpx.Response(200, json={"items": out, "next_cursor": None})

    return handler


def world(extra: Responses | None = None) -> Responses:
    responses: Responses = {
        ("GET", "/api/v1/items"): _items_search,
        ("GET", "/api/v1/uoms"): UOMS,
        ("GET", "/api/v1/adjustment-reasons"): REASONS,
        ("GET", "/api/v1/customers"): _partners(CUSTOMERS),
        ("GET", "/api/v1/suppliers"): _partners(SUPPLIERS),
        ("GET", "/api/v1/locations"): LOCATIONS,
        ("GET", "/api/v1/tenant/rules"): {"require_approval_before_post": False},
        ("GET", "/api/v1/categories"): {
            "items": [{"id": CAT, "slug": "bags", "name_he": "שקיות", "name_en": "Bags"}]
        },
    }
    for i in ITEMS:
        responses[("GET", f"/api/v1/items/{i['id']}")] = i
        responses[("GET", f"/api/v1/items/{i['id']}/units")] = _units(UNITS[i["id"]])
    for p in SUPPLIERS:
        responses[("GET", f"/api/v1/suppliers/{p['id']}")] = p
    for p in CUSTOMERS:
        responses[("GET", f"/api/v1/customers/{p['id']}")] = p
    for loc in LOCATIONS["items"]:
        responses[("GET", f"/api/v1/locations/{loc['id']}")] = loc
    responses.update(extra or {})
    return responses

from __future__ import annotations

import json
from collections.abc import Callable
from datetime import date
from pathlib import Path
from typing import Any

import httpx
import jsonschema
import pytest
from fastmcp import Client
from fastmcp.exceptions import ToolError

from app import tools_read
from app.backend import BackendClient
from app.main import mcp
from tests.conftest import FORMAT_CHECKER, Responses, _load_snapshot

FIXTURES = Path(__file__).parent / "fixtures"
Factory = Callable[[Responses], httpx.AsyncClient]

ITEM = "018f0000-0000-7000-8000-000000000001"
PARTNER = "018f0000-0000-7000-8000-000000000031"
HEAVY_BAG = "שקית 50×60 ״כבדה״"  # noqa: RUF001

EXPECTED_TOOLS = {
    "list_categories",
    "search_items",
    "get_item",
    "get_stock",
    "explain_stock",
    "list_low_stock",
    "list_moves",
    "search_documents",
    "get_document",
    "search_partners",
    "get_partner",
    "list_locations",
    "list_units",
    "list_adjustment_reasons",
    "today_summary",
}


def fx(name: str) -> Any:
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


@pytest.fixture
def call(
    make_http: Factory, monkeypatch: pytest.MonkeyPatch
) -> Callable[[str, dict[str, Any], Responses], Any]:
    async def run(name: str, args: dict[str, Any], responses: Responses) -> Any:
        http = make_http(responses)
        monkeypatch.setattr(
            tools_read, "client_from_request", lambda: BackendClient(http, "t", None)
        )
        async with Client(mcp) as client:
            result = await client.call_tool(name, args)
        return result.structured_content

    return run


def params(request: httpx.Request) -> dict[str, str]:
    return dict(request.url.params)


# --- registry ----------------------------------------------------------------------------


async def test_exactly_the_fifteen_read_tools_all_read_only() -> None:
    tools = {
        n: t
        for n, t in (await mcp.get_tools()).items()
        if t.annotations and t.annotations.readOnlyHint
    }
    assert set(tools) == EXPECTED_TOOLS
    for tool in tools.values():
        assert tool.annotations is not None
        assert tool.meta is not None
        assert tool.meta["label_he"]
        assert tool.description


# --- fixtures are real backend shapes ----------------------------------------------------

FIXTURE_SCHEMAS = {
    "categories": ("/api/v1/categories", "get"),
    "items_search": ("/api/v1/items", "get"),
    "items_low": ("/api/v1/items", "get"),
    "item_full": ("/api/v1/items/{item_id}", "get"),
    "availability": ("/api/v1/items/{item_id}/availability", "get"),
    "explain": ("/api/v1/items/{item_id}/explain", "get"),
    "moves": ("/api/v1/moves", "get"),
    "documents_draft": ("/api/v1/documents", "get"),
    "documents_posted": ("/api/v1/documents", "get"),
    "document_receipt": ("/api/v1/documents/{document_id}", "get"),
    "customers": ("/api/v1/customers", "get"),
    "customer": ("/api/v1/customers/{customer_id}", "get"),
    "suppliers": ("/api/v1/suppliers", "get"),
    "supplier": ("/api/v1/suppliers/{supplier_id}", "get"),
    "locations": ("/api/v1/locations", "get"),
    "uoms": ("/api/v1/uoms", "get"),
    "item_units": ("/api/v1/items/{item_id}/units", "get"),
    "adjustment_reasons": ("/api/v1/adjustment-reasons", "get"),
}


@pytest.mark.parametrize("name", sorted(FIXTURE_SCHEMAS))
def test_fixture_matches_snapshot_response_schema(name: str) -> None:
    snapshot = _load_snapshot()
    path, method = FIXTURE_SCHEMAS[name]
    schema = dict(
        snapshot["paths"][path][method]["responses"]["200"]["content"]["application/json"]["schema"]
    )
    schema["components"] = snapshot["components"]
    jsonschema.validate(fx(name), schema, format_checker=FORMAT_CHECKER)


# --- tools -------------------------------------------------------------------------------


async def test_list_categories(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call("list_categories", {}, {("GET", "/api/v1/categories"): fx("categories")})
    assert out["categories"] == [
        {"id": "018f0000-0000-7000-8000-000000000100", "slug": "bags", "name_he": "שקיות"},
        {"id": "018f0000-0000-7000-8000-000000000101", "slug": "rolls", "name_he": "גלילים"},
    ]


async def test_search_items_sends_q_and_returns_compact_items(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "search_items",
        {"query": "שקית", "limit": 5},
        {("GET", "/api/v1/items"): fx("items_search")},
    )
    assert params(recorded[0]) == {"q": "שקית", "limit": "5"}
    assert out["items"] == [
        {
            "id": ITEM,
            "sku": "BAG-5060-H",
            "name_he": HEAVY_BAG,
            "base_uom_code": "unit",
            "on_hand": "12000.000",
            "reorder_point": "5000.000",
        }
    ]
    assert out["has_more"] is False


async def test_search_items_hebrew_quotes_round_trip(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "search_items", {"query": HEAVY_BAG}, {("GET", "/api/v1/items"): fx("items_search")}
    )
    assert recorded[0].url.params["q"] == HEAVY_BAG
    assert out["items"][0]["name_he"] == HEAVY_BAG
    assert out["items"][0]["name_he"].encode() == HEAVY_BAG.encode()


async def test_search_items_default_limit_is_ten(call: Any, recorded: list[httpx.Request]) -> None:
    await call("search_items", {"query": "x"}, {("GET", "/api/v1/items"): fx("items_search")})
    assert params(recorded[0])["limit"] == "10"


async def test_get_item(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        "get_item", {"item_id": ITEM}, {("GET", f"/api/v1/items/{ITEM}"): fx("item_full")}
    )
    assert recorded[0].url.path == f"/api/v1/items/{ITEM}"
    assert out["sku"] == "BAG-5060-H"
    assert out["name_he"] == HEAVY_BAG
    assert out["on_hand"] == "12000.000"
    assert "version" not in out
    assert "created_at" not in out


async def test_get_stock(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        "get_stock",
        {"item_id": ITEM},
        {("GET", f"/api/v1/items/{ITEM}/availability"): fx("availability")},
    )
    assert out["on_hand"] == "12000.000"
    assert out["reserved"] == "2000.000"
    assert out["available"] == "10000.000"
    assert out["base_uom_code"] == "unit"
    assert out["available_display"] == "10"


async def test_explain_stock(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        "explain_stock",
        {"item_id": ITEM},
        {("GET", f"/api/v1/items/{ITEM}/explain"): fx("explain")},
    )
    assert out["available"] == "10000.000"
    assert out["last_moves"][0]["qty_base"] == "5000.000"
    assert out["last_moves"][0]["document_number"] == "RC-4"


async def test_list_low_stock_uses_below_reorder_point(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call("list_low_stock", {}, {("GET", "/api/v1/items"): fx("items_low")})
    assert params(recorded[0])["below_reorder_point"] == "true"
    assert out["items"][0]["on_hand"] == "800.000"
    assert out["items"][0]["reorder_point"] == "2000.000"


async def test_list_moves_converts_since_to_jerusalem_midnight_utc(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "list_moves",
        {"item_id": ITEM, "since": date(2026, 12, 1).isoformat(), "limit": 7},
        {("GET", "/api/v1/moves"): fx("moves")},
    )
    assert params(recorded[0]) == {
        "item_id": ITEM,
        "occurred_from": "2026-11-30T22:00:00Z",
        "limit": "7",
    }
    assert out["moves"][0]["qty_base"] == "5000.000"


async def test_list_moves_summer_offset_and_defaults(
    call: Any, recorded: list[httpx.Request]
) -> None:
    await call("list_moves", {"since": "2026-07-01"}, {("GET", "/api/v1/moves"): fx("moves")})
    assert params(recorded[0]) == {"occurred_from": "2026-06-30T21:00:00Z", "limit": "20"}


async def test_search_documents_filters(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        "search_documents",
        {"kind": "receipt", "status": "draft", "partner_id": PARTNER, "since": "2026-12-01"},
        {("GET", "/api/v1/documents"): fx("documents_draft")},
    )
    assert params(recorded[0]) == {
        "kind": "receipt",
        "status": "draft",
        "partner_id": PARTNER,
        "occurred_from": "2026-11-30T22:00:00Z",
        "limit": "20",
    }
    doc = out["documents"][0]
    assert doc["kind"] == "receipt"
    assert doc["status"] == "draft"
    assert doc["partner_id"] == "018f0000-0000-7000-8000-000000000030"
    assert "version" not in doc


async def test_search_documents_rejects_bad_kind(call: Any) -> None:
    with pytest.raises(ToolError):
        await call("search_documents", {"kind": "invoice"}, {})


async def test_get_document(call: Any, recorded: list[httpx.Request]) -> None:
    doc_id = "018f0000-0000-7000-8000-000000000050"
    out = await call(
        "get_document",
        {"document_id": doc_id},
        {("GET", f"/api/v1/documents/{doc_id}"): fx("document_receipt")},
    )
    assert out["id"] == doc_id
    assert out["kind"] == "receipt"
    assert out["partner_id"] == "018f0000-0000-7000-8000-000000000030"
    assert "version" not in out


async def test_search_partners_customer(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        "search_partners",
        {"kind": "customer", "query": "עיריית"},
        {("GET", "/api/v1/customers"): fx("customers")},
    )
    assert recorded[0].url.path == "/api/v1/customers"
    assert params(recorded[0])["q"] == "עיריית"
    assert out["partners"][0]["name"] == "עיריית חיפה"
    assert out["partners"][0]["kind"] == "customer"


async def test_search_partners_supplier(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        "search_partners",
        {"kind": "supplier", "query": "פלסטיק"},
        {("GET", "/api/v1/suppliers"): fx("suppliers")},
    )
    assert recorded[0].url.path == "/api/v1/suppliers"
    assert out["partners"][0]["name"] == "פלסטיק הצפון"
    assert out["partners"][0]["kind"] == "supplier"


async def test_get_partner(call: Any, recorded: list[httpx.Request]) -> None:
    sid = "018f0000-0000-7000-8000-000000000030"
    out = await call(
        "get_partner",
        {"kind": "supplier", "partner_id": sid},
        {("GET", f"/api/v1/suppliers/{sid}"): fx("supplier")},
    )
    assert out["id"] == sid
    assert out["name"] == "פלסטיק הצפון"
    out = await call(
        "get_partner",
        {"kind": "customer", "partner_id": PARTNER},
        {("GET", f"/api/v1/customers/{PARTNER}"): fx("customer")},
    )
    assert out["name"] == "עיריית חיפה"


async def test_list_locations(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call("list_locations", {}, {("GET", "/api/v1/locations"): fx("locations")})
    assert out["locations"][0]["name"] == "מחסן ראשי"
    assert out["locations"][0]["code"] == "WH1"


async def test_list_units_global_and_per_item(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call("list_units", {}, {("GET", "/api/v1/uoms"): fx("uoms")})
    assert recorded[0].url.path == "/api/v1/uoms"
    assert out["units"][0]["code"] == "unit"
    out = await call(
        "list_units",
        {"item_id": ITEM},
        {("GET", f"/api/v1/items/{ITEM}/units"): fx("item_units")},
    )
    assert recorded[1].url.path == f"/api/v1/items/{ITEM}/units"
    assert out["units"][0]["code"] == "carton"
    assert out["units"][0]["factor_to_base"] == "1000"


async def test_list_adjustment_reasons(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        "list_adjustment_reasons",
        {},
        {("GET", "/api/v1/adjustment-reasons"): fx("adjustment_reasons")},
    )
    assert out["reasons"][0] == {"code": "damage", "name_he": "פגום", "requires_note": True}


async def test_today_summary(call: Any, recorded: list[httpx.Request]) -> None:
    def items(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=fx("items_low"))

    def documents(request: httpx.Request) -> httpx.Response:
        status = request.url.params["status"]
        return httpx.Response(
            200, json=fx("documents_draft" if status == "draft" else "documents_posted")
        )

    out = await call(
        "today_summary",
        {},
        {("GET", "/api/v1/items"): items, ("GET", "/api/v1/documents"): documents},
    )
    assert out["low_stock_count"] == 1
    assert out["open_drafts"][0]["status"] == "draft"
    assert out["last_posted"][0]["status"] == "posted"
    queries = {(r.url.path, r.url.params.get("status")) for r in recorded}
    assert ("/api/v1/documents", "draft") in queries
    assert ("/api/v1/documents", "posted") in queries
    assert any(r.url.params.get("limit") == "5" for r in recorded)


async def test_backend_error_surfaces_as_tool_error(call: Any) -> None:
    problem = httpx.Response(
        404,
        json={
            "code": "item.not_found",
            "message_en": "Item not found",
            "message_he": "פריט לא נמצא",
        },
    )
    with pytest.raises(ToolError, match=r"item.not_found"):
        await call("get_item", {"item_id": ITEM}, {("GET", f"/api/v1/items/{ITEM}"): problem})

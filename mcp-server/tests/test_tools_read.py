# ruff: noqa: RUF001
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
from tests.world import BAG28, BAG40, CUS, ROLL, SUP, world

FIXTURES = Path(__file__).parent / "fixtures"
Factory = Callable[[Responses], httpx.AsyncClient]

ITEM = "018f0000-0000-7000-8000-000000000001"
PARTNER = "018f0000-0000-7000-8000-000000000031"
HEAVY_BAG = "שקית 50×60 ״כבדה״"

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
def call(make_http: Factory, monkeypatch: pytest.MonkeyPatch) -> Callable[..., Any]:
    async def run(name: str, args: dict[str, Any], responses: Responses | None = None) -> Any:
        http = make_http(world(responses))
        monkeypatch.setattr(
            tools_read, "client_from_request", lambda: BackendClient(http, "t", None)
        )
        async with Client(mcp) as client:
            result = await client.call_tool(name, args)
        out = result.structured_content
        assert out["notice"] == tools_read.NOTICE  # every result is fenced as data
        return out["data"]

    return run


def params(request: httpx.Request) -> dict[str, str]:
    return dict(request.url.params)


# --- registry ----------------------------------------------------------------------------


async def test_the_fifteen_original_read_tools_are_all_read_only() -> None:
    tools = {
        n: t
        for n, t in ({t.name: t for t in await mcp.list_tools()}).items()
        if t.annotations and t.annotations.read_only_hint
    }
    assert set(tools) >= EXPECTED_TOOLS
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


def paths(recorded: list[httpx.Request]) -> list[str]:
    return [r.url.path for r in recorded]


async def test_list_categories_counts_the_products(call: Any) -> None:
    """ "How many products are there?" has a tool that returns the number."""
    bags, rolls = (c["id"] for c in fx("categories")["items"])
    row = fx("items_search")["items"][0]
    rows = [{**row, "category_id": c} for c in (bags, bags, None)]
    out = await call(
        "list_categories",
        {},
        {
            ("GET", "/api/v1/categories"): fx("categories"),
            ("GET", "/api/v1/items"): {"items": rows, "next_cursor": None},
        },
    )
    assert out["product_count"] == 3
    assert out["categories"] == [
        {"id": bags, "slug": "bags", "name_he": "שקיות", "product_count": 2},
        {"id": rolls, "slug": "rolls", "name_he": "גלילים", "product_count": 0},
    ]


async def test_search_items_returns_compact_items_with_unit_factors(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call("search_items", {"query": "28 מיקרון", "limit": 5})
    assert out["items"] == [
        {
            "id": BAG28,
            "sku": "BAG-75x90-28-LD",
            "name_he": "שקית אשפה 75×90 ס״מ, 28 מיקרון",
            "base_unit": "unit",
            "on_hand": "7500",
            "on_hand_text": "7500 unit = 30 cartons",
            "reorder_point": "5000",
            "published": True,
            "unit_factors": [
                "1 roll (גליל) = 25 unit",
                "1 carton (קרטון) = 250 unit",
                "1 pallet (משטח) = 12000 unit",
            ],
        }
    ]
    assert out["shown"] == 1
    assert out["total"] == 1
    assert "truncated" not in out
    assert "version" not in json.dumps(out)


async def test_search_items_tolerates_x_for_the_multiplication_sign_and_extra_words(
    call: Any,
) -> None:
    assert [i["sku"] for i in (await call("search_items", {"query": "75x90"}))["items"]] == [
        "BAG-75x90-28-LD",
        "BAG-75x90-40-HD",
    ]
    out = await call("search_items", {"query": "שקית אשפה 75×90 40 מיקרון"})
    assert [i["sku"] for i in out["items"]] == ["BAG-75x90-40-HD"]
    assert "note" not in out


async def test_search_items_with_several_matches_says_to_ask(call: Any) -> None:
    out = await call("search_items", {"query": "75×90"})
    assert out["total"] == 2
    assert "ask which" in out["note"]


async def test_search_items_states_truncation_and_that_nothing_was_found(call: Any) -> None:
    out = await call("search_items", {"query": "75×90", "limit": 1})
    assert out["shown"] == 1
    assert out["total"] == 2
    assert out["truncated"] == "showing 1 of 2; raise limit or narrow the query"
    empty = await call("search_items", {"query": "מדף זכוכית"})
    assert empty["items"] == []
    assert "no items found" in empty["note"]


async def test_search_items_hebrew_quotes_round_trip(call: Any) -> None:
    out = await call("search_items", {"query": "ס״מ"})
    assert out["items"][0]["name_he"].encode() == "שקית אשפה 75×90 ס״מ, 28 מיקרון".encode()


async def test_get_item_by_sku(call: Any) -> None:
    out = await call("get_item", {"item": "NYL-200x100-100"})
    assert out["sku"] == "NYL-200x100-100"
    assert out["on_hand_text"] == "25 roll"
    assert out["unit_factors"] == ["1 pallet (משטח) = 12 roll"]
    assert "below_reorder_by" not in out


async def test_low_stock_items_state_the_shortfall(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call("list_low_stock", {}, {("GET", "/api/v1/items"): fx("items_low")})
    assert recorded[-1].url.params["below_reorder_point"] == "true"
    assert out["items"][0]["on_hand"] == "800.000"
    assert out["items"][0]["below_reorder_by"] == "1200.000"
    assert out["shown"] == 1


async def test_get_stock(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        "get_stock",
        {"item": "BAG-75x90-28-LD"},
        {("GET", f"/api/v1/items/{BAG28}/availability"): fx("availability")},
    )
    assert out["on_hand"] == "12000.000"
    assert out["reserved"] == "2000.000"
    assert out["available"] == "10000.000"
    assert out["available_display"] == "10"


async def test_explain_stock(call: Any) -> None:
    out = await call(
        "explain_stock",
        {"item": BAG28},
        {("GET", f"/api/v1/items/{BAG28}/explain"): fx("explain")},
    )
    assert out["available"] == "10000.000"
    assert out["last_moves"][0]["qty_base"] == "5000.000"
    assert out["last_moves"][0]["document_number"] == "RC-4"


async def test_list_moves_converts_since_to_jerusalem_midnight_utc(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "list_moves",
        {"item": "BAG-75x90-28-LD", "since": date(2026, 12, 1).isoformat(), "limit": 7},
        {("GET", "/api/v1/moves"): fx("moves")},
    )
    moves = next(r for r in recorded if r.url.path == "/api/v1/moves")
    assert params(moves) == {
        "item_id": BAG28,
        "occurred_from": "2026-11-30T22:00:00Z",
        "limit": "8",
    }
    assert out["moves"][0]["qty_base"] == "5000.000"


async def test_list_moves_summer_offset_and_defaults(
    call: Any, recorded: list[httpx.Request]
) -> None:
    await call("list_moves", {"since": "2026-07-01"}, {("GET", "/api/v1/moves"): fx("moves")})
    assert params(recorded[0]) == {"occurred_from": "2026-06-30T21:00:00Z", "limit": "21"}


async def test_search_documents_resolves_the_partner_by_name(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "search_documents",
        {"kind": "receipt", "status": "draft", "partner": SUP, "since": "2026-12-01"},
        {("GET", "/api/v1/documents"): fx("documents_draft")},
    )
    docs = next(r for r in recorded if r.url.path == "/api/v1/documents")
    assert params(docs) == {
        "kind": "receipt",
        "status": "draft",
        "partner_id": SUP,
        "occurred_from": "2026-11-30T22:00:00Z",
        "limit": "21",
    }
    doc = out["documents"][0]
    assert doc["kind"] == "receipt"
    assert doc["partner_id"] == "018f0000-0000-7000-8000-000000000030"
    assert "version" not in doc


async def test_search_documents_unknown_partner_and_bad_kind(call: Any) -> None:
    with pytest.raises(ToolError, match="no customer or supplier matches"):
        await call("search_documents", {"partner": "אין כזה"}, {})
    with pytest.raises(ToolError):
        await call("search_documents", {"kind": "invoice"}, {})


async def test_get_document(call: Any) -> None:
    doc_id = "018f0000-0000-7000-8000-000000000050"
    out = await call(
        "get_document",
        {"document_id": doc_id},
        {("GET", f"/api/v1/documents/{doc_id}"): fx("document_receipt")},
    )
    assert out["id"] == doc_id
    assert out["kind"] == "receipt"
    assert "version" not in out


async def test_search_partners_any_kind_finds_both_and_marks_the_kind(call: Any) -> None:
    out = await call("search_partners", {"query": "חולון"})
    assert [(p["name"], p["kind"]) for p in out["partners"]] == [("עיריית חולון", "customer")]
    out = await call("search_partners", {"query": "פלסטופק", "kind": "supplier"})
    assert out["partners"][0]["kind"] == "supplier"
    assert out["partners"][0]["name"] == "פלסטופק"


async def test_search_partners_by_some_of_the_words(call: Any) -> None:
    out = await call("search_partners", {"query": "עירייה של חולון"})
    assert [p["name"] for p in out["partners"]] == ["עיריית חולון"]


async def test_search_partners_nothing_found_warns_against_creating(call: Any) -> None:
    out = await call("search_partners", {"query": "ספק דמיוני"})
    assert out["partners"] == []
    assert "do NOT create" in out["note"]


async def test_get_partner_by_id(call: Any) -> None:
    assert (await call("get_partner", {"kind": "supplier", "partner": SUP}))["id"] == SUP
    assert (await call("get_partner", {"kind": "customer", "partner": CUS}))[
        "name"
    ] == "עיריית חולון"


async def test_list_locations(call: Any) -> None:
    out = await call("list_locations", {}, {("GET", "/api/v1/locations"): fx("locations")})
    assert out["locations"][0]["name"] == "מחסן ראשי"
    assert out["locations"][0]["code"] == "WH1"


async def test_list_units_global_and_per_item(call: Any) -> None:
    out = await call("list_units", {}, {("GET", "/api/v1/uoms"): fx("uoms")})
    assert out["units"][0]["code"] == "unit"
    out = await call("list_units", {"item": "NYL-200x100-100"})
    assert out["base_unit"] == "roll"
    assert [u["code"] for u in out["units"]] == ["roll", "pallet"]
    assert out["units"][1]["factor_to_base"] == "12"


async def test_list_adjustment_reasons(call: Any) -> None:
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
    assert any(r.url.params.get("limit") == "5" for r in recorded)


async def test_unknown_item_says_to_search(call: Any) -> None:
    with pytest.raises(ToolError, match="is not a sku"):
        await call("get_item", {"item": "NOPE"})


async def test_backend_error_surfaces_as_tool_error(call: Any) -> None:
    problem = httpx.Response(
        500,
        json={"code": "internal", "message_en": "Boom", "message_he": "תקלה"},
    )
    with pytest.raises(ToolError, match=r"internal"):
        await call("get_item", {"item": ROLL}, {("GET", f"/api/v1/items/{ROLL}"): problem})


def test_data_envelope_is_a_fixed_notice() -> None:
    assert tools_read._data({"a": 1}) == {"data": {"a": 1}, "notice": tools_read.NOTICE}
    assert BAG40  # imported for the shared world


async def test_search_tolerates_a_hebrew_prefix_on_a_word(call: Any) -> None:
    out = await call("search_items", {"query": "הגליל ניילון"})
    assert [i["sku"] for i in out["items"]] == ["NYL-200x100-100"]
    assert "note" not in out


async def test_search_with_one_close_match_says_to_use_it_if_it_fits(call: Any) -> None:
    out = await call("search_items", {"query": "nylon 200x100"})
    assert [i["sku"] for i in out["items"]] == ["NYL-200x100-100"]
    assert "one close match" in out["note"]


async def test_a_partner_name_is_not_an_id_for_documents_or_details(call: Any) -> None:
    with pytest.raises(ToolError, match="identified by the `id`"):
        await call("get_partner", {"kind": "supplier", "partner": "פלסטופק"})
    with pytest.raises(ToolError, match="no customer or supplier matches"):
        await call("search_documents", {"partner": "פלסטופק"}, {})


async def test_moves_and_documents_say_when_more_exist_than_shown(
    call: Any, recorded: list[httpx.Request]
) -> None:
    rows = fx("moves")["items"] * 3  # 3 rows for a limit of 2: one more than shown was fetched
    out = await call(
        "list_moves", {"limit": 2}, {("GET", "/api/v1/moves"): {"items": rows, "next_cursor": None}}
    )
    assert out["shown"] == 2
    assert out["total"] == "2+"
    assert out["truncated"] == "showing 2 of 2+; more exist, narrow the query"

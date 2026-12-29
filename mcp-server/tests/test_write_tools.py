# ruff: noqa: RUF001
from __future__ import annotations

import inspect
import json
from collections.abc import Callable
from decimal import Decimal
from typing import Any
from uuid import UUID

import httpx
import pytest
from fastmcp import Client
from fastmcp.exceptions import ToolError

from app import tools_write, tools_write_more, validation
from app.backend import BackendClient, ExecContext, idem_key
from app.main import mcp
from app.preview import build_preview
from app.resolve import PLAN_KEY
from tests.conftest import Responses, backend_mock
from tests.world import BAG28, BAG40, CAT, CUS, DOC, ITEMS, LOC_A, LOC_B, ROLL, SUP, world

CONV = UUID("018f0000-0000-7000-8000-0000000000c1")
REVERSAL = "018f0000-0000-7000-8000-000000000051"
HEAVY_BAG = "שקית 50×60 ״כבדה״"

EXPECTED_TOOLS = {
    "create_item",
    "update_item",
    "publish_item",
    "unpublish_item",
    "adjust_stock",
    "create_receipt",
    "create_shipment",
    "create_transfer",
    "approve_document",
    "post_document",
    "cancel_document",
    "reverse_document",
    "create_customer",
    "create_supplier",
    "add_partner_note",
}

NEW_WRITE_TOOLS = {
    "update_partner",
    "update_draft_document",
    "adjust_stock_multi",
    "create_vehicle",
    "update_vehicle",
    "set_truck_dock",
    "clear_truck_dock",
    "update_item_units",
    "create_location",
    "update_location",
    "create_category",
    "update_category",
    "create_uom",
    "update_uom",
    "create_adjustment_reason",
    "update_adjustment_reason",
}

Factory = Callable[[Responses], httpx.AsyncClient]


def ctx_of(bound: dict[str, int] | None = None) -> ExecContext:
    return ExecContext(CONV, "call-1", bound or {})


@pytest.fixture
def call(make_http: Factory, monkeypatch: pytest.MonkeyPatch) -> Callable[..., Any]:
    async def run(
        name: str,
        args: dict[str, Any],
        responses: Responses | None = None,
        bound: dict[str, int] | None = None,
    ) -> Any:
        http = make_http(world(responses))
        if bound is None:  # what the user approved: the card the preview built for these args
            for answers in (responses, None):  # a failure injected for the tool is not the card's
                quiet = httpx.AsyncClient(
                    transport=backend_mock(world(answers)), base_url="http://api"
                )
                try:
                    card = await build_preview(name, args, BackendClient(quiet, "t", None))
                except Exception:
                    continue
                bound = card.bound_versions
                break
            else:
                bound = {}
        for module in (tools_write, tools_write_more):
            monkeypatch.setattr(
                module, "client_from_request", lambda: BackendClient(http, "t", ctx_of(bound))
            )
        async with Client(mcp) as client:
            result = await client.call_tool(name, args)
        return result.structured_content

    return run


def body(request: httpx.Request) -> Any:
    return json.loads(request.content)


def key(request: httpx.Request) -> str:
    return request.headers["Idempotency-Key"]


def posts(recorded: list[httpx.Request]) -> list[httpx.Request]:
    return [r for r in recorded if r.method in ("POST", "PATCH")]


def doc_json(version: int = 1, number: str = "ADJ-0007") -> dict[str, Any]:
    return {"id": DOC, "display_number": number, "number": 7, "version": version}


def problem(status: int, code: str) -> httpx.Response:
    return httpx.Response(
        status,
        json={"code": code, "message_he": "הודעה", "message_en": "message", "title": "t"},
    )


RULE_ON = {("GET", "/api/v1/tenant/rules"): {"require_approval_before_post": True}}


# --- registry ----------------------------------------------------------------------------


async def test_exactly_fifteen_write_tools_not_read_only_with_invalidates() -> None:
    all_tools = {t.name: t for t in await mcp.list_tools()}
    tools = {n: t for n, t in all_tools.items() if n in EXPECTED_TOOLS}
    assert set(tools) == EXPECTED_TOOLS  # the original fifteen are all still there
    for tool in tools.values():
        assert tool.annotations is not None
        assert tool.annotations.read_only_hint is False
        assert tool.meta is not None
        assert tool.meta["label_he"]
        assert tool.meta["invalidates"]
        assert tool.description
    writes = {n for n, t in all_tools.items() if t.annotations and not t.annotations.read_only_hint}
    assert writes == EXPECTED_TOOLS | NEW_WRITE_TOOLS


async def test_tool_descriptions_do_not_leak_real_skus() -> None:
    """A concrete SKU in a schema example gets copied by the model instead of searched."""
    for tool in ({t.name: t for t in await mcp.list_tools()}).values():
        text = json.dumps(tool.parameters) + (tool.description or "")
        assert "BAG-" not in text


# --- stock adjustment --------------------------------------------------------------------


async def test_adjust_stock_converts_cartons_to_base_units(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "adjust_stock",
        {
            "item_sku": "BAG-75x90-28-LD",
            "action": "remove",
            "quantity": "3",
            "unit": "carton",
            "reason_code": "damage",
            "note": "קרטון קרוע",
        },
        {
            ("POST", "/api/v1/adjustments"): doc_json(1),
            ("POST", f"/api/v1/documents/{DOC}/post"): doc_json(2),
        },
    )
    sent = posts(recorded)
    assert [r.url.path for r in sent] == ["/api/v1/adjustments", f"/api/v1/documents/{DOC}/post"]
    assert key(sent[0]) == str(idem_key(ctx_of(), 0))
    assert key(sent[1]) == str(idem_key(ctx_of(), 1))
    assert body(sent[0]) == {
        "reason_code": "damage",
        "notes": "קרטון קרוע",
        "lines": [{"item_id": BAG28, "qty": "-750", "uom_code": "unit"}],
    }
    assert body(sent[1]) == {"version": 1}
    assert out["ok"] is True
    assert out["document_number"] == "ADJ-0007"
    assert out["invalidates"] == ["stock", "documents", "items"]
    assert out["applied"] == "BAG-75x90-28-LD: 7500 -> 6750 unit (change -750)"


@pytest.mark.parametrize(
    ("args", "qty"),
    [
        ({"action": "add", "quantity": "2", "unit": "קרטונים"}, "500"),  # Hebrew plural
        ({"action": "add", "quantity": "2", "unit": "Cartons"}, "500"),
        ({"action": "remove", "quantity": "10"}, "-10"),  # base unit by default
        ({"action": "set_to", "quantity": "30", "unit": "carton"}, "0"),  # 7500 already
        ({"action": "set_to", "quantity": "7000"}, "-500"),
        ({"action": "set_to", "quantity": "0"}, "-7500"),
    ],
)
async def test_adjust_stock_units_and_set_to(
    args: dict[str, Any], qty: str, call: Any, recorded: list[httpx.Request]
) -> None:
    responses = {
        ("POST", "/api/v1/adjustments"): doc_json(1),
        ("POST", f"/api/v1/documents/{DOC}/post"): doc_json(2),
    }
    full = {"item_sku": BAG28, "reason_code": "count_error", **args}
    if qty == "0":
        with pytest.raises(ToolError, match="nothing to change"):
            await call("adjust_stock", full, responses)
        assert posts(recorded) == []
        return
    await call("adjust_stock", full, responses)
    assert body(posts(recorded)[0])["lines"][0]["qty"] == qty


async def test_adjust_stock_accepts_reason_by_hebrew_name(
    call: Any, recorded: list[httpx.Request]
) -> None:
    await call(
        "adjust_stock",
        {"item_sku": BAG28, "action": "remove", "quantity": "5", "reason_code": "נזק"},
        {
            ("POST", "/api/v1/adjustments"): doc_json(1),
            ("POST", f"/api/v1/documents/{DOC}/post"): doc_json(2),
        },
    )
    assert body(posts(recorded)[0])["reason_code"] == "damage"


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"item_sku": "BAG-75x90", "unit": "carton"}, "is not a sku or an id"),
        ({"item_sku": "NOPE-1"}, "is not a sku or an id"),
        ({"item_sku": BAG28, "unit": "container"}, "not defined for BAG-75x90-28-LD"),
        ({"item_sku": BAG28, "reason_code": "weather"}, "unknown reason_code"),
        ({"item_sku": BAG28, "reason_code": "other"}, "requires a note"),
        ({"item_sku": BAG28, "quantity": "-3"}, "greater than zero"),
        ({"item_sku": BAG28, "quantity": "0"}, "greater than zero"),
    ],
)
async def test_adjust_stock_refuses_unclear_requests_without_writing(
    args: dict[str, Any], message: str, call: Any, recorded: list[httpx.Request]
) -> None:
    full = {
        "item_sku": BAG28,
        "action": "remove",
        "quantity": "1",
        "reason_code": "damage",
        **args,
    }
    with pytest.raises(ToolError, match=message):
        await call("adjust_stock", full)
    assert posts(recorded) == []


async def test_words_are_not_accepted_in_place_of_a_sku(
    call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match="Call search_items now"):
        await call(
            "adjust_stock",
            {
                "item_sku": "28 מיקרון 75×90",
                "action": "add",
                "quantity": "1",
                "reason_code": "damage",
            },
        )
    assert posts(recorded) == []


async def test_a_partner_name_is_refused_and_the_model_is_told_to_search(
    call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match="Call search_partners now"):
        await call(
            "create_receipt",
            {"supplier_id": "פלסטופק", "lines": [{"item_sku": BAG28, "quantity": "1"}]},
        )
    assert posts(recorded) == []


async def test_partial_failure_keeps_draft_and_reports_error(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "adjust_stock",
        {"item_sku": BAG28, "action": "remove", "quantity": "500", "reason_code": "damage"},
        {
            ("POST", "/api/v1/adjustments"): doc_json(1),
            ("POST", f"/api/v1/documents/{DOC}/post"): problem(422, "stock.negative"),
        },
    )
    assert out["ok"] is False
    assert out["id"] == DOC
    assert out["error"] == {"code": "stock.negative", "message_he": "הודעה"}
    assert out["invalidates"] == ["documents"]
    assert not any("cancel" in r.url.path for r in recorded)


async def test_replay_sends_identical_keys(call: Any, recorded: list[httpx.Request]) -> None:
    responses: Responses = {
        ("POST", "/api/v1/adjustments"): doc_json(1),
        ("POST", f"/api/v1/documents/{DOC}/post"): doc_json(2),
    }
    args = {"item_sku": BAG28, "action": "add", "quantity": "2", "reason_code": "damage"}
    await call("adjust_stock", args, responses)
    await call("adjust_stock", args, responses)
    keys = [key(r) for r in posts(recorded)]
    assert keys[:2] == keys[2:]


# --- documents ---------------------------------------------------------------------------


async def test_shipment_by_name_with_approval_rule_runs_create_approve_post(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "create_shipment",
        {
            "customer_id": CUS,
            "lines": [{"item_sku": "NYL-200x100-100", "quantity": "2", "unit": "משטחים"}],
            "post": True,
        },
        {
            ("POST", "/api/v1/shipments"): doc_json(1, "SHP-0001"),
            **RULE_ON,
            ("POST", f"/api/v1/documents/{DOC}/approve"): doc_json(2, "SHP-0001"),
            ("POST", f"/api/v1/documents/{DOC}/post"): doc_json(3, "SHP-0001"),
        },
    )
    sent = posts(recorded)
    assert [r.url.path.rsplit("/", 1)[-1] for r in sent] == ["shipments", "approve", "post"]
    assert body(sent[0]) == {
        "customer_id": CUS,
        "lines": [{"item_id": ROLL, "qty": "2", "uom_code": "pallet"}],
    }
    assert [key(r) for r in sent] == [str(idem_key(ctx_of(), i)) for i in range(3)]
    assert body(sent[1]) == {"version": 1}
    assert body(sent[2]) == {"version": 2}
    assert out["ok"] is True
    assert out["document_number"] == "SHP-0001"
    assert out["applied"] == ["NYL-200x100-100: 2 pallet = 24 roll"]


async def test_receipt_without_post_only_creates_draft(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "create_receipt",
        {"supplier_id": SUP, "lines": [{"item_sku": BAG40, "quantity": "10", "unit": "carton"}]},
        {("POST", "/api/v1/receipts"): doc_json(1, "RCP-0001")},
    )
    assert [r.url.path for r in posts(recorded)] == ["/api/v1/receipts"]
    assert body(posts(recorded)[0]) == {
        "supplier_id": SUP,
        "lines": [{"item_id": BAG40, "qty": "10", "uom_code": "carton"}],
    }
    assert out["invalidates"] == ["documents"]
    assert out["document_number"] == "RCP-0001"


async def test_lines_accept_the_old_field_names(call: Any, recorded: list[httpx.Request]) -> None:
    await call(
        "create_receipt",
        {"supplier_id": SUP, "lines": [{"item_id": BAG40, "qty": "4", "uom_code": "roll"}]},
        {("POST", "/api/v1/receipts"): doc_json(1, "RCP-0001")},
    )
    assert body(posts(recorded)[0])["lines"] == [{"item_id": BAG40, "qty": "4", "uom_code": "roll"}]


async def test_unknown_supplier_says_do_not_create_one(
    call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match="Do not create a new one unless the user explicitly"):
        await call(
            "create_receipt",
            {"supplier_id": "ספק דמיוני", "lines": [{"item_sku": BAG28, "quantity": "1"}]},
        )
    assert posts(recorded) == []


async def test_failure_before_anything_changed_invalidates_nothing(call: Any) -> None:
    out = await call(
        "create_receipt",
        {"supplier_id": SUP, "lines": [{"item_sku": BAG28, "quantity": "1"}]},
        {("POST", "/api/v1/receipts"): problem(404, "supplier.not_found")},
    )
    assert out["ok"] is False
    assert out["error"] == {"code": "supplier.not_found", "message_he": "הודעה"}
    assert out["invalidates"] == []


async def test_transfer_resolves_locations_by_name_and_copies_them(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "create_transfer",
        {
            "from_location": "מחסן ראשי",
            "to_location": "WH2",
            "lines": [
                {"item_sku": BAG28, "quantity": "2", "unit": "carton"},
                {"item_sku": ROLL, "quantity": "1.5"},
            ],
        },
        {("POST", "/api/v1/transfers"): doc_json(1, "TRF-0001")},
    )
    assert body(posts(recorded)[0])["lines"] == [
        {
            "item_id": BAG28,
            "qty": "2",
            "uom_code": "carton",
            "location_from_id": LOC_A,
            "location_to_id": LOC_B,
        },
        {
            "item_id": ROLL,
            "qty": "1.5",
            "uom_code": "roll",
            "location_from_id": LOC_A,
            "location_to_id": LOC_B,
        },
    ]
    assert out["ok"] is True


async def test_post_timeout_after_create_reports_the_draft(call: Any) -> None:
    def boom(_request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow")

    out = await call(
        "create_receipt",
        {"supplier_id": SUP, "lines": [{"item_sku": BAG28, "quantity": "1"}], "post": True},
        {
            ("POST", "/api/v1/receipts"): doc_json(1, "RCP-0005"),
            ("POST", f"/api/v1/documents/{DOC}/post"): boom,
        },
    )
    assert out["ok"] is False
    assert out["id"] == DOC
    assert out["error"]["code"] == "backend.unavailable"
    # R17: the post may have committed, so stock views must refresh too.
    assert out["invalidates"] == ["stock", "documents"]


async def test_non_json_reply_at_post_step_invalidates_stock(call: Any) -> None:
    out = await call(
        "create_receipt",
        {"supplier_id": SUP, "lines": [{"item_sku": BAG28, "quantity": "1"}], "post": True},
        {
            ("POST", "/api/v1/receipts"): doc_json(1, "RCP-0008"),
            ("POST", f"/api/v1/documents/{DOC}/post"): httpx.Response(200, content=b"<html>"),
        },
    )
    assert out["error"]["code"] == "backend.unavailable"
    assert out["invalidates"] == ["stock", "documents"]


async def test_non_json_reply_before_post_keeps_documents_only(call: Any) -> None:
    out = await call(
        "create_receipt",
        {"supplier_id": SUP, "lines": [{"item_sku": BAG28, "quantity": "1"}], "post": True},
        {
            ("POST", "/api/v1/receipts"): doc_json(1, "RCP-0009"),
            ("GET", "/api/v1/tenant/rules"): httpx.Response(200, content=b"<html>"),
        },
    )
    assert out["error"]["code"] == "backend.unavailable"
    assert out["invalidates"] == ["documents"]
    assert out["id"] == DOC


# --- items -------------------------------------------------------------------------------


async def test_update_item_converts_reorder_point_and_sends_bound_version(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "update_item",
        {
            "item_sku": "BAG-75x90-28-LD",
            "reorder_point": "20",
            "unit": "carton",
            "name_he": HEAVY_BAG,
        },
        {("PATCH", f"/api/v1/items/{BAG28}"): {"id": BAG28, "version": 5}},
    )
    sent = posts(recorded)[0]
    assert body(sent) == {"name_he": HEAVY_BAG, "reorder_point": "5000", "version": 3}
    assert key(sent) == str(idem_key(ctx_of(), 0))
    assert out["ok"] is True
    assert out["invalidates"] == ["items"]


async def test_update_item_without_fields_is_refused(call: Any) -> None:
    with pytest.raises(ToolError, match="no fields to change"):
        await call("update_item", {"item_sku": BAG28}, bound={BAG28: 1})


async def test_update_item_version_conflict_surfaces_code(call: Any) -> None:
    out = await call(
        "update_item",
        {"item_sku": BAG28, "name_en": "x"},
        {("PATCH", f"/api/v1/items/{BAG28}"): problem(409, "version.conflict")},
    )
    assert out["ok"] is False
    assert out["error"]["code"] == "version.conflict"
    assert out["invalidates"] == []


async def test_update_item_without_bound_version_raises(call: Any) -> None:
    with pytest.raises(ToolError):
        await call(
            "update_item",
            {"item_sku": BAG28, "name_en": "x"},
            {("PATCH", f"/api/v1/items/{BAG28}"): {"id": BAG28, "version": 2}},
            bound={},
        )


@pytest.mark.parametrize("name", ["publish_item", "unpublish_item"])
async def test_publish_toggles(name: str, call: Any, recorded: list[httpx.Request]) -> None:
    action = name.split("_", maxsplit=1)[0]
    out = await call(
        name,
        {"item_sku": "BAG-75x90-28-LD"},
        {("POST", f"/api/v1/items/{BAG28}/{action}"): {"id": BAG28, "version": 3}},
    )
    assert posts(recorded)[0].content == b""
    assert out["ok"] is True
    assert out["invalidates"] == ["items"]


async def test_create_item_defaults_display_unit_to_base(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "create_item",
        {"sku": "BAG-1", "name_he": HEAVY_BAG, "category": "שקיות", "base_unit": "יחידה"},
        {("POST", "/api/v1/items"): {"id": BAG28, "version": 1}},
    )
    assert body(posts(recorded)[0]) == {
        "sku": "BAG-1",
        "name_he": HEAVY_BAG,
        "category_id": CAT,
        "base_uom_code": "unit",
        "display_uom_code": "unit",
        "reorder_point": "0",
    }
    assert out["ok"] is True
    assert out["invalidates"] == ["items"]


# --- documents by id ---------------------------------------------------------------------


@pytest.mark.parametrize("name", ["approve_document", "post_document", "cancel_document"])
async def test_document_commands_send_bound_version(
    name: str, call: Any, recorded: list[httpx.Request]
) -> None:
    command = name.split("_", maxsplit=1)[0]
    out = await call(
        name,
        {"document_id": DOC},
        {("POST", f"/api/v1/documents/{DOC}/{command}"): doc_json(8, "RCP-0002")},
        bound={DOC: 7},
    )
    assert body(recorded[0]) == {"version": 7}
    assert out["ok"] is True
    assert out["id"] == DOC
    assert out["invalidates"] == ["stock", "documents"]


async def test_reverse_document_sends_no_body_and_no_version(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "reverse_document",
        {"document_id": DOC},
        {
            ("POST", f"/api/v1/documents/{DOC}/reverse"): {
                "id": REVERSAL,
                "display_number": "ADJ-0009",
                "version": 1,
            }
        },
    )
    assert recorded[0].content == b""
    assert out["id"] == REVERSAL
    assert out["reversed_document_id"] == DOC


# --- partners ----------------------------------------------------------------------------


async def test_create_customer_with_phone_sends_one_primary_contact(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "create_customer",
        {
            "name": "עיריית רמת גן",
            "kind": "municipality",
            "tax_id": "510000003",
            "phone": "03-5555555",
        },
        {("POST", "/api/v1/customers"): {"id": CUS}},
    )
    assert body(posts(recorded)[0]) == {
        "name": "עיריית רמת גן",
        "kind": "municipality",
        "tax_id": "510000003",
        "contacts": [{"name": "עיריית רמת גן", "phone": "03-5555555", "is_primary": True}],
    }
    assert out["invalidates"] == ["partners"]


async def test_create_supplier_never_sends_tax_id(call: Any, recorded: list[httpx.Request]) -> None:
    await call(
        "create_supplier",
        {"name": "ספק חדש", "contact_name": "אבי", "email": "avi@new.example"},
        {("POST", "/api/v1/suppliers"): {"id": SUP}},
    )
    assert body(posts(recorded)[0]) == {
        "name": "ספק חדש",
        "contacts": [{"name": "אבי", "email": "avi@new.example", "is_primary": True}],
    }


@pytest.mark.parametrize(
    ("tool", "args", "message"),
    [
        ("create_supplier", {"name": "פלסטופק"}, "already exists"),
        ("create_customer", {"name": "עיריית חולון", "kind": "municipality"}, "already exists"),
        ("create_customer", {"name": "חולון", "kind": "municipality"}, "similar customer exists"),
    ],
)
async def test_creating_a_duplicate_partner_is_refused(
    tool: str, args: dict[str, Any], message: str, call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match=message):
        await call(tool, args)
    assert posts(recorded) == []


async def test_similar_partner_can_be_created_once_confirmed(
    call: Any, recorded: list[httpx.Request]
) -> None:
    await call(
        "create_customer",
        {"name": "חולון", "kind": "other", "allow_similar": True},
        {("POST", "/api/v1/customers"): {"id": CUS}},
    )
    assert body(posts(recorded)[0])["name"] == "חולון"


@pytest.mark.parametrize("kind", ["customer", "supplier"])
async def test_add_partner_note_by_name(
    kind: str, call: Any, recorded: list[httpx.Request]
) -> None:
    partner = SUP if kind == "supplier" else CUS
    name = partner
    out = await call(
        "add_partner_note",
        {"kind": kind, "partner_id": name, "body": "מעדיפים ימי ראשון"},
        {("POST", f"/api/v1/{kind}s/{partner}/notes"): {"id": DOC, "body": "x"}},
    )
    assert body(posts(recorded)[0]) == {"body": "מעדיפים ימי ראשון"}
    assert out["invalidates"] == ["partners"]


# --- validation --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "args"),
    [
        (
            "adjust_stock",
            {"item_sku": BAG28, "action": "add", "quantity": "NaN", "reason_code": "damage"},
        ),
        (
            "adjust_stock",
            {"item_sku": BAG28, "action": "add", "quantity": "Infinity", "reason_code": "damage"},
        ),
        (
            "adjust_stock",
            {"item_sku": BAG28, "action": "multiply", "quantity": "1", "reason_code": "damage"},
        ),
        ("create_receipt", {"supplier_id": SUP, "lines": [{"item_sku": BAG28, "quantity": "0"}]}),
        ("create_shipment", {"customer_id": CUS, "lines": [{"item_sku": BAG28, "quantity": "-1"}]}),
        ("create_receipt", {"supplier_id": SUP, "lines": []}),
        (
            "create_item",
            {
                "sku": "A",
                "name_he": "א",
                "category": "שקיות",
                "base_unit": "unit",
                "reorder_point": "-1",
            },
        ),
        ("update_item", {"item_sku": BAG28, "reorder_point": "-2"}),
    ],
)
async def test_invalid_arguments_fail_before_any_write(
    name: str, args: dict[str, Any], call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError):
        await call(name, args, bound={BAG28: 1})
    assert posts(recorded) == []


def test_validators_unit() -> None:
    validation.require_finite("x", Decimal("1.5"))
    for bad in (Decimal("NaN"), Decimal("Infinity"), Decimal("-Infinity")):
        with pytest.raises(ToolError, match=r"validation\.failed"):
            validation.require_finite("x", bad)
    with pytest.raises(ToolError, match=r"validation\.failed"):
        validation.validate_reorder_point(Decimal("-0.001"))
    validation.validate_reorder_point(Decimal(0))
    with pytest.raises(ToolError, match=r"validation\.failed"):
        validation.validate_lines([validation.LineArg(item_sku="x", quantity=Decimal(0))])
    assert validation.dec_str(Decimal("1E+3")) == "1000"
    assert validation.dec_str(Decimal("-5")) == "-5"


async def test_write_tool_without_execution_context_makes_no_write(
    make_http: Factory, monkeypatch: pytest.MonkeyPatch, recorded: list[httpx.Request]
) -> None:
    http = make_http(world({("POST", "/api/v1/items"): {"id": BAG28, "version": 1}}))
    monkeypatch.setattr(tools_write, "client_from_request", lambda: BackendClient(http, "t", None))
    async with Client(mcp) as client:
        with pytest.raises(ToolError):
            await client.call_tool(
                "create_item",
                {"sku": "A", "name_he": "א", "category": "שקיות", "base_unit": "unit"},
            )
    assert posts(recorded) == []


# --- the approved card pins the effect (review I6) -----------------------------------------


STALE = {"plan": 1}


@pytest.mark.parametrize(
    ("name", "args", "responses"),
    [
        (
            "adjust_stock",
            {"item_sku": BAG28, "action": "remove", "quantity": "3", "reason_code": "damage"},
            {},
        ),
        (
            "create_receipt",
            {"supplier_id": SUP, "lines": [{"item_sku": BAG28, "quantity": "1"}]},
            {},
        ),
        (
            "create_shipment",
            {"customer_id": CUS, "lines": [{"item_sku": BAG28, "quantity": "1"}]},
            {},
        ),
        (
            "create_transfer",
            {
                "from_location": "WH1",
                "to_location": "WH2",
                "lines": [{"item_sku": BAG28, "quantity": "1"}],
            },
            {},
        ),
        ("add_partner_note", {"kind": "supplier", "partner_id": SUP, "body": "x"}, {}),
        ("create_customer", {"name": "לקוח חדש", "kind": "other"}, {}),
        ("create_supplier", {"name": "ספק חדש", "phone": "03-1"}, {}),
        ("publish_item", {"item_sku": BAG28}, {}),
        ("unpublish_item", {"item_sku": BAG28}, {}),
    ],
)
async def test_a_changed_plan_is_refused_with_a_clear_conflict_and_nothing_is_written(
    name: str, args: dict[str, Any], responses: Responses, call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(name, args, responses, bound=STALE)
    assert out["ok"] is False
    assert out["error"]["code"] == "version.conflict"
    assert out["invalidates"] == []
    assert posts(recorded) == []


async def test_a_set_to_whose_stock_moved_since_the_card_is_refused_not_recomputed(
    make_http: Factory, monkeypatch: pytest.MonkeyPatch, recorded: list[httpx.Request]
) -> None:
    args = {
        "item_sku": BAG28,
        "action": "set_to",
        "quantity": "28",
        "unit": "carton",
        "reason_code": "count_error",
    }
    quiet = httpx.AsyncClient(transport=backend_mock(world()), base_url="http://api")
    card = await build_preview("adjust_stock", args, BackendClient(quiet, "t", None))
    # the stock moved after the card (7500 -> 7400): the same delta would land on another total
    moved = dict(ITEMS_MOVED)
    http = make_http(world({("GET", f"/api/v1/items/{BAG28}"): moved}))
    monkeypatch.setattr(
        tools_write,
        "client_from_request",
        lambda: BackendClient(http, "t", ctx_of(card.bound_versions)),
    )
    async with Client(mcp) as client:
        out = (await client.call_tool("adjust_stock", args)).structured_content
    assert out["error"]["code"] == "version.conflict"
    assert posts(recorded) == []


ITEMS_MOVED = {
    **ITEMS[0],
    "stat": {**ITEMS[0]["stat"], "on_hand": "7400", "on_hand_display": "29.6"},
}


async def test_the_card_binds_the_same_digest_the_tool_checks(call: Any) -> None:
    out = await call(
        "publish_item",
        {"item_sku": BAG28},
        {("POST", f"/api/v1/items/{BAG28}/publish"): {"id": BAG28, "version": 3}},
    )
    assert out["ok"] is True  # the auto-bound card digest matches a fresh resolution


# --- G6: notes, the paper's own number and the date on documents -------------------------


async def test_receipt_carries_notes_external_ref_and_the_date(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "create_receipt",
        {
            "supplier_id": SUP,
            "lines": [{"item_sku": BAG40, "quantity": "1", "unit": "carton"}],
            "notes": "נמסר בבוקר",
            "external_ref": " 4471 ",
            "occurred_on": "2026-12-15",
        },
        {("POST", "/api/v1/receipts"): doc_json(1, "RCP-0001")},
    )
    sent = body(posts(recorded)[0])
    assert sent["notes"] == "נמסר בבוקר"
    assert sent["external_ref"] == "4471"
    assert sent["occurred_at"] == "2026-12-15T10:00:00Z"  # local noon, so the date cannot shift
    assert out["ok"] is True


async def test_shipment_and_transfer_take_notes_and_the_date(
    call: Any, recorded: list[httpx.Request]
) -> None:
    await call(
        "create_shipment",
        {
            "customer_id": CUS,
            "lines": [{"item_sku": ROLL, "quantity": "1"}],
            "external_ref": "PO-9",
        },
        {("POST", "/api/v1/shipments"): doc_json(1, "SHP-0001")},
    )
    assert body(posts(recorded)[-1])["external_ref"] == "PO-9"
    await call(
        "create_transfer",
        {
            "from_location": "WH1",
            "to_location": "WH2",
            "lines": [{"item_sku": ROLL, "quantity": "1"}],
            "notes": "דחוף",
            "occurred_on": "2026-12-16",
        },
        {("POST", "/api/v1/transfers"): doc_json(1, "TRF-0001")},
    )
    sent = body(posts(recorded)[-1])
    assert sent["notes"] == "דחוף"
    assert sent["occurred_at"] == "2026-12-16T10:00:00Z"
    assert "external_ref" not in sent  # a transfer has no external reference


async def test_a_changed_note_after_approval_refuses_with_version_conflict(call: Any) -> None:
    args = {
        "supplier_id": SUP,
        "lines": [{"item_sku": BAG40, "quantity": "1"}],
        "external_ref": "1",
    }
    other = {**args, "external_ref": "2"}
    card = await build_preview(
        "create_receipt",
        other,
        BackendClient(
            httpx.AsyncClient(transport=backend_mock(world()), base_url="http://api"), "t", None
        ),
    )
    out = await call(
        "create_receipt",
        args,
        {("POST", "/api/v1/receipts"): doc_json(1, "RCP-0001")},
        bound=card.bound_versions,
    )
    assert out["ok"] is False
    assert out["error"]["code"] == "version.conflict"


@pytest.mark.parametrize(
    ("extra", "message"),
    [
        ({"notes": ""}, "notes must be 1-2000"),
        ({"notes": "x" * 2001}, "notes must be 1-2000"),
        ({"external_ref": "y" * 65}, "external_ref must be 1-64"),
    ],
)
async def test_document_meta_limits_are_refused_before_writing(
    extra: dict[str, Any], message: str, call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match=message):
        await call(
            "create_receipt",
            {"supplier_id": SUP, "lines": [{"item_sku": BAG28, "quantity": "1"}], **extra},
        )
    assert posts(recorded) == []


# --- G23: category, barcode, safety stock, lots and tags on items ------------------------

CAT2 = "018f0000-0000-7000-8000-000000000101"
TWO_CATEGORIES = {
    ("GET", "/api/v1/categories"): {
        "items": [
            {"id": CAT, "slug": "bags", "name_he": "שקיות", "name_en": "Bags"},
            {"id": CAT2, "slug": "rolls", "name_he": "גלילים", "name_en": "Rolls"},
        ]
    }
}


async def test_create_item_carries_barcode_safety_stock_lots_and_tags(
    call: Any, recorded: list[httpx.Request]
) -> None:
    await call(
        "create_item",
        {
            "sku": "NEW-1",
            "name_he": "פריט חדש",
            "category": "bags",
            "base_unit": "unit",
            "barcode": "7290001234567",
            "safety_stock": "50",
            "tracks_lots": True,
            "sector_tags": ["municipal", " "],
        },
        {("POST", "/api/v1/items"): {"id": ROLL, "version": 1}},
    )
    sent = body(posts(recorded)[0])
    assert sent["barcode"] == "7290001234567"
    assert sent["safety_stock"] == "50"
    assert sent["tracks_lots"] is True
    assert sent["sector_tags"] == ["municipal"]


@pytest.mark.parametrize("barcode", ["123", "12345678901234567", "abcdefgh1234"])
async def test_create_item_refuses_a_bad_barcode(
    barcode: str, call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match="barcode must be 8 to 14 digits"):
        await call(
            "create_item",
            {
                "sku": "N",
                "name_he": "x",
                "category": "bags",
                "base_unit": "unit",
                "barcode": barcode,
            },
        )
    assert posts(recorded) == []


async def test_update_item_can_change_the_category_and_lots(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "update_item",
        {"item_sku": BAG28, "category": "גלילים", "tracks_lots": True, "sector_tags": ["x"]},
        {**TWO_CATEGORIES, ("PATCH", f"/api/v1/items/{BAG28}"): ITEMS[0]},
    )
    assert body(posts(recorded)[0]) == {
        "tracks_lots": True,
        "category_id": CAT2,
        "sector_tags": ["x"],
        "version": 3,
    }
    assert out["ok"] is True


async def test_update_item_refuses_a_bad_barcode_and_an_unknown_category(
    call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match="barcode must be 8 to 14 digits"):
        await call("update_item", {"item_sku": BAG28, "barcode": "12"})
    with pytest.raises(ToolError, match="not found"):
        await call("update_item", {"item_sku": BAG28, "category": "nothing"})
    assert posts(recorded) == []


async def test_update_item_refuses_when_the_resolved_category_changed_after_the_card(
    call: Any, recorded: list[httpx.Request]
) -> None:
    args = {"item_sku": BAG28, "category": "bags"}
    other = {
        ("GET", "/api/v1/categories"): {
            "items": [{"id": CAT2, "slug": "bags", "name_he": "שקיות", "name_en": "Bags"}]
        }
    }
    card = await build_preview(
        "update_item",
        args,
        BackendClient(
            httpx.AsyncClient(transport=backend_mock(world()), base_url="http://api"), "t", None
        ),
    )
    out = await call(
        "update_item",
        args,
        {**other, ("PATCH", f"/api/v1/items/{BAG28}"): ITEMS[0]},
        bound=card.bound_versions,
    )
    assert out["error"]["code"] == "version.conflict"
    assert posts(recorded) == []


async def test_a_new_partner_card_binds_a_digest_of_every_field_it_shows() -> None:
    quiet = httpx.AsyncClient(transport=backend_mock(world()), base_url="http://api")
    client = BackendClient(quiet, "t", None)
    base = {"name": "לקוח חדש", "kind": "other"}
    one = await build_preview("create_customer", base, client)
    two = await build_preview("create_customer", {**base, "phone": "03-1"}, client)
    assert PLAN_KEY in one.bound_versions
    assert one.bound_versions[PLAN_KEY] != two.bound_versions[PLAN_KEY]
    sup = await build_preview("create_supplier", {"name": "ספק חדש"}, client)
    assert PLAN_KEY in sup.bound_versions


async def test_every_write_tool_binds_something_the_tool_then_checks() -> None:
    """A write tool's card binds a plan digest or an entity version, and the tool checks it.

    Adding a write tool fails this test until it is classified here.
    """
    async with Client(mcp) as client:
        tools = {t.name for t in await client.list_tools() if not t.annotations.read_only_hint}
    assert tools == EXPECTED_TOOLS | NEW_WRITE_TOOLS
    checks = ("_plan_changed(", "_bound_version(")
    helpers: dict[str, Any] = {
        "_apply(": tools_write_more._apply,
        "_item_toggle(": tools_write._item_toggle,
        "_document_command(": tools_write._document_command,
    }
    for name, fn in helpers.items():
        assert any(c in inspect.getsource(fn) for c in checks), name
    for tool in sorted(tools):
        module = tools_write_more if tool in NEW_WRITE_TOOLS else tools_write
        registered: Any = getattr(module, tool)
        source = inspect.getsource(registered)
        assert any(c in source for c in (*checks, *helpers)), f"{tool} binds nothing"

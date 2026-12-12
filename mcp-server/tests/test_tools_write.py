from __future__ import annotations

import json
from collections.abc import Callable
from decimal import Decimal
from typing import Any
from uuid import UUID

import httpx
import pytest
from fastmcp import Client
from fastmcp.exceptions import ToolError

from app import tools_write, validation
from app.backend import BackendClient, ExecContext, idem_key
from app.main import mcp
from tests.conftest import Responses

ITEM = "018f0000-0000-7000-8000-000000000001"
ITEM2 = "018f0000-0000-7000-8000-000000000002"
DOC = "018f0000-0000-7000-8000-000000000050"
PARTNER = "018f0000-0000-7000-8000-000000000031"
LOC_A = "018f0000-0000-7000-8000-000000000041"
LOC_B = "018f0000-0000-7000-8000-000000000042"
REVERSAL = "018f0000-0000-7000-8000-000000000051"
CAT = "018f0000-0000-7000-8000-000000000100"
CONV = UUID("018f0000-0000-7000-8000-0000000000c1")
HEAVY_BAG = "שקית 50×60 ״כבדה״"  # noqa: RUF001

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

Factory = Callable[[Responses], httpx.AsyncClient]


def ctx_of(bound: dict[str, int] | None = None) -> ExecContext:
    return ExecContext(CONV, "call-1", bound or {})


@pytest.fixture
def call(make_http: Factory, monkeypatch: pytest.MonkeyPatch) -> Callable[..., Any]:
    async def run(
        name: str,
        args: dict[str, Any],
        responses: Responses,
        bound: dict[str, int] | None = None,
    ) -> Any:
        http = make_http(responses)
        monkeypatch.setattr(
            tools_write,
            "client_from_request",
            lambda: BackendClient(http, "t", ctx_of(bound)),
        )
        async with Client(mcp) as client:
            result = await client.call_tool(name, args)
        return result.structured_content

    return run


def body(request: httpx.Request) -> Any:
    return json.loads(request.content)


def key(request: httpx.Request) -> str:
    return request.headers["Idempotency-Key"]


def doc_json(version: int = 1, number: str = "ADJ-0007") -> dict[str, Any]:
    return {"id": DOC, "display_number": number, "number": 7, "version": version}


def problem(status: int, code: str) -> httpx.Response:
    return httpx.Response(
        status,
        json={"code": code, "message_he": "הודעה", "message_en": "message", "title": "t"},
    )


RULE_OFF = {"require_approval_before_post": False}
RULE_ON = {"require_approval_before_post": True}


# --- registry ----------------------------------------------------------------------------


async def test_exactly_fifteen_write_tools_not_read_only_with_invalidates() -> None:
    tools = {n: t for n, t in (await mcp.get_tools()).items() if n in EXPECTED_TOOLS}
    assert set(tools) == EXPECTED_TOOLS
    for tool in tools.values():
        assert tool.annotations is not None
        assert tool.annotations.readOnlyHint is False
        assert tool.meta is not None
        assert tool.meta["label_he"]
        assert tool.meta["invalidates"]
        assert tool.description
    all_tools = await mcp.get_tools()
    writes = {n for n, t in all_tools.items() if t.annotations and not t.annotations.readOnlyHint}
    assert writes == EXPECTED_TOOLS


# --- composite flow ----------------------------------------------------------------------


async def test_adjust_stock_creates_draft_then_posts_with_step_keys(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "adjust_stock",
        {"item_id": ITEM, "delta": "-5", "reason_code": "damage", "note": "קרטון קרוע"},
        {
            ("GET", f"/api/v1/items/{ITEM}"): {"base_uom_code": "unit"},
            ("POST", "/api/v1/adjustments"): doc_json(1),
            ("GET", "/api/v1/tenant/rules"): RULE_OFF,
            ("POST", f"/api/v1/documents/{DOC}/post"): doc_json(2),
        },
    )
    posts = [r for r in recorded if r.method == "POST"]
    assert [r.url.path for r in posts] == ["/api/v1/adjustments", f"/api/v1/documents/{DOC}/post"]
    assert key(posts[0]) == str(idem_key(ctx_of(), 0))
    assert key(posts[1]) == str(idem_key(ctx_of(), 1))
    assert body(posts[0]) == {
        "reason_code": "damage",
        "notes": "קרטון קרוע",
        "lines": [{"item_id": ITEM, "qty": "-5", "uom_code": "unit"}],
    }
    assert body(posts[1]) == {"version": 1}
    assert out == {
        "ok": True,
        "id": DOC,
        "document_number": "ADJ-0007",
        "invalidates": ["stock", "documents", "items"],
    }


async def test_shipment_with_approval_rule_runs_create_approve_post(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "create_shipment",
        {
            "customer_id": PARTNER,
            "lines": [{"item_id": ITEM, "qty": "3", "uom_code": "carton"}],
            "post": True,
        },
        {
            ("POST", "/api/v1/shipments"): doc_json(1, "SHP-0001"),
            ("GET", "/api/v1/tenant/rules"): RULE_ON,
            ("POST", f"/api/v1/documents/{DOC}/approve"): doc_json(2, "SHP-0001"),
            ("POST", f"/api/v1/documents/{DOC}/post"): doc_json(3, "SHP-0001"),
        },
    )
    posts = [r for r in recorded if r.method == "POST"]
    assert [r.url.path.rsplit("/", 1)[-1] for r in posts] == ["shipments", "approve", "post"]
    assert [key(r) for r in posts] == [str(idem_key(ctx_of(), i)) for i in range(3)]
    assert body(posts[1]) == {"version": 1}
    assert body(posts[2]) == {"version": 2}
    assert out["ok"] is True
    assert out["document_number"] == "SHP-0001"
    assert out["invalidates"] == ["stock", "documents"]


async def test_receipt_without_post_only_creates_draft(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "create_receipt",
        {"supplier_id": PARTNER, "lines": [{"item_id": ITEM, "qty": "10", "uom_code": "unit"}]},
        {("POST", "/api/v1/receipts"): doc_json(1, "RCP-0001")},
    )
    assert [r.url.path for r in recorded] == ["/api/v1/receipts"]
    assert out == {
        "ok": True,
        "id": DOC,
        "document_number": "RCP-0001",
        "invalidates": ["documents"],
    }


async def test_partial_failure_keeps_draft_and_reports_error(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "adjust_stock",
        {"item_id": ITEM, "delta": "-500", "reason_code": "damage"},
        {
            ("GET", f"/api/v1/items/{ITEM}"): {"base_uom_code": "unit"},
            ("POST", "/api/v1/adjustments"): doc_json(1),
            ("GET", "/api/v1/tenant/rules"): RULE_OFF,
            ("POST", f"/api/v1/documents/{DOC}/post"): problem(422, "stock.negative"),
        },
    )
    assert out["ok"] is False
    assert out["id"] == DOC
    assert out["document_number"] == "ADJ-0007"
    assert out["error"] == {"code": "stock.negative", "message_he": "הודעה"}
    assert out["invalidates"] == ["documents"]
    assert not any("cancel" in r.url.path for r in recorded)


async def test_failure_before_anything_changed_invalidates_nothing(call: Any) -> None:
    out = await call(
        "create_receipt",
        {"supplier_id": PARTNER, "lines": [{"item_id": ITEM, "qty": "1", "uom_code": "unit"}]},
        {("POST", "/api/v1/receipts"): problem(404, "supplier.not_found")},
    )
    assert out == {
        "ok": False,
        "error": {"code": "supplier.not_found", "message_he": "הודעה"},
        "invalidates": [],
    }


async def test_replay_sends_identical_keys(call: Any, recorded: list[httpx.Request]) -> None:
    responses: Responses = {
        ("GET", f"/api/v1/items/{ITEM}"): {"base_uom_code": "unit"},
        ("POST", "/api/v1/adjustments"): doc_json(1),
        ("GET", "/api/v1/tenant/rules"): RULE_OFF,
        ("POST", f"/api/v1/documents/{DOC}/post"): doc_json(2),
    }
    args = {"item_id": ITEM, "delta": "2", "reason_code": "found"}
    await call("adjust_stock", args, responses)
    await call("adjust_stock", args, responses)
    keys = [key(r) for r in recorded if r.method == "POST"]
    assert keys[:2] == keys[2:]


# --- version-bound tools -----------------------------------------------------------------


async def test_update_item_sends_bound_version(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        "update_item",
        {"item_id": ITEM, "fields": {"name_he": HEAVY_BAG, "reorder_point": "6000"}},
        {("PATCH", f"/api/v1/items/{ITEM}"): {"id": ITEM, "version": 5}},
        bound={ITEM: 4},
    )
    assert body(recorded[0]) == {"name_he": HEAVY_BAG, "reorder_point": "6000", "version": 4}
    assert key(recorded[0]) == str(idem_key(ctx_of(), 0))
    assert out["ok"] is True
    assert out["invalidates"] == ["items"]


async def test_update_item_version_conflict_surfaces_code(call: Any) -> None:
    out = await call(
        "update_item",
        {"item_id": ITEM, "fields": {"name_en": "x"}},
        {("PATCH", f"/api/v1/items/{ITEM}"): problem(409, "version.conflict")},
        bound={ITEM: 1},
    )
    assert out["ok"] is False
    assert out["error"]["code"] == "version.conflict"
    assert out["invalidates"] == []


async def test_update_item_without_bound_version_raises(call: Any) -> None:
    with pytest.raises(ToolError):
        await call(
            "update_item",
            {"item_id": ITEM, "fields": {"name_en": "x"}},
            {("PATCH", f"/api/v1/items/{ITEM}"): {"id": ITEM, "version": 2}},
        )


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
    assert out["document_number"] == "RCP-0002"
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
    assert out["ok"] is True
    assert out["id"] == REVERSAL
    assert out["document_number"] == "ADJ-0009"
    assert out["reversed_document_id"] == DOC


@pytest.mark.parametrize("name", ["publish_item", "unpublish_item"])
async def test_publish_toggles(name: str, call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        name,
        {"item_id": ITEM},
        {
            ("POST", f"/api/v1/items/{ITEM}/{name.split('_', maxsplit=1)[0]}"): {
                "id": ITEM,
                "version": 3,
            }
        },
    )
    assert recorded[0].content == b""
    assert out["ok"] is True
    assert out["invalidates"] == ["items"]


# --- bodies ------------------------------------------------------------------------------


async def test_transfer_copies_locations_and_resolves_base_unit(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "create_transfer",
        {
            "from_location_id": LOC_A,
            "to_location_id": LOC_B,
            "lines": [
                {"item_id": ITEM, "qty": "2", "uom_code": "carton"},
                {"item_id": ITEM2, "qty": "1.5"},
            ],
        },
        {
            ("GET", f"/api/v1/items/{ITEM2}"): {"base_uom_code": "roll"},
            ("POST", "/api/v1/transfers"): doc_json(1, "TRF-0001"),
        },
    )
    sent = body(next(r for r in recorded if r.method == "POST"))
    assert sent["lines"] == [
        {
            "item_id": ITEM,
            "qty": "2",
            "uom_code": "carton",
            "location_from_id": LOC_A,
            "location_to_id": LOC_B,
        },
        {
            "item_id": ITEM2,
            "qty": "1.5",
            "uom_code": "roll",
            "location_from_id": LOC_A,
            "location_to_id": LOC_B,
        },
    ]
    assert out["ok"] is True


async def test_create_item_defaults_display_unit_to_base(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "create_item",
        {"sku": "BAG-1", "name_he": HEAVY_BAG, "category_id": CAT, "base_uom_code": "unit"},
        {("POST", "/api/v1/items"): {"id": ITEM, "version": 1}},
    )
    assert body(recorded[0]) == {
        "sku": "BAG-1",
        "name_he": HEAVY_BAG,
        "category_id": CAT,
        "base_uom_code": "unit",
        "display_uom_code": "unit",
        "reorder_point": "0",
    }
    assert out["ok"] is True
    assert out["id"] == ITEM
    assert out["invalidates"] == ["items"]


async def test_create_customer_with_phone_sends_one_primary_contact(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "create_customer",
        {
            "name": "עיריית חולון",
            "kind": "municipality",
            "tax_id": "510000003",
            "phone": "03-5555555",
        },
        {("POST", "/api/v1/customers"): {"id": PARTNER}},
    )
    assert body(recorded[0]) == {
        "name": "עיריית חולון",
        "kind": "municipality",
        "tax_id": "510000003",
        "contacts": [{"name": "עיריית חולון", "phone": "03-5555555", "is_primary": True}],
    }
    assert out["invalidates"] == ["partners"]


async def test_create_customer_without_contact_details_sends_no_contacts(
    call: Any, recorded: list[httpx.Request]
) -> None:
    await call(
        "create_customer",
        {"name": "לקוח", "kind": "other", "contact_name": "דנה"},
        {("POST", "/api/v1/customers"): {"id": PARTNER}},
    )
    assert "contacts" not in body(recorded[0])


async def test_create_supplier_never_sends_tax_id(call: Any, recorded: list[httpx.Request]) -> None:
    await call(
        "create_supplier",
        {"name": "פלסטופק", "contact_name": "אבי", "email": "avi@plastopack.example"},
        {("POST", "/api/v1/suppliers"): {"id": PARTNER}},
    )
    assert body(recorded[0]) == {
        "name": "פלסטופק",
        "contacts": [{"name": "אבי", "email": "avi@plastopack.example", "is_primary": True}],
    }


@pytest.mark.parametrize("kind", ["customer", "supplier"])
async def test_add_partner_note(kind: str, call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        "add_partner_note",
        {"kind": kind, "partner_id": PARTNER, "body": "מעדיפים ימי ראשון"},
        {("POST", f"/api/v1/{kind}s/{PARTNER}/notes"): {"id": DOC, "body": "x"}},
    )
    assert body(recorded[0]) == {"body": "מעדיפים ימי ראשון"}
    assert out["invalidates"] == ["partners"]


# --- validation --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "args"),
    [
        ("adjust_stock", {"item_id": ITEM, "delta": "0", "reason_code": "damage"}),
        ("adjust_stock", {"item_id": ITEM, "delta": "NaN", "reason_code": "damage"}),
        (
            "create_receipt",
            {"supplier_id": PARTNER, "lines": [{"item_id": ITEM, "qty": "0", "uom_code": "unit"}]},
        ),
        (
            "create_shipment",
            {"customer_id": PARTNER, "lines": [{"item_id": ITEM, "qty": "-0", "uom_code": "unit"}]},
        ),
        (
            "create_transfer",
            {
                "from_location_id": LOC_A,
                "to_location_id": LOC_B,
                "lines": [{"item_id": ITEM, "qty": "Infinity", "uom_code": "unit"}],
            },
        ),
        (
            "create_item",
            {
                "sku": "A",
                "name_he": "א",
                "category_id": CAT,
                "base_uom_code": "unit",
                "reorder_point": "-1",
            },
        ),
        ("update_item", {"item_id": ITEM, "fields": {"reorder_point": "-2"}}),
    ],
)
async def test_invalid_arguments_fail_before_any_backend_call(
    name: str, args: dict[str, Any], call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError) as info:
        await call(name, args, {}, bound={ITEM: 1})
    # NaN/Infinity are already rejected by the tool's own argument schema.
    assert "validation.failed" in str(info.value) or "finite" in str(info.value)
    assert recorded == []


def test_validators_unit() -> None:
    validation.require_finite("x", Decimal("1.5"))
    for bad in (Decimal("NaN"), Decimal("Infinity"), Decimal("-Infinity")):
        with pytest.raises(ToolError, match=r"validation\.failed"):
            validation.require_finite("x", bad)
    with pytest.raises(ToolError, match=r"validation\.failed"):
        validation.validate_delta(Decimal(0))
    validation.validate_delta(Decimal("-0.5"))
    with pytest.raises(ToolError, match=r"validation\.failed"):
        validation.validate_reorder_point(Decimal("-0.001"))
    validation.validate_reorder_point(Decimal(0))
    with pytest.raises(ToolError, match=r"validation\.failed"):
        validation.validate_lines([validation.LineArg(item_id=UUID(ITEM), qty=Decimal(0))])
    assert validation.dec_str(Decimal("1E+3")) == "1000"
    assert validation.dec_str(Decimal("-5")) == "-5"


async def test_post_timeout_after_create_reports_the_draft(call: Any) -> None:
    def boom(_request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow")

    out = await call(
        "create_receipt",
        {
            "supplier_id": PARTNER,
            "lines": [{"item_id": ITEM, "qty": "1", "uom_code": "unit"}],
            "post": True,
        },
        {
            ("POST", "/api/v1/receipts"): doc_json(1, "RCP-0005"),
            ("GET", "/api/v1/tenant/rules"): RULE_OFF,
            ("POST", f"/api/v1/documents/{DOC}/post"): boom,
        },
    )
    assert out["ok"] is False
    assert out["id"] == DOC
    assert out["document_number"] == "RCP-0005"
    assert out["error"]["code"] == "backend.unavailable"
    # R17: the post may have committed, so stock views must refresh too.
    assert out["invalidates"] == ["stock", "documents"]


async def test_non_json_reply_at_post_step_invalidates_stock(call: Any) -> None:
    out = await call(
        "create_receipt",
        {
            "supplier_id": PARTNER,
            "lines": [{"item_id": ITEM, "qty": "1", "uom_code": "unit"}],
            "post": True,
        },
        {
            ("POST", "/api/v1/receipts"): doc_json(1, "RCP-0008"),
            ("GET", "/api/v1/tenant/rules"): RULE_OFF,
            ("POST", f"/api/v1/documents/{DOC}/post"): httpx.Response(200, content=b"<html>"),
        },
    )
    assert out["error"]["code"] == "backend.unavailable"
    assert out["invalidates"] == ["stock", "documents"]


async def test_non_json_reply_before_post_keeps_documents_only(call: Any) -> None:
    out = await call(
        "create_receipt",
        {
            "supplier_id": PARTNER,
            "lines": [{"item_id": ITEM, "qty": "1", "uom_code": "unit"}],
            "post": True,
        },
        {
            ("POST", "/api/v1/receipts"): doc_json(1, "RCP-0009"),
            ("GET", "/api/v1/tenant/rules"): httpx.Response(200, content=b"<html>"),
        },
    )
    assert out["error"]["code"] == "backend.unavailable"
    assert out["invalidates"] == ["documents"]


async def test_non_json_reply_after_create_reports_the_draft(call: Any) -> None:
    out = await call(
        "create_receipt",
        {
            "supplier_id": PARTNER,
            "lines": [{"item_id": ITEM, "qty": "1", "uom_code": "unit"}],
            "post": True,
        },
        {
            ("POST", "/api/v1/receipts"): doc_json(1, "RCP-0006"),
            ("GET", "/api/v1/tenant/rules"): httpx.Response(200, content=b"<html>"),
        },
    )
    assert out["error"]["code"] == "backend.unavailable"
    assert out["id"] == DOC


async def test_write_tool_without_execution_context_makes_no_backend_call(
    make_http: Factory, monkeypatch: pytest.MonkeyPatch, recorded: list[httpx.Request]
) -> None:
    http = make_http({("POST", "/api/v1/items"): {"id": ITEM, "version": 1}})
    monkeypatch.setattr(tools_write, "client_from_request", lambda: BackendClient(http, "t", None))
    async with Client(mcp) as client:
        with pytest.raises(ToolError):
            await client.call_tool(
                "create_item",
                {"sku": "A", "name_he": "א", "category_id": CAT, "base_uom_code": "unit"},
            )
    assert recorded == []

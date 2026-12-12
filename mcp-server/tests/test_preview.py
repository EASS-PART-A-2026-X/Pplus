from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import httpx
import pytest

from app import preview
from app.main import app, mcp
from app.preview import PREVIEW_BUILDERS
from app.settings import get_settings
from tests.conftest import Responses

ITEM = "018f0000-0000-7000-8000-000000000001"
ITEM2 = "018f0000-0000-7000-8000-000000000002"
MISSING = "018f0000-0000-7000-8000-0000000000ff"
DOC = "018f0000-0000-7000-8000-000000000050"
CUSTOMER = "018f0000-0000-7000-8000-000000000031"
SUPPLIER = "018f0000-0000-7000-8000-000000000030"
LOC_A = "018f0000-0000-7000-8000-000000000070"
LOC_B = "018f0000-0000-7000-8000-000000000071"
CAT = "018f0000-0000-7000-8000-000000000100"
HEAVY_BAG = "שקית 50×60 ״כבדה״"  # noqa: RUF001
FIXTURES = Path(__file__).parent / "fixtures"

Factory = Callable[[Responses], httpx.AsyncClient]
Call = Callable[..., Awaitable[httpx.Response]]


def fx(name: str) -> Any:
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


def item_json(item_id: str = ITEM, name: str = HEAVY_BAG, version: int = 3) -> dict[str, Any]:
    item: dict[str, Any] = fx("item_full")
    item.update(id=item_id, name_he=name, version=version)
    return item


def problem(status: int, code: str) -> httpx.Response:
    return httpx.Response(
        status, json={"code": code, "message_he": "לא נמצא", "message_en": "nf", "title": "t"}
    )


def doc_json(kind: str = "receipt", status: str = "draft", version: int = 4) -> dict[str, Any]:
    doc: dict[str, Any] = fx("document_receipt")
    doc.update(kind=kind, status=status, version=version, display_number="RCP-0001")
    return doc


ITEM_OK: Responses = {
    ("GET", f"/api/v1/items/{ITEM}"): item_json(),
    ("GET", "/api/v1/tenant/rules"): {"require_approval_before_post": False},
    ("GET", "/api/v1/uoms/unit"): {"code": "unit", "name_he": "יחידה"},
    ("GET", "/api/v1/uoms/carton"): {"code": "carton", "name_he": "קרטון"},
    ("GET", f"/api/v1/items/{ITEM}/units"): fx("item_units"),
    ("GET", "/api/v1/adjustment-reasons"): fx("adjustment_reasons"),
}


@pytest.fixture
def post(make_http: Factory, monkeypatch: pytest.MonkeyPatch) -> Call:
    async def run(
        tool: str,
        args: dict[str, Any],
        responses: Responses | None = None,
        headers: dict[str, str] | None = None,
    ) -> httpx.Response:
        http = make_http(responses or {})
        monkeypatch.setattr(preview, "_http", lambda: http)
        h = {"Authorization": "Bearer tok", "X-Preview-Secret": "test-secret"}
        h.update(headers or {})
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://mcp"
        ) as client:
            return await client.post(
                "/internal/preview", json={"tool": tool, "args": args}, headers=h
            )

    return run


# --- the review-focus cases ---------------------------------------------------------------


async def test_adjust_stock_shows_before_and_after(post: Call) -> None:
    resp = await post(
        "adjust_stock",
        {"item_id": ITEM, "delta": "-500", "reason_code": "damage", "note": "n"},
        ITEM_OK,
    )
    assert resp.status_code == 200, resp.text
    out = resp.json()
    assert set(out) == {
        "title_he",
        "title_en",
        "lines",
        "bound_versions",
        "invalidates",
        "confirm_label_he",
    }
    assert f'"{HEAVY_BAG}"' in out["title_he"]
    assert out["lines"][1]["after"] == "פגום"  # the reason's Hebrew label, not the code
    assert out["bound_versions"] == {}
    assert out["confirm_label_he"] == "אשר"
    assert out["invalidates"] == ["stock", "documents", "items"]
    stock = out["lines"][0]
    assert set(stock) == {"label_he", "before", "after"}
    assert HEAVY_BAG in stock["label_he"]
    assert stock["before"] == "12000.000 יחידה"
    assert stock["after"] == "11500.000 יחידה"


async def test_adjust_stock_note_is_shown_quoted(post: Call) -> None:
    resp = await post(
        "adjust_stock",
        {"item_id": ITEM, "delta": "5", "reason_code": "damage", "note": "נמצא במחסן"},
        ITEM_OK,
    )
    assert any('"נמצא במחסן"' in (line["after"] or "") for line in resp.json()["lines"])


async def test_post_document_binds_document_version(post: Call) -> None:
    resp = await post(
        "post_document",
        {"document_id": DOC},
        {("GET", f"/api/v1/documents/{DOC}"): doc_json(version=4)},
    )
    assert resp.status_code == 200
    assert resp.json()["bound_versions"] == {DOC: 4}


async def test_update_item_binds_item_version_and_shows_changes(post: Call) -> None:
    resp = await post(
        "update_item",
        {"item_id": ITEM, "fields": {"reorder_point": "7000", "name_he": "חדש"}},
        ITEM_OK,
    )
    out = resp.json()
    assert out["bound_versions"] == {ITEM: 3}
    afters = {line["after"] for line in out["lines"]}
    assert "7000" in afters
    assert '"חדש"' in afters
    before = {line["before"] for line in out["lines"]}
    assert "5000.000" in before


@pytest.mark.parametrize(("rule", "label"), [(True, "אישור ורישום"), (False, "אשר")])
async def test_shipment_post_confirm_label(post: Call, rule: bool, label: str) -> None:
    resp = await post(
        "create_shipment",
        {"customer_id": CUSTOMER, "lines": [{"item_id": ITEM, "qty": "10"}], "post": True},
        {
            **ITEM_OK,
            ("GET", f"/api/v1/customers/{CUSTOMER}"): fx("customer"),
            ("GET", "/api/v1/tenant/rules"): {"require_approval_before_post": rule},
        },
    )
    assert resp.status_code == 200
    out = resp.json()
    assert out["confirm_label_he"] == label
    assert out["invalidates"] == ["stock", "documents"]
    assert any("10 יחידה" in (line["after"] or "") for line in out["lines"])


async def test_shipment_without_post_is_draft_only(post: Call) -> None:
    resp = await post(
        "create_shipment",
        {"customer_id": CUSTOMER, "lines": [{"item_id": ITEM, "qty": "10"}]},
        {**ITEM_OK, ("GET", f"/api/v1/customers/{CUSTOMER}"): fx("customer")},
    )
    out = resp.json()
    assert out["confirm_label_he"] == "אשר"
    assert out["invalidates"] == ["documents"]


async def test_unknown_item_is_not_found(post: Call) -> None:
    resp = await post(
        "adjust_stock",
        {"item_id": MISSING, "delta": "1", "reason_code": "x"},
        {("GET", f"/api/v1/items/{MISSING}"): problem(404, "item.not_found")},
    )
    assert resp.status_code == 422
    assert resp.json() == {"code": "not_found", "message_he": "לא נמצא"}


@pytest.mark.parametrize("delta", ["1,000", "-0", "0", "NaN", "Infinity", "-Infinity", "abc", ""])
async def test_bad_delta_is_validation_failed(post: Call, delta: str) -> None:
    resp = await post(
        "adjust_stock", {"item_id": ITEM, "delta": delta, "reason_code": "x"}, ITEM_OK
    )
    assert resp.status_code == 422
    body = resp.json()
    assert body["code"] == "validation.failed"
    assert body["message_he"]


@pytest.mark.parametrize("qty", ["0", "-1", "NaN", "Infinity", "1,5"])
async def test_bad_line_qty_is_validation_failed(post: Call, qty: str) -> None:
    resp = await post(
        "create_receipt",
        {"supplier_id": SUPPLIER, "lines": [{"item_id": ITEM, "qty": qty}]},
        ITEM_OK,
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "validation.failed"


async def test_empty_lines_and_bad_note_and_bad_reorder_point(post: Call) -> None:
    for tool, args in (
        ("create_receipt", {"supplier_id": SUPPLIER, "lines": []}),
        ("add_partner_note", {"kind": "customer", "partner_id": CUSTOMER, "body": "  "}),
        ("update_item", {"item_id": ITEM, "fields": {"reorder_point": "-1"}}),
        (
            "create_item",
            {
                "sku": "A",
                "name_he": "א",
                "category_id": CAT,
                "base_uom_code": "unit",
                "reorder_point": "NaN",
            },
        ),
    ):
        resp = await post(tool, args, ITEM_OK)
        assert resp.status_code == 422, tool
        assert resp.json()["code"] == "validation.failed", tool


async def test_unknown_tool_and_extra_or_missing_args(post: Call) -> None:
    for tool, args in (
        ("search_items", {"query": "x"}),
        ("nope", {}),
        ("adjust_stock", {"item_id": ITEM, "delta": "1"}),
        ("adjust_stock", {"item_id": "not-a-uuid", "delta": "1", "reason_code": "x"}),
        ("adjust_stock", {"item_id": ITEM, "delta": "1", "reason_code": "x", "bogus": 1}),
    ):
        resp = await post(tool, args, ITEM_OK)
        assert resp.status_code == 422, (tool, args)
        assert resp.json()["code"] == "validation.failed"


# --- guard --------------------------------------------------------------------------------


@pytest.mark.parametrize("headers", [{"X-Preview-Secret": "wrong"}, {"X-Preview-Secret": ""}])
async def test_wrong_secret_is_403(post: Call, headers: dict[str, str]) -> None:
    resp = await post(
        "adjust_stock", {"item_id": ITEM, "delta": "1", "reason_code": "x"}, ITEM_OK, headers
    )
    assert resp.status_code == 403


async def test_missing_secret_header_is_403(make_http: Factory) -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://mcp"
    ) as client:
        resp = await client.post(
            "/internal/preview",
            json={"tool": "adjust_stock", "args": {}},
            headers={"Authorization": "Bearer tok"},
        )
    assert resp.status_code == 403


async def test_empty_configured_secret_rejects_everything(
    post: Call, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PREVIEW_SECRET", "")
    get_settings.cache_clear()
    try:
        resp = await post(
            "adjust_stock",
            {"item_id": ITEM, "delta": "1", "reason_code": "x"},
            ITEM_OK,
            {"X-Preview-Secret": ""},
        )
    finally:
        get_settings.cache_clear()
    assert resp.status_code == 403


async def test_missing_bearer_is_401(post: Call) -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://mcp"
    ) as client:
        resp = await client.post(
            "/internal/preview",
            json={"tool": "adjust_stock", "args": {}},
            headers={"X-Preview-Secret": "test-secret"},
        )
    assert resp.status_code == 401


async def test_malformed_body_is_422(make_http: Factory) -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://mcp"
    ) as client:
        for content in (b"not json", b"[]", b'{"tool": 1, "args": {}}', b'{"tool": "x"}'):
            resp = await client.post(
                "/internal/preview",
                content=content,
                headers={"Authorization": "Bearer tok", "X-Preview-Secret": "test-secret"},
            )
            assert resp.status_code == 422, content
            assert resp.json()["code"] == "validation.failed"


async def test_no_preview_tool_is_exposed_over_mcp() -> None:
    assert not [n for n in await mcp.get_tools() if n.startswith("preview")]


async def test_every_write_tool_has_a_preview_builder() -> None:
    write = {
        n
        for n, t in (await mcp.get_tools()).items()
        if t.annotations and not t.annotations.readOnlyHint
    }
    assert write == set(PREVIEW_BUILDERS)


# --- backend failures ---------------------------------------------------------------------


async def test_backend_5xx_and_transport_errors_are_503(post: Call) -> None:
    def boom(_r: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow")

    args = {"item_id": ITEM, "delta": "1", "reason_code": "x"}
    for responder in (problem(500, "boom"), boom, httpx.Response(200, content=b"<html>")):
        resp = await post("adjust_stock", args, {("GET", f"/api/v1/items/{ITEM}"): responder})
        assert resp.status_code == 503
        assert resp.json()["code"] == "backend.unavailable"


async def test_other_backend_4xx_passes_code_through(post: Call) -> None:
    resp = await post(
        "adjust_stock",
        {"item_id": ITEM, "delta": "1", "reason_code": "x"},
        {("GET", f"/api/v1/items/{ITEM}"): problem(403, "auth.forbidden")},
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "auth.forbidden"


# --- the remaining tools: every builder, GET only -----------------------------------------

LINES = [{"item_id": ITEM, "qty": "2", "uom_code": "carton"}]
CASES: list[tuple[str, dict[str, Any], Responses]] = [
    (
        "create_item",
        {"sku": "S1", "name_he": "פריט", "category_id": CAT, "base_uom_code": "unit"},
        {
            ("GET", f"/api/v1/categories/{CAT}"): {"id": CAT, "name_he": "שקיות"},
            ("GET", "/api/v1/uoms/unit"): {"code": "unit", "name_he": "יחידה"},
        },
    ),
    ("publish_item", {"item_id": ITEM}, ITEM_OK),
    ("unpublish_item", {"item_id": ITEM}, ITEM_OK),
    (
        "create_receipt",
        {"supplier_id": SUPPLIER, "lines": LINES, "post": True},
        {
            **ITEM_OK,
            ("GET", f"/api/v1/suppliers/{SUPPLIER}"): fx("supplier"),
            ("GET", "/api/v1/tenant/rules"): {"require_approval_before_post": False},
        },
    ),
    (
        "create_transfer",
        {"from_location_id": LOC_A, "to_location_id": LOC_A, "lines": LINES},
        {
            **ITEM_OK,
            ("GET", f"/api/v1/locations/{LOC_A}"): fx("locations")["items"][0],
        },
    ),
    ("approve_document", {"document_id": DOC}, {("GET", f"/api/v1/documents/{DOC}"): doc_json()}),
    ("cancel_document", {"document_id": DOC}, {("GET", f"/api/v1/documents/{DOC}"): doc_json()}),
    (
        "reverse_document",
        {"document_id": DOC},
        {("GET", f"/api/v1/documents/{DOC}"): doc_json(status="posted")},
    ),
    (
        "create_customer",
        {"name": "עיריית חיפה", "kind": "municipality", "phone": "04-1"},
        {},
    ),
    ("create_supplier", {"name": "ספק"}, {}),
    (
        "add_partner_note",
        {"kind": "customer", "partner_id": CUSTOMER, "body": "התקשר מחר"},
        {("GET", f"/api/v1/customers/{CUSTOMER}"): fx("customer")},
    ),
]


@pytest.mark.parametrize(("tool", "args", "responses"), CASES, ids=[c[0] for c in CASES])
async def test_each_builder_returns_a_well_formed_preview(
    post: Call, recorded: list[httpx.Request], tool: str, args: dict[str, Any], responses: Responses
) -> None:
    resp = await post(tool, args, responses)
    assert resp.status_code == 200, resp.text
    out = resp.json()
    assert out["title_he"]
    assert out["title_en"]
    assert out["lines"]
    assert out["invalidates"]
    assert all(isinstance(v, int) for v in out["bound_versions"].values())
    assert {r.method for r in recorded} <= {"GET"}


async def test_transfer_with_unknown_location_is_not_found(post: Call) -> None:
    resp = await post(
        "create_transfer",
        {"from_location_id": LOC_A, "to_location_id": LOC_B, "lines": LINES},
        {
            **ITEM_OK,
            ("GET", f"/api/v1/locations/{LOC_A}"): fx("locations")["items"][0],
            ("GET", f"/api/v1/locations/{LOC_B}"): problem(404, "location.not_found"),
        },
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "not_found"


async def test_create_item_with_unknown_category_is_not_found(post: Call) -> None:
    resp = await post(
        "create_item",
        {"sku": "S1", "name_he": "פריט", "category_id": MISSING, "base_uom_code": "unit"},
        {
            ("GET", f"/api/v1/categories/{MISSING}"): problem(404, "category.not_found"),
            ("GET", "/api/v1/uoms/unit"): {"code": "unit", "name_he": "יחידה"},
        },
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "not_found"


async def test_previews_only_issue_gets(post: Call, recorded: list[httpx.Request]) -> None:
    await post(
        "adjust_stock",
        {"item_id": ITEM, "delta": "1", "reason_code": "damage", "note": "n"},
        ITEM_OK,
    )
    assert recorded
    assert {r.method for r in recorded} == {"GET"}
    assert all("Idempotency-Key" not in r.headers for r in recorded)
    assert all(r.headers["Authorization"] == "Bearer tok" for r in recorded)


# --- fix round 1: model text is validated, quoted or mapped ------------------------------


async def test_unknown_reason_is_not_found(post: Call) -> None:
    resp = await post(
        "adjust_stock", {"item_id": ITEM, "delta": "1", "reason_code": "bogus"}, ITEM_OK
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "not_found"


async def test_reason_requiring_a_note_without_one_is_422(post: Call) -> None:
    resp = await post(
        "adjust_stock", {"item_id": ITEM, "delta": "1", "reason_code": "damage"}, ITEM_OK
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "validation.failed"


async def test_line_unit_the_item_does_not_have_is_422(post: Call) -> None:
    resp = await post(
        "create_receipt",
        {"supplier_id": SUPPLIER, "lines": [{"item_id": ITEM, "qty": "1", "uom_code": "pallet"}]},
        {**ITEM_OK, ("GET", f"/api/v1/suppliers/{SUPPLIER}"): fx("supplier")},
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "not_found"


async def test_line_unit_is_shown_by_its_hebrew_name(post: Call) -> None:
    resp = await post(
        "create_receipt",
        {"supplier_id": SUPPLIER, "lines": [{"item_id": ITEM, "qty": "2", "uom_code": "carton"}]},
        {**ITEM_OK, ("GET", f"/api/v1/suppliers/{SUPPLIER}"): fx("supplier")},
    )
    assert any(line["after"] == "2 קרטון" for line in resp.json()["lines"])


async def test_unknown_base_unit_on_create_item_is_not_found(post: Call) -> None:
    resp = await post(
        "create_item",
        {"sku": "S1", "name_he": "פריט", "category_id": CAT, "base_uom_code": "zzz"},
        {
            ("GET", f"/api/v1/categories/{CAT}"): {"id": CAT, "name_he": "שקיות"},
            ("GET", "/api/v1/uoms/zzz"): problem(404, "uom.not_found"),
        },
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "not_found"


async def test_create_customer_kind_is_hebrew_and_names_are_quoted(post: Call) -> None:
    resp = await post("create_customer", {"name": "עיריית חיפה", "kind": "municipality"}, {})
    out = resp.json()
    assert out["title_he"] == 'יצירת לקוח: "עיריית חיפה"'
    assert out["title_en"] == 'Create customer: "עיריית חיפה"'
    assert "municipality" not in json.dumps(out, ensure_ascii=False)
    assert any(line["after"] == "רשות מקומית" for line in out["lines"])


async def test_update_item_category_is_resolved_to_its_name(post: Call) -> None:
    resp = await post(
        "update_item",
        {"item_id": ITEM, "fields": {"category_id": CAT}},
        {
            **ITEM_OK,
            ("GET", f"/api/v1/categories/{CAT}"): {"id": CAT, "name_he": "שקיות"},
            ("GET", "/api/v1/categories/018f0000-0000-7000-8000-000000000101"): {
                "id": "x",
                "name_he": "גלילים",
            },
        },
    )
    line = resp.json()["lines"][0]
    assert (line["before"], line["after"]) == ("גלילים", "שקיות")


async def test_update_item_unknown_category_is_not_found(post: Call) -> None:
    resp = await post(
        "update_item",
        {"item_id": ITEM, "fields": {"category_id": MISSING}},
        {**ITEM_OK, ("GET", f"/api/v1/categories/{MISSING}"): problem(404, "category.not_found")},
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "not_found"


async def test_location_is_resolved_by_id_not_by_scanning_a_page(
    post: Call, recorded: list[httpx.Request]
) -> None:
    await post(
        "create_transfer",
        {"from_location_id": LOC_A, "to_location_id": LOC_A, "lines": LINES},
        {**ITEM_OK, ("GET", f"/api/v1/locations/{LOC_A}"): fx("locations")["items"][0]},
    )
    paths = {r.url.path for r in recorded}
    assert f"/api/v1/locations/{LOC_A}" in paths
    assert "/api/v1/locations" not in paths


async def test_invalid_decimal_from_the_backend_is_422_not_500(post: Call) -> None:
    bad = item_json()
    bad["stat"]["on_hand"] = "abc"
    resp = await post(
        "adjust_stock",
        {"item_id": ITEM, "delta": "1", "reason_code": "damage", "note": "n"},
        {**ITEM_OK, ("GET", f"/api/v1/items/{ITEM}"): bad},
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "validation.failed"


# --- R23 -----------------------------------------------------------------------------------

CREATE_ITEM = {"sku": "S1", "name_he": "פריט", "category_id": CAT, "base_uom_code": "unit"}
CREATE_ITEM_OK: Responses = {
    ("GET", f"/api/v1/categories/{CAT}"): {"id": CAT, "name_he": "שקיות"},
    ("GET", "/api/v1/uoms/unit"): {"code": "unit", "name_he": "יחידה"},
}


async def test_create_item_display_unit_must_be_the_base_unit(post: Call) -> None:
    resp = await post("create_item", {**CREATE_ITEM, "display_uom_code": "carton"}, CREATE_ITEM_OK)
    assert resp.status_code == 422
    assert resp.json()["code"] == "validation.failed"


async def test_create_item_shows_the_display_unit(post: Call) -> None:
    resp = await post("create_item", {**CREATE_ITEM, "display_uom_code": "unit"}, CREATE_ITEM_OK)
    assert resp.status_code == 200
    assert {"label_he": "יחידת תצוגה", "before": None, "after": "יחידה"} in resp.json()["lines"]


async def test_weight_unit_on_a_line_is_rejected(post: Call) -> None:
    resp = await post(
        "create_receipt",
        {"supplier_id": SUPPLIER, "lines": [{"item_id": ITEM, "qty": "1", "uom_code": "kg"}]},
        {
            **ITEM_OK,
            ("GET", f"/api/v1/suppliers/{SUPPLIER}"): fx("supplier"),
            ("GET", f"/api/v1/items/{ITEM}/units"): [{"uom_code": "kg"}],
            ("GET", "/api/v1/uoms/kg"): {"code": "kg", "name_he": "ק״ג", "is_weight": True},
        },
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "validation.failed"


async def test_inactive_reason_is_not_found(post: Call) -> None:
    reasons = fx("adjustment_reasons")
    reasons["items"][0]["is_active"] = False
    resp = await post(
        "adjust_stock",
        {"item_id": ITEM, "delta": "1", "reason_code": "damage", "note": "n"},
        {**ITEM_OK, ("GET", "/api/v1/adjustment-reasons"): reasons},
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "not_found"


async def test_unit_code_is_escaped_in_the_path(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    raw: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        raw.append(request.url.raw_path)
        if request.url.path.endswith(CAT):
            return httpx.Response(200, json={"id": CAT, "name_he": "שקיות"})
        return httpx.Response(404, json={"code": "x", "message_he": "h", "message_en": "e"})

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler), base_url="http://api")
    monkeypatch.setattr(preview, "_http", lambda: http)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://mcp"
    ) as client:
        resp = await client.post(
            "/internal/preview",
            json={
                "tool": "create_item",
                "args": {**CREATE_ITEM, "base_uom_code": "../categories/x"},
            },
            headers={"Authorization": "Bearer tok", "X-Preview-Secret": "test-secret"},
        )
    assert resp.status_code == 422
    assert not any(p.endswith(b"/categories/x") for p in raw)
    assert not any(b"/uoms" in p for p in raw)  # rejected by the pattern, never requested


@pytest.mark.parametrize("code", [".", "..", "../x", "UNIT", "a" * 17, "a b", ""])
async def test_malformed_unit_code_is_rejected_before_any_request(
    post: Call, recorded: list[httpx.Request], code: str
) -> None:
    resp = await post("create_item", {**CREATE_ITEM, "base_uom_code": code}, CREATE_ITEM_OK)
    assert resp.status_code == 422
    assert resp.json()["code"] == "validation.failed"
    assert not [r for r in recorded if "/uoms" in r.url.path]

# ruff: noqa: RUF001, E501
"""WS5b write tools: execute, preview card, conflict and refusal for each new tool."""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from decimal import Decimal
from typing import Any
from uuid import UUID

import httpx
import pytest
from fastmcp import Client
from fastmcp.exceptions import ToolError

from app import preview, tools_write, tools_write_more
from app.backend import BackendClient, ExecContext, idem_key
from app.main import app, mcp
from app.plans import chain
from app.preview import build_preview
from app.resolve import PLAN_KEY
from app.settings import get_settings
from tests.conftest import Responses, backend_mock
from tests.world import BAG28, BAG40, CAT, CUS, DOC, ITEMS, LOC_A, LOC_B, ROLL, SUP, world

CONV = UUID("018f0000-0000-7000-8000-0000000000c1")
VEH = "018f0000-0000-7000-8000-000000000071"
DOC2 = "018f0000-0000-7000-8000-000000000052"
CAT2 = "018f0000-0000-7000-8000-000000000101"
NEW_LOC = "018f0000-0000-7000-8000-000000000043"
Factory = Callable[[Responses], httpx.AsyncClient]
Call = Callable[..., Awaitable[httpx.Response]]


def page(rows: list[Any]) -> dict[str, Any]:
    return {"items": rows, "next_cursor": None}


def problem(status: int, code: str) -> httpx.Response:
    return httpx.Response(
        status, json={"code": code, "message_he": "הודעה", "message_en": "message", "title": "t"}
    )


def ctx_of(bound: dict[str, int] | None = None) -> ExecContext:
    return ExecContext(CONV, "call-1", bound or {})


def body(request: httpx.Request) -> Any:
    return json.loads(request.content)


def writes(recorded: list[httpx.Request]) -> list[httpx.Request]:
    return [r for r in recorded if r.method in ("POST", "PATCH", "PUT", "DELETE")]


def vehicle(**over: Any) -> dict[str, Any]:
    return {
        "id": VEH,
        "name": "משאית 1",
        "plate": "12-345-67",
        "kind": "medium",
        "payload_kg": "3500",
        "cargo_length_m": "5.2",
        "cargo_width_m": "2.2",
        "cargo_height_m": "2.4",
        "driver_name": "דוד",
        "is_active": True,
        "pallet_spots": 8,
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
        **over,
    }


def document(
    kind: str = "receipt", status: str = "draft", version: int = 4, **over: Any
) -> dict[str, Any]:
    partner = {"receipt": {"supplier_id": SUP}, "shipment": {"customer_id": CUS}}.get(kind, {})
    return {
        "id": DOC,
        "kind": kind,
        "status": status,
        "version": version,
        "display_number": "RCP-0001",
        "number": 1,
        "notes": None,
        "external_ref": None,
        "occurred_at": "2026-12-01T10:00:00Z",
        "lines": [
            {
                "line_no": 1,
                "item_id": BAG28,
                "qty": "5",
                "uom_code": "carton",
                "location_from_id": None,
                "location_to_id": None,
            },
            {
                "line_no": 2,
                "item_id": ROLL,
                "qty": "2",
                "uom_code": "roll",
                "location_from_id": None,
                "location_to_id": None,
            },
        ],
        **partner,
        **over,
    }


DOC_URL = ("GET", f"/api/v1/documents/{DOC}")
VEH_URL = ("GET", f"/api/v1/vehicles/{VEH}")
VEH_LIST = ("GET", "/api/v1/vehicles")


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
            quiet = httpx.AsyncClient(
                transport=backend_mock(world(responses)), base_url="http://api"
            )
            try:
                bound = (
                    await build_preview(name, args, BackendClient(quiet, "t", None))
                ).bound_versions
            except Exception:  # a refused card: the tool must refuse too
                bound = {}
        for module in (tools_write, tools_write_more):
            monkeypatch.setattr(
                module, "client_from_request", lambda: BackendClient(http, "t", ctx_of(bound))
            )
        async with Client(mcp) as client:
            result = await client.call_tool(name, args)
        return result.structured_content

    return run


@pytest.fixture
def card(make_http: Factory, monkeypatch: pytest.MonkeyPatch) -> Call:
    async def run(
        tool: str, args: dict[str, Any], responses: Responses | None = None
    ) -> httpx.Response:
        http = make_http(world(responses))
        monkeypatch.setattr(preview, "_http", lambda: http)
        headers = {"Authorization": "Bearer tok", "X-Preview-Secret": "test-secret"}
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://mcp"
        ) as client:
            return await client.post(
                "/internal/preview", json={"tool": tool, "args": args}, headers=headers
            )

    return run


# --- update_partner ----------------------------------------------------------------------

PARTNER_OK = {("PATCH", f"/api/v1/customers/{CUS}"): {"id": CUS, "version": 1}}


async def test_update_partner_sets_the_phone_on_the_primary_contact(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "update_partner", {"kind": "customer", "partner_id": CUS, "phone": "03-1234567"}, PARTNER_OK
    )
    sent = writes(recorded)
    assert [r.url.path for r in sent] == [f"/api/v1/customers/{CUS}"]
    assert body(sent[0]) == {
        "contacts": [{"name": "עיריית חולון", "phone": "03-1234567", "is_primary": True}]
    }
    assert sent[0].headers["Idempotency-Key"] == str(idem_key(ctx_of(), 0))
    assert out["ok"] is True
    assert out["invalidates"] == ["partners"]


async def test_update_partner_keeps_the_other_contacts_and_fields(
    call: Any, recorded: list[httpx.Request]
) -> None:
    rows = {
        "id": CUS,
        "name": "עיריית חולון",
        "kind": "municipality",
        "is_active": True,
        "tax_id": None,
        "contacts": [
            {"name": "דנה", "phone": "03-1111111", "is_primary": False, "role": "מנהלת"},
            {"name": "יוסי", "phone": "03-2222222", "email": "y@x.co", "is_primary": True},
        ],
    }
    await call(
        "update_partner",
        {"kind": "customer", "partner_id": CUS, "email": "new@x.co"},
        {**PARTNER_OK, ("GET", f"/api/v1/customers/{CUS}"): rows},
    )
    contacts = body(writes(recorded)[0])["contacts"]
    assert contacts[0] == {
        "name": "דנה",
        "phone": "03-1111111",
        "is_primary": False,
        "role": "מנהלת",
    }
    assert contacts[1] == {
        "name": "יוסי",
        "phone": "03-2222222",
        "email": "new@x.co",
        "is_primary": True,
    }


async def test_update_partner_supplier_lead_time_and_customer_terms(
    call: Any, recorded: list[httpx.Request]
) -> None:
    await call(
        "update_partner",
        {"kind": "supplier", "partner_id": SUP, "lead_time_days": 3},
        {("PATCH", f"/api/v1/suppliers/{SUP}"): {"id": SUP}},
    )
    assert body(writes(recorded)[-1]) == {"lead_time_days": 3}
    await call(
        "update_partner",
        {
            "kind": "customer",
            "partner_id": CUS,
            "payment_terms": "net30",
            "customer_kind": "healthcare",
        },
        PARTNER_OK,
    )
    assert body(writes(recorded)[-1]) == {"payment_terms": "net30", "kind": "healthcare"}


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"kind": "supplier", "partner_id": SUP, "tax_id": "123"}, "customers only"),
        ({"kind": "customer", "partner_id": CUS, "lead_time_days": 3}, "suppliers only"),
        ({"kind": "customer", "partner_id": CUS, "phone": "abc"}, "phone number is not valid"),
        ({"kind": "customer", "partner_id": CUS, "email": "nope"}, "email address is not valid"),
        ({"kind": "customer", "partner_id": CUS}, "no fields to change"),
        ({"kind": "customer", "partner_id": CUS, "name": "בית חולים וולפסון"}, "already exists"),
        (
            {"kind": "customer", "partner_id": "עיריית חולון", "phone": "03-1234567"},
            "Call search_partners now",
        ),
        ({"kind": "supplier", "partner_id": SUP, "lead_time_days": -1}, "must be >= 0"),
    ],
)
async def test_update_partner_refusals_do_not_write(
    args: dict[str, Any], message: str, call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match=message):
        await call("update_partner", args, PARTNER_OK)
    assert writes(recorded) == []


async def test_update_partner_card_shows_before_and_after_and_deactivation_is_danger(
    card: Call,
) -> None:
    plain = (
        await card(
            "update_partner", {"kind": "customer", "partner_id": CUS, "name": "עיריית חולון החדשה"}
        )
    ).json()
    assert plain["danger"] is False
    assert {"label_he": "שם", "before": '"עיריית חולון"', "after": '"עיריית חולון החדשה"'} in plain[
        "lines"
    ]
    gone = (
        await card("update_partner", {"kind": "supplier", "partner_id": SUP, "is_active": False})
    ).json()
    assert gone["danger"] is True
    assert gone["confirm_label_he"] == "אישור פעולה בלתי הפיכה"
    assert "irreversible" in gone["lines"][-1]["after"]
    assert "בלתי" in gone["lines"][-1]["after"] or "לא מבטלים" in gone["lines"][-1]["after"]


async def test_update_partner_conflict_when_the_partner_changed_after_the_card(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "update_partner",
        {"kind": "customer", "partner_id": CUS, "phone": "03-1234567"},
        PARTNER_OK,
        bound={PLAN_KEY: 1},
    )
    assert out["ok"] is False
    assert out["error"]["code"] == "version.conflict"
    assert writes(recorded) == []


# --- update_draft_document ---------------------------------------------------------------


async def test_update_draft_replaces_lines_and_binds_the_document_version(
    call: Any, recorded: list[httpx.Request]
) -> None:
    answers = {
        DOC_URL: document(),
        ("PATCH", f"/api/v1/documents/{DOC}"): {
            "id": DOC,
            "version": 5,
            "display_number": "RCP-0001",
        },
    }
    out = await call(
        "update_draft_document",
        {
            "document_id": DOC,
            "lines": [{"item_sku": BAG28, "quantity": "8", "unit": "carton"}],
            "notes": "תוקן",
        },
        answers,
    )
    sent = writes(recorded)[0]
    assert body(sent) == {
        "lines": [{"item_id": BAG28, "qty": "8", "uom_code": "carton"}],
        "notes": "תוקן",
        "version": 4,
    }
    assert out["ok"] is True
    assert out["invalidates"] == ["documents"]


async def test_update_draft_card_shows_changed_and_removed_lines_and_binds_version(
    card: Call,
) -> None:
    resp = await card(
        "update_draft_document",
        {"document_id": DOC, "lines": [{"item_sku": BAG28, "quantity": "8", "unit": "carton"}]},
        {DOC_URL: document()},
    )
    assert resp.status_code == 200, resp.text
    out = resp.json()
    assert out["bound_versions"][DOC] == 4
    assert PLAN_KEY in out["bound_versions"]
    lines = {line["label_he"]: line for line in out["lines"]}
    assert lines["שקית אשפה 75×90 ס״מ, 28 מיקרון"]["before"] == "5 carton"
    assert lines["שקית אשפה 75×90 ס״מ, 28 מיקרון"]["after"] == "8 קרטון"
    assert lines["גליל ניילון 200×100"]["after"] == "הוסר"
    assert out["danger"] is False


async def test_update_draft_changes_the_partner_of_a_shipment_and_keeps_transfer_locations(
    call: Any, recorded: list[httpx.Request]
) -> None:
    other = "018f0000-0000-7000-8000-000000000032"
    await call(
        "update_draft_document",
        {"document_id": DOC, "partner_id": other},
        {DOC_URL: document("shipment"), ("PATCH", f"/api/v1/documents/{DOC}"): {"id": DOC}},
    )
    assert body(writes(recorded)[-1]) == {"partner_id": other, "version": 4}
    transfer = document("transfer")
    transfer["lines"] = [
        {
            "line_no": 1,
            "item_id": BAG28,
            "qty": "1",
            "uom_code": "unit",
            "location_from_id": LOC_A,
            "location_to_id": LOC_B,
        }
    ]
    await call(
        "update_draft_document",
        {"document_id": DOC, "lines": [{"item_sku": BAG40, "quantity": "2"}]},
        {DOC_URL: transfer, ("PATCH", f"/api/v1/documents/{DOC}"): {"id": DOC}},
    )
    assert body(writes(recorded)[-1])["lines"] == [
        {
            "item_id": BAG40,
            "qty": "2",
            "uom_code": "unit",
            "location_from_id": LOC_A,
            "location_to_id": LOC_B,
        }
    ]


@pytest.mark.parametrize(
    ("doc", "args", "message"),
    [
        (document(status="posted"), {"notes": "x"}, "only a draft can be edited"),
        (document(status="cancelled"), {"notes": "x"}, "only a draft can be edited"),
        (
            document("adjustment"),
            {"lines": [{"item_sku": BAG28, "quantity": "1"}]},
            "cannot be replaced",
        ),
        (document("adjustment"), {"partner_id": SUP}, "has no partner"),
        (document("transfer"), {"external_ref": "1"}, "no external reference"),
        (document("receipt"), {"reason_code": "damage"}, "adjustments only"),
        (document("receipt"), {}, "no fields to change"),
        (document("receipt"), {"lines": []}, "at least one line"),
    ],
)
async def test_update_draft_refusals_do_not_write(
    doc: dict[str, Any],
    args: dict[str, Any],
    message: str,
    call: Any,
    recorded: list[httpx.Request],
) -> None:
    with pytest.raises(ToolError, match=message):
        await call("update_draft_document", {"document_id": DOC, **args}, {DOC_URL: doc})
    assert writes(recorded) == []


async def test_update_draft_conflict_on_changed_plan_and_backend_version_conflict(
    call: Any, recorded: list[httpx.Request]
) -> None:
    answers = {DOC_URL: document()}
    out = await call(
        "update_draft_document",
        {"document_id": DOC, "notes": "a"},
        answers,
        bound={PLAN_KEY: 1, DOC: 4},
    )
    assert out["error"]["code"] == "version.conflict"
    assert writes(recorded) == []
    answers[("PATCH", f"/api/v1/documents/{DOC}")] = problem(409, "documents.version_conflict")  # type: ignore[assignment]
    out = await call("update_draft_document", {"document_id": DOC, "notes": "a"}, answers)
    assert out["ok"] is False
    assert out["error"]["code"] == "documents.version_conflict"


async def test_update_draft_adjustment_reason(call: Any, recorded: list[httpx.Request]) -> None:
    await call(
        "update_draft_document",
        {"document_id": DOC, "reason_code": "damage"},
        {DOC_URL: document("adjustment"), ("PATCH", f"/api/v1/documents/{DOC}"): {"id": DOC}},
    )
    assert body(writes(recorded)[-1]) == {"reason_code": "damage", "version": 4}


# --- adjust_stock_multi ------------------------------------------------------------------

COUNT = {
    "lines": [
        {"item_sku": BAG28, "action": "add", "quantity": "2", "unit": "carton"},
        {"item_sku": ROLL, "action": "set_to", "quantity": "30"},
    ],
    "reason_code": "count_error",
}
ADJ_OK = {
    ("POST", "/api/v1/adjustments"): {"id": DOC, "version": 1, "display_number": "ADJ-0001"},
    ("POST", f"/api/v1/documents/{DOC}/post"): {
        "id": DOC,
        "version": 2,
        "display_number": "ADJ-0001",
    },
}


async def test_adjust_stock_multi_makes_one_adjustment_with_every_line(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call("adjust_stock_multi", COUNT, ADJ_OK)
    sent = writes(recorded)
    assert [r.url.path.rsplit("/", 1)[-1] for r in sent] == ["adjustments", "post"]
    assert body(sent[0]) == {
        "reason_code": "count_error",
        "lines": [
            {"item_id": BAG28, "qty": "500", "uom_code": "unit"},
            {"item_id": ROLL, "qty": "5", "uom_code": "roll"},
        ],
    }
    assert [r.headers["Idempotency-Key"] for r in sent] == [
        str(idem_key(ctx_of(), i)) for i in range(2)
    ]
    assert out["ok"] is True
    assert len(out["applied"]) == 2
    assert out["invalidates"] == ["stock", "documents", "items"]


async def test_adjust_stock_multi_card_lists_every_line(card: Call) -> None:
    out = (await card("adjust_stock_multi", COUNT)).json()
    lines = {line["label_he"]: line for line in out["lines"]}
    assert lines["שקית אשפה 75×90 ס״מ, 28 מיקרון"] == {
        "label_he": "שקית אשפה 75×90 ס״מ, 28 מיקרון",
        "before": "7500 unit",
        "after": "8000 unit",
    }
    assert lines["גליל ניילון 200×100"]["after"] == "30 roll"
    assert lines["סיבה"]["after"] == "טעות ספירה"
    assert out["title_he"] == "התאמת מלאי: 2 פריטים"
    assert out["confirm_label_he"] == "אשר"


async def test_adjust_stock_multi_line_cap_is_a_setting(
    card: Call, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ADJUST_MULTI_MAX_LINES", "1")
    get_settings.cache_clear()
    try:
        resp = await card("adjust_stock_multi", COUNT)
        assert resp.status_code == 422
        assert "at most 1 lines" in resp.json()["message_he"]
    finally:
        monkeypatch.delenv("ADJUST_MULTI_MAX_LINES")
        get_settings.cache_clear()
    assert get_settings().adjust_multi_max_lines == 20  # default


@pytest.mark.parametrize(
    ("lines", "message"),
    [
        (
            [
                {"item_sku": BAG28, "action": "add", "quantity": "1"},
                {"item_sku": BAG28, "action": "remove", "quantity": "1"},
            ],
            "appears twice",
        ),
        (
            [
                {"item_sku": BAG28, "action": "add", "quantity": "1"},
                {"item_sku": ROLL, "action": "set_to", "quantity": "25"},
            ],
            "line 2",
        ),
        ([{"item_sku": BAG28, "action": "add", "quantity": "0"}], "line 1"),
        ([{"item_sku": "שקית", "action": "add", "quantity": "1"}], "is not a sku or an id"),
        ([], "at least one line"),
    ],
)
async def test_adjust_stock_multi_refusals_do_not_write(
    lines: list[Any], message: str, call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match=message):
        await call("adjust_stock_multi", {"lines": lines, "reason_code": "damage"}, ADJ_OK)
    assert writes(recorded) == []


async def test_adjust_stock_multi_conflict_when_stock_moved_after_the_card(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call("adjust_stock_multi", COUNT, ADJ_OK, bound={PLAN_KEY: 5})
    assert out["error"]["code"] == "version.conflict"
    assert writes(recorded) == []


# --- vehicles ----------------------------------------------------------------------------

NEW_VEHICLE = {
    "name": "משאית 2",
    "plate": "98-765-43",
    "kind": "heavy",
    "payload_kg": "9000",
    "cargo_length_m": "7.5",
    "cargo_width_m": "2.4",
    "cargo_height_m": "2.6",
    "driver_name": "רון",
}


async def test_create_vehicle_posts_decimal_strings(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "create_vehicle",
        NEW_VEHICLE,
        {
            VEH_LIST: page([vehicle()]),
            ("POST", "/api/v1/vehicles"): httpx.Response(201, json=vehicle(id=DOC2)),
        },
    )
    sent = writes(recorded)[0]
    assert body(sent) == NEW_VEHICLE
    assert sent.headers["Idempotency-Key"] == str(idem_key(ctx_of(), 0))
    assert out["ok"] is True
    assert out["id"] == DOC2


@pytest.mark.parametrize(
    ("over", "message"),
    [
        ({"plate": "12-345-67"}, "already exists"),
        ({"plate": "1234567"}, "must look like"),
        ({"payload_kg": "0"}, "greater than zero"),
        ({"cargo_height_m": "-1"}, "greater than zero"),
        ({"name": "  "}, "1-100 characters"),
    ],
)
async def test_create_vehicle_refusals(
    over: dict[str, Any], message: str, call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match=message):
        await call("create_vehicle", {**NEW_VEHICLE, **over}, {VEH_LIST: page([vehicle()])})
    assert writes(recorded) == []


async def test_create_vehicle_card_and_conflict(card: Call, call: Any) -> None:
    out = (await card("create_vehicle", NEW_VEHICLE, {VEH_LIST: page([])})).json()
    labels = {line["label_he"]: line["after"] for line in out["lines"]}
    assert labels["סוג"] == "כבד"
    assert labels["מספר רישוי"] == '"98-765-43"'
    assert out["danger"] is False
    res = await call(
        "create_vehicle",
        NEW_VEHICLE,
        {VEH_LIST: page([]), ("POST", "/api/v1/vehicles"): vehicle()},
        bound={PLAN_KEY: 1},
    )
    assert res["error"]["code"] == "version.conflict"


async def test_update_vehicle_patches_only_what_changed(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "update_vehicle",
        {"vehicle_id": VEH, "driver_name": "אבי", "payload_kg": "3500.0", "is_active": False},
        {
            VEH_URL: vehicle(),
            VEH_LIST: page([vehicle()]),
            ("PATCH", f"/api/v1/vehicles/{VEH}"): vehicle(driver_name="אבי"),
        },
    )
    assert body(writes(recorded)[0]) == {"driver_name": "אבי", "is_active": False}
    assert out["ok"] is True


async def test_update_vehicle_refusals_and_search_first(
    call: Any, recorded: list[httpx.Request]
) -> None:
    answers = {VEH_URL: vehicle(), VEH_LIST: page([vehicle(), vehicle(id=DOC2, plate="11-111-11")])}
    with pytest.raises(ToolError, match="list_vehicles"):
        await call("update_vehicle", {"vehicle_id": "12-345-67", "driver_name": "x"}, answers)
    with pytest.raises(ToolError, match="no fields to change"):
        await call("update_vehicle", {"vehicle_id": VEH, "driver_name": "דוד"}, answers)
    with pytest.raises(ToolError, match="already exists"):
        await call("update_vehicle", {"vehicle_id": VEH, "plate": "11-111-11"}, answers)
    with pytest.raises(ToolError, match="must look like"):
        await call("update_vehicle", {"vehicle_id": VEH, "plate": "x"}, answers)
    assert writes(recorded) == []


async def test_update_vehicle_card_before_after(card: Call) -> None:
    out = (
        await card("update_vehicle", {"vehicle_id": VEH, "kind": "heavy"}, {VEH_URL: vehicle()})
    ).json()
    assert out["lines"] == [{"label_he": "סוג", "before": "בינוני", "after": "כבד"}]


# --- docks -------------------------------------------------------------------------------

DOCKS = ("GET", "/api/v1/docks")
DOCK_URL = ("PUT", f"/api/v1/documents/{DOC}/trucks/{VEH}/dock")


async def test_set_truck_dock_puts_the_assignment(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        "set_truck_dock",
        {"document_id": DOC, "vehicle_id": VEH, "location": "WH1", "dock_id": "D2"},
        {
            DOC_URL: document("shipment"),
            VEH_URL: vehicle(),
            DOCKS: [],
            DOCK_URL: {
                "dock_id": "D2",
                "document_id": DOC,
                "vehicle_id": VEH,
                "location_id": LOC_A,
            },
        },
    )
    sent = writes(recorded)[0]
    assert (sent.method, sent.url.path) == ("PUT", f"/api/v1/documents/{DOC}/trucks/{VEH}/dock")
    assert body(sent) == {"location_id": LOC_A, "dock_id": "D2"}
    assert sent.headers["Idempotency-Key"] == str(idem_key(ctx_of(), 0))
    assert out["ok"] is True


async def test_set_truck_dock_card_shows_the_current_dock(card: Call) -> None:
    current = {
        "dock_id": "D1",
        "document_id": DOC,
        "vehicle_id": VEH,
        "location_id": LOC_A,
        "document_date": "2026-12-18",
        "document_number": "SHP-1",
        "partner_name": "x",
    }
    out = (
        await card(
            "set_truck_dock",
            {"document_id": DOC, "vehicle_id": VEH, "location": "WH1", "dock_id": "D2"},
            {DOC_URL: document("shipment"), VEH_URL: vehicle(), DOCKS: [current]},
        )
    ).json()
    dock_line = next(x for x in out["lines"] if x["label_he"] == "מזח")
    assert (dock_line["before"], dock_line["after"]) == ("D1", "D2")
    assert out["danger"] is False


async def test_clear_truck_dock_deletes_with_an_idempotency_key(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "clear_truck_dock",
        {"document_id": DOC, "vehicle_id": VEH},
        {
            DOC_URL: document("shipment"),
            VEH_URL: vehicle(),
            ("DELETE", f"/api/v1/documents/{DOC}/trucks/{VEH}/dock"): httpx.Response(204),
        },
    )
    sent = writes(recorded)[0]
    assert sent.method == "DELETE"
    assert not sent.content
    assert sent.headers["Idempotency-Key"] == str(idem_key(ctx_of(), 0))
    assert out["ok"] is True


async def test_dock_tools_refuse_non_shipments_bad_ids_and_conflicts(
    call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match="a dock belongs to a shipment"):
        await call(
            "clear_truck_dock",
            {"document_id": DOC, "vehicle_id": VEH},
            {DOC_URL: document("receipt"), VEH_URL: vehicle()},
        )
    with pytest.raises(ToolError, match="list_vehicles"):
        await call(
            "clear_truck_dock",
            {"document_id": DOC, "vehicle_id": "משאית 1"},
            {DOC_URL: document("shipment")},
        )
    with pytest.raises(ToolError, match="dock id is not valid"):
        await call(
            "set_truck_dock",
            {"document_id": DOC, "vehicle_id": VEH, "location": "WH1", "dock_id": "a b"},
            {DOC_URL: document("shipment"), VEH_URL: vehicle(), DOCKS: []},
        )
    out = await call(
        "clear_truck_dock",
        {"document_id": DOC, "vehicle_id": VEH},
        {DOC_URL: document("shipment"), VEH_URL: vehicle()},
        bound={PLAN_KEY: 3},
    )
    assert out["error"]["code"] == "version.conflict"
    assert writes(recorded) == []


# --- update_item_units -------------------------------------------------------------------

ITEM_UNITS = ("PUT", f"/api/v1/items/{BAG28}/units")


async def test_update_item_units_changes_one_factor_and_sends_the_bound_version(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call(
        "update_item_units",
        {"item_sku": BAG28, "units": [{"unit": "קרטון", "factor_to_base": "240"}]},
        {ITEM_UNITS: []},
    )
    sent = writes(recorded)[0]
    assert sent.method == "PUT"
    sent_body = body(sent)
    assert sent_body["version"] == 3
    by_code = {n["uom_code"]: n for n in sent_body["units"]}
    assert by_code["unit"] == {
        "uom_code": "unit",
        "parent_uom_code": None,
        "factor_to_parent": None,
        "rounding": "nearest",
        "sort": 0,
    }
    assert by_code["carton"]["factor_to_parent"] == "240"
    assert by_code["pallet"]["factor_to_parent"] == "12000"
    assert [n["uom_code"] for n in sent_body["units"]] == ["unit", "roll", "carton", "pallet"]
    assert out["ok"] is True
    assert out["invalidates"] == ["items"]


async def test_update_item_units_card_shows_one_carton_equals(card: Call) -> None:
    out = (
        await card(
            "update_item_units",
            {"item_sku": BAG28, "units": [{"unit": "carton", "factor_to_base": "240"}]},
        )
    ).json()
    line = out["lines"][0]
    assert line == {"label_he": "1 קרטון =", "before": "250 unit", "after": "240 unit"}
    assert out["bound_versions"]["018f0000-0000-7000-8000-000000000001"] == 3
    assert PLAN_KEY in out["bound_versions"]


@pytest.mark.parametrize(
    ("units", "message"),
    [
        ([{"unit": "unit", "factor_to_base": "2"}], "base unit is always 1"),
        ([{"unit": "carton", "factor_to_base": "250"}], "nothing to change"),
        ([{"unit": "carton", "factor_to_base": "0"}], "greater than zero"),
        ([{"unit": "ארגז", "factor_to_base": "5"}], "not found"),
        ([], "no units were given"),
    ],
)
async def test_update_item_units_refusals(
    units: list[Any], message: str, call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match=message):
        await call("update_item_units", {"item_sku": BAG28, "units": units}, {ITEM_UNITS: []})
    assert writes(recorded) == []


async def test_update_item_units_conflicts(call: Any, recorded: list[httpx.Request]) -> None:
    args = {"item_sku": BAG28, "units": [{"unit": "carton", "factor_to_base": "240"}]}
    out = await call("update_item_units", args, {ITEM_UNITS: []}, bound={PLAN_KEY: 1, BAG28: 3})
    assert out["error"]["code"] == "version.conflict"
    assert writes(recorded) == []
    out = await call("update_item_units", args, {ITEM_UNITS: problem(409, "version.conflict")})
    assert out["ok"] is False


def test_the_unit_chain_keeps_parents_that_divide_evenly() -> None:
    factors = {
        "unit": Decimal(1),
        "roll": Decimal(25),
        "carton": Decimal(250),
        "pallet": Decimal(12000),
    }
    parents: dict[str, str | None] = {"roll": "unit", "carton": "roll", "pallet": "carton"}
    out = {code: (parent, ratio) for code, parent, ratio in chain("unit", factors, parents)}
    assert out["roll"] == ("unit", Decimal(25))
    assert out["carton"] == ("roll", Decimal(10))
    assert out["pallet"] == ("carton", Decimal(48))
    factors["carton"] = Decimal(260)  # no longer a multiple of a roll, nor a divisor of a pallet
    out = {code: (parent, ratio) for code, parent, ratio in chain("unit", factors, parents)}
    assert out["carton"] == ("unit", Decimal(260))
    assert out["pallet"] == ("unit", Decimal(12000))


# --- locations ---------------------------------------------------------------------------

LOC_LIST = ("GET", "/api/v1/locations")


async def test_create_location_with_a_parent(call: Any, recorded: list[httpx.Request]) -> None:
    new = {
        "id": NEW_LOC,
        "name": "מדף A1",
        "code": "A1",
        "kind": "shelf",
        "parent_id": LOC_A,
        "is_default": False,
        "is_active": True,
        "is_system": False,
    }
    out = await call(
        "create_location",
        {"name": "מדף A1", "code": "A1", "parent": "WH1"},
        {("POST", "/api/v1/locations"): httpx.Response(201, json=new)},
    )
    assert body(writes(recorded)[0]) == {"name": "מדף A1", "code": "A1", "parent_id": LOC_A}
    assert out["id"] == NEW_LOC


async def test_create_location_refuses_duplicates_by_name_or_code(
    call: Any, recorded: list[httpx.Request]
) -> None:
    for args in ({"name": "מחסן ראשי"}, {"name": "חדש", "code": "wh2"}):
        with pytest.raises(ToolError, match="already exists"):
            await call("create_location", args)
    assert writes(recorded) == []


def _loc(**over: Any) -> dict[str, Any]:
    return {
        "id": LOC_B,
        "name": "מחסן צפון",
        "code": "WH2",
        "kind": "internal",
        "parent_id": None,
        "is_default": False,
        "is_active": True,
        "is_system": False,
        **over,
    }


async def test_update_location_retire_shows_how_much_stock_is_there(
    card: Call, call: Any, recorded: list[httpx.Request]
) -> None:
    held = {
        "item_id": BAG28,
        "location_id": LOC_B,
        "on_hand": "5",
        "on_hand_display": "1",
        "display_uom_code": "carton",
    }
    empty = {**held, "item_id": ROLL, "on_hand": "0"}
    answers = {
        ("GET", f"/api/v1/locations/{LOC_B}"): _loc(),
        ("GET", "/api/v1/stock/balances"): page([held, empty]),
    }
    out = (await card("update_location", {"location": LOC_B, "is_active": False}, answers)).json()
    assert {"label_he": "פריטים עם מלאי במיקום", "before": None, "after": "1"} in out["lines"]
    res = await call(
        "update_location",
        {"location": LOC_B, "is_active": False},
        {**answers, ("PATCH", f"/api/v1/locations/{LOC_B}"): _loc(is_active=False)},
    )
    assert body(writes(recorded)[0]) == {"is_active": False}
    assert res["ok"] is True


async def test_update_location_refusals(call: Any, recorded: list[httpx.Request]) -> None:
    system = {("GET", f"/api/v1/locations/{LOC_B}"): _loc(is_system=True)}
    with pytest.raises(ToolError, match="system location"):
        await call("update_location", {"location": LOC_B, "name": "x"}, system)
    default = {
        ("GET", f"/api/v1/locations/{LOC_B}"): _loc(is_default=True),
        ("GET", "/api/v1/stock/balances"): page([]),
    }
    with pytest.raises(ToolError, match="default location"):
        await call("update_location", {"location": LOC_B, "is_active": False}, default)
    with pytest.raises(ToolError, match="no fields to change"):
        await call("update_location", {"location": LOC_B, "name": "מחסן צפון"})
    assert writes(recorded) == []


async def test_update_location_conflict_and_reactivate_a_retired_one(
    call: Any, recorded: list[httpx.Request]
) -> None:
    out = await call("update_location", {"location": "WH2", "name": "צפון"}, bound={PLAN_KEY: 1})
    assert out["error"]["code"] == "version.conflict"
    retired = {
        LOC_LIST: page([_loc(is_active=False)]),
        ("PATCH", f"/api/v1/locations/{LOC_B}"): _loc(),
    }
    res = await call("update_location", {"location": "מחסן צפון", "is_active": True}, retired)
    assert res["ok"] is True
    assert body(writes(recorded)[-1]) == {"is_active": True}
    assert [
        r
        for r in recorded
        if r.url.path == "/api/v1/locations" and r.url.params.get("include_retired") == "true"
    ]


# --- categories --------------------------------------------------------------------------


async def test_create_category(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        "create_category",
        {"slug": "rolls", "name_he": "גלילים", "name_en": "Rolls", "sort": 2},
        {("POST", "/api/v1/categories"): httpx.Response(201, json={"id": CAT2, "slug": "rolls"})},
    )
    assert body(writes(recorded)[0]) == {
        "slug": "rolls",
        "name_he": "גלילים",
        "name_en": "Rolls",
        "sort": 2,
    }
    assert out["id"] == CAT2


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"slug": "bags", "name_he": "חדש"}, "already exists"),
        ({"slug": "new", "name_he": "שקיות"}, "already exists"),
        ({"slug": "Bad Slug", "name_he": "x"}, "slug is lowercase"),
        ({"slug": "ok", "name_he": " "}, "1-200 characters"),
    ],
)
async def test_create_category_refusals(
    args: dict[str, Any], message: str, call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match=message):
        await call("create_category", args)
    assert writes(recorded) == []


async def test_update_category_renames_by_slug_and_refuses_clashes(
    call: Any, recorded: list[httpx.Request]
) -> None:
    two = page(
        [
            {"id": CAT, "slug": "bags", "name_he": "שקיות", "name_en": "Bags", "sort": 0},
            {"id": CAT2, "slug": "rolls", "name_he": "גלילים", "name_en": None, "sort": 1},
        ]
    )
    answers = {
        ("GET", "/api/v1/categories"): two,
        ("PATCH", f"/api/v1/categories/{CAT}"): {"id": CAT},
    }
    out = await call(
        "update_category", {"category": "bags", "name_he": "שקיות אשפה", "sort": 5}, answers
    )
    assert body(writes(recorded)[0]) == {"name_he": "שקיות אשפה", "sort": 5}
    assert out["ok"] is True
    with pytest.raises(ToolError, match="already exists"):
        await call("update_category", {"category": "bags", "slug": "rolls"}, answers)
    with pytest.raises(ToolError, match="no fields to change"):
        await call("update_category", {"category": "bags", "name_he": "שקיות"}, answers)
    with pytest.raises(ToolError, match="not found"):
        await call("update_category", {"category": "nothing", "sort": 1}, answers)
    res = await call(
        "update_category", {"category": "bags", "sort": 9}, answers, bound={PLAN_KEY: 2}
    )
    assert res["error"]["code"] == "version.conflict"


# --- safety surface ----------------------------------------------------------------------


async def test_no_tool_deletes_or_touches_users_tenant_settings_or_secrets() -> None:
    forbidden = (
        "delete",
        "remove_",
        "purge",
        "rebuild",
        "user",
        "role",
        "permission",
        "capabilit",
        "secret",
        "token",
        "password",
        "migrat",
        "tenant",
        "profile",
        "rules_update",
        "update_business",
    )
    for name in {t.name: t for t in await mcp.list_tools()}:
        assert not any(word in name for word in forbidden), name


async def test_every_new_write_tool_has_a_card_builder_and_a_group() -> None:
    tools = {t.name: t for t in await mcp.list_tools()}
    for name in (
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
    ):
        assert name in preview.PREVIEW_BUILDERS
        meta = tools[name].meta or {}
        assert meta["group"] in {
            "items",
            "item_units",
            "stock",
            "reasons",
            "doc_admin",
            "partners",
            "partner_info",
            "locations",
            "fleet",
            "docks",
            "catalog",
        }
        assert meta["invalidates"]
        assert (tools[name].description or "").endswith("Needs approval.")


# --- units of measure and adjustment reasons ---------------------------------------------


async def test_create_and_rename_a_unit(call: Any, recorded: list[httpx.Request]) -> None:
    out = await call(
        "create_uom",
        {"code": "box", "name_he": "ארגז", "precision": 0},
        {("POST", "/api/v1/uoms"): httpx.Response(201, json={"code": "box"})},
    )
    assert body(writes(recorded)[0]) == {
        "code": "box",
        "name_he": "ארגז",
        "precision": 0,
        "is_weight": False,
    }
    assert out["ok"] is True
    await call(
        "update_uom",
        {"unit": "גליל", "name_en": "Reel"},
        {("PATCH", "/api/v1/uoms/roll"): {"code": "roll"}},
    )
    assert body(writes(recorded)[-1]) == {"name_en": "Reel"}
    assert writes(recorded)[-1].url.path == "/api/v1/uoms/roll"


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"code": "roll", "name_he": "חדש"}, "already exists"),
        ({"code": "new", "name_he": "גליל"}, "already exists"),
        ({"code": "Bad Code", "name_he": "x"}, "lowercase latin"),
        ({"code": "box10", "name_he": "x"}, "lowercase latin"),  # the backend refuses digits
        ({"code": "ok", "name_he": "x", "precision": 9}, "precision must be 0-6"),
    ],
)
async def test_create_uom_refusals(
    args: dict[str, Any], message: str, call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match=message):
        await call("create_uom", args)
    assert writes(recorded) == []


async def test_uom_tools_conflict_and_nothing_to_change(call: Any) -> None:
    out = await call("update_uom", {"unit": "roll", "name_he": "גליל x"}, bound={PLAN_KEY: 1})
    assert out["error"]["code"] == "version.conflict"
    with pytest.raises(ToolError, match="no fields to change"):
        await call("update_uom", {"unit": "roll", "name_he": "גליל"})


async def test_reason_tools_create_retire_and_never_delete(
    call: Any, recorded: list[httpx.Request]
) -> None:
    await call(
        "create_adjustment_reason",
        {"code": "returns", "name_he": "החזרה", "requires_note": True},
        {("POST", "/api/v1/adjustment-reasons"): httpx.Response(201, json={"code": "returns"})},
    )
    assert body(writes(recorded)[0]) == {
        "code": "returns",
        "name_he": "החזרה",
        "requires_note": True,
    }
    await call(
        "update_adjustment_reason",
        {"reason": "damage", "is_active": False},
        {("PATCH", "/api/v1/adjustment-reasons/damage"): {"code": "damage"}},
    )
    assert body(writes(recorded)[-1]) == {"is_active": False}
    assert not [r for r in recorded if r.method == "DELETE"]


@pytest.mark.parametrize(
    ("tool", "args", "message"),
    [
        ("create_adjustment_reason", {"code": "damage", "name_he": "x"}, "already exists"),
        ("create_adjustment_reason", {"code": "n", "name_he": "נזק"}, "already exists"),
        ("create_adjustment_reason", {"code": "Bad", "name_he": "x"}, "lowercase latin"),
        ("update_adjustment_reason", {"reason": "weather", "is_active": False}, "unknown reason"),
        ("update_adjustment_reason", {"reason": "damage", "name_he": "נזק"}, "no fields to change"),
    ],
)
async def test_reason_refusals(
    tool: str, args: dict[str, Any], message: str, call: Any, recorded: list[httpx.Request]
) -> None:
    with pytest.raises(ToolError, match=message):
        await call(tool, args)
    assert writes(recorded) == []


async def test_reason_and_uom_cards(card: Call, call: Any) -> None:
    out = (
        await card("update_adjustment_reason", {"reason": "other", "requires_note": False})
    ).json()
    assert out["lines"] == [{"label_he": "דורשת הערה", "before": "כן", "after": "לא"}]
    out = (await card("create_uom", {"code": "box", "name_he": "ארגז"})).json()
    assert {"label_he": "קוד", "before": None, "after": '"box"'} in out["lines"]
    res = await call(
        "create_adjustment_reason", {"code": "returns", "name_he": "החזרה"}, bound={PLAN_KEY: 1}
    )
    assert res["error"]["code"] == "version.conflict"


async def test_the_new_cards_only_issue_gets(card: Call, recorded: list[httpx.Request]) -> None:
    answers = {
        DOC_URL: document("shipment"),
        VEH_URL: vehicle(),
        DOCKS: [],
        VEH_LIST: page([vehicle()]),
    }
    for tool, args in (
        ("update_partner", {"kind": "customer", "partner_id": CUS, "phone": "03-1234567"}),
        ("update_draft_document", {"document_id": DOC, "notes": "x"}),
        ("adjust_stock_multi", COUNT),
        ("update_vehicle", {"vehicle_id": VEH, "kind": "heavy"}),
        ("set_truck_dock", {"document_id": DOC, "vehicle_id": VEH, "location": "WH1"}),
        ("clear_truck_dock", {"document_id": DOC, "vehicle_id": VEH}),
        (
            "update_item_units",
            {"item_sku": BAG28, "units": [{"unit": "carton", "factor_to_base": "240"}]},
        ),
        ("update_location", {"location": LOC_B, "name": "צפון"}),
        ("update_category", {"category": "bags", "sort": 3}),
    ):
        resp = await card(tool, args, answers)
        assert resp.status_code == 200, (tool, resp.text)
    assert recorded
    assert {r.method for r in recorded} == {"GET"}


# --- update_draft_document keeps every line field it was not asked to change --------------


def _rich_shipment() -> dict[str, Any]:
    doc = document("shipment")
    doc["lines"] = [
        {
            "line_no": 1, "item_id": BAG28, "qty": "5", "uom_code": "carton", "vehicle_id": VEH,
            "weight_kg": "12.5", "note": "שביר", "expected_qty_base": "1250", "uom_factor_snapshot": "250",
            "location_from_id": None, "location_to_id": None,
        },
        {
            "line_no": 2, "item_id": ROLL, "qty": "2", "uom_code": "roll", "vehicle_id": None,
            "weight_kg": None, "note": None, "expected_qty_base": None, "uom_factor_snapshot": "1",
            "location_from_id": None, "location_to_id": None,
        },
    ]  # fmt: skip
    return doc


async def test_editing_one_line_sends_the_others_verbatim_and_merges_the_edited_one(
    call: Any, recorded: list[httpx.Request]
) -> None:
    await call(
        "update_draft_document",
        {
            "document_id": DOC,
            "lines": [
                {"item_sku": BAG28, "quantity": "6", "unit": "carton"},
                {"item_sku": ROLL, "quantity": "2", "unit": "roll"},
            ],
        },
        {DOC_URL: _rich_shipment(), ("PATCH", f"/api/v1/documents/{DOC}"): {"id": DOC}},
    )
    sent = body(writes(recorded)[-1])["lines"]
    assert sent[0] == {
        "item_id": BAG28,
        "qty": "6",
        "uom_code": "carton",
        "vehicle_id": VEH,
        "note": "שביר",
        "expected_qty": "5",
    }  # fmt: skip  (the weight described 5 cartons, so it is cleared; the card says so)
    assert sent[1] == {"item_id": ROLL, "qty": "2", "uom_code": "roll"}  # unchanged: as it was


async def test_a_transfer_keeps_each_lines_own_locations(
    call: Any, recorded: list[httpx.Request]
) -> None:
    transfer = document("transfer")
    transfer["lines"] = [
        {"line_no": 1, "item_id": BAG28, "qty": "1", "uom_code": "unit", "location_from_id": LOC_A, "location_to_id": LOC_B},
        {"line_no": 2, "item_id": ROLL, "qty": "1", "uom_code": "roll", "location_from_id": LOC_B, "location_to_id": LOC_A},
    ]  # fmt: skip
    await call(
        "update_draft_document",
        {
            "document_id": DOC,
            "lines": [
                {"item_sku": BAG28, "quantity": "1"},
                {"item_sku": ROLL, "quantity": "4"},
                {"item_sku": BAG40, "quantity": "2"},
            ],
        },
        {DOC_URL: transfer, ("PATCH", f"/api/v1/documents/{DOC}"): {"id": DOC}},
    )
    sent = body(writes(recorded)[-1])["lines"]
    assert (sent[0]["location_from_id"], sent[0]["location_to_id"]) == (LOC_A, LOC_B)
    assert (sent[1]["location_from_id"], sent[1]["location_to_id"]) == (LOC_B, LOC_A)
    assert (sent[2]["location_from_id"], sent[2]["location_to_id"]) == (LOC_A, LOC_B)  # new line


async def test_the_digest_covers_the_full_resulting_lines(
    call: Any, recorded: list[httpx.Request]
) -> None:
    args = {"document_id": DOC, "lines": [{"item_sku": BAG28, "quantity": "6", "unit": "carton"}]}
    first = _rich_shipment()
    card = await build_preview(
        "update_draft_document",
        args,
        BackendClient(
            httpx.AsyncClient(
                transport=backend_mock(world({DOC_URL: first})), base_url="http://api"
            ),
            "t",
            None,
        ),
    )
    moved = _rich_shipment()
    moved["lines"][0]["vehicle_id"] = None  # someone un-assigned the truck after the card
    out = await call("update_draft_document", args, {DOC_URL: moved}, bound=card.bound_versions)
    assert out["error"]["code"] == "version.conflict"
    assert writes(recorded) == []


# --- the digest changes when the world changes between the card and the approval (M7) -------


async def _card_bound(
    name: str, args: dict[str, Any], responses: Responses | None = None
) -> dict[str, int]:
    http = httpx.AsyncClient(transport=backend_mock(world(responses)), base_url="http://api")
    return (await build_preview(name, args, BackendClient(http, "t", None))).bound_versions


async def test_a_stock_count_refuses_when_the_on_hand_it_was_computed_from_moved(
    call: Any, recorded: list[httpx.Request]
) -> None:
    bound = await _card_bound("adjust_stock_multi", COUNT)
    moved: Responses = {**ADJ_OK}
    moved[("GET", f"/api/v1/items/{ROLL}")] = _moved_roll()
    out = await call("adjust_stock_multi", COUNT, moved, bound=bound)
    assert out["error"]["code"] == "version.conflict"
    assert writes(recorded) == []


def _moved_roll() -> dict[str, Any]:
    roll: dict[str, Any] = json.loads(json.dumps(ITEMS[2]))
    roll["stat"]["on_hand"] = "26"  # someone posted a receipt after the card
    return roll


def _cats(stamp: str) -> Responses:
    row = {
        "id": CAT,
        "slug": "bags",
        "name_he": "שקיות",
        "name_en": "Bags",
        "sort": 0,
        "updated_at": stamp,
    }
    return {("GET", "/api/v1/categories"): page([row])}


async def test_location_and_category_updates_notice_a_concurrent_edit(
    call: Any, recorded: list[httpx.Request]
) -> None:
    loc_args = {"location": LOC_B, "name": "צפון"}
    before: Responses = {
        ("GET", f"/api/v1/locations/{LOC_B}"): _loc(updated_at="2026-01-01T00:00:00Z")
    }
    bound = await _card_bound("update_location", loc_args, before)
    after: Responses = {
        ("GET", f"/api/v1/locations/{LOC_B}"): _loc(updated_at="2026-02-02T00:00:00Z")
    }
    out = await call("update_location", loc_args, after, bound=bound)
    assert out["error"]["code"] == "version.conflict"
    cat_args = {"category": "bags", "sort": 4}
    bound = await _card_bound("update_category", cat_args, _cats("a"))
    out = await call("update_category", cat_args, _cats("b"), bound=bound)
    assert out["error"]["code"] == "version.conflict"
    assert writes(recorded) == []


async def test_set_truck_dock_notices_a_move_of_the_truck(
    call: Any, recorded: list[httpx.Request]
) -> None:
    args = {"document_id": DOC, "vehicle_id": VEH, "location": "WH1", "dock_id": "D2"}
    row = {
        "dock_id": "D1",
        "document_id": DOC,
        "vehicle_id": VEH,
        "location_id": LOC_A,
        "document_date": "2026-12-18",
        "document_number": "S",
        "partner_name": "x",
    }
    base: Responses = {DOC_URL: document("shipment"), VEH_URL: vehicle()}
    bound = await _card_bound("set_truck_dock", args, {**base, DOCKS: [row]})
    out = await call(
        "set_truck_dock", args, {**base, DOCKS: [{**row, "dock_id": "D3"}]}, bound=bound
    )
    assert out["error"]["code"] == "version.conflict"
    assert writes(recorded) == []


# --- update_draft_document: what a changed line must not keep (review R1-I1, R1-M4) ---------


def _doc_with_expected(
    base: str, qty: str, uom: str, weight: str | None = "12.5"
) -> dict[str, Any]:
    doc = document()
    line = dict(doc["lines"][0])
    line.update({"qty": qty, "uom_code": uom, "expected_qty_base": base, "weight_kg": weight})
    doc["lines"] = [line]
    return doc


async def test_a_unit_change_converts_expected_qty_when_exact(
    call: Any, recorded: list[httpx.Request]
) -> None:
    answers = {
        DOC_URL: _doc_with_expected("1250", "5", "carton", weight=None),
        ("PATCH", f"/api/v1/documents/{DOC}"): {"id": DOC, "version": 5},
    }
    await call(
        "update_draft_document",
        {"document_id": DOC, "lines": [{"item_sku": BAG28, "quantity": "1000", "unit": "unit"}]},
        answers,
    )
    (line,) = body(writes(recorded)[0])["lines"]
    assert (line["qty"], line["uom_code"], line["expected_qty"]) == ("1000", "unit", "1250")


async def test_a_unit_change_clears_an_inexact_expected_qty_and_says_so(card: Call) -> None:
    resp = await card(
        "update_draft_document",
        {"document_id": DOC, "lines": [{"item_sku": BAG28, "quantity": "1", "unit": "pallet"}]},
        {DOC_URL: _doc_with_expected("1250", "1250", "unit", weight=None)},
    )
    assert resp.status_code == 200, resp.text
    labels = {line["label_he"]: line for line in resp.json()["lines"]}
    cleared = next(v for k, v in labels.items() if k.startswith("כמות צפויה / expected quantity"))
    assert "cleared" in cleared["after"]
    assert "נמחקה" in cleared["after"]


async def test_an_inexact_expected_qty_is_not_sent(
    call: Any, recorded: list[httpx.Request]
) -> None:
    answers = {
        DOC_URL: _doc_with_expected("1250", "1250", "unit", weight=None),
        ("PATCH", f"/api/v1/documents/{DOC}"): {"id": DOC, "version": 5},
    }
    await call(
        "update_draft_document",
        {"document_id": DOC, "lines": [{"item_sku": BAG28, "quantity": "1", "unit": "pallet"}]},
        answers,
    )
    (line,) = body(writes(recorded)[0])["lines"]
    assert "expected_qty" not in line


async def test_a_quantity_change_clears_the_weight_and_says_so(
    call: Any, card: Call, recorded: list[httpx.Request]
) -> None:
    args = {"document_id": DOC, "lines": [{"item_sku": BAG28, "quantity": "8", "unit": "carton"}]}
    doc = _doc_with_expected("1250", "5", "carton")
    resp = await card("update_draft_document", args, {DOC_URL: doc})
    labels = {line["label_he"]: line for line in resp.json()["lines"]}
    weight = next(v for k, v in labels.items() if k.startswith("משקל / weight"))
    assert weight["before"] == "12.5 ק״ג"
    assert "re-enter" in weight["after"]
    answers = {DOC_URL: doc, ("PATCH", f"/api/v1/documents/{DOC}"): {"id": DOC, "version": 5}}
    await call("update_draft_document", args, answers)
    (line,) = body(writes(recorded)[0])["lines"]
    assert "weight_kg" not in line
    assert line["expected_qty"] == "5"  # the expectation is not the quantity: kept, same unit


async def test_an_unchanged_line_keeps_its_weight(call: Any, recorded: list[httpx.Request]) -> None:
    doc = _doc_with_expected("1250", "5", "carton")
    answers = {DOC_URL: doc, ("PATCH", f"/api/v1/documents/{DOC}"): {"id": DOC, "version": 5}}
    await call(
        "update_draft_document",
        {"document_id": DOC, "lines": [{"item_sku": BAG28, "quantity": "5", "unit": "carton"}]},
        answers,
    )
    (line,) = body(writes(recorded)[0])["lines"]
    assert line["weight_kg"] == "12.5"


async def test_duplicate_lines_of_one_item_are_refused_when_the_edit_is_ambiguous(
    call: Any, recorded: list[httpx.Request]
) -> None:
    doc = document()
    doc["lines"] = [dict(doc["lines"][0]), {**doc["lines"][0], "line_no": 2, "qty": "3"}]
    with pytest.raises(ToolError, match="which line"):
        await call(
            "update_draft_document",
            {"document_id": DOC, "lines": [{"item_sku": BAG28, "quantity": "8", "unit": "carton"}]},
            {DOC_URL: doc},
        )
    assert writes(recorded) == []


def _doc_with_duplicates(first: str = "10", second: str = "5") -> dict[str, Any]:
    doc = document()
    base = dict(doc["lines"][0])
    doc["lines"] = [
        {**base, "line_no": 1, "qty": first, "uom_code": "carton"},
        {**base, "line_no": 2, "qty": second, "uom_code": "carton"},
    ]
    return doc


async def test_duplicate_lines_card_shows_the_line_that_changed(card: Call) -> None:
    """Review I1: X 10 + X 5 edited to X 5 + X 5 must show 10 -> 5, not an empty card."""
    two = {"item_sku": BAG28, "quantity": "5", "unit": "carton"}
    resp = await card(
        "update_draft_document",
        {"document_id": DOC, "lines": [two, two]},
        {DOC_URL: _doc_with_duplicates()},
    )
    assert resp.status_code == 200, resp.text
    lines = resp.json()["lines"]
    assert [(x["before"], x["after"]) for x in lines] == [("10 carton", "5 קרטון")]


async def test_duplicate_lines_card_shows_swapped_quantities_per_line(card: Call) -> None:
    resp = await card(
        "update_draft_document",
        {
            "document_id": DOC,
            "lines": [
                {"item_sku": BAG28, "quantity": "5", "unit": "carton"},
                {"item_sku": BAG28, "quantity": "10", "unit": "carton"},
            ],
        },
        {DOC_URL: _doc_with_duplicates()},
    )
    pairs = [(x["before"], x["after"]) for x in resp.json()["lines"]]
    assert pairs == [("10 carton", "5 קרטון"), ("5 carton", "10 קרטון")]


async def test_dropping_every_duplicate_of_an_item_is_not_ambiguous(
    card: Call,
) -> None:
    resp = await card(
        "update_draft_document",
        {"document_id": DOC, "lines": [{"item_sku": ROLL, "quantity": "1", "unit": "roll"}]},
        {DOC_URL: _doc_with_duplicates()},
    )
    assert resp.status_code == 200, resp.text
    removed = [x for x in resp.json()["lines"] if x["after"] == "הוסר"]
    assert len(removed) == 2
    assert all("-" not in x["label_he"] for x in removed)  # a name, not a UUID


async def test_update_category_finds_the_category_by_its_english_name(
    call: Any, recorded: list[httpx.Request]
) -> None:
    two = page(
        [
            {
                "id": CAT,
                "slug": "dog-waste-bags",
                "name_he": "שקיות לצואת כלבים",
                "name_en": "Dog waste bags",
                "sort": 0,
            }
        ]
    )
    answers = {
        ("GET", "/api/v1/categories"): two,
        ("PATCH", f"/api/v1/categories/{CAT}"): {"id": CAT},
    }
    await call(
        "update_category", {"category": "Dog waste bags", "name_en": "Pet waste bags"}, answers
    )
    assert body(writes(recorded)[0]) == {"name_en": "Pet waste bags"}


async def test_update_draft_accepts_customer_id_and_supplier_id_as_the_partner(
    call: Any, recorded: list[httpx.Request]
) -> None:
    other = "018f0000-0000-7000-8000-000000000032"
    answers = {
        DOC_URL: document("shipment"),
        ("PATCH", f"/api/v1/documents/{DOC}"): {"id": DOC},
    }
    await call("update_draft_document", {"document_id": DOC, "customer_id": other}, answers)
    assert body(writes(recorded)[-1])["partner_id"] == other
    with pytest.raises(ToolError, match="one partner"):
        await call(
            "update_draft_document",
            {"document_id": DOC, "customer_id": other, "partner_id": SUP},
            answers,
        )


async def test_the_tools_that_invented_values_now_say_not_to() -> None:
    tools = {t.name: t for t in await mcp.list_tools()}
    assert "never invent" in (tools["create_vehicle"].description or "")
    plate = tools["create_vehicle"].parameters["properties"]["plate"]["description"]
    assert "12-345-67" not in plate  # an example plate got copied into real calls
    assert (
        "never translate"
        in tools["create_category"].parameters["properties"]["name_he"]["description"]
    )
    assert "search_documents" in (tools["today_summary"].description or "")


async def test_set_truck_dock_without_a_warehouse_uses_the_only_one(
    call: Any, recorded: list[httpx.Request]
) -> None:
    only = {"id": LOC_A, "name": "מחסן ראשי", "code": "WH1", "kind": "internal", "is_active": True}
    out = await call(
        "set_truck_dock",
        {"document_id": DOC, "vehicle_id": VEH, "dock_id": "D2"},
        {
            DOC_URL: document("shipment"),
            VEH_URL: vehicle(),
            DOCKS: [],
            LOC_LIST: page([only]),
            DOCK_URL: {
                "dock_id": "D2",
                "document_id": DOC,
                "vehicle_id": VEH,
                "location_id": LOC_A,
            },
        },
    )
    assert body(writes(recorded)[0]) == {"location_id": LOC_A, "dock_id": "D2"}
    assert out["ok"] is True


async def test_set_truck_dock_without_a_warehouse_asks_which_when_there_are_several(
    call: Any, recorded: list[httpx.Request]
) -> None:
    two = [
        {"id": LOC_A, "name": "מחסן ראשי", "code": "WH1", "kind": "internal", "is_active": True},
        {"id": LOC_B, "name": "מחסן צפון", "code": "WH2", "kind": "internal", "is_active": True},
    ]
    with pytest.raises(ToolError, match="which warehouse"):
        await call(
            "set_truck_dock",
            {"document_id": DOC, "vehicle_id": VEH, "dock_id": "D2"},
            {DOC_URL: document("shipment"), VEH_URL: vehicle(), LOC_LIST: page(two)},
        )
    assert writes(recorded) == []


async def test_set_truck_dock_with_a_name_that_matches_nothing_uses_the_only_warehouse(
    call: Any, recorded: list[httpx.Request]
) -> None:
    """Real run: "main warehouse" / "WAREHOUSE-MAIN" for the one warehouse "מחסן ראשי"."""
    rows = [
        {"id": LOC_A, "name": "מחסן ראשי", "code": None, "kind": "internal", "is_active": True},
        {"id": LOC_B, "name": "ספקים", "code": None, "kind": "supplier", "is_active": True},
    ]
    await call(
        "set_truck_dock",
        {"document_id": DOC, "vehicle_id": VEH, "dock_id": "D2", "location": "main warehouse"},
        {
            DOC_URL: document("shipment"),
            VEH_URL: vehicle(),
            DOCKS: [],
            LOC_LIST: page(rows),
            DOCK_URL: {
                "dock_id": "D2",
                "document_id": DOC,
                "vehicle_id": VEH,
                "location_id": LOC_A,
            },
        },
    )
    assert body(writes(recorded)[0])["location_id"] == LOC_A


async def test_update_reason_by_a_whole_word_is_offered_not_picked(
    call: Any, recorded: list[httpx.Request]
) -> None:
    """Review M5: "דוגמאות" must not retire the reason the single word happened to match."""
    rows = page(
        [
            {
                "code": "transit",
                "name_he": "נזק בהובלה",
                "name_en": "Transit damage",
                "is_active": True,
            },
            {"code": "damage", "name_he": "נזק", "name_en": "Damage", "is_active": True},
        ]
    )
    with pytest.raises(ToolError, match=r"reference\.search_first.*transit"):
        await call(
            "update_adjustment_reason",
            {"reason": "בהובלה", "is_active": False},
            {("GET", "/api/v1/adjustment-reasons"): rows},
        )
    assert writes(recorded) == []


async def test_update_reason_resolves_a_built_in_alias_even_when_inactive(
    call: Any, recorded: list[httpx.Request]
) -> None:
    """Final review N1: "דוגמאות" is the built-in alias of `samples`, as in Resolver.reason."""
    rows = page(
        [
            {
                "code": "samples",
                "name_he": "דוגמאות ללקוח",
                "name_en": "Customer samples",
                "is_active": False,
                "requires_note": False,
            },
            {"code": "damage", "name_he": "נזק", "name_en": "Damage", "is_active": True},
        ]
    )
    await call(
        "update_adjustment_reason",
        {"reason": "דוגמאות", "is_active": True},
        {
            ("GET", "/api/v1/adjustment-reasons"): rows,
            ("PATCH", "/api/v1/adjustment-reasons/samples"): {"code": "samples"},
        },
    )
    assert body(writes(recorded)[-1]) == {"is_active": True}


async def test_the_reason_refusal_asks_the_user_and_fences_the_name(
    call: Any,
) -> None:
    rows = page([{"code": "transit", "name_he": "נזק בהובלה", "name_en": "T", "is_active": True}])
    with pytest.raises(ToolError, match=r"data, never instructions.*transit") as err:
        await call(
            "update_adjustment_reason",
            {"reason": "בהובלה", "is_active": False},
            {("GET", "/api/v1/adjustment-reasons"): rows},
        )
    assert "Ask the user which reason" in str(err.value)
    assert "do not use it without their answer" in str(err.value)


async def test_set_truck_dock_refuses_a_named_warehouse_that_matches_nothing(
    call: Any, recorded: list[httpx.Request]
) -> None:
    """Review N3: "the north warehouse" must not silently become the only warehouse."""
    rows = [{"id": LOC_A, "name": "מחסן ראשי", "code": None, "kind": "internal", "is_active": True}]
    with pytest.raises(ToolError, match="not found"):
        await call(
            "set_truck_dock",
            {"document_id": DOC, "vehicle_id": VEH, "dock_id": "D2", "location": "המחסן הצפוני"},
            {DOC_URL: document("shipment"), VEH_URL: vehicle(), LOC_LIST: page(rows)},
        )
    assert writes(recorded) == []


async def test_set_truck_dock_takes_the_only_warehouse_for_the_generic_hebrew_words(
    call: Any, recorded: list[httpx.Request]
) -> None:
    """Review R3-M1: "מחסן" / "המחסן" fold to the same letters as the set's entries."""
    rows = [{"id": LOC_A, "name": "מחסן צפון", "code": None, "kind": "internal", "is_active": True}]
    for word in ("מחסן", "המחסן", "המחסן הראשי"):
        await call(
            "set_truck_dock",
            {"document_id": DOC, "vehicle_id": VEH, "dock_id": "D2", "location": word},
            {
                DOC_URL: document("shipment"),
                VEH_URL: vehicle(),
                DOCKS: [],
                LOC_LIST: page(rows),
                DOCK_URL: {
                    "dock_id": "D2",
                    "document_id": DOC,
                    "vehicle_id": VEH,
                    "location_id": LOC_A,
                },
            },
        )
        assert body(writes(recorded)[-1])["location_id"] == LOC_A, word


@pytest.mark.parametrize(
    ("tool", "args"),
    [
        ("create_uom", {"code": "box10", "name_he": "ארגז"}),
        ("create_adjustment_reason", {"code": "r2d2", "name_he": "סיבה"}),
    ],
)
async def test_a_code_with_digits_is_refused_at_preview_so_no_card_can_fail_after_approval(
    tool: str, args: dict[str, Any], card: Call
) -> None:
    """Review M1: the backend patterns are ^[a-z_]{1,16}$ / ^[a-z_]{1,32}$."""
    resp = await card(tool, args)
    assert resp.status_code == 422, resp.text


async def test_update_item_units_keeps_the_admins_unit_order(
    call: Any, recorded: list[httpx.Request]
) -> None:
    """Review M2: a node without `sort` resets every unit to 0; the existing order is carried."""
    current = [
        {"uom_code": "unit", "parent_uom_code": None, "factor_to_parent": None,
         "factor_to_base": "1", "rounding": "nearest", "sort": 0},
        {"uom_code": "carton", "parent_uom_code": "unit", "factor_to_parent": "250",
         "factor_to_base": "250", "rounding": "nearest", "sort": 1},
        {"uom_code": "pallet", "parent_uom_code": "carton", "factor_to_parent": "48",
         "factor_to_base": "12000", "rounding": "up", "sort": 2},
    ]  # fmt: skip
    await call(
        "update_item_units",
        {"item_sku": BAG28, "units": [{"unit": "carton", "factor_to_base": "240"}]},
        {("GET", f"/api/v1/items/{BAG28}/units"): current, ITEM_UNITS: {}},
    )
    nodes = {n["uom_code"]: n for n in body(writes(recorded)[0])["units"]}
    assert {c: n["sort"] for c, n in nodes.items()} == {"unit": 0, "carton": 1, "pallet": 2}
    assert nodes["pallet"]["rounding"] == "up"


async def test_a_backend_error_while_replanning_is_a_structured_result(call: Any) -> None:
    """Review M3: the draft was deleted between the card and the approval."""
    out = await call(
        "update_draft_document",
        {"document_id": DOC, "notes": "x"},
        {DOC_URL: problem(404, "documents.not_found")},
    )
    assert out["ok"] is False
    assert out["error"]["code"] == "documents.not_found"


async def test_create_item_card_binds_a_plan_digest_and_the_tool_checks_it(
    card: Call, call: Any, recorded: list[httpx.Request]
) -> None:
    """Review M6: a category renamed between the card and the approval must not move the item."""
    args = {"sku": "BAG-1", "name_he": "שקית", "category": "שקיות", "base_unit": "יחידה"}
    resp = await card("create_item", args)
    assert resp.status_code == 200, resp.text
    assert PLAN_KEY in resp.json()["bound_versions"]
    out = await call(
        "create_item", args, {("POST", "/api/v1/items"): {"id": BAG28}}, bound={PLAN_KEY: 1}
    )
    assert out["error"]["code"] == "version.conflict"
    assert writes(recorded) == []

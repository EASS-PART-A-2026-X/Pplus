# ruff: noqa: E501
"""Every MCP tool declares a loading group (WS5 shared interface); `core` stays small."""

from __future__ import annotations

from app.main import mcp

GROUPS = {
    "core",
    "items",
    "stock",
    "reasons",
    "receipts",
    "shipments",
    "transfers",
    "doc_admin",
    "partners",
    "partner_info",
    "item_units",
    "locations",
    "fleet",
    "docks",
    "catalog",
    "reports",
}
CORE = {
    "search_items",
    "get_item",
    "get_stock",
    "search_partners",
    "search_documents",
    "get_document",
    "today_summary",
}


async def test_every_tool_declares_a_known_group_and_a_hebrew_label() -> None:
    tools = {t.name: t for t in await mcp.list_tools()}
    for name, tool in tools.items():
        meta = tool.meta or {}
        assert meta.get("group") in GROUPS, name
        assert meta.get("label_he"), name


async def test_core_is_small_and_exact() -> None:
    tools = {t.name: t for t in await mcp.list_tools()}
    core = {n for n, t in tools.items() if (t.meta or {}).get("group") == "core"}
    assert core == CORE
    assert len(core) <= 7


async def test_core_tools_are_all_read_only() -> None:
    tools = {t.name: t for t in await mcp.list_tools()}
    for name in CORE:
        annotations = tools[name].annotations
        assert annotations is not None
        assert annotations.read_only_hint is True, name


async def test_irreversible_document_tools_are_flagged_for_the_runner() -> None:
    tools = {t.name: t for t in await mcp.list_tools()}
    flagged = {n for n, t in tools.items() if (t.meta or {}).get("irreversible")}
    assert flagged == {"post_document", "cancel_document", "reverse_document"}


EXPECTED_GROUPS = {
    "items": {"create_item", "update_item", "publish_item", "unpublish_item"},
    "item_units": {"update_item_units"},
    "stock": {"explain_stock", "adjust_stock", "adjust_stock_multi"},
    "reasons": {"list_adjustment_reasons", "create_adjustment_reason", "update_adjustment_reason"},
    "receipts": {"create_receipt"},
    "shipments": {"create_shipment"},
    "transfers": {"create_transfer"},
    "doc_admin": {"approve_document", "post_document", "cancel_document", "reverse_document", "update_draft_document"},
    "locations": {"list_locations", "create_location", "update_location"},
    "fleet": {"list_vehicles", "create_vehicle", "update_vehicle"},
    "docks": {"list_docks", "set_truck_dock", "clear_truck_dock"},
    "catalog": {"list_categories", "create_category", "update_category", "list_units", "create_uom", "update_uom", "get_business_rules"},
    "reports": {"list_low_stock", "list_moves", "get_location_stock", "list_lots", "get_audit_history", "get_ledger_check", "who_am_i"},
    "partners": {"get_partner", "create_customer", "create_supplier", "update_partner"},
    "partner_info": {"add_partner_note", "list_partner_notes", "get_partner_summary"},
}  # fmt: skip


async def test_the_groups_are_pinned() -> None:
    """The router (ai-service) sizes its budget on these groups: change them together."""
    tools = {t.name: t for t in await mcp.list_tools()}
    for group, names in EXPECTED_GROUPS.items():
        assert {n for n, t in tools.items() if (t.meta or {}).get("group") == group} == names, group
    assert set(EXPECTED_GROUPS) | {"core"} == GROUPS

# ruff: noqa: E501
"""Every MCP tool declares a loading group (WS5 shared interface); `core` stays small."""

from __future__ import annotations

from app.main import mcp

GROUPS = {"core", "items", "stock", "documents", "partners", "setup", "reports"}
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
    tools = await mcp.get_tools()
    for name, tool in tools.items():
        meta = tool.meta or {}
        assert meta.get("group") in GROUPS, name
        assert meta.get("label_he"), name


async def test_core_is_small_and_exact() -> None:
    tools = await mcp.get_tools()
    core = {n for n, t in tools.items() if (t.meta or {}).get("group") == "core"}
    assert core == CORE
    assert len(core) <= 7


async def test_core_tools_are_all_read_only() -> None:
    tools = await mcp.get_tools()
    for name in CORE:
        annotations = tools[name].annotations
        assert annotations is not None
        assert annotations.readOnlyHint is True, name


async def test_irreversible_document_tools_are_flagged_for_the_runner() -> None:
    tools = await mcp.get_tools()
    flagged = {n for n, t in tools.items() if (t.meta or {}).get("irreversible")}
    assert flagged == {"post_document", "cancel_document", "reverse_document"}


EXPECTED_GROUPS = {
    "items": {"create_item", "update_item", "update_item_units", "publish_item", "unpublish_item"},
    "stock": {"explain_stock", "list_moves", "get_location_stock", "list_lots", "adjust_stock", "adjust_stock_multi"},
    "reports": {"list_low_stock", "get_audit_history", "get_ledger_check", "who_am_i"},
}  # fmt: skip


async def test_the_router_relevant_groups_are_pinned() -> None:
    tools = await mcp.get_tools()
    for group, names in EXPECTED_GROUPS.items():
        assert {n for n, t in tools.items() if (t.meta or {}).get("group") == group} == names

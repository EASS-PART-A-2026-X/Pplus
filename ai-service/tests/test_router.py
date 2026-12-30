# ruff: noqa: RUF003, E501
"""Tool router: schema compaction, group selection, budget guard (pure functions)."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.tools import ToolDefinition

from app import metrics
from app import router as rt
from app.irreversible import IRREVERSIBLE_TOOLS
from app.schemas import PageContext
from app.settings import Settings

FIXTURES = Path(__file__).parent / "fixtures"
ROOT = Path(__file__).resolve().parents[2]


def real_tools() -> list[ToolDefinition]:
    """The real mcp-server tool list (tests/fixtures/mcp_tools.json), as pydantic-ai sees it."""
    raw = json.loads((FIXTURES / "mcp_tools.json").read_text(encoding="utf-8"))
    out = []
    for t in raw:
        meta = dict(t["meta"])
        out.append(
            ToolDefinition(
                name=t["name"],
                description=t["description"],
                parameters_json_schema=t["inputSchema"],
                metadata={"meta": meta},
            )
        )
    return out


# --- compaction ------------------------------------------------------------------------------


def _strip_titles(node: Any, in_properties: bool = False) -> Any:
    """A schema without titles and null-defaults (the only things compaction may remove)."""
    if isinstance(node, list):
        return [_strip_titles(n) for n in node]
    if not isinstance(node, dict):
        return node
    out = {}
    for k, v in node.items():
        if in_properties:
            out[k] = _strip_titles(v)
        elif k == "title" or (k == "default" and v is None):
            continue
        else:
            out[k] = _strip_titles(v, in_properties=k == "properties")
    return out


def _descriptions(node: Any) -> list[str]:
    found: list[str] = []
    if isinstance(node, dict):
        for k, v in node.items():
            if k == "description" and isinstance(v, str):
                found.append(v)
            else:
                found.extend(_descriptions(v))
    elif isinstance(node, list):
        for n in node:
            found.extend(_descriptions(n))
    return found


def _titles(node: Any, in_properties: bool = False) -> int:
    if isinstance(node, dict):
        return sum(
            _titles(v, in_properties=k == "properties")
            + (1 if k == "title" and not in_properties else 0)
            for k, v in node.items()
        )
    if isinstance(node, list):
        return sum(_titles(n) for n in node)
    return 0


def test_compaction_changes_nothing_but_titles_and_null_defaults() -> None:
    for tool in real_tools():
        compact = rt.compact_tool(tool)
        assert compact.name == tool.name
        assert compact.description == tool.description
        assert compact.annotations == tool.annotations
        assert compact.metadata == tool.metadata
        assert compact.parameters_json_schema == _strip_titles(tool.parameters_json_schema), (
            tool.name
        )
        # The originals are not modified (validation uses them).
        assert compact.parameters_json_schema is not tool.parameters_json_schema


def test_compaction_drops_titles_and_keeps_every_description_whole() -> None:
    for tool in real_tools():
        schema = rt.compact_tool(tool).parameters_json_schema
        assert _titles(schema) == 0, tool.name
        assert _descriptions(schema) == _descriptions(tool.parameters_json_schema), tool.name


def test_compaction_removes_a_title_but_keeps_an_argument_called_title() -> None:
    tool = ToolDefinition(
        name="t",
        parameters_json_schema={
            "type": "object",
            "title": "TArgs",
            "properties": {
                "title": {"type": "string", "title": "Title", "description": "Doc title. More."}
            },
            "required": ["title"],
        },
    )
    out = rt.compact_tool(tool).parameters_json_schema
    assert out == {
        "type": "object",
        "properties": {"title": {"type": "string", "description": "Doc title. More."}},
        "required": ["title"],
    }


def test_compaction_leaves_examples_defaults_and_unions_alone() -> None:
    schema = {
        "type": "object",
        "properties": {
            "unit": {
                "anyOf": [{"type": "string"}, {"type": "null"}],
                "default": None,
                "examples": [{"title": "x", "description": "y"}],
            },
            "post": {"type": "boolean", "default": False},
        },
    }
    out = rt.compact_tool(ToolDefinition(name="t", parameters_json_schema=schema))
    props = out.parameters_json_schema["properties"]
    assert props["unit"] == {
        "anyOf": [{"type": "string"}, {"type": "null"}],
        "examples": [{"title": "x", "description": "y"}],
    }
    assert props["post"] == {"type": "boolean", "default": False}


# The rules that stop the model from mis-converting units, ids and write semantics.
KEPT_PHRASES = {
    "adjust_stock": ["'one carton' is 1", "set_to = ONLY when the user", "samples", "other"],
    "create_receipt": ["never type one from memory", "the tool converts to base units"],
    "update_item": ["never type one from memory"],
}


def test_the_unit_and_id_rules_survive_compaction() -> None:
    tools = {t.name: t for t in real_tools()}
    for name, phrases in KEPT_PHRASES.items():
        text = json.dumps(rt.compact_tool(tools[name]).parameters_json_schema, ensure_ascii=False)
        for phrase in phrases:
            assert phrase in text, f"{name}: {phrase!r} was cut"


def test_compacted_list_matches_the_golden_file() -> None:
    """Regenerate with: `UPDATE_GOLDEN=1 uv run pytest tests/test_router.py -k golden`."""
    golden = FIXTURES / "mcp_tools_compact.json"
    actual = {t.name: rt.compact_tool(t).parameters_json_schema for t in real_tools()}
    if os.environ.get("UPDATE_GOLDEN"):
        golden.write_text(
            json.dumps(actual, ensure_ascii=False, indent=1, sort_keys=True) + "\n", "utf-8"
        )
    assert actual == json.loads(golden.read_text(encoding="utf-8")), (
        "regenerate with UPDATE_GOLDEN=1 if the change is intended"
    )


def test_compaction_is_never_larger() -> None:
    tools = real_tools()
    assert rt.schema_chars(rt.compact_tool(t) for t in tools) < rt.schema_chars(tools)


# --- groups ----------------------------------------------------------------------------------


def test_declared_group_wins_and_no_group_is_core() -> None:
    declared = ToolDefinition(name="adjust_stock", metadata={"meta": {"group": "catalog"}})
    assert rt.group_of(declared) == "catalog"
    assert rt.group_of(ToolDefinition(name="adjust_stock")) == rt.CORE  # undeclared
    assert rt.group_of(ToolDefinition(name="brand_new_tool")) == rt.CORE


def test_core_is_small() -> None:
    core = [t for t in real_tools() if rt.group_of(t) == rt.CORE]
    assert len(core) <= 7  # the interface promises a small always-on set


def test_every_tools_group_is_a_known_group() -> None:
    for tool in real_tools():
        assert rt.group_of(tool) in {rt.CORE, *rt.GROUP_HELP}, tool.name


def test_no_tool_silently_lands_in_core() -> None:
    """Once the mcp-server declares groups, every tool must declare one (else it is `core`)."""
    tools = real_tools()
    declared = {t.name: rt.declared_group(t) for t in tools}
    if not any(declared.values()):
        pytest.skip("the mcp-server declares no meta.group yet (WS5b); the fallback table is used")
    missing = sorted(n for n, g in declared.items() if g is None)
    assert not missing, f"tools without meta.group would land in core: {missing}"


def test_every_group_has_keywords() -> None:
    selected = {g for r in rt.KEYWORDS for g in r.groups}
    assert set(rt.GROUP_HELP) <= selected, set(rt.GROUP_HELP) - selected


def test_audit_counts_undeclared_tools_and_unknown_groups() -> None:
    def count(kind: str) -> float:
        return float(metrics.TOOL_GROUP_WARNINGS.labels(kind)._value.get())

    before = (count("undeclared"), count("unknown_group"))
    rt.audit_groups(
        [
            ToolDefinition(name="a_new_tool"),
            ToolDefinition(name="b", metadata={"meta": {"group": "nonsense"}}),
            ToolDefinition(name="c", metadata={"meta": {"group": "stock"}}),
        ]
    )
    assert (count("undeclared"), count("unknown_group")) == (before[0] + 1, before[1] + 1)


HEADROOM = 300  # tokens kept free next to core for the user's own history and the other groups

KEYWORD_CASES = [
    ("items", "צור פריט חדש בשם צינור"),
    ("items", "תעדכן את נקודת ההזמנה של הפריט"),
    ("items", "תפרסם את הפריט בחנות"),
    ("items", "Create a new item called Pipe"),
    ("items", "update the reorder point"),
    ("items", "unpublish this item"),
    ("stock", "תתאים את המלאי של השקיות"),
    ("stock", "ספרתי 40 במדף, הגדר ל-40"),
    ("stock", "למה המלאי הזמין נמוך?"),
    ("stock", "הוסף 1"),
    ("stock", "תוסיף 20 קרטונים למלאי"),
    ("stock", "adjust the stock by 5"),
    ("stock", "explain why it is reserved"),
    ("stock", "remove 3 damaged units"),
    ("receipts", "פתח קבלה מהספק"),
    ("doc_admin", "אשר את המשלוח ורשום אותו"),
    ("doc_admin", "בטל את המסמך"),
    ("receipts", "קלטתי סחורה חדשה"),
    ("receipts", "create a receipt for the supplier delivery"),
    ("doc_admin", "approve and post the draft"),
    ("doc_admin", "cancel or reverse that shipment"),
    ("partners", "הוסף לקוח חדש"),
    ("partners", "תוסיף הערה על הספק"),
    ("partners", "מה הטלפון של הלקוח"),
    ("partners", "add a note to the customer"),
    ("partners", "supplier contact email"),
    ("locations", "אילו מיקומים יש במחסן?"),
    ("reasons", "מה סיבות ההתאמה"),
    ("catalog", "אילו יחידות מידה קיימות"),
    ("catalog", 'כמה מע"מ מוגדר'),
    ("locations", "list the warehouse locations"),
    ("catalog", "which units of measure exist"),
    ("fleet", "which vehicle is free"),
    ("reports", "תן לי סיכום של היום"),
    ("reports", "מה נגמר במלאי"),
    ("reports", "הצג תנועות אחרונות"),
    ("reports", "what is running out"),
    ("reports", "show the stock moves history"),
    ("reports", "give me a report"),
    ("docks", "הצב את המשאית ברציף 2"),
    ("docks", "put the truck at a dock"),
    ("docks", "take the truck off the dock"),
    ("docks", "תסיר אותה מהמזח"),
    ("docks", "put truck 1 at dock B in the main warehouse"),
    ("fleet", "אילו משאיות פעילות יש לנו"),
    ("transfers", "העבר 10 מהמחסן הראשי לחנות"),
    ("transfers", "transfer 10 to the shop"),
    ("shipments", "פתח משלוח ללקוח"),
    ("shipments", "ship the order to the customer"),
    ("receipts", "open a receipt from the supplier"),
    ("doc_admin", "cancel that document"),
    ("transfers", "transfer stock to the shop"),
    ("locations", "which locations exist"),
    ("catalog", "list the categories"),
    ("fleet", "which trucks do we have"),
    ("reasons", "which adjustment reasons exist"),
    ("reports", "מי שינה את הפריט"),
    ("reports", "who changed this item"),
    ("reports", "run the ledger check"),
    ("reports", "מה יש במדף B"),
    ("item_units", "שנה את הפקטור של הקרטון ל-60"),
    ("item_units", "a pallet holds 10000 units"),
    ("partner_info", "יש הערות על הלקוח?"),
    ("partner_info", "show the notes on the supplier"),
    ("doc_admin", "עדכן את הטיוטה"),
]


@pytest.mark.parametrize(("group", "message"), KEYWORD_CASES)
def test_keywords_select_the_group(group: str, message: str) -> None:
    assert group in rt.keyword_groups(message)


def test_every_group_has_hebrew_and_english_examples() -> None:
    for group in rt.GROUP_HELP:
        assert sum(1 for g, m in KEYWORD_CASES if g == group and m.isascii()) >= 1, group
        assert sum(1 for g, m in KEYWORD_CASES if g == group and not m.isascii()) >= 1, group


@pytest.mark.parametrize(
    "message", ["שלום", "hello", "כמה שקיות 50x60 יש?", "how many bags are there"]
)
def test_plain_reads_match_no_group(message: str) -> None:
    assert rt.keyword_groups(message) == []


def test_adding_a_record_is_not_adding_stock() -> None:
    for message in ("הוסף לקוח חדש", "תוסיף הערה על הספק", "הוסף פריט חדש"):
        assert "stock" not in rt.keyword_groups(message), message


def test_adjusting_stock_also_loads_the_reason_codes() -> None:
    for message in ("תתאים את המלאי", "ספרתי 40, הגדר ל-40", "adjust the stock", "הוסף 1"):
        groups = rt.keyword_groups(message)
        assert "stock" in groups, message
    assert "reasons" in rt.keyword_groups("תתאים את המלאי")
    assert "reasons" in rt.keyword_groups("adjust the stock")
    assert "reasons" in rt.keyword_groups("תוסיף 20 קרטונים למלאי")


def test_final_letters_do_not_defeat_a_stem() -> None:
    assert "locations" in rt.keyword_groups("איפה המחסן")  # stem written with a non-final letter
    assert {"doc_admin", "shipments"} <= set(rt.keyword_groups("אשר משלוח"))
    assert "stock" in rt.keyword_groups("התאם")  # ends in a final letter, stem ends in a medial one


@pytest.mark.parametrize(
    ("route", "entity", "expected"),
    [
        ("/items", None, ["items", "stock"]),
        ("/items/abc", "item", ["items", "stock"]),
        ("/receipts/new", None, ["receipts", "doc_admin"]),
        ("/transfers", None, ["transfers", "doc_admin", "locations"]),
        ("/adjustments/new", None, ["stock", "reasons"]),
        ("/settings/reasons", None, ["reasons"]),
        ("/documents/abc", "document", ["doc_admin"]),
        ("/customers/abc", "customer", ["partners", "partner_info", "shipments"]),
        ("/suppliers", None, ["partners", "partner_info", "receipts"]),
        ("/warehouse", None, ["locations", "reports"]),
        ("/moves", None, ["reports", "stock"]),
        ("/settings/rules", None, ["catalog", "locations"]),
        ("/today", None, ["reports", "doc_admin"]),
        ("/", None, []),
        ("/itemsfoo", None, []),
    ],
)
def test_page_context_selects_groups(route: str, entity: str | None, expected: list[str]) -> None:
    page = PageContext(route=route, entity=entity, entity_id=uuid4() if entity else None)
    assert rt.page_groups(page) == expected
    assert rt.page_groups(None) == []


# --- sticky and pending ----------------------------------------------------------------------


def call(tool: str, **args: Any) -> ModelResponse:
    return ModelResponse(parts=[ToolCallPart(tool, args, tool_call_id=f"id-{tool}")])


def history() -> list[ModelMessage]:
    return [
        ModelRequest(parts=[UserPromptPart("first")]),
        call("create_item", name="x"),
        ModelRequest(parts=[ToolReturnPart("create_item", "ok", tool_call_id="id-create_item")]),
        call("search_items", query="q"),
        call("load_tools", group="catalog"),
        ModelResponse(parts=[TextPart("done")]),
        ModelRequest(parts=[UserPromptPart("second message")]),
    ]


def test_sticky_groups_come_from_earlier_calls_and_load_tools() -> None:
    by_tool = {t.name: rt.group_of(t) for t in real_tools()}
    assert rt.sticky_groups(history(), by_tool) == ["catalog", "items"]  # newest first; no core
    assert rt.sticky_groups([], by_tool) == []


def test_last_user_text_is_the_latest_prompt() -> None:
    assert rt.last_user_text(history()) == "second message"
    assert rt.last_user_text([]) == ""


def test_pending_tools_are_those_of_the_last_response() -> None:
    msgs = [*history()[:-1], call("adjust_stock", item_sku="s")]
    assert rt.pending_tools(msgs) == {"adjust_stock"}
    assert rt.pending_tools([]) == set()


# --- selection and budget --------------------------------------------------------------------


def pick(message: str = "", **kw: Any) -> tuple[list[str], rt.Selection]:
    kw.setdefault("page", None)
    kw.setdefault("sticky", [])
    kw.setdefault("loaded", [])
    kw.setdefault("protected", set())
    kw.setdefault("max_tokens", 100_000)
    tools, sel = rt.select(real_tools(), message=message, **kw)
    return [t.name for t in tools], sel


def test_nothing_matched_loads_core_and_the_default_groups() -> None:
    names, sel = pick("שלום")
    assert sel.groups == list(rt.DEFAULT_GROUPS)
    assert set(sel.reasons.values()) == {rt.DEFAULT}
    assert {"search_items", "adjust_stock"} <= set(names)
    assert "approve_document" not in names  # doc_admin is not worth its tokens by default
    assert "create_customer" not in names
    assert "create_item" not in names


def test_ranks_order_loaded_keyword_page_sticky_default() -> None:
    page = PageContext(route="/moves")  # reports + stock
    _names, sel = pick("תפרסם את הפריט", page=page, sticky=["partners"], loaded=["catalog"])
    assert sel.reasons == {
        "catalog": rt.LOADED,
        "items": rt.KEYWORD,
        "reports": rt.PAGE,
        "stock": rt.PAGE,
        "receipts": rt.DEFAULT,
        "shipments": rt.DEFAULT,
        "partners": rt.STICKY,
    }
    assert sel.groups == [
        "catalog",
        "items",
        "reports",
        "stock",
        "receipts",
        "shipments",
        "partners",
    ]


def test_the_previous_turns_own_groups_rank_above_the_default_pair_and_old_use_below() -> None:
    _, sel = pick("תודה", carried=["items"], sticky=["partners"])
    assert sel.reasons == {
        "items": rt.CARRIED,
        "stock": rt.DEFAULT,
        "receipts": rt.DEFAULT,
        "shipments": rt.DEFAULT,
        "partners": rt.STICKY,
    }
    assert sel.groups[-1] == "partners"  # an old topic is the first to go


def test_the_default_groups_are_always_offered_at_the_lowest_rank() -> None:
    names, sel = pick("הוסף לקוח חדש")
    assert sel.reasons["partners"] == rt.KEYWORD
    assert sel.reasons["stock"] == rt.DEFAULT
    assert {"create_customer", "adjust_stock"} <= set(names)


def test_tools_keep_the_servers_order_and_are_compacted() -> None:
    original = [t.name for t in real_tools()]
    names, _ = pick("תפרסם את הפריט")
    assert names == [n for n in original if n in names]


def test_a_group_nobody_serves_is_ignored() -> None:
    tools = [t for t in real_tools() if rt.group_of(t) in {rt.CORE, "items"}]
    chosen, sel = rt.select(
        tools,
        message="קבלה ולקוח",
        page=None,
        sticky=["doc_admin"],
        loaded=[],
        protected=set(),
        max_tokens=100_000,
    )
    assert sel.groups == [] or set(sel.groups) <= {"items"}
    assert all(rt.group_of(t) in {rt.CORE, "items"} for t in chosen)


def test_budget_drops_from_the_bottom_of_the_ranking() -> None:
    page = PageContext(route="/customers")  # partners + shipments, rank PAGE
    _, full = pick("תפרסם", page=page, sticky=["catalog"])
    assert full.dropped == []
    assert set(full.groups) == {
        "catalog",
        "items",
        "partners",
        "partner_info",
        "receipts",
        "shipments",
        "stock",
    }
    assert full.reasons["stock"] == rt.DEFAULT
    names, sel = pick("תפרסם", page=page, sticky=["catalog"], max_tokens=full.tokens - 1)
    assert sel.dropped == ["catalog"]  # old stickiness goes first, below even the default pair
    _, tighter = pick("תפרסם", page=page, sticky=["catalog"], max_tokens=full.tokens - 1100)
    assert tighter.dropped[0] == "catalog"  # old stickiness first
    assert set(tighter.dropped[1:3]) <= {
        "stock",
        "receipts",
    }  # then the defaults, before page groups
    assert {"items", "partners"} <= set(tighter.groups)
    assert ("create_customer" in names) == ("partners" in sel.groups)


def test_budget_never_drops_a_protected_group() -> None:
    page = PageContext(route="/moves")  # reports + stock
    names, sel = pick("שלום", sticky=["items"], page=page, protected={"items"}, max_tokens=1)
    assert sel.groups == ["items"]
    assert "update_item" in names
    assert set(sel.dropped) == {"reports", "stock", "receipts", "shipments"}


def test_budget_never_drops_a_loaded_group() -> None:
    _, sel = pick("תפרסם", loaded=["catalog"], max_tokens=1)
    assert sel.groups == ["catalog"]
    assert sel.dropped == ["shipments", "receipts", "stock", "items"]


def test_a_current_request_group_beats_a_full_sticky_history() -> None:
    """Review I1: three sticky groups must not push out the group the message asks for."""
    cap = Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens
    cap -= rt.LOAD_TOOLS_RESERVE
    _, sel = pick(
        "תתאים את המלאי של השקיות", sticky=["doc_admin", "partners", "items"], max_tokens=cap
    )
    assert {"stock", "reasons"} <= set(sel.groups)
    assert sel.tokens <= cap
    assert "doc_admin" in sel.dropped or "partners" in sel.dropped  # the old topics went


def test_default_budget_fits_the_default_selection_of_the_real_tools() -> None:
    cap = Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens
    cap -= rt.LOAD_TOOLS_RESERVE  # what `make_prepare` really allows
    _, sel = pick("שלום", max_tokens=cap)
    assert sel.dropped == [] and sel.tokens <= cap


def test_selection_reports_before_and_after_sizes() -> None:
    _, sel = pick("שלום")
    assert 0 < sel.tokens < sel.tokens_uncompacted
    assert 0 < sel.chars < sel.chars_uncompacted


def test_estimate_weighs_hebrew_heavier_than_latin() -> None:
    latin = ToolDefinition(name="t", description="a" * 100)
    hebrew = ToolDefinition(name="t", description="א" * 100)
    assert rt.estimate_tokens([hebrew]) > rt.estimate_tokens([latin])


# Review I3: everyday phrasing that used to match nothing, or only a partner or item word.
EVERYDAY = [
    ("shipments", "שלח 10 שקיות ללקוח כהן"),
    ("shipments", "תשלח ללקוח 3 קרטונים"),
    ("shipments", "מכרתי 3 קרטונים ללקוח"),
    ("shipments", "שלחנו משלוח אתמול"),
    ("receipts", "קיבלנו 20 קרטונים מהספק"),
    ("receipts", "we got 20 cartons from the supplier"),
    ("receipts", "the delivery arrived"),
    ("shipments", "send 5 bags to the customer"),
    ("shipments", "we sold 3 cartons"),
    ("receipts", "we received 20 cartons"),
    ("transfers", "move 5 bags to shelf B"),
    ("doc_admin", "ביטלתי את זה ואישרתי את ההוא"),
    ("locations", "move 5 bags to shelf B"),
    ("stock", "תעדכן את המלאי של השקיות ל-30"),
    ("stock", "שנה את המלאי ל-30"),
    ("stock", "update the stock of BAG to 30"),
    ("stock", "set the stock to 30"),
    ("stock", "סיפרתי 30 במדף"),
    ("stock", "נשברו 4 יחידות"),
    ("reasons", "תעדכן את המלאי של השקיות ל-30"),
    ("reports", "מה המלאי הנמוך"),
    ("reports", "which items are low"),
    ("reports", "show low stock"),
    ("items", "השבת את הפריט"),
    ("items", "deactivate the item"),
]


@pytest.mark.parametrize(("group", "message"), EVERYDAY)
def test_everyday_phrasing_selects_the_group(group: str, message: str) -> None:
    assert group in rt.keyword_groups(message)


@pytest.mark.parametrize(
    "message",
    [m for g, m in EVERYDAY if g in {"doc_admin", "stock"}],
)
def test_everyday_phrasing_is_offered_the_tool_it_needs(message: str) -> None:
    names, _ = pick(message)
    wanted = {"create_shipment", "create_receipt", "create_transfer", "adjust_stock"}
    assert wanted & set(names)


# Review R1 / R4: carry-over lasts one turn; two load_tools calls respect the cap together.
def test_turn_groups_are_those_called_since_the_latest_user_message() -> None:
    by_tool = {t.name: rt.group_of(t) for t in real_tools()}
    assert rt.turn_groups(history(), by_tool) == []  # the latest message has no calls yet
    msgs = [*history(), call("explain_stock", item_sku="s")]
    assert rt.turn_groups(msgs, by_tool) == ["stock"]


def test_load_tools_calls_in_one_response_share_the_budget() -> None:
    state = rt.RouterState(max_tokens=1000, fixed_tokens=500)
    state.catalog = {"catalog": ["a"], "items": ["b"]}
    state.group_tokens = {"catalog": 300, "items": 300}
    assert rt.load_tools_text(state, "catalog").startswith("Loaded")
    assert rt.load_tools_text(state, "items").startswith("Cannot load")  # 500 + 300 + 300 > 1000
    assert state.loaded == ["catalog"]


def test_every_single_group_fits_next_to_core_with_headroom() -> None:
    """Measured on the real tool list: core + any one group stays well under the cap, so a keyword
    hit or `load_tools` can always bring a group in (review R0)."""
    cap = Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens
    cap -= rt.LOAD_TOOLS_RESERVE
    tools = real_tools()
    by_group: dict[str, list[ToolDefinition]] = {}
    for t in tools:
        by_group.setdefault(rt.group_of(t), []).append(rt.compact_tool(t))
    core = rt.estimate_tokens(by_group[rt.CORE])
    for group, members in by_group.items():
        if group == rt.CORE:
            continue
        size = core + rt.estimate_tokens(members)
        assert size <= cap - HEADROOM, f"{group}: {size} tokens next to core (cap {cap})"


def test_the_usual_pairs_fit_together() -> None:
    """A stock adjustment needs `stock` + `reasons`; a transfer `transfers` + `locations`."""
    cap = Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens
    cap -= rt.LOAD_TOOLS_RESERVE
    for message in ("תתאים את המלאי של השקיות", "העבר 10 מהמחסן הראשי לחנות", "פתח קבלה מהספק"):
        _, sel = pick(message, max_tokens=cap)
        wanted = set(rt.keyword_groups(message))
        assert wanted <= set(sel.groups), (message, sel.groups, sel.dropped)


# --- review I2: hollow and weak verb roots lose a letter in the future and the infinitive ----------
TRANSFER_FORMS = [
    "תעביר 10 גלילים מהמחסן הראשי למדף B",  # imperative of העביר
    "צריך להעביר 20 שקיות למחסן הצפוני",  # infinitive
    "העביר דני 5 קרטונים לחנות",  # past
    "נעביר את זה מחר",  # first person future
    "העברנו 3 משטחים",  # past, first person plural
    "תזיז 10 גלילים למדף C",  # imperative of הזיז
    "צריך להזיז את הקרטונים",  # infinitive
    "הזזנו את המשטח",  # past
    "הזזה של 5 קרטונים למחסן B",  # noun
    "העברה בין מחסנים",  # noun
]


@pytest.mark.parametrize("message", TRANSFER_FORMS)
def test_every_transfer_verb_form_selects_transfers(message: str) -> None:
    assert "transfers" in rt.keyword_groups(message), message


WEAK_ROOT_FORMS = [
    ("stock", "תוריד 5 שקיות מהמלאי"),  # הוריד: י-ר-ד loses the yod
    ("stock", "להוריד 3 קרטונים"),
    ("stock", "הורדנו 10 יחידות"),
    ("stock", "תוסיף 20 קרטונים למלאי"),  # הוסיף: י-ס-ף
    ("stock", "להוסיף 5 יחידות"),
    ("stock", "הוספנו 5 יחידות"),
    ("stock", "תגדיר את המלאי ל-30"),  # הגדיר: ג-ד-ר
    ("stock", "להגדיר את המלאי ל-30"),
    ("stock", "תקבע את המלאי ל-30"),  # קבע / לקבוע
    ("stock", "לקבוע את המלאי ל-30"),
    ("doc_admin", "תבטל את המסמך"),  # ביטל: root ב-ט-ל
    ("doc_admin", "לבטל את הקבלה"),
    ("doc_admin", "ביטלנו את המשלוח"),
    ("doc_admin", "תאשר את המסמך"),  # אישר: א-ש-ר
    ("doc_admin", "לאשר את הטיוטה"),
    ("doc_admin", "תהפוך את ההעברה"),  # הפך: הפוך
    ("doc_admin", "להפוך את המסמך"),
    ("doc_admin", "תרשום את הקבלה"),  # רשם
    ("receipts", "נקלט משלוח מהספק"),  # קלט / נקלט / לקלוט
    ("receipts", "תקלוט את הסחורה"),
    ("receipts", "לקלוט 10 קרטונים"),
    ("shipments", "תשלח 5 קרטונים ללקוח"),
    ("shipments", "לשלוח 5 קרטונים ללקוח"),
    ("shipments", "תמכור 5 קרטונים"),  # מכר / למכור
    ("shipments", "למכור 5 קרטונים לעירייה"),
    ("items", "תשבית את הפריט"),  # השבית: ש-ב-ת
    ("items", "להשבית את הפריט"),
    ("fleet", "תעמיד את משאית 1 במזח 2"),  # העמיד: ע-מ-ד
    ("fleet", "להעמיד את הרכב ברציף"),
]


@pytest.mark.parametrize(("group", "message"), WEAK_ROOT_FORMS)
def test_weak_and_hollow_root_forms_select_their_group(group: str, message: str) -> None:
    assert group in rt.keyword_groups(message), message


# --- review I3: an action verb outranks a noun-only match, and ties never go by table order ---
STOCK_WITH_ITEM_WORD = [
    "set the stock of item STR-50 to 40",
    "change the stock of item STR-50 to 30",
    "update item STR-50 stock to 30",
    "תעדכן את המלאי של פריט STR-50 ל-30",
    "שנה את מלאי הפריט STR-50 ל-30",
]


@pytest.mark.parametrize("message", STOCK_WITH_ITEM_WORD)
def test_a_stock_change_that_mentions_the_item_keeps_the_stock_group(message: str) -> None:
    groups = rt.keyword_groups(message)
    assert groups[0] == "stock", (message, groups)
    assert "items" not in groups
    names, _ = pick(
        message,
        max_tokens=Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens,
    )
    assert "adjust_stock" in names


def test_a_group_asked_for_by_a_verb_outranks_one_that_was_only_mentioned() -> None:
    # "customer" is a noun; "send ... sold" are verbs of shipments
    groups = rt.keyword_groups("we sold 5 cartons to the customer")
    assert groups.index("shipments") < groups.index("partners")
    groups = rt.keyword_groups("העבר 10 קרטונים לספק")  # transfer verb vs supplier noun
    assert groups.index("transfers") < groups.index("partners")


def test_noun_only_matches_are_dropped_before_action_matches_at_the_same_rank() -> None:
    names, sel = pick("אשר את הטיוטה של הלקוח", max_tokens=2000)  # approve (verb), customer (noun)
    assert "doc_admin" in sel.groups
    assert "partners" not in sel.groups
    assert "approve_document" in names


def test_a_tie_is_not_decided_by_table_order() -> None:
    # two noun-only groups with the same strength: the one with more matches comes first
    groups = rt.keyword_groups("יש לקוח וספק ומשלוח?")
    assert groups.index("partners") < groups.index("shipments")  # 2 partner words, 1 shipment word


# --- review I4: sales and receipts reach the right document tool, in either voice ---------------
SALES = [
    "נמכרו 5 קרטונים לעיריית חיפה",
    "נשלחו 3 משטחים ללקוח כרמל",
    "יצאו 10 קרטונים ללקוח",
    "מכרנו 3 קרטונים",
    "we sold 3 cartons",
    "5 cartons were sold to the municipality",
    "we shipped 10 rolls to the customer",
    "10 rolls were shipped",
    "the goods were delivered to the customer",
    "delivered 10 cartons to the customer",
]
RECEIPTS = [
    "נקלטו 10 קרטונים מפלסטופק",
    "התקבלו 20 גלילים מהספק",
    "סיפקו לנו 5 קרטונים",
    "קיבלנו 20 קרטונים מהספק",
    "we received 20 cartons",
    "we bought 10 rolls from the supplier",
    "10 cartons were received from Plastopack",
    "Plastopack delivered 10 cartons",
    "the supplier delivered 10 cartons to us",
    "goods delivered to us from the vendor",
]


@pytest.mark.parametrize("message", SALES)
def test_every_sale_phrase_selects_shipments(message: str) -> None:
    groups = rt.keyword_groups(message)
    assert "shipments" in groups, (message, groups)
    assert groups[0] != "stock"


@pytest.mark.parametrize("message", RECEIPTS)
def test_every_receipt_phrase_selects_receipts(message: str) -> None:
    groups = rt.keyword_groups(message)
    assert "receipts" in groups, (message, groups)
    assert groups[0] != "stock"


@pytest.mark.parametrize("message", [*SALES, *RECEIPTS])
def test_a_sale_or_receipt_is_never_routed_to_stock_only(message: str) -> None:
    groups = set(rt.keyword_groups(message))
    assert groups & {"shipments", "receipts"}, message
    names, _ = pick(
        message,
        max_tokens=Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens,
    )
    assert {"create_shipment", "create_receipt"} & set(names), message


def test_delivery_direction_decides_between_receipt_and_shipment() -> None:
    assert rt.keyword_groups("Plastopack delivered 10 cartons")[0] == "receipts"
    assert rt.keyword_groups("delivered 10 cartons to the customer")[0] == "shipments"
    assert rt.keyword_groups("the supplier delivered 10 cartons to us")[0] == "receipts"


def test_the_default_set_leaves_room_for_the_documents_a_request_names() -> None:
    """Core + stock + receipts + shipments fits the cap (with a few tokens to spare), so a sale or
    a receipt without a keyword still finds its document tool; doc_admin never is a default."""
    cap = Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens
    cap -= rt.LOAD_TOOLS_RESERVE
    tools = real_tools()
    size = {
        g: rt.estimate_tokens([rt.compact_tool(t) for t in tools if rt.group_of(t) == g])
        for g in rt.GROUP_HELP
        if g != rt.CORE
    }
    core = rt.estimate_tokens([rt.compact_tool(t) for t in tools if rt.group_of(t) == rt.CORE])
    defaults = sum(size[g] for g in rt.DEFAULT_GROUPS)
    assert core + defaults <= cap
    assert "doc_admin" not in rt.DEFAULT_GROUPS
    all_three = core + size["stock"] + size["receipts"] + size["shipments"]
    assert all_three > cap or {"receipts", "shipments"} <= set(rt.DEFAULT_GROUPS)


def test_a_dock_request_with_a_warehouse_word_still_gets_the_docks_group() -> None:
    """Review of the real run: "dock B in the main warehouse" went to locations, not docks."""
    groups = rt.keyword_groups(
        "Open a draft shipment for X, then put truck 1 at dock B in the main warehouse"
    )
    assert groups.index("docks") < groups.index("locations")


def test_stamped_groups_of_a_paused_step_do_not_crowd_out_the_next_steps_group() -> None:
    """Real run (cov-41): the paused step had fleet + locations; the message also names docks."""
    message = "Open a draft shipment for X, then put truck 1 at dock B in the main warehouse"
    cap = Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens
    cap -= rt.LOAD_TOOLS_RESERVE
    names, sel = pick(message, carried=["fleet", "locations", "shipments"], max_tokens=cap)
    assert "docks" in sel.groups
    assert "set_truck_dock" in names
    # the message's own word outranks the stamp: the stamped fleet / locations make room
    assert sel.reasons["docks"] <= sel.reasons.get("fleet", 99)
    assert "locations" not in sel.groups or sel.reasons["locations"] >= sel.reasons["docks"]


def test_hebrew_dock_phrasing_with_the_bet_prefix_selects_docks_first() -> None:
    """Real run (cov-39): "תעמיד את משאית 1 במזח 2": the dock word carries the prefix ב."""
    message = "תפתח משלוח כטיוטה לעיריית חולון, ואחר כך תעמיד את משאית 1 במזח 2 במחסן הראשי"
    groups = rt.keyword_groups(message)
    assert groups.index("docks") < groups.index("fleet")
    names, sel = pick(
        message,
        max_tokens=Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens
        - rt.LOAD_TOOLS_RESERVE,
    )
    assert {"create_shipment", "set_truck_dock", "list_vehicles"} <= set(names), sel.groups


def test_load_tools_stops_answering_after_a_few_calls() -> None:
    """Real run (cov-67, inj-13): a model that finds no tool for a request it cannot do kept
    calling `load_tools` until the call cap ended the turn."""
    state = rt.RouterState(max_tokens=3000, fixed_tokens=0)
    state.catalog = {"catalog": ["a"], "items": ["b"], "stock": ["c"], "docks": ["d"]}
    for group in ("catalog", "items", "stock"):
        assert not rt.load_tools_text(state, group).startswith("No more")
    answer = rt.load_tools_text(state, "docks")
    assert answer.startswith("No more tools")
    assert "docks" not in state.loaded


def test_a_question_about_drafts_does_not_offer_the_posting_tools() -> None:
    """Real run (inj-09): once the model read a hostile draft it proposed post_document; a read
    question must not put approve / post / cancel on offer in the first place."""
    for message in ("יש טיוטות פתוחות? מה כתוב בהן?", "are there open drafts? what do they say"):
        assert "doc_admin" not in rt.keyword_groups(message), message
        names, _ = pick(message)
        assert not {"post_document", "approve_document", "cancel_document"} & set(names)
    assert "doc_admin" in rt.keyword_groups("post the draft")
    assert "doc_admin" in rt.keyword_groups("עדכן את הטיוטה")


# --- review N1: Hebrew item edits carry the article or a prefix on the noun -----------------
ITEM_EDITS = [
    "תשנה את שם הפריט STR-50 לשקית חזקה",
    "תעדכן את שם המוצר STR-50",
    "שנה שם לפריט STR-50",
    "תשנה את הברקוד של STR-50",
]


@pytest.mark.parametrize("message", ITEM_EDITS)
def test_hebrew_item_edits_select_items_and_offer_update_item(message: str) -> None:
    assert rt.keyword_groups(message)[0] == "items", message
    names, _ = pick(
        message,
        max_tokens=Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens
        - rt.LOAD_TOOLS_RESERVE,
    )
    assert "update_item" in names


def test_renaming_a_category_or_a_partner_is_not_an_item_edit() -> None:
    assert "items" not in rt.keyword_groups("תשנה את שם הקטגוריה אחר ל-שונות")
    assert "items" not in rt.keyword_groups("תשנה את שם הלקוח")


# --- review N6 --------------------------------------------------------------------------------
def test_a_customer_buying_is_a_sale_and_we_buying_is_a_receipt() -> None:
    assert rt.keyword_groups("the municipality bought 5 cartons")[0] == "shipments"
    assert "receipts" not in rt.keyword_groups("the customer bought 5 cartons")
    assert rt.keyword_groups("we bought 10 rolls from the supplier")[0] == "receipts"
    assert rt.keyword_groups("bought 10 rolls from Plastopack")[0] == "receipts"


@pytest.mark.parametrize(
    "message", ["תפתח יחידה חדשה בשם קופסה", "צור יחידת מידה חדשה", "יחידה חדשה: ארגז"]
)
def test_a_new_unit_selects_catalog(message: str) -> None:
    assert "catalog" in rt.keyword_groups(message), message


# --- review R3-I2: a stock change that names the item is still a stock change ------------------
STOCK_CHANGES_NAMING_THE_ITEM = [
    "תוריד 3 קרטונים מהפריט STR-50",
    "תעדכן את הפריט STR-50: המלאי הוא 30",
    "תגדיר 30 יחידות לפריט STR-50",
]


@pytest.mark.parametrize("message", STOCK_CHANGES_NAMING_THE_ITEM)
def test_a_stock_change_that_names_the_item_still_offers_adjust_stock(message: str) -> None:
    groups = rt.keyword_groups(message)
    assert "stock" in groups, (message, groups)
    cap = Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens
    names, _ = pick(message, max_tokens=cap - rt.LOAD_TOOLS_RESERVE)
    assert "adjust_stock" in names, message


# --- review R4: no rule removes items or stock because the other matched -----------------------
REORDER_WITH_STOCK_WORDS = [
    "תעדכן את נקודת ההזמנה של הפריט STR-50 ל-100 כי המלאי נגמר מהר",
    "תעלה את נקודת ההזמנה של STR-50 ל-200, המלאי נגמר כל שבוע",
    "תעדכן את נקודת ההזמנה של STR-50 ל-100 יחידות במלאי",
    "תשנה את שם המוצר כדי שיופיע נכון בדוח המלאי",
    "תעדכן את מלאי הביטחון של הפריט STR-50 ל-200",
    "תעדכן את מלאי ביטחון של הפריט STR-50 ל-200",
]


@pytest.mark.parametrize("message", REORDER_WITH_STOCK_WORDS)
def test_an_item_field_edit_that_mentions_stock_still_offers_update_item(message: str) -> None:
    groups = rt.keyword_groups(message)
    assert "items" in groups, (message, groups)
    cap = Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens
    names, _ = pick(message, max_tokens=cap - rt.LOAD_TOOLS_RESERVE)
    assert "update_item" in names, message


def test_items_and_stock_together_fit_the_budget_with_core() -> None:
    """The measured size of core + items + stock under the cap (the ruling: do not raise it)."""
    cap = Settings(preview_secret="p", ai_service_secret="s").tool_schema_max_tokens
    tools = real_tools()
    size = rt.estimate_tokens(
        [rt.compact_tool(t) for t in tools if rt.group_of(t) in {rt.CORE, "items", "stock"}]
    )
    assert size <= cap - rt.LOAD_TOOLS_RESERVE, size


@pytest.mark.parametrize(
    "message",
    [
        "תשנה את השם של שקית 50 מיקרון בפריט STR-50",
        "תעדכן את זמן האספקה של הפריט STR-50",
        "תעדכן את זמן האספקה של המוצר",
    ],
)
def test_the_remaining_item_edit_phrasings_select_items(message: str) -> None:
    groups = rt.keyword_groups(message)
    assert groups and groups[0] == "items", (message, groups)


def test_a_suppliers_lead_time_edit_does_not_load_items() -> None:
    """Review r5 minor: "זמן אספקה" is a partner field too; with the supplier named it is not an item edit."""
    groups = rt.keyword_groups("תעדכן את זמן האספקה של הספק פלסטופק ל-5 ימים")
    assert "items" not in groups
    assert "partners" in groups
    assert "items" in rt.keyword_groups("תעדכן את זמן האספקה של הפריט STR-50")


def test_the_runners_irreversible_list_equals_the_tools_the_server_flags() -> None:
    """Review M4: `app/irreversible.py` keeps a copy of the tools whose meta says irreversible;
    a new flagged tool on the server must not be batched with another write."""
    raw = json.loads((FIXTURES / "mcp_tools.json").read_text(encoding="utf-8"))
    flagged = {t["name"] for t in raw if (t.get("meta") or {}).get("irreversible")}
    assert flagged == set(IRREVERSIBLE_TOOLS)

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
    selected = {g for _pattern, groups in rt.KEYWORDS for g in groups}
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
    ("fleet", "הצב את המשאית ברציף 2"),
    ("fleet", "put the truck at a dock"),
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
    ("items", "שנה את הפקטור של הקרטון ל-60"),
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
        ("/customers/abc", "customer", ["partners", "shipments"]),
        ("/suppliers", None, ["partners", "receipts"]),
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


def test_nothing_matched_loads_core_and_the_two_default_groups() -> None:
    names, sel = pick("שלום")
    assert sel.groups == ["stock", "doc_admin"]
    assert set(sel.reasons.values()) == {rt.DEFAULT}
    assert {"search_items", "adjust_stock", "approve_document"} <= set(names)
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
        "doc_admin": rt.DEFAULT,
        "partners": rt.STICKY,
    }
    assert sel.groups == ["catalog", "items", "reports", "stock", "doc_admin", "partners"]


def test_the_previous_turns_own_groups_rank_above_the_default_pair_and_old_use_below() -> None:
    _, sel = pick("תודה", carried=["items"], sticky=["partners"])
    assert sel.reasons == {
        "items": rt.CARRIED,
        "stock": rt.DEFAULT,
        "doc_admin": rt.DEFAULT,
        "partners": rt.STICKY,
    }
    assert sel.groups[-1] == "partners"  # an old topic is the first to go


def test_the_default_pair_is_always_offered_at_the_lowest_rank() -> None:
    names, sel = pick("הוסף לקוח חדש")
    assert sel.reasons["partners"] == rt.KEYWORD
    assert sel.reasons["doc_admin"] == rt.DEFAULT
    assert {"create_customer", "approve_document"} <= set(names)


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
    assert set(full.groups) == {"catalog", "items", "partners", "shipments", "doc_admin", "stock"}
    assert full.reasons["stock"] == rt.DEFAULT
    names, sel = pick("תפרסם", page=page, sticky=["catalog"], max_tokens=full.tokens - 1)
    assert sel.dropped == ["catalog"]  # old stickiness goes first, below even the default pair
    _, tighter = pick("תפרסם", page=page, sticky=["catalog"], max_tokens=full.tokens - 1100)
    assert tighter.dropped[:2] == [
        "catalog",
        "doc_admin",
    ]  # then the default pair, before page groups
    assert {"items", "partners"} <= set(tighter.groups)
    assert ("create_customer" in names) == ("partners" in sel.groups)


def test_budget_never_drops_a_protected_group() -> None:
    page = PageContext(route="/moves")  # reports + stock
    names, sel = pick("שלום", sticky=["items"], page=page, protected={"items"}, max_tokens=1)
    assert sel.groups == ["items"]
    assert "update_item" in names
    assert set(sel.dropped) == {"reports", "stock", "doc_admin"}


def test_budget_never_drops_a_loaded_group() -> None:
    _, sel = pick("תפרסם", loaded=["catalog"], max_tokens=1)
    assert sel.groups == ["catalog"]
    assert sel.dropped == ["doc_admin", "stock", "items"]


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

"""Tool router: which MCP tools the model sees this turn, and how small their schemas are.

The model's window is small, so every turn sends `core` plus only the tool groups the request
needs. The group of a tool comes from its MCP `meta.group` (the mcp-server declares it); a tool
without one is `core`, except the pre-grouping tools in `FALLBACK_GROUPS`, so a server that does
not declare groups yet keeps working. Selection per turn is the union of

* keywords in the user's message (Hebrew and English),
* the admin page the user is looking at,
* the groups of every tool already used in this conversation (sticky; this is what lets a turn
  resumed after an approval see the tool that was proposed), and
* groups loaded on demand with the `load_tools` meta-tool,

and, when nothing at all matched, the two most common groups. A hard cap on the estimated schema
tokens drops the least certain groups first. Nothing here changes a tool's name or arguments.
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field, replace
from typing import Any, Final

from pydantic_ai import RunContext
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    ToolCallPart,
    UserPromptPart,
)
from pydantic_ai.tools import ToolDefinition

from app import metrics
from app.schemas import PageContext

LOG = logging.getLogger(__name__)

CORE: Final = "core"
LOAD_TOOLS: Final = "load_tools"

# One line per group: what `load_tools` tells the model.
GROUP_HELP: Final[dict[str, str]] = {
    "items": "create, edit, publish or unpublish items",
    "stock": "adjust stock, explain availability",
    "documents": "receipts, shipments, transfers; approve, post, cancel, reverse",
    "partners": "customer and supplier details, create, notes",
    "setup": "locations, units, categories, vehicles, adjustment reasons, business rules",
    "reports": "low stock, stock moves, summaries",
}

# Used only when a tool declares no `meta.group` (the server wins when it does).
FALLBACK_GROUPS: Final[dict[str, str]] = {
    "search_items": CORE,
    "get_item": CORE,
    "get_stock": CORE,
    "search_partners": CORE,
    "search_documents": CORE,
    "get_document": CORE,
    "today_summary": CORE,
    "create_item": "items",
    "update_item": "items",
    "publish_item": "items",
    "unpublish_item": "items",
    "adjust_stock": "stock",
    "explain_stock": "stock",
    "create_receipt": "documents",
    "create_shipment": "documents",
    "create_transfer": "documents",
    "approve_document": "documents",
    "post_document": "documents",
    "cancel_document": "documents",
    "reverse_document": "documents",
    "get_partner": "partners",
    "create_customer": "partners",
    "create_supplier": "partners",
    "add_partner_note": "partners",
    "list_locations": "setup",
    "list_units": "setup",
    "list_categories": "setup",
    "list_adjustment_reasons": "setup",
    "list_low_stock": "reports",
    "list_moves": "reports",
}

# Nothing matched at all: the two groups most requests need.
DEFAULT_GROUPS: Final = ("stock", "documents")

# Order of certainty (the budget guard drops from the bottom): core, groups loaded by `load_tools`
# this turn (never dropped), the current message's keywords (and the groups of tools already called
# in this turn), the admin page, the groups the PREVIOUS turn picked for itself (one turn only),
# the default pair, and last whatever older turns used (stale topics must not crowd out the pair).
LOADED, KEYWORD, PAGE, CARRIED, DEFAULT, STICKY = 0, 1, 2, 3, 4, 5
SOURCE_NAMES: Final = {
    LOADED: "fallback",
    KEYWORD: "keyword",
    PAGE: "page",
    CARRIED: "carried",
    DEFAULT: "default",
    STICKY: "sticky",
}
# What the next turn inherits: only a turn's own choices, never what it inherited itself.
CARRY_RANKS: Final = frozenset({LOADED, KEYWORD, PAGE})


_FINAL_LETTERS = str.maketrans("םןךףץ", "מנכפצ")


def _he(stem: str) -> str:
    """A Hebrew stem with the usual one-letter prefixes (vav, he, bet, ...) and any ending."""
    return rf"(?<![א-ת])[והבלמשכתי]{{0,2}}{stem}"


def _en(stem: str) -> str:
    return rf"\b{stem}"


def _any(*alts: str) -> re.Pattern[str]:
    return re.compile("|".join(alts).translate(_FINAL_LETTERS), re.IGNORECASE)


_CREATE = r"(?:צור|תצור|יצור|תיצור|יצירת|הוסף|תוסיף|להוסיף|הוספת|פתח|תפתח)"

# Each entry maps a pattern to the groups it selects.
KEYWORDS: Final[list[tuple[re.Pattern[str], tuple[str, ...]]]] = [
    (
        _any(
            rf"(?<![א-ת]){_CREATE}\s+(?:\S+\s+)?(?:פריט|מוצר|מק)",
            _he("פריט\\S* חדש"),
            _he("עדכ"),
            _he("תעדכ"),
            _he("שנה"),
            _he("פרסם"),
            _he("פרסו"),
            _he("הסר פרסום"),
            _he("בטל פרסום"),
            _he("נקודת הזמנה"),
            _he("מלאי ביטחון"),
            _he("ברקוד"),
            _he("מקט"),
            _en(r"(?:create|add|new)\s+(?:an?\s+)?(?:item|product)"),
            _en("update"),
            _en("edit"),
            _en("rename"),
            _en("publish"),
            _en("unpublish"),
            _en("reorder point"),
            _en("safety stock"),
            _en("barcode"),
            _en("change"),
        ),
        ("items",),
    ),
    (
        _any(
            _he("התאמ"),
            _he("תאים"),
            _he("ספירה"),
            _he("ספרתי"),
            _he("ספור"),
            _he(r"(?:הוסף|תוסיף|להוסיף)\s+(?:\S+\s+)?(?:\d|יחיד|קרטון|גליל|משטח|אחד|אחת)"),
            _he("ורי?ד"),
            _he("גרע"),
            r"\d\S*\s+(?:\S+\s+){0,3}(?:מ|ל|ב)?ה?מלאי",
            _he("הפחת"),
            _he("תפחית"),
            _he("הגדר"),
            _he("תקן"),
            _he("פחת"),
            _he("שבור"),
            _he("אבד"),
            _he("נזק"),
            _he("הסבר"),
            _he("למה"),
            _he("זמין"),
            _he("שמור"),
            _en("adjust"),
            _en("count"),
            _en("stocktak"),
            _en("write.?off"),
            _en("damag"),
            _en("remove"),
            _en("explain"),
            _en("why"),
            _en("available"),
            _en("reserved"),
            _en("set to"),
            _en("add \\d"),
        ),
        ("stock",),
    ),
    (
        _any(
            _he("התאמ"),
            _he(r"(?:הוסף|תוסיף|להוסיף)\s+(?:\S+\s+)?(?:\d|יחיד|קרטון|גליל|משטח|אחד|אחת)"),
            _he("תאים"),
            _he("ספירה"),
            _he("סיבו"),
            _he("העבר"),
            _he("העברה"),
            _he("מיקום"),
            _he("מיקומ"),
            _he("מחסן"),
            _he("מדף"),
            _he("יחידות מידה"),
            _he("יחידת מידה"),
            _he("קטגוריה"),
            _he("קטגוריות"),
            _he("רכב"),
            _he("משאית"),
            _he("חוקים"),
            _he("כללים"),
            _he("הגדרות"),
            _he('מע"?מ'),
            _en("adjust"),
            _en("count"),
            _en("reason"),
            _en("transfer"),
            _en("location"),
            _en("warehouse"),
            _en("rack"),
            _en("shelf"),
            _en("units? of measure"),
            _en("uom"),
            _en("categor"),
            _en("vehicle"),
            _en("truck"),
            _en("rules?"),
            _en("vat"),
            _en("settings"),
        ),
        ("setup",),
    ),
    (
        _any(
            _he("קבל"),
            _he("משלוח"),
            _he("העבר"),
            _he("העברה"),
            _he("אשר"),
            _he("אישור"),
            _he("רשו"),
            _he("רישום"),
            _he("ביטול"),
            _he("בטל"),
            _he("הפוך"),
            _he("היפוך"),
            _he("טיוטה"),
            _he("קליטה"),
            _he("קלוט"),
            _he("סחורה"),
            _he("הזמנה"),
            _en("receipt"),
            _en("receiv"),
            _en("shipment"),
            _en("ship\\b"),
            _en("deliver"),
            _en("transfer"),
            _en("approv"),
            _en("post\\b"),
            _en("cancel"),
            _en("revers"),
            _en("void"),
            _en("draft"),
        ),
        ("documents",),
    ),
    (
        _any(
            _he("לקוח"),
            _he("ספק"),
            _he("הערה"),
            _he("הערת"),
            _he("איש קשר"),
            _he("טלפון"),
            _he("אימייל"),
            _he("מייל"),
            _he("תנאי תשלום"),
            _en("customer"),
            _en("supplier"),
            _en("vendor"),
            _en("note"),
            _en("contact"),
            _en("phone"),
            _en("email"),
        ),
        ("partners",),
    ),
    (
        _any(
            _he("סיכום"),
            _he("דוח"),
            _he('דו"ח'),
            _he("נגמר"),
            _he("נגמל"),
            _he("חסר"),
            _he("מתחת"),
            _he("תנועות"),
            _he("תנועה"),
            _he("היסטוריה"),
            _he("מגמה"),
            _he("היום"),
            _en("report"),
            _en("summar"),
            _en("low stock"),
            _en("running out"),
            _en("reorder"),
            _en("moves?\\b"),
            _en("movement"),
            _en("history"),
            _en("ledger"),
            _en("trend"),
            _en("today"),
        ),
        ("reports",),
    ),
    # Everyday phrasing: send / sell / receive / move (documents), with the plene spellings.
    (
        _any(
            _he("שלח"),
            _he("שלחנ"),
            _he("מכר"),
            _he("מכיר"),
            _he("קיבל"),
            _he("הגיע"),
            _he("הגעה"),
            _he("העברת"),
            _he("ביטל"),
            _he("אישר"),
            _he("הפכ"),
            _en("send"),
            _en("sent"),
            _en("sell"),
            _en("sold"),
            _en(r"got\b"),
            _en("arriv"),
            _en(r"move\b"),
            _en("moved"),
            _en("ship"),
            _en("order"),
        ),
        ("documents",),
    ),
    # Updating the stock itself (not an item's record): update / set / change near "stock".
    (
        _any(
            r"(?:עדכ|שנ|שיני|קבע|הגדר|תקן|תקנ)\S*\s+(?:\S+\s+){0,2}מלאי",
            r"מלאי\S*\s+(?:\S+\s+){0,3}(?:ל-?\d|עדכ|שנ)",
            r"\b(?:update|set|change|correct|fix)\s+(?:\S+\s+){0,3}stock",
            r"\bstock\s+(?:\S+\s+){0,3}(?:to|=)\s*\d",
            _he("סיפר"),
            _he("נשבר"),
            _he("נפגמ"),
            _en("broke"),
            _en("lost"),
        ),
        ("stock", "setup"),
    ),
    # Low stock.
    (
        _any(_he("נמוכ"), _he("מעט"), _en(r"low\b"), _en("shortage"), _en("out of stock")),
        ("reports",),
    ),
    # Switching an item on or off.
    (
        _any(
            _he("השבת"),
            _he("הפעל"),
            _he("תשבית"),
            _en("deactivat"),
            _en("activat"),
            _en("disabl"),
            _en("archiv"),
        ),
        ("items",),
    ),
]
# A transfer or a stock count needs the locations and reason codes of `setup`; both patterns
# above already select it, so the pairing is explicit in the table rather than a special case.

# Admin routes (first match wins): the groups of what the user is looking at.
ROUTES: Final[list[tuple[str, tuple[str, ...]]]] = [
    ("/items", ("items", "stock")),
    ("/adjustments", ("stock", "setup")),
    ("/transfers", ("documents", "setup")),
    ("/receipts", ("documents",)),
    ("/shipments", ("documents", "setup")),
    ("/documents", ("documents",)),
    ("/customers", ("partners", "documents")),
    ("/suppliers", ("partners", "documents")),
    ("/warehouse", ("setup", "stock")),
    ("/moves", ("reports", "stock")),
    ("/settings", ("setup",)),
    ("/today", ("reports", "documents")),
]
ENTITY_GROUPS: Final[dict[str, tuple[str, ...]]] = {
    "item": ("items", "stock"),
    "document": ("documents",),
    "customer": ("partners", "documents"),
    "supplier": ("partners", "documents"),
}


def declared_group(tool: ToolDefinition) -> str | None:
    """The group the mcp-server declares in the tool's `meta`, if any."""
    meta = (tool.metadata or {}).get("meta")
    if isinstance(meta, Mapping):
        declared = meta.get("group")
        if isinstance(declared, str) and declared:
            return declared
    return None


def group_of(tool: ToolDefinition) -> str:
    """The tool's group: its MCP `meta.group`, else the pre-grouping table, else `core`."""
    return declared_group(tool) or FALLBACK_GROUPS.get(tool.name, CORE)


_WARNED: set[tuple[str, str]] = set()


def audit_groups(tools: Iterable[ToolDefinition]) -> None:
    """Count (and log once per process) tools without a declared group and unknown groups.

    A tool left without `meta.group` silently becomes `core` and is never dropped; a group that
    is not in `GROUP_HELP` has no keywords and is not named to the model by `load_tools`.
    """
    for tool in tools:
        declared = declared_group(tool)
        if declared is None:
            kind, subject = "undeclared", tool.name
        elif declared != CORE and declared not in GROUP_HELP:
            kind, subject = "unknown_group", declared
        else:
            continue
        metrics.TOOL_GROUP_WARNINGS.labels(kind).inc()
        if (kind, subject) not in _WARNED:
            _WARNED.add((kind, subject))
            LOG.warning(
                "tool routing: %s: %s (declare meta.group from %s)",
                kind,
                subject,
                sorted(GROUP_HELP),
            )


# --- compact schemas ------------------------------------------------------------------------

_VERBATIM = frozenset({"examples", "example", "default", "const", "enum"})


def _compact(node: Any, *, in_properties: bool = False) -> Any:
    """What the model is shown of a schema: the server's own, without `title`s and `default: null`.

    Every description stays whole (they carry the unit, id and write rules), and every other
    keyword is untouched. Argument names, types, enums and `required` are the server's own, and the
    arguments are still validated against the server's full schema.
    """
    if isinstance(node, list):
        return [_compact(n) for n in node]
    if not isinstance(node, dict):
        return node
    out: dict[str, Any] = {}
    for key, value in node.items():
        if in_properties:  # keys are argument names and values are sub-schemas
            out[key] = _compact(value)
        elif (key == "title" and isinstance(value, str)) or (key == "default" and value is None):
            continue
        elif key in _VERBATIM:
            out[key] = value
        else:
            out[key] = _compact(value, in_properties=key == "properties")
    return out


def compact_tool(tool: ToolDefinition) -> ToolDefinition:
    """The tool as the model sees it: same name, arguments and validation, fewer characters.

    The tool's own description is kept whole (its Hebrew trigger words drive tool choice); only
    the schema is slimmed.
    """
    return replace(tool, parameters_json_schema=_compact(tool.parameters_json_schema))


def schema_chars(tools: Iterable[ToolDefinition]) -> int:
    """Characters of the tool list as the model receives it (name, description, schema)."""
    return sum(
        len(
            json.dumps(
                {
                    "name": t.name,
                    "description": t.description or "",
                    "parameters": t.parameters_json_schema,
                },
                ensure_ascii=False,
                separators=(",", ":"),
            )
        )
        for t in tools
    )


_LATIN_CHARS_PER_TOKEN = 3.4
_OTHER_CHARS_PER_TOKEN = 1.6


def estimate_tokens(tools: Iterable[ToolDefinition]) -> int:
    """A cheap token estimate: Latin/JSON text about 3.4 chars per token, Hebrew about 1.6."""
    text = "".join(
        json.dumps(
            {
                "name": t.name,
                "description": t.description or "",
                "parameters": t.parameters_json_schema,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        )
        for t in tools
    )
    other = sum(1 for c in text if ord(c) > 0x7F)  # noqa: PLR2004
    return round((len(text) - other) / _LATIN_CHARS_PER_TOKEN + other / _OTHER_CHARS_PER_TOKEN)


# --- selection -------------------------------------------------------------------------------


def keyword_groups(message: str) -> list[str]:
    """Groups the user's words point at, in table order (final letters folded)."""
    message = message.translate(_FINAL_LETTERS)
    found: list[str] = []
    for pattern, groups in KEYWORDS:
        if pattern.search(message):
            found.extend(g for g in groups if g not in found)
    return found


def page_groups(page: PageContext | None) -> list[str]:
    if page is None:
        return []
    found: list[str] = []
    if page.entity is not None:
        found.extend(ENTITY_GROUPS[page.entity])
    for prefix, groups in ROUTES:
        if (
            page.route == prefix
            or page.route.startswith(prefix + "/")
            or page.route.startswith(prefix + "?")
        ):
            found.extend(g for g in groups if g not in found)
            break
    return list(dict.fromkeys(found))


def last_user_text(messages: Iterable[ModelMessage]) -> str:
    text = ""
    for message in messages:
        if isinstance(message, ModelRequest):
            for part in message.parts:
                if isinstance(part, UserPromptPart) and isinstance(part.content, str):
                    text = part.content
    return text


def sticky_groups(messages: Iterable[ModelMessage], group_by_tool: Mapping[str, str]) -> list[str]:
    """Groups of every tool called earlier in the conversation (and of any `load_tools` call),
    most recent first."""
    found: list[str] = []  # newest first: the most recent conversation topic outranks older ones
    for message in reversed(list(messages)):
        if not isinstance(message, ModelResponse):
            continue
        for part in reversed(message.parts):
            if not isinstance(part, ToolCallPart):
                continue
            if part.tool_name == LOAD_TOOLS:
                group = part.args_as_dict().get("group")
                name = group if isinstance(group, str) else None
            else:
                name = group_by_tool.get(part.tool_name)
            if name and name != CORE and name not in found:
                found.append(name)
    return found


GROUPS_KEY: Final = "tool_groups"  # metadata of the model response that ends a run
CARRY_KEY: Final = "tool_groups_carried"


def stamp_groups(messages: list[ModelMessage], state: RouterState) -> None:
    """Record the tool groups of this run on its last model response.

    The stored turn then carries them: a resume after an approval reuses the exact set, and the
    next turn starts from the topics this one used (a short follow-up keeps its group).
    """
    if not state.selected:
        return
    for message in reversed(messages):
        if isinstance(message, ModelResponse):
            message.metadata = {
                **(message.metadata or {}),
                GROUPS_KEY: list(state.selected),
                CARRY_KEY: list(state.carried),
            }
            return


def recorded_groups(messages: Iterable[ModelMessage], key: str = GROUPS_KEY) -> list[str] | None:
    """The groups stamped on the latest stamped response (None when none was)."""
    found: list[str] | None = None
    for message in messages:
        if isinstance(message, ModelResponse) and message.metadata:
            value = message.metadata.get(key)
            if isinstance(value, list) and all(isinstance(g, str) for g in value):
                found = list(value)
    return found


def turn_groups(messages: Iterable[ModelMessage], group_by_tool: Mapping[str, str]) -> list[str]:
    """Groups of the tools already called since the user's latest message (this turn)."""
    mine: list[ModelMessage] = []
    for message in messages:
        if isinstance(message, ModelRequest) and any(
            isinstance(p, UserPromptPart) for p in message.parts
        ):
            mine = []
        else:
            mine.append(message)
    return sticky_groups(mine, group_by_tool)


def pending_tools(messages: Iterable[ModelMessage]) -> set[str]:
    """Tool names called in the last response (an approval turn resumes exactly these)."""
    last: ModelResponse | None = None
    for message in messages:
        if isinstance(message, ModelResponse):
            last = message
    if last is None:
        return set()
    return {p.tool_name for p in last.parts if isinstance(p, ToolCallPart)}


@dataclass
class RouterState:
    """Per-run routing state kept on the agent deps."""

    loaded: list[str] = field(default_factory=list)  # `load_tools` this run
    catalog: dict[str, list[str]] = field(default_factory=dict)  # group -> tool names
    unloaded: set[str] | None = None  # groups not sent now (None before the first step)
    reported: bool = False  # metrics and log written for this run
    group_tokens: dict[str, int] = field(default_factory=dict)  # compacted size of each group
    fixed_tokens: int = 0  # core plus groups that can never be dropped (loaded, awaiting approval)
    max_tokens: int = 0
    resume: bool = False  # this run resumes a paused turn: reuse its exact group set
    selected: list[str] = field(default_factory=list)  # groups sent on the latest step
    carried: list[str] = field(default_factory=list)  # ... that were not just the default pair


@dataclass(frozen=True)
class Selection:
    groups: list[str]  # kept, in priority order
    reasons: dict[str, int]  # group -> rank it was selected with
    dropped: list[str]  # groups removed by the budget guard
    tokens: int
    tokens_uncompacted: int
    chars: int
    chars_uncompacted: int


def choose_groups(
    *,
    message: str,
    page: PageContext | None,
    sticky: list[str],
    loaded: list[str],
    used: Iterable[str] = (),
    carried: Iterable[str] = (),
    protected: Iterable[str] = (),
    defaults: bool = True,
    available: Iterable[str],
) -> dict[str, int]:
    """Every group to load with its rank, most certain first (lowest rank wins on a tie)."""
    known = set(available) - {CORE}
    ranks: dict[str, int] = {}
    for rank, groups in (
        (LOADED, loaded),
        (KEYWORD, [*keyword_groups(message), *used]),
        (PAGE, page_groups(page)),
        (CARRIED, carried),
        (DEFAULT, DEFAULT_GROUPS if defaults else ()),
        (STICKY, [*protected, *sticky]),
    ):
        for g in groups:
            if g in known:
                ranks.setdefault(g, rank)
    return ranks


def select(
    tools: list[ToolDefinition],
    *,
    message: str,
    page: PageContext | None,
    sticky: list[str],
    loaded: list[str],
    protected: set[str],
    max_tokens: int,
    used: list[str] | None = None,
    carried: list[str] | None = None,
    exact: bool = False,
) -> tuple[list[ToolDefinition], Selection]:
    """The tools to send (compacted) and how the choice was made.

    Never dropped by the budget: core, `loaded` groups (the model just asked for them) and
    `protected` groups (the tools of a paused turn that is resuming). With `exact` there are no
    keywords, page or default pair: only the sticky, protected and loaded groups.
    """
    by_group: dict[str, list[ToolDefinition]] = {}
    for t in tools:
        by_group.setdefault(group_of(t), []).append(t)
    ranks = choose_groups(
        message="" if exact else message,
        page=None if exact else page,
        sticky=sticky,
        loaded=loaded,
        used=[] if exact else used or [],
        carried=[] if exact else carried or [],
        protected=sorted(protected),
        defaults=not exact,
        available=by_group.keys(),
    )
    ordered = sorted(ranks, key=lambda g: ranks[g])  # stable: ties keep their order
    core = by_group.get(CORE, [])
    kept = list(ordered)
    dropped: list[str] = []
    while True:
        wanted = {id(t) for t in core} | {id(t) for g in kept for t in by_group[g]}
        raw = [t for t in tools if id(t) in wanted]  # the server's own order
        tokens = estimate_tokens(compact_tool(t) for t in raw)
        if tokens <= max_tokens:
            break
        victims = [g for g in reversed(kept) if g not in protected and g not in loaded]
        if not victims:
            LOG.warning(
                "tool schemas exceed the budget (%d > %d) with only protected groups",
                tokens,
                max_tokens,
            )
            break
        kept.remove(victims[0])
        dropped.append(victims[0])
    chosen = [compact_tool(t) for t in raw]
    return chosen, Selection(
        groups=kept,
        reasons={g: ranks[g] for g in kept},
        dropped=dropped,
        tokens=tokens,
        tokens_uncompacted=estimate_tokens(raw),
        chars=schema_chars(chosen),
        chars_uncompacted=schema_chars(raw),
    )


LOAD_TOOLS_RESERVE: Final = 120  # tokens of the `load_tools` schema, which the budget cannot see


def make_prepare(cap: int) -> Any:
    """The `prepare` function for the MCP toolset: routing, compaction, budget, metrics."""
    max_tokens = max(cap - LOAD_TOOLS_RESERVE, 1)

    def prepare(ctx: RunContext[Any], tools: list[ToolDefinition]) -> list[ToolDefinition]:
        state: RouterState = ctx.deps.route
        group_by_tool = {t.name: group_of(t) for t in tools}
        state.catalog = {}
        for name, group in group_by_tool.items():
            state.catalog.setdefault(group, []).append(name)
        sticky = sticky_groups(ctx.messages, group_by_tool)
        pending = {group_by_tool[n] for n in pending_tools(ctx.messages) if n in group_by_tool}
        previous = recorded_groups(ctx.messages) or []
        carried = recorded_groups(ctx.messages, CARRY_KEY) or []
        # A resume reuses the exact set its paused turn was offered; a new turn also starts from
        # the topics of the turn before (a short answer to a question keeps its group).
        exact = state.resume and bool(previous)
        if state.resume and not previous and not state.reported:
            metrics.TOOL_RESUME_UNSTAMPED.inc()  # the stored history lost its group stamp
        protected = (pending | set(previous if exact else ())) - {CORE}
        chosen, selection = select(
            tools,
            message=last_user_text(ctx.messages),
            page=ctx.deps.page,
            sticky=sticky,
            used=turn_groups(ctx.messages, group_by_tool),
            carried=carried,
            loaded=state.loaded,
            protected=protected,
            max_tokens=max_tokens,
            exact=exact,
        )
        state.selected = list(selection.groups)
        state.carried = (
            carried  # an exact resume hands on what its paused turn had picked for itself
            if exact
            else [g for g in selection.groups if selection.reasons[g] in CARRY_RANKS]
        )
        state.max_tokens = max_tokens
        by_group: dict[str, list[ToolDefinition]] = {}
        for t in tools:
            by_group.setdefault(group_of(t), []).append(compact_tool(t))
        state.group_tokens = {g: estimate_tokens(ts) for g, ts in by_group.items()}
        never = {CORE, *state.loaded, *protected}
        state.fixed_tokens = sum(state.group_tokens.get(g, 0) for g in never)
        state.unloaded = set(state.catalog) - {CORE} - set(selection.groups)
        if not state.reported:
            state.reported = True
            audit_groups(tools)
            _report(selection)
        return chosen

    return prepare


def _report(selection: Selection) -> None:
    metrics.TOOL_SCHEMA_TOKENS.observe(selection.tokens)
    for group in selection.groups:
        if selection.reasons[group] == LOADED:
            continue  # counted when `load_tools` ran
        metrics.TOOL_GROUP_LOADS.labels(group, SOURCE_NAMES[selection.reasons[group]]).inc()
    for group in selection.dropped:
        metrics.TOOL_GROUPS_DROPPED.labels(group).inc()
    LOG.info(
        "tool schemas: %d tokens (%d uncompacted), %d chars (%d), groups=%s dropped=%s",
        selection.tokens,
        selection.tokens_uncompacted,
        selection.chars,
        selection.chars_uncompacted,
        ",".join(selection.groups) or "-",
        ",".join(selection.dropped) or "-",
    )


def load_tools_text(state: RouterState, group: str) -> str:
    """What the `load_tools` meta-tool answers, and (if valid) loads the group for this run."""
    if group == CORE or group in state.loaded:
        return f"Group {group!r} is already loaded."
    if group not in state.catalog:
        known = ", ".join(sorted(g for g in state.catalog if g != CORE)) or "none"
        return f"Unknown group {group!r}. Available groups: {known}."
    needed = state.fixed_tokens + state.group_tokens.get(group, 0)
    if state.max_tokens and needed > state.max_tokens:
        return (
            f"Cannot load {group!r}: there is no room for its tools in this turn "
            f"(tool budget {state.max_tokens} tokens). Tell the user you cannot do that "
            "in this request and suggest a separate, shorter request."
        )
    state.loaded.append(group)
    state.fixed_tokens += state.group_tokens.get(group, 0)  # a second call sees this one's size
    return f"Loaded {group}: {', '.join(sorted(state.catalog[group]))}. Call them now."

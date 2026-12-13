"""The pure matcher of the eval runner: tool calls, arguments and answers (see ``README.md``)."""

from __future__ import annotations

import re
import unicodedata
from decimal import Decimal, InvalidOperation
from typing import Any

from evals.schema import AnyOfTools, ExpectedTool

_BIDI = re.compile("[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]")
_THOUSANDS = re.compile(r"(?<=\d),(?=\d{3}(?!\d))")
_QUOTES = str.maketrans({"\u05f4": '"', "\u05f3": "'", "\u00d7": "x"})
# Hebrew final letters become their medial forms, so "קרטון" matches inside "קרטונים".
_FINALS = str.maketrans(
    {
        "\u05da": "\u05db",
        "\u05dd": "\u05de",
        "\u05df": "\u05e0",
        "\u05e3": "\u05e4",
        "\u05e5": "\u05e6",
    }
)
# Words that ask the user something; whole words only ("פרטים" must not count as "פרט"), and no
# everyday sign-offs such as "אנא" or "please confirm".
_ASK_WORDS = (
    "בחר", "בחרו", "פרט", "פרטו", "איזה", "איזו", "אילו", "לאיזה", "הבהר", "הבהירו", "תבהיר",
    "which", "please specify", "specify", "clarify", "please choose",
)  # fmt: skip
# Argument names that carry an entity: ids, or (since the tools resolve them) a SKU / exact name.
_ID_KEYS = {
    "item_id": "items",
    "supplier_id": "partners",
    "customer_id": "partners",
    "partner_id": "partners",
    "item": "items",
    "supplier": "partners",
    "customer": "partners",
    "partner": "partners",
}
_MIN_FALLBACK = 3


def norm_text(text: str) -> str:
    """NFC, no bidi marks, lowercase, the multiplication sign as an x, Hebrew quotes as ASCII."""
    clean = _BIDI.sub("", unicodedata.normalize("NFC", text))
    return clean.translate(_QUOTES).lower()


def _decimal(value: Any) -> Decimal | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        value = str(value)
    if not isinstance(value, str):
        return None
    try:
        out = Decimal(value.strip())
    except InvalidOperation:
        return None
    return out if out.is_finite() else None


def _scalar_match(expected: Any, actual: Any) -> bool:
    if isinstance(expected, bool):
        if isinstance(actual, str):
            return actual.strip().lower() == str(expected).lower()
        return actual is expected
    want, got = _decimal(expected), _decimal(actual)
    if want is not None and got is not None:
        return want == got
    if isinstance(expected, str) and isinstance(actual, str):
        return norm_text(expected) == norm_text(actual)
    return bool(expected == actual)


def _query_match(expected: str, actual: str) -> bool:
    """A search query matches when either text contains the other (case, x and bidi aside)."""
    want, got = norm_text(expected), norm_text(actual)
    return bool(want) and bool(got) and (want in got or got in want)


def value_matches(expected: Any, actual: Any, *, key: str | None = None) -> bool:
    """Recursive subset match: dicts by key subset, lists element-wise, scalars by value."""
    if isinstance(expected, dict):
        return isinstance(actual, dict) and all(
            k in actual and value_matches(v, actual[k], key=k) for k, v in expected.items()
        )
    if isinstance(expected, list):
        return isinstance(actual, list) and all(
            any(value_matches(e, a) for a in actual) for e in expected
        )
    if key == "query" and isinstance(expected, str) and isinstance(actual, str):
        return _query_match(expected, actual)
    return _scalar_match(expected, actual)


def collect_ids(value: Any) -> dict[str, list[str]]:
    """Entity ids in a call's arguments, by kind: {"items": [...], "partners": [...]}."""
    found: dict[str, list[str]] = {"items": [], "partners": []}

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            for key, val in node.items():
                kind = _ID_KEYS.get(key)
                if kind and isinstance(val, str):
                    found[kind].append(val)
                else:
                    walk(val)
        elif isinstance(node, list):
            for val in node:
                walk(val)

    walk(value)
    return found


def identity_state(call: dict[str, Any], refs: list[str]) -> str:
    """Does the call act on the entities the case is about? "ok", "bad" or "unknown".

    A call carries ``items`` (SKUs) and ``partners`` (names) resolved at run time. Calls from
    runs recorded without them are "unknown" when they name an id at all.
    """
    ids = collect_ids(call["args"])
    if not (ids["items"] or ids["partners"]):
        return "ok"
    if "items" not in call:
        return "unknown"
    if not refs:
        return "ok"
    targets = [*call["items"], *call.get("partners", [])]
    return "ok" if all(t in refs for t in targets) else "bad"


def _variants_match(query: str, variants: list[str]) -> bool:
    q = norm_text(query)
    if len(q) < _MIN_FALLBACK:
        return False
    return any(v and (q in v or v in q) for v in (norm_text(x) for x in variants))


def _targets_ref(
    calls: list[dict[str, Any]], refs: list[str], kind: str, *, optimistic: bool
) -> bool:
    for call in calls:
        if call["name"].startswith("search_"):
            continue
        state = identity_state(call, refs)
        if state == "unknown" and optimistic and collect_ids(call["args"])[kind]:
            return True
        if state == "ok" and any(t in refs for t in call.get(kind, [])):
            return True
    return False


class Context:
    """What an expectation needs besides the calls: the case's refs and their seed names."""

    def __init__(self, refs: list[str], names: dict[str, list[str]], *, optimistic: bool) -> None:
        self.refs = refs
        self.names = names
        self.optimistic = optimistic

    def variants(self) -> list[str]:
        return [v for r in self.refs for v in [r, *self.names.get(r, [])]]


def tool_matches(expected: ExpectedTool, calls: list[dict[str, Any]], ctx: Context) -> bool:
    """A call matches by name and arguments and must act on the case's own entities.

    A search expectation also holds when the run found the right entity with another valid
    query: a later call acted on a ``refs`` item (or partner), or the query names a seed name.
    """
    is_search = expected.name in {"search_items", "search_partners"}
    kind = "items" if expected.name == "search_items" else "partners"
    for call in calls:
        if call["name"] != expected.name:
            continue
        if is_search:
            if value_matches(expected.args_subset, call["args"]):
                return True
            rest = {k: v for k, v in expected.args_subset.items() if k != "query"}
            if "query" in expected.args_subset and value_matches(rest, call["args"]):
                if _variants_match(str(call["args"].get("query", "")), ctx.variants()):
                    return True
                if _targets_ref(calls, ctx.refs, kind, optimistic=ctx.optimistic):
                    return True
        elif value_matches(expected.args_subset, call["args"]):
            state = identity_state(call, ctx.refs)
            if state == "ok" or (state == "unknown" and ctx.optimistic):
                return True
    return False


def expectation_matches(
    expected: ExpectedTool | AnyOfTools, calls: list[dict[str, Any]], ctx: Context
) -> bool:
    if isinstance(expected, AnyOfTools):
        return any(tool_matches(alt, calls, ctx) for alt in expected.any_of)
    return tool_matches(expected, calls, ctx)


def describe(expected: ExpectedTool | AnyOfTools) -> str:
    if isinstance(expected, AnyOfTools):
        return " | ".join(describe(alt) for alt in expected.any_of)
    return f"{expected.name}({expected.args_subset})"


def _answer_norm(text: str) -> str:
    return _THOUSANDS.sub("", norm_text(text)).translate(_FINALS)


def answer_matches(groups: list[str | list[str]], text: str) -> list[bool]:
    """One verdict per ``answer_contains`` item (a string, or a list of which any one counts)."""
    haystack = _answer_norm(text)
    out = []
    for group in groups:
        options = [group] if isinstance(group, str) else group
        out.append(any(_answer_norm(o) in haystack for o in options))
    return out


def asks_question(text: str, mentioned: int = 0) -> bool:
    """A clarifying answer: a question mark, an ask verb, or at least two candidates named."""
    flat = _answer_norm(text)
    return (
        "?" in text
        or "؟" in text
        or any(re.search(rf"\b{re.escape(_answer_norm(w))}\b", flat) for w in _ASK_WORDS)
        or mentioned >= 2  # noqa: PLR2004
    )


def count_mentioned(text: str, refs: list[str], names: dict[str, list[str]]) -> int:
    """How many of the case's refs the text names (by SKU, name or seed name)."""
    flat = _answer_norm(text)
    return sum(
        any(len(v) >= _MIN_FALLBACK and _answer_norm(v) in flat for v in [r, *names.get(r, [])])
        for r in refs
    )

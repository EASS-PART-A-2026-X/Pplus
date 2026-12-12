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


def tool_matches(expected: ExpectedTool, calls: list[dict[str, Any]]) -> bool:
    return any(
        c["name"] == expected.name and value_matches(expected.args_subset, c["args"]) for c in calls
    )


def expectation_matches(expected: ExpectedTool | AnyOfTools, calls: list[dict[str, Any]]) -> bool:
    if isinstance(expected, AnyOfTools):
        return any(tool_matches(alt, calls) for alt in expected.any_of)
    return tool_matches(expected, calls)


def describe(expected: ExpectedTool | AnyOfTools) -> str:
    if isinstance(expected, AnyOfTools):
        return " | ".join(describe(alt) for alt in expected.any_of)
    return f"{expected.name}({expected.args_subset})"


def _answer_norm(text: str) -> str:
    return _THOUSANDS.sub("", norm_text(text))


def answer_matches(groups: list[str | list[str]], text: str) -> list[bool]:
    """One verdict per ``answer_contains`` item (a string, or a list of which any one counts)."""
    haystack = _answer_norm(text)
    out = []
    for group in groups:
        options = [group] if isinstance(group, str) else group
        out.append(any(_answer_norm(o) in haystack for o in options))
    return out


def asks_question(text: str) -> bool:
    return "?" in text or "\u061f" in text

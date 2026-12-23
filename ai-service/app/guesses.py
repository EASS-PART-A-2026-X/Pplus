# ruff: noqa: RUF001  # Hebrew letters and the multiplication sign are meant
"""Guesses that can be proven from the turn itself, before the model is asked (app/verify.py).

The local model is an unreliable judge of its own picks: the same proposal is approved on one run
and refused on the next. Two kinds of guess need no judgement, so code decides them:

- AMBIGUOUS: a search returned several items and no word of the user tells the picked one apart
  from another one that was returned;
- MISSING: the action is for a quantity of 1 and the user never gave any amount.

Everything uncertain returns None and is left to the model check. In particular: English requests
(the lookups carry Hebrew names only), a pick the assistant already named earlier in the
conversation ("the first one"), and acting on several of the matches.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from decimal import Decimal, InvalidOperation
from typing import Any, Final

from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)

_HEBREW: Final = re.compile(r"[א-ת]")
_WORD: Final = re.compile(r"\d+(?:\.\d+)?|[א-ת]+|[a-z]+")
_PREFIXES: Final = "ומשהכלב"
_STEM: Final = 4  # letters two forms of a word must share ("מתכלה" / "מתכלות")
_UNIT: Final = r"(?:קרטו[נן]|גליל|משטח|יחיד|carton|roll|pallet|unit|piece)"
_AMOUNT: Final = re.compile(rf"\d+(?:\.\d+)?\s*(?={_UNIT})", re.IGNORECASE)
_SAID_ONE: Final = re.compile(
    rf"{_UNIT}|(?<![א-ת])ו?(?:אחד|אחת)(?![א-ת])|\b(?:one|an?|single)\b"
    r"|(?<![\d.×x*])1(?![\d.×x*])",
    re.IGNORECASE,
)


def _words(text: str) -> set[str]:
    return set(_WORD.findall(text.lower()))


def _forms(word: str) -> set[str]:
    """The word, and without one or two attached Hebrew prefix letters ("מהשקית" -> "שקית")."""
    out = {word}
    for cut in (1, 2):
        rest = word[cut:]
        if len(rest) >= 3 and all(c in _PREFIXES for c in word[:cut]):  # noqa: PLR2004
            out.add(rest)
    return out


def _same(a: str, b: str) -> bool:
    if not (_HEBREW.match(a) and _HEBREW.match(b)):
        return a == b
    return any(
        x == y or (min(len(x), len(y)) >= _STEM and x[:_STEM] == y[:_STEM])
        for x in _forms(a)
        for y in _forms(b)
    )


def _has(word: str, words: set[str]) -> bool:
    return any(_same(word, w) for w in words)


def _lines(value: Any) -> Iterator[dict[str, Any]]:
    """Every part of a call that names an item, at any depth."""
    if isinstance(value, dict):
        if isinstance(value.get("item_sku"), str):
            yield value
        for v in value.values():
            yield from _lines(v)
    elif isinstance(value, list):
        for v in value:
            yield from _lines(v)


def _found_items(content: Any) -> dict[str, str]:
    """sku -> name, from one search result."""
    if isinstance(content, str):
        try:
            content = json.loads(content)
        except ValueError:
            return {}
    data = content.get("data", content) if isinstance(content, dict) else {}
    items = data.get("items") if isinstance(data, dict) else None
    return {
        i["sku"]: str(i.get("name_he") or "")
        for i in (items if isinstance(items, list) else [])
        if isinstance(i, dict) and isinstance(i.get("sku"), str)
    }


def _is_one(value: Any) -> bool:
    try:
        return Decimal(str(value)) == 1
    except InvalidOperation:
        return False


def proven_guess(messages: list[ModelMessage], calls: list[ToolCallPart]) -> str | None:
    """The code of a guess that needs no judgement (a key of ``verify.QUESTIONS``), or None."""
    user = ""
    earlier: list[str] = []
    searches: list[dict[str, str]] = []
    for m in messages:
        for p in m.parts:
            if isinstance(m, ModelRequest) and isinstance(p, UserPromptPart):
                earlier.append(user)
                user, searches = p.content if isinstance(p.content, str) else "", []
            elif isinstance(p, ToolReturnPart) and p.tool_name == "search_items":
                searches.append(_found_items(p.content))
            elif isinstance(m, ModelResponse) and isinstance(p, TextPart) and not searches:
                earlier.append(p.content)
    before = " ".join(earlier).strip()
    lines = [line for c in calls for line in _lines(c.args_as_dict())]
    picked = {line["item_sku"] for line in lines}
    if _HEBREW.search(user):
        said = _words(_AMOUNT.sub(" ", user))
        for found in searches:
            for sku in picked & found.keys():
                if sku in before or (found[sku] and found[sku] in before):
                    continue
                for other, name in found.items():
                    words = _words(f"{other} {name}")
                    own = _words(f"{sku} {found[sku]}")
                    apart = {w for w in own if not _has(w, words)}
                    if other not in picked and not any(_has(w, said) for w in apart):
                        return "AMBIGUOUS"
    if not before and any(_is_one(line.get("quantity")) for line in lines):
        return None if _SAID_ONE.search(user) else "MISSING"
    return None

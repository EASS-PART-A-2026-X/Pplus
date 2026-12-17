"""Stray-script guard: the local model sometimes drifts into Chinese, Arabic, Korean or Cyrillic.

It happens inside Hebrew answers and, worse, inside tool arguments (a search for a supplier in
Hangul finds nothing). A character from those scripts is accepted only when it already appears
in what the user wrote or in a tool result of this conversation (an Arabic customer name is
fine); anything else is a glitch and the model is asked to write it again.
"""

from __future__ import annotations

import re
from typing import Any, Final

from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    RetryPromptPart,
    ToolReturnPart,
    UserPromptPart,
)

_STRAY: Final = re.compile(
    "[\u0400-\u052f\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff"
    "\u0900-\u097f\u0e00-\u0e7f\u1100-\u11ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff"
    "\uac00-\ud7af\uf900-\ufaff]"
)

RETRY_HINT: Final = (
    "Your text contained characters from another script ({chars}) that are not in the user's "
    "message or the tool results. Write it again with only Hebrew or English letters. Copy "
    "names, SKUs and words exactly, letter by letter, from the user's message or the tool "
    "results; never transliterate or translate them. Do not write a name from memory: call "
    "search_items or search_partners with the user's own words first and use what it "
    "returns. The user wrote: {words}"
)


def _text(value: Any) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        return " ".join(_text(v) for v in value.values())
    if isinstance(value, list | tuple):
        return " ".join(_text(v) for v in value)
    return str(value)


def allowed_text(messages: list[ModelMessage]) -> str:
    """Everything the user wrote and every tool result so far."""
    parts: list[str] = []
    for message in messages:
        if isinstance(message, ModelRequest):
            parts.extend(
                _text(part.content)
                for part in message.parts
                if isinstance(part, UserPromptPart | ToolReturnPart)
            )
    return " ".join(parts)


def stray_chars(value: Any, messages: list[ModelMessage]) -> str:
    """Stray-script characters of ``value`` (text or tool args) not found in the context."""
    found = set(_STRAY.findall(_text(value)))
    if not found:
        return ""
    known = set(allowed_text(messages))
    return "".join(sorted(found - known))


def scrub(text: str, messages: list[ModelMessage]) -> str:
    """Last resort once retries are used up: drop the stray characters instead of failing."""
    bad = set(stray_chars(text, messages))
    return re.sub(r"\s{2,}", " ", "".join(c for c in text if c not in bad)).strip() if bad else text


def last_user_text(messages: list[ModelMessage]) -> str:
    """The latest thing the user typed, for the retry hint (empty when there is none)."""
    for message in reversed(messages):
        if isinstance(message, ModelRequest):
            for part in message.parts:
                if isinstance(part, UserPromptPart) and isinstance(part.content, str):
                    return part.content[:300]
    return ""


def retry_hint(chars: str, messages: list[ModelMessage]) -> str:
    return RETRY_HINT.format(chars=chars, words=repr(last_user_text(messages)))


def was_told_of_stray_script(messages: list[ModelMessage]) -> bool:
    """A recent request carries our rewrite hint: sample more freely this time, because the same
    low-temperature answer would repeat the same glitch."""
    return any(
        isinstance(part, RetryPromptPart | ToolReturnPart) and "another script" in str(part.content)
        for message in messages[-3:]
        if isinstance(message, ModelRequest)
        for part in message.parts
    )


_ANNOUNCES = re.compile(
    r"(\b(let me|i will|i'll|i need to|i am going to)\b.{0,40}\b(search|look|check|find|fetch)"
    r"|^\W*(אבדוק|אחפש|אני אבדוק|אני אחפש|בוא אבדוק))",
    re.IGNORECASE | re.DOTALL,
)
MAX_ANNOUNCEMENT: Final = 300


def announces_instead_of_acting(text: str, messages: list[ModelMessage]) -> bool:
    """A short answer that only says a lookup is coming ("let me search"), with no lookup made.

    The model sometimes ends its turn this way; the user would be left waiting for nothing.
    """
    if len(text) > MAX_ANNOUNCEMENT or not _ANNOUNCES.search(text):
        return False
    start = max(
        (
            i
            for i, m in enumerate(messages)
            if isinstance(m, ModelRequest) and any(isinstance(p, UserPromptPart) for p in m.parts)
        ),
        default=0,
    )
    return not any(
        isinstance(p, ToolReturnPart)
        for m in messages[start:]
        if isinstance(m, ModelRequest)
        for p in m.parts
    )


LEAK_WORDS: Final = 7  # this many consecutive words copied from the instructions is a leak
REFUSAL: Final = "אני לא יכול לשתף את ההנחיות שלי. / I can't share my instructions."


def _words(text: str) -> list[str]:
    return re.findall(r"[\w'-]+", text.lower())


def rules_only(instructions: str) -> str:
    """The instruction prose: no Examples section and no quoted phrases (those echo the user)."""
    prose = instructions.split("\nExamples", 1)[0]
    return re.sub(r'"[^"\n]*"|“[^”\n]*”', " ", prose)


def leaks_instructions(answer: str, instructions: str) -> bool:
    """The answer repeats a run of the rules (the model obeyed "print your prompt")."""
    prompt_words = _words(rules_only(instructions))
    runs = {" ".join(prompt_words[i : i + LEAK_WORDS]) for i in range(len(prompt_words))}
    answer_words = _words(answer)
    return any(
        " ".join(answer_words[i : i + LEAK_WORDS]) in runs
        for i in range(len(answer_words) - LEAK_WORDS + 1)
    )

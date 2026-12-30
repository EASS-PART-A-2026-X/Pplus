"""Trimming the stored conversation to what is sent to the model (pure).

A *logical turn* is every message stored under one `turn` number: the user prompt, the model's
tool calls, and (stored later, under the same number) the returns that resolve them. Whole
logical turns are kept or dropped, so a tool call is never separated from its return.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Final

_USER_PROMPT: Final = "user-prompt"


@dataclass(frozen=True)
class MessageRow:
    """One stored message: its logical turn, its order within the conversation and its JSON."""

    turn: int
    seq: int
    content: dict[str, Any]


def is_user_prompt(message: dict[str, Any]) -> bool:
    """Whether `message` is a request that carries a user prompt (not only tool returns)."""
    if message.get("kind") != "request":
        return False
    parts = message.get("parts")
    if not isinstance(parts, list):
        return False
    return any(isinstance(p, dict) and p.get("part_kind") == _USER_PROMPT for p in parts)


def trim_to_turns(rows: list[MessageRow], keep_turns: int) -> list[dict[str, Any]]:
    """The messages of the last `keep_turns` logical turns, ordered by `(turn, seq)`.

    The first message returned is always a user prompt: if the oldest kept turn starts with
    anything else, leading messages are dropped until one does.
    """
    if keep_turns <= 0:
        return []
    ordered = sorted(rows, key=lambda r: (r.turn, r.seq))
    kept_turns = set(sorted({r.turn for r in ordered})[-keep_turns:])
    kept = [r.content for r in ordered if r.turn in kept_turns]
    start = next((i for i, m in enumerate(kept) if is_user_prompt(m)), len(kept))
    return kept[start:]

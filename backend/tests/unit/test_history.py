"""trim_to_turns keeps whole logical turns (EX3 Task 13)."""

from __future__ import annotations

from typing import Any

from hypothesis import given
from hypothesis import strategies as st

from app.modules.assistant.history import MessageRow, is_user_prompt, trim_to_turns


def prompt(label: str) -> dict[str, Any]:
    return {"kind": "request", "parts": [{"part_kind": "user-prompt", "content": label}]}


def reply(label: str) -> dict[str, Any]:
    return {"kind": "response", "parts": [{"part_kind": "text", "content": label}]}


def tool_return(label: str) -> dict[str, Any]:
    return {"kind": "request", "parts": [{"part_kind": "tool-return", "content": label}]}


def turn_rows(turn: int, extra: int, seq0: int) -> list[MessageRow]:
    contents = [prompt(f"t{turn}")] + [reply(f"t{turn}.{i}") for i in range(extra)]
    return [MessageRow(turn, seq0 + i, c) for i, c in enumerate(contents)]


@given(sizes=st.lists(st.integers(0, 4), min_size=0, max_size=30), keep=st.integers(1, 15))
def test_keeps_the_last_whole_turns(sizes: list[int], keep: int) -> None:
    rows: list[MessageRow] = []
    for turn, extra in enumerate(sizes, start=1):
        rows.extend(turn_rows(turn, extra, len(rows) + 1))
    out = trim_to_turns(rows, keep)
    first_kept = max(1, len(sizes) - keep + 1)
    expected = [r.content for r in rows if r.turn >= first_kept]
    assert out == expected
    if out:
        assert is_user_prompt(out[0])


def test_orders_by_turn_then_seq_and_keeps_late_returns_with_their_turn() -> None:
    call = {"kind": "response", "parts": [{"part_kind": "tool-call"}]}
    rows = [
        MessageRow(2, 4, prompt("two")),
        MessageRow(1, 1, prompt("one")),
        MessageRow(1, 2, call),
        MessageRow(1, 3, tool_return("superseded")),  # stored later, under turn 1
        MessageRow(2, 5, reply("answer")),
    ]
    assert trim_to_turns(rows, 2) == [
        prompt("one"),
        call,
        tool_return("superseded"),
        prompt("two"),
        reply("answer"),
    ]
    # Keeping one turn drops the call and its return together.
    assert trim_to_turns(rows, 1) == [prompt("two"), reply("answer")]


def test_drops_leading_messages_until_a_user_prompt() -> None:
    rows = [
        MessageRow(1, 1, tool_return("orphan")),
        MessageRow(1, 2, reply("orphan reply")),
        MessageRow(1, 3, prompt("p")),
        MessageRow(1, 4, reply("a")),
    ]
    assert trim_to_turns(rows, 5) == [prompt("p"), reply("a")]
    assert trim_to_turns([MessageRow(1, 1, reply("only"))], 5) == []


def test_nothing_to_keep() -> None:
    assert trim_to_turns([], 12) == []
    assert trim_to_turns(turn_rows(1, 1, 1), 0) == []


def test_is_user_prompt_rejects_other_shapes() -> None:
    assert not is_user_prompt(reply("x"))
    assert not is_user_prompt(tool_return("x"))
    assert not is_user_prompt({"kind": "request", "parts": "oops"})

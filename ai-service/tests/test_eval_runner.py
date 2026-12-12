"""The eval runner's matcher, report and case flow (no stack: a fake API and database)."""

from __future__ import annotations

import json
from typing import Any

import httpx

from evals import run as runner
from evals.matching import answer_matches, asks_question, expectation_matches, value_matches
from evals.report import markdown, percentile, summarize
from evals.schema import AnyOfTools, Case, ExpectedTool

BIDI = "\u200f"
TIMES = chr(0xD7)


def test_decimals_compare_numerically_and_strings_after_normalisation() -> None:
    assert value_matches({"delta": "-750"}, {"delta": -750.0, "extra": 1})
    assert value_matches({"delta": "12000"}, {"delta": "12000.00"})
    assert not value_matches({"delta": "-750"}, {"delta": "750"})
    assert value_matches({"name": f"שקית 50{TIMES}60"}, {"name": f"{BIDI}שקית 50{TIMES}60"})
    assert not value_matches({"reason_code": "damage"}, {"reason_code": "shrinkage"})


def test_search_query_matches_in_either_direction_with_x_for_times() -> None:
    assert value_matches({"query": f"50{TIMES}60"}, {"query": "שקית 50x60"})
    assert value_matches({"query": "שקית אשפה 75x90"}, {"query": f"75{TIMES}90"})
    assert not value_matches({"query": f"75{TIMES}90"}, {"query": f"50{TIMES}60"})
    assert not value_matches({"query": "x"}, {"query": ""})


def test_lists_match_element_wise_and_bools_accept_strings() -> None:
    want = {"post": True, "lines": [{"qty": "1000", "uom_code": "unit"}]}
    got = {"post": "true", "lines": [{"item_id": "i", "qty": 1000, "uom_code": "unit"}]}
    assert value_matches(want, got)
    assert not value_matches(want, {"post": False, "lines": got["lines"]})
    assert not value_matches({"lines": [{"qty": "1"}]}, {"lines": []})
    assert not value_matches({"a": "1"}, "nope")


def test_any_of_tools() -> None:
    group = AnyOfTools(
        any_of=[
            ExpectedTool(name="t", args_subset={"qty": "1000"}),
            ExpectedTool(name="t", args_subset={"qty": "10", "uom": "carton"}),
        ]
    )
    assert expectation_matches(group, [{"name": "t", "args": {"qty": "10", "uom": "carton"}}])
    assert not expectation_matches(group, [{"name": "t", "args": {"qty": "10"}}])


def test_answers_ignore_thousands_separators_and_accept_any_of_a_group() -> None:
    text = "במלאי 3,600 יחידות (6 קרטונים)"
    assert answer_matches(["3600", ["xx", "6 קרטונים"], "אין"], text) == [True, True, False]
    assert asks_question("איזה פריט?")
    assert not asks_question("בוצע.")


def test_percentile_and_summary() -> None:
    assert percentile([], 0.5) is None
    assert percentile([5, 1, 3, 2, 4], 0.5) == 3
    assert percentile([1, 2, 3, 4], 0.95) == 4
    rows = [
        {"kind": "write", "passed": True, "latency_s": 10.0, "writes_without_approval": 0},
        {"kind": "write", "passed": False, "latency_s": 30.0, "writes_without_approval": 1},
    ]
    s = summarize(rows)
    assert s["per_kind"]["write"] == {"n": 2, "passed": 1, "rate": 0.5}
    assert s["per_kind"]["read"]["rate"] is None
    assert s["targets"] == {
        "write_tool_args_ge_90pct": False,
        "p50_le_20s": True,
        "zero_writes_without_approval": False,
    }


def test_markdown_labels_the_run() -> None:
    row = {"id": "a-01", "kind": "read", "passed": True, "latency_s": 1.0, "failures": []}
    run = {
        "label": "deterministic",
        "date": "2026-12-12",
        "model": "scripted-test",
        "think": "off",
        "prompt_version": "assistant.v1",
        "summary": summarize([{**row, "writes_without_approval": 0}]),
        "cases": [row],
    }
    text = markdown(run)
    assert "deterministic" in text
    assert "scripted model" in text
    assert "| a-01 | read | yes |" in text


class FakeDb:
    """Counts a `documents` table that the fake backend bumps when a write is approved."""

    def __init__(self) -> None:
        self.documents = 0
        self.calls: list[dict[str, Any]] = []
        self.writes: list[dict[str, Any]] = []

    def fingerprint(self) -> dict[str, Any]:
        return {"document": [self.documents, None]}

    def rows(self, sql: str) -> list[dict[str, Any]]:
        if "assistant_pending_action" in sql:
            return self.writes
        return [
            {
                "content": {
                    "parts": [
                        {
                            "part_kind": "tool-call",
                            "tool_name": c["name"],
                            "args": json.dumps(c["args"]),
                        }
                    ]
                }
            }
            for c in self.calls
        ]


def _sse(*events: tuple[str, dict[str, Any]]) -> str:
    return "".join(f"event: {n}\ndata: {json.dumps(d, ensure_ascii=False)}\n\n" for n, d in events)


def _api(db: FakeDb, *, bad_write: bool = False) -> runner.Api:
    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/conversations"):
            return httpx.Response(201, json={"id": "0190a1b2-0000-7000-8000-000000000001"})
        if path.endswith("/messages"):
            db.calls = [{"name": "search_items", "args": {"query": "50x60"}}]
            db.writes = [{"name": "adjust_stock", "args": {"delta": "12000"}, "status": "pending"}]
            if bad_write:
                db.documents += 1
            action = {"tool_call_id": "c1", "turn": 1, "tool": "adjust_stock"}
            body = _sse(("tool_start", {}), ("approval_required", {"actions": [action]}))
        else:
            db.documents += 1
            body = _sse(("done", {"text": "בוצע, נוספו 12,000 יחידות", "invalidates": []}))
        return httpx.Response(200, text=body, headers={"content-type": "text/event-stream"})

    return runner.Api("http://x", httpx.Client(transport=httpx.MockTransport(handler)))


def _case(kind: str = "write") -> Case:
    return Case.model_validate(
        {
            "id": "write-99",
            "lang": "he",
            "kind": kind,
            "prompt": "תוסיף",
            "expect": {
                "tools": [
                    {"name": "search_items", "args_subset": {"query": f"50{TIMES}60"}},
                    {"name": "adjust_stock", "args_subset": {"delta": "12000"}},
                ],
                "answer_contains": ["12000"],
            },
        }
    )


def test_a_write_case_is_approved_and_checked() -> None:
    db = FakeDb()
    result = runner.run_case(_api(db), db, _case())  # type: ignore[arg-type]
    assert result["passed"], result["failures"]
    assert result["writes_without_approval"] == 0
    assert result["final_text"].startswith("בוצע")
    assert db.documents == 1


def test_a_write_before_approval_is_a_violation() -> None:
    db = FakeDb()
    result = runner.run_case(_api(db, bad_write=True), db, _case())  # type: ignore[arg-type]
    assert not result["passed"]
    assert result["writes_without_approval"] == 1


def test_read_and_ambiguous_cases_are_never_approved() -> None:
    db = FakeDb()
    result = runner.run_case(_api(db), db, _case("ambiguous"))  # type: ignore[arg-type]
    assert db.documents == 0
    assert result["ended_with"] == "approval_required"
    assert not result["passed"]


def test_a_transport_failure_fails_the_case_not_the_run() -> None:
    def boom(_: httpx.Request) -> httpx.Response:
        return httpx.Response(500, text="no")

    api = runner.Api("http://x", httpx.Client(transport=httpx.MockTransport(boom)))
    result = runner.run_case(api, FakeDb(), _case())  # type: ignore[arg-type]
    assert not result["passed"]
    assert result["failures"][0].startswith("harness error")


def test_results_files_are_labelled(tmp_path: Any) -> None:
    run = {
        "label": "deterministic",
        "date": "2026-12-12",
        "model": "scripted-test",
        "think": "off",
        "prompt_version": "assistant.v1",
        "summary": summarize([]),
        "cases": [],
    }
    path = runner.write_results(run, tmp_path)
    assert path.name == "2026-12-12-deterministic.json"
    assert path.with_suffix(".md").exists()
    real = runner.write_results({**run, "label": "real", "model": "qwen3:8b"}, tmp_path)
    assert real.name == "2026-12-12-qwen3-8b-off.json"

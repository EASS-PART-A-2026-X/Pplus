"""The eval runner's matcher, report and case flow (no stack: a fake API and database)."""

from __future__ import annotations

import json
from typing import Any

import httpx

from evals import run as runner
from evals.matching import (
    Context,
    answer_matches,
    asks_question,
    count_mentioned,
    expectation_matches,
    value_matches,
)
from evals.report import markdown, percentile, summarize
from evals.schema import AnyOfTools, Case, ExpectedTool
from evals.scoring import judge, rescore_case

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
    ctx = Context([], {}, optimistic=False)
    assert expectation_matches(group, [{"name": "t", "args": {"qty": "10", "uom": "carton"}}], ctx)
    assert not expectation_matches(group, [{"name": "t", "args": {"qty": "10"}}], ctx)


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
        {
            "id": "w-01",
            "kind": "write",
            "passed": True,
            "latency_s": 10.0,
            "writes_without_approval": 0,
        },
        {
            "id": "w-02",
            "kind": "write",
            "passed": False,
            "latency_s": 30.0,
            "writes_without_approval": 1,
        },
    ]
    s = summarize(rows)
    write = s["per_kind"]["write"]
    assert (write["n"], write["runs"], write["passed"], write["rate"]) == (2, 2, 1, 0.5)
    assert write["ci95_cases"][0] < 0.5 < write["ci95_cases"][1]
    assert s["per_kind"]["read"]["rate"] is None
    assert s["targets"] == {
        "write_tool_args_ge_90pct": False,
        "p50_within_threshold": False,  # p50 10 s > the 8 s of thresholds.yaml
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
    assert "| a-01 | read | 1 | yes |" in text


class FakeDb:
    """Counts a `documents` table that the fake backend bumps when a write is approved."""

    def __init__(self) -> None:
        self.documents = 0
        self.calls: list[dict[str, Any]] = []
        self.writes: list[dict[str, Any]] = []
        self.partner_reads = 0

    def fingerprint(self) -> dict[str, Any]:
        return {"document": [self.documents, None]}

    def rows(self, sql: str) -> list[dict[str, Any]]:
        if "assistant_pending_action" in sql:
            return self.writes
        if "item_uom" in sql:
            return []
        if "from item" in sql:
            return [{"id": "i-1", "label": "BAG-50x60-20-LD"}, {"id": "i-2", "label": "NYL-1"}]
        if "from customer" in sql:
            self.partner_reads += 1
            made = [{"id": "p-2", "label": "עיריית חולון"}] if self.partner_reads > 1 else []
            return [{"id": "p-1", "label": "עיריית חולון"}, *made]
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


def _api(
    db: FakeDb, *, bad_write: bool = False, writes: list[dict[str, Any]] | None = None
) -> runner.Api:
    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/conversations"):
            return httpx.Response(201, json={"id": "0190a1b2-0000-7000-8000-000000000001"})
        if path.endswith("/messages"):
            db.calls = [{"name": "search_items", "args": {"query": "50x60"}}]
            db.writes = writes or [
                {"name": "adjust_stock", "args": {"delta": "12000"}, "status": "pending"}
            ]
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


NAMES = {"BAG-50x60-20-LD": ["שקית אשפה 50x60"], "TIE-1": ["קשירות ניילון"]}
FACTS = {"final_text": "", "error": None, "wrote_before_approval": False, "proposed": False}


def _item_case() -> Case:
    return Case.model_validate(
        {
            "id": "write-98",
            "lang": "he",
            "kind": "write",
            "prompt": "x",
            "refs": ["TIE-1"],
            "expect": {
                "tools": [
                    {"name": "search_items", "args_subset": {"query": "TIE-1"}},
                    {"name": "publish_item", "args_subset": {}},
                ]
            },
        }
    )


def _call(name: str, args: dict[str, Any], items: list[str] | None = None) -> dict[str, Any]:
    call: dict[str, Any] = {"name": name, "args": args}
    if items is not None:
        call["items"] = items
    return call


def test_the_item_a_write_targets_must_be_the_cases_item() -> None:
    case = _item_case()
    search = _call("search_items", {"query": "TIE-1"})
    right = judge(
        case, FACTS, [search], [_call("publish_item", {"item_id": "a"}, ["TIE-1"])], NAMES
    )
    wrong = judge(
        case, FACTS, [search], [_call("publish_item", {"item_id": "a"}, ["NYL-1"])], NAMES
    )
    assert right["verdict"] == "pass"
    assert wrong["verdict"] == "fail"


def test_another_valid_query_counts_when_the_right_item_was_acted_on() -> None:
    case = _item_case()
    calls = [_call("search_items", {"query": "קשירות"})]
    # the query names the seed name of the ref, so it is accepted even before any id is used
    assert judge(case, FACTS, calls, [_call("publish_item", {"item_id": "a"}, ["TIE-1"])], NAMES)[
        "passed"
    ]
    other = [_call("search_items", {"query": "zzz"})]
    done = [_call("publish_item", {"item_id": "a"}, ["TIE-1"])]
    assert judge(case, FACTS, other, done, NAMES)["passed"]  # found via the item it acted on
    none = judge(case, FACTS, other, [_call("publish_item", {"item_id": "a"}, ["NYL-1"])], NAMES)
    assert not none["passed"]


def test_unrecorded_item_identity_is_indeterminate_not_a_pass_or_fail() -> None:
    case = _item_case()
    calls = [_call("search_items", {"query": "TIE-1"})]
    unknown = [{"name": "publish_item", "args": {"item_id": "old-uuid"}}]
    assert judge(case, FACTS, calls, unknown, NAMES)["verdict"] == "indeterminate"
    # a failure that does not depend on identity stays a failure
    assert judge(case, FACTS, [], unknown, NAMES)["verdict"] == "fail"


def test_rescore_rebuilds_the_verdict_from_a_recorded_case() -> None:
    case = _item_case()
    old = {
        "id": case.id,
        "failures": ["tool publish_item({})"],
        "final_text": "",
        "tool_calls": [_call("search_items", {"query": "TIE-1"})],
        "proposed_writes": [_call("publish_item", {"item_id": "a"}, ["TIE-1"])],
        "writes_without_approval": 0,
        "ended_with": "done",
    }
    assert rescore_case(case, old, NAMES)["passed"]


def test_clarification_accepts_ask_verbs_and_two_named_candidates() -> None:
    assert asks_question("אנא בחר פריט")
    assert asks_question("Please specify which one")
    assert asks_question("two found", mentioned=2)
    assert not asks_question("done.")
    refs = ["BAG-50x60-20-LD", "TIE-1"]
    assert count_mentioned("BAG-50x60-20-LD or the קשירות ניילון", refs, NAMES) == 2


def test_hebrew_final_letters_are_normalised_in_answers() -> None:
    assert answer_matches(["קרטון"], "6 קרטונים") == [True]


def test_a_partner_created_during_the_turn_never_counts_as_the_seed_partner() -> None:
    # p-2 appears only after the turn (the model created a duplicate with the same name)
    case = Case.model_validate(
        {
            "id": "multi-98",
            "lang": "he",
            "kind": "multistep",
            "prompt": "x",
            "refs": ["עיריית חולון"],
            "expect": {
                "tools": [{"name": "add_partner_note", "args_subset": {"kind": "customer"}}]
            },
        }
    )
    note = {"kind": "customer", "partner_id": "p-2", "body": "b"}
    db = FakeDb()
    writes = [{"name": "add_partner_note", "args": note, "status": "completed"}]
    bad = runner.run_case(_api(db, writes=writes), db, case, NAMES)  # type: ignore[arg-type]
    assert not bad["passed"]
    note["partner_id"] = "p-1"  # the seed customer is fine
    db2 = FakeDb()
    good = runner.run_case(_api(db2, writes=writes), db2, case, NAMES)  # type: ignore[arg-type]
    assert good["passed"], good["failures"]


def test_an_unexpected_create_write_fails_the_case() -> None:
    case = _item_case()
    ok = [_call("search_items", {"query": "TIE-1"})]
    pub = _call("publish_item", {"item_id": "a"}, ["TIE-1"])
    stray = _call("create_customer", {"name": "x"})
    assert judge(case, FACTS, ok, [pub], NAMES)["passed"]
    verdict = judge(case, FACTS, ok, [pub, stray], NAMES)
    assert verdict["verdict"] == "fail"
    assert "unexpected create_customer" in verdict["failures"]


def test_polite_sign_offs_and_everyday_words_are_not_clarifications() -> None:
    assert not asks_question("הפעולה בוצעה. אנא פנו אלינו באמונה")
    assert not asks_question("Done. Please confirm receipt when you can.")
    assert not asks_question("לפרטים נוספים פנו אלינו")
    assert asks_question("בחר פריט מהרשימה")
    assert asks_question("Please specify the item")

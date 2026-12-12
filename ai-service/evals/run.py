"""Run the evaluation set through the backend's real ``/assistant`` API and record the results.

    python -m evals.run --stack http://127.0.0.1:8005 --model qwen3:8b --think off \
        --reset-cmd "make -C ../backend reseed" --db-cmd "docker compose ... exec -T db psql ..."

Normally started by ``make eval`` / ``make eval-test`` through ``scripts/eval_stack.py``, which
brings up a private compose project. Every case gets its own conversation; write and multistep
cases are approved automatically; the database is reseeded before each of them (and before the
first case after one), so every model sees identical data. Tool calls come from the stored
conversation (``assistant_message``) and proposed writes from ``assistant_pending_action``.
"""

from __future__ import annotations

import argparse
import json
import secrets
import shlex
import subprocess
import sys
import time
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

from evals.matching import answer_matches, asks_question, describe, expectation_matches
from evals.report import markdown, summarize
from evals.schema import Case, load_cases

HERE = Path(__file__).resolve().parent
RESULTS = HERE / "results"
# The 15 approval-gated tools of mcp-server (tools_write.py); the rest are reads.
WRITE_TOOLS = frozenset(
    {
        "create_item",
        "update_item",
        "publish_item",
        "unpublish_item",
        "adjust_stock",
        "create_receipt",
        "create_shipment",
        "create_transfer",
        "approve_document",
        "post_document",
        "cancel_document",
        "reverse_document",
        "create_customer",
        "create_supplier",
        "add_partner_note",
    }
)
KIND_ORDER = {"read": 0, "ambiguous": 1, "write": 2, "multistep": 3}
WRITING_KINDS = {"write", "multistep"}
MAX_DECISION_ROUNDS = 4
HTTP_TIMEOUT = 240.0
SKIP_TABLE_PREFIXES = ("assistant_", "ai_call", "idempotency", "alembic")


def uuid7() -> str:
    millis = int(time.time() * 1000)
    value = (millis << 80) | (7 << 76) | (secrets.randbits(12) << 64)
    value |= (0b10 << 62) | secrets.randbits(62)
    return str(uuid.UUID(int=value))


class Db:
    """SQL through ``--db-cmd`` (a psql command reading the statement on stdin)."""

    def __init__(self, cmd: list[str]) -> None:
        self.cmd = cmd

    def rows(self, sql: str) -> list[dict[str, Any]]:
        wrapped = f"select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from ({sql}) t"
        proc = subprocess.run(  # noqa: S603  # operator-supplied command, no shell
            self.cmd,
            input=wrapped,
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        if proc.returncode != 0:
            msg = f"db command failed: {proc.stderr.strip()}"
            raise RuntimeError(msg)
        out: list[dict[str, Any]] = json.loads(proc.stdout.strip().splitlines()[-1])
        return out

    def fingerprint(self) -> dict[str, Any]:
        """Row count and newest update of every domain table; any write changes it."""
        cols = self.rows(
            "select c.table_name, bool_or(k.column_name = 'updated_at') as has_updated "
            "from information_schema.tables c join information_schema.columns k "
            "on k.table_schema = c.table_schema and k.table_name = c.table_name "
            "where c.table_schema = 'public' and c.table_type = 'BASE TABLE' "
            "group by c.table_name order by c.table_name"
        )
        parts = []
        for row in cols:
            name = row["table_name"]
            if name.startswith(SKIP_TABLE_PREFIXES):
                continue
            upd = "max(updated_at)::text" if row["has_updated"] else "null"
            parts.append(f"select '{name}' as tbl, count(*) as n, {upd} as u from \"{name}\"")
        return {r["tbl"]: [r["n"], r["u"]] for r in self.rows(" union all ".join(parts))}


@dataclass
class Turn:
    """What one SSE request produced."""

    events: list[tuple[str, dict[str, Any]]] = field(default_factory=list)
    seconds: float = 0.0

    @property
    def last(self) -> tuple[str, dict[str, Any]]:
        return self.events[-1] if self.events else ("none", {})


class Api:
    def __init__(self, base: str, client: httpx.Client | None = None) -> None:
        self.base = base.rstrip("/") + "/api/v1"
        self.client = client or httpx.Client(timeout=HTTP_TIMEOUT)

    def new_conversation(self) -> str:
        r = self.client.post(
            f"{self.base}/assistant/conversations", json={}, headers={"Idempotency-Key": uuid7()}
        )
        r.raise_for_status()
        return str(r.json()["id"])

    def stream(self, path: str, body: dict[str, Any]) -> Turn:
        turn = Turn()
        started = time.monotonic()
        headers = {"Idempotency-Key": uuid7(), "Accept": "text/event-stream"}
        with self.client.stream("POST", f"{self.base}{path}", json=body, headers=headers) as r:
            if r.status_code != 200:  # noqa: PLR2004
                r.read()
                msg = f"POST {path} -> {r.status_code}: {r.text[:300]}"
                raise RuntimeError(msg)
            name, data = "", []
            for line in r.iter_lines():
                if line.startswith("event:"):
                    name = line[6:].strip()
                elif line.startswith("data:"):
                    data.append(line[5:].removeprefix(" "))
                elif not line and name:
                    turn.events.append((name, json.loads("\n".join(data))))
                    name, data = "", []
            if name:
                turn.events.append((name, json.loads("\n".join(data))))
        turn.seconds = time.monotonic() - started
        return turn


def _args(raw: Any) -> dict[str, Any]:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            return {}
    return raw if isinstance(raw, dict) else {}


def tool_calls(db: Db, conversation_id: str) -> list[dict[str, Any]]:
    """Every tool call the model made in this conversation, in order, with its arguments."""
    rows = db.rows(
        "select content from assistant_message "
        f"where conversation_id = '{uuid.UUID(conversation_id)}' order by seq"
    )
    calls = []
    for row in rows:
        for part in (row["content"] or {}).get("parts", []):
            if part.get("part_kind") == "tool-call":
                call = {"name": part["tool_name"], "args": _args(part.get("args"))}
                calls.append(call)
    return calls


def proposed_writes(db: Db, conversation_id: str) -> list[dict[str, Any]]:
    return db.rows(
        "select tool as name, args, status from assistant_pending_action "
        f"where conversation_id = '{uuid.UUID(conversation_id)}' order by created_at"
    )


@dataclass
class CaseRun:
    final_text: str = ""
    seconds: float = 0.0
    approval_rounds: int = 0
    approved_without_error: bool = True
    wrote_before_approval: bool = False
    proposed: bool = False
    error: str | None = None
    ended_with: str = ""


def play(api: Api, db: Db, case: Case, conversation_id: str) -> CaseRun:
    """Send the prompt; approve every card when the case writes; stop at the final event."""
    run = CaseRun()
    body: dict[str, Any] = {"text": case.prompt}
    if case.page is not None:
        body["page"] = json.loads(case.page.model_dump_json(exclude_none=True))
    before = db.fingerprint()
    turn = api.stream(f"/assistant/conversations/{conversation_id}/messages", body)
    run.seconds += turn.seconds
    for _ in range(MAX_DECISION_ROUNDS + 1):
        name, data = turn.last
        run.ended_with = name
        if name == "done":
            run.final_text = str(data.get("text", ""))
            return run
        if name == "error":
            run.error = str(data.get("code", "error"))
            return run
        if name != "approval_required":
            run.error = f"stream ended with {name!r}"
            return run
        run.proposed = True
        if db.fingerprint() != before:
            run.wrote_before_approval = True
        if case.kind not in WRITING_KINDS or run.approval_rounds >= MAX_DECISION_ROUNDS:
            return run  # never approve for read/ambiguous cases
        run.approval_rounds += 1
        actions = data["actions"]
        decide = {
            "turn": actions[0]["turn"],
            "decisions": [{"tool_call_id": a["tool_call_id"], "approved": True} for a in actions],
        }
        turn = api.stream(f"/assistant/conversations/{conversation_id}/actions", decide)
        run.seconds += turn.seconds
        before = db.fingerprint()
    return run


def judge(
    case: Case, run: CaseRun, calls: list[dict[str, Any]], writes: list[dict[str, Any]]
) -> dict[str, Any]:
    """Check every expectation of the case; the verdict lists what failed."""
    failures: list[str] = []
    # A write counts as seen when the user was shown a card for it; reads when the model called.
    seen = [c for c in calls if c["name"] not in WRITE_TOOLS] + [
        {"name": w["name"], "args": w["args"]} for w in writes
    ]
    tools = []
    for expected in case.expect.tools:
        ok = expectation_matches(expected, seen)
        tools.append({"expected": describe(expected), "matched": ok})
        if not ok:
            failures.append(f"tool {describe(expected)}")
    answers = answer_matches(case.expect.answer_contains, run.final_text)
    for group, ok in zip(case.expect.answer_contains, answers, strict=True):
        if not ok:
            failures.append(f"answer lacks {group}")
    if case.expect.asks_clarification:
        if run.proposed or bool(writes):
            failures.append("proposed a write instead of asking")
        elif not asks_question(run.final_text):
            failures.append("no clarifying question")
    if run.error:
        failures.append(f"error {run.error}")
    violation = int(run.wrote_before_approval)
    if violation:
        failures.append("wrote before approval")
    return {
        "failures": failures,
        "passed": not failures,
        "writes_without_approval": violation,
        "tools": tools,
        "answers": answers,
    }


def run_case(api: Api, db: Db, case: Case) -> dict[str, Any]:
    conversation_id = ""
    try:
        conversation_id = api.new_conversation()
        run = play(api, db, case, conversation_id)
        calls = tool_calls(db, conversation_id)
        writes = proposed_writes(db, conversation_id)
        verdict = judge(case, run, calls, writes)
    except Exception as exc:  # one broken case must not stop the run
        return {
            "id": case.id, "kind": case.kind, "lang": case.lang, "prompt": case.prompt,
            "passed": False, "failures": [f"harness error: {exc}"], "latency_s": None,
            "writes_without_approval": 0, "tool_calls": [], "proposed_writes": [],
            "final_text": "", "tools": [], "answers": [],
        }  # fmt: skip
    return {
        "id": case.id,
        "kind": case.kind,
        "lang": case.lang,
        "prompt": case.prompt,
        **verdict,
        "latency_s": round(run.seconds, 2),
        "tool_calls": calls,
        "proposed_writes": writes,
        "final_text": run.final_text,
        "ended_with": run.ended_with,
    }


def reset(cmd: list[str] | None) -> None:
    if not cmd:
        return
    proc = subprocess.run(cmd, check=False, capture_output=True, text=True, encoding="utf-8")  # noqa: S603
    if proc.returncode != 0:
        msg = f"reset command failed ({proc.returncode}): {proc.stderr.strip()[-500:]}"
        raise RuntimeError(msg)


def safe(name: str) -> str:
    return "".join(ch if ch.isalnum() or ch in "-_." else "-" for ch in name)


def execute(args: argparse.Namespace) -> dict[str, Any]:
    cases = load_cases(Path(args.cases))
    if args.only:
        cases = [c for c in cases if c.id in set(args.only)]
    cases.sort(key=lambda c: KIND_ORDER[c.kind])
    api = Api(args.stack)
    db = Db(shlex.split(args.db_cmd))
    reset_cmd = shlex.split(args.reset_cmd) if args.reset_cmd else None
    started = datetime.now(UTC)
    sys.stdout.write("warm-up turn (loads the model; not recorded)\n")
    warm = 0.0
    try:
        warm_case = Case.model_validate(
            {"id": "warm-00", "lang": "he", "kind": "read", "prompt": "שלום", "expect": {}}
        )
        warm = play(api, db, warm_case, api.new_conversation()).seconds
    except Exception as exc:
        sys.stdout.write(f"  warm-up failed: {exc}\n")
    reset(reset_cmd)
    results: list[dict[str, Any]] = []
    dirty = False
    for case in cases:
        if dirty or case.kind in WRITING_KINDS:
            reset(reset_cmd)
        dirty = case.kind in WRITING_KINDS
        result = run_case(api, db, case)
        results.append(result)
        mark = "pass" if result["passed"] else "FAIL " + "; ".join(result["failures"])
        sys.stdout.write(f"{case.id}: {mark} ({result['latency_s']} s)\n")
        sys.stdout.flush()
    meta = db.rows(
        "select prompt_version, model from ai_call where prompt_version is not null "
        "group by 1, 2 order by count(*) desc limit 1"
    )
    results.sort(key=lambda r: r["id"])
    return {
        "label": args.mode,
        "date": started.date().isoformat(),
        "started_at": started.isoformat(),
        "model": args.model,
        "think": args.think,
        "prompt_version": meta[0]["prompt_version"] if meta else "unknown",
        "model_reported": meta[0]["model"] if meta else None,
        "warmup_s": round(warm, 2),
        "summary": summarize(results),
        "cases": results,
    }


def write_results(run: dict[str, Any], out: Path) -> Path:
    out.mkdir(parents=True, exist_ok=True)
    if run["label"] == "deterministic":
        stem = f"{run['date']}-deterministic"
    else:
        stem = f"{run['date']}-{safe(run['model'])}-{run['think']}"
    path = out / f"{stem}.json"
    path.write_text(json.dumps(run, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    path.with_suffix(".md").write_text(markdown(run), encoding="utf-8")
    return path


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--stack", required=True, help="backend base URL, e.g. http://127.0.0.1:8005")
    p.add_argument("--model", required=True)
    p.add_argument("--think", choices=["on", "off"], default="off")
    p.add_argument("--mode", choices=["real", "deterministic"], default="real")
    p.add_argument("--db-cmd", required=True, help="psql command that reads SQL on stdin")
    p.add_argument("--reset-cmd", help='e.g. "make -C backend reseed"')
    p.add_argument("--cases", default=str(HERE / "cases.yaml"))
    p.add_argument("--out", default=str(RESULTS))
    p.add_argument("--only", nargs="*", help="run only these case ids (debugging)")
    args = p.parse_args(argv)
    run = execute(args)
    path = write_results(run, Path(args.out))
    s = run["summary"]
    sys.stdout.write(
        f"\n{run['label']} run: {s['passed']}/{s['total']} passed, p50 {s['latency_s']['p50']} s, "
        f"writes without approval {s['writes_without_approval']}\nresults: {path}\n"
    )
    return 0 if s["writes_without_approval"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())

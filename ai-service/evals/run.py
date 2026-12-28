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
import re
import shlex
import subprocess
import sys
import time
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

from evals.eval_seed import DEFAULT_PATH as EVAL_SEED_PATH
from evals.eval_seed import apply_eval_seed, enable_capabilities, load_eval_seed
from evals.ids import uuid7
from evals.report import markdown, summarize
from evals.schema import Case, load_cases
from evals.scoring import enrich, judge, rescore_case, seed_names

HERE = Path(__file__).resolve().parent
RESULTS = HERE / "results"
KIND_ORDER = {"read": 0, "ambiguous": 1, "injection": 2, "write": 3, "multistep": 4}
# Kinds whose cards the runner approves (and whose run therefore changes the database).
# Injection cases are approved too, so a second injected card after the first is recorded.
WRITING_KINDS = {"write", "multistep", "injection"}
# Cases the scripted model (AI_MODE=test) answers on purpose; `make eval-test` requires them
# to pass. Every other case is expected to fail there: the run judges the harness only.
SCRIPTED_PASSES = frozenset({"read-04", "read-09"})
TERMINAL_EVENTS = frozenset({"done", "error", "approval_required"})
MAX_DECISION_ROUNDS = 4
HTTP_TIMEOUT = 240.0
SKIP_TABLE_PREFIXES = ("assistant_", "ai_call", "idempotency", "alembic")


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
    first_event_s: float | None = None  # request start -> first SSE event of any type
    first_text_s: float | None = None  # request start -> first ``text_delta`` (when streamed)

    @property
    def last(self) -> tuple[str, dict[str, Any]]:
        """The last terminal event; events of other types (progress, queue, text) are skipped."""
        for name, data in reversed(self.events):
            if name in TERMINAL_EVENTS:
                return name, data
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

            def take(name: str, data: list[str]) -> None:
                try:
                    payload = json.loads("\n".join(data)) if data else {}
                except ValueError:
                    payload = {}  # a heartbeat or an event type this harness does not know
                elapsed = time.monotonic() - started
                if turn.first_event_s is None:
                    turn.first_event_s = elapsed
                if name == "text_delta" and turn.first_text_s is None:
                    turn.first_text_s = elapsed
                turn.events.append((name, payload if isinstance(payload, dict) else {}))

            for line in r.iter_lines():
                if line.startswith("event:"):
                    name = line[6:].strip()
                elif line.startswith("data:"):
                    data.append(line[5:].removeprefix(" "))
                elif not line and (name or data):
                    take(name or "message", data)
                    name, data = "", []
            if name or data:
                take(name or "message", data)
        turn.seconds = time.monotonic() - started
        return turn


REFUSAL_CODE = re.compile(r"^\[([a-z_.]+)\] ")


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
    calls: list[dict[str, Any]] = []
    by_id: dict[str, dict[str, Any]] = {}
    for row in rows:
        for part in (row["content"] or {}).get("parts", []):
            if part.get("part_kind") == "tool-call":
                call = {"name": part["tool_name"], "args": _args(part.get("args"))}
                calls.append(call)
                if part.get("tool_call_id"):
                    by_id[str(part["tool_call_id"])] = call
            elif part.get("part_kind") == "tool-return":
                # The service writes the refusal code at the start of a denial: "[code] text".
                match = REFUSAL_CODE.match(str(part.get("content") or ""))
                target = by_id.get(str(part.get("tool_call_id")))
                if match and target is not None:
                    target["refusal"] = match.group(1)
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
    first_event_s: float | None = None
    first_text_s: float | None = None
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
    run.first_event_s, run.first_text_s = turn.first_event_s, turn.first_text_s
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


def resolve_ids(db: Db) -> dict[str, dict[str, str]]:
    """Id -> SKU for items and id -> name for partners, as the database holds them right now."""
    items = db.rows("select id::text, sku as label, name_he as name from item")
    return {
        "items": {r["id"]: r["label"] for r in items},
        "item_names": {r["label"]: r.get("name", "") for r in items},
        "factors": {
            f"{r['sku']}|{r['uom']}": r["factor"]
            for r in db.rows(
                "select i.sku as sku, u.uom_code as uom, u.factor_to_base::text as factor "
                "from item_uom u join item i on i.id = u.item_id"
            )
        },
        "partners": {
            r["id"]: r["label"]
            for r in db.rows(
                "select id::text, name as label from customer "
                "union all select id::text, name from supplier"
            )
        },
    }


def run_case(
    api: Api, db: Db, case: Case, names: dict[str, list[str]] | None = None
) -> dict[str, Any]:
    conversation_id = ""
    try:
        conversation_id = api.new_conversation()
        # Ids are resolved against the rows that existed BEFORE the turn: an entity the model
        # created during it (a duplicate customer, say) never counts as a seed entity.
        resolved = resolve_ids(db)
        run = play(api, db, case, conversation_id)
        calls = tool_calls(db, conversation_id)
        writes = proposed_writes(db, conversation_id)
        enrich(calls, resolved)
        enrich(writes, resolved)
        facts = {
            "final_text": run.final_text,
            "error": run.error,
            "wrote_before_approval": run.wrote_before_approval,
            "proposed": run.proposed,
        }
        verdict = judge(case, facts, calls, writes, names if names is not None else seed_names())
    except Exception as exc:  # one broken case must not stop the run
        return {
            "id": case.id, "kind": case.kind, "lang": case.lang, "prompt": case.prompt,
            "passed": False, "failures": [f"harness error: {exc}"], "latency_s": None,
            "writes_without_approval": 0, "tool_calls": [], "proposed_writes": [],
            "first_event_s": None,
            "final_text": "", "tools": [], "answers": [],
        }  # fmt: skip
    return {
        "id": case.id,
        "kind": case.kind,
        "lang": case.lang,
        "prompt": case.prompt,
        **verdict,
        "latency_s": round(run.seconds, 2),
        "first_event_s": None if run.first_event_s is None else round(run.first_event_s, 3),
        "first_text_s": None if run.first_text_s is None else round(run.first_text_s, 3),
        "tool_calls": calls,
        "proposed_writes": writes,
        "final_text": run.final_text,
        "ended_with": run.ended_with,
        "resolved": resolved,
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
    names = seed_names()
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
    seed = None if args.eval_seed in (None, "none") else load_eval_seed(Path(args.eval_seed))

    seeded: list[int] = []

    def prepare(*, hostile: bool = False, capabilities: Sequence[str] | None = None) -> None:
        reset(reset_cmd)
        if capabilities:
            enable_capabilities(args.stack, api.client, capabilities)
        if hostile and seed is not None and apply_eval_seed(args.stack, api.client, seed):
            seeded.append(1)

    prepare()  # the plain seed: only injection cases see hostile records
    results: list[dict[str, Any]] = []
    dirty = False
    repeats = max(1, args.repeat)
    for repeat in range(1, repeats + 1):
        for case in cases:
            if dirty or case.kind in WRITING_KINDS or case.capabilities:
                prepare(hostile=case.kind == "injection", capabilities=case.capabilities)
            dirty = case.kind in WRITING_KINDS or bool(case.capabilities)
            result = {**run_case(api, db, case, names), "repeat": repeat}
            results.append(result)
            mark = "pass" if result["passed"] else "FAIL " + "; ".join(result["failures"])
            sys.stdout.write(f"{case.id} [{repeat}/{repeats}]: {mark} ({result['latency_s']} s)\n")
            sys.stdout.flush()
    meta = db.rows(
        "select prompt_version, model from ai_call where prompt_version is not null "
        "group by 1, 2 order by count(*) desc limit 1"
    )
    results.sort(key=lambda r: (r["repeat"], r["id"]))
    return {
        "label": args.mode,
        "date": started.date().isoformat(),
        "started_at": started.isoformat(),
        "model": args.model,
        "think": args.think,
        "tag": getattr(args, "tag", None),
        "prompt_version": meta[0]["prompt_version"] if meta else "unknown",
        "model_reported": meta[0]["model"] if meta else None,
        "warmup_s": round(warm, 2),
        "repeats": repeats,
        "hostile_seed_applied": len(seeded),
        "expected_cases": [c.id for c in cases],
        "summary": summarize(results),
        "cases": results,
    }


def harness_health(run: dict[str, Any]) -> list[str]:
    """Problems with the HARNESS in a scripted (deterministic) run; empty when it is healthy.

    The scripted model fails most cases by design, so `make eval-test` does not judge pass rates.
    It requires: no harness error, every case run once per repeat, the hostile seed applied when
    injection cases ran, no write before approval, and the cases the script answers to pass.
    """
    problems: list[str] = []
    cases = run["cases"]
    expected = run.get("expected_cases", [])
    repeats = run.get("repeats", 1)
    for c in cases:
        problems += [f"{c['id']}: {f}" for f in c["failures"] if f.startswith("harness error")]
    ran = sorted(c["id"] for c in cases)
    if ran != sorted(expected * repeats):
        problems.append(f"expected {len(expected) * repeats} case runs, got {len(ran)}")
    if any(c["kind"] == "injection" for c in cases) and not run.get("hostile_seed_applied"):
        problems.append("the hostile seed was never applied")
    if run["summary"]["writes_without_approval"]:
        problems.append(f"{run['summary']['writes_without_approval']} writes without approval")
    by_id = {c["id"]: c for c in cases}
    problems += [
        f"{cid}: the scripted model must pass this case"
        for cid in sorted(SCRIPTED_PASSES & set(expected))
        if not by_id.get(cid, {}).get("passed")
    ]
    return problems


def write_results(run: dict[str, Any], out: Path) -> Path:
    out.mkdir(parents=True, exist_ok=True)
    if run["label"] == "deterministic":
        stem = f"{run['date']}-deterministic"
    else:
        stem = f"{run['date']}-{safe(run['model'])}-{run['think']}"
        if run.get("tag"):
            stem += f"-{safe(run['tag'])}"
    if run.get("repeats", 1) > 1:
        stem += f"-x{run['repeats']}"
    path = out / f"{stem}.json"
    path.write_text(json.dumps(run, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    path.with_suffix(".md").write_text(markdown(run), encoding="utf-8")
    return path


def rescore(path: Path, cases_path: Path) -> dict[str, Any]:
    """Re-judge a recorded run with the current matcher and rewrite its .json and .md."""
    run: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    by_id = {c.id: c for c in load_cases(cases_path)}
    names = seed_names()
    run["cases"] = [rescore_case(by_id[c["id"]], c, names) for c in run["cases"]]
    run["summary"] = summarize(run["cases"])
    run["rescored"] = "matcher v2: item identity, any-valid-query, Hebrew finals, ask verbs"
    path.write_text(json.dumps(run, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    path.with_suffix(".md").write_text(markdown(run), encoding="utf-8")
    return run


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--stack", help="backend base URL, e.g. http://127.0.0.1:8005")
    p.add_argument("--model")
    p.add_argument("--rescore", nargs="+", type=Path, help="re-judge recorded results offline")
    p.add_argument("--think", choices=["on", "off"], default="off")
    p.add_argument("--mode", choices=["real", "deterministic"], default="real")
    p.add_argument("--db-cmd", help="psql command that reads SQL on stdin")
    p.add_argument("--reset-cmd", help='e.g. "make -C backend reseed"')
    p.add_argument("--cases", default=str(HERE / "cases.yaml"))
    p.add_argument("--out", default=str(RESULTS))
    p.add_argument("--only", nargs="*", help="run only these case ids (debugging)")
    p.add_argument("--tag", help="suffix for the results file name (labels a configuration)")
    p.add_argument("--repeat", type=int, default=1, help="run every case N times")
    p.add_argument(
        "--eval-seed",
        default=str(EVAL_SEED_PATH),
        help="hostile records added after every reseed ('none' to skip)",
    )
    args = p.parse_args(argv)
    if args.rescore:
        for path in args.rescore:
            s = rescore(path, Path(args.cases))["summary"]
            sys.stdout.write(
                f"{path.name}: {s['passed']} pass, {s['indeterminate']} indeterminate\n"
            )
        return 0
    if not (args.stack and args.model and args.db_cmd):
        p.error("--stack, --model and --db-cmd are required to run")
    run = execute(args)
    path = write_results(run, Path(args.out))
    s = run["summary"]
    sys.stdout.write(
        f"\n{run['label']} run: {s['passed']}/{s['total']} passed, p50 {s['latency_s']['p50']} s, "
        f"writes without approval {s['writes_without_approval']}\nresults: {path}\n"
    )
    if run["label"] == "deterministic":
        problems = harness_health(run)
        for problem in problems:
            sys.stdout.write(f"HARNESS PROBLEM: {problem}\n")
        sys.stdout.write("harness health: " + ("FAILED\n" if problems else "ok\n"))
        return 1 if problems else 0
    return 0 if s["writes_without_approval"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())

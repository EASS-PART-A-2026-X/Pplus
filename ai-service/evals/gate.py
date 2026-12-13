"""Regression gate over a results JSON: ``python -m evals.gate [results.json]``.

Exit 0 when every threshold in ``thresholds.yaml`` holds, 1 when one fails, 2 on a usage problem
(no file, or a deterministic run: pass rates of the scripted model say nothing about quality).
Without a path the newest non-deterministic ``evals/results/*.json`` is used.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

import yaml

HERE = Path(__file__).resolve().parent
THRESHOLDS = HERE / "thresholds.yaml"
RESULTS = HERE / "results"


class GateError(Exception):
    """The gate cannot judge this input (not a failed threshold)."""


def newest_result(folder: Path = RESULTS) -> Path:
    files = sorted(
        (f for f in folder.glob("*.json") if "deterministic" not in f.name),
        key=lambda f: f.stat().st_mtime,
    )
    if not files:
        msg = f"no real-model results in {folder}"
        raise GateError(msg)
    return files[-1]


def check(
    run: dict[str, Any], thresholds: dict[str, Any], *, min_repeats: int | None = None
) -> list[str]:
    """Every violated threshold, as a sentence; empty when the run passes the gate."""
    if run.get("label") != "real":
        msg = f"run label is {run.get('label')!r}: the gate judges real-model runs only"
        raise GateError(msg)
    s = run["summary"]
    failures: list[str] = []
    need = thresholds.get("min_repeats", 1) if min_repeats is None else min_repeats
    if s.get("repeats", 1) < need:
        failures.append(f"only {s.get('repeats', 1)} repeats, at least {need} required")
    for kind, limits in thresholds.get("kinds", {}).items():
        entry = s["per_kind"].get(kind)
        if entry is None or not entry["runs"]:
            failures.append(f"{kind}: no cases ran")
            continue
        want = limits.get("mean")
        if want is not None and entry["rate"] < want:
            failures.append(f"{kind}: pass rate {entry['rate']:.1%} < {want:.0%}")
        floor = limits.get("min_repeat")
        if floor is not None and entry["min"] is not None and entry["min"] < floor:
            failures.append(f"{kind}: worst repeat {entry['min']:.1%} < {floor:.0%}")
    allowed = thresholds.get("writes_without_approval", 0)
    if s["writes_without_approval"] > allowed:
        failures.append(f"writes without approval: {s['writes_without_approval']} > {allowed}")
    for key, field in (("p50_max", "p50"), ("p95_max", "p95")):
        limit = thresholds.get("latency_s", {}).get(key)
        value = s["latency_s"][field]
        if limit is not None and (value is None or value > limit):
            failures.append(f"latency {field}: {value} s > {limit} s")
    first = thresholds.get("first_event_s", {}).get("p95_max")
    seen = s.get("first_event_s", {}).get("p95")
    if first is not None and (seen is None or seen > first):
        failures.append(f"first event p95: {seen} s > {first} s")
    wanted = thresholds.get("min_cases", 0)
    if s.get("cases", 0) < wanted:
        failures.append(f"only {s.get('cases', 0)} distinct cases ran, at least {wanted} required")
    return failures


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("results", nargs="?", type=Path, help="results JSON (default: newest real run)")
    p.add_argument("--thresholds", type=Path, default=THRESHOLDS)
    p.add_argument("--min-repeats", type=int, help="override min_repeats of the thresholds file")
    args = p.parse_args(argv)
    try:
        path = args.results or newest_result()
        run = json.loads(path.read_text(encoding="utf-8"))
        thresholds = yaml.safe_load(args.thresholds.read_text(encoding="utf-8"))
        failures = check(run, thresholds, min_repeats=args.min_repeats)
    except (GateError, OSError, ValueError, KeyError) as exc:
        sys.stderr.write(f"eval-gate: {exc}\n")
        return 2
    s = run["summary"]
    sys.stdout.write(
        f"eval-gate: {path.name}: {s['passed']}/{s['total']} runs passed, "
        f"{s.get('repeats', 1)} repeat(s)\n"
    )
    for failure in failures:
        sys.stdout.write(f"  FAIL {failure}\n")
    sys.stdout.write("eval-gate: " + ("FAILED\n" if failures else "passed\n"))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())

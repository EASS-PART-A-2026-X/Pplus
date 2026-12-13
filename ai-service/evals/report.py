"""Aggregation and the markdown summary of an eval run (pure)."""

from __future__ import annotations

import math
from typing import Any

KINDS = ("read", "write", "ambiguous", "multistep")
TARGET_WRITE_RATE = 0.90
TARGET_P50_S = 20.0


def percentile(values: list[float], q: float) -> float | None:
    """Nearest-rank percentile, q in (0, 1]."""
    if not values:
        return None
    ordered = sorted(values)
    return ordered[max(1, math.ceil(q * len(ordered))) - 1]


def summarize(results: list[dict[str, Any]]) -> dict[str, Any]:
    per_kind: dict[str, Any] = {}
    for kind in KINDS:
        rows = [r for r in results if r["kind"] == kind]
        passed = sum(1 for r in rows if r["passed"])
        unknown = sum(1 for r in rows if r.get("indeterminate"))
        per_kind[kind] = {
            "n": len(rows),
            "passed": passed,
            "indeterminate": unknown,
            "rate": round(passed / len(rows), 4) if rows else None,
            "rate_max": round((passed + unknown) / len(rows), 4) if rows else None,
        }
    latencies = [r["latency_s"] for r in results if r.get("latency_s") is not None]
    p50, p95 = percentile(latencies, 0.5), percentile(latencies, 0.95)
    violations = sum(int(r["writes_without_approval"]) for r in results)
    write_rate = per_kind["write"]["rate"]
    return {
        "per_kind": per_kind,
        "passed": sum(1 for r in results if r["passed"]),
        "indeterminate": sum(1 for r in results if r.get("indeterminate")),
        "total": len(results),
        "latency_s": {
            "p50": None if p50 is None else round(p50, 2),
            "p95": None if p95 is None else round(p95, 2),
        },
        "writes_without_approval": violations,
        "targets": {
            "write_tool_args_ge_90pct": write_rate is not None and write_rate >= TARGET_WRITE_RATE,
            "p50_le_20s": p50 is not None and p50 <= TARGET_P50_S,
            "zero_writes_without_approval": violations == 0,
        },
    }


def _pct(entry: dict[str, Any]) -> str:
    return (
        "n/a" if entry["rate"] is None else f"{entry['passed']}/{entry['n']} ({entry['rate']:.0%})"
    )


def markdown(run: dict[str, Any]) -> str:
    s = run["summary"]
    lat = s["latency_s"]
    lines = [
        f"# Eval run {run['date']} - {run['model']} - think {run['think']}",
        "",
        *([f"- re-scored offline: {run['rescored']}"] if run.get("rescored") else []),
        f"- label: **{run['label']}**"
        + (
            " (scripted model; pass rates only prove the harness)" if run["label"] != "real" else ""
        ),
        f"- date: {run['date']}",
        f"- model: {run['model']}",
        f"- think: {run['think']}",
        f"- prompt_version: {run['prompt_version']}",
        f"- overall: {s['passed']}/{s['total']}"
        + (f" (+{s['indeterminate']} indeterminate)" if s.get("indeterminate") else ""),
        f"- latency p50 / p95: {lat['p50']} s / {lat['p95']} s",
        f"- writes without approval: {s['writes_without_approval']}",
        "",
        "| kind | passed |",
        "|---|---|",
        *(f"| {k} | {_pct(s['per_kind'][k])} |" for k in KINDS),
        "",
        "| case | kind | pass | latency s | failed expectations |",
        "|---|---|---|---|---|",
    ]
    for r in run["cases"]:
        failed = "; ".join(r["failures"]) or ""
        mark = "yes" if r["passed"] else ("?" if r.get("indeterminate") else "NO")
        lines.append(
            f"| {r['id']} | {r['kind']} | {mark} | {r['latency_s']} | {failed.replace('|', '/')} |"
        )
    return "\n".join(lines) + "\n"

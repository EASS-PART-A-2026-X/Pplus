"""The pure parts of scripts/load_test.py."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

import load_test as lt  # type: ignore[import-not-found]


def test_percentiles() -> None:
    assert lt.pct([], 50) is None
    assert lt.pct([2.0], 95) == 2.0
    values = [float(i) for i in range(1, 101)]
    assert lt.pct(values, 50) == 50.5
    assert lt.pct(values, 95) == 95.05


def test_summary_counts_outcomes_and_rates() -> None:
    r = lt.Result(users=2, seconds=10)
    r.turns = [
        lt.Turn("done", 2.0, 0.1, queued=False),
        lt.Turn("done", 4.0, 0.2, queued=True),
        lt.Turn("assistant.busy", 0.1, 0.1, queued=True),
        lt.Turn("assistant.unavailable", 1.0, None, queued=False),
    ]
    s = r.summary()
    assert (s["completed"], s["turns"], s["throughput_per_min"]) == (2, 4, 12.0)
    assert (s["queued_rate"], s["busy_rate"], s["error_rate"]) == (0.5, 0.25, 0.25)
    assert s["outcomes"] == {"done": 2, "assistant.busy": 1, "assistant.unavailable": 1}
    assert "turns/min" in lt.table([s])

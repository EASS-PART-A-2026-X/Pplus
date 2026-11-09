from __future__ import annotations

from pathlib import Path

from scripts import check_lock

LOCK = Path(__file__).resolve().parents[2] / "uv.lock"


def test_lock_is_committed_and_resolved_against_public_pypi() -> None:
    error = check_lock.check(LOCK)
    assert error is None, error

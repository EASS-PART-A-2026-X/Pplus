from __future__ import annotations

from datetime import UTC, datetime

from app.platform.clock import set_clock, utcnow
from app.platform.ids import uuid7


def test_utcnow_is_aware_utc() -> None:
    assert utcnow().tzinfo is UTC


def test_set_clock_overrides_and_resets() -> None:
    fixed = datetime(2020, 1, 2, 3, 4, 5, tzinfo=UTC)
    set_clock(lambda: fixed)
    try:
        assert utcnow() == fixed
    finally:
        set_clock(None)
    assert utcnow() != fixed
    assert utcnow().year >= 2026


def test_uuid7_is_version_7_and_time_ordered() -> None:
    a, b = uuid7(), uuid7()
    assert a.version == 7
    assert a < b

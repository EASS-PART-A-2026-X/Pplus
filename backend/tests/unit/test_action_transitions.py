"""EX3 Task 14: `can_start`, the decision rule of a pending action."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from app.modules.assistant.actions import can_start

NOW = datetime(2026, 11, 8, 8, 0, 0, tzinfo=UTC)
LATER = NOW + timedelta(seconds=600)
SOON = timedelta(seconds=50)


@pytest.mark.parametrize(
    ("status", "until", "expires", "expected"),
    [
        ("pending", None, LATER, "ok"),
        ("executing", NOW + SOON, LATER, "not_pending"),  # a live lease
        ("executing", NOW - SOON, LATER, "ok"),  # a lapsed lease
        ("executing", NOW, LATER, "ok"),  # the lease ends at `until`
        ("executing", None, LATER, "ok"),
        ("completed", None, LATER, "not_pending"),
        ("failed", None, LATER, "not_pending"),
        ("denied", None, LATER, "not_pending"),
        ("superseded", None, LATER, "not_pending"),
        ("pending", None, NOW, "expired"),  # expiry is inclusive
        ("pending", None, NOW - SOON, "expired"),
        ("executing", NOW - SOON, NOW - SOON, "expired"),  # expiry wins over a lapsed lease
        ("executing", NOW + SOON, NOW - SOON, "expired"),  # ...and over a live one
        ("completed", None, NOW - SOON, "expired"),  # checked first, whatever the status
    ],
)
def test_can_start(status: str, until: datetime | None, expires: datetime, expected: str) -> None:
    assert can_start(status, until, expires, NOW) == expected

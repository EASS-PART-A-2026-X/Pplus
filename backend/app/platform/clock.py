from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime

_clock: Callable[[], datetime] | None = None


def utcnow() -> datetime:
    """Current time as an aware UTC datetime (overridable in tests via set_clock)."""
    if _clock is not None:
        return _clock()
    return datetime.now(tz=UTC)  # noqa: TID251  # the one sanctioned wall-clock read


def clock_overridden() -> bool:
    """True while a test clock is set (liveness then follows it instead of the database clock)."""
    return _clock is not None


def set_clock(fn: Callable[[], datetime] | None) -> None:
    """Override the clock; pass None to restore the real clock."""
    global _clock  # noqa: PLW0603
    _clock = fn

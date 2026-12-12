"""Circuit breaker for the ai-service client (pure; the clock is injected)."""

from __future__ import annotations

import time
from collections.abc import Callable


def _monotonic_seconds() -> int:
    return time.monotonic_ns() // 1_000_000_000


class CircuitBreaker:
    """Opens after `threshold` consecutive failures; half-opens (one probe) after `open_seconds`."""

    def __init__(
        self,
        threshold: int = 5,
        open_seconds: int = 60,
        now: Callable[[], int] = _monotonic_seconds,
    ) -> None:
        self._threshold = threshold
        self._open_seconds = open_seconds
        self._now = now
        self._failures = 0
        self._opened_at: int | None = None
        self._probing = False

    def allow(self) -> bool:
        if self._opened_at is None:
            return True
        if self._probing or self._now() - self._opened_at < self._open_seconds:
            return False
        self._probing = True
        return True

    def record_success(self) -> None:
        self._failures = 0
        self._opened_at = None
        self._probing = False

    def record_failure(self) -> None:
        if self._probing:
            self._probing = False
            self._opened_at = self._now()
            return
        self._failures += 1
        if self._failures >= self._threshold:
            self._opened_at = self._now()

    def release_probe(self) -> None:
        """A call ended without a verdict (the consumer went away): let the next call probe."""
        self._probing = False

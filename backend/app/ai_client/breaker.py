"""Circuit breaker for the ai-service client (pure; the clock is injected)."""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass


@dataclass(frozen=True, eq=False)
class Permit:
    """Admission of one call; `probe` marks the single half-open trial call."""

    probe: bool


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
        self._probe: Permit | None = None

    @property
    def state(self) -> str:
        """`closed`, `half_open` (a probe is allowed or running) or `open`."""
        if self._opened_at is None:
            return "closed"
        if self._probe is not None or self._now() - self._opened_at >= self._open_seconds:
            return "half_open"
        return "open"

    def acquire(self) -> Permit | None:
        """A permit for one call, or None when the circuit refuses it.

        After `open_seconds` exactly one call gets the half-open probe permit; only that permit
        may close, re-open or release the circuit.
        """
        if self._opened_at is None:
            return Permit(probe=False)
        if self._probe is not None or self._now() - self._opened_at < self._open_seconds:
            return None
        self._probe = Permit(probe=True)
        return self._probe

    def allow(self) -> bool:
        """Like `acquire`, for callers that report verdicts without a permit."""
        return self.acquire() is not None

    def _owns_probe(self, permit: Permit | None) -> bool:
        return self._probe is not None and (permit is None or permit is self._probe)

    def record_success(self, permit: Permit | None = None) -> None:
        if self._opened_at is not None and not self._owns_probe(permit):
            return  # a call admitted before the circuit opened says nothing about recovery
        self._failures = 0
        self._opened_at = None
        self._probe = None

    def record_failure(self, permit: Permit | None = None) -> None:
        if self._opened_at is not None:
            if self._owns_probe(permit):
                self._probe = None
                self._opened_at = self._now()
            return
        self._failures += 1
        if self._failures >= self._threshold:
            self._opened_at = self._now()

    def release_probe(self, permit: Permit | None = None) -> None:
        """A call ended without a verdict (the consumer went away): let the next call probe."""
        if self._owns_probe(permit):
            self._probe = None

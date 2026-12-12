from __future__ import annotations

from app.ai_client.breaker import CircuitBreaker


class Clock:
    def __init__(self) -> None:
        self.t = 1000

    def __call__(self) -> int:
        return self.t


def test_opens_after_five_failures_half_opens_after_60s_and_closes_on_success() -> None:
    clock = Clock()
    b = CircuitBreaker(now=clock)
    for _ in range(4):
        b.record_failure()
        assert b.allow()
    b.record_failure()
    assert not b.allow()
    clock.t += 59
    assert not b.allow()
    clock.t += 1
    assert b.allow()  # the half-open probe
    assert not b.allow()  # only one probe at a time
    b.record_success()
    assert b.allow()
    for _ in range(4):
        b.record_failure()
    assert b.allow()  # the failure count restarted


def test_failed_probe_reopens_for_another_window() -> None:
    clock = Clock()
    b = CircuitBreaker(threshold=1, open_seconds=60, now=clock)
    b.record_failure()
    clock.t += 60
    assert b.allow()
    b.record_failure()
    assert not b.allow()
    clock.t += 59
    assert not b.allow()
    clock.t += 1
    assert b.allow()


def test_success_resets_the_failure_streak() -> None:
    b = CircuitBreaker(now=Clock())
    for _ in range(4):
        b.record_failure()
    b.record_success()
    for _ in range(4):
        b.record_failure()
    assert b.allow()


def test_released_probe_lets_the_next_call_probe() -> None:
    clock = Clock()
    b = CircuitBreaker(threshold=1, now=clock)
    b.record_failure()
    clock.t += 60
    assert b.allow()
    b.release_probe()
    assert b.allow()


def test_default_clock_is_monotonic() -> None:
    b = CircuitBreaker()
    b.record_failure()
    assert b.allow()

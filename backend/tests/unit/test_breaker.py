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


def test_only_the_probe_holder_can_resolve_the_probe() -> None:
    clock = Clock()
    b = CircuitBreaker(threshold=1, open_seconds=60, now=clock)
    old = b.acquire()  # admitted while closed, still in flight
    assert old is not None
    b.record_failure()  # another call opens the circuit
    clock.t += 60
    probe = b.acquire()
    assert probe is not None
    assert b.acquire() is None
    # The older call ends during the probe: it must not free the slot or decide the probe.
    b.release_probe(old)
    assert b.acquire() is None
    b.record_failure(old)
    b.record_success(old)
    assert b.acquire() is None
    b.record_success(probe)
    assert b.acquire() is not None


def test_failed_probe_reopens_only_for_its_holder() -> None:
    clock = Clock()
    b = CircuitBreaker(threshold=1, open_seconds=60, now=clock)
    b.record_failure()
    clock.t += 60
    probe = b.acquire()
    assert probe is not None
    b.release_probe(probe)
    again = b.acquire()
    assert again is not None
    b.record_failure(probe)  # stale permit of a released probe
    assert b.acquire() is None  # the new probe still holds the slot
    b.record_failure(again)
    clock.t += 59
    assert b.acquire() is None


def test_state_reports_closed_open_and_half_open() -> None:
    clock = Clock()
    b = CircuitBreaker(now=clock)
    assert b.state == "closed"
    for _ in range(5):
        b.record_failure()
    assert b.state == "open"
    clock.t += 60
    assert b.state == "half_open"  # a probe is allowed
    assert b.allow()
    assert b.state == "half_open"  # the probe is running
    b.record_failure()
    assert b.state == "open"
    clock.t += 60
    assert b.allow()
    b.record_success()
    assert b.state == "closed"

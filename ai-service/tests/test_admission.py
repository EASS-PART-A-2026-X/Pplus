"""Admission control: slots, the wait queue, positions, least-busy routing and health."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import pytest
from pydantic_ai.models.test import TestModel

from app import metrics
from app.admission import (
    Admission,
    BusyError,
    ModelEndpoint,
    ModelMismatchError,
    NoEndpointError,
)


def endpoint(name: str, slots: int = 1) -> ModelEndpoint:
    return ModelEndpoint(name, TestModel(), slots=slots)


def sample(name: str, **labels: str) -> float:
    return metrics.REGISTRY.get_sample_value(name, labels) or 0.0


@asynccontextmanager
async def running(
    adm: Admission, positions: list[int] | None = None
) -> AsyncIterator[ModelEndpoint]:
    async with adm.slot(None if positions is None else positions.append) as lease:
        yield lease.endpoint


async def test_free_slot_is_taken_without_queueing() -> None:
    adm = Admission([endpoint("ep0")])
    positions: list[int] = []
    async with running(adm, positions) as ep:
        assert ep.in_flight == 1
    assert ep.in_flight == 0
    assert positions == []


async def test_concurrency_never_exceeds_the_slots() -> None:
    adm = Admission([endpoint("ep0", slots=2)], queue_max=20)
    current = peak = 0

    async def job() -> None:
        nonlocal current, peak
        async with adm.slot():
            current += 1
            peak = max(peak, current)
            await asyncio.sleep(0.01)
            current -= 1

    await asyncio.gather(*(job() for _ in range(10)))
    assert peak == 2


async def test_waiters_get_positions_that_move_up() -> None:
    adm = Admission([endpoint("ep0")], queue_max=5)
    release = asyncio.Event()
    seen: dict[str, list[int]] = {"b": [], "c": []}
    order: list[str] = []

    async def holder() -> None:
        async with adm.slot():
            await release.wait()

    async def waiter(name: str) -> None:
        async with adm.slot(seen[name].append):
            order.append(name)

    h = asyncio.create_task(holder())
    await asyncio.sleep(0)
    b = asyncio.create_task(waiter("b"))
    await asyncio.sleep(0)
    c = asyncio.create_task(waiter("c"))
    await asyncio.sleep(0)
    assert adm.depth == 2
    assert sample("pplus_ai_queue_depth") == 2
    release.set()
    await asyncio.gather(h, b, c)
    assert order == ["b", "c"]  # first come, first served
    assert seen["b"] == [1]
    assert seen["c"] == [2, 1]  # moved up when b left the line
    assert adm.depth == 0


async def test_full_queue_is_busy_and_counted() -> None:
    adm = Admission([endpoint("ep0")], queue_max=1)
    release = asyncio.Event()
    before = sample("pplus_ai_admission_rejections_total", reason="queue_full")

    async def hold() -> None:
        async with adm.slot():
            await release.wait()

    tasks = [asyncio.create_task(hold()) for _ in range(2)]  # one runs, one waits
    await asyncio.sleep(0)
    with pytest.raises(BusyError) as err:
        async with adm.slot():
            pass
    assert err.value.reason == "queue_full"
    assert sample("pplus_ai_admission_rejections_total", reason="queue_full") == before + 1
    release.set()
    await asyncio.gather(*tasks)


async def test_zero_length_queue_rejects_at_once() -> None:
    adm = Admission([endpoint("ep0")], queue_max=0)
    async with adm.slot():
        with pytest.raises(BusyError):
            async with adm.slot():
                pass


async def test_waiting_too_long_is_busy_and_frees_the_place() -> None:
    adm = Admission([endpoint("ep0")], queue_max=2, max_wait=0.05)
    release = asyncio.Event()

    async def hold() -> None:
        async with adm.slot():
            await release.wait()

    h = asyncio.create_task(hold())
    await asyncio.sleep(0)
    with pytest.raises(BusyError) as err:
        async with adm.slot():
            pass
    assert err.value.reason == "wait_exceeded"
    assert adm.depth == 0
    release.set()
    await h
    async with adm.slot():  # the slot is usable again
        pass


async def test_a_cancelled_waiter_leaves_the_line_and_loses_no_slot() -> None:
    adm = Admission([endpoint("ep0")], queue_max=3)
    release = asyncio.Event()

    async def hold() -> None:
        async with adm.slot():
            await release.wait()

    async def wait_in_line() -> None:
        async with adm.slot():
            pass

    h = asyncio.create_task(hold())
    await asyncio.sleep(0)
    w = asyncio.create_task(wait_in_line())
    await asyncio.sleep(0)
    assert adm.depth == 1
    w.cancel()
    await asyncio.gather(w, return_exceptions=True)
    assert adm.depth == 0
    release.set()
    await h
    assert adm.endpoints[0].in_flight == 0


async def test_least_busy_endpoint_is_chosen() -> None:
    a, b = endpoint("ep0", slots=2), endpoint("ep1", slots=2)
    adm = Admission([a, b])
    async with adm.slot() as first, adm.slot() as second:
        assert {first.endpoint.name, second.endpoint.name} == {"ep0", "ep1"}  # spread, not stacked
    async with adm.slot() as lease:
        assert lease.endpoint is a  # ties go to the first


async def test_a_busier_endpoint_is_avoided() -> None:
    a, b = endpoint("ep0", slots=2), endpoint("ep1", slots=2)
    adm = Admission([a, b])
    async with adm.slot() as held:
        busy = held.endpoint
        other = b if busy is a else a
        async with adm.slot() as second:
            assert second.endpoint is other


async def test_an_unusable_endpoint_is_skipped_until_it_recovers() -> None:
    now = 0.0
    a, b = endpoint("ep0"), endpoint("ep1")
    adm = Admission([a, b], clock=lambda: now)
    adm.mark_down(a, 30, "unreachable")
    for _ in range(3):
        async with adm.slot() as lease:
            assert lease.endpoint is b
    now = 31.0
    async with adm.slot() as lease:
        assert lease.endpoint is a


async def test_a_model_failure_marks_the_endpoint_down_for_a_cooldown() -> None:
    now = 0.0
    a, b = endpoint("ep0"), endpoint("ep1")
    adm = Admission([a, b], clock=lambda: now)
    async with adm.slot() as lease:
        assert lease.endpoint is a
        lease.fail()
    assert not adm.is_usable(a)
    async with adm.slot() as lease:
        assert lease.endpoint is b
    now = 60.0
    assert adm.is_usable(a)


async def test_no_usable_endpoint_is_an_error_not_a_wait() -> None:
    adm = Admission([endpoint("ep0")])
    adm.mark_down(adm.endpoints[0], 60, "unreachable")
    with pytest.raises(NoEndpointError):
        async with adm.slot():
            pass


async def test_digest_mismatch_everywhere_is_reported_as_such() -> None:
    ep = endpoint("ep0")
    ep.digest_ok = False
    adm = Admission([ep], pinned=True)
    with pytest.raises(ModelMismatchError):
        async with adm.slot():
            pass


async def test_mismatched_endpoint_is_skipped_when_another_matches() -> None:
    bad, good = endpoint("ep0"), endpoint("ep1")
    bad.digest_ok, good.digest_ok = False, True
    adm = Admission([bad, good], pinned=True)
    async with adm.slot() as lease:
        assert lease.endpoint is good


async def test_waiters_fail_when_the_last_endpoint_goes_down() -> None:
    adm = Admission([endpoint("ep0")], queue_max=2, max_wait=5)
    release = asyncio.Event()

    async def hold() -> None:
        async with adm.slot() as lease:
            await release.wait()
            lease.fail()

    async def waiting() -> None:
        async with adm.slot():
            pass

    h = asyncio.create_task(hold())
    await asyncio.sleep(0)
    w = asyncio.create_task(waiting())
    await asyncio.sleep(0)
    release.set()
    await h
    with pytest.raises(NoEndpointError):
        await w


async def test_priority_turn_jumps_the_line_and_ignores_the_queue_limit() -> None:
    adm = Admission([endpoint("ep0")], queue_max=1, max_wait=5)
    release = asyncio.Event()
    order: list[str] = []

    async def hold() -> None:
        async with adm.slot():
            await release.wait()

    async def waiter(name: str, priority: bool = False) -> None:
        async with adm.slot(priority=priority):
            order.append(name)

    h = asyncio.create_task(hold())
    await asyncio.sleep(0)
    a = asyncio.create_task(waiter("ordinary"))
    await asyncio.sleep(0)
    p = asyncio.create_task(waiter("resume", priority=True))  # the queue is full: still admitted
    await asyncio.sleep(0)
    release.set()
    await asyncio.gather(h, a, p)
    assert order == ["resume", "ordinary"]

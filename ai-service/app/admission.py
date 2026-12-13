"""Admission control: model slots, a bounded wait queue and routing over model endpoints.

Each endpoint (one Ollama server) serves `slots` turns at a time. A turn takes the least busy
healthy endpoint with a free slot; otherwise it waits in a FIFO queue of at most `queue_max`
turns for at most `max_wait` seconds, and is told its position (`queued` events) as the line
moves. A full queue or a long wait is `BusyError`. An endpoint that failed, or whose model digest
does not match the pin, is skipped until a probe (or its cooldown) says otherwise.

The slot is held for the whole turn (the model is mostly the long part of it); the turn's
endpoint also serves its resume, because a resume is a new turn.
"""

from __future__ import annotations

import asyncio
import time
from collections import deque
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from typing import Final, Literal

from pydantic_ai.models import Model

from app import metrics

PASSIVE_COOLDOWN_SECONDS: Final = 15.0

RejectReason = Literal["queue_full", "wait_exceeded", "no_endpoint", "digest_mismatch"]


class AdmissionError(Exception):
    """A turn was not admitted; `reason` is the metric label."""

    reason: RejectReason = "no_endpoint"


class BusyError(AdmissionError):
    """The queue is full or the wait ran out."""

    def __init__(self, reason: Literal["queue_full", "wait_exceeded"]) -> None:
        super().__init__(reason)
        self.reason = reason


class NoEndpointError(AdmissionError):
    """No model endpoint is up."""

    reason: RejectReason = "no_endpoint"


class ModelMismatchError(AdmissionError):
    """Every reachable endpoint serves other weights than the pinned digest."""

    reason: RejectReason = "digest_mismatch"


@dataclass(eq=False)
class ModelEndpoint:
    name: str  # `ep0`, `ep1`...: a bounded metric label
    model: Model
    slots: int = 1
    url: str | None = None  # None: nothing to probe (scripted or injected model)
    in_flight: int = 0
    unhealthy_until: float = 0.0
    digest: str | None = None
    digest_ok: bool | None = None  # None: no pin, or not probed yet
    detail: str = ""  # why it is down (for /health), no secrets
    down_passive: bool = False  # the cooldown came from a failed turn, not from a probe

    def load(self) -> float:
        return self.in_flight / self.slots


@dataclass
class _Waiter:
    future: asyncio.Future[ModelEndpoint]
    on_position: Callable[[int], None] | None
    priority: bool = False
    position: int = 0
    told: int = 0  # the last position the turn was sent


@dataclass
class Lease:
    """One held model slot. `fail()` marks the endpoint down for a cooldown (a model failure)."""

    endpoint: ModelEndpoint
    _admission: Admission = field(repr=False)
    failed: bool = False

    def fail(self) -> None:
        self.failed = True


class Admission:
    def __init__(
        self,
        endpoints: list[ModelEndpoint],
        *,
        queue_max: int = 8,
        max_wait: float = 30.0,
        pinned: bool = False,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.endpoints = endpoints
        self.queue_max = queue_max
        self.max_wait = max_wait
        self.pinned = pinned
        self._clock = clock
        self._waiters: deque[_Waiter] = deque()
        metrics.QUEUE_CAPACITY.set(queue_max)
        metrics.QUEUE_DEPTH.set(0)
        for ep in endpoints:
            metrics.SLOTS.labels(ep.name).set(ep.slots)
            metrics.IN_FLIGHT.labels(ep.name).set(0)
            metrics.ENDPOINT_UP.labels(ep.name).set(1)

    # ---- state -------------------------------------------------------------------------

    @property
    def depth(self) -> int:
        return len(self._waiters)

    def is_usable(self, ep: ModelEndpoint, *, priority: bool = False) -> bool:
        """Not cooling down, and serving the pinned weights (verified, when there is a pin).

        A `priority` turn (a resume that executes approved writes) also uses an endpoint that
        is cooling down only after a failed turn: its writes do not need the model, and refusing
        it would strand the user's approval. A probe's verdict (unreachable, model missing) holds.
        """
        if ep.digest_ok is False or (self.pinned and ep.digest_ok is None):
            return False
        return self._clock() >= ep.unhealthy_until or (priority and ep.down_passive)

    def usable(self, *, priority: bool = False) -> list[ModelEndpoint]:
        return [ep for ep in self.endpoints if self.is_usable(ep, priority=priority)]

    def _pick(self, *, priority: bool = False) -> ModelEndpoint | None:
        free = [ep for ep in self.usable(priority=priority) if ep.in_flight < ep.slots]
        return min(free, key=lambda ep: (ep.load(), ep.in_flight), default=None)

    def _no_endpoint(self) -> AdmissionError:
        if self.pinned and any(ep.digest_ok is False for ep in self.endpoints):
            return ModelMismatchError("model digest mismatch")
        return NoEndpointError("no model endpoint is up")

    def mark_down(
        self, ep: ModelEndpoint, seconds: float, detail: str, *, passive: bool = False
    ) -> None:
        ep.unhealthy_until = self._clock() + seconds
        ep.detail = detail
        ep.down_passive = passive
        metrics.ENDPOINT_UP.labels(ep.name).set(0)
        with suppress(RuntimeError):  # no running loop (a sync test): nothing is waiting
            # When the cooldown ends, waiting turns may take the endpoint again.
            asyncio.get_running_loop().call_later(seconds + 0.01, self._dispatch)

    def mark_up(self, ep: ModelEndpoint) -> None:
        ep.unhealthy_until = 0.0
        ep.down_passive = False
        ep.detail = ""
        metrics.ENDPOINT_UP.labels(ep.name).set(1)
        self._dispatch()

    # ---- acquire / release ---------------------------------------------------------------

    @asynccontextmanager
    async def slot(
        self, on_position: Callable[[int], None] | None = None, *, priority: bool = False
    ) -> AsyncIterator[Lease]:
        """Hold a model slot for the body; raises `AdmissionError` when none is available.

        `priority` (a resume that executes approved writes) is never turned away for a full
        queue and goes ahead of ordinary turns: its refusal would leave a user's approval
        undecided.
        """
        started = time.monotonic()
        try:
            endpoint = await self._acquire(on_position, priority)
        except AdmissionError as exc:
            metrics.ADMISSION_REJECTIONS.labels(exc.reason).inc()
            raise
        metrics.QUEUE_WAIT_SECONDS.observe(time.monotonic() - started)
        lease = Lease(endpoint, self)
        try:
            yield lease
        finally:
            self._release(lease)

    async def _acquire(
        self, on_position: Callable[[int], None] | None, priority: bool
    ) -> ModelEndpoint:
        if self._waiters:
            self._dispatch()  # a cooldown may have ended since the last release
        if not self.usable(priority=priority):
            raise self._no_endpoint()
        if not self._waiters and (ep := self._pick(priority=priority)) is not None:
            self._take(ep)
            return ep
        if len(self._waiters) >= self.queue_max and not priority:
            raise BusyError("queue_full")
        waiter = _Waiter(asyncio.get_running_loop().create_future(), on_position, priority)
        if priority:
            ahead = sum(1 for w in self._waiters if w.priority)
            self._waiters.insert(ahead, waiter)
        else:
            self._waiters.append(waiter)
        self._renumber()
        try:
            return await asyncio.wait_for(asyncio.shield(waiter.future), self.max_wait)
        except TimeoutError:
            self._drop(waiter)
            if waiter.future.done():  # a slot (or a failure) arrived at the last moment
                return waiter.future.result()
            waiter.future.cancel()
            raise BusyError("wait_exceeded") from None
        except asyncio.CancelledError:
            self._drop(waiter)
            fut = waiter.future
            if fut.done() and not fut.cancelled() and fut.exception() is None:
                self._release_endpoint(fut.result())  # got a slot nobody will use
            fut.cancel()
            raise

    def _take(self, ep: ModelEndpoint) -> None:
        ep.in_flight += 1
        metrics.IN_FLIGHT.labels(ep.name).set(ep.in_flight)

    def _release_endpoint(self, ep: ModelEndpoint) -> None:
        ep.in_flight -= 1
        metrics.IN_FLIGHT.labels(ep.name).set(ep.in_flight)
        self._dispatch()

    def _release(self, lease: Lease) -> None:
        # Skip the endpoint for a while, but never the last usable one: with nothing else to
        # route to, one failed turn must not turn every other user away.
        others = [ep for ep in self.usable() if ep is not lease.endpoint]
        if lease.failed and others:
            self.mark_down(
                lease.endpoint, PASSIVE_COOLDOWN_SECONDS, "model call failed", passive=True
            )
        self._release_endpoint(lease.endpoint)

    def _drop(self, waiter: _Waiter) -> None:
        if waiter in self._waiters:
            self._waiters.remove(waiter)
            self._renumber()

    def _renumber(self) -> None:
        metrics.QUEUE_DEPTH.set(len(self._waiters))
        for index, waiter in enumerate(self._waiters, start=1):
            waiter.position = index
            # Only a better position is news; a resume jumping the line is not announced.
            if waiter.on_position is not None and (waiter.told == 0 or index < waiter.told):
                waiter.told = index
                waiter.on_position(index)

    def _dispatch(self) -> None:
        """Hand free slots to the front of the line; fail the turns that nothing can serve.

        Ordinary turns fail with `NoEndpointError` when no endpoint is usable. Priority turns keep
        waiting (up to the wait limit) for one: they may use a passively cooled endpoint.
        """
        if self._waiters and not self.usable():
            error = self._no_endpoint()
            for waiter in [w for w in self._waiters if not w.priority]:
                self._waiters.remove(waiter)
                if not waiter.future.done():
                    waiter.future.set_exception(error)
        while self._waiters:
            first = self._waiters[0]
            ep = self._pick(priority=first.priority)
            if ep is None:
                break
            self._waiters.popleft()
            if first.future.done():
                continue
            self._take(ep)
            first.future.set_result(ep)
        self._renumber()

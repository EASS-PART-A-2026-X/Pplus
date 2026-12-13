"""The producer of a turn: consumes the ai-service stream independently of the browser.

`TurnRunner.start` returns the receive side of an in-memory stream that the SSE response reads.
The producer task owns the turn: it enforces the turn budget, always stores the outcome
(`finish_turn`) and keeps going when the browser has left, so a closed tab never loses the
result. Decision batches (`ResumeRequest`) run through the same runner.
"""

from __future__ import annotations

import asyncio
import time
from collections import Counter
from collections.abc import AsyncGenerator
from contextlib import aclosing
from typing import TYPE_CHECKING, Any, Final, Protocol

import anyio
import httpx
import structlog
from anyio.streams.memory import MemoryObjectReceiveStream, MemoryObjectSendStream

from app.ai_client.schemas import (
    AiEvent,
    ApprovalRequired,
    ChatRequest,
    Done,
    ErrorEvent,
    Queued,
    ResumeRequest,
    TextDelta,
    ToolEnd,
    ToolStart,
)
from app.modules.assistant.schemas import (
    RelayEvent,
    Started,
    StreamQueued,
    StreamTextDelta,
    StreamToolEnd,
    StreamToolStart,
    stream_error,
)
from app.modules.assistant.service import (
    AssistantService,
    Cancelled,
    Interrupted,
    Outcome,
    TurnMeta,
)
from app.platform import metrics
from app.platform.errors import ServiceUnavailable

if TYPE_CHECKING:
    from collections.abc import Callable
    from uuid import UUID

    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    from app.platform.settings import Settings

log = structlog.get_logger()

# Events the browser may leave unread; past it text is merged and other events wait (bounded).
_BUFFER: Final = 64
_PUSH_TIMEOUT_S: Final = 5
_NS_PER_MS: Final = 1_000_000
_UNAVAILABLE: Final = "assistant.unavailable"


class AiClient(Protocol):
    """What the runner needs of `app.ai_client.client.AiServiceClient` (tests pass a fake)."""

    def chat(self, req: ChatRequest) -> AsyncGenerator[AiEvent]: ...

    def resume(self, req: ResumeRequest) -> AsyncGenerator[AiEvent]: ...

    async def aclose(self) -> None: ...


class _Flight:
    """Tools the ai-service started and has not reported finished (writes that may be running)."""

    def __init__(self) -> None:
        self._open: Counter[str] = Counter()

    def start(self, tool: str) -> None:
        self._open[tool] += 1

    def end(self, tool: str) -> None:
        self._open[tool] -= 1

    def names(self) -> frozenset[str]:
        return frozenset(t for t, n in self._open.items() if n > 0)


class _Relay:
    """Pushes events to the browser's stream; a slow browser never stalls the producer for long.

    * `text_delta` never waits: it is sent if the 64-event buffer has room, else merged into a
      pending delta and sent with a later delta once the browser has caught up.
    * Pending text is dropped (not sent late) before any non-`queued` event (`tool_start`,
      `tool_end`, `approval_required`, `error`, `done`): `done.text` is authoritative and stale
      text would only confuse the view.
    * `queued` keeps only the newest position and is dropped while the buffer is full.
    * Every other event waits at most `_PUSH_TIMEOUT_S` for room; after that the browser is
      treated as gone (as if it had disconnected) and nothing more is sent. The turn itself is
      unaffected: the producer stores its outcome before the final push.
    """

    def __init__(self, send: MemoryObjectSendStream[RelayEvent]) -> None:
        self._send = send
        self._open = True
        self._pending = ""

    def _full(self) -> bool:
        stats = self._send.statistics()
        return stats.current_buffer_used >= stats.max_buffer_size

    def _try(self, event: RelayEvent) -> bool:
        try:
            self._send.send_nowait(event)
        except anyio.WouldBlock:
            return False
        except (anyio.BrokenResourceError, anyio.ClosedResourceError):
            self._open = False
        return True

    async def _wait_push(self, event: RelayEvent) -> None:
        try:
            with anyio.fail_after(_PUSH_TIMEOUT_S):
                await self._send.send(event)
        except TimeoutError:
            log.warning("assistant_browser_stalled", relayed=event.event)
            self._open = False
        except (anyio.BrokenResourceError, anyio.ClosedResourceError):
            self._open = False

    async def push(self, event: RelayEvent) -> None:
        if not self._open:
            return
        if event.event == "text_delta":
            self._pending += str(event.data["text"])
            delta = RelayEvent("text_delta", {"type": "text_delta", "text": self._pending})
            if self._try(delta):
                self._pending = ""
            return
        if event.event != "queued":
            self._pending = ""  # late text before a tool step or the end would only mislead
        elif self._full():
            return  # a stale position is not worth waiting for
        if not self._try(event):
            await self._wait_push(event)

    def close(self) -> None:
        self._send.close()


def _record_turn(outcome: Outcome, latency_ms: int) -> None:
    """Count the turn by outcome; a failed ai-service call is also counted by its code."""
    if isinstance(outcome, Done):
        label = "done"
    elif isinstance(outcome, ApprovalRequired):
        label = "approval_required"
    elif isinstance(outcome, ErrorEvent):
        label = outcome.code
        metrics.AI_SERVICE_ERRORS.labels(outcome.code).inc()
    elif isinstance(outcome, Cancelled):
        label = "cancelled"
    else:
        label = f"interrupted_{outcome.reason}"
        metrics.AI_SERVICE_ERRORS.labels(label).inc()
    metrics.TURNS.labels(label).inc()
    metrics.TURN_SECONDS.observe(latency_ms / 1000)


def _unavailable_reason(exc: ServiceUnavailable) -> str:
    """Why the client refused: a timeout, an open breaker (no cause) or any other failure."""
    cause = exc.__cause__
    if isinstance(cause, httpx.TimeoutException):
        return "timeout"
    return "circuit_open" if cause is None else "error"


class TurnRunner:
    def __init__(
        self,
        sessions: async_sessionmaker[AsyncSession],
        client: Callable[[], AiClient],
        settings: Settings,
    ) -> None:
        self._sessions = sessions
        self._client = client
        self._settings = settings
        self._tasks: set[asyncio.Task[None]] = set()
        # The streaming part of each running message turn: what a user's stop cancels (never the
        # storing of the outcome, which must finish).
        self._consuming: dict[UUID, asyncio.Task[Done | ApprovalRequired | ErrorEvent]] = {}

    def start(self, turn: Started) -> MemoryObjectReceiveStream[RelayEvent]:
        """Begin producing `turn`; the returned stream ends after its final event."""
        send, receive = anyio.create_memory_object_stream[RelayEvent](_BUFFER)
        task = asyncio.create_task(self._produce(turn, _Relay(send)))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return receive

    def cancel(self, turn_id: UUID) -> bool:
        """Stop the streaming of a running turn of this process; its outcome is then stored as
        cancelled. False when the turn is not running here (another worker's beat will find the
        request in the database)."""
        task = self._consuming.get(turn_id)
        if task is None or task.done():
            return False
        task.cancel()
        return True

    async def drain(self, timeout: int) -> None:  # noqa: ASYNC109  # the API is specified
        """Wait up to `timeout` seconds for the producers that are running."""
        if self._tasks:
            await asyncio.wait(set(self._tasks), timeout=timeout)

    async def shutdown(self, drain_timeout: int = 5) -> None:
        """Let producers finish, cancel the rest (each stores its turn failed), close the client."""
        await self.drain(drain_timeout)
        remaining = list(self._tasks)
        for task in remaining:
            task.cancel()
        await asyncio.gather(*remaining, return_exceptions=True)
        await self._client().aclose()

    # ---- the producer -----------------------------------------------------------------

    async def _beat(self, turn: Started) -> None:
        """Prove the producer is alive every few seconds, and notice a stop request."""
        interval = self._settings.assistant_heartbeat_seconds
        while True:
            await asyncio.sleep(interval)
            try:
                wanted = await AssistantService.heartbeat(
                    self._sessions, turn.principal, turn.turn_id
                )
            except Exception as exc:
                # A missed beat is not fatal; enough of them make the turn look crashed.
                log.warning(
                    "assistant_heartbeat_failed",
                    turn_id=str(turn.turn_id),
                    error=type(exc).__name__,
                )
                continue
            if wanted is None:
                if turn.kind == "message":  # failed as stale while alive: stop the duplicate run
                    self.cancel(turn.turn_id)
                return
            if wanted and turn.kind == "message":
                self.cancel(turn.turn_id)

    async def _produce(self, turn: Started, relay: _Relay) -> None:
        started = time.monotonic_ns()
        cancelled = False
        flight = _Flight()
        consuming = asyncio.create_task(self._consume(turn, relay, flight))
        self._consuming[turn.turn_id] = consuming
        beat = asyncio.create_task(self._beat(turn))
        try:
            outcome, cancelled = await self._outcome(turn, consuming)
            meta = TurnMeta(
                latency_ms=(time.monotonic_ns() - started) // _NS_PER_MS, in_flight=flight.names()
            )
            _record_turn(outcome, meta.latency_ms)
            final = await self._store(turn, outcome, meta)
            if not cancelled:
                await relay.push(RelayEvent(event=str(final["type"]), data=final))
            relay.close()
        finally:
            # Beating continues until the outcome is stored: a slow `finish_turn` is not silence.
            beat.cancel()
            self._consuming.pop(turn.turn_id, None)
        if cancelled:
            raise asyncio.CancelledError

    async def _outcome(
        self, turn: Started, consuming: asyncio.Task[Done | ApprovalRequired | ErrorEvent]
    ) -> tuple[Outcome, bool]:
        """How the streaming ended, and whether this whole task was cancelled (shutdown)."""
        cancelled = False
        outcome: Outcome
        try:
            outcome = await consuming
        except asyncio.CancelledError:
            me = asyncio.current_task()
            if me is not None and me.cancelling():  # this whole task: the server is shutting down
                cancelled = True
                consuming.cancel()
                outcome = Interrupted("error")
            else:  # only the streaming was cancelled: the user stopped the turn
                outcome = Cancelled()
        except TimeoutError:  # the turn budget
            outcome = Interrupted("timeout", "assistant.turn_limit")
        except ServiceUnavailable as exc:
            outcome = Interrupted(_unavailable_reason(exc))  # type: ignore[arg-type]
        except httpx.TimeoutException:
            outcome = Interrupted("timeout")
        except httpx.HTTPError:
            outcome = Interrupted("error")
        except Exception as exc:
            # The class only: an exception message or traceback may quote the user's text or args.
            log.error(  # noqa: TRY400  # no traceback on purpose
                "assistant_turn_crashed", turn_id=str(turn.turn_id), error=type(exc).__name__
            )
            outcome = Interrupted("error")
        return outcome, cancelled

    async def _store(self, turn: Started, outcome: Outcome, meta: TurnMeta) -> dict[str, Any]:
        try:
            return await AssistantService.finish_turn(
                self._sessions, turn.principal, turn.turn_id, outcome, meta, settings=self._settings
            )
        except Exception as exc:
            # The turn stays `running`; the next message treats it as stale and seals it.
            log.error(  # noqa: TRY400  # no traceback on purpose
                "assistant_finish_turn_failed", turn_id=str(turn.turn_id), error=type(exc).__name__
            )
            return stream_error(_UNAVAILABLE).model_dump(mode="json")

    async def _consume(
        self, turn: Started, relay: _Relay, flight: _Flight
    ) -> Done | ApprovalRequired | ErrorEvent:
        client = self._client()
        request = turn.request
        stream = (
            client.chat(request) if isinstance(request, ChatRequest) else client.resume(request)
        )
        first = True
        started = time.monotonic()
        async with asyncio.timeout(self._settings.ai_service_timeout_seconds):
            async with aclosing(stream) as events:
                async for event in events:
                    if first:
                        first = False
                        metrics.FIRST_EVENT_SECONDS.observe(time.monotonic() - started)
                    if isinstance(event, ToolStart):
                        flight.start(event.tool)
                        data = StreamToolStart(tool=event.tool, label_he=event.label_he)
                        await relay.push(RelayEvent("tool_start", data.model_dump(mode="json")))
                    elif isinstance(event, ToolEnd):
                        flight.end(event.tool)
                        end = StreamToolEnd(tool=event.tool, ok=event.ok)
                        await relay.push(RelayEvent("tool_end", end.model_dump(mode="json")))
                    elif isinstance(event, TextDelta):
                        # Live text only: never stored; the stored answer is `done.text`.
                        delta = StreamTextDelta(text=event.text)
                        await relay.push(RelayEvent("text_delta", delta.model_dump(mode="json")))
                    elif isinstance(event, Queued):
                        queued = StreamQueued(position=event.position)
                        await relay.push(RelayEvent("queued", queued.model_dump(mode="json")))
                    else:
                        return event
        msg = "the ai-service stream ended without a terminal event"
        raise ServiceUnavailable(_UNAVAILABLE, check="ai_service") from RuntimeError(msg)

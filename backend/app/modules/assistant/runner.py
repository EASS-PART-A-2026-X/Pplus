"""The producer of a turn: consumes the ai-service stream independently of the browser.

`TurnRunner.start` returns the receive side of an in-memory stream that the SSE response reads.
The producer task owns the turn: it enforces the turn budget, always stores the outcome
(`finish_turn`) and keeps going when the browser has left, so a closed tab never loses the
result. Decision batches (`ResumeRequest`) run through the same runner.
"""

from __future__ import annotations

import asyncio
import math
import time
from collections.abc import AsyncGenerator
from contextlib import aclosing
from typing import TYPE_CHECKING, Final, Protocol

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
from app.modules.assistant.service import AssistantService, Interrupted, Outcome, TurnMeta
from app.platform import metrics
from app.platform.errors import ServiceUnavailable

if TYPE_CHECKING:
    from collections.abc import Callable

    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    from app.platform.settings import Settings

log = structlog.get_logger()

# The browser-side buffer: past this many unread events, `text_delta`s are merged, not queued.
_BUFFER: Final = 64
_NS_PER_MS: Final = 1_000_000
_UNAVAILABLE: Final = "assistant.unavailable"


class AiClient(Protocol):
    """What the runner needs of `app.ai_client.client.AiServiceClient` (tests pass a fake)."""

    def chat(self, req: ChatRequest) -> AsyncGenerator[AiEvent]: ...

    def resume(self, req: ResumeRequest) -> AsyncGenerator[AiEvent]: ...

    async def aclose(self) -> None: ...


class _Relay:
    """Pushes events to the browser's stream; never blocks the producer on a slow browser.

    The stream itself is unbounded; the bound is kept here instead. While more than `_BUFFER`
    events are unread, `text_delta`s are not queued but merged into one pending delta that is
    sent with the next event once the browser has caught up (and always before the final
    event). Nothing is lost: the pending text is only delayed, and `done.text` is the
    authoritative answer anyway. Every other event (tool progress, `queued`, the final event)
    is few per turn and is always queued.
    """

    def __init__(self, send: MemoryObjectSendStream[RelayEvent]) -> None:
        self._send = send
        self._open = True
        self._pending = ""

    def _unread(self) -> int:
        return self._send.statistics().current_buffer_used

    def _put(self, event: RelayEvent) -> None:
        try:
            self._send.send_nowait(event)
        except (anyio.BrokenResourceError, anyio.ClosedResourceError):
            self._open = False

    def _flush(self) -> None:
        if self._pending:
            text, self._pending = self._pending, ""
            self._put(RelayEvent("text_delta", {"type": "text_delta", "text": text}))

    async def push(self, event: RelayEvent) -> None:
        if not self._open:
            return
        if event.event == "text_delta":
            self._pending += str(event.data["text"])
            if self._unread() < _BUFFER:
                self._flush()
            return
        self._flush()  # keep the order: text said before this event goes first
        self._put(event)

    def close(self) -> None:
        self._flush()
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

    def start(self, turn: Started) -> MemoryObjectReceiveStream[RelayEvent]:
        """Begin producing `turn`; the returned stream ends after its final event."""
        send, receive = anyio.create_memory_object_stream[RelayEvent](math.inf)
        task = asyncio.create_task(self._produce(turn, _Relay(send)))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return receive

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

    async def _produce(self, turn: Started, relay: _Relay) -> None:
        started = time.monotonic_ns()
        cancelled = False
        outcome: Outcome
        try:
            outcome = await self._consume(turn, relay)
        except asyncio.CancelledError:
            cancelled = True
            outcome = Interrupted("error")
        except TimeoutError:  # the turn budget
            outcome = Interrupted("timeout", "assistant.turn_limit")
        except ServiceUnavailable as exc:
            outcome = Interrupted(_unavailable_reason(exc))  # type: ignore[arg-type]
        except httpx.TimeoutException:
            outcome = Interrupted("timeout")
        except httpx.HTTPError:
            outcome = Interrupted("error")
        except Exception:
            log.exception("assistant_turn_crashed", turn_id=str(turn.turn_id))
            outcome = Interrupted("error")
        meta = TurnMeta(latency_ms=(time.monotonic_ns() - started) // _NS_PER_MS)
        _record_turn(outcome, meta.latency_ms)
        try:
            final = await AssistantService.finish_turn(
                self._sessions, turn.principal, turn.turn_id, outcome, meta, settings=self._settings
            )
        except Exception:
            # The turn stays `running`; the next message treats it as stale and seals it.
            log.exception("assistant_finish_turn_failed", turn_id=str(turn.turn_id))
            final = stream_error(_UNAVAILABLE).model_dump(mode="json")
        if not cancelled:
            await relay.push(RelayEvent(event=str(final["type"]), data=final))
        relay.close()
        if cancelled:
            raise asyncio.CancelledError

    async def _consume(self, turn: Started, relay: _Relay) -> Done | ApprovalRequired | ErrorEvent:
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
                        data = StreamToolStart(tool=event.tool, label_he=event.label_he)
                        await relay.push(RelayEvent("tool_start", data.model_dump(mode="json")))
                    elif isinstance(event, ToolEnd):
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

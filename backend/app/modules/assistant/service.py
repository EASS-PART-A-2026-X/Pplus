"""Assistant conversations and turns: start a turn (short UoW), finish it (another short UoW).

A turn's life: `start_turn` locks the conversation, settles what the previous turns left behind
(stale turns, open approval cards), stores the new turn row and returns the request for the
ai-service. The stream then runs with no database session held (see `runner.py`), and
`finish_turn` stores the outcome. The stored history is valid model input after every step:
each tool call is answered before the next user prompt and no two prompts are consecutive.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal

from app.ai_client.schemas import (
    ApprovalRequired,
    CallMeta,
    ChatRequest,
    Decision,
    Done,
    ErrorEvent,
    ResumeRequest,
    ToolResult,
    cancelled_reply,
    denied_return,
    seal_reply,
    settled_return,
    superseded_return,
    unknown_return,
    user_prompt,
)
from app.modules.assistant.actions import can_start
from app.modules.assistant.history import MessageRow, trim_to_turns
from app.modules.assistant.models import AiCall, Conversation, Feedback, PendingAction, Turn
from app.modules.assistant.repo import AssistantRepo
from app.modules.assistant.schemas import (
    CancelOut,
    ChatMessageOut,
    ConversationDetailOut,
    ConversationOut,
    DecisionsIn,
    FeedbackIn,
    FeedbackOut,
    MessageIn,
    PendingActionOut,
    PreviewOut,
    Replay,
    Started,
    StreamApprovalRequired,
    StreamCancelled,
    StreamDone,
    TurnStart,
    stream_error,
)
from app.modules.assistant.token import DelegationClaims, mint_token
from app.modules.audit.service import AuditAction, AuditEntity, AuditService
from app.platform import metrics
from app.platform.clock import utcnow
from app.platform.db import UnitOfWork
from app.platform.errors import (
    AppError,
    Conflict,
    ServiceUnavailable,
    TooManyRequests,
    Unprocessable,
)
from app.platform.messages import (
    ASSISTANT_CANCELLED_TEXT,
    ASSISTANT_SEAL_TEXT,
    MESSAGES,
)

if TYPE_CHECKING:
    from uuid import UUID

    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    from app.modules.identity.schemas import Actor, Principal
    from app.platform.settings import Settings

_LIST_LIMIT: Final = 20
_TITLE_CHARS: Final = 60
_FEEDBACK_COMMENT_CHARS: Final = 500
# Stored replies of turns that gave no answer: there is nothing to rate.
_SEALS: Final = frozenset({ASSISTANT_SEAL_TEXT, ASSISTANT_CANCELLED_TEXT})
_UNAVAILABLE: Final = "assistant.unavailable"
_MS: Final = timedelta(milliseconds=1)

CallOutcome = Literal["ok", "timeout", "error", "circuit_open", "model_unavailable", "cancelled"]


@dataclass(frozen=True)
class Interrupted:
    """The stream ended without a terminal event: a timeout, an outage, a crash or a cancel.

    `reason` becomes `ai_call.outcome`; `code` is the error the browser is told about.
    """

    reason: Literal["timeout", "error", "circuit_open"]
    code: str = _UNAVAILABLE


@dataclass(frozen=True)
class Cancelled:
    """The user stopped a message turn before it proposed anything."""


@dataclass(frozen=True)
class TurnMeta:
    latency_ms: int
    # Tools the ai-service started but did not report finished: an approved write of such a tool
    # may have run, so its outcome stays unknown (the long lease keeps protecting it).
    in_flight: frozenset[str] = frozenset()


@dataclass(frozen=True)
class PurgeResult:
    conversations: int
    messages: int
    ai_calls: int


Outcome = Done | ApprovalRequired | ErrorEvent | Interrupted | Cancelled


def _not_found() -> AppError:
    return AppError("assistant.conversation_not_found", 404)


def _title_from(text: str) -> str:
    return " ".join(text.split())[:_TITLE_CHARS]


def _preview_out(preview: dict[str, Any]) -> PreviewOut:
    return PreviewOut.model_validate(
        {
            **{k: preview[k] for k in ("title_he", "title_en", "lines", "confirm_label_he")},
            "danger": bool(preview.get("danger", False)),  # cards stored before it existed
        }
    )


async def _alive(session: AsyncSession, turn: Turn, now: datetime, settings: Settings) -> bool:
    """Is this `running` turn live? Its producer beat within the stale window (database clock), or
    it is a decision turn whose batch holds a live lease: such a turn is never judged crashed,
    because its late outcome (the writes' results) must still be stored."""
    if turn.kind == "decision" and await AssistantRepo.has_live_lease(
        session, turn.conversation_id, now
    ):
        return True
    stamp = await AssistantRepo.liveness_now(session)
    seen = turn.heartbeat_at or turn.started_at
    return seen > stamp - timedelta(seconds=settings.assistant_heartbeat_stale_seconds)


async def _reap(
    session: AsyncSession, conversation: Conversation, turn: Turn, now: datetime, settings: Settings
) -> bool:
    """Fail (and seal, for a message) a turn whose producer is gone. False: it is live, untouched.

    The failing is one conditional UPDATE, so a beat that lands after we looked still wins."""
    if await _alive(session, turn, now, settings):
        return False
    cutoff = await AssistantRepo.liveness_now(session) - timedelta(
        seconds=settings.assistant_heartbeat_stale_seconds
    )
    if not await AssistantRepo.fail_if_stale(session, turn.id, cutoff):
        return False
    await session.refresh(turn)
    await _fail_stale(session, conversation, turn, now)
    return True


def action_out(row: PendingAction) -> PendingActionOut:
    outcome = row.outcome or {}
    code = outcome.get("error_code") if row.status == "failed" else None
    return PendingActionOut(
        id=row.id,
        turn=row.turn,
        tool_call_id=row.tool_call_id,
        tool=row.tool,
        preview=_preview_out(row.preview),
        invalidates=list(row.invalidates),
        status=row.status,
        expires_at=row.expires_at,
        decision=row.decision,
        executing_until=row.executing_until,
        error_code=code if isinstance(code, str) else None,
        error_message_he=MESSAGES[code][0] if isinstance(code, str) and code in MESSAGES else None,
        unknown=row.status == "failed" and outcome.get("unknown") is True,
    )


async def seal_failed_turn(
    session: AsyncSession,
    conversation: Conversation,
    turn: Turn,
    at: datetime,
    *,
    cancelled: bool = False,
) -> None:
    """Store `[user prompt, "couldn't answer"]` for a failed (or stopped) message turn.

    Keeps the history valid model input: the prompt is stored exactly once (the turn row held
    it until now) and is followed by a reply, so the next prompt never follows a prompt.
    """
    await AssistantRepo.add_messages(
        session,
        tenant_id=conversation.tenant_id,
        conversation_id=conversation.id,
        turn=turn.turn,
        contents=[
            user_prompt(turn.user_text or "", at),
            cancelled_reply(at) if cancelled else seal_reply(at),
        ],
    )


def _call_row(
    turn: Turn,
    outcome: CallOutcome,
    *,
    error_code: str | None,
    latency_ms: int,
    meta: CallMeta | None,
) -> AiCall:
    return AiCall(
        tenant_id=turn.tenant_id,
        conversation_id=turn.conversation_id,
        agent="assistant",
        prompt_version=None if meta is None else meta.prompt_version,
        model=None if meta is None else meta.model,
        model_digest=None if meta is None else meta.model_digest,
        input_tokens=None if meta is None else meta.input_tokens,
        output_tokens=None if meta is None else meta.output_tokens,
        latency_ms=latency_ms if meta is None else meta.latency_ms,
        outcome=outcome,
        error_code=error_code,
    )


async def _fail_stale(
    session: AsyncSession, conversation: Conversation, turn: Turn, now: datetime
) -> None:
    """A `running` turn whose producer is gone: failed, and sealed when it is a message."""
    turn.status = "failed"
    turn.finished_at = now
    turn.final_event = stream_error(_UNAVAILABLE).model_dump(mode="json")
    if turn.kind == "message":
        await seal_failed_turn(session, conversation, turn, now)
    await AssistantRepo.add_ai_call(
        session,
        _call_row(
            turn,
            "error",
            error_code=_UNAVAILABLE,
            latency_ms=(now - turn.started_at) // _MS,
            meta=None,
        ),
    )


def _text_parts(message: dict[str, Any]) -> list[tuple[Literal["user", "assistant"], str]]:
    """The user prompts and assistant texts of one stored message (tool traffic is skipped)."""
    out: list[tuple[Literal["user", "assistant"], str]] = []
    kind = message.get("kind")
    for part in message.get("parts") or []:
        if not isinstance(part, dict):
            continue
        content = part.get("content")
        if kind == "request" and part.get("part_kind") == "user-prompt":
            text = (
                content
                if isinstance(content, str)
                else " ".join(c for c in content or [] if isinstance(c, str))
            )
            out.append(("user", text))
        elif kind == "response" and part.get("part_kind") == "text" and isinstance(content, str):
            out.append(("assistant", content))
    return out


def _when(message: dict[str, Any], fallback: datetime) -> datetime:
    stamps = [message.get("timestamp")] + [
        p.get("timestamp") for p in message.get("parts") or [] if isinstance(p, dict)
    ]
    for raw in stamps:
        if isinstance(raw, str):
            try:
                parsed = datetime.fromisoformat(raw)
            except ValueError:
                continue
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
    return fallback


def render_messages(
    rows: list[Any], feedback: dict[UUID, FeedbackOut] | None = None
) -> list[ChatMessageOut]:
    out: list[ChatMessageOut] = []
    thumbs = feedback or {}
    for row in rows:
        at = _when(row.content, row.created_at)
        texts = _text_parts(row.content)
        if row.content.get("kind") == "response":
            # One rule at every layer: the answer is the text of the response that ends the run,
            # joined with a blank line as the model's own `text` is. Text before a tool call is
            # narration: the live view drops it (`tool_start`), so the history does too.
            if any(
                isinstance(p, dict) and p.get("part_kind") == "tool-call"
                for p in row.content.get("parts") or []
            ):
                continue
            joined = "\n\n".join(t for _, t in texts if t)
            if joined:
                out.append(
                    ChatMessageOut(
                        id=None if joined in _SEALS else row.id,
                        role="assistant",
                        text=joined,
                        at=at,
                        feedback=thumbs.get(row.id),
                    )
                )
            continue
        out.extend(ChatMessageOut(id=row.id, role=r, text=t, at=at) for r, t in texts if t)
    return out


def _mint(principal: Principal, conversation_id: UUID, now: datetime, settings: Settings) -> str:
    claims = DelegationClaims(
        user_id=principal.user_id,
        tenant_id=principal.tenant_id,
        role=principal.role,
        conversation_id=conversation_id,
        exp=int(now.timestamp()) + settings.assistant_token_ttl_seconds,
    )
    try:
        return mint_token(claims, settings.assistant_token_secret.get_secret_value().encode())
    except ValueError as exc:  # no secret configured: the assistant cannot run
        raise ServiceUnavailable(_UNAVAILABLE, check="assistant_token_secret") from exc


def _fingerprint(body: DecisionsIn) -> str:
    """The decision set of a batch, order-free: stored on its turn to detect a reused key."""
    return json.dumps(sorted([d.tool_call_id, d.approved] for d in body.decisions))


def _wanted(approved: bool) -> str:
    return "approve" if approved else "deny"


def _outcome_of(result: ToolResult | None) -> dict[str, Any]:
    if result is None:  # approved, yet the run reported nothing about it
        return {"ok": False, "error_code": None, "document_number": None}
    return result.model_dump(mode="json", exclude={"tool_call_id"})


def _settle_batch(batch: list[PendingAction], results: list[ToolResult]) -> None:
    """Make the rows of a finished decision batch terminal (the only place that does)."""
    by_call = {r.tool_call_id: r for r in results}
    for row in batch:
        if row.decision == "deny":
            row.status = "denied"
            metrics.ACTIONS.labels("rejected").inc()
            continue
        result = by_call.get(row.tool_call_id)
        row.status = "completed" if result is not None and result.ok else "failed"
        row.outcome = _outcome_of(result)
        metrics.ACTIONS.labels("approved" if row.status == "completed" else "failed").inc()


async def _close_open_actions(
    session: AsyncSession, conversation: Conversation, now: datetime
) -> None:
    """Close what a new message leaves open: unanswered cards and lapsed leases.

    A card nobody approved is `superseded` ("cancelled"). An approved one whose lease lapsed
    may have been executed, so it is `failed` with an unknown outcome, never "cancelled" (R38).
    Each tool call gets its stored return here, so the history is valid before the model runs.
    """
    for action in await AssistantRepo.open_actions(session, conversation.id, now):
        if action.decision == "approve":
            action.status = "failed"
            action.outcome = {"unknown": True}
            metrics.ACTIONS.labels("unknown").inc()
            content = unknown_return(action.tool, action.tool_call_id, now)
        else:
            action.status = "superseded"
            content = superseded_return(action.tool, action.tool_call_id, now)
        await AssistantRepo.add_messages(
            session,
            tenant_id=conversation.tenant_id,
            conversation_id=conversation.id,
            turn=action.turn,
            contents=[content],
        )


async def _settle_from_error(
    session: AsyncSession,
    turn: Turn,
    batch: list[PendingAction],
    results: list[ToolResult],
    now: datetime,
) -> None:
    """A decision run failed after executing some writes: settle those approved rows.

    Their outcome is known, so they must not lapse into "unknown". Each gets a stored tool
    return so the history stays valid; the other rows of the batch stay `executing`.
    """
    by_call = {r.tool_call_id: r for r in results}
    for row in batch:
        result = by_call.get(row.tool_call_id)
        if row.decision != "approve" or result is None:
            continue
        row.status = "completed" if result.ok else "failed"
        row.outcome = _outcome_of(result)
        metrics.ACTIONS.labels("approved" if result.ok else "failed").inc()
        await AssistantRepo.add_messages(
            session,
            tenant_id=turn.tenant_id,
            conversation_id=turn.conversation_id,
            turn=row.turn,
            contents=[settled_return(row.tool, row.tool_call_id, result, now)],
        )


def _release_batch(batch: list[PendingAction]) -> None:
    """Give a batch's still-leased cards back: the ai-service refused the turn before any write.

    Without this the cards would stay `executing` until the lease lapsed and then count as
    "unknown", although nothing ran. The user decides again (with a new `Idempotency-Key`).
    """
    for row in batch:
        if row.status == "executing":
            row.status = "pending"
            row.decision = None
            row.executing_until = None
            row.decision_key = None


async def _settle_unexecuted(
    session: AsyncSession,
    turn: Turn,
    batch: list[PendingAction],
    now: datetime,
    *,
    in_flight: frozenset[str],
    code: str,
) -> None:
    """A decision run failed and its outcome is known: release every row that cannot have run.

    A denied row ran nothing. An approved row without a result whose tool is not in flight never
    started (the service reports every write it starts), so it is `failed` with the run's code:
    the card shows it and the conversation unlocks at once. A row whose tool was started and not
    reported finished may have run: it keeps its lease (the unknown rule, R38).
    """
    for row in batch:
        if row.status != "executing":
            continue
        if row.decision == "deny":
            row.status = "denied"
            content = denied_return(row.tool, row.tool_call_id, now)
        elif row.tool in in_flight:
            continue
        else:
            result = ToolResult(tool_call_id=row.tool_call_id, ok=False, error_code=code)
            row.status = "failed"
            row.outcome = _outcome_of(result)
            content = settled_return(row.tool, row.tool_call_id, result, now)
        await AssistantRepo.add_messages(
            session,
            tenant_id=turn.tenant_id,
            conversation_id=turn.conversation_id,
            turn=row.turn,
            contents=[content],
        )


def _error_call(code: str) -> CallOutcome:
    return "model_unavailable" if code == "assistant.model_unavailable" else "error"


def _check_batch(
    rows: list[PendingAction], body: DecisionsIn, now: datetime
) -> list[PendingAction]:
    """The open rows of the turn if `body` decides exactly them and each may start; else raise."""
    open_rows = [r for r in rows if r.status in ("pending", "executing")]
    ids = [d.tool_call_id for d in body.decisions]
    requested = set(ids)
    open_ids = {r.tool_call_id for r in open_rows}
    if len(ids) != len(requested):
        raise Unprocessable("assistant.batch_incomplete")
    if not requested or requested != open_ids:
        known = {r.tool_call_id for r in rows}
        if requested and requested <= known and requested - open_ids:
            raise Conflict("assistant.action_not_pending")
        raise Unprocessable("assistant.batch_incomplete")
    verdicts = [can_start(r.status, r.executing_until, r.expires_at, now) for r in open_rows]
    if "expired" in verdicts:
        raise Conflict("assistant.action_expired")
    wanted = {d.tool_call_id: _wanted(d.approved) for d in body.decisions}
    # A retry cannot change a decision that is already stored.
    if "not_pending" in verdicts or any(
        r.decision is not None and r.decision != wanted[r.tool_call_id] for r in open_rows
    ):
        raise Conflict("assistant.action_not_pending")
    return open_rows


class AssistantService:
    # ---- conversations ----------------------------------------------------------------

    @staticmethod
    async def create_conversation(uow: UnitOfWork, actor: Actor) -> ConversationOut:
        p = actor.principal
        row = await AssistantRepo.add_conversation(
            uow.session, tenant_id=p.tenant_id, user_id=p.user_id
        )
        return ConversationOut.model_validate(row)

    @staticmethod
    async def list_conversations(uow: UnitOfWork, actor: Actor) -> list[ConversationOut]:
        rows = await AssistantRepo.recent_conversations(
            uow.session, actor.principal.user_id, _LIST_LIMIT
        )
        return [ConversationOut.model_validate(r) for r in rows]

    @staticmethod
    async def get_conversation(
        uow: UnitOfWork, actor: Actor, conversation_id: UUID
    ) -> ConversationDetailOut:
        session = uow.session
        conv = await AssistantRepo.get_conversation(session, conversation_id)
        if conv is None or conv.user_id != actor.principal.user_id:
            raise _not_found()
        thumbs = {
            f.message_id: FeedbackOut(
                rating="up" if f.rating == "up" else "down", comment=f.comment
            )
            for f in await AssistantRepo.feedback_of_user(
                session, conversation_id, actor.principal.user_id
            )
        }
        messages = render_messages(
            list(await AssistantRepo.messages(session, conversation_id)), thumbs
        )
        # A turn still streaming has not stored its prompt yet: show it so a reopened panel
        # is not missing the user's last message.
        for turn in await AssistantRepo.running_turns(session, conversation_id):
            if turn.kind == "message" and turn.user_text:
                messages.append(
                    ChatMessageOut(role="user", text=turn.user_text, at=turn.started_at)
                )
        pending = await AssistantRepo.visible_actions(session, conversation_id, conv.turn_count)
        return ConversationDetailOut(
            id=conv.id,
            title=conv.title,
            messages=messages,
            pending=[action_out(a) for a in pending],
        )

    # ---- turns ------------------------------------------------------------------------

    @staticmethod
    async def start_turn(
        uow: UnitOfWork,
        actor: Actor,
        conversation_id: UUID,
        key: UUID,
        body: MessageIn,
        *,
        settings: Settings,
    ) -> TurnStart:
        session = uow.session
        p = actor.principal
        conv = await AssistantRepo.get_conversation(session, conversation_id, lock=True)
        if conv is None or conv.user_id != p.user_id:
            raise _not_found()
        now = utcnow()

        # An already used key: replay its outcome (the same message), or say it is running.
        existing = await AssistantRepo.turn_by_key(session, conversation_id, key)
        if existing is not None:
            if existing.kind != "message" or existing.user_text != body.text:
                raise Unprocessable("idempotency.mismatch")
            if existing.status == "running" and not await _reap(
                session, conv, existing, now, settings
            ):
                raise Conflict("assistant.turn_in_progress")
            return Replay(
                existing.final_event or stream_error(_UNAVAILABLE).model_dump(mode="json")
            )

        # One request at a time per conversation; a crashed one is failed and sealed.
        running = await AssistantRepo.running_turns(session, conversation_id)
        for turn in running:
            if not await _reap(session, conv, turn, now, settings):
                raise Conflict("assistant.turn_in_progress")

        # Actions still executing under their lease belong to a batch that may yet run.
        if await AssistantRepo.has_live_lease(session, conversation_id, now):
            raise Conflict("assistant.turn_in_progress")

        midnight = datetime(now.year, now.month, now.day, tzinfo=UTC)
        used = await AssistantRepo.count_message_turns_since(session, p.user_id, midnight)
        if used >= settings.assistant_max_turns_per_day:
            metrics.DAILY_LIMIT_HITS.inc()
            raise TooManyRequests("assistant.daily_limit")

        # Open approval cards die with the new message; their tool calls get a stored return
        # in this same transaction, so the history is valid before the model is called.
        await _close_open_actions(session, conv, now)

        conv.turn_count += 1
        if conv.title is None:
            conv.title = _title_from(body.text)
        turn_row = await AssistantRepo.add_turn(
            session,
            Turn(
                tenant_id=conv.tenant_id,
                conversation_id=conversation_id,
                turn=conv.turn_count,
                kind="message",
                user_text=body.text,
                client_key=key,
                status="running",
                started_at=now,
                heartbeat_at=await AssistantRepo.liveness_now(session),
            ),
        )
        rows = [
            MessageRow(m.turn, m.seq, m.content)
            for m in await AssistantRepo.messages(session, conversation_id)
        ]
        history = trim_to_turns(rows, settings.assistant_history_turns)
        token = _mint(p, conversation_id, now, settings)
        return Started(
            turn_id=turn_row.id,
            principal=p,
            conversation_id=conversation_id,
            kind="message",
            request=ChatRequest(history=history, message=body.text, page=body.page, token=token),
        )

    @staticmethod
    async def start_decisions(
        uow: UnitOfWork,
        actor: Actor,
        conversation_id: UUID,
        key: UUID,
        body: DecisionsIn,
        *,
        settings: Settings,
    ) -> TurnStart:
        """Open a decision turn: every action of the batch is leased (`executing`) together.

        Nothing becomes terminal here; `finish_turn` settles the rows, so a retry after a
        failed resume finds the whole batch again.
        """
        session = uow.session
        p = actor.principal
        conv = await AssistantRepo.get_conversation(session, conversation_id, lock=True)
        if conv is None or conv.user_id != p.user_id:
            raise _not_found()
        now = utcnow()

        existing = await AssistantRepo.turn_by_key(session, conversation_id, key)
        if existing is not None:
            if existing.kind != "decision" or (
                existing.turn,
                existing.user_text,
            ) != (body.turn, _fingerprint(body)):
                raise Unprocessable("idempotency.mismatch")
            if existing.status == "running" and not await _reap(
                session, conv, existing, now, settings
            ):
                raise Conflict("assistant.turn_in_progress")
            return Replay(
                existing.final_event or stream_error(_UNAVAILABLE).model_dump(mode="json")
            )

        running = await AssistantRepo.running_turns(session, conversation_id)
        live = [t for t in running if await _alive(session, t, now, settings)]
        if any(t.kind == "message" for t in live):
            raise Conflict("assistant.turn_in_progress")

        # The state of the actions decides first (so a second batch for rows that are already
        # leased is `not_pending`), the live decision turn after.
        rows = await AssistantRepo.actions_of_turn(session, conversation_id, body.turn)
        open_rows = _check_batch(rows, body, now)
        wanted = {d.tool_call_id: _wanted(d.approved) for d in body.decisions}
        if live or await AssistantRepo.has_live_lease(session, conversation_id, now):
            raise Conflict("assistant.turn_in_progress")
        for turn in running:  # a crashed producer: its turn is failed (a decision is never sealed)
            if not await _reap(session, conv, turn, now, settings):
                raise Conflict("assistant.turn_in_progress")

        lease = now + timedelta(seconds=settings.assistant_lease_seconds)
        for row in open_rows:
            row.status = "executing"
            row.decision = wanted[row.tool_call_id]
            row.executing_until = lease
            row.decision_key = key
        turn_row = await AssistantRepo.add_turn(
            session,
            Turn(
                tenant_id=conv.tenant_id,
                conversation_id=conversation_id,
                turn=body.turn,
                kind="decision",
                user_text=_fingerprint(body),
                client_key=key,
                status="running",
                started_at=now,
                heartbeat_at=await AssistantRepo.liveness_now(session),
            ),
        )
        stored = [
            MessageRow(m.turn, m.seq, m.content)
            for m in await AssistantRepo.messages(session, conversation_id)
        ]
        history = trim_to_turns(stored, settings.assistant_history_turns)
        decisions = [
            Decision(
                tool_call_id=r.tool_call_id,
                approved=r.decision == "approve",
                conversation_id=conversation_id,
                bound_versions=dict(r.bound_versions) if r.decision == "approve" else {},
            )
            for r in open_rows
        ]
        token = _mint(p, conversation_id, now, settings)
        return Started(
            turn_id=turn_row.id,
            principal=p,
            conversation_id=conversation_id,
            kind="decision",
            request=ResumeRequest(history=history, decisions=decisions, token=token),
        )

    @staticmethod
    async def finish_turn(  # noqa: PLR0915  # one match arm per outcome, each a few lines
        sessions: async_sessionmaker[AsyncSession],
        principal: Principal,
        turn_id: UUID,
        outcome: Outcome,
        meta: TurnMeta,
        *,
        settings: Settings,
    ) -> dict[str, Any]:
        """Store a turn's outcome in one short transaction; returns the event for the browser.

        A turn that is no longer `running` (it was failed as stale while its producer hung) is
        left alone and its stored event returned.
        """
        async with UnitOfWork(sessions, principal.tenant_id) as uow:
            session = uow.session
            found = await AssistantRepo.get_turn(session, turn_id)
            if found is None:
                msg = f"turn {turn_id} does not exist"
                raise LookupError(msg)
            conv = await AssistantRepo.get_conversation(session, found.conversation_id, lock=True)
            turn = await AssistantRepo.get_turn(session, turn_id)  # re-read under the lock
            if conv is None or turn is None:
                msg = f"conversation of turn {turn_id} does not exist"
                raise LookupError(msg)
            now = utcnow()
            if turn.status != "running":
                # Failed as stale although its producer was alive: the writes it ran still have
                # their outcome. Rows of its batch that are still `executing` are settled from it.
                if turn.kind == "decision" and isinstance(
                    outcome, Done | ApprovalRequired | ErrorEvent
                ):
                    late = await AssistantRepo.batch_actions(
                        session, turn.conversation_id, turn.client_key
                    )
                    await _settle_from_error(session, turn, late, outcome.results, now)
                return turn.final_event or stream_error(_UNAVAILABLE).model_dump(mode="json")
            batch = (
                await AssistantRepo.batch_actions(session, turn.conversation_id, turn.client_key)
                if turn.kind == "decision"
                else []
            )
            event: dict[str, Any]
            call: CallOutcome
            error_code: str | None = None
            call_meta: CallMeta | None = None
            match outcome:
                case Done():
                    await AssistantRepo.add_messages(
                        session,
                        tenant_id=turn.tenant_id,
                        conversation_id=turn.conversation_id,
                        turn=turn.turn,
                        contents=outcome.new_messages,
                    )
                    _settle_batch(batch, outcome.results)
                    event = StreamDone(
                        text=outcome.text, invalidates=outcome.invalidates
                    ).model_dump(mode="json")
                    turn.status, call, call_meta = "done", "ok", outcome.meta
                case ApprovalRequired():
                    await AssistantRepo.add_messages(
                        session,
                        tenant_id=turn.tenant_id,
                        conversation_id=turn.conversation_id,
                        turn=turn.turn,
                        contents=outcome.new_messages,
                    )
                    _settle_batch(batch, outcome.results)
                    expires = now + timedelta(seconds=settings.assistant_action_ttl_seconds)
                    rows = [
                        PendingAction(
                            tenant_id=turn.tenant_id,
                            conversation_id=turn.conversation_id,
                            turn=turn.turn,
                            tool_call_id=a.tool_call_id,
                            tool=a.tool,
                            args=a.args,
                            preview=a.preview.model_dump(mode="json"),
                            bound_versions=dict(a.preview.bound_versions),
                            invalidates=list(a.preview.invalidates),
                            status="pending",
                            expires_at=expires,
                        )
                        for a in outcome.actions
                    ]
                    await AssistantRepo.add_actions(session, rows)
                    metrics.ACTIONS.labels("proposed").inc(len(rows))
                    event = StreamApprovalRequired(
                        actions=[action_out(r) for r in rows], invalidates=outcome.invalidates
                    ).model_dump(mode="json")
                    turn.status, call, call_meta = "awaiting_approval", "ok", outcome.meta
                case ErrorEvent():
                    event = stream_error(outcome.code).model_dump(mode="json")
                    turn.status, error_code, call_meta = "failed", outcome.code, outcome.meta
                    await _settle_from_error(session, turn, batch, outcome.results, now)
                    if not outcome.started:  # refused before anything ran: decide again
                        _release_batch(batch)
                    await _settle_unexecuted(
                        session, turn, batch, now, in_flight=meta.in_flight, code=outcome.code
                    )
                    call = _error_call(outcome.code)
                case Interrupted():
                    event = stream_error(outcome.code).model_dump(mode="json")
                    turn.status, error_code, call = "failed", outcome.code, outcome.reason
                    if outcome.reason == "circuit_open":  # nothing was sent: no write can have run
                        await _settle_unexecuted(
                            session, turn, batch, now, in_flight=frozenset(), code=outcome.code
                        )
                case Cancelled():
                    event = StreamCancelled().model_dump(mode="json")
                    turn.status, call = "cancelled", "cancelled"
            if turn.status in ("failed", "cancelled") and turn.kind == "message":
                await seal_failed_turn(
                    session, conv, turn, now, cancelled=turn.status == "cancelled"
                )
            turn.final_event = event
            turn.finished_at = now
            await AssistantRepo.add_ai_call(
                session,
                _call_row(
                    turn, call, error_code=error_code, latency_ms=meta.latency_ms, meta=call_meta
                ),
            )
            return event

    # ---- liveness, cancel -------------------------------------------------------------

    @staticmethod
    async def heartbeat(
        sessions: async_sessionmaker[AsyncSession], principal: Principal, turn_id: UUID
    ) -> bool | None:
        """Stamp the turn's heartbeat in its own short transaction.

        Returns whether a cancel was requested, or None once the turn is no longer `running`.
        """
        async with UnitOfWork(sessions, principal.tenant_id) as uow:
            return await AssistantRepo.beat(uow.session, turn_id)

    @staticmethod
    async def cancel(
        uow: UnitOfWork, actor: Actor, conversation_id: UUID, *, settings: Settings
    ) -> tuple[CancelOut, list[UUID]]:
        """Ask the running message turn to stop; returns the answer and the turns to stop here.

        A decision batch is never cancelled: its approved writes may be executing, and only the
        lease / unknown rule governs them (409 `assistant.cancel_not_allowed`). A running turn
        whose producer stopped beating is failed and sealed at once instead.
        """
        session = uow.session
        conv = await AssistantRepo.get_conversation(session, conversation_id, lock=True)
        if conv is None or conv.user_id != actor.principal.user_id:
            raise _not_found()
        now = utcnow()
        running = await AssistantRepo.running_turns(session, conversation_id)
        live = [t for t in running if await _alive(session, t, now, settings)]
        if any(t.kind == "decision" for t in live):
            raise Conflict("assistant.cancel_not_allowed")
        for turn in running:
            if turn not in live:
                await _reap(session, conv, turn, now, settings)
        live = [t for t in live if t.status == "running"]
        for turn in live:
            turn.cancel_requested = True
        status: Literal["cancelling", "idle"] = "cancelling" if live else "idle"
        return CancelOut(status=status), [t.id for t in live]

    # ---- feedback ---------------------------------------------------------------------

    @staticmethod
    async def set_feedback(
        uow: UnitOfWork,
        actor: Actor,
        conversation_id: UUID,
        message_id: UUID,
        body: FeedbackIn,
    ) -> FeedbackOut:
        """Store (or change) the user's thumbs on an assistant answer, with its prompt/model."""
        session = uow.session
        p = actor.principal
        conv = await AssistantRepo.get_conversation(session, conversation_id)
        if conv is None or conv.user_id != p.user_id:
            raise _not_found()
        message = await AssistantRepo.message_by_id(session, conversation_id, message_id)
        if message is None or not _is_answer(message.content):
            raise AppError("assistant.message_not_found", 404)
        comment = (body.comment or "").strip()[:_FEEDBACK_COMMENT_CHARS] or None
        call = await AssistantRepo.answering_call(session, conversation_id, message.created_at)
        row = await AssistantRepo.get_feedback(session, message_id, p.user_id)
        if row is None:
            await AssistantRepo.add_feedback(
                session,
                Feedback(
                    tenant_id=conv.tenant_id,
                    conversation_id=conversation_id,
                    message_id=message_id,
                    user_id=p.user_id,
                    rating=body.rating,
                    comment=comment,
                    prompt_version=None if call is None else call.prompt_version,
                    model=None if call is None else call.model,
                ),
            )
        else:
            row.rating, row.comment = body.rating, comment
            row.prompt_version = None if call is None else call.prompt_version
            row.model = None if call is None else call.model
            await session.flush()
        return FeedbackOut(rating=body.rating, comment=comment)

    @staticmethod
    async def clear_feedback(
        uow: UnitOfWork, actor: Actor, conversation_id: UUID, message_id: UUID
    ) -> None:
        session = uow.session
        p = actor.principal
        conv = await AssistantRepo.get_conversation(session, conversation_id)
        if conv is None or conv.user_id != p.user_id:
            raise _not_found()
        row = await AssistantRepo.get_feedback(session, message_id, p.user_id)
        if row is not None:
            await AssistantRepo.delete_feedback(session, row)

    # ---- privacy: delete and retention ------------------------------------------------

    @staticmethod
    async def delete_conversation(
        uow: UnitOfWork, actor: Actor, conversation_id: UUID, *, settings: Settings
    ) -> None:
        """Hard-delete the user's conversation with everything under it (audited).

        Refused (409 `assistant.turn_in_progress`) while a turn streams or an approved action is
        leased: deleting under a running write would lose its outcome. The audit row carries no
        message text, only the turn count.
        """
        session = uow.session
        conv = await AssistantRepo.get_conversation(session, conversation_id, lock=True)
        if conv is None or conv.user_id != actor.principal.user_id:
            raise _not_found()
        now = utcnow()
        running = await AssistantRepo.running_turns(session, conversation_id)
        live = [t for t in running if await _alive(session, t, now, settings)]
        if live or await AssistantRepo.has_live_lease(session, conversation_id, now):
            raise Conflict("assistant.turn_in_progress")
        await AuditService.record(
            uow,
            entity=AuditEntity.conversation,
            entity_id=conversation_id,
            action=AuditAction.delete,
            diff={"turn_count": {"from": conv.turn_count, "to": None}},
            actor=actor,
        )
        await AssistantRepo.delete_conversation(session, conversation_id)

    @staticmethod
    async def purge_older_than(
        sessions: async_sessionmaker[AsyncSession],
        tenant_id: UUID,
        *,
        now: datetime,
        days: int,
        batch: int = 200,
    ) -> PurgeResult:
        """Delete the tenant's conversations idle for `days` days, and `ai_call` rows that old.

        Conversations go in batches of `batch`, each in its own transaction, with their messages,
        turns, actions and feedback. Nothing is logged but the counts.
        """
        cutoff = now - timedelta(days=days)
        conversations = messages = 0
        while True:
            async with UnitOfWork(sessions, tenant_id) as uow:
                ids = await AssistantRepo.idle_conversation_ids(uow.session, cutoff, batch)
                if not ids:
                    break
                messages += await AssistantRepo.count_messages(uow.session, ids)
                await AssistantRepo.delete_conversations(uow.session, ids, cutoff)
                conversations += len(ids)
        async with UnitOfWork(sessions, tenant_id) as uow:
            calls = await AssistantRepo.delete_calls_before(uow.session, cutoff)
        return PurgeResult(conversations=conversations, messages=messages, ai_calls=calls)


def _is_answer(content: dict[str, Any]) -> bool:
    """Is this stored message a model response that carries text (an answer to rate)?"""
    texts = [t for r, t in _text_parts(content) if r == "assistant" and t]
    narration = any(
        isinstance(p, dict) and p.get("part_kind") == "tool-call"
        for p in content.get("parts") or []
    )
    joined = "\n\n".join(texts)
    return (
        content.get("kind") == "response" and bool(texts) and not narration and joined not in _SEALS
    )

"""Data access for the assistant tables; RLS scopes every query to the bound tenant."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, cast

from sqlalchemy import and_, delete, func, or_, select, update

from app.modules.assistant.models import (
    AiCall,
    Conversation,
    Feedback,
    Message,
    PendingAction,
    Turn,
)
from app.platform.clock import clock_overridden, utcnow

if TYPE_CHECKING:
    from datetime import datetime
    from uuid import UUID

    from sqlalchemy.ext.asyncio import AsyncSession


class AssistantRepo:
    # ---- conversations ----------------------------------------------------------------

    @staticmethod
    async def add_conversation(
        session: AsyncSession, *, tenant_id: UUID, user_id: UUID
    ) -> Conversation:
        row = Conversation(tenant_id=tenant_id, user_id=user_id, turn_count=0)
        session.add(row)
        await session.flush()
        return row

    @staticmethod
    async def get_conversation(
        session: AsyncSession, conversation_id: UUID, *, lock: bool = False
    ) -> Conversation | None:
        stmt = select(Conversation).where(Conversation.id == conversation_id)
        if lock:
            # The conversation row is the lock that serialises turns and decision batches.
            stmt = stmt.with_for_update().execution_options(populate_existing=True)
        return await session.scalar(stmt)

    @staticmethod
    async def recent_conversations(
        session: AsyncSession, user_id: UUID, limit: int
    ) -> list[Conversation]:
        stmt = (
            select(Conversation)
            .where(Conversation.user_id == user_id)
            .order_by(Conversation.updated_at.desc(), Conversation.id.desc())
            .limit(limit)
        )
        return list(await session.scalars(stmt))

    # ---- turns ------------------------------------------------------------------------

    @staticmethod
    async def turn_by_key(session: AsyncSession, conversation_id: UUID, key: UUID) -> Turn | None:
        return await session.scalar(
            select(Turn).where(Turn.conversation_id == conversation_id, Turn.client_key == key)
        )

    @staticmethod
    async def get_turn(session: AsyncSession, turn_id: UUID) -> Turn | None:
        return await session.get(Turn, turn_id, populate_existing=True)

    @staticmethod
    async def running_turns(session: AsyncSession, conversation_id: UUID) -> list[Turn]:
        stmt = (
            select(Turn)
            .where(Turn.conversation_id == conversation_id, Turn.status == "running")
            .order_by(Turn.started_at)
        )
        return list(await session.scalars(stmt))

    @staticmethod
    async def count_message_turns_since(
        session: AsyncSession, user_id: UUID, since: datetime
    ) -> int:
        stmt = (
            select(func.count())
            .select_from(Turn)
            .join(
                Conversation,
                (Conversation.tenant_id == Turn.tenant_id)
                & (Conversation.id == Turn.conversation_id),
            )
            .where(
                Conversation.user_id == user_id,
                Turn.kind == "message",
                Turn.started_at >= since,
            )
        )
        return int(await session.scalar(stmt) or 0)

    @staticmethod
    async def add_turn(session: AsyncSession, turn: Turn) -> Turn:
        session.add(turn)
        await session.flush()
        return turn

    @staticmethod
    async def liveness_now(session: AsyncSession) -> datetime:
        """The clock heartbeats are stamped and judged with: the database's, so API hosts whose
        own clocks differ agree (a test clock, when set, replaces it)."""
        if clock_overridden():
            return utcnow()
        return cast("datetime", await session.scalar(select(func.now())))

    @staticmethod
    async def beat(session: AsyncSession, turn_id: UUID) -> bool | None:
        """Stamp a `running` turn's heartbeat: its `cancel_requested`, or None if not running."""
        stamp = utcnow() if clock_overridden() else func.now()
        stmt = (
            update(Turn)
            .where(Turn.id == turn_id, Turn.status == "running")
            .values(heartbeat_at=stamp)
            .returning(Turn.cancel_requested)
        )
        return await session.scalar(stmt)

    @staticmethod
    async def fail_if_stale(session: AsyncSession, turn_id: UUID, cutoff: datetime) -> bool:
        """Atomically fail a `running` turn whose last beat is at or before `cutoff`.

        False when a beat landed in the meantime (the producer is alive after all)."""
        stmt = (
            update(Turn)
            .where(
                Turn.id == turn_id,
                Turn.status == "running",
                func.coalesce(Turn.heartbeat_at, Turn.started_at) <= cutoff,
            )
            .values(status="failed")
            .returning(Turn.id)
        )
        return await session.scalar(stmt) is not None

    # ---- messages ---------------------------------------------------------------------

    @staticmethod
    async def add_messages(
        session: AsyncSession,
        *,
        tenant_id: UUID,
        conversation_id: UUID,
        turn: int,
        contents: list[dict[str, Any]],
    ) -> None:
        """Append `contents` under logical turn `turn`, after the conversation's last `seq`.

        The caller holds the conversation lock, so `max(seq) + 1` cannot collide.
        """
        last = await session.scalar(
            select(func.coalesce(func.max(Message.seq), 0)).where(
                Message.conversation_id == conversation_id
            )
        )
        seq = int(last or 0)
        for content in contents:
            seq += 1
            session.add(
                Message(
                    tenant_id=tenant_id,
                    conversation_id=conversation_id,
                    turn=turn,
                    seq=seq,
                    content=content,
                )
            )
        await session.flush()

    @staticmethod
    async def messages(session: AsyncSession, conversation_id: UUID) -> list[Message]:
        stmt = (
            select(Message)
            .where(Message.conversation_id == conversation_id)
            .order_by(Message.turn, Message.seq)
        )
        return list(await session.scalars(stmt))

    # ---- pending actions --------------------------------------------------------------

    @staticmethod
    async def open_actions(
        session: AsyncSession, conversation_id: UUID, now: datetime
    ) -> list[PendingAction]:
        """Every `pending` action and every `executing` one whose lease has lapsed (`<= now`)."""
        stmt = (
            select(PendingAction)
            .where(
                PendingAction.conversation_id == conversation_id,
                or_(
                    PendingAction.status == "pending",
                    (PendingAction.status == "executing") & (PendingAction.executing_until <= now),
                ),
            )
            .order_by(PendingAction.turn, PendingAction.created_at, PendingAction.id)
        )
        return list(await session.scalars(stmt))

    @staticmethod
    async def actions_of_turn(
        session: AsyncSession, conversation_id: UUID, turn: int
    ) -> list[PendingAction]:
        """Every action of logical turn `turn`, locked: the rows a decision batch settles."""
        stmt = (
            select(PendingAction)
            .where(PendingAction.conversation_id == conversation_id, PendingAction.turn == turn)
            .order_by(PendingAction.created_at, PendingAction.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return list(await session.scalars(stmt))

    @staticmethod
    async def has_live_lease(session: AsyncSession, conversation_id: UUID, now: datetime) -> bool:
        """Is any action of the conversation being executed under a lease that has not lapsed?"""
        stmt = (
            select(func.count())
            .select_from(PendingAction)
            .where(
                PendingAction.conversation_id == conversation_id,
                PendingAction.status == "executing",
                PendingAction.executing_until > now,
            )
        )
        return bool(await session.scalar(stmt))

    @staticmethod
    async def batch_actions(
        session: AsyncSession, conversation_id: UUID, decision_key: UUID
    ) -> list[PendingAction]:
        """The `executing` rows of the decision batch that was started with `decision_key`."""
        stmt = (
            select(PendingAction)
            .where(
                PendingAction.conversation_id == conversation_id,
                PendingAction.decision_key == decision_key,
                PendingAction.status == "executing",
            )
            .order_by(PendingAction.created_at, PendingAction.id)
        )
        return list(await session.scalars(stmt))

    @staticmethod
    async def visible_actions(
        session: AsyncSession, conversation_id: UUID, turn_count: int
    ) -> list[PendingAction]:
        """The cards a client shows: `pending`, `executing` (leased or lapsed), and the `failed`
        ones of the latest turn (no newer message has started), so a failure is visible."""
        stmt = (
            select(PendingAction)
            .where(
                PendingAction.conversation_id == conversation_id,
                or_(
                    PendingAction.status.in_(("pending", "executing")),
                    and_(PendingAction.status == "failed", PendingAction.turn >= turn_count),
                ),
            )
            .order_by(PendingAction.created_at, PendingAction.id)
        )
        return list(await session.scalars(stmt))

    @staticmethod
    async def add_actions(session: AsyncSession, rows: list[PendingAction]) -> None:
        session.add_all(rows)
        await session.flush()

    # ---- ai calls ---------------------------------------------------------------------

    @staticmethod
    async def add_ai_call(session: AsyncSession, row: AiCall) -> None:
        session.add(row)
        await session.flush()

    # ---- feedback ---------------------------------------------------------------------

    @staticmethod
    async def message_by_id(
        session: AsyncSession, conversation_id: UUID, message_id: UUID
    ) -> Message | None:
        return await session.scalar(
            select(Message).where(
                Message.id == message_id, Message.conversation_id == conversation_id
            )
        )

    @staticmethod
    async def answering_call(
        session: AsyncSession, conversation_id: UUID, since: datetime
    ) -> AiCall | None:
        """The first successful call of the conversation at or after `since` (it stored it)."""
        stmt = (
            select(AiCall)
            .where(
                AiCall.conversation_id == conversation_id,
                AiCall.outcome == "ok",
                AiCall.created_at >= since,
            )
            .order_by(AiCall.created_at, AiCall.id)
            .limit(1)
        )
        return await session.scalar(stmt)

    @staticmethod
    async def feedback_of_user(
        session: AsyncSession, conversation_id: UUID, user_id: UUID
    ) -> list[Feedback]:
        stmt = select(Feedback).where(
            Feedback.conversation_id == conversation_id, Feedback.user_id == user_id
        )
        return list(await session.scalars(stmt))

    @staticmethod
    async def get_feedback(
        session: AsyncSession, message_id: UUID, user_id: UUID
    ) -> Feedback | None:
        return await session.scalar(
            select(Feedback).where(Feedback.message_id == message_id, Feedback.user_id == user_id)
        )

    @staticmethod
    async def add_feedback(session: AsyncSession, row: Feedback) -> None:
        session.add(row)
        await session.flush()

    @staticmethod
    async def delete_feedback(session: AsyncSession, row: Feedback) -> None:
        await session.delete(row)
        await session.flush()

    # ---- deleting and retention -------------------------------------------------------

    @staticmethod
    async def delete_conversation(session: AsyncSession, conversation_id: UUID) -> None:
        """Hard delete; messages, turns, actions and feedback cascade, `ai_call` keeps its row
        (no text) with a null conversation."""
        await session.execute(delete(Conversation).where(Conversation.id == conversation_id))

    @staticmethod
    async def idle_conversation_ids(
        session: AsyncSession, cutoff: datetime, limit: int
    ) -> list[UUID]:
        """Conversations with no activity since `cutoff` (no update, no turn started after it)."""
        newer_turn = (
            select(Turn.id)
            .where(
                Turn.conversation_id == Conversation.id,
                or_(Turn.started_at >= cutoff, Turn.status == "running"),
            )
            .exists()
        )
        stmt = (
            select(Conversation.id)
            .where(Conversation.updated_at < cutoff, ~newer_turn)
            .order_by(Conversation.updated_at)
            .limit(limit)
            .with_for_update(skip_locked=True)  # a conversation a turn is starting on is not idle
        )
        return list(await session.scalars(stmt))

    @staticmethod
    async def count_messages(session: AsyncSession, conversation_ids: list[UUID]) -> int:
        stmt = (
            select(func.count())
            .select_from(Message)
            .where(Message.conversation_id.in_(conversation_ids))
        )
        return int(await session.scalar(stmt) or 0)

    @staticmethod
    async def delete_conversations(
        session: AsyncSession, conversation_ids: list[UUID], cutoff: datetime
    ) -> None:
        await session.execute(
            delete(Conversation).where(
                Conversation.id.in_(conversation_ids), Conversation.updated_at < cutoff
            )
        )

    @staticmethod
    async def delete_calls_before(session: AsyncSession, cutoff: datetime) -> int:
        result = await session.execute(delete(AiCall).where(AiCall.created_at < cutoff))
        return int(getattr(result, "rowcount", 0) or 0)

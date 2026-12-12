"""Data access for the assistant tables; RLS scopes every query to the bound tenant."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from sqlalchemy import func, or_, select

from app.modules.assistant.models import AiCall, Conversation, Message, PendingAction, Turn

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
    async def visible_actions(session: AsyncSession, conversation_id: UUID) -> list[PendingAction]:
        """The cards a client shows: `pending`, and `executing` (leased or lapsed)."""
        stmt = (
            select(PendingAction)
            .where(
                PendingAction.conversation_id == conversation_id,
                PendingAction.status.in_(("pending", "executing")),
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

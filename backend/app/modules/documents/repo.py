from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy import (
    ColumnElement,
    DateTime,
    Numeric,
    Row,
    Text,
    Uuid,
    column,
    delete,
    exists,
    func,
    select,
    table,
)
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.documents.models import AdjustmentReason, Document, DocumentLine
from app.modules.documents.schemas import DocumentFilters
from app.platform.clock import utcnow

if TYPE_CHECKING:
    from app.modules.ledger.types import MovePlan

_QTY = Numeric(18, 6)

# Core stub for the ledger's `stock_move` (read-only here; no import of ledger models).
_stock_move = table(
    "stock_move",
    column("id", Uuid),
    column("item_id", Uuid),
    column("document_id", Uuid),
    column("line_id", Uuid),
    column("qty_base", _QTY),
    column("qty_display", _QTY),
    column("uom_code", Text),
    column("uom_factor_snapshot", _QTY),
    column("location_from_id", Uuid),
    column("location_to_id", Uuid),
    column("reason_code", Text),
    column("user_id", Uuid),
    column("occurred_at", DateTime(timezone=True)),
    column("reverses_move_id", Uuid),
)


class AdjustmentReasonRepo:
    """Data access for `adjustment_reason`; RLS scopes every query to the bound tenant."""

    @staticmethod
    async def list(session: AsyncSession) -> list[AdjustmentReason]:
        result = await session.scalars(
            select(AdjustmentReason).order_by(AdjustmentReason.sort, AdjustmentReason.code)
        )
        return list(result)

    @staticmethod
    async def get(session: AsyncSession, code: str) -> AdjustmentReason | None:
        return await session.scalar(select(AdjustmentReason).where(AdjustmentReason.code == code))

    @staticmethod
    async def insert_missing(
        session: AsyncSession,
        tenant_id: UUID,
        defaults: tuple[tuple[str, str, bool, int], ...],
    ) -> None:
        """Insert the default rows that do not exist yet; existing rows are left untouched."""
        now = utcnow()
        await session.execute(
            insert(AdjustmentReason)
            .values(
                [
                    {
                        "tenant_id": tenant_id,
                        "code": code,
                        "name_he": name_he,
                        "requires_note": requires_note,
                        "is_active": True,
                        "sort": sort,
                        "created_at": now,
                        "updated_at": now,
                    }
                    for code, name_he, requires_note, sort in defaults
                ]
            )
            .on_conflict_do_nothing()
        )


class DocumentRepo:
    """Data access for `document` / `document_line`; RLS scopes every query to the tenant."""

    @staticmethod
    async def get(
        session: AsyncSession, document_id: UUID, *, for_update: bool = False
    ) -> Document | None:
        stmt = select(Document).where(Document.id == document_id)
        if for_update:
            stmt = stmt.with_for_update().execution_options(populate_existing=True)
        return await session.scalar(stmt)

    @staticmethod
    async def lines(session: AsyncSession, document_id: UUID) -> list[DocumentLine]:
        result = await session.scalars(
            select(DocumentLine)
            .where(DocumentLine.document_id == document_id)
            .order_by(DocumentLine.line_no)
        )
        return list(result)

    @staticmethod
    async def line_count(session: AsyncSession, document_id: UUID) -> int:
        found = await session.scalar(
            select(func.count()).where(DocumentLine.document_id == document_id)
        )
        return int(found or 0)

    @staticmethod
    async def delete_lines(session: AsyncSession, document_id: UUID) -> None:
        await session.execute(delete(DocumentLine).where(DocumentLine.document_id == document_id))

    @staticmethod
    async def moves(session: AsyncSession, document_id: UUID) -> list[Row[Any]]:
        stmt = (
            select(_stock_move)
            .where(_stock_move.c.document_id == document_id)
            .order_by(_stock_move.c.id)
        )
        return list((await session.execute(stmt)).all())

    @staticmethod
    async def stamp_lines(session: AsyncSession, moves: Sequence[MovePlan]) -> None:
        """Freeze the posting values on each move's line (spec 5.4: set at post, never
        re-read): `qty_base`, `uom_factor_snapshot`, `location_from_id`, `location_to_id`."""
        if not moves:
            return
        by_id = {m.line_id: m for m in moves}
        if len(by_id) != len(moves):
            msg = "stamp_lines expects one move per line; a line_id repeats"
            raise ValueError(msg)
        rows = await session.scalars(select(DocumentLine).where(DocumentLine.id.in_(by_id)))
        for line in rows:
            m = by_id[line.id]
            line.qty_base = m.qty_base
            line.uom_factor_snapshot = m.uom_factor_snapshot
            line.location_from_id = m.location_from_id
            line.location_to_id = m.location_to_id
        await session.flush()

    @staticmethod
    async def receipt_with_ref(
        session: AsyncSession, partner_id: UUID, external_ref: str, *, exclude: UUID | None
    ) -> UUID | None:
        """A non-cancelled receipt of `partner_id` with the same `lower(external_ref)`
        (the predicate of `document_receipt_external_ref_uq`)."""
        stmt = select(Document.id).where(
            Document.kind == "receipt",
            Document.status != "cancelled",
            Document.partner_id == partner_id,
            func.lower(Document.external_ref) == func.lower(external_ref),
        )
        if exclude is not None:
            stmt = stmt.where(Document.id != exclude)
        return await session.scalar(stmt.limit(1))

    @staticmethod
    async def list(
        session: AsyncSession, filters: DocumentFilters, before: UUID | None, limit: int
    ) -> list[tuple[Document, int]]:
        """`(Document, line_count)` rows, newest first (D20); `limit + 1` to detect more."""
        line_count = (
            select(func.count())
            .where(DocumentLine.document_id == Document.id)
            .correlate(Document)
            .scalar_subquery()
        )
        where: list[ColumnElement[bool]] = []
        if filters.kind is not None:
            where.append(Document.kind == filters.kind)
        if filters.status is not None:
            where.append(Document.status == filters.status)
        if filters.partner_id is not None:
            where.append(Document.partner_id == filters.partner_id)
        if filters.item_id is not None:
            where.append(
                exists().where(
                    DocumentLine.document_id == Document.id,
                    DocumentLine.item_id == filters.item_id,
                )
            )
        if filters.occurred_from is not None:
            where.append(Document.occurred_at >= filters.occurred_from)
        if filters.occurred_to is not None:
            where.append(Document.occurred_at < filters.occurred_to)
        if before is not None:
            where.append(Document.id < before)
        stmt = (
            select(Document, line_count.label("line_count"))
            .where(*where)
            .order_by(Document.id.desc())
            .limit(limit + 1)
        )
        return [(row[0], int(row[1])) for row in (await session.execute(stmt)).all()]

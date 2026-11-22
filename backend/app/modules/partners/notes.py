"""Notes on customers and suppliers (backlog D2, migration 0008)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select

from app.modules.identity.schemas import Actor
from app.modules.identity.service import IdentityService
from app.modules.partners.models import PartnerNote
from app.modules.partners.repo import CustomerRepo, SupplierRepo
from app.modules.partners.schemas import NoteIn, NoteOut, PartnerKind
from app.platform.clock import utcnow
from app.platform.db import UnitOfWork
from app.platform.errors import NotFound
from app.platform.pagination import Page, PageParams, apply_cursor, page_from_rows


async def _require_partner(uow: UnitOfWork, kind: PartnerKind, partner_id: UUID) -> None:
    repo = CustomerRepo if kind == "customer" else SupplierRepo
    if await repo.get(uow.session, partner_id) is None:
        raise NotFound(kind)


def _owner(kind: PartnerKind, partner_id: UUID) -> dict[str, UUID | None]:
    return {
        "customer_id": partner_id if kind == "customer" else None,
        "supplier_id": partner_id if kind == "supplier" else None,
    }


class PartnerNoteService:
    @staticmethod
    async def list(
        uow: UnitOfWork, kind: PartnerKind, partner_id: UUID, page: PageParams
    ) -> Page[NoteOut]:
        """The partner's live notes, newest first (keyset on the time-ordered id)."""
        await _require_partner(uow, kind, partner_id)
        column = PartnerNote.customer_id if kind == "customer" else PartnerNote.supplier_id
        stmt = select(PartnerNote).where(column == partner_id, PartnerNote.deleted_at.is_(None))
        rows = list(
            await uow.session.scalars(apply_cursor(stmt, PartnerNote.id, page, descending=True))
        )
        shown = page_from_rows(rows, page.limit, lambda n: n.id)
        names = await IdentityService.display_names(uow, {n.author_user_id for n in shown.items})
        return Page(
            items=[_out(n, names.get(n.author_user_id)) for n in shown.items],
            next_cursor=shown.next_cursor,
        )

    @staticmethod
    async def create(
        uow: UnitOfWork, actor: Actor, kind: PartnerKind, partner_id: UUID, data: NoteIn
    ) -> NoteOut:
        await _require_partner(uow, kind, partner_id)
        note = PartnerNote(
            tenant_id=actor.principal.tenant_id,
            body=data.body,
            author_user_id=actor.principal.user_id,
            **_owner(kind, partner_id),
        )
        uow.session.add(note)
        await uow.session.flush()
        names = await IdentityService.display_names(uow, {note.author_user_id})
        return _out(note, names.get(note.author_user_id))

    @staticmethod
    async def delete(uow: UnitOfWork, kind: PartnerKind, partner_id: UUID, note_id: UUID) -> None:
        """Soft delete; a note that is gone (or belongs to another partner) is 404."""
        await _require_partner(uow, kind, partner_id)
        note = await uow.session.get(PartnerNote, note_id)
        owner = note and (note.customer_id if kind == "customer" else note.supplier_id)
        if note is None or owner != partner_id or note.deleted_at is not None:
            raise NotFound("note")
        note.deleted_at = utcnow()
        await uow.session.flush()


def _out(note: PartnerNote, author: str | None) -> NoteOut:
    return NoteOut(
        id=note.id,
        body=note.body,
        author_user_id=note.author_user_id,
        author_name=author,
        created_at=note.created_at,
    )

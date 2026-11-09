"""Per-(tenant, kind) sequential document numbers (spec 5.4; ADR 0002)."""

from __future__ import annotations

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert

from app.modules.documents.models import DocumentCounter
from app.platform.db import UnitOfWork
from app.platform.doc_numbers import display_number

__all__ = ["allocate", "display_number"]  # display_number moved to platform


async def allocate(uow: UnitOfWork, kind: str) -> int:
    """Take the next number of `kind` for the bound tenant.

    Creates the counter row if absent, locks it `FOR UPDATE` until the transaction ends
    (so concurrent posts serialise here and a rollback consumes no number), returns the
    current value and increments it.
    """
    tenant_id = uow.tenant_id
    if tenant_id is None:
        msg = "numbering.allocate needs a UnitOfWork bound to a tenant"
        raise RuntimeError(msg)
    session = uow.session
    await session.execute(
        insert(DocumentCounter)
        .values(tenant_id=tenant_id, kind=kind, next_number=1)
        .on_conflict_do_nothing()
    )
    number = await session.scalar(
        select(DocumentCounter.next_number)
        .where(DocumentCounter.tenant_id == tenant_id, DocumentCounter.kind == kind)
        .with_for_update()
    )
    if number is None:  # pragma: no cover - the row was just inserted or already existed
        msg = "document_counter row vanished"
        raise RuntimeError(msg)
    await session.execute(
        update(DocumentCounter)
        .where(DocumentCounter.tenant_id == tenant_id, DocumentCounter.kind == kind)
        .values(next_number=number + 1)
    )
    return number

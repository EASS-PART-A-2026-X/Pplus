"""What the ledger needs from the document side to post (plan D10, ADR 0002).

The ledger owns the posting transaction (spec 7.3) but must not import the documents,
catalog or tenant modules. It therefore declares this port; `documents.service`
implements it. The port is generic in the three document-side types the ledger only
passes through: the tenant context, the locked document and the plan input.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Protocol
from uuid import UUID

if TYPE_CHECKING:
    from app.modules.identity.schemas import Actor
    from app.modules.ledger.types import LocationIndex, MovePlan
    from app.platform.db import UnitOfWork


class TenantScoped(Protocol):
    """The part of the tenant context the ledger reads itself."""

    @property
    def tenant_id(self) -> UUID: ...


class LockedDocument(Protocol):
    """The part of a locked document the ledger reads itself."""

    @property
    def id(self) -> UUID: ...

    @property
    def kind(self) -> str: ...

    @property
    def occurred_at(self) -> datetime: ...


class PostingPort[CtxT: TenantScoped, DocT: LockedDocument, PlanT](Protocol):
    """Document-side steps of spec 7.3, called by `LedgerService.post_document` in order."""

    async def lock(self, uow: UnitOfWork, doc_id: UUID) -> DocT:
        """`SELECT ... FOR UPDATE` the document (404 `not_found` when missing)."""
        ...

    def assert_postable(self, doc: DocT, ctx: CtxT, *, expected_version: int) -> None:
        """State, version, approval, lines and active-item guards."""
        ...

    async def snapshot(self, uow: UnitOfWork, doc: DocT) -> PlanT:
        """Factors read now (every (item, uom) must still be defined) plus the checks that
        need the database (duplicate delivery note)."""
        ...

    def plan(self, doc: PlanT, ctx: CtxT, locations: LocationIndex) -> list[MovePlan]:
        """The moves of the document (spec 7.2)."""
        ...

    def assert_not_negative(
        self,
        on_hand: Decimal,
        delta: Decimal,
        *,
        location_kind: str,
        ctx: CtxT,
        item_id: UUID,
        location_id: UUID,
    ) -> None:
        """422 `stock.negative` when an internal balance would go below zero."""
        ...

    async def allocate_number(self, uow: UnitOfWork, kind: str) -> int:
        """The next number of `kind` (counter row locked `FOR UPDATE`)."""
        ...

    async def stamp_lines(self, uow: UnitOfWork, moves: Sequence[MovePlan]) -> None:
        """Write `qty_base`, `uom_factor_snapshot` and the locations onto the lines (one
        move per line)."""
        ...

    async def mark_posted(
        self,
        uow: UnitOfWork,
        actor: Actor,
        doc: DocT,
        number: int,
        item_ids: list[UUID],
        *,
        now: datetime,
    ) -> None:
        """Status, number, `posted_at = now` (the posting's one timestamp), `posted_by`,
        version + 1, audit `post`, `document.posted`."""
        ...

    async def reorder_points(
        self, uow: UnitOfWork, item_ids: Sequence[UUID]
    ) -> dict[UUID, Decimal]:
        """`{item_id: reorder_point}` in base units (D14)."""
        ...

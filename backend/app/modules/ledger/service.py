"""Ledger services: locations (spec 5.5, 6.6; plan D20, D22), posting (spec 7.3, D10),
rebuild/checks (spec 7.4)."""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from datetime import datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Final, Literal
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from app.modules.ledger import balances
from app.modules.ledger.models import BalanceCheck, Location
from app.modules.ledger.ports import LockedDocument, PostingPort, TenantScoped
from app.modules.ledger.rebuild import compute_drift
from app.modules.ledger.repo import LedgerRepo, LocationQueries, LocationRepo
from app.modules.ledger.schemas import (
    BalanceCheckOut,
    LocationFilters,
    LocationIn,
    LocationOut,
    LocationPatch,
)
from app.modules.ledger.types import (
    BalanceRow,
    LocationIndex,
    OriginalMove,
    PostResult,
    SlotAddress,
)
from app.modules.outbox.events import BalanceDrift, ItemLowStock
from app.modules.outbox.service import OutboxService
from app.platform.clock import utcnow
from app.platform.db_errors import lock_not_available
from app.platform.errors import Conflict, NotFound, Unprocessable
from app.platform.ids import uuid7
from app.platform.messages import DEFAULT_LOCATIONS
from app.platform.pagination import Page

if TYPE_CHECKING:
    from app.modules.identity.schemas import Actor
    from app.platform.db import UnitOfWork

# ADR 0002 / R48: the longest a posting waits for a row another in-flight posting holds
# (e.g. a balance row with an uncommitted UPDATE, which `INSERT ... ON CONFLICT DO NOTHING`
# waits on); then SQLSTATE 55P03 -> 409 `stock.busy`. Transaction-local (`SET LOCAL`).
_LOCK_TIMEOUT: Final = text("SET LOCAL lock_timeout = '2s'")

# `GET /admin/ledger/checks` returns the newest checks only (spec §6.6, D20).
CHECKS_LIMIT: Final = 20


class LocationService:
    @staticmethod
    async def ensure_defaults(uow: UnitOfWork, tenant_id: UUID) -> None:
        """Insert the four default locations that are missing (idempotent)."""
        await LocationRepo.insert_missing(uow.session, tenant_id, DEFAULT_LOCATIONS)

    @staticmethod
    async def list(uow: UnitOfWork, filters: LocationFilters | None = None) -> Page[LocationOut]:
        """Active locations (default first); `include_retired` adds retired ones."""
        f = filters or LocationFilters()
        rows = await LocationQueries.list_filtered(uow.session, f.parent_id, f.include_retired)
        return Page(items=[LocationOut.model_validate(r) for r in rows])

    @staticmethod
    async def get(uow: UnitOfWork, location_id: UUID) -> LocationOut:
        row = await LocationQueries.get(uow.session, location_id)
        if row is None:
            raise NotFound("location")
        return LocationOut.model_validate(row)

    @staticmethod
    async def create(
        uow: UnitOfWork,
        actor: Actor,  # noqa: ARG004  # uniform mutating-service signature (D8)
        data: LocationIn,
    ) -> LocationOut:
        """A new internal location (a warehouse when `parent_id` is null). The parent must be
        an active internal location (locked so it cannot be retired meanwhile)."""
        if data.parent_id is not None:
            parent = await LocationQueries.get(uow.session, data.parent_id, for_update=True)
            _assert_usable(parent, data.parent_id)
        row = Location(
            id=uuid7(),
            tenant_id=_tenant(uow),
            parent_id=data.parent_id,
            kind="internal",
            name=data.name,
            code=data.code,
        )
        uow.session.add(row)
        await uow.session.flush()
        await uow.session.refresh(row)
        return LocationOut.model_validate(row)

    @staticmethod
    async def patch(
        uow: UnitOfWork,
        actor: Actor,  # noqa: ARG004  # uniform mutating-service signature (D8)
        location_id: UUID,
        data: LocationPatch,
    ) -> LocationOut:
        """Rename / recode / retire / reactivate (backlog W2).

        Default and system locations and rack slots (owned by their layout) -> 409
        `location.protected`. Retiring takes the location and every active descendant with
        it and is refused with 409 `location.not_empty` while any of them holds stock.
        Reactivating needs an active parent.
        """
        row = await LocationQueries.get(uow.session, location_id, for_update=True)
        if row is None:
            raise NotFound("location")
        if row.is_default or row.is_system or row.rack_id is not None:
            raise Conflict("location.protected", detail=str(location_id))
        fields = data.model_dump(exclude_unset=True)
        if "name" in fields:
            row.name = fields["name"]
        if "code" in fields:
            row.code = fields["code"]
        active = fields.get("is_active")
        if active is False and row.is_active:
            await LocationService._retire_subtree(uow, row)
        elif active is True and not row.is_active:
            if row.parent_id is not None:
                parent = await LocationQueries.get(uow.session, row.parent_id, for_update=True)
                _assert_usable(parent, row.parent_id)
            row.is_active = True
            row.retired_at = None
        await uow.session.flush()
        await uow.session.refresh(row)
        return LocationOut.model_validate(row)

    @staticmethod
    async def _retire_subtree(uow: UnitOfWork, root: Location) -> None:
        ids = await LocationQueries.subtree_ids(uow.session, root.id)
        rows = await LocationQueries.lock_many(uow.session, ids)
        active = [r for r in rows if r.is_active]
        _assert_empty(await LocationQueries.stocked(uow.session, [r.id for r in active]))
        now = utcnow()
        for r in active:
            r.is_active = False
            r.retired_at = now

    @staticmethod
    async def require_warehouse(
        uow: UnitOfWork, location_id: UUID, *, for_update: bool
    ) -> LocationOut:
        """An active internal root location (backlog W8): 404 when missing, else 422
        `location.not_warehouse`."""
        row = await LocationQueries.get(uow.session, location_id, for_update=for_update)
        if row is None:
            raise NotFound("location")
        if row.kind != "internal" or row.parent_id is not None or not row.is_active:
            raise Unprocessable("location.not_warehouse", detail=str(location_id))
        return LocationOut.model_validate(row)

    @staticmethod
    async def active_slots(uow: UnitOfWork, warehouse_id: UUID) -> dict[SlotAddress, UUID]:
        """`{(rack_id, level, bay): location_id}` of the warehouse's active slots."""
        rows = await LocationQueries.slots(uow.session, warehouse_id, for_update=False)
        return {_address(r): r.id for r in rows if r.is_active}

    @staticmethod
    async def sync_slots(
        uow: UnitOfWork, warehouse_id: UUID, wanted: Mapping[SlotAddress, str]
    ) -> dict[SlotAddress, UUID]:
        """Make the warehouse's active slots exactly `wanted` (`address -> code`).

        New addresses become new `internal` child locations (name = code); a retired slot
        whose address comes back is reactivated (same id, so its history continues); slots
        no longer wanted are retired, refused with 409 `location.not_empty` while one holds
        stock. Codes/names follow the rack code. The caller holds the warehouse row
        `FOR UPDATE`; the slots are locked in id order. Returns the active slots.
        """
        rows = await LocationQueries.slots(uow.session, warehouse_id, for_update=True)
        by_address = {_address(r): r for r in rows}
        dropped = [r for a, r in by_address.items() if r.is_active and a not in wanted]
        _assert_empty(await LocationQueries.stocked(uow.session, [r.id for r in dropped]))
        now = utcnow()
        for r in dropped:
            r.is_active = False
            r.retired_at = now
        tenant_id = _tenant(uow)
        out: dict[SlotAddress, UUID] = {}
        for address, code in wanted.items():
            found = by_address.get(address)
            if found is None:
                found = Location(
                    id=uuid7(),
                    tenant_id=tenant_id,
                    parent_id=warehouse_id,
                    kind="internal",
                    name=code,
                    code=code,
                    rack_id=address.rack_id,
                    level=address.level,
                    bay=address.bay,
                )
                uow.session.add(found)
            else:
                if not found.is_active:
                    found.is_active = True
                    found.retired_at = None
                if found.code != code:
                    found.code = code
                    found.name = code
            out[address] = found.id
        await uow.session.flush()
        return out

    @staticmethod
    async def check_usable(
        uow: UnitOfWork, ids: Iterable[UUID], *, internal_only: bool = True, lock: bool = False
    ) -> None:
        """Every id is an existing, active location (404 `not_found` / 422
        `location.inactive`), internal unless `internal_only=False` (422
        `location.not_internal`). `lock` takes `FOR SHARE` in id order, so a concurrent
        retire waits for the posting (and the posting for the retire)."""
        wanted = sorted(set(ids))
        found = {r.id: r for r in await LocationQueries.lookup(uow.session, wanted, for_share=lock)}
        for location_id in wanted:
            r = found.get(location_id)
            if r is None:
                raise NotFound("location")
            if internal_only and r.kind != "internal":
                raise Unprocessable("location.not_internal", detail=str(location_id))
            if not r.is_active:
                raise Unprocessable("location.inactive", detail=str(location_id))

    @staticmethod
    async def balances(
        uow: UnitOfWork, location_id: UUID, *, item_id: UUID | None, include_children: bool
    ) -> Sequence[BalanceRow]:
        """Non-zero on-hand per item and location at `location_id` (and, by default, at
        every location below it), lots summed, base units (backlog W3)."""
        if await LocationQueries.get(uow.session, location_id) is None:
            raise NotFound("location")
        ids = (
            await LocationQueries.subtree_ids(uow.session, location_id)
            if include_children
            else [location_id]
        )
        return await LocationQueries.balances(uow.session, ids, item_id)

    @staticmethod
    async def index(uow: UnitOfWork) -> LocationIndex:
        """The default internal location and the three system locations, by id."""
        rows = await LocationRepo.list(uow.session)
        default = next((r.id for r in rows if r.is_default), None)
        system = {r.kind: r.id for r in rows if r.is_system}
        try:
            supplier, customer, adjustment = (
                system["supplier"],
                system["customer"],
                system["adjustment"],
            )
        except KeyError as exc:
            msg = f"tenant has no system location of kind {exc.args[0]!r}"
            raise RuntimeError(msg) from exc
        if default is None:
            msg = "tenant has no default internal location"
            raise RuntimeError(msg)
        return LocationIndex(
            default_internal=default,
            supplier=supplier,
            customer=customer,
            adjustment=adjustment,
            kind_of={r.id: r.kind for r in rows},
        )


def _tenant(uow: UnitOfWork) -> UUID:
    if uow.tenant_id is None:
        msg = "this operation needs a UnitOfWork bound to a tenant"
        raise RuntimeError(msg)
    return uow.tenant_id


def _address(row: Location) -> SlotAddress:
    if row.rack_id is None or row.level is None or row.bay is None:  # pragma: no cover
        msg = f"location {row.id} is not a slot"
        raise RuntimeError(msg)
    return SlotAddress(row.rack_id, row.level, row.bay)


def _assert_usable(row: Location | None, location_id: UUID) -> None:
    if row is None:
        raise NotFound("location")
    if row.kind != "internal":
        raise Unprocessable("location.not_internal", detail=str(location_id))
    if not row.is_active:
        raise Unprocessable("location.inactive", detail=str(location_id))


def _assert_empty(stocked: Mapping[UUID, list[UUID]]) -> None:
    """409 `location.not_empty` naming the first stocked location and its items."""
    if not stocked:
        return
    location_id = min(stocked)
    raise Conflict(
        "location.not_empty",
        detail=str(location_id),
        extra={
            "location_id": str(location_id),
            "item_ids": [str(i) for i in stocked[location_id]],
        },
    )


class LedgerService:
    """Ledger writes and checks; the only writer of `stock_balance`, `stock_move` and
    `item_stat`."""

    @staticmethod
    async def post_document[C: TenantScoped, D: LockedDocument, P](
        uow: UnitOfWork,
        ctx: C,
        actor: Actor,
        doc_id: UUID,
        *,
        version: int,
        port: PostingPort[C, D, P],
    ) -> PostResult:
        """Post a document in the caller's transaction (spec 7.3, ADR 0002).

        Lock order: document -> balances (sorted keys) -> document counter -> item_stat.
        From the balance step on, waits are bounded by `lock_timeout` (2 s). A lock
        collision anywhere in the block (SQLSTATE 55P03: `NOWAIT` or `lock_timeout`, the
        same code whatever exception class the driver uses) becomes `409 stock.busy`;
        the request's UnitOfWork then rolls everything back and the idempotency claim is
        released, so the client may retry with the same key.
        """
        try:
            return await LedgerService._post(uow, ctx, actor, doc_id, version=version, port=port)
        except DBAPIError as exc:
            if lock_not_available(exc):
                raise Conflict("stock.busy") from exc
            raise

    @staticmethod
    async def _post[C: TenantScoped, D: LockedDocument, P](
        uow: UnitOfWork,
        ctx: C,
        actor: Actor,
        doc_id: UUID,
        *,
        version: int,
        port: PostingPort[C, D, P],
    ) -> PostResult:
        session = uow.session
        doc = await port.lock(uow, doc_id)  # 1. SELECT ... FOR UPDATE
        port.assert_postable(doc, ctx, expected_version=version)  # 2. guards
        pdoc = await port.snapshot(uow, doc)  # 3. factors now (+ uom / duplicate-ref checks)
        locations = await LocationService.index(uow)
        moves = port.plan(pdoc, ctx, locations)  # 4. plan
        deltas = balances.aggregate_by_balance_key(ctx.tenant_id, moves)  # 5. sorted keys
        keys = list(deltas)
        now = utcnow()  # one timestamp for the whole posting
        await session.execute(_LOCK_TIMEOUT)  # bound every later wait (R48)
        await balances.ensure_rows(session, keys, now)  # 6. upsert
        on_hand = await balances.lock(session, keys)  # 7. FOR UPDATE NOWAIT, sorted
        for key, delta in deltas.items():  # 8. guard (internal only) + apply
            port.assert_not_negative(
                on_hand[key],
                delta,
                location_kind=locations.kind_of[key.location_id],
                ctx=ctx,
                item_id=key.item_id,
                location_id=key.location_id,
            )
            await balances.apply(session, key, delta, now)
        number = await port.allocate_number(uow, doc.kind)  # 9. counter FOR UPDATE
        move_ids = [  # 10. moves + line stamps
            await LedgerRepo.insert_move(
                session,
                m,
                tenant_id=ctx.tenant_id,
                document_id=doc.id,
                user_id=actor.principal.user_id,
                occurred_at=doc.occurred_at,
                idempotency_key=f"{doc.id}:{m.line_id}",
            )
            for m in moves
        ]
        await port.stamp_lines(uow, moves)
        item_ids = sorted({m.item_id for m in moves})
        low = await LedgerService.refresh_stats(  # 11. item_stat (internal only)
            uow, item_ids, await port.reorder_points(uow, item_ids), now
        )
        await port.mark_posted(uow, actor, doc, number, item_ids, now=now)  # 12. + audit, outbox
        for event in low:  # 13. items that became low
            await OutboxService.emit(uow, event)
        return PostResult(document_id=doc.id, number=number, move_ids=move_ids)

    @staticmethod
    async def moves_for_document(uow: UnitOfWork, document_id: UUID) -> list[OriginalMove]:
        """The moves of a posted document, ordered by their line's `line_no` (what a
        reversal mirrors, D11)."""
        return await LedgerRepo.moves_for_document(uow.session, document_id)

    @staticmethod
    async def refresh_stats(
        uow: UnitOfWork,
        item_ids: Sequence[UUID],
        reorder_points: Mapping[UUID, Decimal],
        now: datetime,
    ) -> list[ItemLowStock]:
        """Recompute `item_stat` of the items; set/clear `low_since` on a reorder-point
        crossing and return one `ItemLowStock` per item that just became low (spec 7.3)."""
        if uow.tenant_id is None:
            msg = "LedgerService.refresh_stats needs a tenant-bound UnitOfWork"
            raise RuntimeError(msg)
        rows = await LedgerRepo.refresh_stats(uow.session, item_ids, now)
        changes, became_low = balances.low_stock_changes(rows, reorder_points, now)
        await LedgerRepo.set_low_since(uow.session, uow.tenant_id, changes)
        available = {r.item_id: r.available for r in rows}
        return [
            ItemLowStock(
                item_id=item_id,
                available=available[item_id],
                reorder_point=reorder_points[item_id],
            )
            for item_id in became_low
        ]

    @staticmethod
    async def rebuild(
        uow: UnitOfWork,
        actor: Actor,  # noqa: ARG004  # uniform mutating-service signature (D8); no audit entity
        triggered_by: Literal["manual", "scheduled"] = "manual",
    ) -> BalanceCheckOut:
        """Spec §7.4: compare the ledger with `stock_balance`, record a `balance_check`, emit
        `balance.drift` when anything differs. Never corrects `stock_balance`."""
        if uow.tenant_id is None:
            msg = "LedgerService.rebuild needs a tenant-bound UnitOfWork"
            raise RuntimeError(msg)
        drift = await compute_drift(uow.session)
        check = BalanceCheck(
            tenant_id=uow.tenant_id,
            run_at=utcnow(),
            drift=[d.model_dump(mode="json") for d in drift],
            drift_count=len(drift),
            triggered_by=triggered_by,
        )
        uow.session.add(check)
        await uow.session.flush()
        if drift:
            await OutboxService.emit(uow, BalanceDrift(check_id=check.id, drift_count=len(drift)))
        return BalanceCheckOut.model_validate(check)

    @staticmethod
    async def list_checks(uow: UnitOfWork) -> Page[BalanceCheckOut]:
        """The newest `CHECKS_LIMIT` checks, newest first (D20: no cursor)."""
        stmt = (
            select(BalanceCheck)
            .order_by(BalanceCheck.run_at.desc(), BalanceCheck.id.desc())
            .limit(CHECKS_LIMIT)
        )
        rows = await uow.session.scalars(stmt)
        return Page(items=[BalanceCheckOut.model_validate(r) for r in rows])

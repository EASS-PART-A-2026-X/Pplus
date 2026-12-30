"""Categories, units of measure and items (spec 6.3)."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import contextmanager
from decimal import Decimal
from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy.exc import IntegrityError

from app.modules.audit.service import AuditAction, AuditEntity, AuditService, diff
from app.modules.catalog.facets import SWATCHES
from app.modules.catalog.models import Category, Item, ItemUom, Uom
from app.modules.catalog.repo import CategoryRepo, ItemRepo, UomRepo
from app.modules.catalog.schemas import (
    CategoryIn,
    CategoryOut,
    CategoryPatch,
    FacetOption,
    FacetSample,
    ItemFacetsOut,
    ItemFilters,
    ItemIn,
    ItemOut,
    ItemPageParams,
    ItemPatch,
    ItemStatOut,
    ItemSummaryOut,
    UnitNodeOut,
    UnitsPut,
    UomIn,
    UomOut,
    UomPatch,
)
from app.modules.catalog.units import Rounding, UnitNodeIn, resolve_factors, to_display
from app.modules.ledger.schemas import (
    AvailabilityOut,
    ExplainNumber,
    ExplainRow,
    LocationQtyOut,
    StockMoveOut,
)
from app.modules.ledger.views import LedgerViews
from app.modules.outbox.events import ItemUpdated
from app.modules.outbox.service import OutboxService
from app.platform.clock import utcnow
from app.platform.db import UnitOfWork
from app.platform.db_errors import fk_violation, map_integrity_error
from app.platform.errors import Conflict, ErrorItem, NotFound, Unprocessable
from app.platform.messages import EXPLAIN_LABELS, message
from app.platform.pagination import Page, PageParams, page_from_rows

if TYPE_CHECKING:
    from sqlalchemy import Row

    from app.modules.identity.schemas import Actor


_CATEGORY_UNIQUE = {"uq_category_tenant_id_slug": "slug"}
_UOM_UNIQUE = {"uq_uom_tenant_id_code": "code"}
_ITEM_UNIQUE = {"item_sku_ci_uq": "sku", "item_barcode_uq": "barcode"}
_ITEM_IN_USE_HINT = "set is_active=false"


@contextmanager
def _map_errors(
    unique: Mapping[str, str] | None = None, in_use_code: str | None = None
) -> Iterator[None]:
    """Translate DB integrity errors raised inside the block; unknown ones propagate."""
    try:
        yield
    except IntegrityError as exc:
        mapped = map_integrity_error(exc, unique or {}, in_use_code)
        if mapped is None:
            raise
        raise mapped from exc


def _category_fields(row: Category) -> Mapping[str, object]:
    return {"slug": row.slug, "name_he": row.name_he, "name_en": row.name_en, "sort": row.sort}


def _uom_fields(row: Uom) -> Mapping[str, object]:
    return {
        "code": row.code,
        "name_he": row.name_he,
        "name_en": row.name_en,
        "precision": row.precision,
        "is_weight": row.is_weight,
    }


def _tenant(uow: UnitOfWork) -> UUID:
    if uow.tenant_id is None:
        msg = "this operation needs a UnitOfWork bound to a tenant"
        raise RuntimeError(msg)
    return uow.tenant_id


class CategoryService:
    @staticmethod
    async def list(uow: UnitOfWork) -> Page[CategoryOut]:
        rows = await CategoryRepo.list(uow.session)
        return Page(items=[CategoryOut.model_validate(r) for r in rows])

    @staticmethod
    async def _require(uow: UnitOfWork, category_id: UUID) -> Category:
        row = await CategoryRepo.get(uow.session, category_id)
        if row is None:
            raise NotFound("category")
        return row

    @staticmethod
    async def get(uow: UnitOfWork, category_id: UUID) -> CategoryOut:
        return CategoryOut.model_validate(await CategoryService._require(uow, category_id))

    @staticmethod
    async def create(uow: UnitOfWork, actor: Actor, data: CategoryIn) -> CategoryOut:
        row = Category(
            tenant_id=_tenant(uow),
            created_by=actor.principal.user_id,
            **data.model_dump(),
        )
        with _map_errors(_CATEGORY_UNIQUE):
            uow.session.add(row)
            await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.category,
            entity_id=row.id,
            action=AuditAction.create,
            diff=diff({}, _category_fields(row)),
            actor=actor,
        )
        return CategoryOut.model_validate(row)

    @staticmethod
    async def patch(
        uow: UnitOfWork, actor: Actor, category_id: UUID, data: CategoryPatch
    ) -> CategoryOut:
        row = await CategoryService._require(uow, category_id)
        before = dict(_category_fields(row))
        for field, value in data.model_dump(exclude_unset=True).items():
            setattr(row, field, value)
        with _map_errors(_CATEGORY_UNIQUE):
            await uow.session.flush()
        changes = diff(before, _category_fields(row))
        if changes:
            await AuditService.record(
                uow,
                entity=AuditEntity.category,
                entity_id=row.id,
                action=AuditAction.update,
                diff=changes,
                actor=actor,
            )
        await uow.session.refresh(row)
        return CategoryOut.model_validate(row)

    @staticmethod
    async def delete(uow: UnitOfWork, actor: Actor, category_id: UUID) -> None:
        row = await CategoryService._require(uow, category_id)
        before = _category_fields(row)
        with _map_errors(in_use_code="category.in_use"):
            await uow.session.delete(row)
            await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.category,
            entity_id=category_id,
            action=AuditAction.delete,
            diff=diff(before, {}),
            actor=actor,
        )


class UomService:
    @staticmethod
    async def list(uow: UnitOfWork) -> Page[UomOut]:
        rows = await UomRepo.list(uow.session)
        return Page(items=[UomOut.model_validate(r) for r in rows])

    @staticmethod
    async def _require(uow: UnitOfWork, code: str) -> Uom:
        row = await UomRepo.get(uow.session, code)
        if row is None:
            raise NotFound("uom")
        return row

    @staticmethod
    async def get(uow: UnitOfWork, code: str) -> UomOut:
        return UomOut.model_validate(await UomService._require(uow, code))

    @staticmethod
    async def create(uow: UnitOfWork, actor: Actor, data: UomIn) -> UomOut:
        row = Uom(tenant_id=_tenant(uow), **data.model_dump())
        with _map_errors(_UOM_UNIQUE):
            uow.session.add(row)
            await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.uom,
            entity_id=row.id,
            action=AuditAction.create,
            diff=diff({}, _uom_fields(row)),
            actor=actor,
        )
        return UomOut.model_validate(row)

    @staticmethod
    async def patch(uow: UnitOfWork, actor: Actor, code: str, data: UomPatch) -> UomOut:
        row = await UomService._require(uow, code)
        before = dict(_uom_fields(row))
        for field, value in data.model_dump(exclude_unset=True).items():
            setattr(row, field, value)
        await uow.session.flush()
        changes = diff(before, _uom_fields(row))
        if changes:
            await AuditService.record(
                uow,
                entity=AuditEntity.uom,
                entity_id=row.id,
                action=AuditAction.update,
                diff=changes,
                actor=actor,
            )
        await uow.session.refresh(row)
        return UomOut.model_validate(row)

    @staticmethod
    async def delete(uow: UnitOfWork, actor: Actor, code: str) -> None:
        row = await UomService._require(uow, code)
        before = _uom_fields(row)
        row_id = row.id
        with _map_errors(in_use_code="uom.in_use"):
            await uow.session.delete(row)
            await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.uom,
            entity_id=row_id,
            action=AuditAction.delete,
            diff=diff(before, {}),
            actor=actor,
        )


# --------------------------------------------------------------------------------------
# Items
# --------------------------------------------------------------------------------------

# Columns audited (and compared for `item.updated`) besides the JSON/array ones below.
_ITEM_SCALARS = (
    "sku",
    "name_he",
    "name_en",
    "category_id",
    "base_uom_code",
    "display_uom_code",
    "barcode",
    "reorder_point",
    "safety_stock",
    "lead_time_days",
    "reorder_policy",
    "is_active",
    "tracks_lots",
)
# ItemSummaryOut fields read straight off the ORM row.
_ITEM_OUT_FIELDS = tuple(f for f in ItemSummaryOut.model_fields if f != "stat")


def _item_fields(row: Item) -> dict[str, object]:
    fields: dict[str, object] = {f: getattr(row, f) for f in _ITEM_SCALARS}
    fields["spec"] = row.spec.model_dump(exclude_defaults=True)
    fields["price_tiers"] = [t.model_dump(exclude_none=True) for t in row.price_tiers]
    fields["sector_tags"] = list(row.sector_tags)
    return fields


def _unknown(loc: list[str | int]) -> ErrorItem:
    he, en = message("unknown")
    return {"loc": loc, "code": "unknown", "message_he": he, "message_en": en}


def _display_fn(row: Row[Any]) -> Callable[[Decimal], Decimal]:
    """Base quantity -> display unit with the item's current display factor, the uom
    precision and the display `item_uom.rounding`."""
    factor: Decimal | None = row.display_factor

    def shown(qty: Decimal) -> Decimal:
        if factor is None:  # pragma: no cover - the display unit is always a node
            return qty
        rounding = Rounding(row.display_rounding)
        return to_display(qty, factor, row.display_precision or 0, rounding)

    return shown


def _stat(row: Row[Any]) -> ItemStatOut:
    item: Item = row[0]
    shown = _display_fn(row)
    return ItemStatOut(
        on_hand=row.on_hand,
        reserved=row.reserved,
        available=row.available,
        on_hand_display=shown(row.on_hand),
        reserved_display=shown(row.reserved),
        available_display=shown(row.available),
        display_uom_code=item.display_uom_code,
        low_since=row.low_since,
    )


# Module-level aliases: inside `ItemService`, the name `list` is the `list` method.
_CodeLocs = list[tuple[str, list[str | int]]]
_UnitNodes = list[UnitNodeOut]


def _unit_code_locs(nodes: list[UnitNodeIn]) -> _CodeLocs:
    return [(n.uom_code, ["body", "units", i, "uom_code"]) for i, n in enumerate(nodes)]


def _summary_data(row: Row[Any]) -> dict[str, object]:
    """`ItemSummaryOut` fields of an `ItemRepo.get_item_row`/`list_rows` row."""
    item: Item = row[0]
    data: dict[str, object] = {f: getattr(item, f) for f in _ITEM_OUT_FIELDS}
    data["stat"] = _stat(row)
    return data


def _unit_fields(rows: Iterable[ItemUom]) -> list[dict[str, object]]:
    """An item's unit tree as audited (`{"units": {from, to}}`)."""
    return [
        {
            "uom_code": u.uom_code,
            "parent_uom_code": u.parent_uom_code,
            "factor_to_parent": u.factor_to_parent,
            "factor_to_base": u.factor_to_base,
            "rounding": u.rounding,
            "sort": u.sort,
        }
        for u in rows
    ]


_PUBLISH_FIELDS = ["is_published", "published_at"]

_SAMPLED = {"category", "size"}
_SWATCH_RANK = {name: i for i, (name, _) in enumerate(SWATCHES)}
_FACET_ORDER: dict[str, Callable[[FacetOption], Any]] = {
    "category": lambda o: o.value,
    "size": lambda o: (o.area or Decimal(0), o.value),
    "thickness": lambda o: ("thin", "mid", "thick").index(o.value),
    "color": lambda o: _SWATCH_RANK.get(o.value, len(_SWATCH_RANK)),
    "stock_state": lambda o: ("out", "low", "ok").index(o.value),
    "is_published": lambda o: o.value,
}


class ItemService:
    @staticmethod
    async def get(uow: UnitOfWork, item_id: UUID) -> ItemOut:
        row = await ItemRepo.get_item_row(uow.session, item_id)
        if row is None:
            raise NotFound("item")
        units = await ItemRepo.units(uow.session, item_id)
        data = _summary_data(row)
        data["units"] = [UnitNodeOut.model_validate(u) for u in units]
        return ItemOut.model_validate(data)

    @staticmethod
    async def list(
        uow: UnitOfWork, filters: ItemFilters, page: ItemPageParams
    ) -> tuple[Page[ItemSummaryOut], int]:
        """One cursor or numbered page (ascending id, D20, IF1) and the `X-Total-Count`."""
        rows = await ItemRepo.list_rows(uow.session, filters, page)
        out = page_from_rows(
            [ItemSummaryOut.model_validate(_summary_data(r)) for r in rows],
            page.limit,
            lambda i: i.id,
        )
        return out, await ItemRepo.count(uow.session, filters)

    @staticmethod
    async def facets(uow: UnitOfWork, filters: ItemFilters) -> ItemFacetsOut:
        """Faceted counts for the admin list (backlog IF1); options in the admin's display order."""
        rows = await ItemRepo.facet_counts(uow.session, filters)
        samples = await ItemRepo.samples(
            uow.session, (r.first_id for r in rows if r.facet in _SAMPLED)
        )
        groups: dict[str, list[FacetOption]] = {key: [] for key in _FACET_ORDER}
        for r in rows:
            item = samples.get(r.first_id) if r.facet in _SAMPLED else None
            groups[r.facet].append(
                FacetOption(
                    value=r.value,
                    count=r.count,
                    area=r.first_area if r.facet == "size" else None,
                    sample=FacetSample(item_id=item.id, name_he=item.name_he, spec=item.spec)
                    if item is not None
                    else None,
                )
            )
        for key, order in _FACET_ORDER.items():
            groups[key].sort(key=order)
        total = await ItemRepo.count(uow.session, filters)
        return ItemFacetsOut(total=total, **groups)

    @staticmethod
    async def _stock_row(uow: UnitOfWork, item_id: UUID) -> Row[Any]:
        row = await ItemRepo.get_item_row(uow.session, item_id)
        if row is None:
            raise NotFound("item")
        return row

    @staticmethod
    async def availability(uow: UnitOfWork, item_id: UUID) -> AvailabilityOut:
        """Stock figures in base and display units plus the internal-location breakdown
        (spec 6.3). Display values use the item's current display factor."""
        row = await ItemService._stock_row(uow, item_id)
        item: Item = row[0]
        shown = _display_fn(row)
        locations = await LedgerViews.location_balances(uow, item_id)
        return AvailabilityOut(
            item_id=item_id,
            base_uom_code=item.base_uom_code,
            display_uom_code=item.display_uom_code,
            on_hand=row.on_hand,
            reserved=row.reserved,
            available=row.available,
            on_hand_display=shown(row.on_hand),
            reserved_display=shown(row.reserved),
            available_display=shown(row.available),
            locations=[
                LocationQtyOut(
                    location_id=loc_id, name=name, on_hand=qty, on_hand_display=shown(qty)
                )
                for loc_id, name, qty in locations
            ],
        )

    @staticmethod
    async def explain(uow: UnitOfWork, item_id: UUID) -> ExplainNumber:
        """`available` as on_hand - reserved, the reservations (none in EX1) and the newest
        10 moves (spec 6.3)."""
        row = await ItemService._stock_row(uow, item_id)
        shown = _display_fn(row)
        figures = {"on_hand": row.on_hand, "reserved": row.reserved, "available": row.available}
        return ExplainNumber(
            available=row.available,
            available_display=shown(row.available),
            arithmetic=[
                ExplainRow(label_he=EXPLAIN_LABELS[key], qty_base=qty, qty_display=shown(qty))
                for key, qty in figures.items()
            ],
            reservations=[],
            last_moves=await LedgerViews.last_moves(uow, item_id),
        )

    @staticmethod
    async def moves(uow: UnitOfWork, item_id: UUID, page: PageParams) -> Page[StockMoveOut]:
        """The item's moves newest first, as stored (never recomputed from `item_uom`)."""
        if await ItemRepo.get(uow.session, item_id) is None:
            raise NotFound("item")
        return await LedgerViews.item_moves(uow, item_id, page)

    @staticmethod
    async def _require(uow: UnitOfWork, item_id: UUID) -> Item:
        """The item, locked FOR UPDATE: patch and delete check, then write."""
        row = await ItemRepo.get(uow.session, item_id, for_update=True)
        if row is None:
            raise NotFound("item")
        return row

    @staticmethod
    async def _require_category(uow: UnitOfWork, category_id: UUID) -> None:
        if await CategoryRepo.get(uow.session, category_id) is None:
            raise NotFound("category")  # D16

    @staticmethod
    async def _require_known_uoms(uow: UnitOfWork, data: ItemIn) -> None:
        """Every unit code of the request exists in `uom`, else 422 with `unknown` items."""
        if data.units is None:
            codes: _CodeLocs = [(data.base_uom_code, ["body", "base_uom_code"])]
        else:
            codes = _unit_code_locs(data.units)
        await ItemService._require_known(uow, codes)

    @staticmethod
    async def _require_known(uow: UnitOfWork, codes: _CodeLocs) -> None:
        known = await ItemRepo.known_uom_codes(uow.session, (c for c, _ in codes))
        errors = [_unknown(loc) for code, loc in codes if code not in known]
        if errors:
            raise Unprocessable("validation.failed", errors=errors)

    @staticmethod
    async def create(uow: UnitOfWork, actor: Actor, data: ItemIn) -> ItemOut:
        await ItemService._require_category(uow, data.category_id)
        nodes = data.units if data.units is not None else [UnitNodeIn(uom_code=data.base_uom_code)]
        factors = resolve_factors(nodes, data.base_uom_code)
        if data.display_uom_code not in factors:
            raise Unprocessable("uom.not_defined_for_item", detail=data.display_uom_code)
        await ItemService._require_known_uoms(uow, data)

        tenant_id = _tenant(uow)
        row = Item(
            tenant_id=tenant_id,
            created_by=actor.principal.user_id,
            spec=data.spec,
            price_tiers=list(data.price_tiers),
            **data.model_dump(exclude={"units", "spec", "price_tiers"}),
        )
        with _map_errors(_ITEM_UNIQUE):
            uow.session.add(row)
            await uow.session.flush()
        uow.session.add_all(
            ItemUom(
                tenant_id=tenant_id,
                item_id=row.id,
                uom_code=n.uom_code,
                parent_uom_code=n.parent_uom_code,
                factor_to_parent=n.factor_to_parent,
                factor_to_base=factors[n.uom_code],
                rounding=n.rounding.value,
                sort=n.sort,
            )
            for n in nodes
        )
        await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.item,
            entity_id=row.id,
            action=AuditAction.create,
            diff=diff({}, _item_fields(row)),
            actor=actor,
        )
        return await ItemService.get(uow, row.id)

    @staticmethod
    async def _version_conflict(uow: UnitOfWork, row: Item) -> Conflict:
        """409 with who changed the row last (newest audit row, else creator) and when (D13)."""
        user_id, _ = await AuditService.last_change(uow, AuditEntity.item, row.id)
        changed_by = user_id or row.created_by
        return Conflict(
            "version.conflict",
            extra={
                "current_version": row.version,
                "changed_by": None if changed_by is None else str(changed_by),
                "changed_at": row.updated_at.isoformat(),
            },
        )

    @staticmethod
    async def patch(uow: UnitOfWork, actor: Actor, item_id: UUID, data: ItemPatch) -> ItemOut:
        """Partial update guarded by `version` (D13); a no-op patch keeps the version."""
        row = await ItemService._require(uow, item_id)
        if data.version != row.version:
            raise await ItemService._version_conflict(uow, row)
        updates: dict[str, Any] = {
            f: getattr(data, f)
            for f in sorted(data.model_fields_set - {"version"})
            if getattr(data, f) != getattr(row, f)
        }
        if "category_id" in updates:
            await ItemService._require_category(uow, updates["category_id"])
        if "display_uom_code" in updates:
            codes = {u.uom_code for u in await ItemRepo.units(uow.session, item_id)}
            if updates["display_uom_code"] not in codes:
                raise Unprocessable("uom.not_defined_for_item", detail=updates["display_uom_code"])
        if "sku" in updates and await ItemRepo.has_moves(uow.session, item_id):
            raise Conflict("item.sku_locked")

        before = _item_fields(row)
        for field, value in updates.items():
            setattr(row, field, value)
        changes = diff(before, _item_fields(row))
        if changes:
            row.version += 1
            with _map_errors(_ITEM_UNIQUE):
                await uow.session.flush()
            await AuditService.record(
                uow,
                entity=AuditEntity.item,
                entity_id=row.id,
                action=AuditAction.update,
                diff=changes,
                actor=actor,
            )
            await OutboxService.emit(uow, ItemUpdated(item_id=row.id, fields=sorted(changes)))
            await uow.session.refresh(row)
        return await ItemService.get(uow, item_id)

    @staticmethod
    async def delete(uow: UnitOfWork, actor: Actor, item_id: UUID) -> None:
        """Hard delete; `409 item.in_use` once a document line or stock move references it."""
        row = await ItemService._require(uow, item_id)
        if await ItemRepo.is_referenced(uow.session, item_id):
            raise Conflict("item.in_use", detail=_ITEM_IN_USE_HINT)
        before = _item_fields(row)
        try:
            await uow.session.delete(row)
            await uow.session.flush()
        except IntegrityError as exc:  # pragma: no cover - a reference raced the check above
            if fk_violation(exc):
                raise Conflict("item.in_use", detail=_ITEM_IN_USE_HINT) from exc
            raise
        await AuditService.record(
            uow,
            entity=AuditEntity.item,
            entity_id=item_id,
            action=AuditAction.delete,
            diff=diff(before, {}),
            actor=actor,
        )

    @staticmethod
    async def get_units(uow: UnitOfWork, item_id: UUID) -> _UnitNodes:
        if await ItemRepo.get(uow.session, item_id) is None:
            raise NotFound("item")
        return [UnitNodeOut.model_validate(u) for u in await ItemRepo.units(uow.session, item_id)]

    @staticmethod
    async def put_units(uow: UnitOfWork, actor: Actor, item_id: UUID, data: UnitsPut) -> _UnitNodes:
        """Replace the whole unit tree atomically (spec 6.3, 7.1); `sort` = input index.

        The base unit stays the item's base and the display unit must stay in the tree.
        Only `item_uom` is written, so stored lines and moves keep their snapshots. An
        identical tree is a no-op (no version bump, audit or event), like an empty PATCH."""
        row = await ItemService._require(uow, item_id)
        if data.version != row.version:
            raise await ItemService._version_conflict(uow, row)
        factors = resolve_factors(data.units, row.base_uom_code)
        if row.display_uom_code not in factors:
            raise Unprocessable("uom.not_defined_for_item", detail=row.display_uom_code)
        await ItemService._require_known(uow, _unit_code_locs(data.units))

        before = _unit_fields(await ItemRepo.units(uow.session, item_id))
        new_rows = [
            ItemUom(
                tenant_id=row.tenant_id,
                item_id=item_id,
                uom_code=n.uom_code,
                parent_uom_code=n.parent_uom_code,
                factor_to_parent=n.factor_to_parent,
                factor_to_base=factors[n.uom_code],
                rounding=n.rounding.value,
                sort=i,
            )
            for i, n in enumerate(data.units)
        ]
        changes = diff({"units": before}, {"units": _unit_fields(new_rows)})
        if changes:
            await ItemRepo.replace_units(uow.session, item_id, new_rows)
            row.version += 1
            await uow.session.flush()
            await AuditService.record(
                uow,
                entity=AuditEntity.item,
                entity_id=item_id,
                action=AuditAction.update,
                diff=changes,
                actor=actor,
            )
            await OutboxService.emit(uow, ItemUpdated(item_id=item_id, fields=["units"]))
        return await ItemService.get_units(uow, item_id)

    @staticmethod
    async def publish(uow: UnitOfWork, actor: Actor, item_id: UUID) -> ItemOut:
        """`is_published = true`, `published_at = now`; already published: unchanged."""
        return await ItemService._set_published(uow, actor, item_id, published=True)

    @staticmethod
    async def unpublish(uow: UnitOfWork, actor: Actor, item_id: UUID) -> ItemOut:
        """`is_published = false`, `published_at = NULL` (D25); not published: unchanged."""
        return await ItemService._set_published(uow, actor, item_id, published=False)

    @staticmethod
    async def _set_published(
        uow: UnitOfWork, actor: Actor, item_id: UUID, *, published: bool
    ) -> ItemOut:
        row = await ItemService._require(uow, item_id)
        if row.is_published != published:
            before = {"is_published": row.is_published, "published_at": row.published_at}
            row.is_published = published
            row.published_at = utcnow() if published else None
            row.version += 1
            await uow.session.flush()
            after = {"is_published": row.is_published, "published_at": row.published_at}
            await AuditService.record(
                uow,
                entity=AuditEntity.item,
                entity_id=item_id,
                action=AuditAction.update,
                diff=diff(before, after),
                actor=actor,
            )
            await OutboxService.emit(uow, ItemUpdated(item_id=item_id, fields=_PUBLISH_FIELDS))
            await uow.session.refresh(row)
        return await ItemService.get(uow, item_id)

    # Read-only lookups for other modules (documents validate lines through these, D10).

    @staticmethod
    async def active_flags(uow: UnitOfWork, item_ids: Iterable[UUID]) -> dict[UUID, bool]:
        """`{item_id: is_active}`; ids that do not exist are absent."""
        return await ItemRepo.active_flags(uow.session, item_ids)

    @staticmethod
    async def display_converters(
        uow: UnitOfWork, item_ids: Iterable[UUID]
    ) -> dict[UUID, tuple[str, Callable[[Decimal], Decimal]]]:
        """`{item_id: (display_uom_code, base -> display)}` for the ids that exist, with the
        same conversion as the item's `stat` (current display factor, precision, rounding)."""
        rows = await ItemRepo.item_rows(uow.session, item_ids)
        return {r[0].id: (r[0].display_uom_code, _display_fn(r)) for r in rows}

    @staticmethod
    async def factors_for(
        uow: UnitOfWork, item_ids: Iterable[UUID]
    ) -> dict[tuple[UUID, str], Decimal]:
        """`{(item_id, uom_code): factor_to_base}`: the units defined for each item."""
        return await ItemRepo.factors(uow.session, item_ids)

    @staticmethod
    async def net_weights(uow: UnitOfWork, item_ids: Iterable[UUID]) -> dict[UUID, Decimal | None]:
        """`{item_id: net weight in grams per base unit}` (None when the spec has none)."""
        return await ItemRepo.net_weights(uow.session, item_ids)

    @staticmethod
    async def reorder_points(uow: UnitOfWork, item_ids: Iterable[UUID]) -> dict[UUID, Decimal]:
        """`{item_id: reorder_point}` in base units (D14); posting's low-stock check."""
        return await ItemRepo.reorder_points(uow.session, item_ids)

    @staticmethod
    async def uom_info(uow: UnitOfWork, codes: Iterable[str]) -> dict[str, UomOut]:
        """`{code: uom}` (precision, is_weight, …) for the codes that exist."""
        return {r.code: UomOut.model_validate(r) for r in await ItemRepo.uoms(uow.session, codes)}

"""Approval cards for the WS5b write tools: each is its plan, rendered (GET only)."""

from __future__ import annotations

from typing import Any

from app.plans import (
    Plan,
    UnitSet,
    one_partner,
    plan_adjust_multi,
    plan_clear_dock,
    plan_create_category,
    plan_create_location,
    plan_create_reason,
    plan_create_uom,
    plan_create_vehicle,
    plan_item_units,
    plan_set_dock,
    plan_update_category,
    plan_update_draft,
    plan_update_location,
    plan_update_partner,
    plan_update_reason,
    plan_update_uom,
    plan_update_vehicle,
)
from app.preview import CONFIRM, CONFIRM_POST, Preview, PreviewLine, _builder, _Lookup, _preview
from app.resolve import PLAN_KEY, Resolver
from app.settings import get_settings


def card(plan: Plan, *, confirm: str = CONFIRM) -> Preview:
    """The approval card of a plan; binds the plan digest and the entity version if it has one."""
    bound: dict[str, int] = {PLAN_KEY: plan.fp}
    if plan.version is not None and plan.entity_id is not None:
        bound[plan.entity_id] = plan.version
    return _preview(
        plan.title_he,
        plan.title_en,
        [PreviewLine(label_he=x.label_he, before=x.before, after=x.after) for x in plan.lines],
        invalidates=plan.invalidates,
        bound=bound,
        confirm=confirm,
        danger=plan.danger,
    )


@_builder("update_partner")
async def _update_partner(a: Any, lookup: _Lookup) -> Preview:
    plan = await plan_update_partner(
        Resolver(lookup.backend),
        a.kind,
        a.partner_id,
        name=a.name,
        phone=a.phone,
        email=a.email,
        contact_name=a.contact_name,
        tax_id=a.tax_id,
        customer_kind=a.customer_kind,
        payment_terms=a.payment_terms,
        lead_time_days=a.lead_time_days,
        is_active=a.is_active,
    )
    return card(plan)


@_builder("update_draft_document")
async def _update_draft_document(a: Any, lookup: _Lookup) -> Preview:
    plan = await plan_update_draft(
        Resolver(lookup.backend),
        str(a.document_id),
        lines=a.lines,
        partner_id=one_partner(a.partner_id, a.customer_id, a.supplier_id),
        notes=a.notes,
        external_ref=a.external_ref,
        occurred_on=a.occurred_on,
        reason_code=a.reason_code,
    )
    return card(plan)


@_builder("adjust_stock_multi")
async def _adjust_stock_multi(a: Any, lookup: _Lookup) -> Preview:
    plan, _plans = await plan_adjust_multi(
        Resolver(lookup.backend),
        a.lines,
        a.reason_code,
        a.note,
        max_lines=get_settings().adjust_multi_max_lines,
    )
    return card(plan, confirm=CONFIRM_POST if await lookup.approval_required() else CONFIRM)


@_builder("create_vehicle")
async def _create_vehicle(a: Any, lookup: _Lookup) -> Preview:
    plan = await plan_create_vehicle(
        Resolver(lookup.backend),
        name=a.name,
        plate=a.plate,
        kind=a.kind,
        payload_kg=a.payload_kg,
        cargo_length_m=a.cargo_length_m,
        cargo_width_m=a.cargo_width_m,
        cargo_height_m=a.cargo_height_m,
        driver_name=a.driver_name,
    )
    return card(plan)


@_builder("update_vehicle")
async def _update_vehicle(a: Any, lookup: _Lookup) -> Preview:
    plan = await plan_update_vehicle(
        Resolver(lookup.backend),
        a.vehicle_id,
        name=a.name,
        plate=a.plate,
        kind=a.kind,
        dims={
            "payload_kg": a.payload_kg,
            "cargo_length_m": a.cargo_length_m,
            "cargo_width_m": a.cargo_width_m,
            "cargo_height_m": a.cargo_height_m,
        },
        driver_name=a.driver_name,
        is_active=a.is_active,
    )
    return card(plan)


@_builder("set_truck_dock")
async def _set_truck_dock(a: Any, lookup: _Lookup) -> Preview:
    plan = await plan_set_dock(
        Resolver(lookup.backend), str(a.document_id), a.vehicle_id, a.location, a.dock_id
    )
    return card(plan)


@_builder("clear_truck_dock")
async def _clear_truck_dock(a: Any, lookup: _Lookup) -> Preview:
    return card(await plan_clear_dock(Resolver(lookup.backend), str(a.document_id), a.vehicle_id))


@_builder("update_item_units")
async def _update_item_units(a: Any, lookup: _Lookup) -> Preview:
    plan = await plan_item_units(
        Resolver(lookup.backend), a.item_sku, [UnitSet(u.unit, u.factor_to_base) for u in a.units]
    )
    return card(plan)


@_builder("create_location")
async def _create_location(a: Any, lookup: _Lookup) -> Preview:
    return card(await plan_create_location(Resolver(lookup.backend), a.name, a.code, a.parent))


@_builder("update_location")
async def _update_location(a: Any, lookup: _Lookup) -> Preview:
    plan = await plan_update_location(
        Resolver(lookup.backend), a.location, name=a.name, code=a.code, is_active=a.is_active
    )
    return card(plan)


@_builder("create_category")
async def _create_category(a: Any, lookup: _Lookup) -> Preview:
    return card(
        await plan_create_category(Resolver(lookup.backend), a.slug, a.name_he, a.name_en, a.sort)
    )


@_builder("update_category")
async def _update_category(a: Any, lookup: _Lookup) -> Preview:
    plan = await plan_update_category(
        Resolver(lookup.backend),
        a.category,
        slug=a.slug,
        name_he=a.name_he,
        name_en=a.name_en,
        sort=a.sort,
    )
    return card(plan)


@_builder("create_uom")
async def _create_uom(a: Any, lookup: _Lookup) -> Preview:
    plan = await plan_create_uom(
        Resolver(lookup.backend), a.code, a.name_he, a.name_en, a.precision, is_weight=a.is_weight
    )
    return card(plan)


@_builder("update_uom")
async def _update_uom(a: Any, lookup: _Lookup) -> Preview:
    return card(
        await plan_update_uom(
            Resolver(lookup.backend), a.unit, name_he=a.name_he, name_en=a.name_en
        )
    )


@_builder("create_adjustment_reason")
async def _create_adjustment_reason(a: Any, lookup: _Lookup) -> Preview:
    plan = await plan_create_reason(
        Resolver(lookup.backend), a.code, a.name_he, a.name_en, requires_note=a.requires_note
    )
    return card(plan)


@_builder("update_adjustment_reason")
async def _update_adjustment_reason(a: Any, lookup: _Lookup) -> Preview:
    plan = await plan_update_reason(
        Resolver(lookup.backend),
        a.reason,
        name_he=a.name_he,
        name_en=a.name_en,
        requires_note=a.requires_note,
        is_active=a.is_active,
    )
    return card(plan)

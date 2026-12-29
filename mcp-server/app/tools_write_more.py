# ruff: noqa: E501
"""More approval-gated write tools (WS5b): partners, drafts, counts, fleet, docks, units, setup.

Same contract as ``tools_write``: the preview built the card and bound a digest of what was
resolved (and the entity version where the entity has one); the tool re-plans, refuses with
``version.conflict`` if anything differs, then writes with a deterministic idempotency key.
No tool here deletes anything: master data is deactivated, never removed.
"""

from __future__ import annotations

import functools
from collections.abc import Awaitable, Callable
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app import tools_write as w
from app.argtypes import ExternalRef, ItemRef, Notes, OccurredOn, PartnerRef
from app.backend import BackendClient, BackendError, client_from_request
from app.main import mcp
from app.plans import (
    CustomerKind,
    PaymentTerms,
    Plan,
    UnitSet,
    VehicleKind,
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
from app.settings import get_settings
from app.validation import AdjustLineArg, LineArg

_WRITE = {"read_only_hint": False}
PartnerKind = Literal["customer", "supplier"]
VehicleRef = Annotated[
    str, Field(description="The vehicle `id` from list_vehicles (not the plate)")
]
LocationRef = Annotated[str, Field(description="Location name or code from list_locations")]


class UnitFactor(BaseModel):
    """One unit of an item: how many base units it holds."""

    model_config = ConfigDict(extra="forbid")

    unit: Annotated[str, Field(description="Unit code or name: carton, pallet, roll, קרטון...")]
    factor_to_base: Annotated[
        Decimal, Field(description="Base units in ONE of this unit, e.g. 250 for a carton of 250")
    ]


def _plan_errors_are_results(
    fn: Callable[..., Awaitable[dict[str, Any]]],
) -> Callable[..., Awaitable[dict[str, Any]]]:
    """A backend error while the tool re-plans (a draft deleted after the card, a 5xx) is the
    structured `{ok: false, error: {code}}` result, like `tools_write`, not an MCP error."""

    @functools.wraps(fn)
    async def wrapper(*args: Any, **kwargs: Any) -> dict[str, Any]:
        try:
            return await fn(*args, **kwargs)
        except BackendError as exc:
            return w._failed(exc)

    return wrapper


async def _apply(
    client: BackendClient,
    plan: Plan,
    method: Literal["patch", "post", "put", "delete"],
    path: str,
    *,
    body: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Refuse if the plan moved since the card, else send it (step 0) and report the result."""
    if changed := w._plan_changed(client, plan.fp):
        return changed
    send = plan.body if body is None else body
    try:
        if method == "delete":
            out = await client.delete(path, step=0)
        else:
            out = await getattr(client, method)(path, send, step=0)
    except BackendError as exc:
        return w._failed(exc)
    return w._result(
        plan.invalidates, out if isinstance(out, dict) else None, doc_id=plan.entity_id
    )


# --- partners ----------------------------------------------------------------------------


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "partners", "label_he": "עדכון לקוח או ספק", "invalidates": ["partners"]},
)
@_plan_errors_are_results
async def update_partner(
    kind: PartnerKind,
    partner_id: PartnerRef,
    name: str | None = None,
    phone: str | None = None,
    email: str | None = None,
    contact_name: str | None = None,
    tax_id: Annotated[str | None, Field(description="Customers only")] = None,
    customer_kind: Annotated[
        CustomerKind | None, Field(description="Customers only: sector")
    ] = None,
    payment_terms: Annotated[PaymentTerms | None, Field(description="Customers only")] = None,
    lead_time_days: Annotated[int | None, Field(description="Suppliers only")] = None,
    is_active: Annotated[
        bool | None, Field(description="false = deactivate (irreversible from chat)")
    ] = None,
) -> dict[str, Any]:
    """Change an existing customer or supplier (עדכון לקוח/ספק: טלפון, אימייל, איש קשר, שם, תנאי תשלום). Only pass fields to change; never delete. Needs approval."""
    client = client_from_request()
    plan = await plan_update_partner(
        w._resolver(client),
        kind,
        partner_id,
        name=name,
        phone=phone,
        email=email,
        contact_name=contact_name,
        tax_id=tax_id,
        customer_kind=customer_kind,
        payment_terms=payment_terms,
        lead_time_days=lead_time_days,
        is_active=is_active,
    )
    return await _apply(client, plan, "patch", f"/api/v1/{kind}s/{plan.entity_id}")


# --- draft documents ---------------------------------------------------------------------


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "doc_admin", "label_he": "עריכת טיוטה", "invalidates": ["documents"]},
)
@_plan_errors_are_results
async def update_draft_document(
    document_id: UUID,
    lines: Annotated[
        list[LineArg] | None,
        Field(description="The FULL new list of lines (replaces the old ones); omit to keep them"),
    ] = None,
    partner_id: Annotated[
        str | None,
        Field(
            description="New supplier (receipt) or customer (shipment): the `id` from search_partners"
        ),
    ] = None,
    notes: Notes = None,
    external_ref: ExternalRef = None,
    occurred_on: OccurredOn = None,
    reason_code: Annotated[
        str | None, Field(description="Adjustments only: new reason code")
    ] = None,
    customer_id: Annotated[
        str | None, Field(description="Same as partner_id, for a shipment's customer")
    ] = None,
    supplier_id: Annotated[
        str | None, Field(description="Same as partner_id, for a receipt's supplier")
    ] = None,
) -> dict[str, Any]:
    """Edit a DRAFT document (עריכת טיוטה: שינוי שורות, כמות, ספק, הערות, תאריך). Posted or cancelled documents cannot be edited. Needs approval."""
    client = client_from_request()
    plan = await plan_update_draft(
        w._resolver(client),
        str(document_id),
        lines=lines,
        partner_id=one_partner(partner_id, customer_id, supplier_id),
        notes=notes,
        external_ref=external_ref,
        occurred_on=occurred_on,
        reason_code=reason_code,
    )
    body = {**plan.body, "version": w._bound_version(client, document_id)}
    return await _apply(client, plan, "patch", f"/api/v1/documents/{document_id}", body=body)


# --- stock count -------------------------------------------------------------------------


@mcp.tool(
    annotations=_WRITE,
    meta={
        "group": "stock",
        "label_he": "התאמת מלאי מרובה",
        "invalidates": ["stock", "documents", "items"],
    },
)
@_plan_errors_are_results
async def adjust_stock_multi(
    lines: Annotated[
        list[AdjustLineArg],
        Field(
            description="[{item_sku, action: add|remove|set_to, quantity, unit}], one line per item"
        ),
    ],
    reason_code: Annotated[
        str,
        Field(
            description="One reason for all lines: shrinkage, damage, count_error, typing_error, samples, other (needs note)"
        ),
    ],
    note: str | None = None,
) -> dict[str, Any]:
    """Adjust stock of SEVERAL items on one card (ספירת מלאי, התאמה לכמה פריטים). Same words as adjust_stock per line. For ONE item use adjust_stock. Needs approval."""
    client = client_from_request()
    plan, plans = await plan_adjust_multi(
        w._resolver(client),
        lines,
        reason_code,
        note,
        max_lines=get_settings().adjust_multi_max_lines,
    )
    if changed := w._plan_changed(client, plan.fp):
        return changed
    out = await w._create_and_maybe_post(
        client,
        "/api/v1/adjustments",
        plan.body,
        post=True,
        posted_invalidates=plan.invalidates,
    )
    out["applied"] = [w._adjust_summary(p) for p in plans]
    return out


# --- fleet and docks ---------------------------------------------------------------------


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "fleet", "label_he": "הוספת רכב", "invalidates": ["documents"]},
)
@_plan_errors_are_results
async def create_vehicle(
    name: str,
    plate: Annotated[str, Field(description="Licence plate exactly as the user said it")],
    kind: VehicleKind,
    payload_kg: Annotated[Decimal, Field(description="Maximum load in kg")],
    cargo_length_m: Annotated[Decimal, Field(description="Cargo area length in metres")],
    cargo_width_m: Annotated[Decimal, Field(description="Cargo area width in metres")],
    cargo_height_m: Annotated[Decimal, Field(description="Cargo area height in metres")],
    driver_name: str | None = None,
) -> dict[str, Any]:
    """Add a NEW vehicle to the fleet (הוספת רכב, משאית). Name, plate, kind, payload and the three cargo sizes are required: ask the user for each one they did not give, never invent or guess one. Needs approval."""
    client = client_from_request()
    plan = await plan_create_vehicle(
        w._resolver(client),
        name=name,
        plate=plate,
        kind=kind,
        payload_kg=payload_kg,
        cargo_length_m=cargo_length_m,
        cargo_width_m=cargo_width_m,
        cargo_height_m=cargo_height_m,
        driver_name=driver_name,
    )
    return await _apply(client, plan, "post", "/api/v1/vehicles")


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "fleet", "label_he": "עדכון רכב", "invalidates": ["documents"]},
)
@_plan_errors_are_results
async def update_vehicle(
    vehicle_id: VehicleRef,
    name: str | None = None,
    plate: str | None = None,
    kind: VehicleKind | None = None,
    payload_kg: Decimal | None = None,
    cargo_length_m: Decimal | None = None,
    cargo_width_m: Decimal | None = None,
    cargo_height_m: Decimal | None = None,
    driver_name: str | None = None,
    is_active: Annotated[
        bool | None, Field(description="false = take the vehicle out of service")
    ] = None,
) -> dict[str, Any]:
    """Change a vehicle (עדכון רכב, נהג, מספר רישוי, השבתה, הוצאה משירות). Only pass fields to change; vehicles are never deleted. Not for docks: a truck at a dock is set_truck_dock. Needs approval."""
    client = client_from_request()
    plan = await plan_update_vehicle(
        w._resolver(client),
        vehicle_id,
        name=name,
        plate=plate,
        kind=kind,
        dims={
            "payload_kg": payload_kg,
            "cargo_length_m": cargo_length_m,
            "cargo_width_m": cargo_width_m,
            "cargo_height_m": cargo_height_m,
        },
        driver_name=driver_name,
        is_active=is_active,
    )
    return await _apply(client, plan, "patch", f"/api/v1/vehicles/{plan.entity_id}")


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "docks", "label_he": "הצבת משאית במזח", "invalidates": ["documents"]},
)
@_plan_errors_are_results
async def set_truck_dock(
    document_id: Annotated[
        UUID, Field(description="The shipment's document_id from search_documents")
    ],
    vehicle_id: VehicleRef,
    dock_id: Annotated[
        str | None,
        Field(description="The dock number or name the user said, as list_docks shows it"),
    ] = None,
    location: Annotated[
        str | None,
        Field(
            description="The WAREHOUSE the dock is in, as the user said it (never the dock); "
            "omit when the business has one warehouse"
        ),
    ] = None,
) -> dict[str, Any]:
    """Put a shipment's truck at dock `dock_id` (מזח, רציף) of a warehouse (הצבת משאית במזח, העמדת משאית). The truck goes by vehicle_id from list_vehicles. Reversible with clear_truck_dock. Needs approval."""
    client = client_from_request()
    plan = await plan_set_dock(w._resolver(client), str(document_id), vehicle_id, location, dock_id)
    path = f"/api/v1/documents/{document_id}/trucks/{plan.extra['vehicle_id']}/dock"
    return await _apply(client, plan, "put", path)


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "docks", "label_he": "הסרת משאית מהמזח", "invalidates": ["documents"]},
)
@_plan_errors_are_results
async def clear_truck_dock(
    document_id: Annotated[
        UUID, Field(description="The shipment's document_id from search_documents")
    ],
    vehicle_id: VehicleRef,
) -> dict[str, Any]:
    """Take a shipment's truck off its loading dock (הסרת משאית מהמזח, הורדת משאית מהרציף). The truck goes by vehicle_id from list_vehicles. Needs approval."""
    client = client_from_request()
    plan = await plan_clear_dock(w._resolver(client), str(document_id), vehicle_id)
    path = f"/api/v1/documents/{document_id}/trucks/{plan.extra['vehicle_id']}/dock"
    return await _apply(client, plan, "delete", path)


# --- units, locations, categories --------------------------------------------------------


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "item_units", "label_he": "שינוי יחידות פריט", "invalidates": ["items"]},
)
@_plan_errors_are_results
async def update_item_units(
    item_sku: ItemRef,
    units: Annotated[
        list[UnitFactor],
        Field(
            description="Units to set or add: [{unit:'carton', factor_to_base:250}]; other units stay as they are"
        ),
    ],
) -> dict[str, Any]:
    """Change how many base units are in a carton / pallet / roll of ONE item (שינוי יחידות, כמה ביחידה בקרטון). A wrong factor skews every carton count. Needs approval."""
    client = client_from_request()
    plan = await plan_item_units(
        w._resolver(client), item_sku, [UnitSet(u.unit, u.factor_to_base) for u in units]
    )
    body = {**plan.body, "version": w._bound_version(client, UUID(str(plan.entity_id)))}
    return await _apply(client, plan, "put", f"/api/v1/items/{plan.entity_id}/units", body=body)


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "locations", "label_he": "יצירת מיקום", "invalidates": ["stock"]},
)
@_plan_errors_are_results
async def create_location(
    name: str,
    code: str | None = None,
    parent: Annotated[
        str | None, Field(description="Parent location name or code from list_locations")
    ] = None,
) -> dict[str, Any]:
    """Create a NEW storage location (יצירת מיקום, מדף, אזור). Check list_locations first. Needs approval."""
    client = client_from_request()
    plan = await plan_create_location(w._resolver(client), name, code, parent)
    return await _apply(client, plan, "post", "/api/v1/locations")


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "locations", "label_he": "עדכון מיקום", "invalidates": ["stock"]},
)
@_plan_errors_are_results
async def update_location(
    location: Annotated[
        str,
        Field(
            description="Location name, code or id from list_locations (include_retired for a retired one)"
        ),
    ],
    name: str | None = None,
    code: str | None = None,
    is_active: Annotated[
        bool | None, Field(description="false = retire, true = bring back")
    ] = None,
) -> dict[str, Any]:
    """Rename, retire or reactivate a location (שינוי שם מיקום, סגירת מיקום). Locations are never deleted. Needs approval."""
    client = client_from_request()
    plan = await plan_update_location(
        w._resolver(client), location, name=name, code=code, is_active=is_active
    )
    return await _apply(client, plan, "patch", f"/api/v1/locations/{plan.entity_id}")


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "catalog", "label_he": "יצירת קטגוריה", "invalidates": ["items"]},
)
@_plan_errors_are_results
async def create_category(
    slug: Annotated[str, Field(description="Short id: lowercase latin letters, digits, dashes")],
    name_he: Annotated[
        str,
        Field(
            description="Display name as the user said it; never translate it into another language"
        ),
    ],
    name_en: Annotated[
        str | None, Field(description="English name, only when the user gave one")
    ] = None,
    sort: int | None = None,
) -> dict[str, Any]:
    """Create a NEW item category (יצירת קטגוריה). Check list_categories first. Needs approval."""
    client = client_from_request()
    plan = await plan_create_category(w._resolver(client), slug, name_he, name_en, sort)
    return await _apply(client, plan, "post", "/api/v1/categories")


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "catalog", "label_he": "עדכון קטגוריה", "invalidates": ["items"]},
)
@_plan_errors_are_results
async def update_category(
    category: Annotated[
        str, Field(description="Category slug or name (Hebrew or English) from list_categories")
    ],
    slug: str | None = None,
    name_he: str | None = None,
    name_en: str | None = None,
    sort: int | None = None,
) -> dict[str, Any]:
    """Rename or reorder an item category (שינוי שם קטגוריה). Categories are never deleted. Needs approval."""
    client = client_from_request()
    plan = await plan_update_category(
        w._resolver(client), category, slug=slug, name_he=name_he, name_en=name_en, sort=sort
    )
    return await _apply(client, plan, "patch", f"/api/v1/categories/{plan.entity_id}")


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "catalog", "label_he": "יצירת יחידת מידה", "invalidates": ["items"]},
)
@_plan_errors_are_results
async def create_uom(
    code: Annotated[str, Field(description="Short id: lowercase latin letters and underscore")],
    name_he: Annotated[
        str,
        Field(
            description="Display name as the user said it; never translate it into another language"
        ),
    ],
    name_en: Annotated[
        str | None, Field(description="English name, only when the user gave one")
    ] = None,
    precision: Annotated[int, Field(description="Digits after the decimal point, 0-6")] = 0,
    is_weight: bool = False,
) -> dict[str, Any]:
    """Create a NEW unit of measure (יצירת יחידת מידה). Check list_units first. Precision and weight cannot be edited later from chat. Needs approval."""
    client = client_from_request()
    plan = await plan_create_uom(
        w._resolver(client), code, name_he, name_en, precision, is_weight=is_weight
    )
    return await _apply(client, plan, "post", "/api/v1/uoms")


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "catalog", "label_he": "שינוי שם יחידת מידה", "invalidates": ["items"]},
)
@_plan_errors_are_results
async def update_uom(
    unit: Annotated[str, Field(description="Unit code or name from list_units")],
    name_he: str | None = None,
    name_en: str | None = None,
) -> dict[str, Any]:
    """Rename a unit of measure (שינוי שם יחידה). Only the names; never precision or weight. Needs approval."""
    client = client_from_request()
    plan = await plan_update_uom(w._resolver(client), unit, name_he=name_he, name_en=name_en)
    return await _apply(client, plan, "patch", f"/api/v1/uoms/{plan.entity_id}")


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "reasons", "label_he": "יצירת סיבת התאמה", "invalidates": ["stock"]},
)
@_plan_errors_are_results
async def create_adjustment_reason(
    code: Annotated[str, Field(description="Short id: lowercase latin letters and underscore")],
    name_he: str,
    name_en: str | None = None,
    requires_note: bool = False,
) -> dict[str, Any]:
    """Create a NEW stock-adjustment reason (יצירת סיבת התאמה). Check list_adjustment_reasons first. Needs approval."""
    client = client_from_request()
    plan = await plan_create_reason(
        w._resolver(client), code, name_he, name_en, requires_note=requires_note
    )
    return await _apply(client, plan, "post", "/api/v1/adjustment-reasons")


@mcp.tool(
    annotations=_WRITE,
    meta={"group": "reasons", "label_he": "עדכון סיבת התאמה", "invalidates": ["stock"]},
)
@_plan_errors_are_results
async def update_adjustment_reason(
    reason: Annotated[str, Field(description="Reason code or name from list_adjustment_reasons")],
    name_he: str | None = None,
    name_en: str | None = None,
    requires_note: bool | None = None,
    is_active: Annotated[
        bool | None, Field(description="false = retire the reason (never deleted)")
    ] = None,
) -> dict[str, Any]:
    """Rename, retire or reactivate a stock-adjustment reason (עדכון סיבת התאמה). Reasons are never deleted. Needs approval."""
    client = client_from_request()
    plan = await plan_update_reason(
        w._resolver(client),
        reason,
        name_he=name_he,
        name_en=name_en,
        requires_note=requires_note,
        is_active=is_active,
    )
    return await _apply(client, plan, "patch", f"/api/v1/adjustment-reasons/{plan.entity_id}")

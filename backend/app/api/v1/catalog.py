"""Categories, units of measure and items (spec 6.3)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response

from app.api.deps import ActorDep, IdempotencyDep, UowDep
from app.api.v1.docs import KEYED, problems
from app.modules.catalog.schemas import (
    CategoryIn,
    CategoryOut,
    CategoryPatch,
    ItemFacetsOut,
    ItemFilters,
    ItemIn,
    ItemOut,
    ItemPageParams,
    ItemPatch,
    ItemSummaryOut,
    UnitNodeOut,
    UnitsPut,
    UnitTreeOut,
    UomCode,
    UomIn,
    UomOut,
    UomPatch,
)
from app.modules.catalog.service import CategoryService, ItemService, UomService
from app.modules.ledger.schemas import AvailabilityOut, ExplainNumber, StockMoveOut
from app.platform.pagination import Page, PageParams

router = APIRouter(tags=["catalog"])


@router.get(
    "/categories",
    summary="List categories",
    description="Every category of the tenant, ordered by `sort`.",
    responses=problems(422),
)
async def list_categories(uow: UowDep) -> Page[CategoryOut]:
    return await CategoryService.list(uow)


@router.post(
    "/categories",
    status_code=201,
    response_model=CategoryOut,
    summary="Create a category",
    description=("Creates a category. Requires `Idempotency-Key`; replies 201 with `Location`."),
    responses=problems(*KEYED),
)
async def create_category(
    body: CategoryIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await CategoryService.create(uow, actor, body)
    return await idem.respond(
        uow, out, status_code=201, headers={"Location": f"/api/v1/categories/{out.id}"}
    )


@router.get(
    "/categories/{category_id}",
    summary="Get a category",
    description="One category by id.",
    responses=problems(404),
)
async def get_category(category_id: UUID, uow: UowDep) -> CategoryOut:
    return await CategoryService.get(uow, category_id)


@router.patch(
    "/categories/{category_id}",
    status_code=200,
    response_model=CategoryOut,
    summary="Update a category",
    description="Partial update; only `name_en` may be set to null.",
    responses=problems(*KEYED, 404),
)
async def patch_category(
    category_id: UUID, body: CategoryPatch, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await CategoryService.patch(uow, actor, category_id, body)
    return await idem.respond(uow, out, status_code=200)


@router.delete(
    "/categories/{category_id}",
    status_code=204,
    summary="Delete a category",
    description=("Deletes a category that no item uses (409 `category.in_use` otherwise)."),
    responses=problems(404, 409),
)
async def delete_category(category_id: UUID, uow: UowDep, actor: ActorDep) -> Response:
    await CategoryService.delete(uow, actor, category_id)
    return Response(status_code=204)


@router.get(
    "/uoms",
    summary="List units of measure",
    description="Every unit of measure of the tenant.",
    responses=problems(422),
)
async def list_uoms(uow: UowDep) -> Page[UomOut]:
    return await UomService.list(uow)


@router.post(
    "/uoms",
    status_code=201,
    response_model=UomOut,
    summary="Create a unit of measure",
    description=("Creates a unit; its `code` is its identity. Requires `Idempotency-Key`."),
    responses=problems(*KEYED),
)
async def create_uom(body: UomIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep) -> Response:
    out = await UomService.create(uow, actor, body)
    return await idem.respond(
        uow, out, status_code=201, headers={"Location": f"/api/v1/uoms/{out.code}"}
    )


@router.get(
    "/uoms/{code}",
    summary="Get a unit of measure",
    description="One unit by code.",
    responses=problems(404),
)
async def get_uom(code: UomCode, uow: UowDep) -> UomOut:
    return await UomService.get(uow, code)


@router.patch(
    "/uoms/{code}",
    status_code=200,
    response_model=UomOut,
    summary="Update a unit of measure",
    description="Partial update; the code cannot change.",
    responses=problems(*KEYED, 404),
)
async def patch_uom(
    code: UomCode, body: UomPatch, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await UomService.patch(uow, actor, code, body)
    return await idem.respond(uow, out, status_code=200)


@router.delete(
    "/uoms/{code}",
    status_code=204,
    summary="Delete a unit of measure",
    description="Deletes a unit that no item uses (409 otherwise).",
    responses=problems(404, 409),
)
async def delete_uom(code: UomCode, uow: UowDep, actor: ActorDep) -> Response:
    await UomService.delete(uow, actor, code)
    return Response(status_code=204)


@router.get(
    "/items",
    status_code=200,
    response_model=Page[ItemSummaryOut],
    summary="List items",
    description=(
        "Items with stock figures, ascending by id. Filters: free text, barcode, category,"
        " active/published, below reorder point, and the admin facets `size`, `thickness`"
        " (`thin` ≤ 25 µm, `mid` ≤ 50, `thick`), `color` (swatch name) and `stock_state`"
        " (`out`, `low`, `ok`); repeat a facet key to match any of its values. Page with"
        " `cursor` or with a 1-based `page` (not both). The total match count is in the"
        " `X-Total-Count` header."
    ),
    responses=problems(400, 422),
)
async def list_items(
    uow: UowDep,
    filters: Annotated[ItemFilters, Query()],
    page: Annotated[ItemPageParams, Query()],
    response: Response,
) -> Page[ItemSummaryOut]:
    out, total = await ItemService.list(uow, filters, page)
    response.headers["X-Total-Count"] = str(total)
    return out


@router.get(
    "/items/facets",
    status_code=200,
    response_model=ItemFacetsOut,
    summary="Count items per facet option",
    description=(
        "For each facet (category, size, thickness, color, stock_state, is_published): the"
        " options that occur among the items matching `q`, `barcode`, `is_active` and"
        " `below_reorder_point`, each with how many items it would leave given every *other*"
        " active facet. Takes the same filters as `GET /items`."
    ),
    responses=problems(422),
)
async def item_facets(uow: UowDep, filters: Annotated[ItemFilters, Query()]) -> ItemFacetsOut:
    return await ItemService.facets(uow, filters)


@router.post(
    "/items",
    status_code=201,
    response_model=ItemOut,
    summary="Create an item",
    description=(
        "Creates a draft item. `units` is required when `display_uom_code` differs "
        "from `base_uom_code`. Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED),
)
async def create_item(body: ItemIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep) -> Response:
    out = await ItemService.create(uow, actor, body)
    return await idem.respond(
        uow, out, status_code=201, headers={"Location": f"/api/v1/items/{out.id}"}
    )


@router.get(
    "/items/{item_id}",
    status_code=200,
    response_model=ItemOut,
    summary="Get an item",
    description="One item with its unit hierarchy and stock figures.",
    responses=problems(404),
)
async def get_item(item_id: UUID, uow: UowDep) -> ItemOut:
    return await ItemService.get(uow, item_id)


@router.patch(
    "/items/{item_id}",
    status_code=200,
    response_model=ItemOut,
    summary="Update an item",
    description=(
        "Partial update guarded by the `version` last read (409 `version.conflict` "
        "when stale). Units change through `PUT /items/{item_id}/units`."
    ),
    responses=problems(*KEYED, 404),
)
async def patch_item(
    item_id: UUID, body: ItemPatch, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await ItemService.patch(uow, actor, item_id, body)
    return await idem.respond(uow, out, status_code=200)


@router.delete(
    "/items/{item_id}",
    status_code=204,
    summary="Delete an item",
    description="Deletes an item with no ledger history.",
    responses=problems(404, 409),
)
async def delete_item(item_id: UUID, uow: UowDep, actor: ActorDep) -> Response:
    await ItemService.delete(uow, actor, item_id)
    return Response(status_code=204)


@router.get(
    "/items/{item_id}/units",
    status_code=200,
    response_model=list[UnitNodeOut],
    summary="Get an item's unit hierarchy",
    description="The unit nodes ordered by `sort`, with factors to parent and to base.",
    responses=problems(404),
)
async def get_item_units(item_id: UUID, uow: UowDep) -> list[UnitNodeOut]:
    return await ItemService.get_units(uow, item_id)


@router.put(
    "/items/{item_id}/units",
    status_code=200,
    response_model=list[UnitNodeOut],
    summary="Replace an item's unit hierarchy",
    description=("Replaces the whole hierarchy; validated as a tree rooted at the base unit."),
    responses=problems(*KEYED, 404),
)
async def put_item_units(
    item_id: UUID, body: UnitsPut, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await ItemService.put_units(uow, actor, item_id, body)
    return await idem.respond(uow, UnitTreeOut(out), status_code=200)


@router.post(
    "/items/{item_id}/publish",
    status_code=200,
    response_model=ItemOut,
    summary="Publish an item",
    description="Makes the item visible to the public catalogue.",
    responses=problems(*KEYED, 404),
)
async def publish_item(
    item_id: UUID, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await ItemService.publish(uow, actor, item_id)
    return await idem.respond(uow, out, status_code=200)


@router.post(
    "/items/{item_id}/unpublish",
    status_code=200,
    response_model=ItemOut,
    summary="Unpublish an item",
    description="Hides the item from the public catalogue.",
    responses=problems(*KEYED, 404),
)
async def unpublish_item(
    item_id: UUID, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await ItemService.unpublish(uow, actor, item_id)
    return await idem.respond(uow, out, status_code=200)


@router.get(
    "/items/{item_id}/availability",
    status_code=200,
    response_model=AvailabilityOut,
    summary="Item availability",
    description=(
        "On hand, reserved and available in base and display units, with the per-location "
        "breakdown of internal locations."
    ),
    responses=problems(404),
)
async def item_availability(item_id: UUID, uow: UowDep) -> AvailabilityOut:
    return await ItemService.availability(uow, item_id)


@router.get(
    "/items/{item_id}/moves",
    status_code=200,
    response_model=Page[StockMoveOut],
    summary="Item stock moves",
    description=(
        "Cursor-paginated moves of the item, newest first, shown as posted (`uom_code`, "
        "`qty_display`, `uom_factor_snapshot`)."
    ),
    responses=problems(404, 422),
)
async def item_moves(
    item_id: UUID, uow: UowDep, page: Annotated[PageParams, Query()]
) -> Page[StockMoveOut]:
    return await ItemService.moves(uow, item_id, page)


@router.get(
    "/items/{item_id}/explain",
    status_code=200,
    response_model=ExplainNumber,
    summary="Explain the available quantity",
    description="The arithmetic behind `available`, its reservations and the newest 10 moves.",
    responses=problems(404),
)
async def explain_item(item_id: UUID, uow: UowDep) -> ExplainNumber:
    return await ItemService.explain(uow, item_id)

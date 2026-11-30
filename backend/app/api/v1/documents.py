"""Documents API: adjustment reasons (spec 6.6) and document drafts (spec 6.5)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response

from app.ai_client.receipt_scan import ScannedReceipt
from app.api.deps import (
    ActorDep,
    Idempotency,
    IdempotencyDep,
    PrincipalDep,
    ReceiptScannerDep,
    SettingsDep,
    TenantCtxDep,
    UowDep,
    require_capability,
)
from app.api.v1.docs import KEYED, problems
from app.modules.documents.schemas import (
    AdjustmentIn,
    AdjustmentReasonIn,
    AdjustmentReasonOut,
    AdjustmentReasonPatch,
    DocumentFilters,
    DocumentOut,
    DocumentOutT,
    DocumentPatch,
    DocumentSummaryOut,
    ReasonCode,
    ReceiptIn,
    ShipmentIn,
    TransferIn,
    VersionIn,
)
from app.modules.documents.service import AdjustmentReasonService, DocumentService
from app.modules.tenant.capabilities import Capability
from app.platform.db import UnitOfWork
from app.platform.errors import BadRequest
from app.platform.pagination import Page, PageParams

router = APIRouter(tags=["documents"])


@router.get(
    "/adjustment-reasons",
    summary="List adjustment reasons",
    description=("Adjustment reasons of the tenant, active and inactive, ordered by `sort`."),
    responses=problems(422),
)
async def list_adjustment_reasons(uow: UowDep) -> Page[AdjustmentReasonOut]:
    return await AdjustmentReasonService.list(uow)


@router.post(
    "/adjustment-reasons",
    status_code=201,
    response_model=AdjustmentReasonOut,
    summary="Create an adjustment reason",
    description=(
        "Adds a reason code (`^[a-z_]{1,32}$`) that adjustments can cite. "
        "A duplicate `code` is rejected. "
        "Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED),
)
async def create_adjustment_reason(
    body: AdjustmentReasonIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await AdjustmentReasonService.create(uow, actor, body)
    return await idem.respond(
        uow, out, status_code=201, headers={"Location": f"/api/v1/adjustment-reasons/{out.code}"}
    )


@router.patch(
    "/adjustment-reasons/{code}",
    status_code=200,
    response_model=AdjustmentReasonOut,
    summary="Update an adjustment reason",
    description=(
        "Partial update of a reason; `code` is its identity. Null is accepted only for `name_en`. "
        "Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
)
async def patch_adjustment_reason(
    code: ReasonCode,
    body: AdjustmentReasonPatch,
    uow: UowDep,
    actor: ActorDep,
    idem: IdempotencyDep,
) -> Response:
    out = await AdjustmentReasonService.patch(uow, actor, code, body)
    return await idem.respond(uow, out, status_code=200)


@router.delete(
    "/adjustment-reasons/{code}",
    status_code=204,
    summary="Delete an adjustment reason",
    description=(
        "Deletes a reason that no adjustment uses; deactivate it (`is_active=false`) otherwise."
    ),
    responses=problems(404, 409),
)
async def delete_adjustment_reason(code: ReasonCode, uow: UowDep, actor: ActorDep) -> Response:
    await AdjustmentReasonService.delete(uow, actor, code)
    return Response(status_code=204)


# --------------------------------------------------------------------------------------
# Document drafts (spec 6.5)
# --------------------------------------------------------------------------------------


async def _created(uow: UnitOfWork, idem: Idempotency, out: DocumentOutT) -> Response:
    return await idem.respond(
        uow, out, status_code=201, headers={"Location": f"/api/v1/documents/{out.id}"}
    )


@router.post(
    "/receipts",
    status_code=201,
    response_model=DocumentOut,
    summary="Create a receipt draft",
    description=(
        "Creates a goods-in draft from a supplier. Lines take positive `qty` (string decimal) in "
        "`uom_code`; nothing moves stock until the document is posted. Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED),
)
async def create_receipt(
    body: ReceiptIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    return await _created(uow, idem, await DocumentService.create(uow, actor, "receipt", body))


JPEG_MAGIC = b"\xff\xd8\xff"
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def _looks_like_image(data: bytes) -> bool:
    if data.startswith(b"RIFF"):
        return data[8:12] == b"WEBP"
    return data.startswith((JPEG_MAGIC, PNG_MAGIC))


@router.post(
    "/receipts/scan",
    status_code=200,
    response_model=ScannedReceipt,
    summary="Scan a delivery note",
    description=(
        "Reads a photo of a supplier delivery note (JPEG, PNG or WebP, sent as the raw request "
        "body) with a local vision model and returns the supplier name, `external_ref`, date "
        "and lines as read. Nothing is saved and stock is untouched, so no `Idempotency-Key` "
        "is needed; the client matches the result to its suppliers and items and shows it as "
        "a draft for review. 503 `not_ready` (`check=receipt_scan`) when the model server is "
        "down or the model is not pulled."
    ),
    responses=problems(400, 422, 503),
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                t: {"schema": {"type": "string", "format": "binary"}}
                for t in ("image/jpeg", "image/png", "image/webp")
            },
        }
    },
)
async def scan_receipt(
    request: Request,
    _principal: PrincipalDep,
    settings: SettingsDep,
    scanner: ReceiptScannerDep,
) -> ScannedReceipt:
    limit = settings.scan_max_image_bytes
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        raise BadRequest(detail=f"The image is larger than {limit} bytes.")
    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise BadRequest(detail=f"The image is larger than {limit} bytes.")
        chunks.append(chunk)
    image = b"".join(chunks)
    if not _looks_like_image(image):
        raise BadRequest(detail="The body is not a JPEG, PNG or WebP image.")
    return await scanner.scan(image)


@router.post(
    "/shipments",
    status_code=201,
    response_model=DocumentOut,
    summary="Create a shipment draft",
    description=(
        "Creates a goods-out draft for a customer. Lines take positive `qty` in `uom_code`; "
        "stock is checked and moved when the document is posted. Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED),
)
async def create_shipment(
    body: ShipmentIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    return await _created(uow, idem, await DocumentService.create(uow, actor, "shipment", body))


@router.post(
    "/adjustments",
    status_code=201,
    response_model=DocumentOut,
    summary="Create an adjustment draft",
    description=(
        "Creates a stock-correction draft citing a `reason_code`. "
        "Lines take signed non-zero `qty`; "
        "negative takes stock out. Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED),
)
async def create_adjustment(
    body: AdjustmentIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    return await _created(uow, idem, await DocumentService.create(uow, actor, "adjustment", body))


@router.post(
    "/transfers",
    status_code=201,
    response_model=DocumentOut,
    summary="Create a transfer draft",
    description=(
        "Creates a draft that moves stock between two internal locations (e.g. a pallet from "
        "one rack slot to another). Each line names `location_from_id` and `location_to_id` "
        "(distinct, active, internal); posting it (`POST /documents/{id}/post`) writes the "
        "ledger moves and checks stock at the source. Needs the `locations` capability "
        "(404 `capability.off` otherwise). Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
    dependencies=[Depends(require_capability(Capability.locations))],
)
async def create_transfer(
    body: TransferIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    return await _created(uow, idem, await DocumentService.create(uow, actor, "transfer", body))


@router.get(
    "/documents",
    status_code=200,
    response_model=Page[DocumentSummaryOut],
    summary="List documents",
    description=(
        "Cursor-paginated document summaries; filter by kind, status, partner, item and "
        "occurrence period."
    ),
    responses=problems(422),
)
async def list_documents(
    uow: UowDep,
    filters: Annotated[DocumentFilters, Query()],
    page: Annotated[PageParams, Query()],
) -> Page[DocumentSummaryOut]:
    return await DocumentService.list(uow, filters, page)


@router.get(
    "/documents/{document_id}",
    status_code=200,
    response_model=DocumentOut,
    summary="Get a document",
    description=("One document of any kind with its lines and, once posted, their stock moves."),
    responses=problems(404),
)
async def get_document(document_id: UUID, uow: UowDep) -> DocumentOutT:
    return await DocumentService.get(uow, document_id)


@router.patch(
    "/documents/{document_id}",
    status_code=200,
    response_model=DocumentOut,
    summary="Update a draft document",
    description=(
        "Partial header update with optional full line replacement of a `draft` document, "
        "guarded by "
        "`version` (stale versions give 409). Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
)
async def patch_document(
    document_id: UUID, body: DocumentPatch, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await DocumentService.patch(uow, actor, document_id, body)
    return await idem.respond(uow, out, status_code=200)


@router.delete(
    "/documents/{document_id}",
    status_code=204,
    summary="Delete a draft document",
    description=(
        "Deletes a `draft` document; approved, posted and cancelled documents cannot be deleted."
    ),
    responses=problems(404, 409),
)
async def delete_document(document_id: UUID, uow: UowDep, actor: ActorDep) -> Response:
    await DocumentService.delete(uow, actor, document_id)
    return Response(status_code=204)


@router.post(
    "/documents/{document_id}/post",
    status_code=200,
    response_model=DocumentOut,
    summary="Post a document",
    description=(
        "The ledger transaction: `draft` or `approved` becomes `posted` and writes one stock "
        "move per "
        "line. Guarded by `version`; shipments and negative adjustments fail with 422 when stock "
        "would go negative and the rule forbids it. Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
)
async def post_document(
    document_id: UUID,
    body: VersionIn,
    *,
    uow: UowDep,
    ctx: TenantCtxDep,
    actor: ActorDep,
    idem: IdempotencyDep,
) -> Response:
    """The ledger transaction (spec 7.3): `draft|approved -> posted`, with moves per line."""
    out = await DocumentService.post(uow, ctx, actor, document_id, body)
    return await idem.respond(uow, out, status_code=200)


@router.post(
    "/documents/{document_id}/approve",
    status_code=200,
    response_model=DocumentOut,
    summary="Approve a draft document",
    description=(
        "`draft` becomes `approved`, whether or not the approval rule is on. Guarded by `version`. "
        "Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
)
async def approve_document(
    document_id: UUID, body: VersionIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    """`draft -> approved` (D12: allowed whether or not the approval rule is on)."""
    out = await DocumentService.approve(uow, actor, document_id, body)
    return await idem.respond(uow, out, status_code=200)


@router.post(
    "/documents/{document_id}/cancel",
    status_code=200,
    response_model=DocumentOut,
    summary="Cancel a document",
    description=(
        "`draft` or `approved` becomes `cancelled`; posted documents are reversed instead. "
        "Guarded by `version`. Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
)
async def cancel_document(
    document_id: UUID, body: VersionIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    """`draft|approved -> cancelled`."""
    out = await DocumentService.cancel(uow, actor, document_id, body)
    return await idem.respond(uow, out, status_code=200)


@router.post(
    "/documents/{document_id}/reverse",
    status_code=200,
    response_model=DocumentOut,
    summary="Reverse a posted document",
    description=(
        "Creates and posts a mirrored document that undoes a posted one and returns the reversal. "
        "Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
)
async def reverse_document(
    document_id: UUID, uow: UowDep, ctx: TenantCtxDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    """Post a mirrored document of a posted one (D11); returns the reversal."""
    out = await DocumentService.reverse(uow, ctx, actor, document_id)
    return await idem.respond(uow, out, status_code=200)

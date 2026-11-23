"""Adjustment reasons (spec 5.4, 6.6) and document drafts (spec 5.4, 6.5)."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from decimal import Decimal
from typing import TYPE_CHECKING, Any, Final, cast
from uuid import UUID

from sqlalchemy.exc import IntegrityError

from app.modules.audit.service import AuditAction, AuditEntity, AuditService, diff
from app.modules.catalog.service import ItemService
from app.modules.catalog.units import to_base
from app.modules.documents import guards, numbering, planner
from app.modules.documents.models import AdjustmentReason, Document, DocumentLine
from app.modules.documents.numbering import display_number
from app.modules.documents.repo import AdjustmentReasonRepo, DocumentRepo
from app.modules.documents.schemas import (
    AdjustmentIn,
    AdjustmentLineIn,
    AdjustmentOut,
    AdjustmentReasonIn,
    AdjustmentReasonOut,
    AdjustmentReasonPatch,
    DocumentFilters,
    DocumentIn,
    DocumentOutT,
    DocumentPatch,
    DocumentSummaryOut,
    LineIn,
    LineOut,
    PatchLineIn,
    ReceiptIn,
    ReceiptOut,
    ShipmentIn,
    ShipmentOut,
    StockMoveOut,
    TransferIn,
    TransferLineIn,
    TransferOut,
    VersionIn,
)
from app.modules.documents.types import PlanDocument, PlanLine, PostableDoc
from app.modules.fleet.dock_service import DockService
from app.modules.fleet.loading import LoadLine, loads
from app.modules.fleet.service import VehicleService
from app.modules.ledger.service import LedgerService, LocationService
from app.modules.outbox.events import DocumentPosted, DocumentReversed
from app.modules.outbox.service import OutboxService
from app.modules.partners.service import CustomerService, SupplierService
from app.platform.clock import utcnow
from app.platform.db import UnitOfWork
from app.platform.db_errors import fk_violation, map_integrity_error, unique_violation
from app.platform.errors import AppError, Conflict, ErrorItem, NotFound, Unprocessable
from app.platform.ids import uuid7
from app.platform.messages import DEFAULT_ADJUSTMENT_REASONS, message
from app.platform.pagination import Page, PageParams, decode_cursor, encode_cursor

if TYPE_CHECKING:
    from datetime import datetime

    from sqlalchemy import Row

    from app.modules.documents.types import DocKind, DocStatus
    from app.modules.identity.schemas import Actor
    from app.modules.ledger.types import LocationIndex, MovePlan
    from app.modules.tenant.context import TenantContext

# Primary key (tenant_id, code): the only unique constraint a client can violate.
_UNIQUE: Final = {"pk_adjustment_reason": "code"}


@contextmanager
def _map_errors(*, in_use: bool = False) -> Iterator[None]:
    """Map known DB integrity errors (D15; FK on delete -> 409); re-raise anything else."""
    try:
        yield
    except IntegrityError as exc:
        mapped = map_integrity_error(exc, _UNIQUE, "adjustment_reason.in_use" if in_use else None)
        if mapped is None:
            raise
        raise mapped from exc


def _tenant(uow: UnitOfWork) -> UUID:
    if uow.tenant_id is None:
        msg = "this operation needs a UnitOfWork bound to a tenant"
        raise RuntimeError(msg)
    return uow.tenant_id


class AdjustmentReasonService:
    @staticmethod
    async def ensure_defaults(uow: UnitOfWork, tenant_id: UUID) -> None:
        """Insert the six default reasons that are missing (idempotent by code)."""
        await AdjustmentReasonRepo.insert_missing(
            uow.session, tenant_id, DEFAULT_ADJUSTMENT_REASONS
        )

    @staticmethod
    async def list(uow: UnitOfWork) -> Page[AdjustmentReasonOut]:
        rows = await AdjustmentReasonRepo.list(uow.session)
        return Page(items=[AdjustmentReasonOut.model_validate(r) for r in rows])

    @staticmethod
    async def get_active(uow: UnitOfWork, code: str) -> AdjustmentReasonOut | None:
        row = await AdjustmentReasonRepo.get(uow.session, code)
        if row is None or not row.is_active:
            return None
        return AdjustmentReasonOut.model_validate(row)

    @staticmethod
    async def _require(uow: UnitOfWork, code: str) -> AdjustmentReason:
        row = await AdjustmentReasonRepo.get(uow.session, code)
        if row is None:
            raise NotFound("adjustment_reason")
        return row

    @staticmethod
    async def create(
        uow: UnitOfWork,
        actor: Actor,  # noqa: ARG004  # no audit entity for code-keyed reference data
        data: AdjustmentReasonIn,
    ) -> AdjustmentReasonOut:
        row = AdjustmentReason(tenant_id=_tenant(uow), **data.model_dump())
        with _map_errors():
            uow.session.add(row)
            await uow.session.flush()
        return AdjustmentReasonOut.model_validate(row)

    @staticmethod
    async def patch(
        uow: UnitOfWork,
        actor: Actor,  # noqa: ARG004  # no audit entity for code-keyed reference data
        code: str,
        data: AdjustmentReasonPatch,
    ) -> AdjustmentReasonOut:
        row = await AdjustmentReasonService._require(uow, code)
        for field, value in data.model_dump(exclude_unset=True).items():
            setattr(row, field, value)
        await uow.session.flush()
        await uow.session.refresh(row)
        return AdjustmentReasonOut.model_validate(row)

    @staticmethod
    async def delete(
        uow: UnitOfWork,
        actor: Actor,  # noqa: ARG004  # no audit entity for code-keyed reference data
        code: str,
    ) -> None:
        row = await AdjustmentReasonService._require(uow, code)
        with _map_errors(in_use=True):
            await uow.session.delete(row)
            await uow.session.flush()


# --------------------------------------------------------------------------------------
# Document drafts
# --------------------------------------------------------------------------------------

# Duplicate delivery-note guard (migration 0006): the final word under concurrency.
_RECEIPT_REF_INDEX: Final = "document_receipt_external_ref_uq"
# A move can be reversed once (migration 0006): the final guard of `reverse`.
_REVERSES_MOVE_INDEX: Final = "stock_move_reverses_move_id_uq"
_PARTNER_KIND: Final[Mapping[str, str]] = {
    "receipt": "supplier",
    "shipment": "customer",
    "adjustment": "none",
    "transfer": "none",
}
# Header columns a PATCH may change; also what the audit diff records.
_HEADER_FIELDS: Final = ("partner_id", "external_ref", "occurred_at", "notes", "reason_code")
# Header fields that do not apply to a kind -> 422 `extra_forbidden` at ["body", field].
_FORBIDDEN_BY_KIND: Final[Mapping[str, frozenset[str]]] = {
    "receipt": frozenset({"reason_code"}),
    "shipment": frozenset({"reason_code"}),
    "adjustment": frozenset({"partner_id", "external_ref"}),
    "transfer": frozenset({"partner_id", "external_ref", "reason_code"}),
}
# Line locations a kind does not take (backlog W4): a receipt only puts away, a shipment
# only picks, an adjustment uses the default location.
_LINE_LOCATIONS_FORBIDDEN: Final[Mapping[str, tuple[str, ...]]] = {
    "receipt": ("location_from_id",),
    "shipment": ("location_to_id",),
    "adjustment": ("location_from_id", "location_to_id"),
    "transfer": (),
}

AnyLineIn = LineIn | AdjustmentLineIn | PatchLineIn | TransferLineIn


@dataclass(frozen=True)
class _NewLine:
    item_id: UUID
    qty: Decimal
    uom_code: str
    expected_qty_base: Decimal | None
    weight_kg: Decimal | None
    note: str | None
    location_from_id: UUID | None
    location_to_id: UUID | None
    vehicle_id: UUID | None = None


def _error(loc: list[str | int], code: str, message_en: str) -> ErrorItem:
    """An `errors[]` item shaped like the request-validation ones (same Hebrew text)."""
    return {
        "loc": loc,
        "code": code,
        "message_he": message("validation.failed")[0],
        "message_en": message_en,
    }


def _decimal_places(value: Decimal) -> int:
    exponent = value.normalize().as_tuple().exponent
    return -exponent if isinstance(exponent, int) and exponent < 0 else 0


def _shape_errors(kind: str, i: int, line: AnyLineIn) -> list[ErrorItem]:
    """Sign rules per kind (receipt/shipment/transfer `> 0`, adjustment `!= 0`), the fields
    a kind's line does not take, and a transfer line's two distinct locations; patch lines
    are signed and untyped, so this is their only check."""
    loc: list[str | int] = ["body", "lines", i]
    errors: list[ErrorItem] = []
    if kind == "adjustment":
        if line.qty == 0:
            errors.append(_error([*loc, "qty"], "not_equal", "qty must not be 0"))
    elif line.qty <= 0:
        errors.append(_error([*loc, "qty"], "greater_than", "qty must be greater than 0"))
    if kind in {"adjustment", "transfer"}:
        errors += [
            _error([*loc, f], "extra_forbidden", f"not valid on a {kind}")
            for f in ("expected_qty", "weight_kg")
            if getattr(line, f, None) is not None
        ]
    errors += [
        _error([*loc, f], "extra_forbidden", f"not valid on a {kind}")
        for f in _LINE_LOCATIONS_FORBIDDEN[kind]
        if getattr(line, f, None) is not None
    ]
    if kind != "shipment" and getattr(line, "vehicle_id", None) is not None:
        errors.append(_error([*loc, "vehicle_id"], "extra_forbidden", f"not valid on a {kind}"))
    if kind == "transfer":
        frm = getattr(line, "location_from_id", None)
        to = getattr(line, "location_to_id", None)
        errors += [
            _error([*loc, f], "missing", "a transfer line needs both locations")
            for f, v in (("location_from_id", frm), ("location_to_id", to))
            if v is None
        ]
        if frm is not None and frm == to:
            errors.append(
                _error(
                    [*loc, "location_to_id"],
                    "not_equal",
                    "location_to_id must differ from location_from_id",
                )
            )
    return errors


# FK constraints a draft write can violate when a referenced row vanishes concurrently.
_FK_PROBLEMS: Final[Mapping[str, Callable[[], AppError]]] = {
    "fk_document_line_item": lambda: NotFound("item"),
    "fk_document_line_uom": lambda: Unprocessable("uom.not_defined_for_item"),
    "fk_document_reason": lambda: Unprocessable("adjustment.reason_unknown"),
}


def _fk_problem(exc: IntegrityError) -> AppError | None:
    """The D16 problem for a known FK violation (SQLSTATE 23503), else None."""
    if not fk_violation(exc):
        return None
    for holder in (exc.orig, getattr(exc.orig, "__cause__", None)):
        name = getattr(holder, "constraint_name", None)
        if isinstance(name, str) and name in _FK_PROBLEMS:
            return _FK_PROBLEMS[name]()
    return None


def _line_locations(lines: Sequence[object]) -> set[UUID]:
    """Every location named on the lines (request lines or stored `DocumentLine`s)."""
    found: set[UUID] = set()
    for ln in lines:
        for field in ("location_from_id", "location_to_id"):
            value = getattr(ln, field, None)
            if value is not None:
                found.add(value)
    return found


def _header(row: Document) -> dict[str, object]:
    return {f: getattr(row, f) for f in _HEADER_FIELDS}


def _move_out(row: Row[Any], doc: Document) -> StockMoveOut:
    return StockMoveOut.model_validate(
        {
            **row._mapping,
            "document_kind": doc.kind,
            "document_number": display_number(doc.kind, doc.number),
        }
    )


def _line_out(line: DocumentLine, moves: list[StockMoveOut]) -> LineOut:
    return LineOut.model_validate(
        {
            "id": line.id,
            "line_no": line.line_no,
            "item_id": line.item_id,
            "qty": line.qty,
            "uom_code": line.uom_code,
            "uom_factor_snapshot": line.uom_factor_snapshot,
            "qty_base": line.qty_base,
            "expected_qty_base": line.expected_qty_base,
            "weight_kg": line.weight_kg,
            "note": line.note,
            "location_from_id": line.location_from_id,
            "location_to_id": line.location_to_id,
            "vehicle_id": line.vehicle_id,
            "moves": moves,
        }
    )


def _document_out(
    doc: Document, lines: Sequence[DocumentLine], moves: Sequence[Row[Any]]
) -> DocumentOutT:
    by_line: dict[UUID, list[StockMoveOut]] = {}
    for m in moves:
        by_line.setdefault(m.line_id, []).append(_move_out(m, doc))
    data: dict[str, object] = {
        "kind": doc.kind,
        "id": doc.id,
        "number": doc.number,
        "display_number": display_number(doc.kind, doc.number),
        "status": doc.status,
        "external_ref": doc.external_ref,
        "occurred_at": doc.occurred_at,
        "notes": doc.notes,
        "source": doc.source,
        "ref_document_id": doc.ref_document_id,
        "reversed_by_document_id": doc.reversed_by_document_id,
        "posted_at": doc.posted_at,
        "posted_by": doc.posted_by,
        "cancelled_at": doc.cancelled_at,
        "version": doc.version,
        "created_at": doc.created_at,
        "updated_at": doc.updated_at,
        "lines": [_line_out(ln, by_line.get(ln.id, [])) for ln in lines],
    }
    if doc.kind == "receipt":
        return ReceiptOut.model_validate({**data, "supplier_id": doc.partner_id})
    if doc.kind == "shipment":
        return ShipmentOut.model_validate({**data, "customer_id": doc.partner_id})
    if doc.kind == "transfer":
        return TransferOut.model_validate(data)
    return AdjustmentOut.model_validate({**data, "reason_code": doc.reason_code})


class DocumentService:
    """Draft lifecycle of receipts, shipments and adjustments.

    Approve / post / cancel / reverse (Tasks 4.5-4.6) are added to this class; it is the
    documents side of the ledger's `PostingPort` (D10).
    """

    # ---- validation helpers ------------------------------------------------------------

    @staticmethod
    async def _check_partner(uow: UnitOfWork, kind: str, partner_id: UUID) -> None:
        """The partner exists and is of the kind's type, else 422 (D16)."""
        if kind == "receipt":
            ok = await SupplierService.exists(uow, partner_id)
        else:
            ok = await CustomerService.exists(uow, partner_id)
        if not ok:
            raise Unprocessable("document.partner_mismatch")

    @staticmethod
    async def _check_reason(
        uow: UnitOfWork, code: str | None, notes: str | None, *, must_be_active: bool = True
    ) -> None:
        """Reason known (and active when newly chosen); `requires_note` needs `notes`."""
        requires_note: bool | None
        if code is None:  # pragma: no cover - adjustments always carry a reason
            requires_note = None
        elif must_be_active:
            reason = await AdjustmentReasonService.get_active(uow, code)
            requires_note = None if reason is None else reason.requires_note
        else:
            row = await AdjustmentReasonRepo.get(uow.session, code)
            requires_note = None if row is None else row.requires_note
        if requires_note is None:
            raise Unprocessable("adjustment.reason_unknown")
        if requires_note and not (notes or "").strip():
            raise Unprocessable("adjustment.reason_note_required")

    @staticmethod
    async def _build_lines(
        uow: UnitOfWork, kind: str, lines: Sequence[AnyLineIn]
    ) -> list[_NewLine]:
        """Validate request lines against the catalog (quantities stay in their unit)."""
        shape = [e for i, ln in enumerate(lines) for e in _shape_errors(kind, i, ln)]
        if shape:
            raise Unprocessable("validation.failed", errors=shape)

        item_ids = {ln.item_id for ln in lines}
        active = await ItemService.active_flags(uow, item_ids)
        factors = await ItemService.factors_for(uow, item_ids)
        uoms = await ItemService.uom_info(uow, {ln.uom_code for ln in lines})
        # Slots / warehouses named on lines (backlog W4); re-checked under lock at post.
        await LocationService.check_usable(uow, _line_locations(lines))
        # Trucks (backlog F2): named ones must be active; with one active truck in the fleet,
        # a shipment line without one travels on it.
        named = {v for ln in lines if (v := getattr(ln, "vehicle_id", None)) is not None}
        await VehicleService.check_usable(uow, named)
        sole = await VehicleService.sole_active(uow) if kind == "shipment" else None

        built: list[_NewLine] = []
        precision_errors: list[ErrorItem] = []
        for i, ln in enumerate(lines):
            if ln.item_id not in active:
                raise NotFound("item")  # D16
            if not active[ln.item_id]:
                raise Unprocessable("document.item_inactive", extra={"item_id": str(ln.item_id)})
            uom = uoms.get(ln.uom_code)
            if uom is not None and uom.is_weight:
                raise Unprocessable("uom.weight_not_countable", detail=ln.uom_code)
            factor = factors.get((ln.item_id, ln.uom_code))
            if uom is None or factor is None:
                raise Unprocessable("uom.not_defined_for_item", detail=ln.uom_code)
            if _decimal_places(ln.qty) > uom.precision:
                precision_errors.append(
                    _error(
                        ["body", "lines", i, "qty"],
                        "precision",
                        f"{ln.uom_code} allows {uom.precision} decimal places",
                    )
                )
            expected: Decimal | None = getattr(ln, "expected_qty", None)
            built.append(
                _NewLine(
                    item_id=ln.item_id,
                    qty=ln.qty,
                    uom_code=ln.uom_code,
                    expected_qty_base=None if expected is None else to_base(expected, factor),
                    weight_kg=getattr(ln, "weight_kg", None),
                    note=ln.note,
                    location_from_id=getattr(ln, "location_from_id", None),
                    location_to_id=getattr(ln, "location_to_id", None),
                    vehicle_id=getattr(ln, "vehicle_id", None) or sole,
                )
            )
        if precision_errors:
            raise Unprocessable("validation.failed", errors=precision_errors)
        return built

    @staticmethod
    async def _duplicate_ref(
        uow: UnitOfWork, partner_id: UUID, external_ref: str, exclude: UUID | None
    ) -> Conflict | None:
        found = await DocumentRepo.receipt_with_ref(
            uow.session, partner_id, external_ref, exclude=exclude
        )
        if found is None:
            return None
        return Conflict(
            "receipt.duplicate_external_ref", extra={"existing_document_id": str(found)}
        )

    @staticmethod
    async def _write(
        uow: UnitOfWork,
        apply: Callable[[], Awaitable[None]],
        *,
        document_id: UUID,
        partner_id: UUID | None,
        external_ref: str | None,
    ) -> None:
        """Run `apply()` (adds/changes rows, flushes) inside a savepoint.

        A racing duplicate delivery note (`23505` on the partial index, the final guard) is
        looked up with the plain target values passed in, never through ORM attributes,
        which the savepoint rollback expires, and reported as `409
        receipt.duplicate_external_ref`. A foreign-key violation from a line item / uom or
        reason removed concurrently maps to the problem the pre-checks would give (D16);
        anything else is re-raised.
        """
        try:
            async with uow.session.begin_nested():
                await apply()
        except IntegrityError as exc:
            if unique_violation(exc) == _RECEIPT_REF_INDEX:
                conflict = None
                if partner_id is not None and external_ref is not None:
                    conflict = await DocumentService._duplicate_ref(
                        uow, partner_id, external_ref, document_id
                    )
                raise conflict or Conflict("receipt.duplicate_external_ref") from exc
            mapped = _fk_problem(exc) or map_integrity_error(exc, {}, None)
            if mapped is None:
                raise
            raise mapped from exc

    @staticmethod
    def _line_rows(
        tenant_id: UUID, document_id: UUID, lines: Sequence[_NewLine]
    ) -> list[DocumentLine]:
        return [
            DocumentLine(
                id=uuid7(),
                tenant_id=tenant_id,
                document_id=document_id,
                line_no=n,
                item_id=ln.item_id,
                qty=ln.qty,
                uom_code=ln.uom_code,
                expected_qty_base=ln.expected_qty_base,
                weight_kg=ln.weight_kg,
                note=ln.note,
                location_from_id=ln.location_from_id,
                location_to_id=ln.location_to_id,
                vehicle_id=ln.vehicle_id,
            )
            for n, ln in enumerate(lines, start=1)
        ]

    @staticmethod
    async def _require(uow: UnitOfWork, document_id: UUID, *, for_update: bool) -> Document:
        row = await DocumentRepo.get(uow.session, document_id, for_update=for_update)
        if row is None:
            raise NotFound("document")
        return row

    @staticmethod
    async def _version_conflict(uow: UnitOfWork, row: Document) -> Conflict:
        """409 with who changed the document last (newest audit row, else creator) (D13)."""
        user_id, at = await AuditService.last_change(uow, AuditEntity.document, row.id)
        changed_by = user_id or row.created_by
        changed_at = at or row.updated_at
        return Conflict(
            "version.conflict",
            extra={
                "current_version": row.version,
                "changed_by": None if changed_by is None else str(changed_by),
                "changed_at": changed_at.isoformat(),
            },
        )

    # ---- queries -----------------------------------------------------------------------

    @staticmethod
    async def get(uow: UnitOfWork, document_id: UUID) -> DocumentOutT:
        """The document with its lines; posted documents carry their moves per line."""
        doc = await DocumentService._require(uow, document_id, for_update=False)
        lines = await DocumentRepo.lines(uow.session, doc.id)
        moves = await DocumentRepo.moves(uow.session, doc.id) if doc.status == "posted" else []
        return _document_out(doc, lines, moves)

    @staticmethod
    async def list(
        uow: UnitOfWork, filters: DocumentFilters, page: PageParams
    ) -> Page[DocumentSummaryOut]:
        """Newest first (D20); `item_id` matches documents with a line of that item."""
        before = decode_cursor(page.cursor) if page.cursor else None
        rows = await DocumentRepo.list(uow.session, filters, before, page.limit)
        has_more = len(rows) > page.limit
        rows = rows[: page.limit]
        items = [
            DocumentSummaryOut.model_validate(
                {
                    "id": doc.id,
                    "kind": doc.kind,
                    "status": doc.status,
                    "number": doc.number,
                    "display_number": display_number(doc.kind, doc.number),
                    "partner_id": doc.partner_id,
                    "external_ref": doc.external_ref,
                    "occurred_at": doc.occurred_at,
                    "line_count": count,
                    "version": doc.version,
                }
            )
            for doc, count in rows
        ]
        return Page(items=items, next_cursor=encode_cursor(rows[-1][0].id) if has_more else None)

    # ---- commands ----------------------------------------------------------------------

    @staticmethod
    async def create(
        uow: UnitOfWork, actor: Actor, kind: DocKind, data: DocumentIn
    ) -> DocumentOutT:
        """A new draft (no number); partner, reason, lines and delivery note validated."""
        partner_id: UUID | None = None
        external_ref: str | None = None
        reason_code: str | None = None
        if isinstance(data, ReceiptIn) and kind == "receipt":
            partner_id, external_ref = data.supplier_id, data.external_ref
        elif isinstance(data, ShipmentIn) and kind == "shipment":
            partner_id, external_ref = data.customer_id, data.external_ref
        elif isinstance(data, AdjustmentIn) and kind == "adjustment":
            reason_code = data.reason_code
        elif isinstance(data, TransferIn) and kind == "transfer":
            pass
        else:  # pragma: no cover - routes always pass a matching pair
            msg = f"body {type(data).__name__} does not match kind {kind}"
            raise TypeError(msg)

        if partner_id is not None:
            await DocumentService._check_partner(uow, kind, partner_id)
        if reason_code is not None:
            await DocumentService._check_reason(uow, reason_code, data.notes)
        lines = await DocumentService._build_lines(uow, kind, data.lines)
        if kind == "receipt" and partner_id is not None and external_ref is not None:
            dup = await DocumentService._duplicate_ref(uow, partner_id, external_ref, None)
            if dup is not None:
                raise dup

        tenant_id = _tenant(uow)
        doc = Document(
            id=uuid7(),
            tenant_id=tenant_id,
            kind=kind,
            status="draft",
            partner_kind=_PARTNER_KIND[kind],
            partner_id=partner_id,
            external_ref=external_ref,
            occurred_at=data.occurred_at or utcnow(),
            notes=data.notes,
            source="manual",
            reason_code=reason_code,
            version=1,
            created_by=actor.principal.user_id,
        )

        async def apply() -> None:
            uow.session.add(doc)
            await uow.session.flush()
            uow.session.add_all(DocumentService._line_rows(tenant_id, doc.id, lines))
            await uow.session.flush()

        await DocumentService._write(
            uow, apply, document_id=doc.id, partner_id=partner_id, external_ref=external_ref
        )
        await AuditService.record(
            uow,
            entity=AuditEntity.document,
            entity_id=doc.id,
            action=AuditAction.create,
            diff=diff({}, {"kind": kind, **_header(doc), "lines": len(lines)}),
            actor=actor,
        )
        return await DocumentService.get(uow, doc.id)

    @staticmethod
    async def patch(
        uow: UnitOfWork, actor: Actor, document_id: UUID, data: DocumentPatch
    ) -> DocumentOutT:
        """Draft only; `version` checked under a row lock (D13); `lines` replace all lines.

        A patch that changes nothing keeps the version and writes no audit row.
        """
        doc = await DocumentService._require(uow, document_id, for_update=True)
        if doc.status != "draft":
            raise Conflict("document.not_draft")
        if data.version != doc.version:
            raise await DocumentService._version_conflict(uow, doc)
        fields = data.model_fields_set - {"version"}
        forbidden = sorted(fields & _FORBIDDEN_BY_KIND[doc.kind])
        if forbidden:
            raise Unprocessable(
                "validation.failed",
                errors=[
                    _error(["body", f], "extra_forbidden", f"not valid on a {doc.kind}")
                    for f in forbidden
                ],
            )

        before = _header(doc)
        updates: dict[str, Any] = {
            f: getattr(data, f)
            for f in _HEADER_FIELDS
            if f in fields and getattr(data, f) != before[f]
        }
        if "partner_id" in updates:
            await DocumentService._check_partner(uow, doc.kind, updates["partner_id"])
        if doc.kind == "adjustment" and {"reason_code", "notes"} & updates.keys():
            await DocumentService._check_reason(
                uow,
                updates.get("reason_code", doc.reason_code),
                updates.get("notes", doc.notes),
                must_be_active="reason_code" in updates,
            )
        new_lines = (
            None
            if data.lines is None
            else await DocumentService._build_lines(uow, doc.kind, data.lines)
        )
        partner_id = updates.get("partner_id", doc.partner_id)
        external_ref = updates.get("external_ref", doc.external_ref)
        if (
            doc.kind == "receipt"
            and {"partner_id", "external_ref"} & updates.keys()
            and partner_id is not None
            and external_ref is not None
        ):
            dup = await DocumentService._duplicate_ref(uow, partner_id, external_ref, doc.id)
            if dup is not None:
                raise dup
        if not updates and new_lines is None:
            return await DocumentService.get(uow, doc.id)

        old_count = await DocumentRepo.line_count(uow.session, doc.id)
        tenant_id = _tenant(uow)

        async def apply() -> None:
            for f, value in updates.items():
                setattr(doc, f, value)
            doc.version += 1
            if new_lines is not None:
                await DocumentRepo.delete_lines(uow.session, doc.id)
                uow.session.add_all(DocumentService._line_rows(tenant_id, doc.id, new_lines))
            await uow.session.flush()

        await DocumentService._write(
            uow, apply, document_id=document_id, partner_id=partner_id, external_ref=external_ref
        )
        changes = diff(before, _header(doc))
        if new_lines is not None:
            changes["lines"] = {"from": old_count, "to": len(new_lines)}
        await AuditService.record(
            uow,
            entity=AuditEntity.document,
            entity_id=doc.id,
            action=AuditAction.update,
            diff=changes,
            actor=actor,
        )
        await uow.session.refresh(doc)
        return await DocumentService.get(uow, doc.id)

    @staticmethod
    async def delete(uow: UnitOfWork, actor: Actor, document_id: UUID) -> None:
        """Draft only (`409 document.immutable`); its lines go with it (FK cascade)."""
        doc = await DocumentService._require(uow, document_id, for_update=True)
        if doc.status != "draft":
            raise Conflict("document.immutable")
        before = {"kind": doc.kind, **_header(doc)}
        await DockService.release(uow, document_id)
        await uow.session.delete(doc)
        await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.document,
            entity_id=document_id,
            action=AuditAction.delete,
            diff=diff(before, {}),
            actor=actor,
        )

    @staticmethod
    async def post(
        uow: UnitOfWork, ctx: TenantContext, actor: Actor, document_id: UUID, data: VersionIn
    ) -> DocumentOutT:
        """`draft|approved -> posted` through the ledger transaction (spec 7.3, D10)."""
        await LedgerService.post_document(
            uow, ctx, actor, document_id, version=data.version, port=DocumentPostingPort()
        )
        await DockService.release(uow, document_id)
        return await DocumentService.get(uow, document_id)

    @staticmethod
    async def approve(
        uow: UnitOfWork, actor: Actor, document_id: UUID, data: VersionIn
    ) -> DocumentOutT:
        """`draft -> approved` (`409 document.not_draft` otherwise); allowed whether or not
        `require_approval_before_post` is on (D12)."""
        doc = await DocumentService._require(uow, document_id, for_update=True)
        if doc.status != "draft":
            raise Conflict("document.not_draft")
        if data.version != doc.version:
            raise await DocumentService._version_conflict(uow, doc)
        doc.status = "approved"
        doc.version += 1
        await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.document,
            entity_id=doc.id,
            action=AuditAction.update,
            diff=diff({"status": "draft"}, {"status": "approved"}),
            actor=actor,
        )
        await uow.session.refresh(doc)
        return await DocumentService.get(uow, doc.id)

    @staticmethod
    async def cancel(
        uow: UnitOfWork, actor: Actor, document_id: UUID, data: VersionIn
    ) -> DocumentOutT:
        """`draft|approved -> cancelled` (`409 document.immutable` otherwise, D12). A
        cancelled receipt frees its delivery note (the partial unique index skips it)."""
        doc = await DocumentService._require(uow, document_id, for_update=True)
        if doc.status not in {"draft", "approved"}:
            raise Conflict("document.immutable")
        if data.version != doc.version:
            raise await DocumentService._version_conflict(uow, doc)
        before = doc.status
        doc.status = "cancelled"
        doc.cancelled_at = utcnow()
        doc.cancelled_by = actor.principal.user_id
        doc.version += 1
        await uow.session.flush()
        await DockService.release(uow, doc.id)
        await AuditService.record(
            uow,
            entity=AuditEntity.document,
            entity_id=doc.id,
            action=AuditAction.cancel,
            diff=diff({"status": before}, {"status": "cancelled"}),
            actor=actor,
        )
        await uow.session.refresh(doc)
        return await DocumentService.get(uow, doc.id)

    @staticmethod
    async def reverse(
        uow: UnitOfWork, ctx: TenantContext, actor: Actor, document_id: UUID
    ) -> DocumentOutT:
        """Post a mirrored document of a posted one (spec 6.5, D11); returns the reversal.

        The original is locked `FOR UPDATE` first, so a concurrent reverse waits and then
        sees `reversed_by_document_id`; the unique `stock_move.reverses_move_id` index is
        the final guard (`23505` -> `409 document.already_reversed`). The reversal is
        posted through the ledger transaction, so the negative-stock guard applies.
        """
        orig = await DocumentService._require(uow, document_id, for_update=True)
        if orig.status != "posted":
            raise Conflict("document.immutable")
        if orig.reversed_by_document_id is not None:
            raise Conflict("document.already_reversed")
        orig_lines = await DocumentRepo.lines(uow.session, orig.id)
        tenant_id = _tenant(uow)
        reversal = Document(
            id=uuid7(),
            tenant_id=tenant_id,
            kind=orig.kind,
            status="draft",
            partner_kind=orig.partner_kind,
            partner_id=orig.partner_id,
            external_ref=None,  # the receipt delivery-note index would reject a copy
            occurred_at=utcnow(),
            notes=orig.notes,
            source="reversal",
            ref_document_id=orig.id,
            reason_code=orig.reason_code,
            version=1,
            created_by=actor.principal.user_id,
        )
        uow.session.add(reversal)
        await uow.session.flush()
        uow.session.add_all(
            DocumentLine(
                id=uuid7(),
                tenant_id=tenant_id,
                document_id=reversal.id,
                line_no=ln.line_no,
                item_id=ln.item_id,
                qty=ln.qty,
                uom_code=ln.uom_code,
                expected_qty_base=ln.expected_qty_base,
                weight_kg=ln.weight_kg,
                note=ln.note,
                location_from_id=ln.location_from_id,
                location_to_id=ln.location_to_id,
            )
            for ln in orig_lines
        )
        await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.document,
            entity_id=reversal.id,
            action=AuditAction.create,
            diff=diff(
                {},
                {
                    "kind": reversal.kind,
                    "source": "reversal",
                    "ref_document_id": orig.id,
                    "lines": len(orig_lines),
                },
            ),
            actor=actor,
        )
        try:
            await LedgerService.post_document(
                uow, ctx, actor, reversal.id, version=1, port=DocumentPostingPort()
            )
        except IntegrityError as exc:
            if unique_violation(exc) == _REVERSES_MOVE_INDEX:
                raise Conflict("document.already_reversed") from exc
            raise
        orig.reversed_by_document_id = reversal.id
        await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.document,
            entity_id=orig.id,
            action=AuditAction.reverse,
            diff=diff({"reversed_by_document_id": None}, {"reversed_by_document_id": reversal.id}),
            actor=actor,
        )
        await OutboxService.emit(
            uow,
            DocumentReversed(document_id=orig.id, reversal_document_id=reversal.id, kind=orig.kind),
        )
        return await DocumentService.get(uow, reversal.id)


# --------------------------------------------------------------------------------------
# Posting: the documents side of the ledger's `PostingPort` (D10)
# --------------------------------------------------------------------------------------


@dataclass(frozen=True)
class PostingDoc:
    """A document locked `FOR UPDATE` with what the guards need, loaded in `lock`."""

    row: Document
    lines: tuple[DocumentLine, ...]
    postable: PostableDoc
    # D13 extras are read in `lock` because the guard step is synchronous.
    version_conflict: Conflict

    @property
    def id(self) -> UUID:
        return self.row.id

    @property
    def kind(self) -> str:
        return self.row.kind

    @property
    def occurred_at(self) -> datetime:
        return self.row.occurred_at


async def _reversal_snapshot(uow: UnitOfWork, doc: PostingDoc) -> PlanDocument:
    """The plan input of a reversal: its lines (copied 1:1, in `line_no` order) paired
    with the original's moves (same order); factors are the original snapshots."""
    row = doc.row
    if row.ref_document_id is None:  # pragma: no cover - `reverse` always sets it
        msg = f"reversal {row.id} has no ref_document_id"
        raise RuntimeError(msg)
    originals = tuple(await LedgerService.moves_for_document(uow, row.ref_document_id))
    # The mirror puts stock back where it came from: those locations must still be active
    # (system counterparties always are), locked FOR SHARE like any posting's locations.
    await LocationService.check_usable(
        uow,
        {m.location_from_id for m in originals} | {m.location_to_id for m in originals},
        internal_only=False,
        lock=True,
    )
    if len(originals) != len(doc.lines):  # pragma: no cover - one move per line (stamp_lines)
        msg = f"reversal {row.id}: {len(doc.lines)} lines but {len(originals)} original moves"
        raise RuntimeError(msg)
    lines = tuple(
        PlanLine(
            id=ln.id,
            item_id=ln.item_id,
            qty=ln.qty,
            uom_code=ln.uom_code,
            factor_to_base=orig.uom_factor_snapshot,
        )
        for ln, orig in zip(doc.lines, originals, strict=True)
    )
    return PlanDocument(
        id=row.id,
        kind=cast("DocKind", row.kind),
        source=row.source,
        reason_code=row.reason_code,
        lines=lines,
        original_moves=originals,
    )


async def _check_loads(
    uow: UnitOfWork,
    lines: Sequence[DocumentLine],
    factors: Mapping[tuple[UUID, str], Decimal],
) -> None:
    """Each truck stays within its payload and pallet spots (backlog F4), else 422
    `shipment.overweight` / `shipment.over_capacity` naming the first truck over. Lines
    without a truck are not checked; an item without a net weight adds no weight."""
    carried = [ln for ln in lines if ln.vehicle_id is not None]
    if not carried:
        return
    vehicles = await VehicleService.by_ids(uow, {ln.vehicle_id for ln in carried if ln.vehicle_id})
    weights = await ItemService.net_weights(uow, {ln.item_id for ln in carried})
    per_vehicle = loads(
        LoadLine(
            vehicle_id=ln.vehicle_id,
            item_id=ln.item_id,
            qty_base=to_base(ln.qty, factors[(ln.item_id, ln.uom_code)]),
            net_weight_g=weights.get(ln.item_id),
            pallet_factor=factors.get((ln.item_id, "pallet")),
        )
        for ln in carried
        if ln.vehicle_id is not None
    )
    for vehicle_id in sorted(per_vehicle):
        load, vehicle = per_vehicle[vehicle_id], vehicles[vehicle_id]
        if not vehicle.is_active:
            raise Unprocessable("vehicle.inactive", detail=str(vehicle_id))
        payload = Decimal(vehicle.payload_kg)
        if load.weight_kg > payload:
            raise Unprocessable(
                "shipment.overweight",
                extra={
                    "vehicle_id": str(vehicle_id),
                    "weight_kg": str(load.weight_kg.quantize(Decimal("0.1"))),
                    "payload_kg": str(payload),
                },
            )
        if load.pallets > vehicle.pallet_spots:
            raise Unprocessable(
                "shipment.over_capacity",
                extra={
                    "vehicle_id": str(vehicle_id),
                    "pallets": load.pallets,
                    "pallet_spots": vehicle.pallet_spots,
                },
            )


class DocumentPostingPort:
    """Implements `app.modules.ledger.ports.PostingPort[TenantContext, PostingDoc,
    PlanDocument]`; `LedgerService.post_document` calls these in spec 7.3 order."""

    async def lock(self, uow: UnitOfWork, doc_id: UUID) -> PostingDoc:
        row = await DocumentService._require(uow, doc_id, for_update=True)
        lines = tuple(await DocumentRepo.lines(uow.session, row.id))
        active = await ItemService.active_flags(uow, {ln.item_id for ln in lines})
        inactive = tuple(
            dict.fromkeys(ln.item_id for ln in lines if not active.get(ln.item_id, False))
        )
        postable = PostableDoc(
            id=row.id,
            kind=cast("DocKind", row.kind),
            status=cast("DocStatus", row.status),
            version=row.version,
            line_count=len(lines),
            inactive_item_ids=inactive,
            source=row.source,
        )
        conflict = await DocumentService._version_conflict(uow, row)
        return PostingDoc(row=row, lines=lines, postable=postable, version_conflict=conflict)

    def assert_postable(
        self, doc: PostingDoc, ctx: TenantContext, *, expected_version: int
    ) -> None:
        try:
            guards.assert_postable(doc.postable, ctx, expected_version=expected_version)
        except Conflict as exc:
            if exc.code == "version.conflict":
                raise doc.version_conflict from None
            raise

    async def snapshot(self, uow: UnitOfWork, doc: PostingDoc) -> PlanDocument:
        """Factors from the item's unit tree as it is now (a unit removed after the draft
        was written -> 422 `uom.not_defined_for_item`); the duplicate delivery-note check
        runs again (spec 6.5: at create and at post). A reversal mirrors the original's
        moves instead (D11)."""
        if doc.row.source == "reversal":
            return await _reversal_snapshot(uow, doc)
        # FOR SHARE in id order: a concurrent retire / layout PUT waits for this posting
        # (or this posting sees the slot retired), so stock never lands in a retired slot.
        await LocationService.check_usable(uow, _line_locations(doc.lines), lock=True)
        factors = await ItemService.factors_for(uow, {ln.item_id for ln in doc.lines})
        plan_lines: list[PlanLine] = []
        for ln in doc.lines:
            factor = factors.get((ln.item_id, ln.uom_code))
            if factor is None:
                raise Unprocessable("uom.not_defined_for_item", detail=ln.uom_code)
            plan_lines.append(
                PlanLine(
                    id=ln.id,
                    item_id=ln.item_id,
                    qty=ln.qty,
                    uom_code=ln.uom_code,
                    factor_to_base=factor,
                    location_from_id=ln.location_from_id,
                    location_to_id=ln.location_to_id,
                )
            )
        row = doc.row
        if row.kind == "shipment":
            await _check_loads(uow, doc.lines, factors)
        if row.kind == "receipt" and row.partner_id is not None and row.external_ref is not None:
            dup = await DocumentService._duplicate_ref(
                uow, row.partner_id, row.external_ref, row.id
            )
            if dup is not None:
                raise dup
        return PlanDocument(
            id=row.id,
            kind=cast("DocKind", row.kind),
            source=row.source,
            reason_code=row.reason_code,
            lines=tuple(plan_lines),
        )

    def plan(
        self, doc: PlanDocument, ctx: TenantContext, locations: LocationIndex
    ) -> list[MovePlan]:
        return planner.plan(doc, ctx, locations)

    def assert_not_negative(
        self,
        on_hand: Decimal,
        delta: Decimal,
        *,
        location_kind: str,
        ctx: TenantContext,
        item_id: UUID,
        location_id: UUID,
    ) -> None:
        guards.assert_not_negative(
            on_hand,
            delta,
            location_kind=location_kind,
            ctx=ctx,
            item_id=item_id,
            location_id=location_id,
        )

    async def allocate_number(self, uow: UnitOfWork, kind: str) -> int:
        return await numbering.allocate(uow, kind)

    async def stamp_lines(self, uow: UnitOfWork, moves: Sequence[MovePlan]) -> None:
        await DocumentRepo.stamp_lines(uow.session, moves)

    async def mark_posted(
        self,
        uow: UnitOfWork,
        actor: Actor,
        doc: PostingDoc,
        number: int,
        item_ids: list[UUID],
        *,
        now: datetime,
    ) -> None:
        row = doc.row
        before = {"status": row.status, "number": row.number}
        row.status = "posted"
        row.number = number
        row.posted_at = now
        row.posted_by = actor.principal.user_id
        row.version += 1
        await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.document,
            entity_id=row.id,
            action=AuditAction.post,
            diff=diff(before, {"status": row.status, "number": number}),
            actor=actor,
        )
        await OutboxService.emit(
            uow,
            DocumentPosted(
                document_id=row.id,
                kind=row.kind,
                number=number,
                item_ids=item_ids,
                occurred_at=row.occurred_at,
            ),
        )

    async def reorder_points(
        self, uow: UnitOfWork, item_ids: Sequence[UUID]
    ) -> dict[UUID, Decimal]:
        return await ItemService.reorder_points(uow, item_ids)

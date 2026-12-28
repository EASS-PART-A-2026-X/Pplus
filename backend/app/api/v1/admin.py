"""Admin endpoints: ledger rebuild/compare and its history, idempotency purge (spec §6.6,
§7.4)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response

from app.api.deps import ActorDep, IdempotencyDep, UowDep, get_settings_dep, require_role
from app.api.metrics import record_ledger_drift
from app.api.v1.docs import KEYED, problems
from app.modules.audit.schemas import AuditFilters, AuditOut
from app.modules.audit.service import AuditService
from app.modules.idempotency.schemas import PurgeOut
from app.modules.idempotency.service import IdempotencyService
from app.modules.ledger.schemas import BalanceCheckOut
from app.modules.ledger.service import LedgerService
from app.platform.clock import utcnow
from app.platform.pagination import Page, PageParams
from app.platform.settings import Settings

router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(require_role("admin"))])
# `/audit` is not under the `/admin` prefix (spec §6.6).
audit_router = APIRouter(tags=["admin"])


@router.post(
    "/ledger/rebuild",
    response_model=BalanceCheckOut,
    status_code=200,
    summary="Rebuild and compare the ledger",
    description=(
        "Recomputes balances from the ledger entries, compares them with the stored "
        "balances and records the result. Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED),
)
async def rebuild_ledger(uow: UowDep, actor: ActorDep, idem: IdempotencyDep) -> Response:
    out = await LedgerService.rebuild(uow, actor)
    record_ledger_drift(out.drift_count)
    return await idem.respond(uow, out, status_code=200)


@router.get(
    "/ledger/checks",
    response_model=Page[BalanceCheckOut],
    status_code=200,
    summary="List ledger checks",
    description="History of rebuild/compare runs, newest first.",
    responses=problems(422),
)
async def list_ledger_checks(uow: UowDep) -> Page[BalanceCheckOut]:
    return await LedgerService.list_checks(uow)


@router.post(
    "/idempotency/purge",
    response_model=PurgeOut,
    status_code=200,
    summary="Purge expired idempotency keys",
    responses=problems(422),
    description=(
        "Deletes the tenant's idempotency rows older than IDEMPOTENCY_TTL_HOURS (default "
        "48 h) and returns how many were removed. Not keyed: running it twice is harmless. "
        "EX1 stand-in for the scheduled cleanup job."
    ),
)
async def purge_idempotency(
    uow: UowDep, settings: Annotated[Settings, Depends(get_settings_dep)]
) -> PurgeOut:
    deleted = await IdempotencyService.purge(
        uow, now=utcnow(), ttl_hours=settings.idempotency_ttl_hours
    )
    return PurgeOut(deleted=deleted)


@audit_router.get(
    "/audit",
    status_code=200,
    response_model=Page[AuditOut],
    summary="Audit history of one entity",
    description=(
        "Cursor-paginated audit rows of the entity named by the required `entity` and "
        "`entity_id` query parameters, newest first."
    ),
    responses=problems(422),
)
async def list_audit(
    uow: UowDep,
    filters: Annotated[AuditFilters, Query()],
    page: Annotated[PageParams, Query()],
) -> Page[AuditOut]:
    return await AuditService.list(uow, filters, page)

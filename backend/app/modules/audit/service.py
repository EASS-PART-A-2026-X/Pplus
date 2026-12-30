"""Audit trail (spec §5.6): services record `{field: {from, to}}` in their own transaction."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import date, datetime
from decimal import Decimal
from enum import Enum
from typing import TYPE_CHECKING
from uuid import UUID

from sqlalchemy import select

from app.modules.audit.models import AuditLog
from app.modules.audit.schemas import (
    AuditAction,
    AuditEntity,
    AuditFilters,
    AuditOut,
)
from app.platform.pagination import PageParams, apply_cursor, page_from_rows

if TYPE_CHECKING:
    from app.modules.identity.schemas import Actor
    from app.platform.db import UnitOfWork
    from app.platform.pagination import Page


# AuditAction/AuditEntity are defined in `schemas` (no import cycle) and re-exported here.
__all__ = ["AuditAction", "AuditEntity", "AuditService", "diff"]


def _json_safe(value: object) -> object:
    """Decimal → str (exact), UUID → str, dates → ISO 8601, enums → value; recursive."""
    if isinstance(value, Enum):
        return _json_safe(value.value)
    if isinstance(value, Decimal | UUID):
        return str(value)
    if isinstance(value, datetime | date):
        return value.isoformat()
    if isinstance(value, Mapping):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, list | tuple | set | frozenset):
        return [_json_safe(v) for v in value]
    return value


def diff(before: Mapping[str, object], after: Mapping[str, object]) -> dict[str, dict[str, object]]:
    """Only the keys whose value changed, as `{field: {"from": .., "to": ..}}` (JSON-safe).

    A key present on one side only compares against None. Values are compared before
    conversion, so `Decimal("1.0")` and `Decimal("1.00")` count as unchanged.
    """
    keys = list(before) + [k for k in after if k not in before]
    changes: dict[str, dict[str, object]] = {}
    for k in keys:
        old, new = before.get(k), after.get(k)
        if old != new:
            changes[k] = {"from": _json_safe(old), "to": _json_safe(new)}
    return changes


class AuditService:
    @staticmethod
    async def record(
        uow: UnitOfWork,
        *,
        entity: AuditEntity,
        entity_id: UUID,
        action: AuditAction,
        diff: dict[str, dict[str, object]],
        actor: Actor,
    ) -> None:
        """Add one `audit_log` row to the caller's transaction (commits with the change)."""
        principal = actor.principal
        uow.session.add(
            AuditLog(
                tenant_id=principal.tenant_id,
                entity=entity.value,
                entity_id=entity_id,
                action=action.value,
                diff=diff,
                user_id=principal.user_id,
                request_id=None if actor.request_id is None else str(actor.request_id),
                via=principal.via,
                conversation_id=principal.conversation_id,
            )
        )
        await uow.session.flush()

    @staticmethod
    async def last_change(
        uow: UnitOfWork, entity: AuditEntity, entity_id: UUID
    ) -> tuple[UUID | None, datetime | None]:
        """`(user_id, at)` of the newest audit row for the entity, or `(None, None)` (D13)."""
        row = (
            await uow.session.execute(
                select(AuditLog.user_id, AuditLog.at)
                .where(AuditLog.entity == entity.value, AuditLog.entity_id == entity_id)
                .order_by(AuditLog.at.desc(), AuditLog.id.desc())
                .limit(1)
            )
        ).first()
        if row is None:
            return None, None
        return row.user_id, row.at

    @staticmethod
    async def list(uow: UnitOfWork, filters: AuditFilters, page: PageParams) -> Page[AuditOut]:
        """History of one entity, newest first (descending id, D20)."""
        stmt = apply_cursor(
            select(AuditLog).where(
                AuditLog.entity == filters.entity.value, AuditLog.entity_id == filters.entity_id
            ),
            AuditLog.id,
            page,
            descending=True,
        )
        rows = [AuditOut.model_validate(r) for r in await uow.session.scalars(stmt)]
        return page_from_rows(rows, page.limit, lambda a: a.id)

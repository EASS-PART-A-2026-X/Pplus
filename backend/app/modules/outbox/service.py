"""Outbox write side: events are inserted in the business transaction (spec §5.6)."""

from __future__ import annotations

from typing import TYPE_CHECKING

from app.modules.outbox.models import Outbox

if TYPE_CHECKING:
    from app.modules.outbox.events import OutboxEvent
    from app.platform.db import UnitOfWork


class OutboxService:
    @staticmethod
    async def emit(uow: UnitOfWork, event: OutboxEvent) -> None:
        """Add `event` to the caller's transaction; it is published only if that commits."""
        if uow.tenant_id is None:
            msg = "OutboxService.emit needs a tenant-bound UnitOfWork"
            raise RuntimeError(msg)
        uow.session.add(
            Outbox(
                tenant_id=uow.tenant_id,
                event_type=event.event_type,
                schema_version=event.schema_version,
                payload=event.model_dump(mode="json"),
            )
        )
        await uow.session.flush()

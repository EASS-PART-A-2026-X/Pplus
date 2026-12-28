from __future__ import annotations

from fastapi import APIRouter, Depends

from app.api.deps import require_assistant_scope
from app.api.v1 import (
    admin,
    assistant,
    auth,
    catalog,
    docks,
    documents,
    fleet,
    health,
    ledger,
    lots,
    me,
    partners,
    tenant,
    users,
    warehouse,
)

api_router = APIRouter(prefix="/api/v1", dependencies=[Depends(require_assistant_scope)])
api_router.include_router(health.router)
api_router.include_router(catalog.router)
api_router.include_router(partners.router)
api_router.include_router(documents.router)
api_router.include_router(fleet.router)
api_router.include_router(docks.router)
api_router.include_router(tenant.router)
api_router.include_router(me.router)
api_router.include_router(auth.router)
api_router.include_router(users.router)
api_router.include_router(lots.router)
api_router.include_router(ledger.router)
api_router.include_router(warehouse.router)
api_router.include_router(assistant.router)
api_router.include_router(admin.router)
api_router.include_router(admin.audit_router)

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class AuditEntity(StrEnum):
    item = "item"
    document = "document"
    tenant = "tenant"
    customer = "customer"
    supplier = "supplier"
    category = "category"
    uom = "uom"
    conversation = "conversation"
    user = "user"
    invitation = "invitation"


class AuditAction(StrEnum):
    create = "create"
    update = "update"
    delete = "delete"
    post = "post"
    cancel = "cancel"
    reverse = "reverse"
    capabilities = "capabilities"
    rules = "rules"
    totp_enabled = "totp_enabled"
    totp_reset = "totp_reset"
    recovery_used = "recovery_used"
    invited = "invited"
    accepted = "accepted"
    reset_link = "reset_link"
    password_reset = "password_reset"  # noqa: S105  # an audit action name, not a password


class AuditFilters(BaseModel):
    """`GET /audit` query: both members are required; extras (cursor, limit) are ignored."""

    entity: AuditEntity
    entity_id: UUID


class AuditOut(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    id: UUID
    entity: AuditEntity
    entity_id: UUID
    action: AuditAction
    diff: dict[str, Any]
    user_id: UUID | None
    request_id: str | None
    via: Literal["user", "assistant"] | None
    conversation_id: UUID | None
    at: datetime

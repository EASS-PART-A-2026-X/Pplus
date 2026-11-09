from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from app.modules.tenant.capabilities import Capability, Profile
from app.modules.tenant.rules import Rules


@dataclass(frozen=True)
class TenantContext:
    """The tenant's shape for one request (spec §6.7): loaded once, cached per request."""

    tenant_id: UUID
    profile: Profile
    capabilities: frozenset[Capability]
    rules: Rules
    terminology: dict[str, str]

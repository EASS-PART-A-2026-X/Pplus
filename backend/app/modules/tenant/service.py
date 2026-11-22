from __future__ import annotations

from uuid import UUID

from app.modules.audit.service import AuditAction, AuditEntity, AuditService, diff
from app.modules.documents.service import AdjustmentReasonService
from app.modules.identity.schemas import Actor
from app.modules.ledger.service import LocationService
from app.modules.tenant.capabilities import (
    Capability,
    Profile,
    parse_capabilities,
    resolve,
    validate_dependencies,
)
from app.modules.tenant.context import TenantContext
from app.modules.tenant.models import Tenant
from app.modules.tenant.repo import TenantRepo
from app.modules.tenant.rules import Rules, RulesPatch, document_requirements
from app.modules.tenant.schemas import (
    CapabilitiesOut,
    CapabilitiesPatch,
    TenantProfileOut,
    TenantProfilePatch,
    TenantSeed,
    TenantShapeOut,
)
from app.platform.db import UnitOfWork
from app.platform.errors import NotFound


def _bound_tenant(uow: UnitOfWork) -> UUID:
    if uow.tenant_id is None:
        msg = "this operation needs a UnitOfWork bound to a tenant"
        raise RuntimeError(msg)
    return uow.tenant_id


class TenantService:
    @staticmethod
    async def id_by_slug(uow: UnitOfWork, slug: str) -> UUID | None:
        return await TenantRepo.id_by_slug(uow.session, slug)

    @staticmethod
    async def ensure(uow: UnitOfWork, spec: TenantSeed) -> UUID:
        """Create or update the tenant `spec.slug`; returns its id.

        `uow` must be bound to the tenant's id: the existing one, or a freshly generated
        uuid7 for a new tenant (the RLS WITH CHECK on `tenant` admits only that id).
        """
        tenant_id = _bound_tenant(uow)
        validate_dependencies(resolve(spec.profile, spec.capabilities_on, spec.capabilities_off))
        tenant = await TenantRepo.get_by_slug(uow.session, spec.slug)
        if tenant is None:
            tenant = Tenant(id=tenant_id, slug=spec.slug)
            _apply(tenant, spec)
            await TenantRepo.add(uow.session, tenant)
        else:
            _apply(tenant, spec)
            await uow.session.flush()
        await AdjustmentReasonService.ensure_defaults(uow, tenant.id)
        await LocationService.ensure_defaults(uow, tenant.id)
        return tenant.id

    @staticmethod
    async def context(uow: UnitOfWork) -> TenantContext:
        """The bound tenant's profile, resolved capabilities, rules and terminology."""
        tenant_id = _bound_tenant(uow)
        tenant = await TenantRepo.get(uow.session, tenant_id)
        if tenant is None:
            raise NotFound("tenant")
        profile = Profile(tenant.profile)
        return TenantContext(
            tenant_id=tenant.id,
            profile=profile,
            capabilities=resolve(
                profile,
                parse_capabilities(tenant.capabilities_on),
                parse_capabilities(tenant.capabilities_off),
            ),
            rules=tenant.rules,
            terminology=dict(tenant.terminology),
        )

    @staticmethod
    async def get_shape(
        uow: UnitOfWork,  # noqa: ARG004  # signature fixed by the task interface
        ctx: TenantContext,
    ) -> TenantShapeOut:
        return TenantShapeOut(
            profile=ctx.profile,
            capabilities=sorted(ctx.capabilities),
            rules=ctx.rules,
            terminology=ctx.terminology,
            document_requirements=document_requirements(ctx.capabilities),
        )

    @staticmethod
    async def get_capabilities(uow: UnitOfWork, ctx: TenantContext) -> CapabilitiesOut:
        tenant = await _load(uow)
        return _capabilities_out(tenant, ctx.capabilities)

    @staticmethod
    async def patch_capabilities(
        uow: UnitOfWork, actor: Actor, patch: CapabilitiesPatch
    ) -> CapabilitiesOut:
        """Replace the stored `on` / `off` lists that are present; validate the result."""
        tenant = await _load(uow)
        new_on = _dedupe(parse_capabilities(patch.on)) if patch.on is not None else None
        new_off = _dedupe(parse_capabilities(patch.off)) if patch.off is not None else None
        on = new_on if new_on is not None else parse_capabilities(tenant.capabilities_on)
        off = new_off if new_off is not None else parse_capabilities(tenant.capabilities_off)
        profile = Profile(tenant.profile)
        resolved = resolve(profile, on, off)
        validate_dependencies(resolved)
        changes = diff(
            {"on": list(tenant.capabilities_on), "off": list(tenant.capabilities_off)},
            {"on": [c.value for c in on], "off": [c.value for c in off]},
        )
        tenant.capabilities_on = [c.value for c in on]
        tenant.capabilities_off = [c.value for c in off]
        await uow.session.flush()
        if changes:
            await AuditService.record(
                uow,
                entity=AuditEntity.tenant,
                entity_id=tenant.id,
                action=AuditAction.capabilities,
                diff=changes,
                actor=actor,
            )
        return _capabilities_out(tenant, resolved)

    @staticmethod
    async def get_profile(uow: UnitOfWork) -> TenantProfileOut:
        return TenantProfileOut.model_validate(await _load(uow))

    @staticmethod
    async def tenant_ref(uow: UnitOfWork) -> tuple[UUID, str, str]:
        """`(id, slug, name_he)` of the bound tenant (for `GET /me`)."""
        tenant = await _load(uow)
        return tenant.id, tenant.slug, tenant.name_he

    @staticmethod
    async def patch_profile(
        uow: UnitOfWork, actor: Actor, patch: TenantProfilePatch
    ) -> TenantProfileOut:
        """Set only the fields the client sent; audit the field diff (entity `tenant`)."""
        tenant = await _load(uow)
        before = _profile(tenant)
        for field, value in patch.model_dump(exclude_unset=True).items():
            setattr(tenant, field, value)
        await uow.session.flush()
        changes = diff(before, _profile(tenant))
        if changes:
            await AuditService.record(
                uow,
                entity=AuditEntity.tenant,
                entity_id=tenant.id,
                action=AuditAction.update,
                diff=changes,
                actor=actor,
            )
        return TenantProfileOut.model_validate(tenant)

    @staticmethod
    def get_rules(ctx: TenantContext) -> Rules:
        return ctx.rules

    @staticmethod
    async def patch_rules(uow: UnitOfWork, actor: Actor, patch: RulesPatch) -> Rules:
        """Merge only the fields the client sent (`exclude_unset`); audit the field diff."""
        tenant = await _load(uow)
        before = tenant.rules.model_dump()
        merged = Rules.model_validate({**before, **patch.model_dump(exclude_unset=True)})
        changes = diff(before, merged.model_dump())
        tenant.rules = merged
        await uow.session.flush()
        if changes:
            await AuditService.record(
                uow,
                entity=AuditEntity.tenant,
                entity_id=tenant.id,
                action=AuditAction.rules,
                diff=changes,
                actor=actor,
            )
        return merged


_PROFILE_FIELDS = ("name_he", "name_en", "tax_id", "address")


def _profile(tenant: Tenant) -> dict[str, object]:
    return {f: getattr(tenant, f) for f in _PROFILE_FIELDS}


async def _load(uow: UnitOfWork) -> Tenant:
    tenant = await TenantRepo.get(uow.session, _bound_tenant(uow))
    if tenant is None:
        raise NotFound("tenant")
    return tenant


def _dedupe(caps: list[Capability]) -> list[Capability]:
    return list(dict.fromkeys(caps))


def _capabilities_out(tenant: Tenant, resolved: frozenset[Capability]) -> CapabilitiesOut:
    return CapabilitiesOut(
        profile=Profile(tenant.profile),
        capabilities=sorted(resolved),
        on=parse_capabilities(tenant.capabilities_on),
        off=parse_capabilities(tenant.capabilities_off),
    )


def _apply(tenant: Tenant, spec: TenantSeed) -> None:
    tenant.name_he = spec.name_he
    tenant.name_en = spec.name_en
    tenant.profile = spec.profile.value
    tenant.capabilities_on = [c.value for c in spec.capabilities_on]
    tenant.capabilities_off = [c.value for c in spec.capabilities_off]
    tenant.rules = spec.rules
    tenant.business_hours = spec.business_hours
    tenant.terminology = dict(spec.terminology)

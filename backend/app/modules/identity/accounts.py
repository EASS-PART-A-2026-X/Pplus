"""Two-step verification, users, invitations, reset links and own sessions (B3, B4)."""

from __future__ import annotations

import asyncio
import secrets
from datetime import datetime, timedelta
from typing import Final, cast
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.modules.audit.service import AuditAction, AuditEntity, AuditService, diff
from app.modules.identity import totp
from app.modules.identity.models import Invitation, PasswordReset, User
from app.modules.identity.passwords import hash_password
from app.modules.identity.repo import (
    InvitationRepo,
    PasswordResetRepo,
    RecoveryCodeRepo,
    SessionRepo,
    UserRepo,
)
from app.modules.identity.schemas import (
    Actor,
    InvitationAcceptIn,
    InvitationIn,
    InvitationOut,
    Principal,
    ResetLinkIn,
    ResetLinkOut,
    ResetPasswordIn,
    Role,
    SessionOut,
    TotpConfirmOut,
    TotpEnrollOut,
    UserOut,
    UserPatch,
)
from app.modules.identity.sessions import cookie_value, hash_token, parse_cookie_value
from app.modules.tenant.service import TenantService
from app.platform.db import UnitOfWork
from app.platform.errors import AppError, Conflict, NotFound, Unprocessable

LINK_TTL: Final = timedelta(hours=24)


def _user_out(user: User) -> UserOut:
    return UserOut(
        id=user.id,
        email=user.email,
        full_name=user.display_name,
        role=cast(Role, user.role),
        is_active=user.is_active,
        totp_enabled=user.totp_enabled_at is not None,
        created_at=user.created_at,
    )


def _principal(user: User) -> Principal:
    return Principal(user_id=user.id, tenant_id=user.tenant_id, role=cast(Role, user.role))


async def _locked_user(uow: UnitOfWork, user_id: UUID) -> User:
    user = await UserRepo.get_locked(uow.session, user_id)
    if user is None:
        raise NotFound("user")
    return user


class MfaService:
    """TOTP enrolment and the second step of a login (B3)."""

    @staticmethod
    async def enroll(uow: UnitOfWork, user_id: UUID) -> TotpEnrollOut:
        """A fresh pending secret (replacing an earlier unconfirmed one)."""
        user = await _locked_user(uow, user_id)
        if user.totp_enabled_at is not None:
            raise Conflict("auth.totp_already_enabled")
        secret = totp.new_secret()
        user.totp_pending_secret = secret
        await uow.session.flush()
        return TotpEnrollOut(secret=secret, otpauth_uri=totp.provisioning_uri(secret, user.email))

    @staticmethod
    async def confirm(
        uow: UnitOfWork, actor: Actor, token: str | None, code: str, now: datetime
    ) -> TotpConfirmOut:
        """Check `code` against the pending secret, turn TOTP on, issue the recovery codes."""
        user = await _locked_user(uow, actor.principal.user_id)
        if user.totp_enabled_at is not None:
            raise Conflict("auth.totp_already_enabled")
        if user.totp_pending_secret is None:
            raise Conflict("auth.totp_not_enrolled")
        step = totp.matching_step(user.totp_pending_secret, code, now, None)
        if step is None:
            raise Unprocessable("auth.mfa_invalid")
        user.totp_secret = user.totp_pending_secret
        user.totp_pending_secret = None
        user.totp_enabled_at = now
        user.totp_last_step = step
        codes = totp.new_recovery_codes()
        await RecoveryCodeRepo.replace_for_user(
            uow.session, user.tenant_id, user.id, [totp.hash_recovery_code(c) for c in codes]
        )
        if token is not None:
            row = await SessionRepo.get_by_token_hash(uow.session, hash_token(token))
            if row is not None and row.mfa_verified_at is None:
                row.mfa_verified_at = now
        await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.user,
            entity_id=user.id,
            action=AuditAction.totp_enabled,
            diff={"totp_enabled": {"from": False, "to": True}},
            actor=actor,
        )
        return TotpConfirmOut(recovery_codes=codes)

    @staticmethod
    async def verify(
        uow: UnitOfWork, actor: Actor, token: str, code: str, now: datetime, *, recovery: bool
    ) -> bool:
        """Answer the second factor of the pending session `token` with a TOTP or recovery code.

        True: the session is verified. False: wrong code, counted against the session, which is
        revoked at the fifth miss. The caller commits the count and then answers 422.
        """
        row = await SessionRepo.get_by_token_hash(uow.session, hash_token(token))
        if row is None or row.revoked_at is not None:
            return False
        if row.mfa_verified_at is not None:
            return True  # nothing owed
        user = await _locked_user(uow, row.user_id)
        ok = (
            await MfaService._use_recovery_code(uow, actor, user, code, now)
            if recovery
            else MfaService._use_totp(user, code, now)
        )
        if ok:
            row.mfa_verified_at = now
            row.mfa_failed_attempts = 0
        else:
            row.mfa_failed_attempts += 1
            if row.mfa_failed_attempts >= totp.MAX_FAILED_ATTEMPTS:
                row.revoked_at = now
        await uow.session.flush()
        return ok

    @staticmethod
    def _use_totp(user: User, code: str, now: datetime) -> bool:
        if user.totp_secret is None:
            return False
        step = totp.matching_step(user.totp_secret, code, now, user.totp_last_step)
        if step is None:
            return False
        user.totp_last_step = step
        return True

    @staticmethod
    async def _use_recovery_code(
        uow: UnitOfWork, actor: Actor, user: User, code: str, now: datetime
    ) -> bool:
        found = await RecoveryCodeRepo.unused(uow.session, user.id, totp.hash_recovery_code(code))
        if found is None:
            return False
        found.used_at = now
        await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.user,
            entity_id=user.id,
            action=AuditAction.recovery_used,
            diff={"recovery_code": {"from": "unused", "to": "used"}},
            actor=actor,
        )
        return True


class UserService:
    """Users of the tenant, invitations and reset links (B4)."""

    @staticmethod
    async def list_users(uow: UnitOfWork) -> list[UserOut]:
        return [_user_out(u) for u in await UserRepo.list_all(uow.session)]

    @staticmethod
    async def patch(
        uow: UnitOfWork, actor: Actor, user_id: UUID, patch: UserPatch, now: datetime
    ) -> UserOut:
        user = await _locked_user(uow, user_id)
        new_role = patch.role if patch.role is not None else user.role
        new_active = patch.is_active if patch.is_active is not None else user.is_active
        was_admin = user.role == "admin" and user.is_active
        if was_admin and (new_role != "admin" or not new_active):
            admins = await UserRepo.lock_active_admins(uow.session)
            if not any(a.id != user.id for a in admins):
                raise Conflict("auth.last_admin")
        changes = diff(
            {"role": user.role, "is_active": user.is_active},
            {"role": new_role, "is_active": new_active},
        )
        if not changes:
            return _user_out(user)
        deactivated = user.is_active and not new_active
        user.role = new_role
        user.is_active = new_active
        await uow.session.flush()
        if deactivated:
            await SessionRepo.revoke_all_for_user(uow.session, user.id, now)
        await AuditService.record(
            uow,
            entity=AuditEntity.user,
            entity_id=user.id,
            action=AuditAction.update,
            diff=changes,
            actor=actor,
        )
        return _user_out(user)

    @staticmethod
    async def invite(
        uow: UnitOfWork, actor: Actor, body: InvitationIn, now: datetime
    ) -> InvitationOut:
        tenant_id = actor.principal.tenant_id
        if await UserRepo.get_by_email(uow.session, body.email) is not None:
            raise Conflict("user.email_taken")
        await InvitationRepo.revoke_pending_for_email(uow.session, body.email, now)
        token = secrets.token_urlsafe(32)
        row = Invitation(
            tenant_id=tenant_id,
            email=body.email,
            role=body.role,
            token_hash=hash_token(token),
            invited_by=actor.principal.user_id,
            expires_at=now + LINK_TTL,
        )
        await InvitationRepo.add(uow.session, row)
        await AuditService.record(
            uow,
            entity=AuditEntity.invitation,
            entity_id=row.id,
            action=AuditAction.invited,
            diff={
                "email": {"from": None, "to": body.email},
                "role": {"from": None, "to": body.role},
            },
            actor=actor,
        )
        return InvitationOut(
            id=row.id,
            email=row.email,
            role=body.role,
            expires_at=row.expires_at,
            invite_token=cookie_value(tenant_id, token),
        )

    @staticmethod
    async def _tenant_of_token(
        sessions: async_sessionmaker[AsyncSession], raw: str, tenant_slug: str | None
    ) -> tuple[UUID, str] | None:
        """`(tenant id, secret)` of a `<tenant id>.<secret>` token, or of a bare secret with a
        `tenant_slug`; None when neither names a tenant."""
        parsed = parse_cookie_value(raw)
        if parsed is not None:
            return parsed
        if tenant_slug and raw and "." not in raw:
            async with UnitOfWork(sessions, None) as uow:
                tenant_id = await TenantService.id_by_slug(uow, tenant_slug)
            if tenant_id is not None:
                return tenant_id, raw
        return None

    @staticmethod
    async def accept_invitation(
        sessions: async_sessionmaker[AsyncSession],
        raw_token: str,
        body: InvitationAcceptIn,
        request_id: UUID | None,
        now: datetime,
    ) -> UserOut:
        found = await UserService._tenant_of_token(sessions, raw_token, body.tenant_slug)
        if found is None:
            raise AppError("invitation.invalid", 404)
        tenant_id, token = found
        password_hash = await asyncio.to_thread(hash_password, body.password)
        async with UnitOfWork(sessions, tenant_id) as uow:
            inv = await InvitationRepo.get_by_token_hash(uow.session, hash_token(token))
            if (
                inv is None
                or inv.accepted_at is not None
                or inv.revoked_at is not None
                or now >= inv.expires_at
            ):
                raise AppError("invitation.invalid", 404)
            if await UserRepo.get_by_email(uow.session, inv.email) is not None:
                raise Conflict("user.email_taken")
            user = User(
                tenant_id=tenant_id,
                email=inv.email,
                display_name=body.full_name,
                role=inv.role,
                is_active=True,
                password_hash=password_hash,
            )
            await UserRepo.add(uow.session, user)
            inv.accepted_at = now
            await uow.session.flush()
            await AuditService.record(
                uow,
                entity=AuditEntity.user,
                entity_id=user.id,
                action=AuditAction.accepted,
                diff={
                    "email": {"from": None, "to": user.email},
                    "role": {"from": None, "to": user.role},
                    "invitation_id": {"from": None, "to": str(inv.id)},
                },
                actor=Actor(principal=_principal(user), request_id=request_id),
            )
            return _user_out(user)

    @staticmethod
    async def reset_link(
        uow: UnitOfWork, actor: Actor, user_id: UUID, body: ResetLinkIn, now: datetime
    ) -> ResetLinkOut:
        user = await _locked_user(uow, user_id)
        await PasswordResetRepo.void_pending_for_user(uow.session, user.id, now)
        token = secrets.token_urlsafe(32)
        row = PasswordReset(
            tenant_id=user.tenant_id,
            user_id=user.id,
            token_hash=hash_token(token),
            created_by=actor.principal.user_id,
            expires_at=now + LINK_TTL,
        )
        await PasswordResetRepo.add(uow.session, row)
        await SessionRepo.revoke_all_for_user(uow.session, user.id, now)
        if body.reset_totp and user.totp_enabled_at is not None:
            user.totp_secret = None
            user.totp_pending_secret = None
            user.totp_enabled_at = None
            user.totp_last_step = None
            await RecoveryCodeRepo.delete_for_user(uow.session, user.id)
            await uow.session.flush()
            await AuditService.record(
                uow,
                entity=AuditEntity.user,
                entity_id=user.id,
                action=AuditAction.totp_reset,
                diff={"totp_enabled": {"from": True, "to": False}},
                actor=actor,
            )
        await AuditService.record(
            uow,
            entity=AuditEntity.user,
            entity_id=user.id,
            action=AuditAction.reset_link,
            diff={"reset_link": {"from": None, "to": str(row.id)}},
            actor=actor,
        )
        return ResetLinkOut(
            user_id=user.id,
            expires_at=row.expires_at,
            reset_token=cookie_value(user.tenant_id, token),
        )

    @staticmethod
    async def reset_password(
        sessions: async_sessionmaker[AsyncSession],
        body: ResetPasswordIn,
        request_id: UUID | None,
        now: datetime,
    ) -> None:
        parsed = parse_cookie_value(body.token)
        if parsed is None:
            raise AppError("auth.reset_invalid", 404)
        tenant_id, token = parsed
        password_hash = await asyncio.to_thread(hash_password, body.password)
        async with UnitOfWork(sessions, tenant_id) as uow:
            row = await PasswordResetRepo.get_by_token_hash(uow.session, hash_token(token))
            if row is None or row.used_at is not None or now >= row.expires_at:
                raise AppError("auth.reset_invalid", 404)
            user = await _locked_user(uow, row.user_id)
            user.password_hash = password_hash
            row.used_at = now
            await uow.session.flush()
            await SessionRepo.revoke_all_for_user(uow.session, user.id, now)
            await AuditService.record(
                uow,
                entity=AuditEntity.user,
                entity_id=user.id,
                action=AuditAction.password_reset,
                diff={"password": {"from": "set", "to": "reset"}},
                actor=Actor(principal=_principal(user), request_id=request_id),
            )

    # --- own sessions --------------------------------------------------------------

    @staticmethod
    async def sessions_of(
        uow: UnitOfWork, user_id: UUID, current: UUID | None, now: datetime
    ) -> list[SessionOut]:
        rows = await SessionRepo.active_for_user(uow.session, user_id, now)
        return [
            SessionOut(
                id=r.id,
                created_at=r.created_at,
                last_seen_at=r.last_seen_at,
                expires_at=r.expires_at,
                ip_address=r.ip_address,
                user_agent=r.user_agent,
                current=r.id == current,
            )
            for r in rows
        ]

    @staticmethod
    async def revoke_session(
        uow: UnitOfWork, user_id: UUID, session_id: UUID, now: datetime
    ) -> None:
        row = await SessionRepo.get(uow.session, session_id)
        if row is None or row.user_id != user_id:
            raise NotFound("session")
        if row.revoked_at is None:
            row.revoked_at = now
            await uow.session.flush()

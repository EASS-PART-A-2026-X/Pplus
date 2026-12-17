"""Users, invitations and reset links (backlog B4). Admin only, except accepting an invitation."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response

from app.api.deps import ActorDep, IdempotencyDep, SessionsDep, UowDep, request_id_of, require_role
from app.api.v1.docs import KEYED, problems
from app.modules.identity.accounts import UserService
from app.modules.identity.schemas import (
    InvitationAcceptIn,
    InvitationIn,
    InvitationOut,
    ResetLinkIn,
    ResetLinkOut,
    UserOut,
    UserPatch,
)
from app.platform.clock import utcnow

router = APIRouter(tags=["identity"])
admin_only = Depends(require_role("admin"))


@router.get(
    "/users",
    response_model=list[UserOut],
    status_code=200,
    summary="List users",
    description="Every user of the business, oldest first. Admin only (`403 auth.forbidden`).",
    dependencies=[admin_only],
    responses=problems(401, 403),
)
async def list_users(uow: UowDep) -> list[UserOut]:
    return await UserService.list_users(uow)


@router.patch(
    "/users/{user_id}",
    response_model=UserOut,
    status_code=200,
    summary="Change a user's role or active flag",
    description=(
        "Admin only. Demoting or deactivating the last active admin is `409 auth.last_admin`."
        " Deactivating a user ends all their sessions. Audited. Requires `Idempotency-Key`."
    ),
    dependencies=[admin_only],
    responses=problems(401, 403, 404, *KEYED),
)
async def patch_user(
    user_id: UUID, body: UserPatch, idem: IdempotencyDep, uow: UowDep, actor: ActorDep
) -> Response:
    out = await UserService.patch(uow, actor, user_id, body, utcnow())
    return await idem.respond(uow, out, status_code=200)


@router.post(
    "/invitations",
    response_model=InvitationOut,
    status_code=201,
    summary="Invite a user",
    description=(
        "Admin only. Makes a single-use invitation valid for 24 hours and returns its"
        " `invite_token` once, for the admin to share. An earlier pending invitation for the"
        " same email is revoked. `409 user.email_taken` when the email already has a user."
        " Requires `Idempotency-Key`."
    ),
    dependencies=[admin_only],
    responses=problems(401, 403, *KEYED),
)
async def create_invitation(
    body: InvitationIn, idem: IdempotencyDep, uow: UowDep, actor: ActorDep
) -> Response:
    out = await UserService.invite(uow, actor, body, utcnow())
    return await idem.respond(uow, out, status_code=201)


@router.post(
    "/invitations/{token}/accept",
    response_model=UserOut,
    status_code=201,
    summary="Accept an invitation",
    description=(
        "Unauthenticated (no session, no CSRF). `token` is the `<tenant id>.<secret>` value"
        " from the invitation, or a bare secret together with `tenant_slug`. Creates the active"
        " user with the chosen Argon2id password (12 characters or more); the invitation can"
        " not be used again. `404 invitation.invalid` for an unknown, used, revoked or expired"
        " token; `409 user.email_taken` if the email got a user in the meantime."
    ),
    responses=problems(404, 409, 422),
)
async def accept_invitation(
    token: str, body: InvitationAcceptIn, request: Request, sessions: SessionsDep
) -> UserOut:
    return await UserService.accept_invitation(
        sessions, token, body, request_id_of(request), utcnow()
    )


@router.post(
    "/users/{user_id}/reset-link",
    response_model=ResetLinkOut,
    status_code=201,
    summary="Issue a password-reset link",
    description=(
        "Admin only. Makes a single-use 24-hour reset token for the user (returned once, for"
        " `POST /auth/reset-password`) and ends all the user's sessions now. With"
        " `reset_totp: true` it also turns the user's two-step verification off. Audited."
        " Requires `Idempotency-Key`."
    ),
    dependencies=[admin_only],
    responses=problems(401, 403, 404, *KEYED),
)
async def create_reset_link(
    user_id: UUID,
    idem: IdempotencyDep,
    uow: UowDep,
    actor: ActorDep,
    body: ResetLinkIn,
) -> Response:
    out = await UserService.reset_link(uow, actor, user_id, body, utcnow())
    return await idem.respond(uow, out, status_code=201)

"""Delegation token: a short-lived HMAC-signed grant the assistant services present to the API.

Format: ``pda1.<base64url(json)>.<base64url(hmac_sha256(secret, base64url(json)))>``. Pure
functions; the caller supplies the secret and the clock.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
from dataclasses import dataclass
from typing import Final, cast, get_args
from uuid import UUID

from app.modules.identity.schemas import Role

TOKEN_PREFIX: Final = "pda1."  # noqa: S105 - a format marker, not a credential
_ROLES: Final = frozenset(get_args(Role))


@dataclass(frozen=True)
class DelegationClaims:
    user_id: UUID
    tenant_id: UUID
    role: Role
    conversation_id: UUID
    exp: int  # unix seconds; the token is invalid from this instant on


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _sign(body: str, secret: bytes) -> str:
    return _b64(hmac.new(secret, body.encode("ascii"), hashlib.sha256).digest())


def mint_token(claims: DelegationClaims, secret: bytes) -> str:
    if not secret:
        msg = "assistant token secret is not configured"
        raise ValueError(msg)
    data = {
        "user_id": str(claims.user_id),
        "tenant_id": str(claims.tenant_id),
        "role": claims.role,
        "conversation_id": str(claims.conversation_id),
        "exp": claims.exp,
    }
    body = _b64(json.dumps(data, separators=(",", ":"), sort_keys=True).encode("utf-8"))
    return f"{TOKEN_PREFIX}{body}.{_sign(body, secret)}"


def _decode_claims(body: str) -> DelegationClaims | None:
    try:
        data = json.loads(_unb64(body))
        exp = data["exp"]
        role = data["role"]
        if type(exp) is not int or role not in _ROLES:
            return None
        return DelegationClaims(
            user_id=UUID(data["user_id"]),
            tenant_id=UUID(data["tenant_id"]),
            role=cast("Role", role),
            conversation_id=UUID(data["conversation_id"]),
            exp=exp,
        )
    except (binascii.Error, ValueError, KeyError, TypeError, AttributeError):
        return None


def verify_token(token: str, secret: bytes, now: int) -> DelegationClaims | None:
    """The claims if the token is genuine and unexpired at ``now``, else None."""
    if not secret or not token.isascii() or not token.startswith(TOKEN_PREFIX):
        return None
    body, dot, signature = token.removeprefix(TOKEN_PREFIX).partition(".")
    if (
        not dot
        or "." in signature
        or not hmac.compare_digest(_sign(body, secret).encode("ascii"), signature.encode("utf-8"))
    ):
        return None
    claims = _decode_claims(body)
    return claims if claims is not None and now < claims.exp else None

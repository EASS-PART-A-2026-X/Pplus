from __future__ import annotations

import base64
import hashlib
import hmac
import json
from dataclasses import asdict
from uuid import UUID

import pytest
from pydantic import SecretStr

from app.modules.assistant.token import TOKEN_PREFIX, DelegationClaims, mint_token, verify_token
from app.platform.settings import Settings

S = b"unit-test-secret-0123456789"
USER = UUID("11111111-1111-7111-8111-111111111111")
TENANT = UUID("22222222-2222-7222-8222-222222222222")
CONVERSATION = UUID("33333333-3333-7333-8333-333333333333")


def _claims(exp: int = 1000, role: str = "admin") -> DelegationClaims:
    return DelegationClaims(
        user_id=USER,
        tenant_id=TENANT,
        role=role,  # type: ignore[arg-type]
        conversation_id=CONVERSATION,
        exp=exp,
    )


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _sign(body: str, secret: bytes) -> str:
    return _b64(hmac.new(secret, body.encode("ascii"), hashlib.sha256).digest())


def _mint_raw(claims: DelegationClaims, secret: bytes) -> str:
    """Sign like mint_token does, but allow any secret (including empty)."""
    data = {k: str(v) if isinstance(v, UUID) else v for k, v in asdict(claims).items()}
    body = _b64(json.dumps(data, separators=(",", ":"), sort_keys=True).encode())
    return f"{TOKEN_PREFIX}{body}.{_sign(body, secret)}"


def _swap_payload(token: str, **changes: object) -> str:
    """Replace claim fields in the payload, keeping the original signature."""
    body, sig = token.removeprefix(TOKEN_PREFIX).split(".")
    data = json.loads(_unb64(body))
    data.update(changes)
    return f"{TOKEN_PREFIX}{_b64(json.dumps(data).encode())}.{sig}"


def test_round_trip() -> None:
    c = _claims(exp=1000)
    token = mint_token(c, S)
    assert token.startswith("pda1.")
    assert verify_token(token, S, now=999) == c


def test_expired() -> None:
    assert verify_token(mint_token(_claims(exp=1000), S), S, now=1000) is None


def test_tampered_payload() -> None:
    t = mint_token(_claims(), S)
    assert verify_token(_swap_payload(t, role="owner"), S, now=0) is None


def test_wrong_secret() -> None:
    assert verify_token(mint_token(_claims(), S), b"other", now=0) is None


def test_garbage() -> None:
    assert verify_token("Bearer x", S, now=0) is None
    assert verify_token("pda1.x.y", S, now=0) is None
    assert verify_token("pda1.x", S, now=0) is None
    assert verify_token("", S, now=0) is None
    assert verify_token("pda1.é.x", S, now=0) is None
    assert verify_token("pda1.x.é", S, now=0) is None


def test_empty_secret_never_verifies() -> None:
    t = _mint_raw(_claims(), b"")
    assert verify_token(t, b"", now=0) is None


def test_empty_secret_cannot_mint() -> None:
    with pytest.raises(ValueError, match="secret"):
        mint_token(_claims(), b"")


def test_validly_signed_malformed_payloads_are_rejected() -> None:
    for payload in (b"not json", b"[1]", b'{"user_id": "x"}', b"\xff\xfe"):
        body = _b64(payload)
        token = f"{TOKEN_PREFIX}{body}.{_sign(body, S)}"
        assert verify_token(token, S, now=0) is None


def test_validly_signed_bad_field_types_are_rejected() -> None:
    good = json.loads(_unb64(mint_token(_claims(), S).split(".")[1]))
    for field, bad in (("role", "root"), ("exp", "soon"), ("exp", True), ("user_id", "nope")):
        body = _b64(json.dumps({**good, field: bad}).encode())
        token = f"{TOKEN_PREFIX}{body}.{_sign(body, S)}"
        assert verify_token(token, S, now=0) is None, (field, bad)


def test_production_requires_a_token_secret() -> None:
    base = {
        "database_url": "postgresql+asyncpg://u:Zx9-long-random@h/d",
        "migration_database_url": "postgresql+asyncpg://u:Qw7-long-random@h/d",
        "auth_mode": "session",
        "app_env": "production",
        "cors_origins": ["https://app.example.com"],
    }
    with pytest.raises(ValueError, match="ASSISTANT_TOKEN_SECRET"):
        Settings(_env_file=None, **base)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="AI_SERVICE_SECRET"):
        Settings(_env_file=None, assistant_token_secret=SecretStr("x" * 32), **base)  # type: ignore[arg-type]
    ok = Settings(
        _env_file=None,
        assistant_token_secret=SecretStr("x" * 32),
        ai_service_secret=SecretStr("y" * 32),
        **base,  # type: ignore[arg-type]
    )
    assert ok.assistant_token_ttl_seconds == 180

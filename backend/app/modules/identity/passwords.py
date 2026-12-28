"""Argon2id password hashing (B2). Pure and synchronous; callers off-load it to a thread."""

from __future__ import annotations

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

_HASHER = PasswordHasher()  # argon2-cffi defaults: Argon2id, RFC 9106 low-memory profile

# A real hash of a throwaway password: verifying against it costs what a real check costs, so
# an unknown email is not distinguishable from a wrong password by timing.
_DUMMY_HASH = _HASHER.hash("pplus-dummy-password-for-timing")


def hash_password(password: str) -> str:
    return _HASHER.hash(password)


def verify_password(stored_hash: str | None, password: str) -> bool:
    """True when `password` matches `stored_hash`; with no hash, burns a dummy check, False."""
    if not stored_hash:
        _verify_quietly(_DUMMY_HASH, password)
        return False
    return _verify_quietly(stored_hash, password)


def needs_rehash(stored_hash: str) -> bool:
    return _HASHER.check_needs_rehash(stored_hash)


def _verify_quietly(stored_hash: str, password: str) -> bool:
    try:
        return _HASHER.verify(stored_hash, password)
    except (VerificationError, InvalidHashError):
        return False

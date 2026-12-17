from __future__ import annotations

from app.modules.identity.passwords import hash_password, needs_rehash, verify_password


def test_hash_is_argon2id_and_salted() -> None:
    first, second = hash_password("s3cret"), hash_password("s3cret")
    assert first.startswith("$argon2id$")
    assert first != second  # random salt


def test_verify_accepts_only_the_right_password() -> None:
    stored = hash_password("s3cret")
    assert verify_password(stored, "s3cret")
    assert not verify_password(stored, "S3cret")
    assert not verify_password(stored, "")


def test_verify_without_a_hash_is_false() -> None:
    assert not verify_password(None, "anything")
    assert not verify_password("", "anything")


def test_verify_garbage_hash_is_false_not_an_error() -> None:
    assert not verify_password("not-a-hash", "anything")


def test_fresh_hash_needs_no_rehash() -> None:
    assert not needs_rehash(hash_password("x"))

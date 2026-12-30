"""Pure TOTP and recovery-code helpers (B3)."""

from __future__ import annotations

from datetime import UTC, datetime

from app.modules.identity import totp

NOW = datetime(2026, 12, 1, 8, 0, 10, tzinfo=UTC)


def test_the_current_code_matches_its_step() -> None:
    secret = totp.new_secret()
    step = totp.step_of(NOW)
    assert totp.matching_step(secret, totp.code_at(secret, step), NOW, None) == step


def test_one_step_of_drift_is_accepted_and_two_are_not() -> None:
    secret = totp.new_secret()
    step = totp.step_of(NOW)
    assert totp.matching_step(secret, totp.code_at(secret, step - 1), NOW, None) == step - 1
    assert totp.matching_step(secret, totp.code_at(secret, step + 1), NOW, None) == step + 1
    assert totp.matching_step(secret, totp.code_at(secret, step - 3), NOW, None) is None


def test_a_step_at_or_before_the_last_used_one_is_refused() -> None:
    secret = totp.new_secret()
    step = totp.step_of(NOW)
    code = totp.code_at(secret, step)
    assert totp.matching_step(secret, code, NOW, step) is None
    assert totp.matching_step(secret, code, NOW, step - 1) == step


def test_malformed_codes_never_match() -> None:
    secret = totp.new_secret()
    for bad in ("", "12345", "1234567", "abcdef", "12 456"):
        assert totp.matching_step(secret, bad, NOW, None) is None


def test_provisioning_uri_names_issuer_and_account() -> None:
    uri = totp.provisioning_uri("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", "a@b.example")
    assert uri.startswith("otpauth://totp/Pplus:a%40b.example?")
    assert "secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP" in uri


def test_recovery_codes_are_ten_distinct_and_hash_after_normalising() -> None:
    codes = totp.new_recovery_codes()
    assert len(set(codes)) == 10
    assert all(len(c) == 11 for c in codes)
    code = codes[0]
    assert totp.hash_recovery_code(code) == totp.hash_recovery_code(code.lower().replace("-", " "))
    assert totp.hash_recovery_code(code) != totp.hash_recovery_code(codes[1])
    assert code not in totp.hash_recovery_code(code)

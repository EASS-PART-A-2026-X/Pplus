from __future__ import annotations

import pytest

from tests.conftest import external_db_refusal


@pytest.mark.parametrize(
    ("url", "env", "allowed"),
    [
        ("postgresql+asyncpg://m:p@h/pplus", {}, False),
        ("postgresql+asyncpg://m:p@h/pplus", {"TEST_DATABASE_ALLOW_TRUNCATE": "0"}, False),
        ("postgresql+asyncpg://m:p@h/pplus", {"TEST_DATABASE_ALLOW_TRUNCATE": "1"}, True),
        ("postgresql+asyncpg://m:p@h/pplus_test", {}, True),
        ("postgresql+asyncpg://m:p@h/TestDB", {}, True),
        ("postgresql+asyncpg://m:p@h", {}, False),  # no database: falls back to user "m"
        ("postgresql+asyncpg://tester:p@h", {}, True),
    ],
)
def test_external_db_refusal(url: str, env: dict[str, str], allowed: bool) -> None:
    refusal = external_db_refusal(url, env)
    assert (refusal is None) is allowed
    if refusal:
        assert "TEST_DATABASE_ALLOW_TRUNCATE=1" in refusal

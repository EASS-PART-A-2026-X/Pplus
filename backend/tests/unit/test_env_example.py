from __future__ import annotations

import re
from pathlib import Path
from urllib.parse import urlsplit

from app.platform.settings import Settings

ENV_EXAMPLE = Path(__file__).resolve().parents[2] / ".env.example"
_ASSIGN = re.compile(r"^#?\s*([A-Z][A-Z0-9_]*)=(.*)$")


def _entries() -> list[tuple[bool, str, str]]:
    out = []
    for line in ENV_EXAMPLE.read_text(encoding="utf-8").splitlines():
        m = _ASSIGN.match(line.strip())
        if m:
            out.append((not line.lstrip().startswith("#"), m.group(1), m.group(2).strip()))
    return out


def _active() -> dict[str, str]:
    return {k: v for live, k, v in _entries() if live}


def test_lists_every_setting_and_compose_variable() -> None:
    keys = {k for _, k, _ in _entries()}
    required = {f.upper() for f in Settings.model_fields}
    required |= {"POSTGRES_PASSWORD", "POSTGRES_DB", "RUN_MIGRATIONS", "DB_WAIT_TIMEOUT"}
    assert required <= keys, f"missing from .env.example: {sorted(required - keys)}"


def test_postgres_password_matches_migration_url() -> None:
    active = _active()
    url = active["MIGRATION_DATABASE_URL"].strip("'\"")
    assert urlsplit(url).password == active["POSTGRES_PASSWORD"].strip("'\"")


def test_no_empty_active_git_sha() -> None:
    assert not [1 for live, k, v in _entries() if live and k == "GIT_SHA" and not v]

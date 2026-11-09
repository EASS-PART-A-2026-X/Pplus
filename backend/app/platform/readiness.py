from __future__ import annotations

import asyncio
from functools import cache
from pathlib import Path
from typing import TYPE_CHECKING

import structlog
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import text

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncEngine

log = structlog.get_logger()

# app/platform/readiness.py -> the directory holding alembic.ini (backend/, or /app in the image).
_ROOT = Path(__file__).resolve().parents[2]
_CHECK_TIMEOUT_S = 5.0
_INSUFFICIENT_PRIVILEGE = "42501"


@cache
def expected_head() -> str:
    """The migration head bundled with this build; read from disk once, never connects."""
    cfg = Config(str(_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(_ROOT / "alembic"))
    head = ScriptDirectory.from_config(cfg).get_current_head()
    if head is None:
        msg = "no Alembic head found"
        raise RuntimeError(msg)
    return head


def _sqlstate(exc: BaseException) -> str | None:
    orig = getattr(exc, "orig", None)
    code = getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)
    return code if isinstance(code, str) else None


async def check_ready(engine: AsyncEngine, expected_head: str) -> list[str]:
    """Names of failing checks (`database`, `migrations`); empty when ready.

    Uses its own short connection (no tenant context). Exception text is never returned.
    """
    try:
        async with asyncio.timeout(_CHECK_TIMEOUT_S), engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
            try:
                current = (
                    await conn.execute(text("SELECT version_num FROM alembic_version"))
                ).scalar_one_or_none()
            except Exception as exc:
                if _sqlstate(exc) == _INSUFFICIENT_PRIVILEGE:
                    log.warning(
                        "readyz_alembic_version_not_readable",
                        hint="GRANT SELECT ON alembic_version TO pplus_app is required",
                    )
                else:
                    log.warning("readyz_migrations_check_failed", error=type(exc).__name__)
                return ["migrations"]
    except Exception as exc:
        log.warning("readyz_database_check_failed", error=type(exc).__name__)
        return ["database"]
    return [] if current == expected_head else ["migrations"]

"""Classify PostgreSQL integrity errors by SQLSTATE so services can map them to problems."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Final

from sqlalchemy.exc import DBAPIError, IntegrityError

from app.platform.errors import AppError, Conflict, ErrorItem, Unprocessable
from app.platform.messages import message

FOREIGN_KEY_VIOLATION: Final = "23503"
UNIQUE_VIOLATION: Final = "23505"
LOCK_NOT_AVAILABLE: Final = "55P03"


def _sqlstate(error: DBAPIError) -> str | None:
    orig: object = error.orig
    state = getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)
    if state is None:
        state = getattr(getattr(orig, "__cause__", None), "sqlstate", None)
    return state if isinstance(state, str) else None


def lock_not_available(error: DBAPIError) -> bool:
    """True for SQLSTATE 55P03 (`NOWAIT` / `lock_timeout`), however the driver error is wrapped.

    asyncpg's `LockNotAvailableError` reaches SQLAlchemy as a generic `DBAPIError` (or an
    `OperationalError` with other drivers); the SQLSTATE sits on `.orig` or its `__cause__`.
    """
    return _sqlstate(error) == LOCK_NOT_AVAILABLE


def fk_violation(error: IntegrityError) -> bool:
    """True for a foreign-key violation (SQLSTATE 23503)."""
    return _sqlstate(error) == FOREIGN_KEY_VIOLATION


def unique_violation(error: IntegrityError) -> str | None:
    """The violated constraint's name for a unique violation (23505), else None."""
    if _sqlstate(error) != UNIQUE_VIOLATION:
        return None
    orig: object = error.orig
    for holder in (orig, getattr(orig, "__cause__", None)):
        name = getattr(holder, "constraint_name", None)
        if isinstance(name, str) and name:
            return name
    return ""


def map_integrity_error(
    exc: IntegrityError, unique: Mapping[str, str], fk_code: str | None
) -> AppError | None:
    """The problem for a known integrity error, or None (the caller re-raises `exc`).

    `unique` maps a unique constraint name to the request-body field it guards: that
    violation becomes 422 `validation.failed` with `errors[0]` = `duplicate` at
    `["body", field]` (D15). A foreign-key violation becomes 409 `fk_code` (when given).
    Unmapped constraint names are not translated.
    """
    name = unique_violation(exc)
    if name is not None:
        field = unique.get(name)
        if field is None:
            return None
        he, en = message("duplicate")
        item: ErrorItem = {
            "loc": ["body", field],
            "code": "duplicate",
            "message_he": he,
            "message_en": en,
        }
        return Unprocessable("validation.failed", errors=[item])
    if fk_code is not None and fk_violation(exc):
        return Conflict(fk_code)
    return None

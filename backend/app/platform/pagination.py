from __future__ import annotations

import base64
import binascii
from collections.abc import Callable
from typing import Any
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import Select, SQLColumnExpression

from app.platform.errors import BadRequest


def encode_cursor(last_id: UUID) -> str:
    return base64.urlsafe_b64encode(last_id.bytes).decode("ascii")


def decode_cursor(cursor: str) -> UUID:
    try:
        raw = base64.b64decode(cursor.encode("ascii"), altchars=b"-_", validate=True)
        return UUID(bytes=raw)
    except (ValueError, binascii.Error, UnicodeEncodeError) as exc:
        raise BadRequest("request.malformed") from exc


class Page[T](BaseModel):
    items: list[T]
    next_cursor: str | None = None


class PageParams(BaseModel):
    cursor: str | None = None
    limit: int = Field(50, ge=1, le=200)


def apply_cursor(
    stmt: Select[Any],
    id_col: SQLColumnExpression[UUID],
    params: PageParams,
    *,
    descending: bool = False,
) -> Select[Any]:
    """Keyset page over `id_col`: rows after the cursor, ordered by id, `limit + 1` of them
    (the extra row only tells `page_from_rows` that another page exists)."""
    if params.cursor:
        after = decode_cursor(params.cursor)
        stmt = stmt.where(id_col < after if descending else id_col > after)
    order = id_col.desc() if descending else id_col.asc()
    return stmt.order_by(order).limit(params.limit + 1)


def page_from_rows[T](rows: list[T], limit: int, id_of: Callable[[T], UUID]) -> Page[T]:
    """The first `limit` rows; `next_cursor` is set when `apply_cursor` found one more."""
    shown = rows[:limit]
    more = len(rows) > limit and bool(shown)
    return Page(items=shown, next_cursor=encode_cursor(id_of(shown[-1])) if more else None)

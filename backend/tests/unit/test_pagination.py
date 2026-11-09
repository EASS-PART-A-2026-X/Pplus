from __future__ import annotations

import base64
from uuid import UUID

import pytest
from pydantic import ValidationError
from sqlalchemy import Uuid, column, select, table

from app.platform.errors import AppError
from app.platform.ids import uuid7
from app.platform.pagination import (
    Page,
    PageParams,
    apply_cursor,
    decode_cursor,
    encode_cursor,
    page_from_rows,
)


def test_cursor_roundtrip() -> None:
    u = uuid7()
    assert decode_cursor(encode_cursor(u)) == u


@pytest.mark.parametrize(
    "bad",
    ["", "!!!", "not-a-uuid", base64.urlsafe_b64encode(b"short").decode(), "éé"],
)
def test_bad_cursor_is_request_malformed(bad: str) -> None:
    with pytest.raises(AppError) as ei:
        decode_cursor(bad)
    assert ei.value.code == "request.malformed"
    assert ei.value.status == 400


def test_page_limit_bounds() -> None:
    assert PageParams().limit == 50
    assert PageParams().cursor is None
    assert PageParams(limit=1).limit == 1
    assert PageParams(limit=200).limit == 200
    for bad in (0, 201):
        with pytest.raises(ValidationError):
            PageParams(limit=bad)


def test_page_generic() -> None:
    p = Page[int](items=[1, 2], next_cursor=None)
    assert p.items == [1, 2]
    assert p.next_cursor is None


_t = table("t", column("id", Uuid))


def _sql(params: PageParams, *, descending: bool = False) -> str:
    stmt = apply_cursor(select(_t.c.id), _t.c.id, params, descending=descending)
    return str(stmt)


def test_apply_cursor_orders_and_limits() -> None:
    sql = _sql(PageParams(limit=2))
    assert "WHERE" not in sql and "ORDER BY t.id ASC" in sql and "LIMIT" in sql
    assert "t.id > " in _sql(PageParams(cursor=encode_cursor(uuid7())))
    desc = _sql(PageParams(cursor=encode_cursor(uuid7())), descending=True)
    assert "t.id < " in desc and "ORDER BY t.id DESC" in desc


def test_apply_cursor_rejects_bad_cursor() -> None:
    with pytest.raises(AppError):
        _sql(PageParams(cursor="!!!"))


def test_page_from_rows_sets_cursor_only_when_more() -> None:
    ids = [uuid7() for _ in range(3)]
    full = page_from_rows(ids, 2, lambda u: u)
    assert full.items == ids[:2] and full.next_cursor == encode_cursor(ids[1])
    exact = page_from_rows(ids[:2], 2, lambda u: u)
    assert exact.items == ids[:2] and exact.next_cursor is None
    empty: list[UUID] = []
    assert page_from_rows(empty, 2, lambda u: u) == Page(items=[], next_cursor=None)

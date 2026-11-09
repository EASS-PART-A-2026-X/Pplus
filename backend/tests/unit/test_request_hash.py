from __future__ import annotations

import hashlib

import pytest

from app.modules.idempotency.service import request_hash
from app.platform.errors import AppError


def test_request_hash_key_order_insensitive() -> None:
    assert request_hash("PATCH", "/x", b'{"a":1,"b":2}') == request_hash(
        "PATCH", "/x", b'{"b":2,"a":1}'
    )


def test_request_hash_whitespace_insensitive() -> None:
    assert request_hash("POST", "/x", b'{ "a" : [1, 2] }') == request_hash(
        "POST", "/x", b'{"a":[1,2]}'
    )


def test_request_hash_differs_by_path() -> None:
    assert request_hash("PATCH", "/x", b"{}") != request_hash("PATCH", "/y", b"{}")


def test_request_hash_differs_by_body() -> None:
    assert request_hash("PATCH", "/x", b'{"a":1}') != request_hash("PATCH", "/x", b'{"a":2}')


def test_request_hash_method_is_case_insensitive_but_significant() -> None:
    assert request_hash("patch", "/x", b"{}") == request_hash("PATCH", "/x", b"{}")
    assert request_hash("POST", "/x", b"{}") != request_hash("PATCH", "/x", b"{}")


def test_request_hash_is_sha256_of_canonical_form() -> None:
    expected = hashlib.sha256('POST\n/x\n{"a":"שלום","b":1}'.encode()).digest()
    body = '{"b": 1, "a": "שלום"}'.encode()
    assert request_hash("post", "/x", body) == expected
    assert request_hash("POST", "/x", rb'{"b":1,"a":"\u05e9\u05dc\u05d5\u05dd"}') == expected


def test_request_hash_empty_body_hashes_as_empty_string() -> None:
    assert request_hash("POST", "/x", b"") == hashlib.sha256(b"POST\n/x\n").digest()


@pytest.mark.parametrize("body", [b"{not json", b"\xff\xfe", b"abc"])
def test_request_hash_rejects_non_json(body: bytes) -> None:
    with pytest.raises(AppError) as info:
        request_hash("POST", "/x", body)
    assert info.value.status == 400
    assert info.value.code == "request.malformed"


def test_request_hash_lone_surrogate_does_not_crash() -> None:
    a = request_hash("POST", "/x", rb'{"a":"\ud800"}')
    assert a == request_hash("POST", "/x", rb'{ "a" : "\ud800" }')
    assert a != request_hash("POST", "/x", rb'{"a":"\ud801"}')

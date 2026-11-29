from __future__ import annotations

import json
from collections.abc import AsyncIterator, Iterator

import httpx
import pytest
from fastapi import FastAPI

from app.ai_client.receipt_scan import OllamaReceiptScanner, ScannedReceipt
from app.api.deps import get_principal
from app.main import create_app
from app.platform.errors import ServiceUnavailable, Unprocessable
from tests.conftest import _settings

JPEG = b"\xff\xd8\xff\xe0" + b"0" * 32
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 32
WEBP = b"RIFF\x00\x00\x00\x00WEBPVP8 "


class FakeScanner:
    def __init__(self) -> None:
        self.seen: list[bytes] = []

    async def scan(self, image: bytes) -> ScannedReceipt:
        self.seen.append(image)
        return ScannedReceipt(
            supplier_name="  Acme  Ltd ",
            external_ref="DN-17",
            lines=[{"sku": "A1", "name": "Box", "qty": "3,5", "uom": "carton"}],
            model="fake",
        )


@pytest.fixture
async def scan_app() -> AsyncIterator[tuple[FastAPI, FakeScanner, httpx.AsyncClient]]:
    app = create_app(_settings())
    fake = FakeScanner()
    app.state.receipt_scanner = fake

    async def principal() -> object:
        return object()

    app.dependency_overrides[get_principal] = principal
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield app, fake, client


@pytest.mark.parametrize("body", [JPEG, PNG, WEBP])
async def test_scan_returns_cleaned_fields(
    scan_app: tuple[FastAPI, FakeScanner, httpx.AsyncClient], body: bytes
) -> None:
    _, fake, client = scan_app
    r = await client.post("/api/v1/receipts/scan", content=body)
    assert r.status_code == 200
    out = r.json()
    assert out["supplier_name"] == "Acme Ltd"
    assert out["lines"][0]["qty"] == "3.5"
    assert fake.seen == [body]


async def test_scan_rejects_non_image(
    scan_app: tuple[FastAPI, FakeScanner, httpx.AsyncClient],
) -> None:
    _, fake, client = scan_app
    r = await client.post("/api/v1/receipts/scan", content=b"%PDF-1.7 not an image")
    assert r.status_code == 400
    assert r.json()["code"] == "request.malformed"
    assert fake.seen == []


async def test_scan_rejects_oversized_image(
    scan_app: tuple[FastAPI, FakeScanner, httpx.AsyncClient],
) -> None:
    app, fake, client = scan_app
    app.state.settings.scan_max_image_bytes = 16
    r = await client.post("/api/v1/receipts/scan", content=JPEG)
    assert r.status_code == 400
    assert fake.seen == []


async def test_scan_rejects_oversized_streamed_image(
    scan_app: tuple[FastAPI, FakeScanner, httpx.AsyncClient],
) -> None:
    app, fake, client = scan_app
    app.state.settings.scan_max_image_bytes = 16

    async def stream() -> AsyncIterator[bytes]:  # no Content-Length: the cap applies per chunk
        yield JPEG[:10]
        yield JPEG[10:]

    r = await client.post("/api/v1/receipts/scan", content=stream())
    assert r.status_code == 400
    assert fake.seen == []


def test_qty_and_date_normalisation() -> None:
    out = ScannedReceipt.model_validate(
        {
            "document_date": "12/03/2026",
            "lines": [
                {"qty": 12},
                {"qty": "0"},
                {"qty": "-4"},
                {"qty": "abc"},
                {"qty": "1,250.000"},
                {"qty": "2.50", "sku": "  "},
            ],
        }
    )
    assert out.document_date == "2026-03-12"  # Israeli notes are day first
    assert [ln.qty for ln in out.lines] == ["12", None, None, None, None, "2.5"]
    assert out.lines[5].sku is None


@pytest.mark.parametrize(
    ("raw", "iso"),
    [
        ("2026-11-20", "2026-11-20"),
        ("2026-1-5", "2026-01-05"),
        ("20/11/2026", "2026-11-20"),
        ("20.11.26", "2026-11-20"),
        ("5-1-2026", "2026-01-05"),
        ("31/02/2026", None),
        ("2026-13-01", None),
        ("November 20", None),
        ("", None),
        (None, None),
    ],
)
def test_document_date_forms(raw: str | None, iso: str | None) -> None:
    assert ScannedReceipt.model_validate({"document_date": raw}).document_date == iso


def _scanner(handler: httpx.MockTransport) -> OllamaReceiptScanner:
    scanner = OllamaReceiptScanner("http://ollama:11434/", "m", 5)
    original = httpx.AsyncClient

    def factory(**kw: object) -> httpx.AsyncClient:
        return original(transport=handler, **kw)  # type: ignore[arg-type]

    httpx.AsyncClient = factory  # type: ignore[misc,assignment]
    return scanner


@pytest.fixture(autouse=True)
def _restore_httpx() -> Iterator[None]:
    original = httpx.AsyncClient
    yield
    httpx.AsyncClient = original  # type: ignore[misc]


async def test_ollama_scanner_sends_image_and_parses_reply() -> None:
    seen: dict[str, object] = {}

    def handle(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["body"] = json.loads(request.content)
        reply: dict[str, object] = {
            "supplier_name": "S",
            "external_ref": "7",
            "document_date": None,
            "lines": [],
        }
        return httpx.Response(200, json={"message": {"content": json.dumps(reply)}})

    out = await _scanner(httpx.MockTransport(handle)).scan(JPEG)
    assert out.supplier_name == "S"
    assert out.model == "m"
    assert seen["url"] == "http://ollama:11434/api/chat"
    body = seen["body"]
    assert isinstance(body, dict)
    assert body["stream"] is False
    assert body["messages"][0]["images"]


async def test_ollama_scanner_unreachable_is_503() -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=request)

    with pytest.raises(ServiceUnavailable) as exc:
        await _scanner(httpx.MockTransport(handle)).scan(JPEG)
    assert exc.value.extra == {"check": "receipt_scan"}


async def test_ollama_scanner_missing_model_is_503() -> None:
    with pytest.raises(ServiceUnavailable):
        await _scanner(httpx.MockTransport(lambda r: httpx.Response(404))).scan(JPEG)


REPLIES: list[dict[str, object]] = [
    {"message": {"content": "not json"}},
    {"nope": 1},
    {"message": {"content": "[1]"}},
]


@pytest.mark.parametrize("reply", REPLIES)
async def test_ollama_scanner_garbage_is_422(reply: dict[str, object]) -> None:
    with pytest.raises(Unprocessable):
        await _scanner(httpx.MockTransport(lambda r: httpx.Response(200, json=reply))).scan(JPEG)

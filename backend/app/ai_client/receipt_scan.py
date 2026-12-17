"""Receipt scanning: a photo of a supplier delivery note -> structured, unmatched fields.

The scanner is a local vision model served by Ollama (EX1 has no cloud calls). It only reads
the image: matching the supplier and items against the catalogue happens in the client, which
already holds both lists. Nothing here touches the database, so no transaction is held open
during the (slow) model call.
"""

from __future__ import annotations

import base64
import io
import json
import re
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any, Final, Protocol

import httpx
import structlog
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from app.platform.errors import BadRequest, ServiceUnavailable, Unprocessable

log = structlog.get_logger()

_MAX_LINES: Final = 200
_ISO_DATE: Final = re.compile(r"(\d{4})-(\d{1,2})-(\d{1,2})")
_DAY_FIRST: Final = re.compile(r"(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})")

MAX_IMAGE_PIXELS: Final = 25_000_000
MAX_IMAGE_SIDE: Final = 2048
_JPEG_QUALITY: Final = 92
_FORMATS: Final = {"JPEG": b"\xff\xd8\xff", "PNG": b"\x89PNG\r\n\x1a\n"}

# Pillow warns at this many pixels and raises at twice as many; we reject earlier, on the header.
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS

PROMPT: Final = (
    "You read a supplier delivery note (goods receipt) photographed or scanned in a warehouse. "
    "The text may be Hebrew (right-to-left), English, or both, printed or handwritten. "
    "Extract only what is visibly written; never invent values. Use null for anything you "
    "cannot read. Return JSON with: supplier_name (the issuing company), external_ref (the "
    "delivery note / document number), document_date (YYYY-MM-DD; dates on Israeli notes are "
    "day first, so 20/11/2026 is 2026-11-20), and lines: one entry per "
    "goods row with sku (item code / catalogue number), name (description), qty (the received "
    "quantity as a plain number, dot as decimal separator) and uom (unit of measure as "
    "written, e.g. carton, pallet, kg, or its Hebrew equivalent). Skip totals, prices, "
    "taxes and header rows."
)


def _text(value: object) -> str | None:
    if value is None:
        return None
    text = " ".join(str(value).split())
    return text or None


def _sniff(data: bytes) -> str | None:
    """The real format from the leading bytes (never from a header the client controls)."""
    for name, magic in _FORMATS.items():
        if data.startswith(magic):
            return name
    return "WEBP" if data[:4] == b"RIFF" and data[8:12] == b"WEBP" else None


def sanitize_image(data: bytes) -> bytes:
    """Validate an uploaded photo and return a clean re-encoded JPEG.

    Rejects (400 `request.malformed`) anything whose magic bytes are not JPEG/PNG/WebP, that
    Pillow cannot fully decode, or that exceeds MAX_IMAGE_PIXELS. The re-encode drops EXIF and
    other metadata and any bytes after the image, applies the EXIF orientation, and scales
    the longest side down to MAX_IMAGE_SIDE.
    """
    kind = _sniff(data)
    if kind is None:
        raise BadRequest(detail="The body is not a JPEG, PNG or WebP image.")
    try:
        with Image.open(io.BytesIO(data), formats=[kind]) as img:
            if img.width * img.height > MAX_IMAGE_PIXELS:
                raise BadRequest(detail="The image has too many pixels.")
            img.load()
            work: Image.Image = ImageOps.exif_transpose(img)
            if work.mode in ("RGBA", "LA", "P"):
                rgba = work.convert("RGBA")
                work = Image.new("RGB", rgba.size, "white")
                work.paste(rgba, mask=rgba.getchannel("A"))
            else:
                work = work.convert("RGB")
            work.thumbnail((MAX_IMAGE_SIDE, MAX_IMAGE_SIDE), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            work.save(out, format="JPEG", quality=_JPEG_QUALITY)
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        raise BadRequest(detail="The image is corrupt or unreadable.") from None
    return out.getvalue()


class ScannedLine(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    sku: str | None = Field(default=None, max_length=64, description="Item code as printed.")
    name: str | None = Field(default=None, max_length=300, description="Row description.")
    qty: str | None = Field(
        default=None, description="Positive decimal quantity as a string (never a number)."
    )
    uom: str | None = Field(default=None, max_length=32, description="Unit as written.")

    @field_validator("sku", "name", "uom", mode="before")
    @classmethod
    def _clean(cls, v: object) -> str | None:
        return _text(v)

    @field_validator("qty", mode="before")
    @classmethod
    def _qty(cls, v: object) -> str | None:
        text = _text(v)
        if text is None:
            return None
        try:
            d = Decimal(text.replace(",", "."))
        except InvalidOperation:
            return None
        return format(d.normalize(), "f") if d.is_finite() and d > 0 else None


class ScannedReceipt(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    supplier_name: str | None = Field(default=None, max_length=200)
    external_ref: str | None = Field(default=None, max_length=64)
    document_date: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    lines: list[ScannedLine] = Field(default_factory=list, max_length=_MAX_LINES)
    model: str = Field(default="", description="The model that read the image.")

    @field_validator("supplier_name", "external_ref", mode="before")
    @classmethod
    def _clean(cls, v: object) -> str | None:
        return _text(v)

    @field_validator("document_date", mode="before")
    @classmethod
    def _date(cls, v: object) -> str | None:
        text = _text(v)
        if text is None:
            return None
        # The model sometimes echoes the printed Israeli day-first form (20/11/2026, 20.11.26).
        if m := _ISO_DATE.fullmatch(text):
            y, mo, d = int(m[1]), int(m[2]), int(m[3])
        elif m := _DAY_FIRST.fullmatch(text):
            d, mo, y = int(m[1]), int(m[2]), int(m[3])
            y += 2000 if y < 100 else 0  # noqa: PLR2004  # two-digit year
        else:
            return None
        try:
            return date(y, mo, d).isoformat()
        except ValueError:  # 31/02 and the like: dropped rather than failing the whole scan
            return None


class ReceiptScanner(Protocol):
    async def scan(self, image: bytes) -> ScannedReceipt: ...


def _response_schema() -> dict[str, Any]:
    nullable_str: dict[str, Any] = {"type": ["string", "null"]}
    return {
        "type": "object",
        "properties": {
            "supplier_name": nullable_str,
            "external_ref": nullable_str,
            "document_date": nullable_str,
            "lines": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "sku": nullable_str,
                        "name": nullable_str,
                        "qty": {"type": ["string", "number", "null"]},
                        "uom": nullable_str,
                    },
                    "required": ["sku", "name", "qty", "uom"],
                },
            },
        },
        "required": ["supplier_name", "external_ref", "document_date", "lines"],
    }


class OllamaReceiptScanner:
    """Calls a local Ollama server (`POST /api/chat`, structured output, temperature 0)."""

    def __init__(self, base_url: str, model: str, timeout_seconds: int) -> None:
        self._base_url = base_url.rstrip("/")
        self._model = model
        self._timeout = timeout_seconds

    async def scan(self, image: bytes) -> ScannedReceipt:
        payload = {
            "model": self._model,
            "stream": False,
            "format": _response_schema(),
            "options": {"temperature": 0},
            "messages": [
                {
                    "role": "user",
                    "content": PROMPT,
                    "images": [base64.b64encode(image).decode("ascii")],
                }
            ],
        }
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                response = await client.post(f"{self._base_url}/api/chat", json=payload)
        except httpx.HTTPError as exc:
            log.warning("receipt_scan.unreachable", error=type(exc).__name__)
            raise ServiceUnavailable("not_ready", check="receipt_scan") from None
        if response.status_code != httpx.codes.OK:
            # Typically 404 "model not found": `ollama pull <model>` has not been run.
            log.warning("receipt_scan.bad_status", status=response.status_code)
            raise ServiceUnavailable("not_ready", check="receipt_scan")
        return self._parse(response)

    def _parse(self, response: httpx.Response) -> ScannedReceipt:
        try:
            content = response.json()["message"]["content"]
            data = json.loads(content)
            return ScannedReceipt.model_validate({**data, "model": self._model})
        except (KeyError, TypeError, ValueError, ValidationError):
            log.warning("receipt_scan.unreadable_output")
            raise Unprocessable(
                "validation.failed", detail="The model returned an unreadable result."
            ) from None

"""Receipt scanning: a photo of a supplier delivery note -> structured, unmatched fields.

The scanner is a local vision model served by Ollama (EX1 has no cloud calls). It only reads
the image: matching the supplier and items against the catalogue happens in the client, which
already holds both lists. Nothing here touches the database, so no transaction is held open
during the (slow) model call.
"""

from __future__ import annotations

import base64
import json
import re
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any, Final, Protocol

import httpx
import structlog
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from app.platform.errors import ServiceUnavailable, Unprocessable

log = structlog.get_logger()

_MAX_LINES: Final = 200
_ISO_DATE: Final = re.compile(r"(\d{4})-(\d{1,2})-(\d{1,2})")
_DAY_FIRST: Final = re.compile(r"(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})")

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

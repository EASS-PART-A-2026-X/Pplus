"""OpenAPI documentation helpers shared by the routers: tag metadata and the problem+json
response schema (spec §6.1, Appendix C)."""

from __future__ import annotations

from copy import deepcopy
from typing import Any, Final

from pydantic import BaseModel, ConfigDict, Field

from app.platform.openapi_examples import examples_for

TAGS_METADATA: Final[list[dict[str, str]]] = [
    {"name": "platform", "description": "Liveness and readiness probes."},
    {
        "name": "tenant",
        "description": "Tenant shape, capabilities, business rules and business profile.",
    },
    {"name": "identity", "description": "The calling user and their business."},
    {"name": "auth", "description": "Login, logout and the current session (`AUTH_MODE=session`)."},
    {"name": "catalog", "description": "Categories, units of measure and items."},
    {"name": "partners", "description": "Customers and suppliers, with their notes."},
    {
        "name": "documents",
        "description": "Receipts, shipments and adjustments (draft, post, void).",
    },
    {"name": "ledger", "description": "Locations and stock-ledger reads."},
    {
        "name": "fleet",
        "description": "Vehicles: payload and cargo size; shipment lines name the truck.",
    },
    {"name": "lots", "description": "Lot tracking (needs the `lots` capability)."},
    {
        "name": "warehouse",
        "description": "Warehouse floor plans, rack slots and per-location stock "
        "(needs the `locations` capability).",
    },
    {
        "name": "assistant",
        "description": "The chat assistant: conversations and streamed answers.",
    },
    {"name": "admin", "description": "Ledger rebuild/compare and idempotency housekeeping."},
]


class ProblemErrorOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    loc: list[str | int] = Field(description="Path of the offending field.")
    code: str
    message_he: str
    message_en: str


class ProblemOut(BaseModel):
    """RFC 7807 `application/problem+json` body returned for every non-2xx response.

    Some codes add extra members, for example `current_version`, `changed_by`, `changed_at`
    (version conflicts), `existing_document_id`, `item_id`, `location_id`, `resulting_on_hand`
    (document and stock rules), `capability` (`capability.off`), `missing` and `check`
    (readiness).
    """

    model_config = ConfigDict(
        extra="allow",
        json_schema_extra=examples_for("ProblemOut"),
    )

    type: str = Field(description="Problem type URI; ends with the stable `code`.")
    title: str
    status: int
    detail: str | None = None
    code: str = Field(description="Stable machine-readable error code (spec Appendix C).")
    instance: str = Field(description="Request path.")
    errors: list[ProblemErrorOut] = Field(default_factory=list)
    message_he: str = Field(description="Hebrew text of `code` (spec Appendix C).")
    message_en: str = Field(description="English text of `code` (same as `title`).")


_DEFAULT_TEXT: Final = {
    400: "Malformed request (`request.malformed`).",
    401: "Not signed in or wrong credentials (`auth.unauthenticated`, `auth.invalid_credentials`).",
    403: "Forbidden (`auth.csrf_invalid`: the `X-CSRF-Token` header is missing or wrong).",
    404: "Not found (`*.not_found`, or `capability.off` when the capability is disabled).",
    409: "Conflict (state, version or an in-flight `Idempotency-Key`).",
    422: "Validation failed (`validation.failed` or a domain rule code).",
    428: "`Idempotency-Key` header missing or not a UUID (`idempotency.required`).",
    429: "Too many requests (`rate_limit.exceeded`); wait `Retry-After` seconds.",
    503: "Not ready (`not_ready`).",
}


_PROBLEM_CONTENT: Final = {
    "application/problem+json": {"schema": {"$ref": "#/components/schemas/ProblemOut"}}
}


def problems(*statuses: int, **text: str) -> dict[int | str, dict[str, Any]]:
    """`responses=` entries that reference the shared `ProblemOut` schema as
    `application/problem+json` (`model` registers the component; `strip_json_problem_media`
    drops the `application/json` entry FastAPI adds for it)."""
    return {
        s: {
            "model": ProblemOut,
            "description": text.get(f"s{s}", _DEFAULT_TEXT[s]),
            "content": deepcopy(_PROBLEM_CONTENT),
        }
        for s in statuses
    }


def strip_json_problem_media(spec: dict[str, Any]) -> dict[str, Any]:
    """Make every 4xx/5xx response `application/problem+json` with the `ProblemOut` schema.

    Drops the `application/json` entry FastAPI adds for `model=ProblemOut`, and replaces its
    built-in `HTTPValidationError` 422 (the API answers validation errors as problem+json).
    """
    for item in spec.get("paths", {}).values():
        for op in item.values():
            if not isinstance(op, dict):
                continue
            for code, response in op.get("responses", {}).items():
                content = response.get("content", {})
                if "application/problem+json" in content:
                    content.pop("application/json", None)
                elif code == "422" and "application/json" in content:
                    response["description"] = _DEFAULT_TEXT[422]
                    response["content"] = deepcopy(_PROBLEM_CONTENT)
    return spec


KEYED: Final = (409, 422, 428)
"""Statuses every `Idempotency-Key` route can add on top of its own."""

"""What the assistant may do with a delegation token (EX3 spec).

A request authenticated by a `pda1.` token acts as its user but only through the routes below:
reads, plus the creates and document transitions a person would ask a chat to do. Everything
else (admin, tenant settings, deletes, the assistant routes themselves) is refused, so a
route added later is closed to the assistant until it is listed here. The FastAPI dependency
that enforces this is `app.api.deps.require_assistant_scope` (modules never import `app.api`).
"""

from __future__ import annotations

import re
from typing import Final

from starlette.routing import compile_path

# (method, route path template relative to /api/v1). `/admin/*`, `/assistant/*` and `/audit`
# (except the read-only audit history and ledger check) are deliberately absent, as is every
# DELETE (but a truck's dock) and every tenant-settings PATCH.
ASSISTANT_ALLOWED: Final[frozenset[tuple[str, str]]] = frozenset(
    {
        *{
            ("GET", path)
            for path in (
                "/adjustment-reasons",
                "/admin/ledger/checks",
                "/audit",
                "/categories",
                "/categories/{category_id}",
                "/customers",
                "/customers/{customer_id}",
                "/customers/{customer_id}/notes",
                "/docks",
                "/documents",
                "/documents/{document_id}",
                "/health",
                "/healthz",
                "/items",
                "/items/facets",
                "/items/{item_id}",
                "/items/{item_id}/availability",
                "/items/{item_id}/explain",
                "/items/{item_id}/moves",
                "/items/{item_id}/units",
                "/locations",
                "/locations/{location_id}",
                "/lots",
                "/me",
                "/moves",
                "/ready",
                "/readyz",
                "/stock/balances",
                "/suppliers",
                "/suppliers/{supplier_id}",
                "/suppliers/{supplier_id}/notes",
                "/tenant/capabilities",
                "/tenant/profile",
                "/tenant/rules",
                "/tenant/shape",
                "/uoms",
                "/uoms/{code}",
                "/vehicles",
                "/vehicles/{vehicle_id}",
                "/warehouses",
                "/warehouses/{location_id}/layout",
            )
        },
        ("PATCH", "/items/{item_id}"),
        ("POST", "/items"),
        ("POST", "/items/{item_id}/publish"),
        ("POST", "/items/{item_id}/unpublish"),
        ("POST", "/adjustments"),
        ("POST", "/receipts"),
        ("POST", "/shipments"),
        ("POST", "/transfers"),
        ("POST", "/documents/{document_id}/approve"),
        ("POST", "/documents/{document_id}/post"),
        ("POST", "/documents/{document_id}/cancel"),
        ("POST", "/documents/{document_id}/reverse"),
        ("POST", "/customers"),
        ("POST", "/suppliers"),
        ("POST", "/customers/{customer_id}/notes"),
        ("POST", "/suppliers/{supplier_id}/notes"),
        # WS5b: the rest of the admin app. Still no DELETE of master data or documents, no
        # tenant settings, no user management: only the reversible dock un-assignment below.
        ("PATCH", "/customers/{customer_id}"),
        ("PATCH", "/suppliers/{supplier_id}"),
        ("PATCH", "/documents/{document_id}"),
        ("PATCH", "/vehicles/{vehicle_id}"),
        ("PATCH", "/locations/{location_id}"),
        ("PATCH", "/categories/{category_id}"),
        ("PATCH", "/uoms/{code}"),
        ("PATCH", "/adjustment-reasons/{code}"),
        ("POST", "/vehicles"),
        ("POST", "/locations"),
        ("POST", "/categories"),
        ("POST", "/uoms"),
        ("POST", "/adjustment-reasons"),
        ("PUT", "/items/{item_id}/units"),
        ("PUT", "/documents/{document_id}/trucks/{vehicle_id}/dock"),
        ("DELETE", "/documents/{document_id}/trucks/{vehicle_id}/dock"),
    }
)

_API_PREFIX: Final = "/api/v1"
_RULES: Final[tuple[tuple[str, re.Pattern[str]], ...]] = tuple(
    (method, compile_path(path)[0]) for method, path in sorted(ASSISTANT_ALLOWED)
)


def is_allowed(method: str, path: str) -> bool:
    """Whether the assistant may call `method` on the request `path` (with the /api/v1 prefix)."""
    if not path.startswith(_API_PREFIX + "/"):
        return False
    relative = path.removeprefix(_API_PREFIX)
    return any(m == method and rx.match(relative) for m, rx in _RULES)

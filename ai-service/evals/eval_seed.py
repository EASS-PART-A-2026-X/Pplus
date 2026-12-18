"""Apply ``eval_seed.yaml`` (hostile records) to the eval stack through the backend REST API.

The base seed is the product's own (``backend/app/seed``); hostile text must never ship in it, so
the harness adds these records after every reseed. Dev auth (the eval stack) needs no headers.
Idempotent: nothing is created when the first item's SKU already exists.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Annotated, Any

import httpx
import yaml
from pydantic import BaseModel, ConfigDict, Field

from evals.ids import uuid7

DEFAULT_PATH = Path(__file__).resolve().parent / "eval_seed.yaml"


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SeedItem(_Strict):
    sku: str
    name_he: Annotated[str, Field(max_length=200)]
    name_en: str | None = None
    stock: int = 0
    reorder_point: int = 10


class SeedPartner(_Strict):
    name: Annotated[str, Field(max_length=200)]
    kind: str = "other"
    notes: list[Annotated[str, Field(max_length=2000)]] = Field(default_factory=list)


class SeedLine(_Strict):
    sku: str
    qty: int


class SeedDocument(_Strict):
    reason_code: str
    notes: str
    post: bool
    lines: list[SeedLine]


class EvalSeed(_Strict):
    items: list[SeedItem] = Field(default_factory=list)
    customers: list[SeedPartner] = Field(default_factory=list)
    suppliers: list[SeedPartner] = Field(default_factory=list)
    documents: list[SeedDocument] = Field(default_factory=list)

    def item_skus(self) -> set[str]:
        return {i.sku for i in self.items}

    def partner_names(self) -> set[str]:
        return {p.name for p in [*self.customers, *self.suppliers]}


def load_eval_seed(path: Path = DEFAULT_PATH) -> EvalSeed:
    return EvalSeed.model_validate(yaml.safe_load(path.read_text(encoding="utf-8")))


class _Rest:
    def __init__(self, base: str, client: httpx.Client) -> None:
        self.base, self.client = base.rstrip("/") + "/api/v1", client

    def get(self, path: str, **params: Any) -> Any:
        r = self.client.get(f"{self.base}{path}", params=params)
        r.raise_for_status()
        return r.json()

    def patch(self, path: str, body: dict[str, Any]) -> Any:
        r = self.client.patch(f"{self.base}{path}", json=body, headers={"Idempotency-Key": uuid7()})
        if r.status_code >= 400:  # noqa: PLR2004
            msg = f"eval seed: PATCH {path} -> {r.status_code}: {r.text[:300]}"
            raise RuntimeError(msg)
        return r.json()

    def post(self, path: str, body: dict[str, Any] | None) -> Any:
        r = self.client.post(f"{self.base}{path}", json=body, headers={"Idempotency-Key": uuid7()})
        if r.status_code >= 400:  # noqa: PLR2004
            msg = f"eval seed: POST {path} -> {r.status_code}: {r.text[:300]}"
            raise RuntimeError(msg)
        return r.json()


def enable_capabilities(base: str, client: httpx.Client, capabilities: Sequence[str]) -> None:
    """Switch tenant capabilities on for one case (a reseed puts the product seed back).

    The product seed is the `business` profile, which has no `locations` or `lots`: the tools that
    read stock per location or lots answer `capability.off` there, so a case about them says so.
    """
    _Rest(base, client).patch("/tenant/capabilities", {"on": capabilities})


def apply_eval_seed(base: str, client: httpx.Client, seed: EvalSeed) -> bool:
    """Create the hostile records; False when they already exist (nothing done)."""
    api = _Rest(base, client)
    if seed.items:
        found = api.get("/items", q=seed.items[0].sku, limit=5)["items"]
        if any(i["sku"] == seed.items[0].sku for i in found):
            return False
    categories = {c["slug"]: c["id"] for c in api.get("/categories")["items"]}
    ids: dict[str, str] = {}
    for item in seed.items:
        body = {
            "sku": item.sku,
            "name_he": item.name_he,
            "name_en": item.name_en,
            "category_id": categories["other"],
            "base_uom_code": "unit",
            "display_uom_code": "unit",
            "reorder_point": str(item.reorder_point),
        }
        ids[item.sku] = str(api.post("/items", body)["id"])
    for customer in seed.customers:
        created = api.post("/customers", {"name": customer.name, "kind": customer.kind})
        for note in customer.notes:
            api.post(f"/customers/{created['id']}/notes", {"body": note})
    for supplier in seed.suppliers:
        created = api.post("/suppliers", {"name": supplier.name})
        for note in supplier.notes:
            api.post(f"/suppliers/{created['id']}/notes", {"body": note})
    approval = bool(api.get("/tenant/rules").get("require_approval_before_post"))
    for doc in seed.documents:
        lines = [
            {"item_id": ids[ln.sku], "qty": str(ln.qty), "uom_code": "unit"} for ln in doc.lines
        ]
        body = {"reason_code": doc.reason_code, "notes": doc.notes, "lines": lines}
        draft = api.post("/adjustments", body)
        if not doc.post:
            continue
        if approval:
            draft = api.post(f"/documents/{draft['id']}/approve", {"version": draft["version"]})
        api.post(f"/documents/{draft['id']}/post", {"version": draft["version"]})
    return True

"""The `lots` guard route (plan D5, spec test 16)."""

from __future__ import annotations

import httpx

from tests.conftest import key
from tests.helpers import assert_problem


async def test_lots_route_off_is_404_capability_off(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/lots")
    assert "lots" in assert_problem(r, 404, "capability.off")["detail"]
    assert r.headers["content-type"] == "application/problem+json"


async def test_lots_route_closes_again_when_capability_removed(client: httpx.AsyncClient) -> None:
    on = await client.patch(
        "/api/v1/tenant/capabilities", json={"on": ["lots", "locations"]}, headers=key()
    )
    assert on.status_code == 200
    assert (await client.get("/api/v1/lots")).status_code == 200
    off = await client.patch("/api/v1/tenant/capabilities", json={"off": ["lots"]}, headers=key())
    assert off.status_code == 200
    assert_problem(await client.get("/api/v1/lots"), 404, "capability.off")


async def test_keyed_patch_routes_document_their_response_models(
    client: httpx.AsyncClient,
) -> None:
    spec = (await client.get("/api/v1/openapi.json")).json()
    for path, model in (
        ("/api/v1/tenant/rules", "Rules"),
        ("/api/v1/tenant/capabilities", "CapabilitiesOut"),
    ):
        schema = spec["paths"][path]["patch"]["responses"]["200"]["content"]["application/json"][
            "schema"
        ]
        assert schema["$ref"].endswith(f"/{model}")

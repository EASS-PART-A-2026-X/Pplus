"""`GET /metrics`: Prometheus exposition, off by default and token-protected.

Not part of `/api/v1` and not in the OpenAPI document. With `METRICS_TOKEN` unset the endpoint
answers 404 (as if it did not exist); otherwise it needs `Authorization: Bearer <token>`. Also
block `/metrics` at the reverse proxy: it must never be reachable from the public internet.
"""

from __future__ import annotations

import hmac
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, Request, Response

from app.platform import metrics

router = APIRouter()


@router.get("/metrics", include_in_schema=False)
async def prometheus(request: Request, authorization: Annotated[str, Header()] = "") -> Response:
    expected = request.app.state.settings.metrics_token.get_secret_value()
    if not expected:
        raise HTTPException(status_code=404)
    scheme, _, given = authorization.partition(" ")
    if scheme.lower() != "bearer" or not hmac.compare_digest(given.encode(), expected.encode()):
        raise HTTPException(status_code=401, headers={"WWW-Authenticate": "Bearer"})
    return Response(metrics.render(), media_type="text/plain; version=0.0.4; charset=utf-8")

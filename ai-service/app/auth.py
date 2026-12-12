"""Service-to-service authentication."""

from __future__ import annotations

import hmac
from typing import Annotated

from fastapi import Depends, Header, HTTPException, Request, status

from app.settings import Settings


def get_settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def require_secret(
    settings: Annotated[Settings, Depends(get_settings)],
    x_service_secret: Annotated[str | None, Header()] = None,
) -> None:
    """`X-Service-Secret` must equal the configured secret (constant time); empty never matches."""
    expected = settings.ai_service_secret.get_secret_value().encode()
    given = (x_service_secret or "").encode()
    if not expected or not hmac.compare_digest(given, expected):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="invalid service secret")

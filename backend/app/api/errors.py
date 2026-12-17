from __future__ import annotations

from typing import TYPE_CHECKING

import structlog
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.deps import IDEMPOTENCY_REPLAYED_HEADER, stored_response
from app.modules.idempotency.service import Replay
from app.platform.errors import AppError, ErrorItem
from app.platform.messages import message

if TYPE_CHECKING:
    from collections.abc import Mapping

log = structlog.get_logger()

PROBLEM_TYPE_BASE = "https://pplus.local/problems/"


class ProblemResponse(JSONResponse):
    media_type = "application/problem+json"


def _request_id(request: Request) -> str:
    return str(getattr(request.state, "request_id", ""))


def problem(
    request: Request,
    *,
    code: str,
    status: int,
    detail: str | None = None,
    errors: list[ErrorItem] | None = None,
    extra: Mapping[str, object] | None = None,
    headers: Mapping[str, str] | None = None,
) -> ProblemResponse:
    message_he, message_en = message(code)
    body: dict[str, object] = dict(extra or {})
    body.update(
        {
            "type": f"{PROBLEM_TYPE_BASE}{code}",
            "title": message_en,
            "status": status,
            "detail": detail,
            "code": code,
            "instance": request.url.path,
            "errors": errors or [],
            # D23: the Hebrew (and English) text of `code` as top-level extension members.
            "message_he": message_he,
            "message_en": message_en,
        }
    )
    return ProblemResponse(body, status_code=status, headers=dict(headers or {}))


async def _app_error_handler(request: Request, exc: Exception) -> ProblemResponse:
    assert isinstance(exc, AppError)
    return problem(
        request,
        code=exc.code,
        status=exc.status,
        detail=exc.detail,
        errors=exc.errors,
        extra=exc.extra,
        headers=exc.headers,
    )


def _is_malformed(errors: list[dict[str, object]]) -> bool:
    for err in errors:
        loc = err.get("loc")
        err_type = str(err.get("type", ""))
        if err_type == "json_invalid":
            return True
        if isinstance(loc, tuple) and loc and loc[0] == "path" and err_type.startswith("uuid"):
            return True
    return False


async def _validation_handler(request: Request, exc: Exception) -> ProblemResponse:
    assert isinstance(exc, RequestValidationError)
    raw = [dict(e) for e in exc.errors()]
    if _is_malformed(raw):
        return problem(request, code="request.malformed", status=400)
    message_he = message("validation.failed")[0]
    items: list[ErrorItem] = [
        {
            "loc": [part if isinstance(part, int) else str(part) for part in e.get("loc", ())],
            "code": str(e.get("type", "validation.failed")),
            "message_he": message_he,
            "message_en": str(e.get("msg", "")),
        }
        for e in raw
    ]
    return problem(request, code="validation.failed", status=422, errors=items)


async def _http_exception_handler(request: Request, exc: Exception) -> ProblemResponse:
    assert isinstance(exc, StarletteHTTPException)
    if exc.status_code in (404, 405):
        return problem(request, code="not_found", status=404)
    if exc.status_code >= 500:  # noqa: PLR2004
        return problem(
            request, code="internal", status=exc.status_code, detail=_request_id(request)
        )
    return problem(request, code="request.malformed", status=exc.status_code, headers=exc.headers)


async def _replay_handler(_request: Request, exc: Exception) -> Response:
    assert isinstance(exc, Replay)
    headers = {**exc.headers, IDEMPOTENCY_REPLAYED_HEADER: "true"}
    return stored_response(exc.status, exc.body, headers)


async def unhandled_exception_response(request: Request, exc: Exception) -> ProblemResponse:
    request_id = _request_id(request)
    log.error("unhandled_exception", exc_info=exc, path=request.url.path, request_id=request_id)
    return problem(
        request,
        code="internal",
        status=500,
        detail=request_id,
        headers={"X-Request-Id": request_id},
    )


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(AppError, _app_error_handler)
    app.add_exception_handler(RequestValidationError, _validation_handler)
    app.add_exception_handler(StarletteHTTPException, _http_exception_handler)
    app.add_exception_handler(Replay, _replay_handler)
    app.add_exception_handler(Exception, unhandled_exception_response)

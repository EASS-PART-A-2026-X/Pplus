from __future__ import annotations

from typing import TypedDict


class ErrorItem(TypedDict):
    loc: list[str | int]
    code: str
    message_he: str
    message_en: str


class AppError(Exception):
    """Base domain error, rendered as application/problem+json."""

    def __init__(
        self,
        code: str,
        status: int,
        detail: str | None = None,
        extra: dict[str, object] | None = None,
        errors: list[ErrorItem] | None = None,
        *,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(code)
        self.code = code
        self.status = status
        self.detail = detail
        self.extra: dict[str, object] = extra or {}
        self.errors: list[ErrorItem] = errors or []
        self.headers: dict[str, str] = headers or {}


class NotFound(AppError):  # noqa: N818
    def __init__(self, entity: str) -> None:
        super().__init__("not_found", 404, detail=entity)


class Conflict(AppError):  # noqa: N818
    def __init__(
        self,
        code: str,
        detail: str | None = None,
        extra: dict[str, object] | None = None,
    ) -> None:
        super().__init__(code, 409, detail=detail, extra=extra)


class Unprocessable(AppError):  # noqa: N818
    def __init__(
        self,
        code: str,
        detail: str | None = None,
        extra: dict[str, object] | None = None,
        errors: list[ErrorItem] | None = None,
    ) -> None:
        super().__init__(code, 422, detail=detail, extra=extra, errors=errors)


class PreconditionRequired(AppError):  # noqa: N818
    def __init__(self, code: str) -> None:
        super().__init__(code, 428)


class Unauthorized(AppError):  # noqa: N818
    def __init__(self, code: str) -> None:
        super().__init__(code, 401)


class Forbidden(AppError):  # noqa: N818
    def __init__(self, code: str, detail: str | None = None) -> None:
        super().__init__(code, 403, detail=detail)


class TooManyRequests(AppError):  # noqa: N818
    def __init__(self, code: str, detail: str | None = None) -> None:
        super().__init__(code, 429, detail=detail)


class NotImplementedYet(AppError):  # noqa: N818
    def __init__(self, code: str) -> None:
        super().__init__(code, 501)


class ServiceUnavailable(AppError):  # noqa: N818
    def __init__(self, code: str, check: str) -> None:
        super().__init__(code, 503, detail=check, extra={"check": check})


class BadRequest(AppError):  # noqa: N818
    def __init__(self, code: str = "request.malformed", detail: str | None = None) -> None:
        super().__init__(code, 400, detail=detail)

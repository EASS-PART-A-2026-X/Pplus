"""Idempotency keys (spec §4.4, §7.5, plan D4).

A key is claimed in the request's own transaction (`completed_at IS NULL` = in flight) and
completed in the same one, so the claim, the effect and the stored response commit or roll
back together: a failed request leaves no claim and can be retried. While a request holds the
key, a transaction-scoped advisory lock answers a concurrent duplicate with 409 at once. The
request uses one pooled connection (a separate claim transaction needed a second one and
starved the pool under load). A row older than the TTL is treated as absent (deleted and claimed
afresh), so a claim stranded by a crashed process stops answering 409 once it expires;
`purge` deletes expired rows in bulk.
"""

from __future__ import annotations

import hashlib
import json
from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final

from app.modules.idempotency.repo import IdempotencyRepo
from app.platform.clock import utcnow
from app.platform.errors import BadRequest, Conflict, Unprocessable

if TYPE_CHECKING:
    from datetime import datetime
    from uuid import UUID

    from app.platform.db import UnitOfWork

# `response_body` stores this envelope so a replay also restores headers such as Location.
_BODY: Final = "body"
_HEADERS: Final = "headers"
# One retry after a concurrent release, one after deleting an expired row.
_CLAIM_ATTEMPTS: Final = 3


def request_hash(method: str, path: str, body: bytes) -> bytes:
    """sha256 of upper(method), path and canonical JSON body, newline-joined.

    Canonical JSON: sorted keys, compact separators, ensure_ascii=False. An empty body
    hashes as ""; a body that is not JSON is `400 request.malformed`.
    """
    canonical = ""
    if body:
        try:
            parsed = json.loads(body)
        except ValueError as e:  # JSONDecodeError and UnicodeDecodeError
            raise BadRequest("request.malformed") from e
        canonical = json.dumps(parsed, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    # surrogatepass: valid JSON may carry a lone surrogate escape; hash it, never crash.
    data = f"{method.upper()}\n{path}\n{canonical}".encode("utf-8", "surrogatepass")
    return hashlib.sha256(data).digest()


class Replay(Exception):  # noqa: N818  # control flow, not an error
    """The key was already completed with the same request: send the stored response."""

    def __init__(self, status: int, body: Any, headers: dict[str, str] | None = None) -> None:
        super().__init__(status)
        self.status = status
        self.body = body
        self.headers: dict[str, str] = headers or {}


class IdempotencyService:
    @staticmethod
    async def claim(
        uow: UnitOfWork, *, user_id: UUID, key: UUID, request_hash: bytes, ttl_hours: int
    ) -> None:
        """Claim `key` for `user_id` in `uow`'s tenant (the caller commits the claim).

        Raises `Conflict("idempotency.in_progress")` while another request holds it,
        `Unprocessable("idempotency.mismatch")` for a different request, and `Replay`
        for the same, completed request. A row older than `ttl_hours` counts as absent.
        """
        tenant_id = uow.tenant_id
        if tenant_id is None:
            msg = "IdempotencyService.claim needs a tenant-bound UnitOfWork"
            raise RuntimeError(msg)
        session = uow.session
        if not await IdempotencyRepo.try_lock(session, tenant_id, user_id, key):
            raise Conflict("idempotency.in_progress")  # a request holds the key right now
        for _ in range(_CLAIM_ATTEMPTS):
            if await IdempotencyRepo.claim(session, tenant_id, user_id, key, request_hash):
                return
            row = await IdempotencyRepo.get(session, user_id, key)
            if row is None:  # released between our insert and select: try again
                continue
            if row.created_at < utcnow() - timedelta(hours=ttl_hours):
                await IdempotencyRepo.delete_expired(session, user_id, key, row.created_at)
                continue
            if row.completed_at is None or row.response_status is None:
                raise Conflict("idempotency.in_progress")
            if row.request_hash != request_hash:
                raise Unprocessable("idempotency.mismatch")
            stored = row.response_body or {}
            raise Replay(row.response_status, stored.get(_BODY), dict(stored.get(_HEADERS) or {}))
        raise Conflict("idempotency.in_progress")

    @staticmethod
    async def complete(
        uow: UnitOfWork,
        *,
        user_id: UUID,
        key: UUID,
        status: int,
        body: Any,
        headers: dict[str, str],
    ) -> None:
        """Store the response in `uow`'s transaction, so it commits with the handler.

        The in-flight claim must exist exactly once; otherwise raise, so the handler's
        transaction rolls back instead of committing an effect no key protects.
        """
        updated = await IdempotencyRepo.complete(
            uow.session, user_id, key, status, {_BODY: body, _HEADERS: headers}
        )
        if updated != 1:
            msg = f"idempotency claim for key {key} is missing or already completed"
            raise RuntimeError(msg)

    @staticmethod
    async def release(uow: UnitOfWork, *, user_id: UUID, key: UUID) -> None:
        await IdempotencyRepo.release(uow.session, user_id, key)

    @staticmethod
    async def purge(uow: UnitOfWork, *, now: datetime, ttl_hours: int) -> int:
        """Delete the tenant's rows created more than `ttl_hours` before `now`; the count."""
        return await IdempotencyRepo.purge(uow.session, now - timedelta(hours=ttl_hours))

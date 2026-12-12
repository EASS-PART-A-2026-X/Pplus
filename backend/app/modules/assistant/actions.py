"""The decision rule of a pending action (pure): may a decision batch start it now?"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final, Literal

if TYPE_CHECKING:
    from datetime import datetime

# How long a decision batch owns its actions while the ai-service executes them (spec 5.3).
LEASE_SECONDS: Final = 100

Startable = Literal["ok", "expired", "not_pending"]


def can_start(
    status: str, executing_until: datetime | None, expires_at: datetime, now: datetime
) -> Startable:
    """`expired` once the card is older than its TTL (checked first, whatever the status);
    `ok` when it is `pending`, or `executing` with a lapsed lease; otherwise `not_pending`."""
    if now >= expires_at:
        return "expired"
    if status == "pending":
        return "ok"
    if status == "executing" and (executing_until is None or executing_until <= now):
        return "ok"
    return "not_pending"

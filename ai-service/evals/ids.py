"""UUIDv7 for Idempotency-Key headers (Python 3.12 has no ``uuid.uuid7``)."""

from __future__ import annotations

import secrets
import time
import uuid


def uuid7() -> str:
    millis = int(time.time() * 1000)
    value = (millis << 80) | (7 << 76) | (secrets.randbits(12) << 64)
    value |= (0b10 << 62) | secrets.randbits(62)
    return str(uuid.UUID(int=value))

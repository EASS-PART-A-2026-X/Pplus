"""TOTP (RFC 6238) and recovery-code helpers (B3). Pure: no database, no clock reads."""

from __future__ import annotations

import hashlib
import secrets
from datetime import datetime
from typing import Final

import pyotp

ISSUER: Final = "Pplus"
INTERVAL: Final = 30
DIGITS: Final = 6
# One step either side of "now" is accepted: clock drift between phone and server.
WINDOW: Final = 1
RECOVERY_CODE_COUNT: Final = 10
MAX_FAILED_ATTEMPTS: Final = 5
# No look-alikes (0/O, 1/I/L): codes are read from paper.
_ALPHABET: Final = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
_CODE_HALF: Final = 5


def new_secret() -> str:
    return pyotp.random_base32()


def provisioning_uri(secret: str, email: str) -> str:
    return pyotp.TOTP(secret, digits=DIGITS, interval=INTERVAL).provisioning_uri(
        name=email, issuer_name=ISSUER
    )


def step_of(now: datetime) -> int:
    return int(now.timestamp()) // INTERVAL


def code_at(secret: str, step: int) -> str:
    return pyotp.TOTP(secret, digits=DIGITS, interval=INTERVAL).at(step * INTERVAL)


def matching_step(secret: str, code: str, now: datetime, last_step: int | None) -> int | None:
    """The step `code` is valid for (within the window, after `last_step`), or None.

    A step at or before `last_step` was already used: the same code never works twice.
    """
    presented = code.strip()
    if len(presented) != DIGITS or not presented.isdigit():
        return None
    current = step_of(now)
    found: int | None = None
    for step in range(current - WINDOW, current + WINDOW + 1):
        # No early exit: the loop costs the same whichever step matches.
        if secrets.compare_digest(code_at(secret, step), presented) and (
            last_step is None or step > last_step
        ):
            found = step
    return found


def new_recovery_codes() -> list[str]:
    return [
        "-".join("".join(secrets.choice(_ALPHABET) for _ in range(_CODE_HALF)) for _ in range(2))
        for _ in range(RECOVERY_CODE_COUNT)
    ]


def normalize_recovery_code(code: str) -> str:
    return "".join(ch for ch in code.upper() if ch.isalnum())


def hash_recovery_code(code: str) -> str:
    return hashlib.sha256(normalize_recovery_code(code).encode("utf-8")).hexdigest()

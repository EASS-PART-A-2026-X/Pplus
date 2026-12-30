"""Prometheus metrics of the backend's assistant (own registry, served by `GET /metrics`).

Labels are bounded sets of fixed words (outcomes, error codes, action statuses). Never user
text, ids, tool arguments or tenant ids.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Final

from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram, generate_latest

REGISTRY: Final = CollectorRegistry()

_TURN_BUCKETS: Final = (0.5, 1, 2, 4, 8, 15, 30, 45, 60, 90, 120)
_FIRST_EVENT_BUCKETS: Final = (0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 30, 60)

TURNS = Counter(
    "pplus_assistant_turns_total",
    "Assistant turns by outcome: done, approval_required, an error code or interrupted_<reason>.",
    ["outcome"],
    registry=REGISTRY,
)
TURN_SECONDS = Histogram(
    "pplus_assistant_turn_duration_seconds",
    "Wall time of a turn, from start to its final event.",
    buckets=_TURN_BUCKETS,
    registry=REGISTRY,
)
FIRST_EVENT_SECONDS = Histogram(
    "pplus_assistant_time_to_first_event_seconds",
    "Time from the start of a turn to its first event from the ai-service (any type).",
    buckets=_FIRST_EVENT_BUCKETS,
    registry=REGISTRY,
)
ACTIONS = Counter(
    "pplus_assistant_actions_total",
    "Proposed writes by status: proposed, approved (ran ok), rejected, failed, unknown.",
    ["status"],
    registry=REGISTRY,
)
AI_SERVICE_ERRORS = Counter(
    "pplus_assistant_ai_service_errors_total",
    "Failed ai-service calls by code (the error event's code, or interrupted_<reason>).",
    ["code"],
    registry=REGISTRY,
)
DAILY_LIMIT_HITS = Counter(
    "pplus_assistant_daily_limit_total",
    "Messages refused with 429 assistant.daily_limit.",
    registry=REGISTRY,
)
BREAKER_STATE = Gauge(
    "pplus_assistant_breaker_state",
    "Circuit breaker of the ai-service client: 0 closed, 1 half-open, 2 open.",
    registry=REGISTRY,
)

BREAKER_VALUES: Final = {"closed": 0, "half_open": 1, "open": 2}


def watch_breaker(state: Callable[[], str]) -> None:
    """Report the breaker's state at scrape time (`state` returns closed/half_open/open)."""
    BREAKER_STATE.set_function(lambda: BREAKER_VALUES.get(state(), 0))


def render() -> bytes:
    return generate_latest(REGISTRY)

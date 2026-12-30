"""`GET /metrics`: Prometheus exposition, off by default and token-protected.

Not part of `/api/v1` and not in the OpenAPI document. With `METRICS_TOKEN` unset the endpoint
answers 404 (as if it did not exist); otherwise it needs `Authorization: Bearer <token>`. Also
block `/metrics` at the reverse proxy: it must never be reachable from the public internet.

Registers core API metrics matching `ops/prometheus/alerts-prod.yml` on the shared registry:
- `http_requests_total` (method, route, status, status_class)
- `http_request_duration_seconds` (method, route, status_class)
- `pplus_db_pool_checked_out`, `pplus_db_pool_size`, `pplus_db_pool_overflow`,
  `pplus_db_pool_max_overflow`
- `pplus_ledger_drift_count`
"""

from __future__ import annotations

import hmac
from collections.abc import Mapping
from typing import Annotated, Any, Final

from fastapi import APIRouter, Header, HTTPException, Request, Response
from prometheus_client import Counter, Gauge, Histogram

from app.platform import metrics

router = APIRouter()

_HTTP_BUCKETS: Final = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.3, 0.5, 0.8, 1.0, 2.5, 5.0, 10.0)
_STANDARD_METHODS: Final[frozenset[str]] = frozenset(
    {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}
)
_NS_PER_SECOND: Final = 1_000_000_000

HTTP_REQUESTS = Counter(
    "http_requests_total",
    "Total HTTP requests handled by the API.",
    ["method", "route", "status", "status_class"],
    registry=metrics.REGISTRY,
)
HTTP_REQUEST_DURATION = Histogram(
    "http_request_duration_seconds",
    "HTTP request duration in seconds.",
    ["method", "route", "status_class"],
    buckets=_HTTP_BUCKETS,
    registry=metrics.REGISTRY,
)
DB_POOL_CHECKED_OUT = Gauge(
    "pplus_db_pool_checked_out",
    "Number of SQLAlchemy DB connections currently checked out.",
    registry=metrics.REGISTRY,
)
DB_POOL_SIZE = Gauge(
    "pplus_db_pool_size",
    "Configured base size of the SQLAlchemy DB connection pool.",
    registry=metrics.REGISTRY,
)
DB_POOL_OVERFLOW = Gauge(
    "pplus_db_pool_overflow",
    "Active overflow connections above pool_size (clamped at 0).",
    registry=metrics.REGISTRY,
)
DB_POOL_MAX_OVERFLOW = Gauge(
    "pplus_db_pool_max_overflow",
    "Configured maximum overflow connections of the SQLAlchemy DB pool.",
    registry=metrics.REGISTRY,
)
LEDGER_DRIFT_COUNT = Gauge(
    "pplus_ledger_drift_count",
    "Number of stock balance keys drifting from stock_move on the latest ledger rebuild.",
    registry=metrics.REGISTRY,
)


def normalize_route(scope: Mapping[str, Any]) -> str:
    """Return the matched route template (e.g. `/api/v1/items/{item_id}`), never raw paths."""
    route = scope.get("route")
    path = getattr(route, "path", None)
    if not isinstance(path, str) or not path:
        return "unmatched"
    root_path = str(scope.get("root_path", "") or "").rstrip("/")
    if root_path and not path.startswith(root_path):
        return f"{root_path}{path}"
    return path


def record_http_request(*, method: str, route: str, status: int, duration_ns: int) -> None:
    """Record one completed HTTP request in Prometheus counters and histograms."""
    norm_method = method.upper()
    if norm_method not in _STANDARD_METHODS:
        norm_method = "OTHER"
    status_str = str(status)
    status_class = f"{status // 100}xx"
    HTTP_REQUESTS.labels(
        method=norm_method,
        route=route,
        status=status_str,
        status_class=status_class,
    ).inc()
    HTTP_REQUEST_DURATION.labels(
        method=norm_method,
        route=route,
        status_class=status_class,
    ).observe(max(duration_ns, 0) / _NS_PER_SECOND)


def record_ledger_drift(drift_count: int) -> None:
    """Update the ledger drift gauge after a ledger rebuild/compare run."""
    LEDGER_DRIFT_COUNT.set(max(drift_count, 0))


def _pool_int(pool: Any, attr: str) -> int:
    member = getattr(pool, attr, None)
    if callable(member):
        try:
            return int(member())
        except Exception:
            return 0
    if isinstance(member, int):
        return member
    return 0


def sample_db_pool(engine: Any) -> None:
    """Sample the SQLAlchemy connection pool gauges at `/metrics` scrape time."""
    sync_engine = getattr(engine, "sync_engine", engine)
    pool = getattr(sync_engine, "pool", None)
    if pool is None:
        DB_POOL_CHECKED_OUT.set(0)
        DB_POOL_SIZE.set(0)
        DB_POOL_OVERFLOW.set(0)
        DB_POOL_MAX_OVERFLOW.set(0)
        return
    DB_POOL_CHECKED_OUT.set(max(_pool_int(pool, "checkedout"), 0))
    DB_POOL_SIZE.set(max(_pool_int(pool, "size"), 0))
    # SQLAlchemy QueuePool.overflow() is negative until pool_size connections exist; clamp at 0
    # so `pplus_db_pool_size + pplus_db_pool_overflow` never collapses below pool_size.
    DB_POOL_OVERFLOW.set(max(_pool_int(pool, "overflow"), 0))
    DB_POOL_MAX_OVERFLOW.set(max(_pool_int(pool, "_max_overflow"), 0))


@router.get("/metrics", include_in_schema=False)
async def prometheus(request: Request, authorization: Annotated[str, Header()] = "") -> Response:
    expected = request.app.state.settings.metrics_token.get_secret_value()
    if not expected:
        raise HTTPException(status_code=404)
    scheme, _, given = authorization.partition(" ")
    if scheme.lower() != "bearer" or not hmac.compare_digest(given.encode(), expected.encode()):
        raise HTTPException(status_code=401, headers={"WWW-Authenticate": "Bearer"})
    sample_db_pool(getattr(request.app.state, "engine", None))
    return Response(metrics.render(), media_type="text/plain; version=0.0.4; charset=utf-8")

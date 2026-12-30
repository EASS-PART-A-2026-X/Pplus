"""Prometheus metrics of the ai-service (own registry, served by `GET /metrics`).

Labels are bounded sets only: endpoint index names (`ep0`...), tool names from the MCP server,
fixed outcome/reason words. Never user text, ids or model output.
"""

from __future__ import annotations

from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram, generate_latest

REGISTRY = CollectorRegistry()

_LATENCY_BUCKETS = (0.25, 0.5, 1, 2, 4, 8, 15, 30, 60, 90, 120)
_WAIT_BUCKETS = (0.05, 0.25, 1, 2, 5, 10, 20, 30, 60)

MODEL_CALL_SECONDS = Histogram(
    "pplus_ai_model_call_seconds",
    "Latency of one model call (one request/response round of a turn).",
    ["endpoint"],
    buckets=_LATENCY_BUCKETS,
    registry=REGISTRY,
)
TOKENS = Counter(
    "pplus_ai_tokens_total",
    "Tokens used by the model, by direction (in = prompt, out = completion).",
    ["direction"],
    registry=REGISTRY,
)
TOOL_CALLS = Counter(
    "pplus_ai_tool_calls_total",
    "Tool calls the model made that ran, by tool and result.",
    ["tool", "result"],
    registry=REGISTRY,
)
VERIFY_FAILURES = Counter(
    "pplus_ai_verify_failures_total",
    "Write checks that did not finish (timeout, error): the card was shown unchecked.",
    ["reason"],
    registry=REGISTRY,
)
REFUSED_PROPOSALS = Counter(
    "pplus_ai_refused_proposals_total",
    "Write proposals refused before any card, by reason code (reference.search_first, "
    "preview_failed, stray_script, too_many_writes, irreversible_batched, verifier_<code>, "
    "batch_cancelled).",
    ["code"],
    registry=REGISTRY,
)
TURNS = Counter(
    "pplus_ai_turns_total",
    "Turns finished by this service: done, approval_required or the error code sent.",
    ["outcome"],
    registry=REGISTRY,
)
QUEUE_DEPTH = Gauge(
    "pplus_ai_queue_depth",
    "Turns waiting for a free model slot.",
    registry=REGISTRY,
)
QUEUE_CAPACITY = Gauge(
    "pplus_ai_queue_capacity",
    "Maximum length of the wait queue (QUEUE_MAX_LENGTH).",
    registry=REGISTRY,
)
QUEUE_WAIT_SECONDS = Histogram(
    "pplus_ai_queue_wait_seconds",
    "Time a turn waited for a model slot (0 when one was free).",
    buckets=_WAIT_BUCKETS,
    registry=REGISTRY,
)
IN_FLIGHT = Gauge(
    "pplus_ai_slots_in_use",
    "Model slots in use, per endpoint.",
    ["endpoint"],
    registry=REGISTRY,
)
SLOTS = Gauge(
    "pplus_ai_slots",
    "Model slots configured, per endpoint.",
    ["endpoint"],
    registry=REGISTRY,
)
ADMISSION_REJECTIONS = Counter(
    "pplus_ai_admission_rejections_total",
    "Turns refused before running: queue_full, wait_exceeded, no_endpoint or digest_mismatch.",
    ["reason"],
    registry=REGISTRY,
)
ENDPOINT_UP = Gauge(
    "pplus_ai_model_endpoint_up",
    "1 when the model endpoint answers its health probe and has the model, else 0.",
    ["endpoint"],
    registry=REGISTRY,
)
DIGEST_MISMATCH = Gauge(
    "pplus_ai_model_digest_mismatch",
    "1 when the endpoint serves the model with another digest than MODEL_DIGEST, else 0.",
    ["endpoint"],
    registry=REGISTRY,
)
REMOTE_MODEL_ALLOWED = Gauge(
    "pplus_ai_remote_model_allowed",
    "1 when ALLOW_REMOTE_MODEL is set (prompts may leave the private network).",
    registry=REGISTRY,
)


TOOL_SCHEMA_TOKENS = Histogram(
    "pplus_ai_tool_schema_tokens",
    "Estimated tokens of the tool schemas of one model run (first step; routed, compacted).",
    buckets=(250, 500, 750, 1000, 1500, 2000, 2500, 3000, 4000, 5000),
    registry=REGISTRY,
)
TOOL_GROUP_LOADS = Counter(
    "pplus_ai_tool_group_loads_total",
    "Tool groups sent to the model, by group and why (sticky, keyword, page, default, fallback).",
    ["group", "source"],
    registry=REGISTRY,
)
TOOL_GROUPS_DROPPED = Counter(
    "pplus_ai_tool_groups_dropped_total",
    "Tool groups left out because the tool schemas would exceed TOOL_SCHEMA_MAX_TOKENS.",
    ["group"],
    registry=REGISTRY,
)


TOOL_GROUP_WARNINGS = Counter(
    "pplus_ai_tool_group_warnings_total",
    "Tools seen per run without a declared meta.group (undeclared) or in a group the router "
    "does not know (unknown_group): a routing setup problem.",
    ["kind"],
    registry=REGISTRY,
)


TOOL_RESUME_UNSTAMPED = Counter(
    "pplus_ai_tool_resume_unstamped_total",
    "Resumed turns whose stored history carries no tool-group stamp (routing fell back to sticky).",
    registry=REGISTRY,
)


def render() -> bytes:
    return generate_latest(REGISTRY)

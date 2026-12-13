"""WS4: metrics, the /metrics endpoint, the model digest column and the busy error."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from datetime import datetime

import httpx
import pytest
from prometheus_client.parser import text_string_to_metric_families
from sqlalchemy.ext.asyncio import AsyncEngine

from app.ai_client.schemas import (
    AiEvent,
    CallMeta,
    ChatRequest,
    Done,
    ErrorEvent,
    Queued,
    ResumeRequest,
)
from app.platform import metrics
from app.platform.clock import set_clock
from tests.conftest import ClientFactory
from tests.helpers import assert_stream_error, fetch
from tests.integration.assistant_support import (
    META,
    app_of,
    approval,
    decide,
    done,
    install,
    names,
    new_conversation,
    raising,
    resume_done,
    resume_raising,
    send,
    sse,
)
from tests.integration.test_assistant_actions import LEASE_LAPSED, proposing


def sample(name: str, **labels: str) -> float:
    return metrics.REGISTRY.get_sample_value(name, labels) or 0.0


# ---- /metrics ----------------------------------------------------------------------------------


async def test_metrics_endpoint_is_disabled_without_a_token(client: httpx.AsyncClient) -> None:
    assert (await client.get("/metrics")).status_code == 404


async def test_metrics_endpoint_needs_the_bearer_token(client_factory: ClientFactory) -> None:
    client = client_factory(metrics_token="s3cret-metrics")
    assert (await client.get("/metrics")).status_code == 401
    wrong = await client.get("/metrics", headers={"Authorization": "Bearer nope"})
    assert wrong.status_code == 401
    ok = await client.get("/metrics", headers={"Authorization": "Bearer s3cret-metrics"})
    assert ok.status_code == 200
    assert ok.headers["content-type"].startswith("text/plain")
    families = {f.name for f in text_string_to_metric_families(ok.text)}
    assert {
        "pplus_assistant_turns",
        "pplus_assistant_turn_duration_seconds",
        "pplus_assistant_time_to_first_event_seconds",
        "pplus_assistant_actions",
        "pplus_assistant_breaker_state",
        "pplus_assistant_ai_service_errors",
        "pplus_assistant_daily_limit",
    } <= families


async def test_metrics_are_not_in_the_openapi_document(client: httpx.AsyncClient) -> None:
    paths = (await client.get("/api/v1/openapi.json")).json()["paths"]
    assert not [p for p in paths if "metrics" in p]


async def test_metrics_carry_no_ids_or_text(client_factory: ClientFactory) -> None:
    client = client_factory(metrics_token="m")
    cid = await new_conversation(client)
    install(client, _reply_text("סודי-12345"))
    await send(client, cid, "הודעה פרטית של לקוח")
    body = (await client.get("/metrics", headers={"Authorization": "Bearer m"})).text
    assert cid not in body
    assert "סודי" not in body
    assert "פרטית" not in body


def _reply_text(text: str):  # type: ignore[no-untyped-def]
    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield done(req, text)

    return script


# ---- turns, latency, first event ---------------------------------------------------------------


async def test_a_done_turn_is_counted_and_timed(client: httpx.AsyncClient) -> None:
    turns = sample("pplus_assistant_turns_total", outcome="done")
    durations = sample("pplus_assistant_turn_duration_seconds_count")
    first = sample("pplus_assistant_time_to_first_event_seconds_count")
    cid = await new_conversation(client)
    install(client, _reply_text("תשובה"))
    assert names(await send(client, cid))[-1] == "done"
    assert sample("pplus_assistant_turns_total", outcome="done") == turns + 1
    assert sample("pplus_assistant_turn_duration_seconds_count") == durations + 1
    assert sample("pplus_assistant_time_to_first_event_seconds_count") == first + 1


async def test_ai_service_errors_are_counted_by_code(client: httpx.AsyncClient) -> None:
    errors = sample("pplus_assistant_ai_service_errors_total", code="assistant.model_unavailable")
    turns = sample("pplus_assistant_turns_total", outcome="assistant.model_unavailable")
    cid = await new_conversation(client)

    async def script(_req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield ErrorEvent(code="assistant.model_unavailable", meta=META)

    install(client, script)
    assert_stream_error(sse(await send(client, cid)), "assistant.model_unavailable")
    code = "assistant.model_unavailable"
    assert sample("pplus_assistant_ai_service_errors_total", code=code) == errors + 1
    assert sample("pplus_assistant_turns_total", outcome=code) == turns + 1


async def test_an_unreachable_ai_service_is_counted_as_interrupted(
    client: httpx.AsyncClient,
) -> None:
    before = sample("pplus_assistant_ai_service_errors_total", code="interrupted_error")
    cid = await new_conversation(client)

    install(client, raising(httpx.ConnectError("refused")))
    assert_stream_error(sse(await send(client, cid)), "assistant.unavailable")
    assert sample("pplus_assistant_ai_service_errors_total", code="interrupted_error") == before + 1


async def test_the_daily_limit_is_counted(client_factory: ClientFactory) -> None:
    before = sample("pplus_assistant_daily_limit_total")
    client = client_factory(assistant_max_turns_per_day=1)
    cid = await new_conversation(client)
    install(client, _reply_text("x"))
    assert names(await send(client, cid))[-1] == "done"
    assert (await send(client, cid)).status_code == 429
    assert sample("pplus_assistant_daily_limit_total") == before + 1


async def test_the_breaker_state_is_exposed(client_factory: ClientFactory) -> None:
    client = client_factory(metrics_token="m")
    headers = {"Authorization": "Bearer m"}

    async def gauge() -> float:
        body = (await client.get("/metrics", headers=headers)).text
        (value,) = [
            line.split()[-1]
            for line in body.splitlines()
            if line.startswith("pplus_assistant_breaker_state ")
        ]
        return float(value)

    assert await gauge() == 0
    breaker = app_of(client).state.ai_client.breaker
    for _ in range(5):
        breaker.record_failure()
    assert await gauge() == 2


# ---- actions -----------------------------------------------------------------------------------


@pytest.fixture
def _frozen(frozen_clock: datetime) -> None:
    """The lease arithmetic of these tests needs the frozen clock."""


@pytest.mark.usefixtures("_frozen")
async def test_action_metrics_follow_proposal_and_decision(client: httpx.AsyncClient) -> None:
    proposed = sample("pplus_assistant_actions_total", status="proposed")
    approved = sample("pplus_assistant_actions_total", status="approved")
    rejected = sample("pplus_assistant_actions_total", status="rejected")
    cid = await new_conversation(client)
    install(client, proposing("c1", "c2", "c3"))
    assert names(await send(client, cid, "הצע"))[-1] == "approval_required"
    assert sample("pplus_assistant_actions_total", status="proposed") == proposed + 3
    assert names(await decide(client, cid, 1, {"c1": True, "c2": False, "c3": False}))[-1] == "done"
    assert sample("pplus_assistant_actions_total", status="approved") == approved + 1
    assert sample("pplus_assistant_actions_total", status="rejected") == rejected + 2


@pytest.mark.usefixtures("_frozen")
async def test_an_approved_write_that_lapses_is_counted_unknown(client: httpx.AsyncClient) -> None:
    unknown = sample("pplus_assistant_actions_total", status="unknown")
    cid = await new_conversation(client)
    fake = install(client, proposing("c1"))
    assert names(await send(client, cid, "הצע"))[-1] == "approval_required"
    fake.resume_script = resume_raising(httpx.ReadTimeout("slow"))
    sse(await decide(client, cid, 1, {"c1": True}))
    set_clock(lambda: LEASE_LAPSED)
    assert names(await send(client, cid, "עוד"))[-1] == "done"
    assert sample("pplus_assistant_actions_total", status="unknown") == unknown + 1


@pytest.mark.usefixtures("_frozen")
async def test_a_failed_write_is_counted_failed(client: httpx.AsyncClient) -> None:
    failed = sample("pplus_assistant_actions_total", status="failed")
    cid = await new_conversation(client)

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield approval(req, ("adjust_stock", "c1"))

    fake = install(client, script)
    assert names(await send(client, cid, "הצע"))[-1] == "approval_required"

    async def resume(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        yield resume_done(req, ok={"c1": False})

    fake.resume_script = resume
    assert names(await decide(client, cid, 1, {"c1": True}))[-1] == "done"
    assert sample("pplus_assistant_actions_total", status="failed") == failed + 1


# ---- model digest and the busy error ----------------------------------------------------------


async def test_prompt_version_model_and_digest_are_recorded_per_call(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    meta = CallMeta(
        agent="assistant",
        prompt_version="assistant.v2",
        model="qwen3:14b",
        input_tokens=1,
        output_tokens=2,
        latency_ms=3,
        model_digest="ab12cd34ef56",
    )

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield Queued(position=1)
        event = done(req)
        yield Done(
            new_messages=event.new_messages,
            text=event.text,
            invalidates=[],
            results=[],
            meta=meta,
        )

    install(client, script)
    assert names(await send(client, cid))[-1] == "done"
    (row,) = await fetch(migrator_engine, "SELECT prompt_version, model, model_digest FROM ai_call")
    assert (row["prompt_version"], row["model"], row["model_digest"]) == (
        "assistant.v2",
        "qwen3:14b",
        "ab12cd34ef56",
    )


async def test_a_busy_ai_service_fails_the_turn_with_assistant_busy(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)

    async def script(_req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield Queued(position=1)
        yield ErrorEvent(code="assistant.busy", meta=META)

    install(client, script)
    events = sse(await send(client, cid))
    assert [e["event"] for e in events] == ["queued", "error"]
    assert_stream_error(events, "assistant.busy")
    (row,) = await fetch(migrator_engine, "SELECT outcome, error_code FROM ai_call")
    assert (row["outcome"], row["error_code"]) == ("error", "assistant.busy")


@pytest.mark.usefixtures("_frozen")
async def test_a_busy_refusal_of_a_decision_gives_the_cards_back(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    fake = install(client, proposing("c1", "c2"))
    assert names(await send(client, cid, "הצע"))[-1] == "approval_required"

    async def busy(_req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        yield ErrorEvent(code="assistant.busy", meta=META, started=False)

    fake.resume_script = busy
    assert_stream_error(
        sse(await decide(client, cid, 1, {"c1": True, "c2": False})), "assistant.busy"
    )
    rows = await fetch(
        migrator_engine,
        "SELECT status, decision, executing_until FROM assistant_pending_action",
    )
    assert {(r["status"], r["decision"], r["executing_until"]) for r in rows} == {
        ("pending", None, None)
    }  # nothing ran: not left leased (and later "unknown")
    fake.resume_script = None
    assert names(await decide(client, cid, 1, {"c1": True, "c2": False}))[-1] == "done"


@pytest.mark.usefixtures("_frozen")
async def test_a_refusal_that_says_started_keeps_the_cards_leased(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    """Only `started=false` releases the cards: any other error may have run a write."""
    cid = await new_conversation(client)
    fake = install(client, proposing("c1"))
    assert names(await send(client, cid, "הצע"))[-1] == "approval_required"

    async def unavailable(_req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        yield ErrorEvent(code="assistant.model_unavailable", meta=META)  # started

    fake.resume_script = unavailable
    sse(await decide(client, cid, 1, {"c1": True}))
    (row,) = await fetch(migrator_engine, "SELECT status FROM assistant_pending_action")
    assert row["status"] != "pending"


@pytest.mark.usefixtures("_frozen")
async def test_no_endpoint_refusal_also_releases_the_cards(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    fake = install(client, proposing("c1"))
    assert names(await send(client, cid, "הצע"))[-1] == "approval_required"

    async def none_up(_req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        yield ErrorEvent(code="assistant.model_unavailable", meta=META, started=False)

    fake.resume_script = none_up
    assert_stream_error(
        sse(await decide(client, cid, 1, {"c1": True})), "assistant.model_unavailable"
    )
    (row,) = await fetch(migrator_engine, "SELECT status, decision FROM assistant_pending_action")
    assert (row["status"], row["decision"]) == ("pending", None)


async def test_metrics_token_needs_the_bearer_scheme(client_factory: ClientFactory) -> None:
    client = client_factory(metrics_token="m3")
    bare = await client.get("/metrics", headers={"Authorization": "m3"})
    assert bare.status_code == 401
    assert bare.headers["www-authenticate"] == "Bearer"
    assert (await client.get("/metrics", headers={"Authorization": "bearer m3"})).status_code == 200

"""Turns under admission control: queued events, busy, endpoint routing, metrics."""

from __future__ import annotations

import asyncio

from pydantic_ai.exceptions import ModelAPIError, ModelHTTPError
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart
from pydantic_ai.models.function import AgentInfo, FunctionModel

from app import metrics
from app.admission import Admission, ModelEndpoint
from app.runner import Services, run_turn
from app.schemas import Done, ErrorEvent, Queued
from app.scripted_model import function_model
from tests.stubs import build_server, make_services, make_settings, mcp_transport, scripted
from tests.test_runner import chat, collect_all


def sample(name: str, **labels: str) -> float:
    return metrics.REGISTRY.get_sample_value(name, labels) or 0.0


def gated(gate: asyncio.Event, answer: str = "ok") -> FunctionModel:
    """A model that answers only once `gate` is set (it holds its slot until then)."""

    async def fn(_m: list[ModelMessage], _i: AgentInfo) -> ModelResponse:
        await gate.wait()
        return ModelResponse(parts=[TextPart(answer)])

    return function_model(fn)


async def test_second_turn_waits_with_queued_events_then_runs() -> None:
    server, _ = build_server()
    gate = asyncio.Event()
    model = gated(gate)
    adm = Admission([ModelEndpoint("ep0", model, slots=1)], queue_max=3, max_wait=5)
    async with mcp_transport(server) as t:
        services = make_services(t, model, admission=adm)
        first = asyncio.create_task(collect_all(run_turn(chat("a"), services)))
        await asyncio.sleep(0.05)
        second = asyncio.create_task(collect_all(run_turn(chat("b"), services)))
        third = asyncio.create_task(collect_all(run_turn(chat("c"), services)))
        await asyncio.sleep(0.05)
        gate.set()
        events = [await first, await second, await third]
    assert [e.type for e in events[0]][-1] == "done"
    assert [e for e in events[0] if isinstance(e, Queued)] == []
    assert [e.position for e in events[1] if isinstance(e, Queued)] == [1]
    assert [e.position for e in events[2] if isinstance(e, Queued)] == [2, 1]
    assert all(isinstance(e[-1], Done) for e in events)


async def test_full_queue_is_an_assistant_busy_error_event() -> None:
    server, _ = build_server()
    gate = asyncio.Event()
    model = gated(gate)
    adm = Admission([ModelEndpoint("ep0", model)], queue_max=0)
    before = sample("pplus_ai_turns_total", outcome="assistant.busy")
    async with mcp_transport(server) as t:
        services = make_services(t, model, admission=adm)
        first = asyncio.create_task(collect_all(run_turn(chat("a"), services)))
        await asyncio.sleep(0.05)
        events = await collect_all(run_turn(chat("b"), services))
        gate.set()
        await first
    assert len(events) == 1
    assert isinstance(events[0], ErrorEvent)
    assert events[0].code == "assistant.busy"
    assert sample("pplus_ai_turns_total", outcome="assistant.busy") == before + 1


async def test_wait_exceeded_is_busy_and_the_running_turn_is_unaffected() -> None:
    server, _ = build_server()
    gate = asyncio.Event()
    model = gated(gate)
    adm = Admission([ModelEndpoint("ep0", model)], queue_max=2, max_wait=0.05)
    async with mcp_transport(server) as t:
        services = make_services(t, model, admission=adm)
        first = asyncio.create_task(collect_all(run_turn(chat("a"), services)))
        await asyncio.sleep(0.02)
        events = await collect_all(run_turn(chat("b"), services))
        gate.set()
        done = await first
    assert [e.type for e in events] == ["queued", "error"]
    assert isinstance(events[-1], ErrorEvent) and events[-1].code == "assistant.busy"
    assert isinstance(done[-1], Done)


async def test_turn_runs_on_the_endpoint_it_was_admitted_to_and_reports_its_digest() -> None:
    server, _ = build_server()
    a = ModelEndpoint("ep0", scripted("from a"))
    b = ModelEndpoint("ep1", scripted("from b"), digest="ab12cd34ef56")
    a.unhealthy_until = float("inf")
    adm = Admission([a, b])
    async with mcp_transport(server) as t:
        services = make_services(t, scripted("unused"), admission=adm)
        events = await collect_all(run_turn(chat(), services))
    done = events[-1]
    assert isinstance(done, Done)
    assert done.text == "from b"
    assert done.meta.model_digest == "ab12cd34ef56"


async def test_a_model_failure_takes_the_endpoint_out_and_the_next_turn_uses_the_other() -> None:
    server, _ = build_server()

    def broken(_m: list[ModelMessage], _i: AgentInfo) -> ModelResponse:
        raise ModelAPIError("down", "m")

    a = ModelEndpoint("ep0", function_model(broken))
    b = ModelEndpoint("ep1", scripted("from b"))
    adm = Admission([a, b])
    async with mcp_transport(server) as t:
        services = make_services(t, scripted("unused"), admission=adm)
        first = await collect_all(run_turn(chat(), services))
        second = await collect_all(run_turn(chat(), services))
    assert isinstance(first[-1], ErrorEvent)
    assert first[-1].code == "assistant.model_unavailable"
    assert not adm.is_usable(a)
    assert isinstance(second[-1], Done) and second[-1].text == "from b"


async def test_the_slot_is_released_when_the_turn_fails() -> None:
    server, _ = build_server()

    def broken(_m: list[ModelMessage], _i: AgentInfo) -> ModelResponse:
        raise ModelAPIError("down", "m")

    ep = ModelEndpoint("ep0", function_model(broken))
    adm = Admission([ep])
    async with mcp_transport(server) as t:
        await collect_all(run_turn(chat(), make_services(t, scripted("x"), admission=adm)))
    assert ep.in_flight == 0


async def test_default_services_serve_one_turn_at_a_time() -> None:
    server, _ = build_server()
    async with mcp_transport(server) as t:
        services = make_services(t, scripted("x"), make_settings(model_slots_per_endpoint=2))
    assert isinstance(services, Services)
    assert services.admission.endpoints[0].slots == 2


async def test_turn_model_tool_and_token_metrics() -> None:
    server, _ = build_server()
    calls = sample("pplus_ai_tool_calls_total", tool="search_items", result="ok")
    model_calls = sample("pplus_ai_model_call_seconds_count", endpoint="ep0")
    done_before = sample("pplus_ai_turns_total", outcome="done")
    tokens_before = sample("pplus_ai_tokens_total", direction="in")
    async with mcp_transport(server) as t:
        services = make_services(t, scripted([("search_items", {"query": "q"})], "מצאתי"))
        await collect_all(run_turn(chat(), services))
    assert sample("pplus_ai_tool_calls_total", tool="search_items", result="ok") == calls + 1
    assert sample("pplus_ai_model_call_seconds_count", endpoint="ep0") == model_calls + 2
    assert sample("pplus_ai_turns_total", outcome="done") == done_before + 1
    assert sample("pplus_ai_tokens_total", direction="in") > tokens_before
    assert sample("pplus_ai_slots_in_use", endpoint="ep0") == 0


def _failing(exc: Exception) -> ModelEndpoint:
    def broken(_m: list[ModelMessage], _i: AgentInfo) -> ModelResponse:
        raise exc

    return ModelEndpoint("ep0", function_model(broken))


async def _two_endpoint_turn(exc: Exception) -> Admission:
    server, _ = build_server()
    a = _failing(exc)
    b = ModelEndpoint("ep1", scripted("from b"))
    adm = Admission([a, b])
    async with mcp_transport(server) as t:
        services = make_services(t, scripted("x"), admission=adm)
        await collect_all(run_turn(chat(), services))
    return adm


async def test_a_400_from_the_model_server_does_not_take_the_endpoint_away() -> None:
    adm = await _two_endpoint_turn(ModelHTTPError(400, "m", "context too long"))
    assert adm.is_usable(adm.endpoints[0])


async def test_a_5xx_or_a_connection_error_cools_the_endpoint_down() -> None:
    adm = await _two_endpoint_turn(ModelHTTPError(503, "m", "busy"))
    assert not adm.is_usable(adm.endpoints[0])
    adm = await _two_endpoint_turn(ModelAPIError("m", "connection refused"))
    assert not adm.is_usable(adm.endpoints[0])


async def test_admission_refusals_say_nothing_started_and_other_errors_say_started() -> None:
    server, _ = build_server()
    gate = asyncio.Event()
    model = gated(gate)
    adm = Admission([ModelEndpoint("ep0", model)], queue_max=0)
    async with mcp_transport(server) as t:
        services = make_services(t, model, admission=adm)
        first = asyncio.create_task(collect_all(run_turn(chat("a"), services)))
        await asyncio.sleep(0.05)
        (busy,) = await collect_all(run_turn(chat("b"), services))
        gate.set()
        await first
        failing = make_services(t, function_model(_raise_model_error))
        (failed,) = await collect_all(run_turn(chat("c"), failing))
    assert isinstance(busy, ErrorEvent) and busy.started is False
    assert isinstance(failed, ErrorEvent) and failed.started is True


def _raise_model_error(_m: list[ModelMessage], _i: AgentInfo) -> ModelResponse:
    raise ModelAPIError("m", "down")

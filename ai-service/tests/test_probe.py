"""Endpoint health and the model-digest pin (`/api/tags`), plus /health and /metrics."""

from __future__ import annotations

from typing import Any

import httpx2

from app import metrics
from app.admission import Admission, ModelEndpoint
from app.endpoint_health import Prober, find_digest, tag_name
from app.main import create_app
from app.settings import Settings
from tests.endpoint_stubs import PIN, TAGS_DIGEST, ollama_transport
from tests.stubs import build_server, make_settings, mcp_transport, preview_transport, scripted
from tests.test_endpoints import client, parse_sse

HEADERS = {"X-Service-Secret": "s3cret"}


def sample(name: str, **labels: str) -> float:
    return metrics.REGISTRY.get_sample_value(name, labels) or 0.0


def prober(
    urls: dict[str, httpx2.Response | Exception], pin: str = "", model: str = "qwen3:14b"
) -> tuple[Prober, Admission]:
    eps = [ModelEndpoint(f"ep{i}", scripted("x"), url=u) for i, u in enumerate(urls)]
    adm = Admission(eps, pinned=bool(pin))
    transport = httpx2.MockTransport(
        lambda request: _answer(urls, f"{request.url.scheme}://{request.url.netloc.decode()}")
    )
    client_ = httpx2.AsyncClient(transport=transport)
    return Prober(adm, client_, model=model, pin=pin, interval=15), adm


def _answer(urls: dict[str, httpx2.Response | Exception], base: str) -> httpx2.Response:
    answer = urls[base]
    if isinstance(answer, Exception):
        raise answer
    return answer


def tags(*models: tuple[str, str]) -> httpx2.Response:
    return httpx2.Response(
        200, json={"models": [{"name": n, "model": n, "digest": d} for n, d in models]}
    )


def test_tag_name_and_find_digest() -> None:
    assert tag_name("qwen3") == "qwen3:latest"
    assert tag_name("qwen3:14b") == "qwen3:14b"
    body = {"models": [{"name": "qwen3:14b", "digest": "sha256:ABC"}]}
    assert find_digest(body, "qwen3:14b") == "abc"
    assert find_digest(body, "other:1b") is None
    assert find_digest({}, "qwen3:14b") is None


async def test_a_reachable_endpoint_with_the_model_is_up() -> None:
    p, adm = prober({"http://a:1": tags(("qwen3:14b", "aa" * 32))})
    await p.probe_all()
    ep = adm.endpoints[0]
    assert adm.is_usable(ep)
    assert ep.digest == "aa" * 6
    assert ep.digest_ok is None  # no pin


async def test_an_unreachable_endpoint_is_down_the_others_still_serve() -> None:
    p, adm = prober(
        {
            "http://a:1": httpx2.ConnectError("refused"),
            "http://b:2": tags(("qwen3:14b", "bb" * 32)),
        }
    )
    await p.probe_all()
    a, b = adm.endpoints
    assert not adm.is_usable(a) and a.detail == "unreachable"
    assert adm.is_usable(b)
    assert sample("pplus_ai_model_endpoint_up", endpoint="ep0") == 0
    async with adm.slot() as lease:
        assert lease.endpoint is b


async def test_a_missing_model_makes_the_endpoint_unusable() -> None:
    p, adm = prober({"http://a:1": tags(("other:1b", "cc" * 32))})
    await p.probe_all()
    assert not adm.is_usable(adm.endpoints[0])
    assert adm.endpoints[0].detail == "model not found"


async def test_5xx_from_tags_is_down() -> None:
    p, adm = prober({"http://a:1": httpx2.Response(500)})
    await p.probe_all()
    assert not adm.is_usable(adm.endpoints[0])


async def test_matching_pin_is_ok_with_prefix_and_sha_prefix() -> None:
    p, adm = prober(
        {"http://a:1": tags(("qwen3:14b", "ab12cd34ef56" + "0" * 52))}, pin="ab12cd34ef56"
    )
    await p.probe_all()
    assert adm.endpoints[0].digest_ok is True
    assert sample("pplus_ai_model_digest_mismatch", endpoint="ep0") == 0


async def test_pin_mismatch_marks_the_endpoint_and_the_metric() -> None:
    p, adm = prober({"http://a:1": tags(("qwen3:14b", "ff" * 32))}, pin="ab12cd34ef56")
    await p.probe_all()
    ep = adm.endpoints[0]
    assert ep.digest_ok is False
    assert not adm.is_usable(ep)
    assert sample("pplus_ai_model_digest_mismatch", endpoint="ep0") == 1


async def test_pin_recovers_after_the_model_is_restored() -> None:
    answers: list[httpx2.Response] = [
        tags(("qwen3:14b", "ff" * 32)),
        tags(("qwen3:14b", "ab12cd34ef56" + "0" * 52)),
    ]
    eps = [ModelEndpoint("ep0", scripted("x"), url="http://a:1")]
    adm = Admission(eps, pinned=True)
    http_client = httpx2.AsyncClient(transport=httpx2.MockTransport(lambda _r: answers.pop(0)))
    p = Prober(adm, http_client, model="qwen3:14b", pin="ab12cd34ef56", interval=15)
    await p.probe_all()
    first = eps[0].digest_ok
    await p.probe_all()
    assert (first, eps[0].digest_ok) == (False, True)
    assert adm.is_usable(eps[0])


# ---- through the app: startup probe, /health, refusing chat ------------------------------------


def real_settings(**kw: Any) -> Settings:
    return make_settings(
        ai_mode="real", chat_model="qwen3:14b", ollama_url="http://ollama:11434", **kw
    )


async def test_health_is_degraded_and_chat_refused_on_digest_mismatch() -> None:
    server, _ = build_server()
    s = real_settings(model_digest=PIN)
    async with mcp_transport(server) as t:
        app = create_app(
            s,
            mcp_transport=t,
            preview_transport=preview_transport(),
            ollama_transport=ollama_transport("f" * 64),
        )
        async with client(app) as c:
            health = (await c.get("/health")).json()
            assert health["status"] == "degraded"
            assert health["model_digest_pinned"] is True
            assert health["endpoints"][0]["reason"] == "digest mismatch"
            r = await c.post(
                "/v1/chat",
                json={"history": [], "message": "hi", "token": "t"},
                headers=HEADERS,
            )
    events = parse_sse(r.text)
    assert [e for e, _ in events] == ["error"]
    assert events[0][1]["code"] == "assistant.model_mismatch"


async def test_health_ok_with_a_matching_pin_and_the_digest_is_reported() -> None:
    server, _ = build_server()
    s = real_settings(model_digest=PIN)
    async with mcp_transport(server) as t:
        app = create_app(
            s,
            mcp_transport=t,
            preview_transport=preview_transport(),
            ollama_transport=ollama_transport(TAGS_DIGEST),
        )
        async with client(app) as c:
            health = (await c.get("/health")).json()
    assert health["status"] == "ok"
    assert health["endpoints"][0]["digest"] == TAGS_DIGEST[:12]
    assert health["endpoints"][0]["digest_ok"] is True


async def test_empty_pin_never_refuses() -> None:
    server, _ = build_server()
    async with mcp_transport(server) as t:
        app = create_app(
            real_settings(),
            mcp_transport=t,
            preview_transport=preview_transport(),
            ollama_transport=ollama_transport("f" * 64),
        )
        async with client(app) as c:
            health = (await c.get("/health")).json()
    assert health["status"] == "ok"
    assert health["model_digest_pinned"] is False


async def test_model_server_down_at_startup_is_degraded_and_chat_is_model_unavailable() -> None:
    server, _ = build_server()
    async with mcp_transport(server) as t:
        app = create_app(
            real_settings(),
            mcp_transport=t,
            preview_transport=preview_transport(),
            ollama_transport=ollama_transport(None),
        )
        async with client(app) as c:
            assert (await c.get("/health")).json()["status"] == "degraded"
            r = await c.post(
                "/v1/chat", json={"history": [], "message": "hi", "token": "t"}, headers=HEADERS
            )
    assert parse_sse(r.text)[-1][1]["code"] == "assistant.model_unavailable"


# ---- /metrics ------------------------------------------------------------------------------------


async def test_metrics_are_disabled_without_a_token() -> None:
    app = create_app(make_settings(), model=scripted("x"))
    async with client(app) as c:
        assert (await c.get("/metrics")).status_code == 404


async def test_metrics_require_the_bearer_token() -> None:
    app = create_app(make_settings(metrics_token="m3trics"), model=scripted("x"))
    async with client(app) as c:
        assert (await c.get("/metrics")).status_code == 401
        assert (
            await c.get("/metrics", headers={"Authorization": "Bearer nope"})
        ).status_code == 401
        ok = await c.get("/metrics", headers={"Authorization": "Bearer m3trics"})
    assert ok.status_code == 200
    assert "pplus_ai_queue_depth" in ok.text
    assert "pplus_ai_slots" in ok.text


async def test_metrics_are_not_in_the_openapi_document() -> None:
    app = create_app(make_settings(metrics_token="m"), model=scripted("x"))
    assert "/metrics" not in app.openapi()["paths"]


async def test_metrics_token_must_use_the_bearer_scheme() -> None:
    app = create_app(make_settings(metrics_token="m3trics"), model=scripted("x"))
    async with client(app) as c:
        bare = await c.get("/metrics", headers={"Authorization": "m3trics"})
        assert bare.status_code == 401
        assert bare.headers["www-authenticate"] == "Bearer"
        lower = await c.get("/metrics", headers={"Authorization": "bearer m3trics"})
        assert lower.status_code == 200

"""The privacy guard: remote model endpoints are refused unless allowed on purpose."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.privacy import RemoteModelError, check_model_endpoints, is_local_host, remote_endpoints
from tests.stubs import make_settings


@pytest.mark.parametrize(
    "host",
    [
        "localhost",
        "127.0.0.1",
        "::1",
        "10.1.2.3",
        "172.16.0.9",
        "192.168.1.50",
        "169.254.1.1",
        "fd00::1",
        "host.docker.internal",
        "ollama",  # a compose service name
        "gpu-box.localhost",
        "ollama.internal",
    ],
)
def test_local_hosts_are_allowed(host: str) -> None:
    assert is_local_host(host)


@pytest.mark.parametrize(
    "host",
    [
        "134744072",  # 8.8.8.8 as an integer
        "0x8080808",  # ... as hex
        "0100.0.0.1",  # octal-looking and public once parsed? (64.0.0.1)
        "8.8.2056",  # short form
        "2002:808:808::1",  # 6to4 of 8.8.8.8
        "2001:0:4136:e378:8000:63bf:f7f7:f7f7",  # teredo
        "64:ff9b::808:808",  # nat64 of 8.8.8.8
        "::ffff:8.8.8.8",
        "100.101.102.103",  # shared address space: not on the allow-list
        "gpu.lan",
        "gpu-box.local",
        "123",
        "ollama.",
    ],
)
def test_bypass_forms_are_remote(host: str) -> None:
    assert not is_local_host(host)


@pytest.mark.parametrize(
    "host", ["0x7f000001", "2130706433", "::ffff:127.0.0.1", "10.1", "fe80::1"]
)
def test_local_numeric_forms_are_local(host: str) -> None:
    assert is_local_host(host)


@pytest.mark.parametrize(
    "host", ["8.8.8.8", "93.184.216.34", "2606:4700::1111", "api.openai.com", "ollama.example.com"]
)
def test_public_hosts_are_remote(host: str) -> None:
    assert not is_local_host(host)


def test_remote_endpoints_lists_only_the_remote_ones() -> None:
    urls = ["http://localhost:11434", "https://llm.example.com", "http://10.0.0.2:11434"]
    assert remote_endpoints(urls) == ["https://llm.example.com"]


def test_non_http_url_is_refused() -> None:
    with pytest.raises(RemoteModelError):
        remote_endpoints(["ftp://localhost"])
    with pytest.raises(RemoteModelError):
        remote_endpoints(["not a url"])


def test_check_raises_for_remote_without_the_flag() -> None:
    with pytest.raises(RemoteModelError, match="ALLOW_REMOTE_MODEL"):
        check_model_endpoints(["http://llm.example.com"], allow_remote=False)


def test_check_allows_remote_with_the_flag_and_warns(
    capsys: pytest.CaptureFixture[str],
) -> None:
    check_model_endpoints(["http://llm.example.com"], allow_remote=True)
    assert "remote_model_allowed" in capsys.readouterr().out


def test_settings_refuse_to_start_with_a_remote_url() -> None:
    with pytest.raises(ValidationError, match="ALLOW_REMOTE_MODEL"):
        make_settings(ollama_url="http://llm.example.com:11434")


def test_settings_refuse_any_remote_url_in_the_list() -> None:
    with pytest.raises(ValidationError, match=r"llm\.example\.com"):
        make_settings(ollama_base_urls="http://localhost:11434, http://llm.example.com")


def test_settings_start_with_the_explicit_flag() -> None:
    s = make_settings(ollama_url="http://llm.example.com:11434", allow_remote_model=True)
    assert s.allow_remote_model is True


def test_default_compose_endpoint_is_accepted() -> None:
    assert make_settings().model_endpoint_urls == ["http://host.docker.internal:11434"]


def test_base_urls_win_over_ollama_url_and_are_cleaned() -> None:
    s = make_settings(ollama_base_urls=" http://a:1/ ,http://b:2,http://a:1 ,, ")
    assert s.model_endpoint_urls == ["http://a:1", "http://b:2"]

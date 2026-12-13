"""Privacy guard: model endpoints must stay on this machine or the private network.

Personal data goes into the prompt, so the service refuses to start when a model endpoint is not
loopback, a private/link-local address or a compose-internal name, unless `ALLOW_REMOTE_MODEL=true`
is set on purpose. Names are judged lexically: the guard makes no DNS lookup or network call.
"""

from __future__ import annotations

import ipaddress
from typing import Final
from urllib.parse import urlsplit

import structlog

log = structlog.get_logger()

# Tailscale / carrier-grade NAT range: a private overlay network, not the public internet.
_SHARED_NET: Final = ipaddress.ip_network("100.64.0.0/10")
_LOCAL_NAMES: Final = frozenset(
    {"localhost", "host.docker.internal", "host.containers.internal", "gateway.docker.internal"}
)
_LOCAL_SUFFIXES: Final = (".localhost", ".internal", ".local", ".lan", ".home.arpa", ".test")


class RemoteModelError(ValueError):
    """A model endpoint is outside the local/private network and was not explicitly allowed."""


def _host_of(url: str) -> str:
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        msg = f"model endpoint {url!r} is not an http(s) URL with a host"
        raise RemoteModelError(msg)
    return parts.hostname.lower()


def is_local_host(host: str) -> bool:
    """True for loopback, private and link-local IPs and for local / compose-internal names."""
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        if host in _LOCAL_NAMES or host.endswith(_LOCAL_SUFFIXES):
            return True
        return "." not in host  # a bare service name, e.g. `ollama` inside the compose network
    return ip.is_loopback or ip.is_private or ip.is_link_local or ip in _SHARED_NET


def remote_endpoints(urls: list[str]) -> list[str]:
    """The endpoints of `urls` that are outside the local/private network."""
    return [u for u in urls if not is_local_host(_host_of(u))]


def check_model_endpoints(urls: list[str], *, allow_remote: bool) -> None:
    """Raise `RemoteModelError` for a remote endpoint unless allowed; then warn loudly."""
    remote = remote_endpoints(urls)
    if not remote:
        return
    hosts = ", ".join(sorted({_host_of(u) for u in remote}))
    if not allow_remote:
        msg = (
            f"model endpoint(s) outside the local/private network: {hosts}. Personal data would "
            "leave this network. Use a loopback, private or compose-internal address, or set "
            "ALLOW_REMOTE_MODEL=true if this is intended."
        )
        raise RemoteModelError(msg)
    log.warning(
        "remote_model_allowed",
        hosts=hosts,
        detail="ALLOW_REMOTE_MODEL=true: prompts with personal data leave the private network",
    )

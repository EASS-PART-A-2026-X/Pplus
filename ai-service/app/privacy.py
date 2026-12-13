"""Privacy guard: model endpoints must stay on this machine or the private network.

Personal data goes into the prompt, so the service refuses to start when a model endpoint is not
loopback, a private/link-local address or a compose-internal name, unless `ALLOW_REMOTE_MODEL=true`
is set on purpose. Names are judged lexically: the guard makes no DNS lookup or network call.
"""

from __future__ import annotations

import ipaddress
import re
import socket
from typing import Final
from urllib.parse import urlsplit

import structlog

log = structlog.get_logger()

_LOCAL_NETWORKS: Final = tuple(
    ipaddress.ip_network(n)
    for n in (
        "127.0.0.0/8",
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "169.254.0.0/16",
        "::1/128",
        "fc00::/7",
        "fe80::/10",
    )
)
# IPv6 forms that carry an IPv4 address to anywhere (`is_private` is wrong for some of them).
_TUNNEL_NETWORKS: Final = tuple(
    ipaddress.ip_network(n) for n in ("2002::/16", "2001::/32", "64:ff9b::/96", "64:ff9b:1::/48")
)
_LOCAL_NAMES: Final = frozenset(
    {"localhost", "host.docker.internal", "host.containers.internal", "gateway.docker.internal"}
)
_LOCAL_SUFFIXES: Final = (".localhost", ".internal")
_SERVICE_NAME: Final = re.compile(r"[a-z][a-z0-9-]*")


class RemoteModelError(ValueError):
    """A model endpoint is outside the local/private network and was not explicitly allowed."""


def _host_of(url: str) -> str:
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        msg = f"model endpoint {url!r} is not an http(s) URL with a host"
        raise RemoteModelError(msg)
    return parts.hostname.lower()


def _address_of(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    """The IP a host string denotes, including the integer, hex, octal and short IPv4 forms.

    `134744072`, `0x8080808` and `010.1.1.1` are valid IPv4 hosts to the resolver (`inet_aton`);
    judging them as names would let 8.8.8.8 pass as a "service name". No DNS lookup is made.
    """
    try:
        return ipaddress.ip_address(host)
    except ValueError:
        pass
    try:
        return ipaddress.IPv4Address(socket.inet_aton(host))
    except OSError:
        return None


def is_local_host(host: str) -> bool:
    """True for loopback, RFC 1918, link-local and ULA addresses and for local names.

    Local names are the Docker host aliases, `*.localhost`, `*.internal` and a single label that
    starts with a letter (a compose service such as `ollama`). Everything else is remote.
    """
    ip = _address_of(host)
    if ip is None:
        if host in _LOCAL_NAMES or host.endswith(_LOCAL_SUFFIXES):
            return True
        return _SERVICE_NAME.fullmatch(host) is not None
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        elif any(ip in net for net in _TUNNEL_NETWORKS):
            return False
    return any(ip in net for net in _LOCAL_NETWORKS if net.version == ip.version)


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

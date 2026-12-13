"""Privacy guard for model URLs (the same rule as `ai-service/app/privacy.py`).

Receipt images and prompts hold personal data, so a model endpoint must be loopback, RFC 1918,
link-local, ULA or a local/compose-internal name unless `ALLOW_REMOTE_MODEL=true` says otherwise.
Names are judged lexically; there is no DNS lookup. Integer, hex and octal IPv4 forms are parsed
(the resolver reads them as addresses), and 6to4/Teredo/NAT64 forms are remote.
"""

from __future__ import annotations

import ipaddress
import re
import socket
from typing import Final
from urllib.parse import urlsplit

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
_TUNNEL_NETWORKS: Final = tuple(
    ipaddress.ip_network(n) for n in ("2002::/16", "2001::/32", "64:ff9b::/96", "64:ff9b:1::/48")
)
_LOCAL_NAMES: Final = frozenset(
    {"localhost", "host.docker.internal", "host.containers.internal", "gateway.docker.internal"}
)
_LOCAL_SUFFIXES: Final = (".localhost", ".internal")
_SERVICE_NAME: Final = re.compile(r"[a-z][a-z0-9-]*")


def _address_of(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        return ipaddress.ip_address(host)
    except ValueError:
        pass
    try:
        return ipaddress.IPv4Address(socket.inet_aton(host))
    except OSError:
        return None


def is_local_host(host: str) -> bool:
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


def is_local_url(url: str) -> bool:
    """True for an http(s) URL whose host is local; a malformed URL is not local."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return False
    return is_local_host(parts.hostname.lower())

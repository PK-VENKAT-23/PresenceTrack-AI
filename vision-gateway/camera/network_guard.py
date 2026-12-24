"""SSRF & DNS-Rebinding Network Guard for RTSP and ONVIF Camera Sources (M1 Stage 4).

- Allows private LAN IPs (RFC1918) for workplace CCTV/NVRs.
- Blocks loopback, link-local (169.254.0.0/16), multicast, unspecified, and metadata hosts.
- Resolves DNS and validates every returned IPv4/IPv6 address.
"""

from __future__ import annotations

import ipaddress
import socket
from typing import Callable, List, Optional, Tuple
from urllib.parse import urlparse

ALLOWED_RTSP_PORTS = frozenset({554, 8554})
ALLOWED_ONVIF_PORTS = frozenset({80, 443, *range(8000, 9000)})
BLOCKED_HOSTNAMES = frozenset({"localhost", "metadata.google.internal"})


def validate_ip_address(ip_str: str) -> None:
    ip = ipaddress.ip_address(ip_str)
    if ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified:
        raise ValueError(f"Blocked IP address: {ip_str}")


def resolve_and_validate_host(
    host: str,
    port: int,
    resolver: Optional[Callable[..., List[Tuple]]] = None,
) -> List[str]:
    """Resolve hostname and validate every resolved IPv4/IPv6 address."""
    if not host or not host.strip():
        raise ValueError("Host must not be empty")
    lowered = host.strip().lower()
    if lowered in BLOCKED_HOSTNAMES:
        raise ValueError(f"Blocked hostname: {host}")

    # Literal IP check
    try:
        validate_ip_address(lowered)
        return [lowered]
    except ValueError as exc:
        if "Blocked IP" in str(exc):
            raise

    getaddr = resolver or socket.getaddrinfo
    try:
        infos = getaddr(host, port, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise ValueError(f"DNS resolution failed for {host}: {exc}") from exc

    resolved_ips: List[str] = []
    for info in infos:
        sockaddr = info[4]
        ip_str = sockaddr[0]
        validate_ip_address(ip_str)
        if ip_str not in resolved_ips:
            resolved_ips.append(ip_str)

    if not resolved_ips:
        raise ValueError(f"No valid IP addresses resolved for {host}")
    return resolved_ips


def validate_rtsp_destination(
    url: str,
    resolver: Optional[Callable[..., List[Tuple]]] = None,
) -> List[str]:
    parsed = urlparse(url)
    if parsed.scheme.lower() not in {"rtsp", "rtsps"}:
        raise ValueError(f"Unsupported RTSP scheme: {parsed.scheme!r}")
    if not parsed.hostname:
        raise ValueError("RTSP URL must include a hostname")
    port = parsed.port or 554
    if port not in ALLOWED_RTSP_PORTS and not (1024 <= port <= 65535):
        raise ValueError(f"Disallowed RTSP port: {port}")
    return resolve_and_validate_host(parsed.hostname, port, resolver=resolver)

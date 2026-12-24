"""Unit tests for SSRF & DNS-Rebinding Network Guard (M1 Stage 4)."""

import socket
import pytest

from camera.network_guard import resolve_and_validate_host, validate_rtsp_destination


def test_allows_private_lan_cctv_and_blocks_loopback_metadata():
    assert resolve_and_validate_host("192.168.1.50", 554) == ["192.168.1.50"]
    assert resolve_and_validate_host("10.0.0.25", 554) == ["10.0.0.25"]

    for bad in ("127.0.0.1", "::1", "169.254.169.254", "localhost", "metadata.google.internal"):
        with pytest.raises(ValueError, match="Blocked"):
            resolve_and_validate_host(bad, 554)


def test_dns_rebinding_blocks_if_any_resolved_ip_is_unsafe():
    def fake_resolver(_host, _port, **_kwargs):
        return [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("192.168.1.50", 554)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("169.254.169.254", 554)),
        ]

    with pytest.raises(ValueError, match="Blocked IP"):
        validate_rtsp_destination("rtsp://cam.corp.local:554/stream1", resolver=fake_resolver)

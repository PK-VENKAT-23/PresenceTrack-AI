"""ONVIF Control-Plane Discovery & Stream URI Resolution (P7.3).

ONVIF is strictly control-plane (device info, media profiles, GetStreamUri).
Actual video transport is delegated to RtspCameraAdapter.
"""

from __future__ import annotations

from dataclasses import dataclass
import ipaddress
from typing import Any, Callable, List, Optional
from urllib.parse import urlparse

from camera.rtsp_adapter import (
    RtspCameraAdapter,
    RtspConfig,
    redact_rtsp_url,
    validate_rtsp_url,
)


@dataclass(frozen=True)
class OnvifDeviceInfo:
    host: str
    port: int
    manufacturer: str
    model: str
    serial_number: Optional[str] = None


@dataclass(frozen=True)
class OnvifProfile:
    token: str
    name: str
    encoding: str = "H264"


@dataclass(frozen=True)
class OnvifResolvedStream:
    device: OnvifDeviceInfo
    profile: OnvifProfile
    redacted_rtsp_url: str
    _raw_rtsp_url: str


def validate_onvif_host(host: str) -> None:
    """Block loopback and cloud metadata IPs to mitigate SSRF."""
    if not host or host.strip() == "":
        raise ValueError("ONVIF host must not be empty")
    lowered = host.strip().lower()
    if lowered in {"localhost", "metadata.google.internal"}:
        raise ValueError(f"Blocked ONVIF host: {host}")
    try:
        ip = ipaddress.ip_address(lowered)
        if ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified:
            raise ValueError(f"Blocked ONVIF IP address: {host}")
    except ValueError as exc:
        if "Blocked ONVIF" in str(exc):
            raise
        # Hostname (not an IP literal) is allowed if not in blocklist.


def resolve_onvif_rtsp_stream(
    host: str,
    port: int,
    username: str,
    password: str,
    client_factory: Callable[[str, int, str, str], Any],
    preferred_profile_token: Optional[str] = None,
    timeout_seconds: float = 5.0,
) -> OnvifResolvedStream:
    """Query ONVIF device info, media profiles, and GetStreamUri."""
    validate_onvif_host(host)
    client = client_factory(host, port, username, password)
    if client is None:
        raise RuntimeError("ONVIF service unavailable")

    info_raw = client.get_device_information(timeout=timeout_seconds)
    device = OnvifDeviceInfo(
        host=host,
        port=port,
        manufacturer=str(info_raw.get("Manufacturer", "Unknown")),
        model=str(info_raw.get("Model", "Unknown")),
        serial_number=info_raw.get("SerialNumber"),
    )

    profiles_raw: List[dict] = client.get_profiles(timeout=timeout_seconds)
    if not profiles_raw:
        raise ValueError("No ONVIF media profiles found")

    profiles = [
        OnvifProfile(
            token=str(p["token"]),
            name=str(p.get("name", p["token"])),
            encoding=str(p.get("encoding", "H264")),
        )
        for p in profiles_raw
    ]
    selected = (
        next((p for p in profiles if p.token == preferred_profile_token), None)
        if preferred_profile_token
        else profiles[0]
    )
    if selected is None:
        raise ValueError(f"Preferred ONVIF profile not found: {preferred_profile_token}")

    uri = client.get_stream_uri(selected.token, timeout=timeout_seconds)
    validate_rtsp_url(uri)
    parsed = urlparse(uri)
    if parsed.hostname:
        validate_onvif_host(parsed.hostname)

    return OnvifResolvedStream(
        device=device,
        profile=selected,
        redacted_rtsp_url=redact_rtsp_url(uri),
        _raw_rtsp_url=uri,
    )


def create_rtsp_adapter_from_onvif(
    camera_id: str,
    resolved: OnvifResolvedStream,
    assigned_zone: Optional[str] = None,
    capture_factory: Optional[Callable[[str], Any]] = None,
) -> RtspCameraAdapter:
    """Hand off a resolved ONVIF RTSP URI to RtspCameraAdapter."""
    return RtspCameraAdapter(
        camera_id=camera_id,
        config=RtspConfig(
            rtsp_url=resolved._raw_rtsp_url,
            assigned_zone=assigned_zone,
        ),
        capture_factory=capture_factory,
    )

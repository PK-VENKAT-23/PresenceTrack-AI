"""Unit tests for P7.3 ONVIF Discovery & RTSP Handoff."""

import pytest

from camera.onvif_discovery import (
    create_rtsp_adapter_from_onvif,
    resolve_onvif_rtsp_stream,
    validate_onvif_host,
)
from camera.rtsp_adapter import RtspCameraAdapter


class FakeOnvifClient:
    def __init__(self, profiles=None, stream_uri="rtsp://admin:secret@192.168.1.60:554/stream1", fail_auth=False, timeout=False):
        self._profiles = profiles if profiles is not None else [{"token": "prof_main", "name": "Main"}, {"token": "prof_sub", "name": "Sub"}]
        self._stream_uri = stream_uri
        self._fail_auth = fail_auth
        self._timeout = timeout

    def get_device_information(self, timeout=5.0):
        if self._fail_auth:
            raise PermissionError("ONVIF authentication failed")
        if self._timeout:
            raise TimeoutError("ONVIF request timed out")
        return {"Manufacturer": "Hikvision", "Model": "DS-2CD", "SerialNumber": "SN123"}

    def get_profiles(self, timeout=5.0):
        return self._profiles

    def get_stream_uri(self, token, timeout=5.0):
        return f"{self._stream_uri}?profile={token}"


def test_onvif_resolves_stream_redacts_credentials_and_hands_off_to_rtsp():
    resolved = resolve_onvif_rtsp_stream(
        host="192.168.1.60",
        port=80,
        username="admin",
        password="secret",
        client_factory=lambda *_: FakeOnvifClient(),
        preferred_profile_token="prof_sub",
    )
    assert resolved.device.manufacturer == "Hikvision"
    assert resolved.profile.token == "prof_sub"
    assert "secret" not in resolved.redacted_rtsp_url

    adapter = create_rtsp_adapter_from_onvif(
        "ESP32-CAM-02-SOUTH",
        resolved,
        assigned_zone="CORRIDOR_TRANSIT",
    )
    assert isinstance(adapter, RtspCameraAdapter)
    assert adapter.camera_id == "ESP32-CAM-02-SOUTH"


def test_onvif_blocks_ssrf_hosts():
    for bad in ("127.0.0.1", "169.254.169.254", "localhost"):
        with pytest.raises(ValueError, match="Blocked ONVIF"):
            validate_onvif_host(bad)


def test_onvif_handles_auth_failure_timeout_and_missing_service():
    with pytest.raises(PermissionError):
        resolve_onvif_rtsp_stream("192.168.1.60", 80, "admin", "bad", lambda *_: FakeOnvifClient(fail_auth=True))
    with pytest.raises(TimeoutError):
        resolve_onvif_rtsp_stream("192.168.1.60", 80, "admin", "pass", lambda *_: FakeOnvifClient(timeout=True))
    with pytest.raises(RuntimeError, match="unavailable"):
        resolve_onvif_rtsp_stream("192.168.1.60", 80, "admin", "pass", lambda *_: None)

"""Unit tests for P7.2 RTSP Camera Adapter."""

import time
import pytest

from camera.adapters import CameraSourceAdapter
from camera.rtsp_adapter import RtspCameraAdapter, RtspConfig, redact_rtsp_url, validate_rtsp_url


class FakeCapture:
    def __init__(self, frames, fail_after=None):
        self._frames = list(frames)
        self._fail_after = fail_after
        self._reads = 0
        self.released = False

    def isOpened(self):
        return True

    def read(self):
        self._reads += 1
        if self._fail_after is not None and self._reads > self._fail_after:
            return False, None
        if not self._frames:
            time.sleep(0.01)
            return False, None
        return True, self._frames.pop(0)

    def release(self):
        self.released = True


def test_rtsp_url_validation_and_credential_redaction():
    assert redact_rtsp_url("rtsp://admin:secret123@192.168.1.50:554/stream1") == "rtsp://***:***@192.168.1.50:554/stream1"
    with pytest.raises(ValueError, match="Unsupported RTSP scheme"):
        validate_rtsp_url("http://192.168.1.50/stream")
    with pytest.raises(ValueError, match="hostname"):
        validate_rtsp_url("rtsp:///stream")


def test_rtsp_adapter_decodes_frames_and_cleans_up():
    cap = FakeCapture(["frame-1", "frame-2", "frame-3"])
    adapter = RtspCameraAdapter(
        "ESP32-CAM-01-NORTH",
        RtspConfig(
            rtsp_url="rtsp://user:pass@192.168.1.10:554/cam1",
            assigned_zone="WORKSPACE_FLOOR",
            sample_interval_seconds=0.0,
            max_queue_size=1,
            base_backoff_seconds=0.02,
        ),
        capture_factory=lambda _u: cap,
    )
    assert isinstance(adapter, CameraSourceAdapter)
    adapter.start()
    time.sleep(0.08)
    latest = adapter.get_latest_frame()
    adapter.stop()

    assert latest is not None
    assert latest.camera_id == "ESP32-CAM-01-NORTH"
    assert latest.source_type == "rtsp"
    assert "pass" not in latest.source_identity
    assert latest.assigned_zone == "WORKSPACE_FLOOR"
    assert adapter.dropped_frames >= 1
    assert cap.released is True


def test_rtsp_adapter_reconnects_after_failure_and_redacts_error():
    attempts = {"n": 0}

    def factory(_url):
        attempts["n"] += 1
        if attempts["n"] == 1:
            return FakeCapture([], fail_after=0)
        return FakeCapture(["recovered-frame"])

    adapter = RtspCameraAdapter(
        "ESP32-CAM-02-SOUTH",
        RtspConfig(
            rtsp_url="rtsp://admin:topsecret@10.0.0.20:554/ch1",
            sample_interval_seconds=0.0,
            base_backoff_seconds=0.02,
            max_backoff_seconds=0.05,
        ),
        capture_factory=factory,
    )
    adapter.start()
    time.sleep(0.12)
    latest = adapter.get_latest_frame()
    health = adapter.get_health()
    adapter.stop()

    assert attempts["n"] >= 2
    assert latest is not None
    assert latest.frame == "recovered-frame"
    if health.last_error:
        assert "topsecret" not in health.last_error

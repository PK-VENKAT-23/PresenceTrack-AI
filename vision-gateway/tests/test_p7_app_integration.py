"""Application-level integration tests for P7 (FastAPI + CV pipeline + RTSP/NVR)."""

import time
import numpy as np
from fastapi.testclient import TestClient

import main
from camera.rtsp_adapter import RtspCameraAdapter, RtspConfig


class FakeBgrCapture:
    def __init__(self, frame):
        self._frame = frame
        self.released = False

    def isOpened(self):
        return True

    def read(self):
        time.sleep(0.01)
        return True, self._frame

    def release(self):
        self.released = True


def test_rtsp_adapter_frame_reaches_yunet_pipeline_in_main():
    bgr = np.zeros((240, 320, 3), dtype=np.uint8)
    adapter = RtspCameraAdapter(
        "ESP32-CAM-02-SOUTH",
        RtspConfig(
            rtsp_url="rtsp://admin:supersecret@192.168.1.99:554/stream1",
            assigned_zone="CORRIDOR_TRANSIT",
            sample_interval_seconds=0.0,
        ),
        capture_factory=lambda _u: FakeBgrCapture(bgr),
    )
    main.camera_adapter_registry.register(adapter)
    adapter.start()
    time.sleep(0.06)
    adapter.stop()

    processed = main._process_adapter_camera_once("ESP32-CAM-02-SOUTH")
    assert processed is True
    # Duplicate timestamp should be skipped
    assert main._process_adapter_camera_once("ESP32-CAM-02-SOUTH") is False


def test_adapters_health_endpoint_requires_secret_and_redacts_credentials():
    client = TestClient(main.app)
    unauth = client.get("/api/cameras/adapters/health")
    assert unauth.status_code == 401

    main.app.dependency_overrides[main.require_gateway_proxy_secret] = lambda: None
    try:
        res = client.get("/api/cameras/adapters/health")
    finally:
        main.app.dependency_overrides.pop(main.require_gateway_proxy_secret, None)
    assert res.status_code == 200
    body = res.json()
    assert "adapters" in body
    assert "nvr_channels" in body
    assert "supersecret" not in str(body)


def test_readiness_probe_returns_ready():
    client = TestClient(main.app)
    res = client.get("/readyz")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ready"
    assert "adapters_registered" in body


def test_lifespan_startup_does_not_block_on_slow_template_sync(monkeypatch):
    def slow_sync():
        time.sleep(2.0)
        return 0

    monkeypatch.setattr(main, "_is_push_mode", lambda: True)
    monkeypatch.setattr(main, "sync_enrolled_templates", slow_sync)
    t0 = time.monotonic()
    with TestClient(main.app) as client:
        elapsed = time.monotonic() - t0
        assert elapsed < 1.0
        assert client.get("/readyz").status_code == 200

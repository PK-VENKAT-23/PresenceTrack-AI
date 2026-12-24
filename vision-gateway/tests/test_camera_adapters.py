"""Unit tests for P7.1 Camera Source Adapter abstraction."""

from types import SimpleNamespace

import pytest

from camera.adapters import (
    CameraAdapterRegistry,
    CameraSourceAdapter,
    Esp32PushAdapter,
    MjpegPullAdapter,
)
from camera.frame_buffer import BufferedFrame, MultiCameraFrameBuffer


def test_esp32_push_adapter_delegates_to_existing_frame_buffer():
    buf = MultiCameraFrameBuffer()
    adapter = Esp32PushAdapter("ESP32-CAM-01-NORTH", buf, assigned_zone="WORKSPACE_FLOOR")
    assert isinstance(adapter, CameraSourceAdapter)

    adapter.start()
    stored = adapter.ingest_frame(b"\xff\xd8\xff\xd9", 320, 240)
    assert isinstance(stored, BufferedFrame)
    assert buf.get_latest("ESP32-CAM-01-NORTH") is stored

    normalized = adapter.get_latest_frame()
    assert normalized is not None
    assert normalized.camera_id == "ESP32-CAM-01-NORTH"
    assert normalized.source_type == "esp32_push"
    assert normalized.timestamp == stored.received_at
    assert normalized.frame is stored
    assert normalized.assigned_zone == "WORKSPACE_FLOOR"
    assert normalized.connection_health.connected is True


def test_adapter_rejects_unauthorized_camera_id():
    buf = MultiCameraFrameBuffer()
    with pytest.raises(ValueError, match="Unauthorized camera_id"):
        Esp32PushAdapter("ESP32-CAM-99-FAKE", buf)


def test_mjpeg_pull_adapter_wraps_stream_reader_compatibly():
    fake_reader = SimpleNamespace(
        is_connected=True,
        is_stale=False,
        consecutive_failures=0,
        last_real_frame_timestamp=1700000000.0,
        get_latest_frame=lambda: "numpy-frame-placeholder",
    )
    adapter = MjpegPullAdapter(
        "ESP32-CAM-01-NORTH",
        fake_reader,
        source_identity="http://10.0.0.1:81/stream",
        assigned_zone="WORKSPACE_FLOOR",
    )
    assert isinstance(adapter, CameraSourceAdapter)

    normalized = adapter.get_latest_frame()
    assert normalized is not None
    assert normalized.source_type == "mjpeg_pull"
    assert normalized.timestamp == 1700000000.0
    assert normalized.frame == "numpy-frame-placeholder"
    assert normalized.connection_health.connected is True


def test_registry_isolates_adapter_failures():
    class FailingAdapter:
        camera_id = "ESP32-CAM-02-SOUTH"
        source_type = "esp32_push"

        def start(self):
            raise RuntimeError("boom")

        def stop(self):
            raise RuntimeError("stop-boom")

        def get_latest_frame(self):
            return None

        def get_health(self):
            raise RuntimeError("health-boom")

    buf = MultiCameraFrameBuffer()
    north = Esp32PushAdapter("ESP32-CAM-01-NORTH", buf)
    registry = CameraAdapterRegistry()
    registry.register(north)
    registry.register(FailingAdapter())

    start_errors = registry.start_all()
    assert start_errors["ESP32-CAM-01-NORTH"] is None
    assert start_errors["ESP32-CAM-02-SOUTH"] == "boom"

    health = registry.health_snapshot()
    assert health["ESP32-CAM-01-NORTH"].connected is False
    assert health["ESP32-CAM-02-SOUTH"].last_error == "health-boom"

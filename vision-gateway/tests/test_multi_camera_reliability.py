"""Multi-camera reliability, concurrency, and failure-isolation tests (P7.5)."""

import time

from camera.adapters import CameraAdapterRegistry, Esp32PushAdapter
from camera.frame_buffer import MultiCameraFrameBuffer
from camera.rtsp_adapter import RtspCameraAdapter, RtspConfig


class SimulatedRtspCapture:
    def __init__(self, cam_id: str, fail: bool = False):
        self.cam_id = cam_id
        self.fail = fail
        self.released = False
        self.count = 0

    def isOpened(self):
        return not self.fail

    def read(self):
        if self.fail:
            return False, None
        self.count += 1
        time.sleep(0.005)
        return True, f"{self.cam_id}-frame-{self.count}"

    def release(self):
        self.released = True


def test_four_concurrent_cameras_esp32_plus_three_rtsp_with_failure_isolation():
    buf = MultiCameraFrameBuffer()
    north = Esp32PushAdapter("ESP32-CAM-01-NORTH", buf, assigned_zone="WORKSPACE_FLOOR")

    captures = {
        "ESP32-CAM-02-SOUTH": SimulatedRtspCapture("SOUTH", fail=False),
        "ESP32-CAM-03-EAST": SimulatedRtspCapture("EAST", fail=True),  # Simulated failure
        "ESP32-CAM-04-SKY": SimulatedRtspCapture("SKY", fail=False),
    }

    registry = CameraAdapterRegistry()
    registry.register(north)
    for cam_id, cap in captures.items():
        registry.register(
            RtspCameraAdapter(
                cam_id,
                RtspConfig(
                    rtsp_url=f"rtsp://192.168.1.100:554/{cam_id}",
                    sample_interval_seconds=0.0,
                    max_queue_size=1,
                    base_backoff_seconds=0.02,
                    max_backoff_seconds=0.05,
                ),
                capture_factory=lambda _u, c=cap: c,
            )
        )

    registry.start_all()
    north.ingest_frame(b"\xff\xd8\xff\xd9", 320, 240)
    time.sleep(0.08)

    health = registry.health_snapshot()
    assert health["ESP32-CAM-01-NORTH"].connected is True
    assert health["ESP32-CAM-02-SOUTH"].connected is True
    assert health["ESP32-CAM-03-EAST"].connected is False
    assert health["ESP32-CAM-03-EAST"].consecutive_failures >= 1
    assert health["ESP32-CAM-04-SKY"].connected is True

    registry.stop_all()
    assert captures["ESP32-CAM-02-SOUTH"].released is True
    assert captures["ESP32-CAM-04-SKY"].released is True


def test_stale_frame_detection_marks_camera_stale():
    buf = MultiCameraFrameBuffer()
    north = Esp32PushAdapter("ESP32-CAM-01-NORTH", buf, stale_after_seconds=0.02)
    north.ingest_frame(b"\xff\xd8\xff\xd9", 320, 240)
    time.sleep(0.05)

    h = north.get_health()
    assert h.is_stale is True
    assert h.connected is False

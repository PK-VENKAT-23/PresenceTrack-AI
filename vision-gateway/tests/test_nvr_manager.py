"""Unit tests for P7.4 NVR Multi-Channel Integration."""

import time
import pytest

from camera.nvr_manager import NvrChannelConfig, NvrManager


class FakeChannelCapture:
    def __init__(self, label):
        self.label = label
        self.released = False

    def isOpened(self):
        return True

    def read(self):
        time.sleep(0.01)
        return True, f"frame-{self.label}"

    def release(self):
        self.released = True


def test_nvr_multi_channel_registration_redaction_and_duplicate_prevention():
    mgr = NvrManager("NVR-HQ-01", capture_factory=lambda u: FakeChannelCapture(u))
    mgr.register_channel(
        NvrChannelConfig(
            channel_id="ch101",
            camera_id="ESP32-CAM-02-SOUTH",
            rtsp_url="rtsp://admin:nvrpass@192.168.1.200:554/Streaming/Channels/101",
            assigned_zone="CORRIDOR_TRANSIT",
        )
    )
    mgr.register_channel(
        NvrChannelConfig(
            channel_id="ch201",
            camera_id="ESP32-CAM-03-EAST",
            rtsp_url="rtsp://admin:nvrpass@192.168.1.200:554/Streaming/Channels/201",
            assigned_zone="NORTH_ENTRANCE",
        )
    )

    channels = mgr.list_channels_redacted()
    assert len(channels) == 2
    assert all("nvrpass" not in c["redacted_url"] for c in channels)

    with pytest.raises(ValueError, match="Duplicate NVR channel_id"):
        mgr.register_channel(
            NvrChannelConfig(
                channel_id="ch101",
                camera_id="ESP32-CAM-04-SKY",
                rtsp_url="rtsp://admin:nvrpass@192.168.1.200:554/Streaming/Channels/301",
            )
        )

    with pytest.raises(ValueError, match="already mapped"):
        mgr.register_channel(
            NvrChannelConfig(
                channel_id="ch301",
                camera_id="ESP32-CAM-02-SOUTH",
                rtsp_url="rtsp://admin:nvrpass@192.168.1.200:554/Streaming/Channels/301",
            )
        )


def test_nvr_restart_single_channel_without_stopping_others():
    mgr = NvrManager("NVR-HQ-01", capture_factory=lambda u: FakeChannelCapture(u))
    a1 = mgr.register_channel(
        NvrChannelConfig("ch101", "ESP32-CAM-02-SOUTH", "rtsp://192.168.1.200:554/101")
    )
    a2 = mgr.register_channel(
        NvrChannelConfig("ch201", "ESP32-CAM-03-EAST", "rtsp://192.168.1.200:554/201")
    )
    mgr.registry.start_all()
    time.sleep(0.05)

    mgr.restart_channel("ch101")
    time.sleep(0.05)
    assert a2.get_health().connected is True
    assert a1.get_health().connected is True
    mgr.registry.stop_all()

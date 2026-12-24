"""NVR Multi-Channel RTSP Integration (P7.4).

Maps individual NVR RTSP channels to registered camera IDs and zones,
using RtspCameraAdapter and CameraAdapterRegistry for per-channel isolation.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional

from camera.adapters import CameraAdapterRegistry, ConnectionHealth
from camera.frame_buffer import ALLOWED_CAMERA_IDS
from camera.rtsp_adapter import RtspCameraAdapter, RtspConfig, redact_rtsp_url


@dataclass(frozen=True)
class NvrChannelConfig:
    channel_id: str
    camera_id: str
    rtsp_url: str
    assigned_zone: Optional[str] = None
    profile_name: str = "sub"


class NvrManager:
    """Manages NVR channels as independent RtspCameraAdapter instances."""

    def __init__(
        self,
        nvr_id: str,
        registry: Optional[CameraAdapterRegistry] = None,
        capture_factory: Optional[Callable[[str], Any]] = None,
    ) -> None:
        self.nvr_id = nvr_id
        self.registry = registry or CameraAdapterRegistry()
        self._capture_factory = capture_factory
        self._channels: Dict[str, NvrChannelConfig] = {}
        self._adapters: Dict[str, RtspCameraAdapter] = {}
        self._camera_to_channel: Dict[str, str] = {}

    def register_channel(self, cfg: NvrChannelConfig) -> RtspCameraAdapter:
        if cfg.camera_id not in ALLOWED_CAMERA_IDS:
            raise ValueError(f"Unauthorized camera_id: {cfg.camera_id}")
        if cfg.channel_id in self._channels:
            raise ValueError(f"Duplicate NVR channel_id: {cfg.channel_id}")
        if cfg.camera_id in self._camera_to_channel:
            raise ValueError(f"Camera {cfg.camera_id} is already mapped to another channel")

        adapter = RtspCameraAdapter(
            camera_id=cfg.camera_id,
            config=RtspConfig(
                rtsp_url=cfg.rtsp_url,
                assigned_zone=cfg.assigned_zone,
            ),
            capture_factory=self._capture_factory,
        )
        self._channels[cfg.channel_id] = cfg
        self._adapters[cfg.channel_id] = adapter
        self._camera_to_channel[cfg.camera_id] = cfg.channel_id
        self.registry.register(adapter)
        return adapter

    def restart_channel(self, channel_id: str) -> None:
        adapter = self._adapters.get(channel_id)
        if adapter is None:
            raise KeyError(f"Unknown NVR channel_id: {channel_id}")
        adapter.stop()
        adapter.start()

    def channel_health(self, channel_id: str) -> ConnectionHealth:
        adapter = self._adapters.get(channel_id)
        if adapter is None:
            raise KeyError(f"Unknown NVR channel_id: {channel_id}")
        return adapter.get_health()

    def list_channels_redacted(self) -> List[dict]:
        return [
            {
                "nvr_id": self.nvr_id,
                "channel_id": cfg.channel_id,
                "camera_id": cfg.camera_id,
                "assigned_zone": cfg.assigned_zone,
                "profile_name": cfg.profile_name,
                "redacted_url": redact_rtsp_url(cfg.rtsp_url),
            }
            for cfg in self._channels.values()
        ]

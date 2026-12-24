"""Additive Camera Source Adapter abstraction (P7.1).

Normalizes camera sources (ESP32 push JPEG, HTTP MJPEG pull, and future RTSP/ONVIF)
without altering existing ESP32 ingestion, MultiCameraFrameBuffer, or CV pipelines.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, Literal, Optional, Protocol, runtime_checkable

from camera.frame_buffer import ALLOWED_CAMERA_IDS, BufferedFrame, MultiCameraFrameBuffer

SourceType = Literal["esp32_push", "mjpeg_pull", "rtsp", "onvif_rtsp"]


@dataclass(frozen=True)
class ConnectionHealth:
    connected: bool
    is_stale: bool = False
    consecutive_failures: int = 0
    last_frame_at: Optional[float] = None
    last_error: Optional[str] = None


@dataclass(frozen=True)
class NormalizedCameraFrame:
    camera_id: str
    source_type: SourceType
    source_identity: str
    timestamp: float
    frame: Any
    assigned_zone: Optional[str]
    connection_health: ConnectionHealth


@runtime_checkable
class CameraSourceAdapter(Protocol):
    @property
    def camera_id(self) -> str: ...

    @property
    def source_type(self) -> SourceType: ...

    def start(self) -> None: ...

    def stop(self) -> None: ...

    def get_latest_frame(self) -> Optional[NormalizedCameraFrame]: ...

    def get_health(self) -> ConnectionHealth: ...


class Esp32PushAdapter:
    """Delegates directly to the existing MultiCameraFrameBuffer."""

    def __init__(
        self,
        camera_id: str,
        buffer: MultiCameraFrameBuffer,
        assigned_zone: Optional[str] = None,
        stale_after_seconds: float = 10.0,
    ) -> None:
        if camera_id not in ALLOWED_CAMERA_IDS:
            raise ValueError(f"Unauthorized camera_id: {camera_id}")
        self._camera_id = camera_id
        self._buffer = buffer
        self._assigned_zone = assigned_zone
        self._stale_after_seconds = stale_after_seconds
        self._active = False

    @property
    def camera_id(self) -> str:
        return self._camera_id

    @property
    def source_type(self) -> SourceType:
        return "esp32_push"

    def start(self) -> None:
        self._active = True

    def stop(self) -> None:
        self._active = False

    def ingest_frame(self, jpeg_bytes: bytes, width: int, height: int) -> BufferedFrame:
        return self._buffer.put(self._camera_id, jpeg_bytes, width, height)

    def get_health(self) -> ConnectionHealth:
        latest = self._buffer.get_latest(self._camera_id)
        if latest is None:
            return ConnectionHealth(connected=False, is_stale=False, last_frame_at=None)
        import time

        age = max(0.0, time.time() - latest.received_at)
        is_stale = age > self._stale_after_seconds
        return ConnectionHealth(
            connected=not is_stale,
            is_stale=is_stale,
            last_frame_at=latest.received_at,
        )

    def get_latest_frame(self) -> Optional[NormalizedCameraFrame]:
        latest = self._buffer.get_latest(self._camera_id)
        if latest is None:
            return None
        return NormalizedCameraFrame(
            camera_id=self._camera_id,
            source_type=self.source_type,
            source_identity=f"esp32-push://{self._camera_id}",
            timestamp=latest.received_at,
            frame=latest,
            assigned_zone=self._assigned_zone,
            connection_health=self.get_health(),
        )


class MjpegPullAdapter:
    """Wraps an existing CameraStreamReader-compatible pull reader."""

    def __init__(
        self,
        camera_id: str,
        reader: Any,
        source_identity: str = "mjpeg-pull://primary",
        assigned_zone: Optional[str] = None,
    ) -> None:
        if camera_id not in ALLOWED_CAMERA_IDS:
            raise ValueError(f"Unauthorized camera_id: {camera_id}")
        self._camera_id = camera_id
        self._reader = reader
        self._source_identity = source_identity
        self._assigned_zone = assigned_zone

    @property
    def camera_id(self) -> str:
        return self._camera_id

    @property
    def source_type(self) -> SourceType:
        return "mjpeg_pull"

    def start(self) -> None:
        if hasattr(self._reader, "start"):
            self._reader.start()

    def stop(self) -> None:
        if hasattr(self._reader, "stop"):
            self._reader.stop()

    def get_health(self) -> ConnectionHealth:
        return ConnectionHealth(
            connected=bool(getattr(self._reader, "is_connected", False)),
            is_stale=bool(getattr(self._reader, "is_stale", False)),
            consecutive_failures=int(getattr(self._reader, "consecutive_failures", 0)),
            last_frame_at=getattr(self._reader, "last_real_frame_timestamp", None),
        )

    def get_latest_frame(self) -> Optional[NormalizedCameraFrame]:
        frame = self._reader.get_latest_frame()
        if frame is None:
            return None
        import time

        ts = getattr(self._reader, "last_real_frame_timestamp", None) or time.time()
        return NormalizedCameraFrame(
            camera_id=self._camera_id,
            source_type=self.source_type,
            source_identity=self._source_identity,
            timestamp=float(ts),
            frame=frame,
            assigned_zone=self._assigned_zone,
            connection_health=self.get_health(),
        )


class CameraAdapterRegistry:
    """Manages independent camera adapters with per-camera failure isolation."""

    def __init__(self) -> None:
        self._adapters: Dict[str, CameraSourceAdapter] = {}

    def register(self, adapter: CameraSourceAdapter) -> None:
        self._adapters[adapter.camera_id] = adapter

    def get(self, camera_id: str) -> Optional[CameraSourceAdapter]:
        return self._adapters.get(camera_id)

    def start_all(self) -> Dict[str, Optional[str]]:
        errors: Dict[str, Optional[str]] = {}
        for cam_id, adapter in self._adapters.items():
            try:
                adapter.start()
                errors[cam_id] = None
            except Exception as exc:
                errors[cam_id] = str(exc)
        return errors

    def stop_all(self) -> Dict[str, Optional[str]]:
        errors: Dict[str, Optional[str]] = {}
        for cam_id, adapter in self._adapters.items():
            try:
                adapter.stop()
                errors[cam_id] = None
            except Exception as exc:
                errors[cam_id] = str(exc)
        return errors

    def health_snapshot(self) -> Dict[str, ConnectionHealth]:
        snapshot: Dict[str, ConnectionHealth] = {}
        for cam_id, adapter in self._adapters.items():
            try:
                snapshot[cam_id] = adapter.get_health()
            except Exception as exc:
                snapshot[cam_id] = ConnectionHealth(
                    connected=False,
                    is_stale=True,
                    last_error=str(exc),
                )
        return snapshot

"""Thread-safe bounded multi-camera frame buffer for ESP32 HTTPS frame ingestion."""

from dataclasses import dataclass
import threading
import time
from typing import Dict, Optional

ALLOWED_CAMERA_IDS = frozenset(
    {
        "ESP32-CAM-01-NORTH",
        "ESP32-CAM-02-SOUTH",
        "ESP32-CAM-03-EAST",
        "ESP32-CAM-04-SKY",
    }
)

MAX_FRAME_BYTES = 200 * 1024  # 200 KB per JPEG frame
MAX_GLOBAL_BYTES = 2 * 1024 * 1024  # 2 MB total across all cameras


@dataclass(frozen=True)
class BufferedFrame:
    camera_id: str
    jpeg_bytes: bytes
    received_at: float
    width: int
    height: int


class MultiCameraFrameBuffer:
    """Stores the latest validated JPEG frame per camera with strict memory bounds."""

    def __init__(self, max_frame_bytes: int = MAX_FRAME_BYTES, max_global_bytes: int = MAX_GLOBAL_BYTES):
        self._lock = threading.Lock()
        self._frames: Dict[str, BufferedFrame] = {}
        self.max_frame_bytes = max_frame_bytes
        self.max_global_bytes = max_global_bytes

    def _current_total_bytes(self) -> int:
        return sum(len(f.jpeg_bytes) for f in self._frames.values())

    def put(self, camera_id: str, jpeg_bytes: bytes, width: int, height: int) -> BufferedFrame:
        if camera_id not in ALLOWED_CAMERA_IDS:
            raise ValueError(f"Unauthorized camera_id: {camera_id}")
        if not jpeg_bytes:
            raise ValueError("Empty frame")
        if len(jpeg_bytes) > self.max_frame_bytes:
            raise ValueError("Frame exceeds maximum allowed size")

        frame = BufferedFrame(
            camera_id=camera_id,
            jpeg_bytes=jpeg_bytes,
            received_at=time.time(),
            width=width,
            height=height,
        )
        with self._lock:
            existing_size = len(self._frames[camera_id].jpeg_bytes) if camera_id in self._frames else 0
            if self._current_total_bytes() - existing_size + len(jpeg_bytes) > self.max_global_bytes:
                raise MemoryError("Global frame buffer capacity exceeded")
            self._frames[camera_id] = frame
        return frame

    def get_latest(self, camera_id: str) -> Optional[BufferedFrame]:
        with self._lock:
            return self._frames.get(camera_id)

    def is_fresh(self, camera_id: str, max_age_sec: float = 8.0) -> bool:
        frame = self.get_latest(camera_id)
        if frame is None:
            return False
        return (time.time() - frame.received_at) <= max_age_sec

    def clear(self, camera_id: str) -> None:
        with self._lock:
            self._frames.pop(camera_id, None)


frame_buffer = MultiCameraFrameBuffer()

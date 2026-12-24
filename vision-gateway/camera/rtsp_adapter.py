"""RTSP Camera Source Adapter (P7.2).

Implements CameraSourceAdapter for RTSP/RTSPS IP camera streams with:
- URL validation & credential redaction
- Bounded latest-frame queue (drop-oldest)
- Configurable frame sampling
- Exponential backoff with jitter on reconnect
- Graceful shutdown & per-camera failure isolation
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import random
import threading
import time
from typing import Any, Callable, Deque, Optional
from urllib.parse import urlparse, urlunparse

from camera.adapters import (
    CameraSourceAdapter,
    ConnectionHealth,
    NormalizedCameraFrame,
    SourceType,
)
from camera.frame_buffer import ALLOWED_CAMERA_IDS


def redact_rtsp_url(url: str) -> str:
    """Mask userinfo (username/password) in RTSP/RTSPS URLs for safe logging."""
    try:
        parsed = urlparse(url)
        if parsed.username or parsed.password:
            host = parsed.hostname or ""
            port = f":{parsed.port}" if parsed.port else ""
            netloc = f"***:***@{host}{port}"
            return urlunparse((parsed.scheme, netloc, parsed.path, parsed.params, parsed.query, ""))
        return url
    except Exception:
        return "<invalid-rtsp-url>"


def validate_rtsp_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme.lower() not in {"rtsp", "rtsps"}:
        raise ValueError(f"Unsupported RTSP scheme: {parsed.scheme!r}")
    if not parsed.hostname:
        raise ValueError("RTSP URL must include a hostname")


@dataclass
class RtspConfig:
    rtsp_url: str
    assigned_zone: Optional[str] = None
    sample_interval_seconds: float = 0.2
    stale_after_seconds: float = 10.0
    max_queue_size: int = 1
    base_backoff_seconds: float = 1.0
    max_backoff_seconds: float = 30.0
    connect_timeout_seconds: float = 5.0


class RtspCameraAdapter:
    """Thread-safe RTSP pull adapter conforming to CameraSourceAdapter."""

    def __init__(
        self,
        camera_id: str,
        config: RtspConfig,
        capture_factory: Optional[Callable[[str], Any]] = None,
    ) -> None:
        if camera_id not in ALLOWED_CAMERA_IDS:
            raise ValueError(f"Unauthorized camera_id: {camera_id}")
        validate_rtsp_url(config.rtsp_url)

        self._camera_id = camera_id
        self._config = config
        self._source_identity = redact_rtsp_url(config.rtsp_url)
        self._capture_factory = capture_factory or self._default_capture_factory

        self._lock = threading.Lock()
        self._queue: Deque[tuple[float, Any]] = deque(maxlen=max(1, config.max_queue_size))
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None

        self._connected = False
        self._consecutive_failures = 0
        self._last_frame_at: Optional[float] = None
        self._last_error: Optional[str] = None
        self._last_sample_at = 0.0
        self._dropped_frames = 0

    @staticmethod
    def _default_capture_factory(url: str) -> Any:
        import cv2

        return cv2.VideoCapture(url, cv2.CAP_FFMPEG)

    @property
    def camera_id(self) -> str:
        return self._camera_id

    @property
    def source_type(self) -> SourceType:
        return "rtsp"

    @property
    def dropped_frames(self) -> int:
        with self._lock:
            return self._dropped_frames

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(
            target=self._run_loop,
            name=f"rtsp-{self._camera_id}",
            daemon=True,
        )
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=2.0)
        with self._lock:
            self._connected = False

    def _compute_backoff(self, failures: int) -> float:
        exp = min(self._config.max_backoff_seconds, self._config.base_backoff_seconds * (2 ** max(0, failures - 1)))
        jitter = random.uniform(0.0, exp * 0.25)
        return exp + jitter

    def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            cap = None
            try:
                cap = self._capture_factory(self._config.rtsp_url)
                if cap is None or not cap.isOpened():
                    raise ConnectionError(f"Failed to open {self._source_identity}")

                with self._lock:
                    self._connected = True
                    self._consecutive_failures = 0
                    self._last_error = None

                while not self._stop_event.is_set():
                    ok, frame = cap.read()
                    if not ok or frame is None:
                        raise ConnectionError(f"Stream read EOF/error on {self._source_identity}")

                    now = time.time()
                    if now - self._last_sample_at < self._config.sample_interval_seconds:
                        continue
                    self._last_sample_at = now

                    with self._lock:
                        if len(self._queue) == self._queue.maxlen:
                            self._dropped_frames += 1
                        self._queue.append((now, frame))
                        self._last_frame_at = now
            except Exception as exc:
                with self._lock:
                    self._connected = False
                    self._consecutive_failures += 1
                    # Redact any accidental credential echo
                    self._last_error = str(exc).replace(self._config.rtsp_url, self._source_identity)
                    failures = self._consecutive_failures
                wait_s = self._compute_backoff(failures)
                self._stop_event.wait(timeout=wait_s)
            finally:
                if cap is not None and hasattr(cap, "release"):
                    try:
                        cap.release()
                    except Exception:
                        pass

    def get_health(self) -> ConnectionHealth:
        with self._lock:
            now = time.time()
            is_stale = (
                self._last_frame_at is not None
                and (now - self._last_frame_at) > self._config.stale_after_seconds
            )
            return ConnectionHealth(
                connected=self._connected and not is_stale,
                is_stale=is_stale,
                consecutive_failures=self._consecutive_failures,
                last_frame_at=self._last_frame_at,
                last_error=self._last_error,
            )

    def get_latest_frame(self) -> Optional[NormalizedCameraFrame]:
        with self._lock:
            if not self._queue:
                return None
            ts, frame = self._queue[-1]
        return NormalizedCameraFrame(
            camera_id=self._camera_id,
            source_type=self.source_type,
            source_identity=self._source_identity,
            timestamp=ts,
            frame=frame,
            assigned_zone=self._config.assigned_zone,
            connection_health=self.get_health(),
        )


assert isinstance(
    RtspCameraAdapter("ESP32-CAM-01-NORTH", RtspConfig("rtsp://127.0.0.1/stream")),
    CameraSourceAdapter,
)

import os
import cv2
import numpy as np
from fastapi.testclient import TestClient

os.environ.setdefault("ESP32_DEVICE_KEY", "test-device-key-123")
from main import app
from camera.frame_buffer import MAX_FRAME_BYTES, frame_buffer

client = TestClient(app)


def _make_jpeg(w=32, h=24) -> bytes:
    img = np.zeros((h, w, 3), dtype=np.uint8)
    ok, buf = cv2.imencode(".jpg", img)
    assert ok
    return buf.tobytes()


def test_ingest_valid_jpeg():
    jpeg = _make_jpeg()
    resp = client.post(
        "/api/esp32/frame",
        content=jpeg,
        headers={"x-device-key": os.environ["ESP32_DEVICE_KEY"], "x-camera-id": "ESP32-CAM-01-NORTH"},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "accepted"
    assert data["width"] == 32 and data["height"] == 24
    assert frame_buffer.is_fresh("ESP32-CAM-01-NORTH")


def test_ingest_invalid_key():
    resp = client.post(
        "/api/esp32/frame",
        content=_make_jpeg(),
        headers={"x-device-key": "wrong", "x-camera-id": "ESP32-CAM-01-NORTH"},
    )
    assert resp.status_code == 401


def test_ingest_invalid_camera():
    resp = client.post(
        "/api/esp32/frame",
        content=_make_jpeg(),
        headers={"x-device-key": os.environ["ESP32_DEVICE_KEY"], "x-camera-id": "BAD-CAM"},
    )
    assert resp.status_code == 403


def test_ingest_empty_frame():
    resp = client.post(
        "/api/esp32/frame",
        content=b"",
        headers={"x-device-key": os.environ["ESP32_DEVICE_KEY"], "x-camera-id": "ESP32-CAM-01-NORTH"},
    )
    assert resp.status_code == 400


def test_ingest_malformed_jpeg():
    resp = client.post(
        "/api/esp32/frame",
        content=b"not-a-jpeg",
        headers={"x-device-key": os.environ["ESP32_DEVICE_KEY"], "x-camera-id": "ESP32-CAM-01-NORTH"},
    )
    assert resp.status_code == 400


def test_ingest_oversized_frame():
    resp = client.post(
        "/api/esp32/frame",
        content=b"\xff\xd8" + b"0" * (MAX_FRAME_BYTES + 10) + b"\xff\xd9",
        headers={"x-device-key": os.environ["ESP32_DEVICE_KEY"], "x-camera-id": "ESP32-CAM-01-NORTH"},
    )
    assert resp.status_code == 413

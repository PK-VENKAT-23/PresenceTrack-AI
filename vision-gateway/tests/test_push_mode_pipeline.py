"""Focused push-mode CV pipeline tests for PresenceTrack Vision Gateway."""

import os
import time
from unittest.mock import patch

import cv2
import numpy as np
from fastapi.testclient import TestClient

import main
from camera.frame_buffer import BufferedFrame, frame_buffer


def _make_jpeg(width: int = 160, height: int = 120, color=(128, 128, 128)) -> bytes:
    img = np.full((height, width, 3), color, dtype=np.uint8)
    ok, enc = cv2.imencode(".jpg", img)
    assert ok
    return enc.tobytes()


def _auth_headers() -> dict:
    secret = os.getenv("GATEWAY_PROXY_SECRET", "").strip()
    return {"x-gateway-secret": secret} if secret else {}


def _clear_test_cameras():
    for cid in ("ESP32-CAM-01-NORTH", "ESP32-CAM-02-SOUTH", "ESP32-CAM-03-EAST", "ESP32-CAM-04-SKY"):
        frame_buffer.clear(cid)


def test_push_frame_missing():
    _clear_test_cameras()
    img, live, stale = main._get_push_frame("ESP32-CAM-01-NORTH")
    assert img is None
    assert live is False
    assert stale is False


def test_push_frame_fresh_decode():
    _clear_test_cameras()
    jpg = _make_jpeg(160, 120)
    frame_buffer.put("ESP32-CAM-01-NORTH", jpg, width=160, height=120)

    img, live, stale = main._get_push_frame("ESP32-CAM-01-NORTH")
    assert live is True
    assert stale is False
    assert img is not None
    assert img.shape == (120, 160, 3)


def test_push_frame_stale_rejected():
    _clear_test_cameras()
    jpg = _make_jpeg(160, 120)
    frame_buffer._frames["ESP32-CAM-01-NORTH"] = BufferedFrame(
        camera_id="ESP32-CAM-01-NORTH",
        jpeg_bytes=jpg,
        received_at=time.time() - 10.0,
        width=160,
        height=120,
    )

    img, live, stale = main._get_push_frame("ESP32-CAM-01-NORTH", max_age_sec=8.0)
    assert img is None
    assert live is False
    assert stale is True


def test_push_frame_malformed_jpeg_rejected():
    _clear_test_cameras()
    frame_buffer._frames["ESP32-CAM-01-NORTH"] = BufferedFrame(
        camera_id="ESP32-CAM-01-NORTH",
        jpeg_bytes=b"\xff\xd8not-a-valid-jpeg\xff\xd9",
        received_at=time.time(),
        width=160,
        height=120,
    )

    img, live, stale = main._get_push_frame("ESP32-CAM-01-NORTH")
    assert img is None
    assert live is False
    assert stale is True


def test_push_camera_isolation():
    _clear_test_cameras()
    north_jpg = _make_jpeg(160, 120, color=(20, 200, 20))
    frame_buffer.put("ESP32-CAM-01-NORTH", north_jpg, width=160, height=120)

    n_img, n_live, n_stale = main._get_push_frame("ESP32-CAM-01-NORTH")
    s_img, s_live, s_stale = main._get_push_frame("ESP32-CAM-02-SOUTH")

    assert n_live is True and n_stale is False and n_img is not None
    assert s_live is False and s_stale is False and s_img is None


def test_yunet_inference_on_decoded_push_frame():
    _clear_test_cameras()
    jpg = _make_jpeg(320, 240, color=(100, 100, 100))
    frame_buffer.put("ESP32-CAM-01-NORTH", jpg, width=320, height=240)

    img, live, stale = main._get_push_frame("ESP32-CAM-01-NORTH")
    assert live is True and stale is False and img is not None

    result = main.detector.detect_all(img)
    assert isinstance(result, dict)
    assert "faces" in result and "persons" in result
    assert isinstance(result["faces"], list)


def test_push_mode_pipeline_iteration_calls_detector_tracker_dispatcher():
    _clear_test_cameras()
    jpg = _make_jpeg(160, 120)
    frame_buffer.put("ESP32-CAM-01-NORTH", jpg, width=160, height=120)

    calls = {"detect": 0, "track": 0, "telemetry": 0}

    def fake_detect(frame):
        calls["detect"] += 1
        assert frame is not None and frame.shape == (120, 160, 3)
        return {"faces": [], "persons": []}

    def fake_track(dets):
        calls["track"] += 1
        return [], []

    def fake_telemetry(payload):
        calls["telemetry"] += 1
        assert payload["is_live"] is True
        # Stop after the first processed iteration
        main.state.is_running = False

    with (
        patch.object(main.config, "camera_source", "push"),
        patch.object(main.detector, "detect_all", side_effect=fake_detect),
        patch.object(main.tracker, "update", side_effect=fake_track),
        patch.object(main.dispatcher, "dispatch_telemetry", side_effect=fake_telemetry),
        patch.object(main.dispatcher, "register_camera_node", return_value=True),
    ):
        main.state.is_running = True
        main.processing_pipeline_loop()

    assert calls["detect"] >= 1
    assert calls["track"] >= 1
    assert calls["telemetry"] >= 1


def test_push_mode_video_feed_and_health():
    _clear_test_cameras()
    client = TestClient(main.app)
    hdr = _auth_headers()
    jpg = _make_jpeg(160, 120)

    with patch.object(main.config, "camera_source", "push"):
        # Unauthenticated rejected when secret is configured
        if os.getenv("GATEWAY_PROXY_SECRET", "").strip():
            assert client.get("/video_feed").status_code == 401

        # Missing frame -> 503 and /health camera_disconnected
        assert client.get("/video_feed", headers=hdr).status_code == 503
        h_empty = client.get("/health").json()
        assert h_empty["status"] == "camera_disconnected"
        assert h_empty["camera_connected"] is False

        # Unauthorized camera_id -> 403
        assert client.get("/video_feed?camera_id=BAD_CAM", headers=hdr).status_code == 403

        # Fresh NORTH frame -> 200 MJPEG & /health healthy, SOUTH still 503
        frame_buffer.put("ESP32-CAM-01-NORTH", jpg, width=160, height=120)
        assert client.get("/video_feed?camera_id=ESP32-CAM-02-SOUTH", headers=hdr).status_code == 503
        h_live = client.get("/health").json()
        assert h_live["status"] == "healthy"
        assert h_live["camera_connected"] is True

        resp = client.get("/video_feed?max_frames=1", headers=hdr)
        assert resp.status_code == 200
        assert "multipart/x-mixed-replace" in resp.headers.get("content-type", "")
        assert b"--frame" in resp.content and jpg in resp.content

        # Stale NORTH frame -> 503 and /health stale_stream
        frame_buffer._frames["ESP32-CAM-01-NORTH"] = BufferedFrame(
            camera_id="ESP32-CAM-01-NORTH",
            jpeg_bytes=jpg,
            received_at=time.time() - 10.0,
            width=160,
            height=120,
        )
        assert client.get("/video_feed", headers=hdr).status_code == 503
        h_stale = client.get("/health").json()
        assert h_stale["status"] == "stale_stream"
        assert h_stale["is_stale"] is True

    _clear_test_cameras()

"""Multi-camera push-mode isolation and pipeline tests."""

import time
from unittest.mock import patch

import cv2
import numpy as np

import main
from camera.frame_buffer import ALLOWED_CAMERA_IDS, BufferedFrame, frame_buffer

ALL_CAMERAS = (
    "ESP32-CAM-01-NORTH",
    "ESP32-CAM-02-SOUTH",
    "ESP32-CAM-03-EAST",
    "ESP32-CAM-04-SKY",
)


def _make_jpeg(width: int = 160, height: int = 120, color=(128, 128, 128)) -> bytes:
    img = np.full((height, width, 3), color, dtype=np.uint8)
    ok, enc = cv2.imencode(".jpg", img)
    assert ok
    return enc.tobytes()


def _reset_state():
    for cid in ALL_CAMERAS:
        frame_buffer.clear(cid)
    main._camera_pipelines.clear()


def test_all_four_cameras_have_isolated_tracker_boundary_dispatcher():
    _reset_state()
    pipes = {cid: main._get_camera_pipeline(cid) for cid in ALL_CAMERAS}

    # Every camera gets distinct tracker, boundary, and dispatcher camera_id
    assert len({id(p["tracker"]) for p in pipes.values()}) == 4
    assert len({id(p["boundary"]) for p in pipes.values()}) == 4
    assert {p["dispatcher"].camera_id for p in pipes.values()} == set(ALLOWED_CAMERA_IDS)

    # Configured primary camera reuses existing singleton instances
    primary = pipes[main.config.camera_id]
    assert primary["tracker"] is main.tracker
    assert primary["boundary"] is main.boundary
    assert primary["dispatcher"] is main.dispatcher


def test_all_four_cameras_process_independently_and_deduplicate():
    _reset_state()
    jpg = _make_jpeg(160, 120)
    for cid in ALL_CAMERAS:
        frame_buffer.put(cid, jpg, width=160, height=120)

    with patch.object(main.detector, "detect_all", return_value={"faces": [], "persons": []}) as mock_det:
        for cid in ALL_CAMERAS:
            assert main._process_push_camera_once(cid) is True
        assert mock_det.call_count == 4

        # Second pass with identical received_at is skipped (duplicate prevention)
        for cid in ALL_CAMERAS:
            assert main._process_push_camera_once(cid) is False
        assert mock_det.call_count == 4

        # Recovery: pushing a newer frame triggers processing again
        time.sleep(0.01)
        frame_buffer.put("ESP32-CAM-02-SOUTH", jpg, width=160, height=120)
        assert main._process_push_camera_once("ESP32-CAM-02-SOUTH") is True
        assert mock_det.call_count == 5


def test_missing_and_stale_frames_skipped_without_affecting_other_cameras():
    _reset_state()
    jpg = _make_jpeg(160, 120)
    frame_buffer.put("ESP32-CAM-01-NORTH", jpg, width=160, height=120)
    frame_buffer._frames["ESP32-CAM-03-EAST"] = BufferedFrame(
        camera_id="ESP32-CAM-03-EAST",
        jpeg_bytes=jpg,
        received_at=time.time() - 10.0,
        width=160,
        height=120,
    )

    with patch.object(main.detector, "detect_all", return_value={"faces": [], "persons": []}):
        assert main._process_push_camera_once("ESP32-CAM-01-NORTH") is True
        assert main._process_push_camera_once("ESP32-CAM-02-SOUTH") is False  # missing
        assert main._process_push_camera_once("ESP32-CAM-03-EAST") is False   # stale
        assert main._process_push_camera_once("ESP32-CAM-04-SKY") is False    # missing


def test_one_camera_failure_does_not_stop_others():
    _reset_state()
    jpg = _make_jpeg(160, 120)
    frame_buffer.put("ESP32-CAM-01-NORTH", jpg, width=160, height=120)
    frame_buffer.put("ESP32-CAM-02-SOUTH", jpg, width=160, height=120)

    def flaky_detect(frame):
        if flaky_detect.calls == 0:
            flaky_detect.calls += 1
            raise RuntimeError("Simulated detector error on NORTH")
        flaky_detect.calls += 1
        return {"faces": [], "persons": []}

    flaky_detect.calls = 0

    with patch.object(main.detector, "detect_all", side_effect=flaky_detect):
        try:
            main._process_push_camera_once("ESP32-CAM-01-NORTH")
        except RuntimeError:
            pass
        assert main._process_push_camera_once("ESP32-CAM-02-SOUTH") is True


def test_processing_pipeline_loop_visits_all_secondary_cameras_with_error_isolation():
    _reset_state()
    visited = []

    def fake_process_once(cam_id):
        visited.append(cam_id)
        if cam_id == "ESP32-CAM-02-SOUTH":
            raise RuntimeError("Simulated SOUTH failure")
        return False

    def stop_after_first_telemetry(payload):
        main.state.is_running = False

    with (
        patch.object(main.config, "camera_source", "push"),
        patch.object(main, "_process_push_camera_once", side_effect=fake_process_once),
        patch.object(main.dispatcher, "dispatch_telemetry", side_effect=stop_after_first_telemetry),
        patch.object(main.dispatcher, "register_camera_node", return_value=True),
    ):
        main.state.is_running = True
        main.processing_pipeline_loop()

    expected_secondaries = sorted(cid for cid in ALLOWED_CAMERA_IDS if cid != main.config.camera_id)
    assert visited == expected_secondaries

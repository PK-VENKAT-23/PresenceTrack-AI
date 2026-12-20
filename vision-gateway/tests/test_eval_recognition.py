"""Isolated unit tests for scripts/eval_recognition.py (no real biometrics required)."""

from pathlib import Path
import sys

import cv2
import numpy as np

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import eval_recognition as er


def _write_img(path: Path, seed: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(seed)
    img = rng.integers(0, 255, size=(64, 64, 3), dtype=np.uint8)
    ok = cv2.imwrite(str(path), img)
    assert ok


def test_empty_dataset_warns(tmp_path: Path):
    split = er.load_and_split_dataset(tmp_path)
    codes = {w.code for w in split.warnings}
    assert "MISSING_GENUINE_DIR" in codes
    assert "MISSING_UNKNOWN_DIR" in codes
    assert "NO_ENROLLED_IDENTITIES" in codes


def test_duplicate_detection_across_enroll_and_eval(tmp_path: Path):
    emp = tmp_path / "genuine" / "EMP001"
    _write_img(emp / "01.jpg", seed=1)
    _write_img(emp / "02.jpg", seed=2)
    # Copy exact bytes of 01.jpg into 03.jpg to simulate duplicate
    (emp / "03.jpg").write_bytes((emp / "01.jpg").read_bytes())

    split = er.load_and_split_dataset(tmp_path, enroll_count=1)
    codes = {w.code for w in split.warnings}
    assert "DUPLICATE_ACROSS_SPLIT" in codes
    assert len(split.enrollment["EMP001"]) == 1
    assert [p.name for p in split.genuine_eval["EMP001"]] == ["02.jpg"]


def test_identity_overlap_warns_and_excludes_unknown(tmp_path: Path):
    _write_img(tmp_path / "genuine" / "EMP001" / "01.jpg", seed=1)
    _write_img(tmp_path / "genuine" / "EMP001" / "02.jpg", seed=2)
    _write_img(tmp_path / "unknown" / "EMP001" / "u1.jpg", seed=3)

    split = er.load_and_split_dataset(tmp_path, enroll_count=1)
    codes = {w.code for w in split.warnings}
    assert "IDENTITY_OVERLAP" in codes
    assert "EMP001" not in split.unknown_eval


def test_threshold_metrics_tar_far_frr():
    genuine = [(True, 0.52), (True, 0.42), (False, 0.50)]
    impostor = [0.20, 0.46]
    rows = {r["threshold"]: r for r in er.compute_threshold_metrics(genuine, impostor, thresholds=(0.45,))}
    r = rows[0.45]
    assert r["true_accepts"] == 1
    assert r["false_rejects"] == 2
    assert r["false_accepts"] == 1
    assert r["unknown_rejects"] == 1
    assert r["tar"] == round(1 / 3, 4)
    assert r["far"] == 0.5
    assert r["unknown_rejection_rate"] == 0.5


def test_quality_gate_rejects_invalid_tiny_and_blurry():
    assert er.is_face_crop_sufficient_quality(None) is False
    assert er.is_face_crop_sufficient_quality(np.zeros((0, 0, 3), dtype=np.uint8)) is False
    assert er.is_face_crop_sufficient_quality(np.full((20, 20, 3), 128, dtype=np.uint8)) is False
    assert er.is_face_crop_sufficient_quality(np.full((64, 64, 3), 128, dtype=np.uint8)) is False
    sharp = np.zeros((64, 64, 3), dtype=np.uint8)
    sharp[::2, ::2] = 255
    assert er.is_face_crop_sufficient_quality(sharp) is True

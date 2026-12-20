"""Standalone offline YuNet + OpenCV SFace evaluation utility.

Never modifies production recognition code, thresholds, Supabase, or running services.
Never prints or persists raw images, embeddings, templates, or PII.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np

THRESHOLDS: Tuple[float, ...] = (0.30, 0.35, 0.363, 0.40, 0.45, 0.50, 0.55)
IMAGE_EXTS = frozenset({".jpg", ".jpeg", ".png"})


@dataclass
class DatasetWarning:
    code: str
    message: str


@dataclass
class DatasetSplit:
    enrollment: Dict[str, List[Path]] = field(default_factory=dict)
    genuine_eval: Dict[str, List[Path]] = field(default_factory=dict)
    unknown_eval: Dict[str, List[Path]] = field(default_factory=dict)
    warnings: List[DatasetWarning] = field(default_factory=list)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _list_images(folder: Path) -> List[Path]:
    if not folder.is_dir():
        return []
    return sorted(p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS)


def is_face_crop_sufficient_quality(
    face_crop: Optional[np.ndarray],
    bbox: Optional[Sequence[int]] = None,
    min_size: int = 28,
    min_blur_var: float = 25.0,
) -> bool:
    """Matches production quality gate without importing or modifying main.py."""
    if face_crop is None or face_crop.size == 0:
        return False
    h, w = face_crop.shape[:2]
    if h < min_size or w < min_size:
        return False
    if bbox is not None and len(bbox) >= 4 and (bbox[2] < min_size or bbox[3] < min_size):
        return False
    gray = cv2.cvtColor(face_crop, cv2.COLOR_BGR2GRAY) if face_crop.ndim == 3 else face_crop
    return float(cv2.Laplacian(gray, cv2.CV_64F).var()) >= min_blur_var


def load_and_split_dataset(dataset_dir: Path, enroll_count: int = 2) -> DatasetSplit:
    """Validate structure, detect duplicates, and split genuine images into enroll vs eval."""
    split = DatasetSplit()
    genuine_dir = dataset_dir / "genuine"
    unknown_dir = dataset_dir / "unknown"

    if not genuine_dir.is_dir():
        split.warnings.append(DatasetWarning("MISSING_GENUINE_DIR", "No genuine/ directory found."))
    else:
        for person_dir in sorted(p for p in genuine_dir.iterdir() if p.is_dir()):
            imgs = _list_images(person_dir)
            if len(imgs) < 2:
                split.warnings.append(
                    DatasetWarning("INSUFFICIENT_ENROLLMENT", "One or more identities have < 2 images.")
                )
                continue
            k = max(1, min(enroll_count, len(imgs) - 1))
            enr = imgs[:k]
            evl = imgs[k:]
            enr_hashes = {_sha256_file(p) for p in enr}
            dedup_evl = []
            for p in evl:
                if _sha256_file(p) in enr_hashes:
                    split.warnings.append(
                        DatasetWarning("DUPLICATE_ACROSS_SPLIT", "Duplicate image detected across enroll/eval split.")
                    )
                else:
                    dedup_evl.append(p)
            if not dedup_evl:
                split.warnings.append(
                    DatasetWarning("INSUFFICIENT_EVAL", "An identity has no unique evaluation images after deduplication.")
                )
                continue
            split.enrollment[person_dir.name] = enr
            split.genuine_eval[person_dir.name] = dedup_evl

    if not unknown_dir.is_dir():
        split.warnings.append(DatasetWarning("MISSING_UNKNOWN_DIR", "No unknown/ directory found."))
    else:
        for subj_dir in sorted(p for p in unknown_dir.iterdir() if p.is_dir()):
            if subj_dir.name in split.enrollment:
                split.warnings.append(
                    DatasetWarning("IDENTITY_OVERLAP", "An unknown subject ID matches an enrolled identity ID.")
                )
                continue
            imgs = _list_images(subj_dir)
            if imgs:
                split.unknown_eval[subj_dir.name] = imgs

    if len(split.enrollment) < 1:
        split.warnings.append(DatasetWarning("NO_ENROLLED_IDENTITIES", "Dataset has zero valid enrolled identities."))
    if len(split.unknown_eval) < 2:
        split.warnings.append(DatasetWarning("FEW_UNKNOWN_IDENTITIES", "Fewer than 2 unknown identities available."))
    return split


def cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
    na = float(np.linalg.norm(a))
    nb = float(np.linalg.norm(b))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return float(np.dot(a, b) / (na * nb))


def compute_threshold_metrics(
    genuine_scores: Sequence[Tuple[bool, float]],
    impostor_scores: Sequence[float],
    thresholds: Sequence[float] = THRESHOLDS,
) -> List[Dict[str, float]]:
    """Compute aggregate TAR, FRR, FAR, unknown rejection rate, and accuracy per threshold.

    genuine_scores: list of (matched_correct_identity, best_score)
    impostor_scores: list of best_score for unknown-subject images
    """
    results: List[Dict[str, float]] = []
    n_gen = len(genuine_scores)
    n_imp = len(impostor_scores)
    total = n_gen + n_imp

    for th in thresholds:
        ta = sum(1 for correct, sc in genuine_scores if correct and sc >= th)
        fr = n_gen - ta
        fa = sum(1 for sc in impostor_scores if sc >= th)
        ur = n_imp - fa
        tar = ta / n_gen if n_gen else 0.0
        frr = fr / n_gen if n_gen else 0.0
        far = fa / n_imp if n_imp else 0.0
        urr = ur / n_imp if n_imp else 0.0
        acc = (ta + ur) / total if total else 0.0
        results.append(
            {
                "threshold": th,
                "tar": round(tar, 4),
                "frr": round(frr, 4),
                "far": round(far, 4),
                "unknown_rejection_rate": round(urr, 4),
                "accuracy": round(acc, 4),
                "true_accepts": ta,
                "false_rejects": fr,
                "false_accepts": fa,
                "unknown_rejects": ur,
            }
        )
    return results


def _extract_embedding(
    image_path: Path,
    detector: cv2.FaceDetectorYN,
    recognizer: cv2.FaceRecognizerSF,
) -> Tuple[Optional[np.ndarray], float, Optional[str]]:
    img = cv2.imread(str(image_path))
    if img is None or img.size == 0:
        return None, 0.0, "UNREADABLE_IMAGE"
    t0 = time.perf_counter()
    h, w = img.shape[:2]
    detector.setInputSize((w, h))
    _, faces = detector.detect(img)
    if faces is None or len(faces) == 0:
        return None, (time.perf_counter() - t0) * 1000.0, "NO_FACE"
    best = max(faces, key=lambda f: float(f[2] * f[3]))
    x, y, bw, bh = [max(0, int(v)) for v in best[:4]]
    crop = img[y : min(h, y + bh), x : min(w, x + bw)]
    if not is_face_crop_sufficient_quality(crop, (x, y, bw, bh)):
        return None, (time.perf_counter() - t0) * 1000.0, "LOW_QUALITY"
    aligned = recognizer.alignCrop(img, best)
    feat = recognizer.feature(aligned)
    norm = float(np.linalg.norm(feat))
    if norm == 0.0:
        return None, (time.perf_counter() - t0) * 1000.0, "ZERO_EMBEDDING"
    emb = (feat.flatten() / norm).astype(np.float32)
    return emb, (time.perf_counter() - t0) * 1000.0, None


def evaluate_dataset(dataset_dir: Path, models_dir: Path) -> Dict[str, object]:
    yunet_path = models_dir / "face_detection_yunet_2023mar.onnx"
    sface_path = models_dir / "face_recognition_sface_2021dec.onnx"
    if not yunet_path.is_file() or not sface_path.is_file():
        raise FileNotFoundError("Required YuNet/SFace ONNX model files not found in models directory.")

    detector = cv2.FaceDetectorYN.create(str(yunet_path), "", (320, 240))
    recognizer = cv2.FaceRecognizerSF.create(str(sface_path), "")
    split = load_and_split_dataset(dataset_dir)

    templates: Dict[str, np.ndarray] = {}
    skipped: Dict[str, int] = {}
    latencies: List[float] = []

    for emp_id, paths in split.enrollment.items():
        embs = []
        for p in paths:
            emb, ms, err = _extract_embedding(p, detector, recognizer)
            if emb is not None:
                embs.append(emb)
                latencies.append(ms)
            elif err:
                skipped[err] = skipped.get(err, 0) + 1
        if embs:
            mean = np.mean(embs, axis=0)
            norm = float(np.linalg.norm(mean))
            if norm > 0.0:
                templates[emp_id] = (mean / norm).astype(np.float32)

    genuine_scores: List[Tuple[bool, float]] = []
    for emp_id, paths in split.genuine_eval.items():
        for p in paths:
            emb, ms, err = _extract_embedding(p, detector, recognizer)
            if emb is None:
                if err:
                    skipped[err] = skipped.get(err, 0) + 1
                continue
            latencies.append(ms)
            if not templates:
                continue
            best_id, best_sc = max(
                ((tid, cosine_similarity(emb, tvec)) for tid, tvec in templates.items()),
                key=lambda item: item[1],
            )
            genuine_scores.append((best_id == emp_id, best_sc))

    impostor_scores: List[float] = []
    for _, paths in split.unknown_eval.items():
        for p in paths:
            emb, ms, err = _extract_embedding(p, detector, recognizer)
            if emb is None:
                if err:
                    skipped[err] = skipped.get(err, 0) + 1
                continue
            latencies.append(ms)
            if not templates:
                continue
            best_sc = max(cosine_similarity(emb, tvec) for tvec in templates.values())
            impostor_scores.append(best_sc)

    sweep = compute_threshold_metrics(genuine_scores, impostor_scores)
    mean_ms = round(float(np.mean(latencies)), 2) if latencies else 0.0
    p95_ms = round(float(np.percentile(latencies, 95)), 2) if latencies else 0.0

    return {
        "enrolled_identities": len(templates),
        "unknown_identities": len(split.unknown_eval),
        "genuine_samples_evaluated": len(genuine_scores),
        "unknown_samples_evaluated": len(impostor_scores),
        "skipped_counts": skipped,
        "latency_ms": {"mean": mean_ms, "p95": p95_ms},
        "warnings": [{"code": w.code, "message": w.message} for w in split.warnings],
        "threshold_sweep": sweep,
    }


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Offline YuNet + SFace recognition evaluation")
    parser.add_argument("--dataset", required=True, type=Path, help="Path to labeled eval dataset")
    parser.add_argument(
        "--models-dir",
        type=Path,
        default=Path(__file__).resolve().parent.parent / "models",
        help="Directory containing YuNet and SFace ONNX models",
    )
    parser.add_argument("--json-out", type=Path, default=None, help="Optional aggregate JSON report path")
    args = parser.parse_args(argv)

    report = evaluate_dataset(args.dataset, args.models_dir)
    print(f"Enrolled identities: {report['enrolled_identities']}")
    print(f"Unknown identities:  {report['unknown_identities']}")
    print(f"Genuine evaluated:   {report['genuine_samples_evaluated']}")
    print(f"Unknown evaluated:   {report['unknown_samples_evaluated']}")
    print(f"Latency (ms):        mean={report['latency_ms']['mean']} p95={report['latency_ms']['p95']}")
    if report["warnings"]:
        print("Warnings:")
        for w in report["warnings"]:
            print(f"  - [{w['code']}] {w['message']}")
    print("\nThreshold |   TAR  |   FRR  |   FAR  | UnkRej |  Acc")
    for row in report["threshold_sweep"]:
        print(
            f"  {row['threshold']:<6}  | {row['tar']:6.4f} | {row['frr']:6.4f} |"
            f" {row['far']:6.4f} | {row['unknown_rejection_rate']:6.4f} | {row['accuracy']:6.4f}"
        )
    if args.json_out:
        args.json_out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())

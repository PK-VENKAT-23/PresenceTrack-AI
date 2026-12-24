"""Unit tests for AES-256-GCM CameraSecretVault (M1 Stage 2)."""

import base64
import os
import pytest

from camera.secret_vault import CameraSecretVault, EncryptedSecretRecord, SecretVaultError


def _b64_key() -> str:
    return base64.b64encode(os.urandom(32)).decode("ascii")


def test_vault_encrypt_decrypt_roundtrip():
    vault = CameraSecretVault.from_env({"CAMERA_SECRET_KEY": _b64_key()})
    rec = vault.encrypt_payload(
        "ESP32-CAM-02-SOUTH",
        {"rtsp_url": "rtsp://admin:secret@192.168.1.50:554/stream1"},
    )
    assert "secret" not in rec.encrypted_payload
    dec = vault.decrypt_payload(rec)
    assert dec["rtsp_url"] == "rtsp://admin:secret@192.168.1.50:554/stream1"


def test_vault_fails_closed_on_missing_or_invalid_key():
    with pytest.raises(SecretVaultError, match="not configured"):
        CameraSecretVault.from_env({})
    with pytest.raises(SecretVaultError, match="32 bytes"):
        CameraSecretVault.from_env({"CAMERA_SECRET_KEY": base64.b64encode(b"short").decode("ascii")})


def test_vault_rejects_tampered_tag_and_aad_mismatch():
    vault = CameraSecretVault.from_env({"CAMERA_SECRET_KEY": _b64_key()})
    rec = vault.encrypt_payload("ESP32-CAM-02-SOUTH", {"rtsp_url": "rtsp://10.0.0.5/1"})

    # Tamper auth_tag
    bad_tag = base64.b64encode(b"\x00" * 16).decode("ascii")
    with pytest.raises(SecretVaultError, match="decryption or authentication failed"):
        vault.decrypt_payload(
            EncryptedSecretRecord(
                camera_id=rec.camera_id,
                encrypted_payload=rec.encrypted_payload,
                nonce=rec.nonce,
                auth_tag=bad_tag,
                key_version=rec.key_version,
            )
        )

    # AAD camera_id mismatch
    with pytest.raises(SecretVaultError, match="decryption or authentication failed"):
        vault.decrypt_payload(
            EncryptedSecretRecord(
                camera_id="ESP32-CAM-03-EAST",
                encrypted_payload=rec.encrypted_payload,
                nonce=rec.nonce,
                auth_tag=rec.auth_tag,
                key_version=rec.key_version,
            )
        )


def test_vault_key_rotation():
    k1 = _b64_key()
    k2 = _b64_key()
    vault = CameraSecretVault.from_env(
        {"CAMERA_SECRET_KEY_V1": k1, "CAMERA_SECRET_KEY_V2": k2}
    )
    old_rec = vault.encrypt_payload("ESP32-CAM-02-SOUTH", {"rtsp_url": "rtsp://10.0.0.5/1"}, key_version=1)
    assert old_rec.key_version == 1

    rotated = vault.rotate_record(old_rec)
    assert rotated.key_version == 2
    assert vault.decrypt_payload(rotated)["rtsp_url"] == "rtsp://10.0.0.5/1"

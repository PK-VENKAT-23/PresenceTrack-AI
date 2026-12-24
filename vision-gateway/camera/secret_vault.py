"""AES-256-GCM Encrypted Credential Vault for Camera Sources (M1 Stage 2).

- 32-byte key decoded from base64 environment configuration (`CAMERA_SECRET_KEY`).
- 12-byte CSPRNG nonce (`os.urandom(12)`).
- 16-byte authentication tag.
- AAD binds ciphertext to `f"{camera_id}:{key_version}"`.
- Supports versioned key rotation (`CAMERA_SECRET_KEY_V1`, `V2`, etc.).
- Fails closed when key is missing or invalid.
"""

from __future__ import annotations

import base64
from dataclasses import dataclass
import json
import os
from typing import Any, Dict, Mapping, Optional

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


class SecretVaultError(RuntimeError):
    """Raised when encryption/decryption or key validation fails."""


@dataclass(frozen=True)
class EncryptedSecretRecord:
    camera_id: str
    encrypted_payload: str
    nonce: str
    auth_tag: str
    key_version: int


def _decode_key(b64_key: str) -> bytes:
    try:
        raw = base64.b64decode(b64_key.strip(), validate=True)
    except Exception as exc:
        raise SecretVaultError("Invalid base64 encoding for CAMERA_SECRET_KEY") from exc
    if len(raw) != 32:
        raise SecretVaultError(f"CAMERA_SECRET_KEY must decode to 32 bytes, got {len(raw)}")
    return raw


class CameraSecretVault:
    """Versioned AES-256-GCM credential vault."""

    def __init__(
        self,
        keys_by_version: Mapping[int, bytes],
        active_version: int = 1,
    ) -> None:
        if not keys_by_version:
            raise SecretVaultError("No encryption keys configured; failing closed")
        if active_version not in keys_by_version:
            raise SecretVaultError(f"Active key version {active_version} not found")
        for ver, key in keys_by_version.items():
            if len(key) != 32:
                raise SecretVaultError(f"Key version {ver} must be 32 bytes")
        self._keys = dict(keys_by_version)
        self._active_version = active_version

    @classmethod
    def from_env(cls, env: Optional[Mapping[str, str]] = None) -> "CameraSecretVault":
        source = env if env is not None else os.environ
        keys: Dict[int, bytes] = {}
        primary = source.get("CAMERA_SECRET_KEY")
        if primary:
            keys[1] = _decode_key(primary)

        for k, v in source.items():
            if k.startswith("CAMERA_SECRET_KEY_V") and v:
                try:
                    ver = int(k.removeprefix("CAMERA_SECRET_KEY_V"))
                except ValueError as exc:
                    raise SecretVaultError(f"Invalid key version env var: {k}") from exc
                keys[ver] = _decode_key(v)

        if not keys:
            raise SecretVaultError("CAMERA_SECRET_KEY is not configured; failing closed")
        active = max(keys.keys())
        return cls(keys_by_version=keys, active_version=active)

    @staticmethod
    def _aad(camera_id: str, key_version: int) -> bytes:
        return f"{camera_id}:{key_version}".encode("utf-8")

    def encrypt_payload(
        self,
        camera_id: str,
        payload: Dict[str, Any],
        key_version: Optional[int] = None,
    ) -> EncryptedSecretRecord:
        ver = key_version if key_version is not None else self._active_version
        key = self._keys.get(ver)
        if key is None:
            raise SecretVaultError(f"Unknown key version: {ver}")

        nonce = os.urandom(12)
        plaintext = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
        ct_and_tag = AESGCM(key).encrypt(nonce, plaintext, self._aad(camera_id, ver))
        ciphertext, tag = ct_and_tag[:-16], ct_and_tag[-16:]

        return EncryptedSecretRecord(
            camera_id=camera_id,
            encrypted_payload=base64.b64encode(ciphertext).decode("ascii"),
            nonce=base64.b64encode(nonce).decode("ascii"),
            auth_tag=base64.b64encode(tag).decode("ascii"),
            key_version=ver,
        )

    def decrypt_payload(self, record: EncryptedSecretRecord) -> Dict[str, Any]:
        key = self._keys.get(record.key_version)
        if key is None:
            raise SecretVaultError(f"Missing key for version {record.key_version}")
        try:
            nonce = base64.b64decode(record.nonce, validate=True)
            ciphertext = base64.b64decode(record.encrypted_payload, validate=True)
            tag = base64.b64decode(record.auth_tag, validate=True)
            if len(nonce) != 12 or len(tag) != 16:
                raise SecretVaultError("Invalid nonce or auth_tag length")
            plaintext = AESGCM(key).decrypt(
                nonce,
                ciphertext + tag,
                self._aad(record.camera_id, record.key_version),
            )
            return json.loads(plaintext.decode("utf-8"))
        except SecretVaultError:
            raise
        except Exception as exc:
            raise SecretVaultError("Credential decryption or authentication failed") from exc

    def rotate_record(self, record: EncryptedSecretRecord) -> EncryptedSecretRecord:
        payload = self.decrypt_payload(record)
        return self.encrypt_payload(record.camera_id, payload, key_version=self._active_version)

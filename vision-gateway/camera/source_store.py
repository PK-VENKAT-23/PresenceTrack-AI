"""Persistent Camera Source Store & Atomic Adapter Reload (M1 Stage 5).

- Encrypts RTSP/ONVIF/NVR credentials with CameraSecretVault (AES-256-GCM).
- Validates destinations with validate_rtsp_destination() (SSRF & DNS-rebinding).
- Performs atomic per-camera adapter replacement in CameraAdapterRegistry.
- Never returns plaintext credentials or encrypted payloads to callers.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Any, Callable, Dict, List, Optional

from camera.adapters import CameraAdapterRegistry
from camera.frame_buffer import ALLOWED_CAMERA_IDS
from camera.network_guard import validate_rtsp_destination
from camera.rtsp_adapter import RtspCameraAdapter, RtspConfig, redact_rtsp_url
from camera.secret_vault import CameraSecretVault, EncryptedSecretRecord


@dataclass(frozen=True)
class CameraSourceRecord:
    id: str
    source_type: str
    assigned_zone_id: str
    enabled: bool = True
    nvr_id: Optional[str] = None
    channel_id: Optional[str] = None
    profile_name: Optional[str] = None
    redacted_endpoint: Optional[str] = None


class CameraSourceStore:
    """Manages camera metadata, encrypted secrets, and atomic adapter lifecycle."""

    def __init__(
        self,
        registry: CameraAdapterRegistry,
        vault: Optional[CameraSecretVault] = None,
        capture_factory: Optional[Callable[[str], Any]] = None,
        supabase_client: Optional[Any] = None,
    ) -> None:
        self._registry = registry
        self._vault = vault
        self._capture_factory = capture_factory
        self._supabase = supabase_client
        self._records: Dict[str, CameraSourceRecord] = {}
        self._secrets: Dict[str, EncryptedSecretRecord] = {}

    def load_from_supabase(self, start_adapters: bool = True) -> Dict[str, Any]:
        """Load enabled camera_sources and encrypted secrets from Supabase service_role."""
        if self._supabase is None:
            return {"status": "no_client", "loaded": 0, "errors": {}}
        try:
            meta_res = self._supabase.table("camera_sources").select("*").eq("enabled", True).execute()
            sec_res = self._supabase.table("camera_source_secrets").select("*").execute()
        except Exception as exc:
            msg = str(exc)
            if "does not exist" in msg or "42P01" in msg:
                return {"status": "schema_not_ready", "loaded": 0, "errors": {"schema": msg}}
            return {"status": "db_error", "loaded": 0, "errors": {"db": msg}}

        secrets_by_id = {row["camera_id"]: row for row in (sec_res.data or [])}
        loaded = 0
        errors: Dict[str, str] = {}
        vault = self._require_vault()

        for row in meta_res.data or []:
            cam_id = row["id"]
            try:
                sec = secrets_by_id.get(cam_id)
                if sec is None:
                    raise KeyError(f"Missing encrypted secret for {cam_id}")
                enc_rec = EncryptedSecretRecord(
                    camera_id=cam_id,
                    encrypted_payload=sec["encrypted_payload"],
                    nonce=sec["nonce"],
                    auth_tag=sec["auth_tag"],
                    key_version=int(sec.get("key_version", 1)),
                )
                payload = vault.decrypt_payload(enc_rec)
                rtsp_url = payload["rtsp_url"]
                validate_rtsp_destination(rtsp_url)

                self._records[cam_id] = CameraSourceRecord(
                    id=cam_id,
                    source_type=row["source_type"],
                    assigned_zone_id=row["assigned_zone_id"],
                    enabled=bool(row.get("enabled", True)),
                    nvr_id=row.get("nvr_id"),
                    channel_id=row.get("channel_id"),
                    profile_name=row.get("profile_name"),
                    redacted_endpoint=row.get("redacted_endpoint"),
                )
                self._secrets[cam_id] = enc_rec

                adapter = RtspCameraAdapter(
                    camera_id=cam_id,
                    config=RtspConfig(rtsp_url=rtsp_url, assigned_zone=row["assigned_zone_id"]),
                    capture_factory=self._capture_factory,
                )
                self._registry.register(adapter)
                if start_adapters:
                    adapter.start()
                loaded += 1
            except Exception as exc:
                errors[cam_id] = str(exc)

        return {"status": "ok", "loaded": loaded, "errors": errors}

    def _require_vault(self) -> CameraSecretVault:
        if self._vault is None:
            self._vault = CameraSecretVault.from_env()
        return self._vault

    def _stop_existing_adapter(self, camera_id: str) -> None:
        existing = self._registry.get(camera_id)
        if existing is not None:
            try:
                existing.stop()
            except Exception:
                pass

    def register_rtsp_camera(
        self,
        camera_id: str,
        rtsp_url: str,
        assigned_zone_id: str,
        source_type: str = "rtsp",
        enabled: bool = True,
        nvr_id: Optional[str] = None,
        channel_id: Optional[str] = None,
        profile_name: Optional[str] = None,
        start_adapter: bool = True,
    ) -> CameraSourceRecord:
        if camera_id not in ALLOWED_CAMERA_IDS:
            raise ValueError(f"Unauthorized camera_id: {camera_id}")
        validate_rtsp_destination(rtsp_url)
        vault = self._require_vault()

        secret_rec = vault.encrypt_payload(camera_id, {"rtsp_url": rtsp_url})
        redacted = redact_rtsp_url(rtsp_url)
        record = CameraSourceRecord(
            id=camera_id,
            source_type=source_type,
            assigned_zone_id=assigned_zone_id,
            enabled=enabled,
            nvr_id=nvr_id,
            channel_id=channel_id,
            profile_name=profile_name,
            redacted_endpoint=redacted,
        )

        self._stop_existing_adapter(camera_id)
        self._records[camera_id] = record
        self._secrets[camera_id] = secret_rec

        if enabled:
            adapter = RtspCameraAdapter(
                camera_id=camera_id,
                config=RtspConfig(rtsp_url=rtsp_url, assigned_zone=assigned_zone_id),
                capture_factory=self._capture_factory,
            )
            self._registry.register(adapter)
            if start_adapter:
                adapter.start()
        return record

    def set_enabled(self, camera_id: str, enabled: bool, start_adapter: bool = True) -> CameraSourceRecord:
        rec = self._records.get(camera_id)
        if rec is None:
            raise KeyError(f"Unknown camera_id: {camera_id}")
        updated = replace(rec, enabled=enabled)
        self._records[camera_id] = updated

        if not enabled:
            self._stop_existing_adapter(camera_id)
        else:
            secret = self._secrets.get(camera_id)
            if secret is not None:
                payload = self._require_vault().decrypt_payload(secret)
                adapter = RtspCameraAdapter(
                    camera_id=camera_id,
                    config=RtspConfig(rtsp_url=payload["rtsp_url"], assigned_zone=updated.assigned_zone_id),
                    capture_factory=self._capture_factory,
                )
                self._registry.register(adapter)
                if start_adapter:
                    adapter.start()
        return updated

    def assign_zone(self, camera_id: str, assigned_zone_id: str) -> CameraSourceRecord:
        rec = self._records.get(camera_id)
        if rec is None:
            raise KeyError(f"Unknown camera_id: {camera_id}")
        updated = replace(rec, assigned_zone_id=assigned_zone_id)
        self._records[camera_id] = updated
        return updated

    def delete_camera(self, camera_id: str) -> None:
        self._stop_existing_adapter(camera_id)
        self._records.pop(camera_id, None)
        self._secrets.pop(camera_id, None)

    def list_redacted(self) -> List[Dict[str, Any]]:
        return [
            {
                "id": r.id,
                "source_type": r.source_type,
                "assigned_zone_id": r.assigned_zone_id,
                "enabled": r.enabled,
                "nvr_id": r.nvr_id,
                "channel_id": r.channel_id,
                "profile_name": r.profile_name,
                "redacted_endpoint": r.redacted_endpoint,
            }
            for r in self._records.values()
        ]

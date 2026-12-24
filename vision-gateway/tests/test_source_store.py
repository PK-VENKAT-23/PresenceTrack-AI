"""Unit tests for CameraSourceStore Supabase persistence & reload (Stage 1)."""

import base64
import os
from types import SimpleNamespace

from camera.adapters import CameraAdapterRegistry
from camera.secret_vault import CameraSecretVault
from camera.source_store import CameraSourceStore


def _vault():
    return CameraSecretVault.from_env({"CAMERA_SECRET_KEY": base64.b64encode(os.urandom(32)).decode()})


def test_load_from_supabase_reports_schema_not_ready():
    class MissingSchemaTable:
        def select(self, *_a):
            return self

        def eq(self, *_a):
            return self

        def execute(self):
            raise RuntimeError('relation "public.camera_sources" does not exist (42P01)')

    fake_sb = SimpleNamespace(table=lambda _name: MissingSchemaTable())
    store = CameraSourceStore(CameraAdapterRegistry(), vault=_vault(), supabase_client=fake_sb)
    res = store.load_from_supabase(start_adapters=False)
    assert res["status"] == "schema_not_ready"
    assert res["loaded"] == 0


def test_load_from_supabase_decrypts_and_registers_enabled_cameras():
    vault = _vault()
    enc = vault.encrypt_payload("ESP32-CAM-02-SOUTH", {"rtsp_url": "rtsp://admin:pw@192.168.1.50:554/1"})

    tables = {
        "camera_sources": [
            {
                "id": "ESP32-CAM-02-SOUTH",
                "source_type": "rtsp",
                "assigned_zone_id": "CORRIDOR_TRANSIT",
                "enabled": True,
                "redacted_endpoint": "rtsp://***:***@192.168.1.50:554/1",
            }
        ],
        "camera_source_secrets": [
            {
                "camera_id": enc.camera_id,
                "encrypted_payload": enc.encrypted_payload,
                "nonce": enc.nonce,
                "auth_tag": enc.auth_tag,
                "key_version": enc.key_version,
            }
        ],
    }

    class FakeQuery:
        def __init__(self, rows):
            self._rows = rows

        def select(self, *_a):
            return self

        def eq(self, *_a):
            return self

        def execute(self):
            return SimpleNamespace(data=self._rows)

    fake_sb = SimpleNamespace(table=lambda name: FakeQuery(tables[name]))
    reg = CameraAdapterRegistry()
    store = CameraSourceStore(reg, vault=vault, supabase_client=fake_sb)
    res = store.load_from_supabase(start_adapters=False)

    assert res["status"] == "ok"
    assert res["loaded"] == 1
    assert reg.get("ESP32-CAM-02-SOUTH") is not None

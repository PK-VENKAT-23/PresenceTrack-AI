import { useState } from "react";
import { Modal } from "@/components/presence/layout/Modal";
import { listCameraAssignments, listZones } from "@/lib/zone-config";

export interface CameraSourceModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (payload: {
    cameraId: string;
    sourceType: "rtsp" | "onvif_rtsp" | "nvr_channel";
    assignedZoneId: string;
    rtspUrl: string;
  }) => Promise<void>;
}

export function CameraSourceModal({ open, onClose, onSubmit }: CameraSourceModalProps) {
  const cameras = listCameraAssignments();
  const zones = listZones();
  const [cameraId, setCameraId] = useState(cameras[1]?.cameraId ?? "ESP32-CAM-02-SOUTH");
  const [sourceType, setSourceType] = useState<"rtsp" | "onvif_rtsp" | "nvr_channel">("rtsp");
  const [assignedZoneId, setAssignedZoneId] = useState(zones[0]?.id ?? "WORKSPACE_FLOOR");
  const [rtspUrl, setRtspUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!rtspUrl.trim().toLowerCase().startsWith("rtsp")) {
      setError("Stream URL must use rtsp:// or rtsps://");
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit({
        cameraId,
        sourceType,
        assignedZoneId,
        rtspUrl: rtspUrl.trim(),
      });
      setRtspUrl("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to register camera source");
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) return null;

  return (
    <Modal onClose={onClose} labelledBy="camera-source-modal-title">
      <h3 id="camera-source-modal-title" className="mb-3 text-sm font-semibold text-umbra">
        Register External Camera Source
      </h3>
      <form onSubmit={handleSubmit} className="space-y-3 text-xs">
        <div>
          <label className="mb-1 block font-medium text-umbra">Camera Slot</label>
          <select
            value={cameraId}
            onChange={(e) => setCameraId(e.target.value)}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs"
          >
            {cameras.map((c) => (
              <option key={c.cameraId} value={c.cameraId}>
                {c.cameraId}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="mb-1 block font-medium text-umbra">Source Type</label>
          <select
            value={sourceType}
            onChange={(e) => setSourceType(e.target.value as "rtsp" | "onvif_rtsp" | "nvr_channel")}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs"
          >
            <option value="rtsp">RTSP IP Camera</option>
            <option value="onvif_rtsp">ONVIF-Resolved RTSP</option>
            <option value="nvr_channel">NVR RTSP Channel</option>
          </select>
        </div>

        <div>
          <label className="mb-1 block font-medium text-umbra">Assigned Zone</label>
          <select
            value={assignedZoneId}
            onChange={(e) => setAssignedZoneId(e.target.value)}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs"
          >
            {zones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.label} ({z.category})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="mb-1 block font-medium text-umbra">
            RTSP Stream URL (encrypted server-side; never displayed again)
          </label>
          <input
            type="password"
            value={rtspUrl}
            onChange={(e) => setRtspUrl(e.target.value)}
            placeholder="rtsp://user:password@192.168.1.50:554/stream1"
            autoComplete="off"
            required
            className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs"
          />
        </div>

        {error && <p className="text-rose-600">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border px-3 py-1.5 text-xs text-sage hover:bg-muted"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            {submitting ? "Registering..." : "Register Camera"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { isNodeLive, ZONE_LABELS, type Esp32Node } from "@/lib/ambient";
import {
  assignExternalCameraZone,
  deleteExternalCameraSource,
  registerExternalCameraSource,
  toggleExternalCameraEnabled,
} from "@/lib/camera.functions";
import { getZoneDefinition, listCameraAssignments, listZones } from "@/lib/zone-config";
import { CameraSourceModal } from "@/components/presence/admin/CameraSourceModal";
import { cn } from "@/lib/utils";

/** Edge node attestation tiles: heartbeat-based liveness. */
export function HardwareNodeGrid({ nodes }: { nodes: Esp32Node[] }) {
  const [modalOpen, setModalOpen] = useState(false);
  const registerCamera = useServerFn(registerExternalCameraSource);
  const toggleCamera = useServerFn(toggleExternalCameraEnabled);
  const reassignZone = useServerFn(assignExternalCameraZone);
  const deleteCamera = useServerFn(deleteExternalCameraSource);
  const zones = listZones();
  if (nodes.length === 0)
    return <div className="p-6 text-center text-sm text-sage">No edge nodes registered.</div>;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {nodes.map((node) => {
        const isNorthCamera = node.id === "ESP32-CAM-01-NORTH";
        const live = isNorthCamera ? isNodeLive(node) : false;
        return (
          <div key={node.id} className="rounded-xl border border-border bg-card p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="truncate text-sm font-semibold text-umbra">{node.id}</span>
              <span
                className={cn(
                  "pill",
                  live
                    ? "bg-success-soft text-success-strong"
                    : "bg-warning-soft text-warning-strong",
                )}
              >
                {live ? "VERIFIED" : !isNorthCamera ? "Standby – Expansion Slot" : "OFFLINE"}
              </span>
            </div>
            <div className="mb-1 truncate text-xs text-sage">{node.boundary_name}</div>
            <div className="mb-3 text-xxs text-sage">
              {ZONE_LABELS[node.zone_a]} → {ZONE_LABELS[node.zone_b]}
            </div>
            <div className="space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-sage">FPS</span>
                <span className="font-mono">{node.fps}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-sage">Last heartbeat</span>
                <span className="font-mono">
                  {node.last_ping ? new Date(node.last_ping).toLocaleTimeString("en-IN") : "—"}
                </span>
              </div>
            </div>
          </div>
        );
      })}
      </div>
      <div className="mt-4 rounded-xl border border-border bg-card p-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-umbra">
            Enterprise Camera &amp; Zone Registry (Read-Only)
          </span>
          <div className="flex items-center gap-3">
            <span className="text-[11px] text-sage">
              Individual camera health shown only when physically commissioned
            </span>
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-umbra hover:bg-muted"
            >
              Add External Camera
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border/50 text-[10px] uppercase text-muted-foreground">
              <tr>
                <th className="py-1.5 pr-3">Camera ID</th>
                <th className="py-1.5 pr-3">Assigned Zone</th>
                <th className="py-1.5 pr-3">Category</th>
                <th className="py-1.5 pr-3">Attendance</th>
                <th className="py-1.5 pr-3">Commissioning</th>
                <th className="py-1.5 pr-3 text-right">Device Health</th>
                <th className="py-1.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="font-mono text-[11px]">
              {listCameraAssignments().map((cam) => {
                const zone = getZoneDefinition(cam.assignedZoneId);
                const node = nodes.find((n) => n.id === cam.cameraId);
                const isNorth = cam.cameraId === "ESP32-CAM-01-NORTH";
                const healthLabel =
                  isNorth && node
                    ? isNodeLive(node)
                      ? `LIVE (${node.fps} fps)`
                      : "OFFLINE"
                    : "UNCOMMISSIONED";
                return (
                  <tr key={cam.cameraId} className="border-b border-border/30 last:border-0">
                    <td className="py-1.5 pr-3 text-umbra">{cam.cameraId}</td>
                    <td className="py-1.5 pr-3 text-sage">{zone?.id ?? cam.assignedZoneId}</td>
                    <td className="py-1.5 pr-3 text-sage">{zone?.category ?? "—"}</td>
                    <td className="py-1.5 pr-3">
                      {zone?.qualifiesForAttendance ? "Qualifying" : "Non-Qualifying"}
                    </td>
                    <td className="py-1.5 pr-3">{cam.commissioningStatus}</td>
                    <td className="py-1.5 pr-3 text-right">{healthLabel}</td>
                    <td className="py-1.5 text-right">
                      {!isNorth && (
                        <div className="inline-flex items-center gap-1.5">
                          <select
                            aria-label={`Assign zone for ${cam.cameraId}`}
                            defaultValue={cam.assignedZoneId}
                            onChange={(e) => {
                              void reassignZone({
                                data: { cameraId: cam.cameraId, assignedZoneId: e.target.value },
                              });
                            }}
                            className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px]"
                          >
                            {zones.map((z) => (
                              <option key={z.id} value={z.id}>
                                {z.id}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => {
                              void toggleCamera({ data: { cameraId: cam.cameraId, enabled: true } });
                            }}
                            className="rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-muted"
                          >
                            Enable
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (window.confirm(`Remove external source ${cam.cameraId}?`)) {
                                void deleteCamera({ data: { cameraId: cam.cameraId } });
                              }
                            }}
                            className="rounded border border-rose-300 px-1.5 py-0.5 text-[10px] text-rose-700 hover:bg-rose-50"
                          >
                            Delete
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      <CameraSourceModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onSubmit={async (payload) => {
          await registerCamera({ data: payload });
        }}
      />
    </div>
  );
}

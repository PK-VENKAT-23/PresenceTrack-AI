import { createFileRoute, redirect } from "@tanstack/react-router";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Settings, ShieldCheck, Activity } from "lucide-react";
import { isNodeLive } from "@/lib/ambient";
import { canAccessEnclave, enclavePathFor } from "@/lib/enclaves";
import { liveTelemetryQuery, nodesQuery, recentTransitsQuery } from "@/lib/queries";
import { getCameraStatus } from "@/lib/camera.functions";
import { useRealtimeRefresh } from "@/hooks/use-realtime";
import { Esp32StreamGrid } from "@/components/presence/security/Esp32StreamGrid";
import { Esp32CameraControlCard } from "@/components/presence/security/Esp32CameraControlCard";
import { CameraConfigModal } from "@/components/presence/security/CameraConfigModal";
import { LiveTransitFeed } from "@/components/presence/security/LiveTransitFeed";
import { UnknownDetectionsList } from "@/components/presence/security/UnknownDetectionsList";
import { playTransitBlip } from "@/lib/sound-engine";

export const Route = createFileRoute("/_authenticated/enclave/security")({
  head: () => ({
    meta: [
      { title: "Physical Security Console — PresenceTrack AI" },
      {
        name: "description",
        content: "ESP32-CAM node matrix, boundary configuration and live optical transit stream.",
      },
      { property: "og:title", content: "Physical Security Console — PresenceTrack AI" },
      {
        property: "og:description",
        content: "ESP32-CAM node matrix, boundary configuration and live optical transit stream.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  beforeLoad: ({ context }) => {
    if (!canAccessEnclave(context.role, "security"))
      throw redirect({ to: enclavePathFor(context.role) });
  },
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(nodesQuery()),
      context.queryClient.ensureQueryData(recentTransitsQuery()),
    ]);
  },
  component: SecurityEnclave,
});

function SecurityEnclave() {
  const { data: nodes } = useSuspenseQuery(nodesQuery());
  const { data: transits } = useSuspenseQuery(recentTransitsQuery());
  const { data: telemetry } = useQuery(liveTelemetryQuery());
  const queryClient = useQueryClient();
  const [showConfig, setShowConfig] = useState(false);
  const [clearedAt, setClearedAt] = useState<number | null>(null);

  useRealtimeRefresh("esp32_camera_nodes", [["nodes"]]);
  useRealtimeRefresh("passive_transits", [["transits", "recent"]], { onInsert: playTransitBlip });
  useRealtimeRefresh("unknown_detections", [["unknown_detections"]]);

  const online = nodes.filter((n) => n.id === "ESP32-CAM-01-NORTH" && isNodeLive(n)).length;
  const activeNode =
    nodes.find((n) => n.id === "ESP32-CAM-01-NORTH" && isNodeLive(n)) ??
    nodes.find((n) => isNodeLive(n)) ??
    nodes.find((n) => n.id === "ESP32-CAM-01-NORTH") ??
    nodes[0] ??
    null;
  const isNodeAttested = Boolean(
    activeNode && activeNode.id === "ESP32-CAM-01-NORTH" && isNodeLive(activeNode),
  );
  const { data: gatewayStatusRes } = useQuery({
    queryKey: ["camera", "gateway-status"],
    queryFn: () => getCameraStatus(),
    refetchInterval: 5000,
    staleTime: 4000,
  });
  const gwStatus = gatewayStatusRes?.status;
  const isGatewayStreamLive = Boolean(
    gwStatus?.is_camera_connected === true &&
      gwStatus?.is_stale === false &&
      gwStatus?.is_synthetic === false &&
      gwStatus?.recovery_status?.toUpperCase() === "LIVE",
  );
  const isTelemetryTimeStale = telemetry?.updated_at
    ? Date.now() - new Date(telemetry.updated_at).getTime() > 12000
    : false;
  const isStale = Boolean(telemetry?.is_stale) || isTelemetryTimeStale;
  // Separate physical stream availability (authoritative Gateway health) from Supabase node attestation.
  const isCameraLive = Boolean(isGatewayStreamLive || (isNodeAttested && !isStale));
  const feed = useMemo(
    () =>
      transits
        .filter((t) => clearedAt === null || new Date(t.timestamp).getTime() > clearedAt)
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
        .slice(0, 100),
    [transits, clearedAt],
  );

  return (
    <div className="space-y-6">
      <div className="glass-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-3">
            <span
              className={`h-3 w-3 rounded-full ${isCameraLive ? "bg-success" : "bg-warning"}`}
            />
            <span className="text-sm font-semibold text-umbra">
              {isCameraLive ? "1 / 1 Installed Camera Operational" : "0 / 1 Installed Camera Operational"}
            </span>
            <span className="font-mono text-xs text-sage">
              FPS: {telemetry?.actual_fps ?? nodes[0]?.fps ?? 15}
            </span>
          </div>
          <p className="text-xs text-sage">
            {isCameraLive
              ? "North Entrance camera is operating normally."
              : isStale
                ? "North Entrance camera stream is stale. Monitoring may be affected."
                : "The North Entrance camera is temporarily unavailable. Monitoring may be affected."}
          </p>
        </div>
        <button type="button" onClick={() => setShowConfig(true)} className="glass-btn">
          <Settings className="h-4 w-4" /> Configure IP nodes
        </button>
      </div>

      <section aria-label="Camera Infrastructure Summary" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="stat-card">
          <div className="stat-card-label">Installed Cameras</div>
          <div className="stat-card-value">1</div>
          <div className="text-xs text-sage">ESP32-CAM-01-NORTH (North Entrance)</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Operational Cameras</div>
          <div className="stat-card-value text-emerald-700">{isCameraLive ? 1 : 0}</div>
          <div className="text-xs text-sage">
            {isCameraLive ? "Live stream healthy" : "Not currently streaming"}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Requires Attention</div>
          <div className="stat-card-value">{isCameraLive ? 0 : 1}</div>
          <div className="text-xs text-sage">
            {isCameraLive ? "No active camera faults" : "Check power or Wi-Fi connection"}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Standby Expansion Slots</div>
          <div className="stat-card-value">{Math.max(0, nodes.length - 1)}</div>
          <div className="text-xs text-sage">SOUTH, EAST, SKY (Standby – Expansion Slot)</div>
        </div>
      </section>

      <div className="glass-card">
        <Esp32StreamGrid
          nodes={nodes}
          isLive={isCameraLive}
          isStale={isStale}
          recoveryStatus={telemetry?.recovery_status}
        />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        <div className="glass-card lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <span className="stat-card-label">Optical Perimeter Monitor</span>
            <span className="flex items-center gap-1 text-xs text-sage">
              <Activity className="h-3.5 w-3.5 text-success-strong" /> Matrix Active
            </span>
          </div>
          <Esp32CameraControlCard
            nodes={nodes}
            activeNode={activeNode}
            isNodeAttested={Boolean(isNodeAttested)}
            isCameraLive={isCameraLive}
            live={online}
            telemetry={telemetry}
            onRefreshTelemetry={() => {
              void queryClient.invalidateQueries({ queryKey: ["telemetry", "live"] });
              void queryClient.invalidateQueries({ queryKey: ["nodes"] });
            }}
          />
          <div className="mt-2 flex justify-between text-xs text-sage">
            <span
              className={
                isCameraLive ? "text-success-strong" : "text-warning-strong"
              }
            >
              {isCameraLive
                ? "Sensor stream connected"
                : "Awaiting hardware node heartbeat"}
            </span>
            <span className="font-mono">
              {telemetry?.active_tracks
                ? `${telemetry.active_tracks} track${telemetry.active_tracks > 1 ? "s" : ""} active`
                : "Real-time edge telemetry"}
            </span>
          </div>
        </div>

        <div className="space-y-3 lg:col-span-3">
          <h3 className="text-sm font-semibold text-umbra">
            Sub-millisecond optical transit stream
          </h3>
          <LiveTransitFeed
            transits={feed}
            onClear={() => {
              setClearedAt(Date.now());
            }}
          />
        </div>
      </div>

      {/* Unknown Detections & Alert Triage Feed */}
      <UnknownDetectionsList />

      <CameraConfigModal
        open={showConfig}
        onClose={() => setShowConfig(false)}
        nodes={nodes}
        onChanged={() => queryClient.invalidateQueries({ queryKey: ["nodes"] })}
      />
    </div>
  );
}

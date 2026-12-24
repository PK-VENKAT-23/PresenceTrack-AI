import { describe, expect, it } from "vitest";
import { calculateSpaceIntelligence } from "@/lib/space-intelligence";
import type { RawTransitEvent } from "@/lib/zone-presence";

function ev(overrides: Partial<RawTransitEvent> & { employeeId: string; timestamp: string; eventType: string }): RawTransitEvent {
  return {
    zoneTo: "WORKSPACE_FLOOR",
    ...overrides,
  };
}

describe("space-intelligence (M2)", () => {
  it("builds hourly heatmap, busy hour, and capacity utilization when capacity is provided", () => {
    const events: RawTransitEvent[] = [
      // 09:00–11:00 IST (03:30–05:30Z)
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER" }),
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T05:30:00.000Z", eventType: "ZONE_EXIT" }),
      // 10:00–11:00 IST (04:30–05:30Z)
      ev({ employeeId: "EMP-2", timestamp: "2026-12-10T04:30:00.000Z", eventType: "ZONE_ENTER" }),
      ev({ employeeId: "EMP-2", timestamp: "2026-12-10T05:30:00.000Z", eventType: "ZONE_EXIT" }),
    ];

    const res = calculateSpaceIntelligence(events, {
      capacityByZone: { WORKSPACE_FLOOR: 4 },
    });

    const ws = res.zoneUtilization.find((z) => z.zone === "WORKSPACE_FLOOR")!;
    expect(ws.peakVerifiedOccupancy).toBe(2);
    expect(ws.capacity).toBe(4);
    expect(ws.utilizationPercent).toBe(50);
    expect(ws.busyHour).toBe(9);
    expect(res.hourlyHeatmap.some((c) => c.hour === 9 && c.verifiedMinutes === 120)).toBe(true);
    expect(res.hourlyHeatmap.some((c) => c.hour === 10 && c.verifiedMinutes === 60)).toBe(true);
  });

  it("leaves capacity and utilizationPercent null when no capacity is configured", () => {
    const events: RawTransitEvent[] = [
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER" }),
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T04:30:00.000Z", eventType: "ZONE_EXIT" }),
    ];

    const res = calculateSpaceIntelligence(events);
    const ws = res.zoneUtilization[0]!;
    expect(ws.capacity).toBeNull();
    expect(ws.utilizationPercent).toBeNull();
  });

  it("excludes OPEN intervals from heatmap and propagates camera outage warnings", () => {
    const events: RawTransitEvent[] = [
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER", zoneTo: "CAFETERIA_LOUNGE" }),
    ];

    const res = calculateSpaceIntelligence(events, {
      cameraOutages: [
        {
          cameraId: "ESP32-CAM-01-NORTH",
          zone: "WORKSPACE_FLOOR",
          unavailableFrom: "2026-12-10T03:00:00.000Z",
          unavailableTo: "2026-12-10T04:00:00.000Z",
        },
      ],
    });

    expect(res.hourlyHeatmap).toHaveLength(0);
    expect(res.hasCameraOutage).toBe(true);
    expect(res.warnings.some((w) => w.toLowerCase().includes("outage"))).toBe(true);
  });
});

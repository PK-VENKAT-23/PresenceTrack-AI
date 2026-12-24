import { describe, expect, it } from "vitest";
import {
  calculateEmployeeDailyAnalytics,
  calculateEmployeeHistoricalAnalytics,
  calculateEmployeeZoneUtilization,
} from "@/lib/employee-analytics";
import { calculateZonePresence, type RawTransitEvent } from "@/lib/zone-presence";

function ev(overrides: Partial<RawTransitEvent> & { timestamp: string; eventType: string }): RawTransitEvent {
  return {
    employeeId: "EMP-1",
    zoneTo: "WORKSPACE_FLOOR",
    ...overrides,
  };
}

describe("employee-analytics (P4)", () => {
  it("computes zone duration, visit counts, average, and longest verified visit", () => {
    const events: RawTransitEvent[] = [
      ev({ timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE_FLOOR" }), // 09:00 IST
      ev({ timestamp: "2026-12-10T04:30:00.000Z", eventType: "ZONE_EXIT", zoneTo: "WORKSPACE_FLOOR" }), // 10:00 IST (60m)
      ev({ timestamp: "2026-12-10T05:00:00.000Z", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE_FLOOR" }), // 10:30 IST
      ev({ timestamp: "2026-12-10T07:00:00.000Z", eventType: "ZONE_EXIT", zoneTo: "WORKSPACE_FLOOR" }), // 12:30 IST (120m)
    ];

    const presence = calculateZonePresence(events, { timezone: "Asia/Kolkata" });
    const utilization = calculateEmployeeZoneUtilization(presence.intervals);

    expect(utilization).toHaveLength(1);
    const ws = utilization[0]!;
    expect(ws.zone).toBe("WORKSPACE_FLOOR");
    expect(ws.completedVisits).toBe(2);
    expect(ws.verifiedDurationMinutes).toBe(180);
    expect(ws.averageVisitMinutes).toBe(90);
    expect(ws.longestVerifiedVisitMinutes).toBe(120);
  });

  it("does not count open intervals as completed visits or verified duration", () => {
    const events: RawTransitEvent[] = [
      ev({ timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER", zoneTo: "CAFETERIA_LOUNGE" }),
    ];

    const daily = calculateEmployeeDailyAnalytics(events, "EMP-1", "2026-12-10", {
      reportingEnd: "2026-12-10T04:00:00.000Z",
    });

    const cafe = daily.zoneUtilization.find((z) => z.zone === "CAFETERIA_LOUNGE");
    expect(cafe).toBeDefined();
    expect(cafe?.completedVisits).toBe(0);
    expect(cafe?.openVisits).toBe(1);
    expect(cafe?.verifiedDurationMinutes).toBe(0);
    expect(cafe?.averageVisitMinutes).toBeNull();
    expect(daily.openSessionCount).toBe(1);
    expect(daily.totalVerifiedWorkspaceMinutes).toBe(0);
  });

  it("isolates employee data strictly to the requested employeeId", () => {
    const events: RawTransitEvent[] = [
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER" }),
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T04:00:00.000Z", eventType: "ZONE_EXIT" }),
      ev({ employeeId: "EMP-2", timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER" }),
      ev({ employeeId: "EMP-2", timestamp: "2026-12-10T08:30:00.000Z", eventType: "ZONE_EXIT" }),
    ];

    const daily = calculateEmployeeDailyAnalytics(events, "EMP-1", "2026-12-10");
    expect(daily.totalVerifiedWorkspaceMinutes).toBe(30);
    expect(daily.movementTimeline).toHaveLength(2);
  });

  it("reports camera outage warnings without fabricating absence", () => {
    const daily = calculateEmployeeDailyAnalytics([], "EMP-1", "2026-12-10", {
      cameraOutages: [
        {
          cameraId: "ESP32-CAM-01-NORTH",
          zone: "WORKSPACE_FLOOR",
          unavailableFrom: "2026-12-10T03:00:00.000Z",
          unavailableTo: "2026-12-10T05:00:00.000Z",
        },
      ],
    });

    expect(daily.hasCameraOutage).toBe(true);
    expect(daily.warnings.some((w) => w.toLowerCase().includes("outage"))).toBe(true);
  });

  it("computes historical daily trends, monthly average, and zone deltas across multiple zones", () => {
    const events: RawTransitEvent[] = [
      // Day 1: 60m workspace
      ev({ timestamp: "2026-12-09T03:30:00.000Z", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE_FLOOR" }),
      ev({ timestamp: "2026-12-09T04:30:00.000Z", eventType: "ZONE_EXIT", zoneTo: "WORKSPACE_FLOOR" }),
      // Day 2: 120m workspace + 30m cafeteria
      ev({ timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE_FLOOR" }),
      ev({ timestamp: "2026-12-10T05:30:00.000Z", eventType: "ZONE_EXIT", zoneTo: "WORKSPACE_FLOOR" }),
      ev({ timestamp: "2026-12-10T06:00:00.000Z", eventType: "ZONE_ENTER", zoneTo: "CAFETERIA_LOUNGE" }),
      ev({ timestamp: "2026-12-10T06:30:00.000Z", eventType: "ZONE_EXIT", zoneTo: "CAFETERIA_LOUNGE" }),
    ];

    const hist = calculateEmployeeHistoricalAnalytics(events, "EMP-1");
    expect(hist.activeDays).toBe(2);
    expect(hist.totalVerifiedWorkspaceMinutes).toBe(180);
    expect(hist.monthlyAverageWorkspaceMinutes).toBe(90);
    expect(hist.topZones[0]?.zone).toBe("WORKSPACE_FLOOR");

    const wsDelta = hist.zoneUtilizationChanges.find((c) => c.zone === "WORKSPACE_FLOOR");
    expect(wsDelta).toEqual({
      zone: "WORKSPACE_FLOOR",
      previousMinutes: 60,
      recentMinutes: 120,
      deltaMinutes: 60,
    });
  });

  it("handles duplicate events and Asia/Kolkata date boundaries conservatively", () => {
    const events: RawTransitEvent[] = [
      // 2026-12-09T19:00:00Z == 2026-12-10 00:30 IST
      ev({ timestamp: "2026-12-09T19:00:00.000Z", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE_FLOOR" }),
      ev({ timestamp: "2026-12-09T19:00:05.000Z", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE_FLOOR" }),
      ev({ timestamp: "2026-12-09T19:30:00.000Z", eventType: "ZONE_EXIT", zoneTo: "WORKSPACE_FLOOR" }),
    ];

    const daily = calculateEmployeeDailyAnalytics(events, "EMP-1", "2026-12-10", {
      duplicateToleranceSeconds: 15,
    });
    expect(daily.duplicateEventsSkipped).toBe(1);
    expect(daily.totalVerifiedWorkspaceMinutes).toBe(30);
    expect(daily.movementTimeline.every((m) => m.cameraId === null)).toBe(true);
  });
});

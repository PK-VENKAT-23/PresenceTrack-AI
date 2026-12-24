import { describe, expect, it } from "vitest";
import {
  calculateWorkforceIntelligence,
  summarizeDepartmentAttendance,
} from "@/lib/workforce-intelligence";
import type { RawTransitEvent } from "@/lib/zone-presence";

function ev(overrides: Partial<RawTransitEvent> & { employeeId: string; timestamp: string; eventType: string }): RawTransitEvent {
  return {
    zoneTo: "WORKSPACE_FLOOR",
    ...overrides,
  };
}

describe("workforce-intelligence (P5)", () => {
  it("computes zone occupancy, unique employees, average visit, and peak concurrent occupancy", () => {
    const events: RawTransitEvent[] = [
      // EMP-1: 09:00–11:00 IST (120m)
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER" }),
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T05:30:00.000Z", eventType: "ZONE_EXIT" }),
      // EMP-2: 10:00–12:00 IST (120m) — overlaps EMP-1 from 10:00–11:00
      ev({ employeeId: "EMP-2", timestamp: "2026-12-10T04:30:00.000Z", eventType: "ZONE_ENTER" }),
      ev({ employeeId: "EMP-2", timestamp: "2026-12-10T06:30:00.000Z", eventType: "ZONE_EXIT" }),
    ];

    const res = calculateWorkforceIntelligence(events);
    const ws = res.zoneOccupancy.find((z) => z.zone === "WORKSPACE_FLOOR")!;
    expect(ws).toBeDefined();
    expect(ws.verifiedEmployees).toBe(2);
    expect(ws.completedVisits).toBe(2);
    expect(ws.verifiedDurationMinutes).toBe(240);
    expect(ws.averageVisitMinutes).toBe(120);
    expect(ws.peakVerifiedOccupancy).toBe(2);
  });

  it("aggregates departments strictly from provided metadata and omits unknown employees", () => {
    const events: RawTransitEvent[] = [
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER" }),
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T04:30:00.000Z", eventType: "ZONE_EXIT" }),
      ev({ employeeId: "EMP-2", timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER" }),
      ev({ employeeId: "EMP-2", timestamp: "2026-12-10T05:30:00.000Z", eventType: "ZONE_EXIT" }),
      // EMP-3 has no department mapping
      ev({ employeeId: "EMP-3", timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER" }),
      ev({ employeeId: "EMP-3", timestamp: "2026-12-10T06:30:00.000Z", eventType: "ZONE_EXIT" }),
    ];

    const res = calculateWorkforceIntelligence(events, {
      departmentByEmployee: { "EMP-1": "Engineering", "EMP-2": "Operations" },
    });

    expect(res.departments).toHaveLength(2);
    expect(res.departments[0]?.department).toBe("Operations");
    expect(res.departments[0]?.verifiedWorkspaceMinutes).toBe(120);
    expect(res.departments[1]?.department).toBe("Engineering");
    expect(res.departments[1]?.verifiedWorkspaceMinutes).toBe(60);
  });

  it("never invents zone transitions when zoneFrom is missing", () => {
    const events: RawTransitEvent[] = [
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER", zoneFrom: null, zoneTo: "WORKSPACE_FLOOR" }),
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T04:00:00.000Z", eventType: "ZONE_ENTER", zoneFrom: "WORKSPACE_FLOOR", zoneTo: "CAFETERIA_LOUNGE" }),
    ];

    const res = calculateWorkforceIntelligence(events);
    expect(res.transitions).toEqual([
      { zoneFrom: "WORKSPACE_FLOOR", zoneTo: "CAFETERIA_LOUNGE", count: 1 },
    ]);
  });

  it("keeps open sessions out of verified occupancy and reports camera outage warnings", () => {
    const events: RawTransitEvent[] = [
      ev({ employeeId: "EMP-1", timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER", zoneTo: "CAFETERIA_LOUNGE" }),
    ];

    const res = calculateWorkforceIntelligence(events, {
      cameraOutages: [
        {
          cameraId: "ESP32-CAM-01-NORTH",
          zone: "WORKSPACE_FLOOR",
          unavailableFrom: "2026-12-10T03:00:00.000Z",
          unavailableTo: "2026-12-10T04:00:00.000Z",
        },
      ],
    });

    const cafe = res.zoneOccupancy.find((z) => z.zone === "CAFETERIA_LOUNGE")!;
    expect(cafe.openCount).toBe(1);
    expect(cafe.completedVisits).toBe(0);
    expect(cafe.verifiedEmployees).toBe(0);
    expect(cafe.peakVerifiedOccupancy).toBe(0);
    expect(res.hasCameraOutage).toBe(true);
    expect(res.warnings.some((w) => w.toLowerCase().includes("outage"))).toBe(true);
  });

  it("tracks daily trends and skips duplicate events", () => {
    const events: RawTransitEvent[] = [
      ev({ employeeId: "EMP-1", timestamp: "2026-12-09T03:30:00.000Z", eventType: "ZONE_ENTER" }),
      ev({ employeeId: "EMP-1", timestamp: "2026-12-09T03:30:05.000Z", eventType: "ZONE_ENTER" }),
      ev({ employeeId: "EMP-1", timestamp: "2026-12-09T04:30:00.000Z", eventType: "ZONE_EXIT" }),
      ev({ employeeId: "EMP-2", timestamp: "2026-12-10T03:30:00.000Z", eventType: "ZONE_ENTER" }),
      ev({ employeeId: "EMP-2", timestamp: "2026-12-10T05:00:00.000Z", eventType: "ZONE_EXIT" }),
    ];

    const res = calculateWorkforceIntelligence(events, { duplicateToleranceSeconds: 15 });
    expect(res.duplicateEventsSkipped).toBe(1);
    expect(res.dailyTrends).toHaveLength(2);
    expect(res.dailyTrends[0]?.verifiedWorkspaceMinutes).toBe(60);
    expect(res.dailyTrends[1]?.verifiedWorkspaceMinutes).toBe(90);
  });

  it("summarizes derived attendance by department with UNASSIGNED fallback", () => {
    const summary = summarizeDepartmentAttendance(
      [
        { employeeId: "EMP-1", evidenceStatus: "VERIFIED_WORKSPACE", evaluation: { isLate: true, isEarlyDeparture: false } },
        { employeeId: "EMP-2", evidenceStatus: "INSUFFICIENT_EVIDENCE", evaluation: { isLate: false, isEarlyDeparture: false } },
      ],
      { "EMP-1": "Engineering" },
    );
    expect(summary).toEqual([
      {
        department: "Engineering",
        totalEmployees: 1,
        verifiedWorkspaceCount: 1,
        insufficientEvidenceCount: 0,
        lateCount: 1,
        earlyDepartureCount: 0,
      },
      {
        department: "UNASSIGNED",
        totalEmployees: 1,
        verifiedWorkspaceCount: 0,
        insufficientEvidenceCount: 1,
        lateCount: 0,
        earlyDepartureCount: 0,
      },
    ]);
  });
});

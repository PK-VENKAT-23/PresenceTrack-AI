import { describe, expect, it } from "vitest";
import { calculateZonePresence } from "@/lib/zone-presence";

describe("zone-presence", () => {
  it("reconstructs verified intervals across multiple zones", () => {
    const res = calculateZonePresence([
      { eventId: "e1", employeeId: "EMP001", cameraId: "NORTH", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE", timestamp: "2026-12-21T09:00:00+05:30" },
      { eventId: "e2", employeeId: "EMP001", cameraId: "NORTH", eventType: "ZONE_EXIT", zoneFrom: "WORKSPACE", timestamp: "2026-12-21T10:00:00+05:30" },
      { eventId: "e3", employeeId: "EMP001", cameraId: "EAST", eventType: "ZONE_ENTER", zoneTo: "MEETING_ROOM", timestamp: "2026-12-21T10:15:00+05:30" },
      { eventId: "e4", employeeId: "EMP001", cameraId: "EAST", eventType: "ZONE_EXIT", zoneFrom: "MEETING_ROOM", timestamp: "2026-12-21T11:00:00+05:30" },
    ]);
    expect(res.intervals).toHaveLength(2);
    expect(res.intervals[0]).toMatchObject({ zone: "WORKSPACE", status: "VERIFIED", verifiedDurationMinutes: 60 });
    expect(res.intervals[1]).toMatchObject({ zone: "MEETING_ROOM", status: "VERIFIED", verifiedDurationMinutes: 45 });
    expect(res.dailySummaries[0]?.totalVerifiedDwellMinutes).toBe(105);
  });

  it("handles unsorted input and deduplicates identical event IDs", () => {
    const res = calculateZonePresence([
      { eventId: "e2", employeeId: "EMP001", eventType: "ZONE_EXIT", zoneFrom: "WORKSPACE", timestamp: "2026-12-21T10:00:00+05:30" },
      { eventId: "e1", employeeId: "EMP001", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE", timestamp: "2026-12-21T09:00:00+05:30" },
      { eventId: "e1", employeeId: "EMP001", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE", timestamp: "2026-12-21T09:00:00+05:30" },
    ]);
    expect(res.duplicateEventsSkipped).toBe(1);
    expect(res.intervals[0]?.verifiedDurationMinutes).toBe(60);
  });

  it("marks trailing entry without exit as OPEN and flags long open sessions", () => {
    const res = calculateZonePresence(
      [{ eventId: "e1", employeeId: "EMP001", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE", timestamp: "2026-12-21T09:00:00+05:30" }],
      { reportingEnd: "2026-12-21T14:00:00+05:30", longOpenSessionMinutes: 240 },
    );
    expect(res.intervals[0]?.status).toBe("OPEN");
    expect(res.intervals[0]?.observedEnd).toBeNull();
    expect(res.intervals[0]?.verifiedDurationMinutes).toBe(0);
    expect(res.intervals[0]?.observedElapsedMinutes).toBe(300);
    expect(res.intervals[0]?.isLongOpenSession).toBe(true);
  });

  it("flags missing entry before exit as UNCERTAIN without fabricating timestamps", () => {
    const res = calculateZonePresence([
      { eventId: "e1", employeeId: "EMP001", eventType: "ZONE_EXIT", zoneFrom: "LAB", timestamp: "2026-12-21T11:00:00+05:30" },
    ]);
    expect(res.intervals[0]?.status).toBe("UNCERTAIN");
    expect(res.intervals[0]?.verifiedDurationMinutes).toBe(0);
    expect(res.conflictingEventsFlagged).toBe(1);
  });

  it("splits overnight intervals across Asia/Kolkata midnight preserving sessionId", () => {
    const res = calculateZonePresence(
      [
        { eventId: "e1", employeeId: "EMP001", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE", timestamp: "2026-12-10T23:30:00+05:30" },
        { eventId: "e2", employeeId: "EMP001", eventType: "ZONE_EXIT", zoneFrom: "WORKSPACE", timestamp: "2026-12-11T01:30:00+05:30" },
      ],
      { timezone: "Asia/Kolkata" },
    );
    const segs = res.intervals[0]?.segments ?? [];
    expect(segs).toHaveLength(2);
    expect(segs[0]).toMatchObject({ date: "2026-12-10", durationMinutes: 30, sessionId: res.intervals[0]?.sessionId });
    expect(segs[1]).toMatchObject({ date: "2026-12-11", durationMinutes: 90, sessionId: res.intervals[0]?.sessionId });
  });

  it("flags likely cross-camera duplicate transitions within tolerance window", () => {
    const res = calculateZonePresence(
      [
        { eventId: "n1", employeeId: "EMP001", cameraId: "NORTH", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE", timestamp: "2026-12-21T09:00:00+05:30" },
        { eventId: "e1", employeeId: "EMP001", cameraId: "EAST", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE", timestamp: "2026-12-21T09:00:03+05:30" },
        { eventId: "n2", employeeId: "EMP001", cameraId: "NORTH", eventType: "ZONE_EXIT", zoneFrom: "WORKSPACE", timestamp: "2026-12-21T10:00:00+05:30" },
      ],
      { duplicateToleranceSeconds: 5 },
    );
    expect(res.duplicateEventsSkipped).toBe(1);
    expect(res.intervals[0]?.status).toBe("VERIFIED");
    expect(res.intervals[0]?.verifiedDurationMinutes).toBe(60);
  });

  it("flags conflicting zone overlap without double counting verified dwell", () => {
    const res = calculateZonePresence([
      { eventId: "1", employeeId: "EMP001", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE", timestamp: "2026-12-21T09:00:00+05:30" },
      { eventId: "2", employeeId: "EMP001", eventType: "ZONE_ENTER", zoneTo: "LAB", timestamp: "2026-12-21T09:30:00+05:30" },
      { eventId: "3", employeeId: "EMP001", eventType: "ZONE_EXIT", zoneFrom: "LAB", timestamp: "2026-12-21T10:00:00+05:30" },
    ]);
    expect(res.conflictingEventsFlagged).toBe(1);
    expect(res.intervals[0]?.status).toBe("UNCERTAIN");
    expect(res.intervals[0]?.verifiedDurationMinutes).toBe(0);
    expect(res.intervals[1]?.status).toBe("VERIFIED");
    expect(res.intervals[1]?.verifiedDurationMinutes).toBe(30);
  });

  it("marks open session UNCERTAIN when camera outage overlaps reporting cutoff", () => {
    const res = calculateZonePresence(
      [{ eventId: "1", employeeId: "EMP001", cameraId: "NORTH", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE", timestamp: "2026-12-21T09:00:00+05:30" }],
      {
        reportingEnd: "2026-12-21T11:00:00+05:30",
        cameraOutages: [{ cameraId: "NORTH", zone: "WORKSPACE", unavailableFrom: "2026-12-21T10:30:00+05:30" }],
      },
    );
    expect(res.intervals[0]?.status).toBe("UNCERTAIN");
    expect(res.intervals[0]?.verifiedDurationMinutes).toBe(0);
  });

  it("deduplicates duplicate ZONE_EXIT events from two cameras within tolerance", () => {
    const res = calculateZonePresence(
      [
        { eventId: "n1", employeeId: "EMP001", cameraId: "NORTH", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE", timestamp: "2026-12-21T09:00:00+05:30" },
        { eventId: "n2", employeeId: "EMP001", cameraId: "NORTH", eventType: "ZONE_EXIT", zoneFrom: "WORKSPACE", timestamp: "2026-12-21T10:00:00+05:30" },
        { eventId: "s2", employeeId: "EMP001", cameraId: "SOUTH", eventType: "ZONE_EXIT", zoneFrom: "WORKSPACE", timestamp: "2026-12-21T10:00:02+05:30" },
      ],
      { duplicateToleranceSeconds: 5 },
    );
    expect(res.duplicateEventsSkipped).toBe(1);
    expect(res.intervals).toHaveLength(1);
    expect(res.intervals[0]).toMatchObject({ status: "VERIFIED", verifiedDurationMinutes: 60, cameraId: "NORTH" });
  });

  it("isolates multiple employees in different zones and produces deterministic order", () => {
    const evs = [
      { eventId: "b2", employeeId: "EMP002", cameraId: "EAST", eventType: "ZONE_EXIT", zoneFrom: "LAB", timestamp: "2026-12-21T11:00:00+05:30" },
      { eventId: "a1", employeeId: "EMP001", cameraId: "NORTH", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE", timestamp: "2026-12-21T09:00:00+05:30" },
      { eventId: "b1", employeeId: "EMP002", cameraId: "EAST", eventType: "ZONE_ENTER", zoneTo: "LAB", timestamp: "2026-12-21T10:00:00+05:30" },
      { eventId: "a2", employeeId: "EMP001", cameraId: "NORTH", eventType: "ZONE_EXIT", zoneFrom: "WORKSPACE", timestamp: "2026-12-21T10:30:00+05:30" },
    ];
    const r1 = calculateZonePresence(evs);
    const r2 = calculateZonePresence([...evs].reverse());
    expect(r1.zoneTotals).toEqual(r2.zoneTotals);
    expect(r1.dailySummaries).toHaveLength(2);
  });

  it("recovers cleanly with a new VERIFIED interval after a camera outage ends", () => {
    const res = calculateZonePresence(
      [
        { eventId: "1", employeeId: "EMP001", cameraId: "NORTH", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE", timestamp: "2026-12-21T09:00:00+05:30" },
        { eventId: "2", employeeId: "EMP001", cameraId: "NORTH", eventType: "ZONE_EXIT", zoneFrom: "WORKSPACE", timestamp: "2026-12-21T10:00:00+05:30" },
        { eventId: "3", employeeId: "EMP001", cameraId: "NORTH", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE", timestamp: "2026-12-21T12:00:00+05:30" },
        { eventId: "4", employeeId: "EMP001", cameraId: "NORTH", eventType: "ZONE_EXIT", zoneFrom: "WORKSPACE", timestamp: "2026-12-21T13:00:00+05:30" },
      ],
      {
        cameraOutages: [
          {
            cameraId: "NORTH",
            zone: "WORKSPACE",
            unavailableFrom: "2026-12-21T09:30:00+05:30",
            unavailableTo: "2026-12-21T11:00:00+05:30",
          },
        ],
      },
    );
    expect(res.intervals[0]?.status).toBe("UNCERTAIN");
    expect(res.intervals[1]).toMatchObject({ status: "VERIFIED", verifiedDurationMinutes: 60 });
  });
});

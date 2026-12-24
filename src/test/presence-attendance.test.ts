import { describe, expect, it } from "vitest";
import { DEFAULT_SHIFT } from "@/lib/attendance-rules";
import { deriveDailyAttendanceFromPresence } from "@/lib/presence-attendance";

describe("presence-attendance bridge", () => {
  it("derives PRESENT attendance from verified workspace presence", () => {
    const res = deriveDailyAttendanceFromPresence({
      employeeId: "EMP001",
      date: "2026-12-21",
      shift: DEFAULT_SHIFT,
      events: [
        { eventId: "e1", employeeId: "EMP001", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE_FLOOR", timestamp: "2026-12-21T09:00:00+05:30" },
        { eventId: "e2", employeeId: "EMP001", eventType: "ZONE_EXIT", zoneFrom: "WORKSPACE_FLOOR", timestamp: "2026-12-21T18:00:00+05:30" },
      ],
    });
    expect(res.evidenceStatus).toBe("VERIFIED_WORKSPACE");
    expect(res.evaluation.classification).toBe("PRESENT");
    expect(res.verifiedWorkspaceMinutes).toBe(540);
    expect(res.evaluation.workingMinutes).toBe(480);
  });

  it("does not count entrance-only presence as workspace attendance", () => {
    const res = deriveDailyAttendanceFromPresence({
      employeeId: "EMP001",
      date: "2026-12-21",
      events: [
        { eventId: "e1", employeeId: "EMP001", eventType: "ZONE_ENTER", zoneTo: "CORRIDOR_TRANSIT", timestamp: "2026-12-21T09:00:00+05:30" },
      ],
    });
    expect(res.evidenceStatus).toBe("NO_QUALIFYING_EVIDENCE");
    expect(res.entranceOnlyEventsIgnored).toBe(1);
    expect(res.verifiedWorkspaceMinutes).toBe(0);
  });

  it("marks open workspace session as INSUFFICIENT_EVIDENCE without fabricating exit", () => {
    const res = deriveDailyAttendanceFromPresence({
      employeeId: "EMP001",
      date: "2026-12-21",
      events: [
        { eventId: "e1", employeeId: "EMP001", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE_FLOOR", timestamp: "2026-12-21T09:00:00+05:30" },
      ],
    });
    expect(res.evidenceStatus).toBe("INSUFFICIENT_EVIDENCE");
    expect(res.openWorkspaceSessions).toBe(1);
    expect(res.verifiedWorkspaceMinutes).toBe(0);
  });

  it("treats camera outage as INSUFFICIENT_EVIDENCE rather than absence", () => {
    const res = deriveDailyAttendanceFromPresence({
      employeeId: "EMP001",
      date: "2026-12-21",
      events: [],
      cameraOutages: [{ cameraId: "ESP32-CAM-01-NORTH", zone: "WORKSPACE_FLOOR", unavailableFrom: "2026-12-21T08:00:00+05:30" }],
    });
    expect(res.evidenceStatus).toBe("INSUFFICIENT_EVIDENCE");
  });

  it("handles weekend and holiday as NON_WORKING_DAY", () => {
    const wknd = deriveDailyAttendanceFromPresence({ employeeId: "EMP001", date: "2026-12-20", events: [] });
    expect(wknd.evidenceStatus).toBe("NON_WORKING_DAY");
    expect(wknd.evaluation.classification).toBe("WEEKEND");

    const hol = deriveDailyAttendanceFromPresence({
      employeeId: "EMP001",
      date: "2026-12-25",
      holidays: ["2026-12-25"],
      events: [],
    });
    expect(hol.evidenceStatus).toBe("NON_WORKING_DAY");
    expect(hol.evaluation.classification).toBe("HOLIDAY");
  });

  it("isolates multiple employees cleanly", () => {
    const res = deriveDailyAttendanceFromPresence({
      employeeId: "EMP001",
      date: "2026-12-21",
      events: [
        { eventId: "b1", employeeId: "EMP002", eventType: "ZONE_ENTER", zoneTo: "WORKSPACE_FLOOR", timestamp: "2026-12-21T09:00:00+05:30" },
        { eventId: "b2", employeeId: "EMP002", eventType: "ZONE_EXIT", zoneFrom: "WORKSPACE_FLOOR", timestamp: "2026-12-21T18:00:00+05:30" },
      ],
    });
    expect(res.evidenceStatus).toBe("NO_QUALIFYING_EVIDENCE");
    expect(res.verifiedWorkspaceMinutes).toBe(0);
  });
});

import { describe, expect, it } from "vitest";
import {
  DEFAULT_SHIFT,
  evaluateDailyAttendance,
  getLocalDateKey,
  mergeBreakMinutes,
} from "@/lib/attendance-rules";

describe("attendance-rules", () => {
  it("evaluates normal on-time attendance with scheduled break deduction", () => {
    const res = evaluateDailyAttendance({
      date: "2026-12-21", // Monday
      shift: DEFAULT_SHIFT,
      entries: ["2026-12-21T09:00:00+05:30"],
      exits: ["2026-12-21T18:00:00+05:30"],
    });
    expect(res.classification).toBe("PRESENT");
    expect(res.lateMinutes).toBe(0);
    expect(res.earlyDepartureMinutes).toBe(0);
    expect(res.grossDurationMinutes).toBe(540);
    expect(res.breakDeductedMinutes).toBe(60);
    expect(res.workingMinutes).toBe(480);
  });

  it("treats arrival within grace period as PRESENT", () => {
    const res = evaluateDailyAttendance({
      date: "2026-12-21",
      shift: DEFAULT_SHIFT,
      entries: ["2026-12-21T09:15:00+05:30"],
      exits: ["2026-12-21T18:00:00+05:30"],
    });
    expect(res.classification).toBe("PRESENT");
    expect(res.lateMinutes).toBe(0);
  });

  it("marks arrival beyond grace period as LATE", () => {
    const res = evaluateDailyAttendance({
      date: "2026-12-21",
      shift: DEFAULT_SHIFT,
      entries: ["2026-12-21T09:25:00+05:30"],
      exits: ["2026-12-21T18:00:00+05:30"],
    });
    expect(res.classification).toBe("LATE");
    expect(res.lateMinutes).toBe(25);
  });

  it("detects early departure and combined late + early departure", () => {
    const early = evaluateDailyAttendance({
      date: "2026-12-21",
      shift: DEFAULT_SHIFT,
      entries: ["2026-12-21T09:00:00+05:30"],
      exits: ["2026-12-21T17:15:00+05:30"],
    });
    expect(early.classification).toBe("EARLY_DEPARTURE");
    expect(early.earlyDepartureMinutes).toBe(45);

    const both = evaluateDailyAttendance({
      date: "2026-12-21",
      shift: DEFAULT_SHIFT,
      entries: ["2026-12-21T09:30:00+05:30"],
      exits: ["2026-12-21T17:00:00+05:30"],
    });
    expect(both.classification).toBe("LATE_AND_EARLY_DEPARTURE");
    expect(both.lateMinutes).toBe(30);
    expect(both.earlyDepartureMinutes).toBe(60);
  });

  it("merges overlapping break intervals without double deduction", () => {
    const merged = mergeBreakMinutes([
      { start: "2026-12-21T13:00:00+05:30", end: "2026-12-21T13:30:00+05:30" },
      { start: "2026-12-21T13:15:00+05:30", end: "2026-12-21T13:45:00+05:30" },
      { start: "2026-12-21T16:00:00+05:30", end: "2026-12-21T16:15:00+05:30" },
    ]);
    expect(merged.minutes).toBe(60);
    expect(merged.invalidCount).toBe(0);
  });

  it("handles overnight shifts across midnight correctly", () => {
    const res = evaluateDailyAttendance({
      date: "2026-12-21",
      shift: { startTime: "22:00", endTime: "06:00", graceMinutes: 10, breakMinutes: 30, timezone: "Asia/Kolkata" },
      entries: ["2026-12-21T22:00:00+05:30"],
      exits: ["2026-12-22T06:00:00+05:30"],
    });
    expect(res.isOvernight).toBe(true);
    expect(res.classification).toBe("PRESENT");
    expect(res.scheduledDurationMinutes).toBe(480);
    expect(res.workingMinutes).toBe(450);
  });

  it("excludes weekends and organization-supplied holidays from ABSENT", () => {
    const weekend = evaluateDailyAttendance({ date: "2026-12-20", shift: DEFAULT_SHIFT }); // Sunday
    expect(weekend.classification).toBe("WEEKEND");
    expect(weekend.isWeekend).toBe(true);

    const holiday = evaluateDailyAttendance({
      date: "2026-12-25",
      shift: DEFAULT_SHIFT,
      holidays: ["2026-12-25"],
    });
    expect(holiday.classification).toBe("HOLIDAY");
    expect(holiday.isHoliday).toBe(true);
  });

  it("converts UTC instants to Asia/Kolkata date boundaries accurately", () => {
    expect(getLocalDateKey("2026-12-20T18:45:00Z", "Asia/Kolkata")).toBe("2026-12-21");
  });

  it("handles missing, invalid, reversed, duplicate, and zero-duration inputs safely", () => {
    const absent = evaluateDailyAttendance({ date: "2026-12-21", shift: DEFAULT_SHIFT });
    expect(absent.classification).toBe("ABSENT");

    const missingExit = evaluateDailyAttendance({
      date: "2026-12-21",
      shift: DEFAULT_SHIFT,
      entries: ["2026-12-21T09:00:00+05:30", "2026-12-21T09:00:00+05:30", "bad-date"],
    });
    expect(missingExit.classification).toBe("INCOMPLETE");
    expect(missingExit.warnings.length).toBeGreaterThanOrEqual(2);

    const reversed = evaluateDailyAttendance({
      date: "2026-12-21",
      shift: DEFAULT_SHIFT,
      entries: ["2026-12-21T18:00:00+05:30"],
      exits: ["2026-12-21T09:00:00+05:30"],
    });
    expect(reversed.classification).toBe("INCOMPLETE");

    const zeroShift = evaluateDailyAttendance({
      date: "2026-12-21",
      shift: { startTime: "09:00", endTime: "09:00", breakMinutes: 0 },
      entries: ["2026-12-21T09:00:00+05:30"],
      exits: ["2026-12-21T09:00:00+05:30"],
    });
    expect(zeroShift.scheduledDurationMinutes).toBe(0);
    expect(zeroShift.workingMinutes).toBe(0);
  });
});

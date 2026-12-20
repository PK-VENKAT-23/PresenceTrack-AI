/**
 * Pure, timezone-explicit attendance evaluation engine.
 *
 * No database, network, or host-timezone dependencies.
 * Never invents missing entry/exit events.
 */

export type AttendanceClassification =
  | "PRESENT"
  | "LATE"
  | "EARLY_DEPARTURE"
  | "LATE_AND_EARLY_DEPARTURE"
  | "INCOMPLETE"
  | "ABSENT"
  | "WEEKEND"
  | "HOLIDAY";

export interface ShiftDefinition {
  /** Shift start time in 24-hour HH:mm format (e.g. "09:00"). */
  startTime: string;
  /** Shift end time in 24-hour HH:mm format (e.g. "18:00" or "06:00" for overnight). */
  endTime: string;
  /** Minutes after startTime allowed before marking late arrival. */
  graceMinutes?: number;
  /** Scheduled unpaid break duration in minutes (deducted at most once). */
  breakMinutes?: number;
  /** IANA timezone name (defaults to "Asia/Kolkata"). */
  timezone?: string;
  /** JS weekday numbers treated as weekends (0=Sun .. 6=Sat). Defaults to [0, 6]. */
  weekendDays?: number[];
}

export interface BreakInterval {
  start: string;
  end: string;
}

export interface DailyAttendanceInput {
  /** Calendar date being evaluated in YYYY-MM-DD format (in shift timezone). */
  date: string;
  /** Shift configuration. */
  shift: ShiftDefinition;
  /** Organization-supplied holiday dates (YYYY-MM-DD). Never hardcoded. */
  holidays?: string[];
  /** Raw ISO timestamps for entry events. */
  entries?: string[];
  /** Raw ISO timestamps for exit events. */
  exits?: string[];
  /** Optional explicit break intervals (merged so overlaps are never double-deducted). */
  breaks?: BreakInterval[];
}

export interface DailyAttendanceEvaluation {
  date: string;
  timezone: string;
  classification: AttendanceClassification;
  isWeekend: boolean;
  isHoliday: boolean;
  isOvernight: boolean;
  scheduledStart: string;
  scheduledEnd: string;
  scheduledDurationMinutes: number;
  scheduledBreakMinutes: number;
  firstEntry: string | null;
  lastExit: string | null;
  lateMinutes: number;
  earlyDepartureMinutes: number;
  breakDeductedMinutes: number;
  grossDurationMinutes: number;
  workingMinutes: number;
  warnings: string[];
}

export const DEFAULT_SHIFT: Required<ShiftDefinition> = {
  startTime: "09:00",
  endTime: "18:00",
  graceMinutes: 15,
  breakMinutes: 60,
  timezone: "Asia/Kolkata",
  weekendDays: [0, 6],
};

function parseTimeToMinutes(hhmm: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return 0;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h * 60 + min;
}

function parseValidDate(iso: string): Date | null {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Format an instant into YYYY-MM-DD in the specified IANA timezone. */
export function getLocalDateKey(iso: string, timezone = "Asia/Kolkata"): string | null {
  const d = parseValidDate(iso);
  if (!d) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")?.value;
  const mo = parts.find((p) => p.type === "month")?.value;
  const da = parts.find((p) => p.type === "day")?.value;
  if (!y || !mo || !da) return null;
  return `${y}-${mo}-${da}`;
}

/** Return timezone-local minutes since midnight (0..1439) for an instant. */
export function getLocalMinutesOfDay(iso: string, timezone = "Asia/Kolkata"): number | null {
  const d = parseValidDate(iso);
  if (!d) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return h * 60 + m;
}

/** Day of week (0=Sun..6=Sat) for a pure YYYY-MM-DD calendar date. */
export function getCalendarDayOfWeek(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay();
}

export function isWeekendDate(dateKey: string, weekendDays: number[] = [0, 6]): boolean {
  return weekendDays.includes(getCalendarDayOfWeek(dateKey));
}

export function isHolidayDate(dateKey: string, holidays: string[] = []): boolean {
  return holidays.includes(dateKey);
}

/** Deduplicate and chronologically sort valid ISO timestamps. */
export function dedupeAndSortTimestamps(timestamps: string[] = []): { valid: string[]; invalidCount: number } {
  const seen = new Set<number>();
  const items: { ms: number; iso: string }[] = [];
  let invalidCount = 0;
  for (const raw of timestamps) {
    const d = parseValidDate(raw);
    if (!d) {
      invalidCount += 1;
      continue;
    }
    const ms = d.getTime();
    if (!seen.has(ms)) {
      seen.add(ms);
      items.push({ ms, iso: d.toISOString() });
    }
  }
  items.sort((a, b) => a.ms - b.ms);
  return { valid: items.map((i) => i.iso), invalidCount };
}

/** Merge overlapping break intervals and return total non-overlapping minutes. */
export function mergeBreakMinutes(breaks: BreakInterval[] = []): { minutes: number; invalidCount: number } {
  const intervals: [number, number][] = [];
  let invalidCount = 0;
  for (const b of breaks) {
    const s = parseValidDate(b.start);
    const e = parseValidDate(b.end);
    if (!s || !e || e.getTime() <= s.getTime()) {
      invalidCount += 1;
      continue;
    }
    intervals.push([s.getTime(), e.getTime()]);
  }
  if (intervals.length === 0) return { minutes: 0, invalidCount };
  intervals.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [intervals[0]!];
  for (let i = 1; i < intervals.length; i++) {
    const cur = intervals[i]!;
    const last = merged[merged.length - 1]!;
    if (cur[0] <= last[1]) {
      last[1] = Math.max(last[1], cur[1]);
    } else {
      merged.push(cur);
    }
  }
  const totalMs = merged.reduce((sum, [s, e]) => sum + (e - s), 0);
  return { minutes: Math.round(totalMs / 60000), invalidCount };
}

function addDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function evaluateDailyAttendance(input: DailyAttendanceInput): DailyAttendanceEvaluation {
  const timezone = input.shift.timezone ?? DEFAULT_SHIFT.timezone;
  const graceMinutes = Math.max(0, input.shift.graceMinutes ?? DEFAULT_SHIFT.graceMinutes);
  const scheduledBreakMinutes = Math.max(0, input.shift.breakMinutes ?? DEFAULT_SHIFT.breakMinutes);
  const weekendDays = input.shift.weekendDays ?? DEFAULT_SHIFT.weekendDays;
  const holidays = input.holidays ?? [];

  const startMin = parseTimeToMinutes(input.shift.startTime);
  const endMin = parseTimeToMinutes(input.shift.endTime);
  const isOvernight = endMin < startMin;
  const scheduledDurationMinutes = isOvernight ? 1440 - startMin + endMin : Math.max(0, endMin - startMin);

  const scheduledStart = `${input.date}T${input.shift.startTime}`;
  const scheduledEnd = `${isOvernight ? addDays(input.date, 1) : input.date}T${input.shift.endTime}`;

  const isHoliday = isHolidayDate(input.date, holidays);
  const isWeekend = isWeekendDate(input.date, weekendDays);
  const warnings: string[] = [];

  const entryRes = dedupeAndSortTimestamps(input.entries);
  const exitRes = dedupeAndSortTimestamps(input.exits);
  if (entryRes.invalidCount > 0) warnings.push(`Ignored ${entryRes.invalidCount} invalid entry timestamp(s)`);
  if (exitRes.invalidCount > 0) warnings.push(`Ignored ${exitRes.invalidCount} invalid exit timestamp(s)`);

  const firstEntry = entryRes.valid[0] ?? null;
  const lastExit = exitRes.valid[exitRes.valid.length - 1] ?? null;

  if (isHoliday && !firstEntry && !lastExit) {
    return {
      date: input.date,
      timezone,
      classification: "HOLIDAY",
      isWeekend,
      isHoliday,
      isOvernight,
      scheduledStart,
      scheduledEnd,
      scheduledDurationMinutes,
      scheduledBreakMinutes,
      firstEntry: null,
      lastExit: null,
      lateMinutes: 0,
      earlyDepartureMinutes: 0,
      breakDeductedMinutes: 0,
      grossDurationMinutes: 0,
      workingMinutes: 0,
      warnings,
    };
  }

  if (isWeekend && !firstEntry && !lastExit) {
    return {
      date: input.date,
      timezone,
      classification: "WEEKEND",
      isWeekend,
      isHoliday,
      isOvernight,
      scheduledStart,
      scheduledEnd,
      scheduledDurationMinutes,
      scheduledBreakMinutes,
      firstEntry: null,
      lastExit: null,
      lateMinutes: 0,
      earlyDepartureMinutes: 0,
      breakDeductedMinutes: 0,
      grossDurationMinutes: 0,
      workingMinutes: 0,
      warnings,
    };
  }

  if (!firstEntry && !lastExit) {
    return {
      date: input.date,
      timezone,
      classification: "ABSENT",
      isWeekend,
      isHoliday,
      isOvernight,
      scheduledStart,
      scheduledEnd,
      scheduledDurationMinutes,
      scheduledBreakMinutes,
      firstEntry: null,
      lastExit: null,
      lateMinutes: 0,
      earlyDepartureMinutes: 0,
      breakDeductedMinutes: 0,
      grossDurationMinutes: 0,
      workingMinutes: 0,
      warnings,
    };
  }

  if (!firstEntry || !lastExit) {
    warnings.push(!firstEntry ? "Missing entry timestamp" : "Missing exit timestamp");
    return {
      date: input.date,
      timezone,
      classification: "INCOMPLETE",
      isWeekend,
      isHoliday,
      isOvernight,
      scheduledStart,
      scheduledEnd,
      scheduledDurationMinutes,
      scheduledBreakMinutes,
      firstEntry,
      lastExit,
      lateMinutes: 0,
      earlyDepartureMinutes: 0,
      breakDeductedMinutes: 0,
      grossDurationMinutes: 0,
      workingMinutes: 0,
      warnings,
    };
  }

  const entryMs = new Date(firstEntry).getTime();
  const exitMs = new Date(lastExit).getTime();
  if (exitMs < entryMs) {
    warnings.push("Exit timestamp precedes entry timestamp");
    return {
      date: input.date,
      timezone,
      classification: "INCOMPLETE",
      isWeekend,
      isHoliday,
      isOvernight,
      scheduledStart,
      scheduledEnd,
      scheduledDurationMinutes,
      scheduledBreakMinutes,
      firstEntry,
      lastExit,
      lateMinutes: 0,
      earlyDepartureMinutes: 0,
      breakDeductedMinutes: 0,
      grossDurationMinutes: 0,
      workingMinutes: 0,
      warnings,
    };
  }

  const grossDurationMinutes = Math.round((exitMs - entryMs) / 60000);

  let breakDeductedMinutes = 0;
  if (input.breaks && input.breaks.length > 0) {
    const merged = mergeBreakMinutes(input.breaks);
    if (merged.invalidCount > 0) warnings.push(`Ignored ${merged.invalidCount} invalid break interval(s)`);
    breakDeductedMinutes = Math.min(grossDurationMinutes, merged.minutes);
  } else {
    breakDeductedMinutes = Math.min(grossDurationMinutes, scheduledBreakMinutes);
  }
  const workingMinutes = Math.max(0, grossDurationMinutes - breakDeductedMinutes);

  const entryLocalMin = getLocalMinutesOfDay(firstEntry, timezone) ?? startMin;
  const exitLocalMin = getLocalMinutesOfDay(lastExit, timezone) ?? endMin;
  const exitDateKey = getLocalDateKey(lastExit, timezone) ?? input.date;

  let lateMinutes = 0;
  const rawLate = entryLocalMin - startMin;
  if (rawLate > graceMinutes) {
    lateMinutes = rawLate;
  }

  let earlyDepartureMinutes = 0;
  if (scheduledDurationMinutes > 0) {
    const expectedExitDate = isOvernight ? addDays(input.date, 1) : input.date;
    if (exitDateKey < expectedExitDate) {
      earlyDepartureMinutes = isOvernight ? 1440 - exitLocalMin + endMin : Math.max(0, endMin - exitLocalMin);
    } else if (exitDateKey === expectedExitDate && exitLocalMin < endMin) {
      earlyDepartureMinutes = endMin - exitLocalMin;
    }
  }

  let classification: AttendanceClassification = "PRESENT";
  if (lateMinutes > 0 && earlyDepartureMinutes > 0) {
    classification = "LATE_AND_EARLY_DEPARTURE";
  } else if (lateMinutes > 0) {
    classification = "LATE";
  } else if (earlyDepartureMinutes > 0) {
    classification = "EARLY_DEPARTURE";
  }

  return {
    date: input.date,
    timezone,
    classification,
    isWeekend,
    isHoliday,
    isOvernight,
    scheduledStart,
    scheduledEnd,
    scheduledDurationMinutes,
    scheduledBreakMinutes,
    firstEntry,
    lastExit,
    lateMinutes,
    earlyDepartureMinutes,
    breakDeductedMinutes,
    grossDurationMinutes,
    workingMinutes,
    warnings,
  };
}

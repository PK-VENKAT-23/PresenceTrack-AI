/**
 * Pure, timezone-explicit Employee Presence Analytics engine (P4).
 *
 * Builds on top of P2 `calculateZonePresence()` without duplicating interval
 * reconstruction or modifying P2/P3 calculation logic.
 *
 * - Strictly isolates analytics to a single `employeeId`.
 * - Never counts OPEN or UNCERTAIN intervals as completed visits or verified dwell.
 * - Never invents missing EXIT events, transitions, or camera identifiers.
 * - Defaults to `Asia/Kolkata` timezone.
 */

import {
  calculateZonePresence,
  type CameraAvailabilityWindow,
  type IntervalStatus,
  type RawTransitEvent,
  type ZoneInterval,
} from "@/lib/zone-presence";

export const DEFAULT_EMPLOYEE_TIMEZONE = "Asia/Kolkata";
export const DEFAULT_WORKSPACE_ZONE = "WORKSPACE_FLOOR";

export interface EmployeeZoneUtilization {
  zone: string;
  verifiedDurationMinutes: number;
  openElapsedMinutes: number;
  completedVisits: number;
  openVisits: number;
  uncertainVisits: number;
  averageVisitMinutes: number | null;
  longestVerifiedVisitMinutes: number;
  firstObserved: string | null;
  lastObserved: string | null;
}

export interface MovementTimelineItem {
  timestamp: string;
  zoneFrom: string | null;
  zoneTo: string | null;
  direction: string;
  cameraId: string | null;
  evidenceStatus: IntervalStatus | "OBSERVED";
}

export interface EmployeeDailyPresenceAnalytics {
  employeeId: string;
  date: string;
  timezone: string;
  totalVerifiedWorkspaceMinutes: number;
  totalVerifiedMinutes: number;
  totalOpenElapsedMinutes: number;
  firstVerifiedWorkspaceEntry: string | null;
  lastVerifiedWorkspaceExit: string | null;
  zoneUtilization: EmployeeZoneUtilization[];
  movementTimeline: MovementTimelineItem[];
  openSessionCount: number;
  uncertainSessionCount: number;
  duplicateEventsSkipped: number;
  conflictingEventsFlagged: number;
  hasCameraOutage: boolean;
  warnings: string[];
}

export interface EmployeeDailyTrendPoint {
  date: string;
  verifiedWorkspaceMinutes: number;
  totalVerifiedMinutes: number;
  completedVisits: number;
  zoneMinutes: Record<string, number>;
}

export interface ZoneUtilizationDelta {
  zone: string;
  previousMinutes: number;
  recentMinutes: number;
  deltaMinutes: number;
}

export interface EmployeeHistoricalAnalytics {
  employeeId: string;
  timezone: string;
  activeDays: number;
  dailyTrends: EmployeeDailyTrendPoint[];
  monthlyAverageWorkspaceMinutes: number;
  totalVerifiedWorkspaceMinutes: number;
  topZones: EmployeeZoneUtilization[];
  zoneUtilizationChanges: ZoneUtilizationDelta[];
  warnings: string[];
}

export interface EmployeeAnalyticsOptions {
  timezone?: string;
  workspaceZone?: string;
  reportingEnd?: string;
  cameraOutages?: CameraAvailabilityWindow[];
  duplicateToleranceSeconds?: number;
}

function toIstDateKey(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

/**
 * Aggregate per-zone utilization from reconstructed intervals.
 * Only `VERIFIED` intervals count as completed visits and contribute to
 * verified duration, average visit duration, and longest verified visit.
 */
export function calculateEmployeeZoneUtilization(
  intervals: ZoneInterval[],
): EmployeeZoneUtilization[] {
  const byZone = new Map<string, EmployeeZoneUtilization>();

  for (const iv of intervals) {
    let row = byZone.get(iv.zone);
    if (!row) {
      row = {
        zone: iv.zone,
        verifiedDurationMinutes: 0,
        openElapsedMinutes: 0,
        completedVisits: 0,
        openVisits: 0,
        uncertainVisits: 0,
        averageVisitMinutes: null,
        longestVerifiedVisitMinutes: 0,
        firstObserved: null,
        lastObserved: null,
      };
      byZone.set(iv.zone, row);
    }

    if (!row.firstObserved || iv.observedStart < row.firstObserved) {
      row.firstObserved = iv.observedStart;
    }
    const endCandidate = iv.observedEnd ?? iv.observedStart;
    if (!row.lastObserved || endCandidate > row.lastObserved) {
      row.lastObserved = endCandidate;
    }

    if (iv.status === "VERIFIED") {
      row.verifiedDurationMinutes = round1(
        row.verifiedDurationMinutes + iv.verifiedDurationMinutes,
      );
      row.completedVisits += 1;
      if (iv.verifiedDurationMinutes > row.longestVerifiedVisitMinutes) {
        row.longestVerifiedVisitMinutes = round1(iv.verifiedDurationMinutes);
      }
    } else if (iv.status === "OPEN") {
      row.openVisits += 1;
      row.openElapsedMinutes = round1(row.openElapsedMinutes + iv.observedElapsedMinutes);
    } else {
      row.uncertainVisits += 1;
    }
  }

  for (const row of byZone.values()) {
    row.averageVisitMinutes =
      row.completedVisits > 0
        ? round1(row.verifiedDurationMinutes / row.completedVisits)
        : null;
  }

  return Array.from(byZone.values()).sort(
    (a, b) => b.verifiedDurationMinutes - a.verifiedDurationMinutes || a.zone.localeCompare(b.zone),
  );
}

/**
 * Compute daily presence analytics for a single employee on a single calendar date.
 */
export function calculateEmployeeDailyAnalytics(
  events: RawTransitEvent[],
  employeeId: string,
  date: string,
  options: EmployeeAnalyticsOptions = {},
): EmployeeDailyPresenceAnalytics {
  const timezone = options.timezone ?? DEFAULT_EMPLOYEE_TIMEZONE;
  const workspaceZone = options.workspaceZone ?? DEFAULT_WORKSPACE_ZONE;

  const ownEvents = events.filter(
    (e) => e.employeeId === employeeId && toIstDateKey(e.timestamp, timezone) === date,
  );

  const presence = calculateZonePresence(ownEvents, {
    timezone,
    ...(options.reportingEnd ? { reportingEnd: options.reportingEnd } : {}),
    ...(options.cameraOutages ? { cameraOutages: options.cameraOutages } : {}),
    ...(options.duplicateToleranceSeconds !== undefined
      ? { duplicateToleranceSeconds: options.duplicateToleranceSeconds }
      : {}),
  });

  const zoneUtilization = calculateEmployeeZoneUtilization(presence.intervals);
  const workspaceIntervals = presence.intervals.filter(
    (iv) => iv.zone === workspaceZone && iv.status === "VERIFIED",
  );

  const totalVerifiedWorkspaceMinutes = round1(
    workspaceIntervals.reduce((acc, iv) => acc + iv.verifiedDurationMinutes, 0),
  );
  const totalVerifiedMinutes = round1(
    zoneUtilization.reduce((acc, z) => acc + z.verifiedDurationMinutes, 0),
  );
  const totalOpenElapsedMinutes = round1(
    zoneUtilization.reduce((acc, z) => acc + z.openElapsedMinutes, 0),
  );

  let firstVerifiedWorkspaceEntry: string | null = null;
  let lastVerifiedWorkspaceExit: string | null = null;
  for (const iv of workspaceIntervals) {
    if (!firstVerifiedWorkspaceEntry || iv.observedStart < firstVerifiedWorkspaceEntry) {
      firstVerifiedWorkspaceEntry = iv.observedStart;
    }
    if (iv.observedEnd && (!lastVerifiedWorkspaceExit || iv.observedEnd > lastVerifiedWorkspaceExit)) {
      lastVerifiedWorkspaceExit = iv.observedEnd;
    }
  }

  const intervalStatusByKey = new Map<string, IntervalStatus>();
  for (const iv of presence.intervals) {
    intervalStatusByKey.set(`${iv.zone}|${iv.observedStart}`, iv.status);
    if (iv.observedEnd) {
      intervalStatusByKey.set(`${iv.zone}|${iv.observedEnd}`, iv.status);
    }
  }

  const movementTimeline: MovementTimelineItem[] = [...ownEvents]
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    .map((e) => ({
      timestamp: e.timestamp,
      zoneFrom: e.zoneFrom ?? null,
      zoneTo: e.zoneTo ?? null,
      direction: e.eventType,
      cameraId: e.cameraId ?? null,
      evidenceStatus:
        (e.zoneTo ? intervalStatusByKey.get(`${e.zoneTo}|${e.timestamp}`) : undefined) ??
        "OBSERVED",
    }));

  const hasCameraOutage = Boolean(options.cameraOutages && options.cameraOutages.length > 0);
  const warnings = [...presence.warnings];
  if (hasCameraOutage) {
    warnings.push("Camera outage recorded; lack of detection is not treated as absence.");
  }

  return {
    employeeId,
    date,
    timezone,
    totalVerifiedWorkspaceMinutes,
    totalVerifiedMinutes,
    totalOpenElapsedMinutes,
    firstVerifiedWorkspaceEntry,
    lastVerifiedWorkspaceExit,
    zoneUtilization,
    movementTimeline,
    openSessionCount: presence.intervals.filter((iv) => iv.status === "OPEN").length,
    uncertainSessionCount: presence.intervals.filter((iv) => iv.status === "UNCERTAIN").length,
    duplicateEventsSkipped: presence.duplicateEventsSkipped,
    conflictingEventsFlagged: presence.conflictingEventsFlagged,
    hasCameraOutage,
    warnings,
  };
}

/**
 * Compute daily & monthly historical presence trends for a single employee.
 */
export function calculateEmployeeHistoricalAnalytics(
  events: RawTransitEvent[],
  employeeId: string,
  options: EmployeeAnalyticsOptions = {},
): EmployeeHistoricalAnalytics {
  const timezone = options.timezone ?? DEFAULT_EMPLOYEE_TIMEZONE;
  const workspaceZone = options.workspaceZone ?? DEFAULT_WORKSPACE_ZONE;

  const ownEvents = events.filter((e) => e.employeeId === employeeId);
  const presence = calculateZonePresence(ownEvents, {
    timezone,
    ...(options.reportingEnd ? { reportingEnd: options.reportingEnd } : {}),
    ...(options.cameraOutages ? { cameraOutages: options.cameraOutages } : {}),
    ...(options.duplicateToleranceSeconds !== undefined
      ? { duplicateToleranceSeconds: options.duplicateToleranceSeconds }
      : {}),
  });

  const byDate = new Map<string, EmployeeDailyTrendPoint>();
  for (const s of presence.dailySummaries) {
    const zoneMinutes: Record<string, number> = {};
    let verifiedWorkspaceMinutes = 0;
    let completedVisits = 0;
    for (const z of s.zones) {
      zoneMinutes[z.zone] = round1(z.verifiedDurationMinutes);
      completedVisits += z.completedVisits;
      if (z.zone === workspaceZone) {
        verifiedWorkspaceMinutes = round1(verifiedWorkspaceMinutes + z.verifiedDurationMinutes);
      }
    }
    byDate.set(s.date, {
      date: s.date,
      verifiedWorkspaceMinutes,
      totalVerifiedMinutes: round1(s.totalVerifiedDwellMinutes),
      completedVisits,
      zoneMinutes,
    });
  }

  const dailyTrends = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  const activeDays = dailyTrends.length;
  const totalVerifiedWorkspaceMinutes = round1(
    dailyTrends.reduce((acc, d) => acc + d.verifiedWorkspaceMinutes, 0),
  );
  const monthlyAverageWorkspaceMinutes =
    activeDays > 0 ? round1(totalVerifiedWorkspaceMinutes / activeDays) : 0;

  const topZones = calculateEmployeeZoneUtilization(presence.intervals);

  const zoneUtilizationChanges: ZoneUtilizationDelta[] = [];
  if (dailyTrends.length >= 2) {
    const mid = Math.floor(dailyTrends.length / 2);
    const prevSlice = dailyTrends.slice(0, mid);
    const recentSlice = dailyTrends.slice(mid);
    const zones = new Set<string>();
    for (const d of dailyTrends) {
      for (const z of Object.keys(d.zoneMinutes)) zones.add(z);
    }
    for (const zone of zones) {
      const prevMinutes = round1(
        prevSlice.reduce((acc, d) => acc + (d.zoneMinutes[zone] ?? 0), 0),
      );
      const recentMinutes = round1(
        recentSlice.reduce((acc, d) => acc + (d.zoneMinutes[zone] ?? 0), 0),
      );
      zoneUtilizationChanges.push({
        zone,
        previousMinutes: prevMinutes,
        recentMinutes,
        deltaMinutes: round1(recentMinutes - prevMinutes),
      });
    }
    zoneUtilizationChanges.sort(
      (a, b) => Math.abs(b.deltaMinutes) - Math.abs(a.deltaMinutes),
    );
  }

  return {
    employeeId,
    timezone,
    activeDays,
    dailyTrends,
    monthlyAverageWorkspaceMinutes,
    totalVerifiedWorkspaceMinutes,
    topZones,
    zoneUtilizationChanges,
    warnings: [...presence.warnings],
  };
}

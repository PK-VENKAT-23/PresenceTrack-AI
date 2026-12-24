/**
 * Pure, timezone-explicit HR Workforce Presence Intelligence engine (P5).
 *
 * Builds on top of P2 `calculateZonePresence()` without duplicating interval
 * reconstruction or modifying P2/P3/P4 calculation logic.
 *
 * - Never accesses Supabase, HTTP endpoints, or cameras.
 * - Never invents department assignments, zone origins, or camera identifiers.
 * - Never classifies camera outages or insufficient evidence as employee absence.
 * - Defaults to `Asia/Kolkata` timezone.
 */

import {
  calculateZonePresence,
  type CameraAvailabilityWindow,
  type RawTransitEvent,
  type ZoneInterval,
} from "@/lib/zone-presence";

export const DEFAULT_WORKFORCE_TIMEZONE = "Asia/Kolkata";
export const DEFAULT_WORKFORCE_WORKSPACE_ZONE = "WORKSPACE_FLOOR";

export interface ZoneOccupancyIntelligence {
  zone: string;
  verifiedEmployees: number;
  verifiedDurationMinutes: number;
  completedVisits: number;
  averageVisitMinutes: number | null;
  peakVerifiedOccupancy: number;
  openCount: number;
  uncertainCount: number;
  firstObserved: string | null;
  lastObserved: string | null;
}

export interface DepartmentPresenceSummary {
  department: string;
  employeeCount: number;
  verifiedWorkspaceMinutes: number;
  totalVerifiedMinutes: number;
  completedVisits: number;
  zoneMinutes: Record<string, number>;
}

export interface ZoneTransitionCount {
  zoneFrom: string;
  zoneTo: string;
  count: number;
}

export interface DailyWorkforceTrend {
  date: string;
  activeVerifiedEmployees: number;
  verifiedWorkspaceMinutes: number;
  totalVerifiedMinutes: number;
  completedVisits: number;
}

export interface WorkforceIntelligenceResult {
  timezone: string;
  zoneOccupancy: ZoneOccupancyIntelligence[];
  departments: DepartmentPresenceSummary[];
  transitions: ZoneTransitionCount[];
  dailyTrends: DailyWorkforceTrend[];
  duplicateEventsSkipped: number;
  conflictingEventsFlagged: number;
  hasCameraOutage: boolean;
  warnings: string[];
}

export interface WorkforceIntelligenceOptions {
  timezone?: string;
  workspaceZone?: string;
  /** Optional explicit employeeId -> department mapping. Never inferred. */
  departmentByEmployee?: Record<string, string>;
  cameraOutages?: CameraAvailabilityWindow[];
  duplicateToleranceSeconds?: number;
  reportingEnd?: string;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function computePeakConcurrent(intervals: ZoneInterval[]): number {
  const verified = intervals.filter((iv) => iv.status === "VERIFIED" && iv.observedEnd);
  if (verified.length === 0) return 0;

  const points: { t: number; delta: number }[] = [];
  for (const iv of verified) {
    const start = Date.parse(iv.observedStart);
    const end = Date.parse(iv.observedEnd!);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    points.push({ t: start, delta: 1 });
    points.push({ t: end, delta: -1 });
  }
  // End events before start events at the exact same timestamp to avoid double counting handoffs.
  points.sort((a, b) => a.t - b.t || a.delta - b.delta);

  let current = 0;
  let peak = 0;
  for (const p of points) {
    current += p.delta;
    if (current > peak) peak = current;
  }
  return peak;
}

export function calculateWorkforceIntelligence(
  events: RawTransitEvent[],
  options: WorkforceIntelligenceOptions = {},
): WorkforceIntelligenceResult {
  const timezone = options.timezone ?? DEFAULT_WORKFORCE_TIMEZONE;
  const workspaceZone = options.workspaceZone ?? DEFAULT_WORKFORCE_WORKSPACE_ZONE;

  const presence = calculateZonePresence(events, {
    timezone,
    ...(options.reportingEnd ? { reportingEnd: options.reportingEnd } : {}),
    ...(options.cameraOutages ? { cameraOutages: options.cameraOutages } : {}),
    ...(options.duplicateToleranceSeconds !== undefined
      ? { duplicateToleranceSeconds: options.duplicateToleranceSeconds }
      : {}),
  });

  // 1. Organization-wide zone occupancy
  const zoneMap = new Map<
    string,
    {
      intervals: ZoneInterval[];
      verifiedEmpIds: Set<string>;
      verifiedDurationMinutes: number;
      completedVisits: number;
      openCount: number;
      uncertainCount: number;
      firstObserved: string | null;
      lastObserved: string | null;
    }
  >();

  for (const iv of presence.intervals) {
    let row = zoneMap.get(iv.zone);
    if (!row) {
      row = {
        intervals: [],
        verifiedEmpIds: new Set(),
        verifiedDurationMinutes: 0,
        completedVisits: 0,
        openCount: 0,
        uncertainCount: 0,
        firstObserved: null,
        lastObserved: null,
      };
      zoneMap.set(iv.zone, row);
    }
    row.intervals.push(iv);

    if (!row.firstObserved || iv.observedStart < row.firstObserved) {
      row.firstObserved = iv.observedStart;
    }
    const endCandidate = iv.observedEnd ?? iv.observedStart;
    if (!row.lastObserved || endCandidate > row.lastObserved) {
      row.lastObserved = endCandidate;
    }

    if (iv.status === "VERIFIED") {
      row.verifiedEmpIds.add(iv.employeeId);
      row.verifiedDurationMinutes = round1(
        row.verifiedDurationMinutes + iv.verifiedDurationMinutes,
      );
      row.completedVisits += 1;
    } else if (iv.status === "OPEN") {
      row.openCount += 1;
    } else {
      row.uncertainCount += 1;
    }
  }

  const zoneOccupancy: ZoneOccupancyIntelligence[] = Array.from(zoneMap.entries())
    .map(([zone, r]) => ({
      zone,
      verifiedEmployees: r.verifiedEmpIds.size,
      verifiedDurationMinutes: r.verifiedDurationMinutes,
      completedVisits: r.completedVisits,
      averageVisitMinutes:
        r.completedVisits > 0 ? round1(r.verifiedDurationMinutes / r.completedVisits) : null,
      peakVerifiedOccupancy: computePeakConcurrent(r.intervals),
      openCount: r.openCount,
      uncertainCount: r.uncertainCount,
      firstObserved: r.firstObserved,
      lastObserved: r.lastObserved,
    }))
    .sort((a, b) => b.verifiedDurationMinutes - a.verifiedDurationMinutes || a.zone.localeCompare(b.zone));

  // 2. Department-wise aggregation (strictly only when departmentByEmployee is provided)
  const deptByEmp = options.departmentByEmployee;
  const deptMap = new Map<
    string,
    {
      employees: Set<string>;
      verifiedWorkspaceMinutes: number;
      totalVerifiedMinutes: number;
      completedVisits: number;
      zoneMinutes: Record<string, number>;
    }
  >();

  if (deptByEmp) {
    for (const iv of presence.intervals) {
      if (iv.status !== "VERIFIED") continue;
      const dept = deptByEmp[iv.employeeId];
      if (!dept) continue;

      let d = deptMap.get(dept);
      if (!d) {
        d = {
          employees: new Set(),
          verifiedWorkspaceMinutes: 0,
          totalVerifiedMinutes: 0,
          completedVisits: 0,
          zoneMinutes: {},
        };
        deptMap.set(dept, d);
      }
      d.employees.add(iv.employeeId);
      d.completedVisits += 1;
      d.totalVerifiedMinutes = round1(d.totalVerifiedMinutes + iv.verifiedDurationMinutes);
      d.zoneMinutes[iv.zone] = round1((d.zoneMinutes[iv.zone] ?? 0) + iv.verifiedDurationMinutes);
      if (iv.zone === workspaceZone) {
        d.verifiedWorkspaceMinutes = round1(
          d.verifiedWorkspaceMinutes + iv.verifiedDurationMinutes,
        );
      }
    }
  }

  const departments: DepartmentPresenceSummary[] = Array.from(deptMap.entries())
    .map(([department, d]) => ({
      department,
      employeeCount: d.employees.size,
      verifiedWorkspaceMinutes: d.verifiedWorkspaceMinutes,
      totalVerifiedMinutes: d.totalVerifiedMinutes,
      completedVisits: d.completedVisits,
      zoneMinutes: d.zoneMinutes,
    }))
    .sort((a, b) => b.verifiedWorkspaceMinutes - a.verifiedWorkspaceMinutes);

  // 3. Zone-to-zone transitions (only when both zoneFrom and zoneTo actually exist)
  const transMap = new Map<string, ZoneTransitionCount>();
  for (const e of events) {
    if (!e.zoneFrom || !e.zoneTo) continue;
    const key = `${e.zoneFrom}→${e.zoneTo}`;
    const existing = transMap.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      transMap.set(key, { zoneFrom: e.zoneFrom, zoneTo: e.zoneTo, count: 1 });
    }
  }
  const transitions = Array.from(transMap.values()).sort((a, b) => b.count - a.count);

  // 4. Daily workforce trends
  const dayMap = new Map<
    string,
    {
      employees: Set<string>;
      verifiedWorkspaceMinutes: number;
      totalVerifiedMinutes: number;
      completedVisits: number;
    }
  >();

  for (const s of presence.dailySummaries) {
    let day = dayMap.get(s.date);
    if (!day) {
      day = {
        employees: new Set(),
        verifiedWorkspaceMinutes: 0,
        totalVerifiedMinutes: 0,
        completedVisits: 0,
      };
      dayMap.set(s.date, day);
    }
    if (s.totalVerifiedDwellMinutes > 0) {
      day.employees.add(s.employeeId);
    }
    day.totalVerifiedMinutes = round1(day.totalVerifiedMinutes + s.totalVerifiedDwellMinutes);
    for (const z of s.zones) {
      day.completedVisits += z.completedVisits;
      if (z.zone === workspaceZone) {
        day.verifiedWorkspaceMinutes = round1(
          day.verifiedWorkspaceMinutes + z.verifiedDurationMinutes,
        );
      }
    }
  }

  const dailyTrends: DailyWorkforceTrend[] = Array.from(dayMap.entries())
    .map(([date, d]) => ({
      date,
      activeVerifiedEmployees: d.employees.size,
      verifiedWorkspaceMinutes: d.verifiedWorkspaceMinutes,
      totalVerifiedMinutes: d.totalVerifiedMinutes,
      completedVisits: d.completedVisits,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const hasCameraOutage = Boolean(options.cameraOutages && options.cameraOutages.length > 0);
  const warnings = [...presence.warnings];
  if (hasCameraOutage) {
    warnings.push("Camera outage recorded; lack of detection is not treated as absence.");
  }

  return {
    timezone,
    zoneOccupancy,
    departments,
    transitions,
    dailyTrends,
    duplicateEventsSkipped: presence.duplicateEventsSkipped,
    conflictingEventsFlagged: presence.conflictingEventsFlagged,
    hasCameraOutage,
    warnings,
  };
}

export interface DepartmentAttendanceSummary {
  department: string;
  totalEmployees: number;
  verifiedWorkspaceCount: number;
  insufficientEvidenceCount: number;
  lateCount: number;
  earlyDepartureCount: number;
}

/**
 * Aggregate presence-derived attendance classifications by department.
 * Never invents department assignments; unmapped employees default to "UNASSIGNED".
 */
export function summarizeDepartmentAttendance(
  derivedResults: Array<{
    employeeId: string;
    evidenceStatus: string;
    evaluation: { isLate: boolean; isEarlyDeparture: boolean };
  }>,
  departmentByEmployee: Record<string, string>,
): DepartmentAttendanceSummary[] {
  const map = new Map<string, DepartmentAttendanceSummary>();
  for (const r of derivedResults) {
    const dept = departmentByEmployee[r.employeeId]?.trim() || "UNASSIGNED";
    let row = map.get(dept);
    if (!row) {
      row = {
        department: dept,
        totalEmployees: 0,
        verifiedWorkspaceCount: 0,
        insufficientEvidenceCount: 0,
        lateCount: 0,
        earlyDepartureCount: 0,
      };
      map.set(dept, row);
    }
    row.totalEmployees += 1;
    if (r.evidenceStatus === "VERIFIED_WORKSPACE") row.verifiedWorkspaceCount += 1;
    else if (r.evidenceStatus === "INSUFFICIENT_EVIDENCE") row.insufficientEvidenceCount += 1;
    if (r.evaluation.isLate) row.lateCount += 1;
    if (r.evaluation.isEarlyDeparture) row.earlyDepartureCount += 1;
  }
  return Array.from(map.values()).sort((a, b) => a.department.localeCompare(b.department));
}

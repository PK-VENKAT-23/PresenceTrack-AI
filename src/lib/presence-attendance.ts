/**
 * Bridge connecting P2 space-based zone presence (`calculateZonePresence`)
 * to P3 daily attendance rules (`evaluateDailyAttendance`).
 *
 * - Only VERIFIED intervals in qualifying workspace zones contribute entries/exits.
 * - Entrance-only, OPEN, and UNCERTAIN evidence never fabricate attendance or absence.
 * - Zero database, network, or camera dependencies.
 */

import {
  DEFAULT_SHIFT,
  evaluateDailyAttendance,
  type DailyAttendanceEvaluation,
  type ShiftDefinition,
} from "@/lib/attendance-rules";
import {
  calculateZonePresence,
  type CameraAvailabilityWindow,
  type RawTransitEvent,
} from "@/lib/zone-presence";

export type AttendanceEvidenceStatus =
  | "VERIFIED_WORKSPACE"
  | "INSUFFICIENT_EVIDENCE"
  | "NON_WORKING_DAY"
  | "NO_QUALIFYING_EVIDENCE";

export interface DeriveAttendanceInput {
  employeeId: string;
  date: string;
  events: RawTransitEvent[];
  shift?: ShiftDefinition;
  holidays?: string[];
  /** Zones that qualify as workspace attendance (defaults to ["WORKSPACE_FLOOR"]). */
  qualifyingZones?: string[];
  cameraOutages?: CameraAvailabilityWindow[];
  reportingEnd?: string;
}

export interface DerivedAttendanceResult {
  employeeId: string;
  date: string;
  evidenceStatus: AttendanceEvidenceStatus;
  evaluation: DailyAttendanceEvaluation;
  verifiedWorkspaceMinutes: number;
  openWorkspaceSessions: number;
  uncertainWorkspaceSessions: number;
  entranceOnlyEventsIgnored: number;
  warnings: string[];
}

export const DEFAULT_QUALIFYING_ZONES = ["WORKSPACE_FLOOR"];

export function deriveDailyAttendanceFromPresence(
  input: DeriveAttendanceInput,
): DerivedAttendanceResult {
  const shift = input.shift ?? DEFAULT_SHIFT;
  const timezone = shift.timezone ?? DEFAULT_SHIFT.timezone;
  const qualifying = new Set(input.qualifyingZones ?? DEFAULT_QUALIFYING_ZONES);
  const employeeEvents = input.events.filter((e) => e.employeeId === input.employeeId);

  const presence = calculateZonePresence(employeeEvents, {
    timezone,
    ...(input.reportingEnd ? { reportingEnd: input.reportingEnd } : {}),
    ...(input.cameraOutages ? { cameraOutages: input.cameraOutages } : {}),
  });

  const qualifyingIntervals = presence.intervals.filter(
    (iv) => iv.employeeId === input.employeeId && qualifying.has(iv.zone),
  );
  const verifiedQualifying = qualifyingIntervals.filter((iv) => iv.status === "VERIFIED");
  const openWorkspaceSessions = qualifyingIntervals.filter((iv) => iv.status === "OPEN").length;
  const uncertainWorkspaceSessions = qualifyingIntervals.filter((iv) => iv.status === "UNCERTAIN").length;

  const entranceOnlyEventsIgnored = employeeEvents.filter(
    (e) => e.zoneTo && !qualifying.has(e.zoneTo),
  ).length;

  const entries: string[] = [];
  const exits: string[] = [];
  let verifiedWorkspaceMinutes = 0;
  for (const iv of verifiedQualifying) {
    entries.push(iv.observedStart);
    if (iv.observedEnd) exits.push(iv.observedEnd);
    verifiedWorkspaceMinutes += iv.verifiedDurationMinutes;
  }

  const evaluation = evaluateDailyAttendance({
    date: input.date,
    shift,
    holidays: input.holidays ?? [],
    entries,
    exits,
  });

  const warnings: string[] = [...presence.warnings, ...evaluation.warnings];
  const hasOutage = Boolean(input.cameraOutages && input.cameraOutages.length > 0);

  let evidenceStatus: AttendanceEvidenceStatus;
  if (evaluation.classification === "WEEKEND" || evaluation.classification === "HOLIDAY") {
    evidenceStatus = "NON_WORKING_DAY";
  } else if (verifiedQualifying.length > 0) {
    evidenceStatus = "VERIFIED_WORKSPACE";
  } else if (openWorkspaceSessions > 0 || uncertainWorkspaceSessions > 0 || hasOutage) {
    evidenceStatus = "INSUFFICIENT_EVIDENCE";
    if (openWorkspaceSessions > 0) {
      warnings.push("Open workspace session has no matching exit; attendance cannot be finalized.");
    }
    if (uncertainWorkspaceSessions > 0) {
      warnings.push("Uncertain workspace evidence detected; excluded from verified attendance.");
    }
    if (hasOutage && qualifyingIntervals.length === 0) {
      warnings.push("Camera outage recorded; lack of detection is not treated as absence.");
    }
  } else {
    evidenceStatus = "NO_QUALIFYING_EVIDENCE";
    if (entranceOnlyEventsIgnored > 0) {
      warnings.push("Only non-workspace / entrance observations were recorded.");
    }
  }

  return {
    employeeId: input.employeeId,
    date: input.date,
    evidenceStatus,
    evaluation,
    verifiedWorkspaceMinutes,
    openWorkspaceSessions,
    uncertainWorkspaceSessions,
    entranceOnlyEventsIgnored,
    warnings,
  };
}

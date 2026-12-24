/**
 * M2 Space Intelligence Engine.
 *
 * Composes P2 `calculateZonePresence()`, P5 `calculateWorkforceIntelligence()`,
 * and P6 `zone-config.ts` without duplicating interval reconstruction.
 *
 * - Strictly `Asia/Kolkata` timezone by default.
 * - Only `VERIFIED` intervals contribute to occupancy heatmaps and utilization.
 * - Never invents zone capacities, missing transitions, or camera IDs.
 */

import {
  calculateWorkforceIntelligence,
  type DailyWorkforceTrend,
  type ZoneTransitionCount,
} from "@/lib/workforce-intelligence";
import {
  calculateZonePresence,
  type CameraAvailabilityWindow,
  type RawTransitEvent,
} from "@/lib/zone-presence";

export interface HourlyZoneCell {
  hour: number; // 0..23 in target timezone
  zone: string;
  verifiedMinutes: number;
  verifiedVisits: number;
}

export interface SpaceZoneUtilization {
  zone: string;
  verifiedEmployees: number;
  verifiedDurationMinutes: number;
  peakVerifiedOccupancy: number;
  capacity: number | null;
  utilizationPercent: number | null;
  busyHour: number | null;
}

export interface SpaceIntelligenceResult {
  timezone: string;
  hourlyHeatmap: HourlyZoneCell[];
  zoneUtilization: SpaceZoneUtilization[];
  transitions: ZoneTransitionCount[];
  dailyTrends: DailyWorkforceTrend[];
  hasCameraOutage: boolean;
  warnings: string[];
}

export interface SpaceIntelligenceOptions {
  timezone?: string;
  capacityByZone?: Record<string, number>;
  cameraOutages?: CameraAvailabilityWindow[];
  duplicateToleranceSeconds?: number;
  reportingEnd?: string;
}

function getHourInTimezone(iso: string, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    hour12: false,
  }).formatToParts(new Date(iso));
  return Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

export function calculateSpaceIntelligence(
  events: RawTransitEvent[],
  options: SpaceIntelligenceOptions = {},
): SpaceIntelligenceResult {
  const timezone = options.timezone ?? "Asia/Kolkata";

  const presence = calculateZonePresence(events, {
    timezone,
    ...(options.reportingEnd ? { reportingEnd: options.reportingEnd } : {}),
    ...(options.cameraOutages ? { cameraOutages: options.cameraOutages } : {}),
    ...(options.duplicateToleranceSeconds !== undefined
      ? { duplicateToleranceSeconds: options.duplicateToleranceSeconds }
      : {}),
  });

  const workforce = calculateWorkforceIntelligence(events, {
    timezone,
    ...(options.reportingEnd ? { reportingEnd: options.reportingEnd } : {}),
    ...(options.cameraOutages ? { cameraOutages: options.cameraOutages } : {}),
    ...(options.duplicateToleranceSeconds !== undefined
      ? { duplicateToleranceSeconds: options.duplicateToleranceSeconds }
      : {}),
  });

  // Hourly heatmap (strictly VERIFIED intervals only)
  const cellMap = new Map<string, HourlyZoneCell>();
  for (const iv of presence.intervals) {
    if (iv.status !== "VERIFIED") continue;
    const hour = getHourInTimezone(iv.observedStart, timezone);
    const key = `${iv.zone}|${hour}`;
    const existing = cellMap.get(key);
    if (existing) {
      existing.verifiedMinutes = round1(existing.verifiedMinutes + iv.verifiedDurationMinutes);
      existing.verifiedVisits += 1;
    } else {
      cellMap.set(key, {
        hour,
        zone: iv.zone,
        verifiedMinutes: round1(iv.verifiedDurationMinutes),
        verifiedVisits: 1,
      });
    }
  }

  const hourlyHeatmap = Array.from(cellMap.values()).sort(
    (a, b) => a.zone.localeCompare(b.zone) || a.hour - b.hour,
  );

  const zoneUtilization: SpaceZoneUtilization[] = workforce.zoneOccupancy.map((z) => {
    const cap = options.capacityByZone?.[z.zone] ?? null;
    const utilizationPercent =
      cap !== null && cap > 0
        ? round1(Math.min(100, (z.peakVerifiedOccupancy / cap) * 100))
        : null;

    const zoneCells = hourlyHeatmap.filter((c) => c.zone === z.zone);
    let busyHour: number | null = null;
    let maxMins = 0;
    for (const c of zoneCells) {
      if (c.verifiedMinutes > maxMins) {
        maxMins = c.verifiedMinutes;
        busyHour = c.hour;
      }
    }

    return {
      zone: z.zone,
      verifiedEmployees: z.verifiedEmployees,
      verifiedDurationMinutes: z.verifiedDurationMinutes,
      peakVerifiedOccupancy: z.peakVerifiedOccupancy,
      capacity: cap,
      utilizationPercent,
      busyHour,
    };
  });

  return {
    timezone,
    hourlyHeatmap,
    zoneUtilization,
    transitions: workforce.transitions,
    dailyTrends: workforce.dailyTrends,
    hasCameraOutage: workforce.hasCameraOutage,
    warnings: workforce.warnings,
  };
}

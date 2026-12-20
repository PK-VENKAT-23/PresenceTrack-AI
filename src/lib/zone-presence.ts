/**
 * Pure, timezone-explicit space-based employee presence & dwell-time engine.
 *
 * Reconstructs auditable per-employee, per-zone occupancy intervals from
 * camera-generated zone transition events (passive_transits).
 *
 * - Never accesses Supabase, HTTP endpoints, or cameras.
 * - Never mutates original events.
 * - Never invents missing entry/exit events.
 * - Never merges OPEN or UNCERTAIN durations into VERIFIED dwell totals.
 */

export type IntervalStatus = "VERIFIED" | "OPEN" | "UNCERTAIN";

export interface RawTransitEvent {
  eventId?: string | null;
  employeeId: string;
  cameraId?: string | null;
  eventType: "ZONE_ENTER" | "ZONE_EXIT" | string;
  zoneFrom?: string | null;
  zoneTo?: string | null;
  timestamp: string;
  metadata?: Record<string, unknown>;
}

export interface CameraAvailabilityWindow {
  cameraId: string;
  zone?: string | null;
  unavailableFrom: string;
  unavailableTo?: string | null;
}

export interface ZonePresenceOptions {
  /** IANA timezone for calendar-day splitting (defaults to "Asia/Kolkata"). */
  timezone?: string;
  /** Reporting window start (ISO). Optional. */
  reportingStart?: string;
  /** Reporting window end / cutoff (ISO). Used only to measure open elapsed time. */
  reportingEnd?: string;
  /** Minutes after which an OPEN session emits a long-open-session warning. */
  longOpenSessionMinutes?: number;
  /** Temporal tolerance (seconds) for flagging likely cross-camera duplicates. */
  duplicateToleranceSeconds?: number;
  /** Optional camera outage windows so lack of detection is not treated as absence. */
  cameraOutages?: CameraAvailabilityWindow[];
}

export interface NormalizedTransitEvent {
  eventId: string | null;
  employeeId: string;
  cameraId: string | null;
  eventType: string;
  zoneFrom: string | null;
  zoneTo: string | null;
  timestamp: string;
  timestampMs: number;
}

export interface ZoneIntervalSegment {
  sessionId: string;
  date: string;
  zone: string;
  start: string;
  end: string;
  durationMinutes: number;
  status: IntervalStatus;
}

export interface ZoneInterval {
  sessionId: string;
  employeeId: string;
  zone: string;
  cameraId: string | null;
  status: IntervalStatus;
  observedStart: string;
  observedEnd: string | null;
  reportingCutoff: string | null;
  verifiedDurationMinutes: number;
  observedElapsedMinutes: number;
  isLongOpenSession: boolean;
  warnings: string[];
  segments: ZoneIntervalSegment[];
}

export interface ZoneSummary {
  zone: string;
  verifiedDurationMinutes: number;
  openElapsedMinutes: number;
  completedVisits: number;
  openVisits: number;
  uncertainVisits: number;
}

export interface EmployeeDailyPresenceSummary {
  employeeId: string;
  date: string;
  timezone: string;
  firstObserved: string | null;
  lastObserved: string | null;
  totalVerifiedDwellMinutes: number;
  totalOpenElapsedMinutes: number;
  zones: ZoneSummary[];
  openSessionCount: number;
  uncertainSessionCount: number;
  movementEventCount: number;
  warnings: string[];
}

export interface ZonePresenceResult {
  timezone: string;
  intervals: ZoneInterval[];
  dailySummaries: EmployeeDailyPresenceSummary[];
  zoneTotals: ZoneSummary[];
  warnings: string[];
  duplicateEventsSkipped: number;
  conflictingEventsFlagged: number;
}

function parseMs(iso?: string | null): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

function formatDateKey(ms: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const y = parts.find((p) => p.type === "year")?.value ?? "1970";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`;
}

function nextLocalMidnightMs(ms: number, timezone: string): number {
  const currentKey = formatDateKey(ms, timezone);
  // Step forward in 15-minute increments up to 26 hours to safely handle any IANA offset/DST
  let probe = ms + 15 * 60_000;
  const limit = ms + 26 * 3600_000;
  while (probe < limit) {
    if (formatDateKey(probe, timezone) !== currentKey) {
      // Refine to the exact minute boundary
      let lo = probe - 15 * 60_000;
      let hi = probe;
      while (hi - lo > 60_000) {
        const mid = Math.floor((lo + hi) / 2);
        if (formatDateKey(mid, timezone) === currentKey) lo = mid;
        else hi = mid;
      }
      return hi;
    }
    probe += 15 * 60_000;
  }
  return ms + 24 * 3600_000;
}

/** Split an interval [startMs, endMs] across calendar days in the configured timezone. */
export function splitIntervalByLocalDay(
  sessionId: string,
  zone: string,
  startMs: number,
  endMs: number,
  status: IntervalStatus,
  timezone: string,
): ZoneIntervalSegment[] {
  if (endMs <= startMs) return [];
  const segments: ZoneIntervalSegment[] = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const boundary = Math.min(endMs, nextLocalMidnightMs(cursor, timezone));
    const durationMinutes = Math.max(0, Math.round((boundary - cursor) / 60_000));
    segments.push({
      sessionId,
      date: formatDateKey(cursor, timezone),
      zone,
      start: new Date(cursor).toISOString(),
      end: new Date(boundary).toISOString(),
      durationMinutes,
      status,
    });
    cursor = boundary;
  }
  return segments;
}

function isZoneDuringOutage(
  zone: string,
  cameraId: string | null,
  atMs: number,
  outages: CameraAvailabilityWindow[],
): boolean {
  for (const o of outages) {
    const fromMs = parseMs(o.unavailableFrom);
    if (fromMs === null) continue;
    const toMs = parseMs(o.unavailableTo) ?? Number.POSITIVE_INFINITY;
    const matchesCamera = cameraId && o.cameraId === cameraId;
    const matchesZone = o.zone && o.zone === zone;
    if ((matchesCamera || matchesZone) && atMs >= fromMs && atMs <= toMs) {
      return true;
    }
  }
  return false;
}

export function calculateZonePresence(
  events: RawTransitEvent[],
  options: ZonePresenceOptions = {},
): ZonePresenceResult {
  const timezone = options.timezone ?? "Asia/Kolkata";
  const longOpenMinutes = options.longOpenSessionMinutes ?? 240;
  const dupToleranceMs = (options.duplicateToleranceSeconds ?? 5) * 1000;
  const cutoffMs = parseMs(options.reportingEnd) ?? null;
  const cutoffIso = cutoffMs !== null ? new Date(cutoffMs).toISOString() : null;
  const outages = options.cameraOutages ?? [];

  const warnings: string[] = [];
  const seenEventIds = new Set<string>();
  const normalized: NormalizedTransitEvent[] = [];
  let duplicateEventsSkipped = 0;
  let conflictingEventsFlagged = 0;

  for (const ev of events) {
    if (!ev.employeeId) {
      warnings.push("Skipped transit event with missing employeeId");
      continue;
    }
    const ms = parseMs(ev.timestamp);
    if (ms === null) {
      warnings.push(`Skipped transit event with invalid timestamp for ${ev.employeeId}`);
      continue;
    }
    if (ev.eventId) {
      if (seenEventIds.has(ev.eventId)) {
        duplicateEventsSkipped += 1;
        continue;
      }
      seenEventIds.add(ev.eventId);
    }
    normalized.push({
      eventId: ev.eventId ?? null,
      employeeId: ev.employeeId,
      cameraId: ev.cameraId ?? null,
      eventType: String(ev.eventType || "").toUpperCase(),
      zoneFrom: ev.zoneFrom ?? null,
      zoneTo: ev.zoneTo ?? null,
      timestamp: new Date(ms).toISOString(),
      timestampMs: ms,
    });
  }

  // Deterministic chronological ordering
  normalized.sort((a, b) => a.timestampMs - b.timestampMs || (a.eventId ?? "").localeCompare(b.eventId ?? ""));

  // Group by employee
  const byEmployee = new Map<string, NormalizedTransitEvent[]>();
  for (const ev of normalized) {
    const list = byEmployee.get(ev.employeeId) ?? [];
    list.push(ev);
    byEmployee.set(ev.employeeId, list);
  }

  const intervals: ZoneInterval[] = [];
  let sessionSeq = 0;

  for (const [employeeId, empEvents] of byEmployee.entries()) {
    // Track currently open session per employee (to flag simultaneous/conflicting zones)
    let active: {
      sessionId: string;
      zone: string;
      cameraId: string | null;
      startMs: number;
      startIso: string;
      warnings: string[];
    } | null = null;
    let lastAccepted: NormalizedTransitEvent | null = null;

    for (const ev of empEvents) {
      // Conservative cross-camera duplicate detection
      if (
        lastAccepted &&
        lastAccepted.eventType === ev.eventType &&
        lastAccepted.zoneTo === ev.zoneTo &&
        lastAccepted.zoneFrom === ev.zoneFrom &&
        ev.timestampMs - lastAccepted.timestampMs <= dupToleranceMs
      ) {
        duplicateEventsSkipped += 1;
        warnings.push(
          `Flagged likely duplicate ${ev.eventType} for ${employeeId} at ${ev.timestamp} (camera=${ev.cameraId ?? "unknown"})`,
        );
        continue;
      }

      if (ev.eventType === "ZONE_ENTER") {
        const zone = ev.zoneTo ?? "UNKNOWN_ZONE";
        if (active) {
          if (active.zone === zone) {
            conflictingEventsFlagged += 1;
            active.warnings.push(`Repeated ZONE_ENTER for ${zone} at ${ev.timestamp}`);
          } else {
            // Implicitly flag previous session as UNCERTAIN due to conflicting zone entry
            conflictingEventsFlagged += 1;
            intervals.push({
              sessionId: active.sessionId,
              employeeId,
              zone: active.zone,
              cameraId: active.cameraId,
              status: "UNCERTAIN",
              observedStart: active.startIso,
              observedEnd: ev.timestamp,
              reportingCutoff: cutoffIso,
              verifiedDurationMinutes: 0,
              observedElapsedMinutes: Math.max(0, Math.round((ev.timestampMs - active.startMs) / 60_000)),
              isLongOpenSession: false,
              warnings: [
                ...active.warnings,
                `Conflicting ZONE_ENTER into ${zone} before exiting ${active.zone}`,
              ],
              segments: splitIntervalByLocalDay(
                active.sessionId,
                active.zone,
                active.startMs,
                ev.timestampMs,
                "UNCERTAIN",
                timezone,
              ),
            });
            sessionSeq += 1;
            active = {
              sessionId: `${employeeId}-S${sessionSeq}`,
              zone,
              cameraId: ev.cameraId,
              startMs: ev.timestampMs,
              startIso: ev.timestamp,
              warnings: [],
            };
          }
        } else {
          sessionSeq += 1;
          active = {
            sessionId: `${employeeId}-S${sessionSeq}`,
            zone,
            cameraId: ev.cameraId,
            startMs: ev.timestampMs,
            startIso: ev.timestamp,
            warnings: [],
          };
        }
      } else if (ev.eventType === "ZONE_EXIT") {
        const zone = ev.zoneFrom ?? active?.zone ?? "UNKNOWN_ZONE";
        if (!active) {
          conflictingEventsFlagged += 1;
          sessionSeq += 1;
          intervals.push({
            sessionId: `${employeeId}-S${sessionSeq}`,
            employeeId,
            zone,
            cameraId: ev.cameraId,
            status: "UNCERTAIN",
            observedStart: ev.timestamp,
            observedEnd: ev.timestamp,
            reportingCutoff: cutoffIso,
            verifiedDurationMinutes: 0,
            observedElapsedMinutes: 0,
            isLongOpenSession: false,
            warnings: [`Missing ZONE_ENTER before ZONE_EXIT for ${zone}`],
            segments: [],
          });
        } else if (active.zone !== zone) {
          conflictingEventsFlagged += 1;
          intervals.push({
            sessionId: active.sessionId,
            employeeId,
            zone: active.zone,
            cameraId: active.cameraId,
            status: "UNCERTAIN",
            observedStart: active.startIso,
            observedEnd: ev.timestamp,
            reportingCutoff: cutoffIso,
            verifiedDurationMinutes: 0,
            observedElapsedMinutes: Math.max(0, Math.round((ev.timestampMs - active.startMs) / 60_000)),
            isLongOpenSession: false,
            warnings: [
              ...active.warnings,
              `ZONE_EXIT zone mismatch (entered ${active.zone}, exited ${zone})`,
            ],
            segments: splitIntervalByLocalDay(
              active.sessionId,
              active.zone,
              active.startMs,
              ev.timestampMs,
              "UNCERTAIN",
              timezone,
            ),
          });
          active = null;
        } else {
          const durationMinutes = Math.max(0, Math.round((ev.timestampMs - active.startMs) / 60_000));
          const outageOverlap = isZoneDuringOutage(active.zone, active.cameraId, ev.timestampMs, outages);
          const status: IntervalStatus = outageOverlap ? "UNCERTAIN" : "VERIFIED";
          const ivWarnings = outageOverlap
            ? [...active.warnings, "Camera outage overlapped session"]
            : [...active.warnings];
          intervals.push({
            sessionId: active.sessionId,
            employeeId,
            zone: active.zone,
            cameraId: active.cameraId,
            status,
            observedStart: active.startIso,
            observedEnd: ev.timestamp,
            reportingCutoff: cutoffIso,
            verifiedDurationMinutes: status === "VERIFIED" ? durationMinutes : 0,
            observedElapsedMinutes: durationMinutes,
            isLongOpenSession: false,
            warnings: ivWarnings,
            segments: splitIntervalByLocalDay(
              active.sessionId,
              active.zone,
              active.startMs,
              ev.timestampMs,
              status,
              timezone,
            ),
          });
          active = null;
        }
      }
      lastAccepted = ev;
    }

    // Flush trailing open session (never fabricate an exit!)
    if (active) {
      const elapsed =
        cutoffMs !== null && cutoffMs > active.startMs
          ? Math.round((cutoffMs - active.startMs) / 60_000)
          : 0;
      const isLong = elapsed >= longOpenMinutes;
      const ivWarnings = [...active.warnings, "Open session: no matching ZONE_EXIT recorded"];
      if (isLong) {
        ivWarnings.push(`Long open session (${elapsed}m >= ${longOpenMinutes}m threshold)`);
      }
      const outageNow =
        cutoffMs !== null && isZoneDuringOutage(active.zone, active.cameraId, cutoffMs, outages);
      const status: IntervalStatus = outageNow ? "UNCERTAIN" : "OPEN";
      if (outageNow) ivWarnings.push("Camera unavailable at reporting cutoff");

      intervals.push({
        sessionId: active.sessionId,
        employeeId,
        zone: active.zone,
        cameraId: active.cameraId,
        status,
        observedStart: active.startIso,
        observedEnd: null,
        reportingCutoff: cutoffIso,
        verifiedDurationMinutes: 0,
        observedElapsedMinutes: elapsed,
        isLongOpenSession: isLong,
        warnings: ivWarnings,
        segments:
          cutoffMs !== null && cutoffMs > active.startMs
            ? splitIntervalByLocalDay(
                active.sessionId,
                active.zone,
                active.startMs,
                cutoffMs,
                status,
                timezone,
              )
            : [],
      });
    }
  }

  // Aggregate per-zone totals
  const zoneMap = new Map<string, ZoneSummary>();
  for (const iv of intervals) {
    const z = zoneMap.get(iv.zone) ?? {
      zone: iv.zone,
      verifiedDurationMinutes: 0,
      openElapsedMinutes: 0,
      completedVisits: 0,
      openVisits: 0,
      uncertainVisits: 0,
    };
    if (iv.status === "VERIFIED") {
      z.verifiedDurationMinutes += iv.verifiedDurationMinutes;
      z.completedVisits += 1;
    } else if (iv.status === "OPEN") {
      z.openElapsedMinutes += iv.observedElapsedMinutes;
      z.openVisits += 1;
    } else {
      z.uncertainVisits += 1;
    }
    zoneMap.set(iv.zone, z);
  }

  // Build per-employee daily summaries from segments (and observed starts for zero-length events)
  const dailyMap = new Map<string, EmployeeDailyPresenceSummary>();
  const ensureDaily = (employeeId: string, date: string): EmployeeDailyPresenceSummary => {
    const key = `${employeeId}|${date}`;
    let s = dailyMap.get(key);
    if (!s) {
      s = {
        employeeId,
        date,
        timezone,
        firstObserved: null,
        lastObserved: null,
        totalVerifiedDwellMinutes: 0,
        totalOpenElapsedMinutes: 0,
        zones: [],
        openSessionCount: 0,
        uncertainSessionCount: 0,
        movementEventCount: 0,
        warnings: [],
      };
      dailyMap.set(key, s);
    }
    return s;
  };

  for (const ev of normalized) {
    const date = formatDateKey(ev.timestampMs, timezone);
    const s = ensureDaily(ev.employeeId, date);
    s.movementEventCount += 1;
    if (!s.firstObserved || ev.timestamp < s.firstObserved) s.firstObserved = ev.timestamp;
    if (!s.lastObserved || ev.timestamp > s.lastObserved) s.lastObserved = ev.timestamp;
  }

  const dailyZoneMaps = new Map<string, Map<string, ZoneSummary>>();
  for (const iv of intervals) {
    const startKey = formatDateKey(parseMs(iv.observedStart) ?? 0, timezone);
    const startSummary = ensureDaily(iv.employeeId, startKey);
    if (iv.status === "OPEN") startSummary.openSessionCount += 1;
    if (iv.status === "UNCERTAIN") startSummary.uncertainSessionCount += 1;
    for (const w of iv.warnings) {
      if (!startSummary.warnings.includes(w)) startSummary.warnings.push(w);
    }

    for (const seg of iv.segments) {
      const s = ensureDaily(iv.employeeId, seg.date);
      const dKey = `${iv.employeeId}|${seg.date}`;
      const zm = dailyZoneMaps.get(dKey) ?? new Map<string, ZoneSummary>();
      const z = zm.get(seg.zone) ?? {
        zone: seg.zone,
        verifiedDurationMinutes: 0,
        openElapsedMinutes: 0,
        completedVisits: 0,
        openVisits: 0,
        uncertainVisits: 0,
      };
      if (seg.status === "VERIFIED") {
        s.totalVerifiedDwellMinutes += seg.durationMinutes;
        z.verifiedDurationMinutes += seg.durationMinutes;
        z.completedVisits += 1;
      } else if (seg.status === "OPEN") {
        s.totalOpenElapsedMinutes += seg.durationMinutes;
        z.openElapsedMinutes += seg.durationMinutes;
        z.openVisits += 1;
      } else {
        z.uncertainVisits += 1;
      }
      zm.set(seg.zone, z);
      dailyZoneMaps.set(dKey, zm);
    }
  }

  for (const [dKey, s] of dailyMap.entries()) {
    const zm = dailyZoneMaps.get(dKey);
    s.zones = zm ? Array.from(zm.values()) : [];
  }

  return {
    timezone,
    intervals,
    dailySummaries: Array.from(dailyMap.values()),
    zoneTotals: Array.from(zoneMap.values()),
    warnings,
    duplicateEventsSkipped,
    conflictingEventsFlagged,
  };
}

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { PassiveTransit } from "@/lib/ambient";
import { calculateZonePresence } from "@/lib/zone-presence";
import { deriveDailyAttendanceFromPresence } from "@/lib/presence-attendance";
import { cn } from "@/lib/utils";

interface PersonalTimelineProps {
  transits: Pick<PassiveTransit, "timestamp" | "zone_to">[];
  oshCompliant: boolean;
}

const START_HOUR = 8;
const HOURS = 12;

function toIstDateKey(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function istHourMinutes(iso: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(iso));
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

function formatIstTime(iso: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(iso));
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y = 2026, m = 1, d = 1] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function zoneCategory(zone: PassiveTransit["zone_to"]): "workspace" | "break" | "out" {
  if (zone === "WORKSPACE_FLOOR") return "workspace";
  if (zone === "CAFETERIA_LOUNGE" || zone === "OUTDOOR_TERRACE") return "break";
  return "out";
}

function zoneLabel(state: "workspace" | "break" | "out" | "future"): string {
  if (state === "workspace") return "WORKSPACE";
  if (state === "break") return "BREAK";
  if (state === "out") return "OUT";
  return "Upcoming";
}

/** 08:00–20:00 horizontal daily movement timeline populated strictly by verified transits. */
export function PersonalTimeline({ transits, oshCompliant }: PersonalTimelineProps) {
  const todayKey = useMemo(() => toIstDateKey(new Date()), []);
  const [selectedDate, setSelectedDate] = useState<string>(todayKey);
  const [selectedHour, setSelectedHour] = useState<number | null>(null);

  const isToday = selectedDate === todayKey;
  const curIstMin = istHourMinutes(new Date().toISOString());

  const dayTransits = useMemo(() => {
    return transits
      .filter((t) => toIstDateKey(new Date(t.timestamp)) === selectedDate)
      .map((t) => ({
        timestamp: t.timestamp,
        minute: istHourMinutes(t.timestamp),
        zone: t.zone_to,
      }))
      .sort((a, b) => a.minute - b.minute);
  }, [transits, selectedDate]);

  const segments = useMemo(() => {
    return Array.from({ length: HOURS }, (_, i) => {
      const hour = START_HOUR + i;
      const startMin = hour * 60;
      const endMin = (hour + 1) * 60;

      if (isToday && startMin > curIstMin) {
        return {
          hour,
          state: "future" as const,
          count: 0,
          entryTime: null as string | null,
          exitTime: null as string | null,
          durationMin: null as number | null,
        };
      }

      const inHour = dayTransits.filter((t) => t.minute >= startMin && t.minute < endMin);
      const lastBefore = dayTransits.filter((t) => t.minute < startMin).at(-1);
      const firstAfter = dayTransits.find((t) => t.minute >= endMin);

      let state: "workspace" | "break" | "out" = "out";
      if (inHour.length > 0) {
        if (inHour.some((t) => t.zone === "WORKSPACE_FLOOR")) {
          state = "workspace";
        } else if (
          inHour.some((t) => t.zone === "CAFETERIA_LOUNGE" || t.zone === "OUTDOOR_TERRACE")
        ) {
          state = "break";
        } else {
          const lastInHour = inHour[inHour.length - 1];
          if (lastInHour) {
            state = zoneCategory(lastInHour.zone);
          }
        }
      } else if (lastBefore) {
        state = zoneCategory(lastBefore.zone);
      }

      const entryEvent = inHour[0] ?? null;
      const exitEvent = inHour.length > 1 ? inHour[inHour.length - 1] : firstAfter ?? null;
      const durationMin =
        entryEvent && exitEvent && exitEvent.minute >= entryEvent.minute
          ? exitEvent.minute - entryEvent.minute
          : null;

      return {
        hour,
        state,
        count: inHour.length,
        entryTime: entryEvent ? formatIstTime(entryEvent.timestamp) : null,
        exitTime: exitEvent && entryEvent ? formatIstTime(exitEvent.timestamp) : null,
        durationMin,
      };
    });
  }, [dayTransits, isToday, curIstMin]);

  const activeSegment = segments.find((s) => s.hour === selectedHour) ?? null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-umbra">My Daily Activity</h3>
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-[11px] font-semibold",
              oshCompliant
                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                : "bg-amber-50 text-amber-700 border border-amber-200",
            )}
          >
            OSH: {oshCompliant ? "PASS" : "FLAG"}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setSelectedDate((d) => shiftDateKey(d, -1));
              setSelectedHour(null);
            }}
            className="rounded-md border border-border bg-card p-1 text-sage hover:text-umbra"
            aria-label="Previous day"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <input
            type="date"
            value={selectedDate}
            max={todayKey}
            onChange={(e) => {
              if (e.target.value) {
                setSelectedDate(e.target.value);
                setSelectedHour(null);
              }
            }}
            className="rounded-md border border-border bg-card px-2 py-0.5 text-xs text-umbra"
          />
          <button
            type="button"
            disabled={isToday}
            onClick={() => {
              setSelectedDate((d) => shiftDateKey(d, 1));
              setSelectedHour(null);
            }}
            className="rounded-md border border-border bg-card p-1 text-sage hover:text-umbra disabled:opacity-40"
            aria-label="Next day"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="timeline-rail flex h-5 gap-1 rounded-md bg-muted/20 p-0.5">
        {segments.map((s) => (
          <button
            key={s.hour}
            type="button"
            onClick={() => setSelectedHour(s.hour === selectedHour ? null : s.hour)}
            className={cn(
              "h-full flex-1 rounded-sm transition-all",
              s.state === "workspace" && "bg-emerald-500 hover:bg-emerald-600",
              s.state === "break" && "bg-amber-400 hover:bg-amber-500",
              s.state === "out" && "bg-slate-200 hover:bg-slate-300",
              s.state === "future" && "bg-slate-100 border border-dashed border-slate-300",
              selectedHour === s.hour && "ring-2 ring-umbra ring-offset-1",
            )}
            title={`${String(s.hour).padStart(2, "0")}:00 — ${zoneLabel(s.state)}${
              s.entryTime ? ` · Entry ${s.entryTime}` : ""
            }${s.exitTime ? ` · Exit ${s.exitTime}` : ""}`}
          />
        ))}
      </div>

      <div className="flex justify-between font-mono text-[10px] text-sage">
        <span>08:00</span>
        <span>11:00</span>
        <span>14:00</span>
        <span>17:00</span>
        <span>20:00</span>
      </div>

      {activeSegment && (
        <div className="rounded-lg border border-border bg-card px-3 py-2 text-xs text-umbra flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold">
            {String(activeSegment.hour).padStart(2, "0")}:00–
            {String(activeSegment.hour + 1).padStart(2, "0")}:00 ·{" "}
            {zoneLabel(activeSegment.state)}
          </span>
          <span className="font-mono text-[11px] text-sage">
            Entry: {activeSegment.entryTime ?? "—"} · Exit: {activeSegment.exitTime ?? "—"} ·
            Duration:{" "}
            {activeSegment.durationMin !== null ? `${activeSegment.durationMin}m` : "—"}
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-4 text-[11px] text-sage">
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Workspace
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" /> Break
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-slate-200" /> Out / Unrecorded
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm border border-dashed border-slate-300 bg-slate-100" />{" "}
          Upcoming
        </span>
      </div>

      {(() => {
        const sorted = [...transits]
          .filter((t) => toIstDateKey(new Date(t.timestamp)) === selectedDate)
          .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
        if (sorted.length === 0) return null;
        const events = sorted.map((t, i) => ({
          eventId: `pt-${i}-${t.timestamp}`,
          employeeId: "self",
          eventType: "ZONE_ENTER",
          zoneTo: t.zone_to,
          timestamp: t.timestamp,
        }));
        const presence = calculateZonePresence(events, { timezone: "Asia/Kolkata" });
        const summary = presence.dailySummaries[0];
        if (!summary || summary.zones.length === 0) return null;
        const derived = deriveDailyAttendanceFromPresence({
          employeeId: "self",
          date: selectedDate,
          events,
        });
        return (
          <div className="rounded-lg border border-border bg-card/60 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-sage">
              <span className="font-semibold text-umbra">Zone-Wise Evidence Summary (Asia/Kolkata)</span>
              <span className="font-mono">
                First: {summary.firstObserved ? formatIstTime(summary.firstObserved) : "—"} · Last:{" "}
                {summary.lastObserved ? formatIstTime(summary.lastObserved) : "—"}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-background/60 px-2.5 py-1.5 font-mono text-[11px] border border-border/40">
              <span>
                Derived Attendance: <strong className="text-umbra">{derived.evaluation.classification}</strong>{" "}
                <span className="text-sage">({derived.evidenceStatus.replace(/_/g, " ")})</span>
              </span>
              <span className="text-sage">
                Verified Work: {derived.evaluation.workingMinutes}m · Late: {derived.evaluation.lateMinutes}m · Early: {derived.evaluation.earlyDepartureMinutes}m
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-[10px] uppercase text-muted-foreground border-b border-border/50">
                  <tr>
                    <th className="py-1 pr-3">Zone</th>
                    <th className="py-1 pr-3 text-right">Verified</th>
                    <th className="py-1 pr-3 text-right">Open</th>
                    <th className="py-1 text-right">Uncertain</th>
                  </tr>
                </thead>
                <tbody className="font-mono text-[11px]">
                  {presence.zoneTotals.map((z) => (
                    <tr key={z.zone} className="border-b border-border/30 last:border-0">
                      <td className="py-1 pr-3 font-sans text-umbra">{z.zone.replace(/_/g, " ")}</td>
                      <td className="py-1 pr-3 text-right text-emerald-700">
                        {z.completedVisits > 0 ? `${z.verifiedDurationMinutes}m (${z.completedVisits})` : "—"}
                      </td>
                      <td className="py-1 pr-3 text-right text-amber-700">
                        {z.openVisits > 0 ? `${z.openVisits} open` : "—"}
                      </td>
                      <td className="py-1 text-right text-rose-700">
                        {z.uncertainVisits > 0 ? `${z.uncertainVisits}` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

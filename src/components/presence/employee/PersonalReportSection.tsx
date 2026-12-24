import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Download, Printer } from "lucide-react";
import { getMyPersonalReportTransits } from "@/lib/attendance.functions";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { PassiveTransit } from "@/lib/ambient";
import { calculateEmployeeHistoricalAnalytics } from "@/lib/employee-analytics";
import { downloadText } from "@/lib/download";
import { cn } from "@/lib/utils";

type RangePreset =
  | "today"
  | "this_week"
  | "this_month"
  | "last_month"
  | "last_6_months"
  | "this_year"
  | "custom";

interface PersonalReportSectionProps {
  employeeName: string;
  badgeId: string;
  transits: Pick<PassiveTransit, "timestamp" | "zone_to" | "direction">[];
}

function toIstDateKey(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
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

function presetBounds(preset: RangePreset, todayKey: string): { start: string; end: string } {
  const [y = 2026, m = 1, d = 1] = todayKey.split("-").map(Number);
  if (preset === "today") return { start: todayKey, end: todayKey };
  if (preset === "this_week") {
    const dt = new Date(Date.UTC(y, m - 1, d));
    const day = dt.getUTCDay();
    const diffToMon = day === 0 ? -6 : 1 - day;
    return { start: shiftDateKey(todayKey, diffToMon), end: todayKey };
  }
  if (preset === "this_month") {
    return { start: `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`, end: todayKey };
  }
  if (preset === "last_month") {
    const prevMonthEnd = new Date(Date.UTC(y, m - 1, 0));
    const py = prevMonthEnd.getUTCFullYear();
    const pm = prevMonthEnd.getUTCMonth() + 1;
    return {
      start: `${String(py).padStart(4, "0")}-${String(pm).padStart(2, "0")}-01`,
      end: prevMonthEnd.toISOString().slice(0, 10),
    };
  }
  if (preset === "last_6_months") {
    return { start: shiftDateKey(todayKey, -180), end: todayKey };
  }
  if (preset === "this_year") {
    return { start: `${String(y).padStart(4, "0")}-01-01`, end: todayKey };
  }
  return { start: todayKey, end: todayKey };
}

function csvEscape(val: string): string {
  if (/[",\n\r]/.test(val)) return `"${val.replace(/"/g, '""')}"`;
  return val;
}

export function PersonalReportSection({
  employeeName,
  badgeId,
  transits,
}: PersonalReportSectionProps) {
  const todayKey = useMemo(() => toIstDateKey(new Date()), []);
  const [preset, setPreset] = useState<RangePreset>("this_month");
  const [customStart, setCustomStart] = useState<string>(shiftDateKey(todayKey, -7));
  const [customEnd, setCustomEnd] = useState<string>(todayKey);

  const { start, end } = useMemo(() => {
    if (preset === "custom") {
      return customStart <= customEnd
        ? { start: customStart, end: customEnd }
        : { start: customEnd, end: customStart };
    }
    return presetBounds(preset, todayKey);
  }, [preset, customStart, customEnd, todayKey]);

  const fetchReportTransits = useServerFn(getMyPersonalReportTransits);
  const {
    data: reportTransits,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["personal-report-transits", start, end],
    queryFn: () => fetchReportTransits({ data: { startDate: start, endDate: end } }),
  });

  const activeTransits = reportTransits ?? transits;

  const presenceAnalytics = useMemo(() => {
    const rawEvents = activeTransits
      .filter((t) => {
        const key = toIstDateKey(new Date(t.timestamp));
        return key >= start && key <= end;
      })
      .map((t) => ({
        employeeId: badgeId,
        eventType: t.direction === "EXIT" ? "ZONE_EXIT" : "ZONE_ENTER",
        zoneTo: t.zone_to,
        zoneFrom: null,
        cameraId: null,
        timestamp: t.timestamp,
      }));
    return calculateEmployeeHistoricalAnalytics(rawEvents, badgeId, {
      timezone: "Asia/Kolkata",
    });
  }, [activeTransits, badgeId, start, end]);

  const dailyRecords = useMemo(() => {
    const byDay = new Map<string, { timestamp: string; zone_to: string; direction: string }[]>();
    for (const t of activeTransits) {
      const key = toIstDateKey(new Date(t.timestamp));
      if (key < start || key > end) continue;
      const list = byDay.get(key) ?? [];
      list.push(t);
      byDay.set(key, list);
    }

    const rows: {
      date: string;
      status: "Present" | "Unrecorded";
      firstEntry: string;
      lastExit: string;
      hours: number;
      transitCount: number;
    }[] = [];

    let cursor = start;
    let guard = 0;
    while (cursor <= end && guard < 370) {
      guard += 1;
      const dayEvents = (byDay.get(cursor) ?? []).sort(
        (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
      );
      if (dayEvents.length > 0) {
        const first = dayEvents[0]!;
        const last = dayEvents[dayEvents.length - 1]!;
        const diffMs = Math.max(
          0,
          new Date(last.timestamp).getTime() - new Date(first.timestamp).getTime(),
        );
        const hours = Math.round((diffMs / 3600000) * 100) / 100;
        rows.push({
          date: cursor,
          status: "Present",
          firstEntry: formatIstTime(first.timestamp),
          lastExit: dayEvents.length > 1 ? formatIstTime(last.timestamp) : "—",
          hours,
          transitCount: dayEvents.length,
        });
      } else {
        rows.push({
          date: cursor,
          status: "Unrecorded",
          firstEntry: "—",
          lastExit: "—",
          hours: 0,
          transitCount: 0,
        });
      }
      cursor = shiftDateKey(cursor, 1);
    }
    return rows;
  }, [activeTransits, start, end]);

  const presentDays = dailyRecords.filter((r) => r.status === "Present").length;
  const unrecordedDays = dailyRecords.filter((r) => r.status === "Unrecorded").length;
  const totalDays = dailyRecords.length;
  const attendancePct = totalDays > 0 ? Math.round((presentDays / totalDays) * 100) : 0;
  const totalHours = Math.round(dailyRecords.reduce((s, r) => s + r.hours, 0) * 10) / 10;
  const avgHours = presentDays > 0 ? Math.round((totalHours / presentDays) * 10) / 10 : 0;

  const pieData = [
    { name: "Present", value: presentDays, color: "#10b981" },
    { name: "Unrecorded", value: unrecordedDays, color: "#cbd5e1" },
  ];

  const handleCsvDownload = () => {
    const header = [
      "Employee",
      "Badge ID",
      "Period Start",
      "Period End",
      "Date",
      "Status",
      "First Entry (IST)",
      "Last Exit (IST)",
      "Recorded Hours",
      "Transits",
    ].join(",");
    const lines = dailyRecords.map((r) =>
      [
        employeeName,
        badgeId,
        start,
        end,
        r.date,
        r.status,
        r.firstEntry,
        r.lastExit,
        String(r.hours),
        String(r.transitCount),
      ]
        .map(csvEscape)
        .join(","),
    );
    downloadText(`presencetrack-${badgeId}-${start}-to-${end}.csv`, [header, ...lines].join("\r\n"), "text/csv");
  };

  const presets: { id: RangePreset; label: string }[] = [
    { id: "today", label: "Today" },
    { id: "this_week", label: "This Week" },
    { id: "this_month", label: "This Month" },
    { id: "last_month", label: "Last Month" },
    { id: "last_6_months", label: "Last 6 Months" },
    { id: "this_year", label: "This Year" },
    { id: "custom", label: "Custom Range" },
  ];

  return (
    <section className="glass-card space-y-5 p-6 print:border-0 print:shadow-none">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-umbra">
            Personal Reports &amp; Attendance Insights
          </h3>
          <p className="text-xs text-sage">
            Showing verified records for <span className="font-medium text-umbra">{start}</span> to{" "}
            <span className="font-medium text-umbra">{end}</span> (Asia/Kolkata)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <button
            type="button"
            onClick={handleCsvDownload}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-umbra hover:bg-muted"
          >
            <Download className="h-3.5 w-3.5" /> Download CSV
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            <Printer className="h-3.5 w-3.5" /> Print / Save PDF
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 print:hidden">
        {presets.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setPreset(p.id)}
            className={cn(
              "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
              preset === p.id
                ? "bg-slate-900 text-white"
                : "border border-border bg-card text-sage hover:text-umbra",
            )}
          >
            {p.label}
          </button>
        ))}
        {preset === "custom" && (
          <div className="flex items-center gap-2 pl-2">
            <input
              type="date"
              value={customStart}
              max={todayKey}
              onChange={(e) => e.target.value && setCustomStart(e.target.value)}
              className="rounded-md border border-border bg-card px-2 py-1 text-xs text-umbra"
            />
            <span className="text-xs text-sage">to</span>
            <input
              type="date"
              value={customEnd}
              max={todayKey}
              onChange={(e) => e.target.value && setCustomEnd(e.target.value)}
              className="rounded-md border border-border bg-card px-2 py-1 text-xs text-umbra"
            />
          </div>
        )}
      </div>

      {isError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800"
        >
          <div>
            <p className="font-semibold">
              Historical report data could not be refreshed. Showing available initial records.
            </p>
            <p className="text-red-700">
              {error instanceof Error ? error.message : "Please try again."}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refetch()}
            className="rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-800 hover:bg-red-100"
          >
            Retry
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="stat-card">
          <div className="stat-card-label">Recorded Present Days</div>
          <div className="stat-card-value text-emerald-700">{presentDays}</div>
          <div className="text-xs text-sage">Days with verified activity</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Unrecorded Days</div>
          <div className="stat-card-value">{unrecordedDays}</div>
          <div className="text-xs text-sage">No recorded transit events</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Attendance Percentage</div>
          <div className="stat-card-value">{attendancePct}%</div>
          <div className="text-xs text-sage">
            Your attendance was {attendancePct}% during this period.
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Recorded Working Hours</div>
          <div className="stat-card-value">{totalHours}h</div>
          <div className="text-xs text-sage">Recorded working time: {totalHours} hours.</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Avg Daily Hours</div>
          <div className="stat-card-value">{avgHours}h</div>
          <div className="text-xs text-sage">Across {presentDays} present day(s)</div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-border bg-card p-4 lg:col-span-2">
          <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-sage">
            Working Hours Trend
          </h4>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={dailyRecords.slice(-31)}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(v: string) => v.slice(5)} />
                <YAxis tick={{ fontSize: 10 }} unit="h" />
                <Tooltip />
                <Bar dataKey="hours" name="Hours" fill="#10b981" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-sage">
            Attendance Distribution
          </h4>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={pieData}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={45}
                  outerRadius={70}
                  paddingAngle={2}
                >
                  {pieData.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {presenceAnalytics.topZones.length > 0 && (
        <div className="space-y-3 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-sage">
                Zone Utilization &amp; Presence Trends (Verified Evidence)
              </h4>
              <p className="text-[11px] text-sage/80">
                Only verified intervals count as completed visits. Open and uncertain sessions are tracked separately.
              </p>
            </div>
            <div className="flex gap-4 font-mono text-[11px]">
              <span className="text-umbra">
                Workspace Total: <strong>{presenceAnalytics.totalVerifiedWorkspaceMinutes}m</strong>
              </span>
              <span className="text-umbra">
                Avg/Active Day: <strong>{presenceAnalytics.monthlyAverageWorkspaceMinutes}m</strong>
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-muted/40 text-sage">
                <tr>
                  <th className="px-3 py-2 font-medium">Zone</th>
                  <th className="px-3 py-2 font-medium">Verified</th>
                  <th className="px-3 py-2 font-medium">Visits</th>
                  <th className="px-3 py-2 font-medium">Avg Visit</th>
                  <th className="px-3 py-2 font-medium">Longest</th>
                  <th className="px-3 py-2 font-medium">Open / Uncertain</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {presenceAnalytics.topZones.map((z) => (
                  <tr key={z.zone} className="hover:bg-muted/20">
                    <td className="px-3 py-2 font-mono text-umbra">{z.zone}</td>
                    <td className="px-3 py-2 font-mono text-emerald-700">
                      {z.verifiedDurationMinutes}m
                    </td>
                    <td className="px-3 py-2 font-mono text-umbra">{z.completedVisits}</td>
                    <td className="px-3 py-2 font-mono text-sage">
                      {z.averageVisitMinutes !== null ? `${z.averageVisitMinutes}m` : "—"}
                    </td>
                    <td className="px-3 py-2 font-mono text-sage">
                      {z.longestVerifiedVisitMinutes > 0 ? `${z.longestVerifiedVisitMinutes}m` : "—"}
                    </td>
                    <td className="px-3 py-2 font-mono text-sage">
                      {z.openVisits} / {z.uncertainVisits}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border bg-muted/40 text-sage">
            <tr>
              <th className="px-3 py-2 font-medium">Date</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 font-medium">First Entry</th>
              <th className="px-3 py-2 font-medium">Last Exit</th>
              <th className="px-3 py-2 font-medium">Recorded Hours</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {dailyRecords.slice(-31).reverse().map((r) => (
              <tr key={r.date} className="hover:bg-muted/20">
                <td className="px-3 py-2 font-mono text-umbra">{r.date}</td>
                <td className="px-3 py-2">
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[11px] font-medium",
                      r.status === "Present"
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-slate-100 text-slate-600",
                    )}
                  >
                    {r.status}
                  </span>
                </td>
                <td className="px-3 py-2 font-mono text-sage">{r.firstEntry}</td>
                <td className="px-3 py-2 font-mono text-sage">{r.lastExit}</td>
                <td className="px-3 py-2 font-mono text-umbra">{r.hours}h</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

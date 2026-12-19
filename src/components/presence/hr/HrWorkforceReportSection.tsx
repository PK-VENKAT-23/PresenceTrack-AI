import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Download, FileSpreadsheet, Printer, Search } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import * as XLSX from "xlsx";
import type { EnterpriseUser } from "@/lib/ambient";
import { getHrWorkforceReportTransits } from "@/lib/attendance.functions";
import { downloadText } from "@/lib/download";
import { cn } from "@/lib/utils";

type RangePreset =
  | "today"
  | "yesterday"
  | "this_week"
  | "this_month"
  | "last_month"
  | "last_6_months"
  | "this_year"
  | "custom";

interface HrWorkforceReportSectionProps {
  people: EnterpriseUser[];
}

function toIstDateKey(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y = 2026, m = 1, d = 1] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function presetBounds(preset: RangePreset, todayKey: string): { start: string; end: string } {
  const [y = 2026, m = 1, d = 1] = todayKey.split("-").map(Number);
  if (preset === "today") return { start: todayKey, end: todayKey };
  if (preset === "yesterday") {
    const yest = shiftDateKey(todayKey, -1);
    return { start: yest, end: yest };
  }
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
  if (preset === "last_6_months") return { start: shiftDateKey(todayKey, -180), end: todayKey };
  if (preset === "this_year") return { start: `${String(y).padStart(4, "0")}-01-01`, end: todayKey };
  return { start: todayKey, end: todayKey };
}

function csvEscape(val: string): string {
  if (/[",\n\r]/.test(val)) return `"${val.replace(/"/g, '""')}"`;
  return val;
}

export function HrWorkforceReportSection({ people }: HrWorkforceReportSectionProps) {
  const todayKey = useMemo(() => toIstDateKey(new Date()), []);
  const [preset, setPreset] = useState<RangePreset>("this_month");
  const [customStart, setCustomStart] = useState<string>(shiftDateKey(todayKey, -7));
  const [customEnd, setCustomEnd] = useState<string>(todayKey);
  const [departmentFilter, setDepartmentFilter] = useState<string>("ALL");
  const [search, setSearch] = useState<string>("");

  const { start, end } = useMemo(() => {
    if (preset === "custom") {
      return customStart <= customEnd
        ? { start: customStart, end: customEnd }
        : { start: customEnd, end: customStart };
    }
    return presetBounds(preset, todayKey);
  }, [preset, customStart, customEnd, todayKey]);

  const fetchHrTransits = useServerFn(getHrWorkforceReportTransits);
  const {
    data: transits = [],
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["hr-workforce-report-transits", start, end],
    queryFn: () => fetchHrTransits({ data: { startDate: start, endDate: end } }),
  });

  const departments = useMemo(() => {
    const set = new Set(people.map((p) => p.department || "Unassigned"));
    return ["ALL", ...Array.from(set).sort()];
  }, [people]);

  const filteredPeople = useMemo(() => {
    const q = search.trim().toLowerCase();
    return people.filter((p) => {
      const dept = p.department || "Unassigned";
      if (departmentFilter !== "ALL" && dept !== departmentFilter) return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.badge_id.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [people, departmentFilter, search]);

  const allowedUserIds = useMemo(() => new Set(filteredPeople.map((p) => p.id)), [filteredPeople]);

  const { employeeRows, dailyTrend, deptStats, totalHours, avgHours, presentEmployees } =
    useMemo(() => {
      const byUserDay = new Map<string, Map<string, number[]>>();
      const byDayUsers = new Map<string, Set<string>>();
      const byDayHours = new Map<string, number>();

      for (const t of transits) {
        if (!allowedUserIds.has(t.user_id)) continue;
        const dayKey = toIstDateKey(new Date(t.timestamp));
        const ts = new Date(t.timestamp).getTime();

        const userMap = byUserDay.get(t.user_id) ?? new Map<string, number[]>();
        const list = userMap.get(dayKey) ?? [];
        list.push(ts);
        userMap.set(dayKey, list);
        byUserDay.set(t.user_id, userMap);

        const daySet = byDayUsers.get(dayKey) ?? new Set<string>();
        daySet.add(t.user_id);
        byDayUsers.set(dayKey, daySet);
      }

      const empRows = filteredPeople.map((p) => {
        const userDays = byUserDay.get(p.id);
        let presentDays = 0;
        let hours = 0;
        if (userDays) {
          for (const [dayKey, times] of userDays) {
            presentDays += 1;
            const minT = Math.min(...times);
            const maxT = Math.max(...times);
            const h = Math.round(((maxT - minT) / 3600000) * 100) / 100;
            hours += h;
            byDayHours.set(dayKey, (byDayHours.get(dayKey) ?? 0) + h);
          }
        }
        return {
          id: p.id,
          name: p.name,
          badgeId: p.badge_id,
          department: p.department || "Unassigned",
          presentDays,
          hours: Math.round(hours * 10) / 10,
          status: presentDays > 0 ? ("Present" as const) : ("Unrecorded" as const),
        };
      });

      const trend: { date: string; present: number; hours: number }[] = [];
      let cursor = start;
      let guard = 0;
      while (cursor <= end && guard < 370) {
        guard += 1;
        trend.push({
          date: cursor,
          present: byDayUsers.get(cursor)?.size ?? 0,
          hours: Math.round((byDayHours.get(cursor) ?? 0) * 10) / 10,
        });
        cursor = shiftDateKey(cursor, 1);
      }

      const deptMap = new Map<string, { department: string; total: number; present: number }>();
      for (const r of empRows) {
        const cur = deptMap.get(r.department) ?? {
          department: r.department,
          total: 0,
          present: 0,
        };
        cur.total += 1;
        if (r.presentDays > 0) cur.present += 1;
        deptMap.set(r.department, cur);
      }

      const totalH = Math.round(empRows.reduce((s, r) => s + r.hours, 0) * 10) / 10;
      const presentEmp = empRows.filter((r) => r.presentDays > 0).length;
      const avgH = presentEmp > 0 ? Math.round((totalH / presentEmp) * 10) / 10 : 0;

      return {
        employeeRows: empRows,
        dailyTrend: trend,
        deptStats: Array.from(deptMap.values()),
        totalHours: totalH,
        avgHours: avgH,
        presentEmployees: presentEmp,
      };
    }, [transits, allowedUserIds, filteredPeople, start, end]);

  const totalEmployees = filteredPeople.length;
  const unrecordedEmployees = Math.max(0, totalEmployees - presentEmployees);
  const attendanceRate =
    totalEmployees > 0 ? Math.round((presentEmployees / totalEmployees) * 100) : 0;

  const pieData = [
    { name: "Present", value: presentEmployees, color: "#10b981" },
    { name: "Unrecorded", value: unrecordedEmployees, color: "#cbd5e1" },
  ];

  const handleCsvExport = () => {
    const header = [
      "Period Start",
      "Period End",
      "Employee",
      "Badge ID",
      "Department",
      "Status",
      "Present Days",
      "Recorded Hours",
    ].join(",");
    const lines = employeeRows.map((r) =>
      [
        start,
        end,
        r.name,
        r.badgeId,
        r.department,
        r.status,
        String(r.presentDays),
        String(r.hours),
      ]
        .map(csvEscape)
        .join(","),
    );
    downloadText(`presencetrack-hr-${start}-to-${end}.csv`, [header, ...lines].join("\r\n"), "text/csv");
  };

  const handleExcelExport = () => {
    const wb = XLSX.utils.book_new();
    const summarySheet = XLSX.utils.json_to_sheet([
      {
        "Period Start": start,
        "Period End": end,
        "Department Filter": departmentFilter,
        "Total Employees": totalEmployees,
        "Recorded Present": presentEmployees,
        "Unrecorded": unrecordedEmployees,
        "Attendance Rate (%)": attendanceRate,
        "Total Recorded Hours": totalHours,
        "Avg Hours / Present Employee": avgHours,
      },
    ]);
    const detailsSheet = XLSX.utils.json_to_sheet(
      employeeRows.map((r) => ({
        Employee: r.name,
        "Badge ID": r.badgeId,
        Department: r.department,
        Status: r.status,
        "Present Days": r.presentDays,
        "Recorded Hours": r.hours,
      })),
    );
    const deptSheet = XLSX.utils.json_to_sheet(
      deptStats.map((d) => ({
        Department: d.department,
        "Total Employees": d.total,
        "Recorded Present": d.present,
        "Attendance Rate (%)": d.total > 0 ? Math.round((d.present / d.total) * 100) : 0,
      })),
    );
    XLSX.utils.book_append_sheet(wb, summarySheet, "Workforce Summary");
    XLSX.utils.book_append_sheet(wb, detailsSheet, "Attendance Details");
    XLSX.utils.book_append_sheet(wb, deptSheet, "Department Analysis");
    XLSX.writeFile(wb, `presencetrack-hr-${start}-to-${end}.xlsx`);
  };

  const presets: { id: RangePreset; label: string }[] = [
    { id: "today", label: "Today" },
    { id: "yesterday", label: "Yesterday" },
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
            Attendance Reports &amp; Workforce Analytics
          </h3>
          <p className="text-xs text-sage">
            Reporting period: <span className="font-medium text-umbra">{start}</span> to{" "}
            <span className="font-medium text-umbra">{end}</span> (Asia/Kolkata)
            {isLoading ? " · Loading records…" : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <button
            type="button"
            onClick={handleCsvExport}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-umbra hover:bg-muted"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </button>
          <button
            type="button"
            onClick={handleExcelExport}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-umbra hover:bg-muted"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" /> Excel (.xlsx)
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            <Printer className="h-3.5 w-3.5" /> Print / PDF
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex flex-wrap items-center gap-1.5">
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

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-sage" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search employee or badge…"
              className="rounded-md border border-border bg-card py-1 pl-8 pr-2.5 text-xs text-umbra"
            />
          </div>
          <select
            value={departmentFilter}
            onChange={(e) => setDepartmentFilter(e.target.value)}
            className="rounded-md border border-border bg-card px-2.5 py-1 text-xs text-umbra"
          >
            {departments.map((d) => (
              <option key={d} value={d}>
                {d === "ALL" ? "All Departments" : d}
              </option>
            ))}
          </select>
        </div>
      </div>

      {isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800"
        >
          <div>
            <p className="font-semibold">Workforce report data could not be loaded.</p>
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
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <div className="stat-card">
          <div className="stat-card-label">Total Employees</div>
          <div className="stat-card-value">{totalEmployees}</div>
          <div className="text-xs text-sage">Matching current filter</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Recorded Present</div>
          <div className="stat-card-value text-emerald-700">{presentEmployees}</div>
          <div className="text-xs text-sage">Employees with verified activity</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Unrecorded</div>
          <div className="stat-card-value">{unrecordedEmployees}</div>
          <div className="text-xs text-sage">No recorded transit events</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Attendance Rate</div>
          <div className="stat-card-value">{attendanceRate}%</div>
          <div className="text-xs text-sage">
            {attendanceRate}% of filtered employees had verified activity.
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Total Working Hours</div>
          <div className="stat-card-value">{totalHours}h</div>
          <div className="text-xs text-sage">Across all recorded days</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-label">Avg Hours / Employee</div>
          <div className="stat-card-value">{avgHours}h</div>
          <div className="text-xs text-sage">Among present employees</div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-4">
          <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-sage">
            Attendance Trend (Present Employees)
          </h4>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={dailyTrend.slice(-31)}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(v: string) => v.slice(5)} />
                <YAxis tick={{ fontSize: 10 }} allowDecimals={false} />
                <Tooltip />
                <Line type="monotone" dataKey="present" name="Present" stroke="#10b981" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-sage">
            Department-wise Attendance
          </h4>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={deptStats}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="department" tick={{ fontSize: 10 }} />
                <YAxis tick={{ fontSize: 10 }} allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="present" name="Present" fill="#0f172a" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-sage">
            Working Hours Analysis
          </h4>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={dailyTrend.slice(-31)}>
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

      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border bg-muted/40 text-sage">
            <tr>
              <th className="px-3 py-2 font-medium">Employee</th>
              <th className="px-3 py-2 font-medium">Badge</th>
              <th className="px-3 py-2 font-medium">Department</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 font-medium">Present Days</th>
              <th className="px-3 py-2 font-medium">Recorded Hours</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {employeeRows.map((r) => (
              <tr key={r.id} className="hover:bg-muted/20">
                <td className="px-3 py-2 font-medium text-umbra">{r.name}</td>
                <td className="px-3 py-2 font-mono text-sage">{r.badgeId}</td>
                <td className="px-3 py-2 text-sage">{r.department}</td>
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
                <td className="px-3 py-2 font-mono text-umbra">{r.presentDays}</td>
                <td className="px-3 py-2 font-mono text-umbra">{r.hours}h</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
        </>
      )}
    </section>
  );
}

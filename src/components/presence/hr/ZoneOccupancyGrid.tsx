import { calculateZonePresence, type RawTransitEvent } from "@/lib/zone-presence";
import { deriveDailyAttendanceFromPresence } from "@/lib/presence-attendance";
import { calculateWorkforceIntelligence } from "@/lib/workforce-intelligence";
import { calculateSpaceIntelligence } from "@/lib/space-intelligence";

interface ZoneOccupancyProps {
  workspaceCount: number;
  commonCount: number;
  enrolled: number;
  peakIngress: { count: number; hour: number | null };
  /** Optional authorized transit events for evidence-based zone breakdown. */
  evidenceTransits?: RawTransitEvent[];
  /** Optional explicit employeeId -> department mapping. */
  departmentByEmployee?: Record<string, string>;
}

/** Headcount split: workspace floors vs. cafeterias/lounges. */
export function ZoneOccupancyGrid({
  workspaceCount,
  commonCount,
  enrolled,
  peakIngress,
  evidenceTransits,
  departmentByEmployee,
}: ZoneOccupancyProps) {
  const evidence =
    evidenceTransits && evidenceTransits.length > 0
      ? calculateZonePresence(evidenceTransits, { timezone: "Asia/Kolkata" })
      : null;
  const workforceIntel =
    evidenceTransits && evidenceTransits.length > 0
      ? calculateWorkforceIntelligence(evidenceTransits, {
          timezone: "Asia/Kolkata",
          ...(departmentByEmployee ? { departmentByEmployee } : {}),
        })
      : null;
  const spaceIntel =
    evidenceTransits && evidenceTransits.length > 0
      ? calculateSpaceIntelligence(evidenceTransits, { timezone: "Asia/Kolkata" })
      : null;
  const attendanceEvidenceCounts = (() => {
    if (!evidenceTransits || evidenceTransits.length === 0) return null;
    const empIds = Array.from(new Set(evidenceTransits.map((e) => e.employeeId)));
    const firstDate = evidenceTransits[0]?.timestamp.slice(0, 10) ?? "2026-01-01";
    let verified = 0;
    let insufficient = 0;
    let nonQualifying = 0;
    const rows = empIds.map((employeeId) => {
      const r = deriveDailyAttendanceFromPresence({ employeeId, date: firstDate, events: evidenceTransits });
      if (r.evidenceStatus === "VERIFIED_WORKSPACE") verified += 1;
      else if (r.evidenceStatus === "INSUFFICIENT_EVIDENCE") insufficient += 1;
      else nonQualifying += 1;
      return r;
    });
    return { verified, insufficient, nonQualifying, rows };
  })();
  const onSite = workspaceCount + commonCount;
  const cards = [
    {
      label: "On-site presence",
      value: String(onSite),
      sub: `${enrolled} enrolled · ${enrolled ? ((onSite / enrolled) * 100).toFixed(1) : "0.0"}%`,
      dot: "bg-success",
    },
    {
      label: "Active in workspace",
      value: String(workspaceCount),
      sub: "personnel",
      dot: "bg-success",
    },
    {
      label: "In cafeterias & lounges",
      value: String(commonCount),
      sub: "personnel",
      dot: "bg-warning",
    },
    {
      label: "Peak ingress rate",
      value: String(peakIngress.count),
      sub:
        peakIngress.hour === null
          ? "no entries yet today"
          : `transits/hr (${String(peakIngress.hour).padStart(2, "0")}:00 IST)`,
      dot: "bg-penna",
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((card, i) => (
          <div
            key={card.label}
            className="stat-card animate-fade-in"
            style={{ animationDelay: `${i * 60}ms` }}
          >
            <div className="flex items-center justify-between">
              <span className="stat-card-label">{card.label}</span>
              <span className={`h-2 w-2 rounded-full ${card.dot}`} />
            </div>
            <div className="stat-card-value">{card.value}</div>
            <div className="mt-1 truncate text-xs text-sage">{card.sub}</div>
          </div>
        ))}
      </div>

      {evidence && evidence.zoneTotals.length > 0 && (
        <div className="glass-card p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-sage">
            <span className="font-semibold text-umbra">Zone Presence Evidence Breakdown (Asia/Kolkata)</span>
            <span className="font-mono text-[11px]">
              Duplicates skipped: {evidence.duplicateEventsSkipped} · Conflicts: {evidence.conflictingEventsFlagged}
              {attendanceEvidenceCounts
                ? ` · Attendance: ${attendanceEvidenceCounts.verified} verified / ${attendanceEvidenceCounts.insufficient} insufficient / ${attendanceEvidenceCounts.nonQualifying} non-qualifying`
                : ""}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-[10px] uppercase text-muted-foreground border-b border-border/50">
                <tr>
                  <th className="py-1.5 pr-3">Zone</th>
                  <th className="py-1.5 pr-3 text-right">Employees</th>
                  <th className="py-1.5 pr-3 text-right">Peak</th>
                  <th className="py-1.5 pr-3 text-right">Verified Dwell</th>
                  <th className="py-1.5 pr-3 text-right">Avg Visit</th>
                  <th className="py-1.5 pr-3 text-right">Completed</th>
                  <th className="py-1.5 pr-3 text-right">Open</th>
                  <th className="py-1.5 text-right">Uncertain</th>
                </tr>
              </thead>
              <tbody className="font-mono text-[11px]">
                {evidence.zoneTotals.map((z) => {
                  const intel = workforceIntel?.zoneOccupancy.find((o) => o.zone === z.zone);
                  return (
                  <tr key={z.zone} className="border-b border-border/30 last:border-0">
                    <td className="py-1.5 pr-3 font-sans text-umbra">{z.zone.replace(/_/g, " ")}</td>
                    <td className="py-1.5 pr-3 text-right text-umbra">{intel?.verifiedEmployees ?? 0}</td>
                    <td className="py-1.5 pr-3 text-right text-umbra">{intel?.peakVerifiedOccupancy ?? 0}</td>
                    <td className="py-1.5 pr-3 text-right text-emerald-700">
                      {z.completedVisits > 0 ? `${z.verifiedDurationMinutes}m` : "—"}
                    </td>
                    <td className="py-1.5 pr-3 text-right text-sage">
                      {intel?.averageVisitMinutes !== null && intel?.averageVisitMinutes !== undefined
                        ? `${intel.averageVisitMinutes}m`
                        : "—"}
                    </td>
                    <td className="py-1.5 pr-3 text-right text-umbra">{z.completedVisits}</td>
                    <td className="py-1.5 pr-3 text-right text-amber-700">{z.openVisits}</td>
                    <td className="py-1.5 text-right text-rose-700">{z.uncertainVisits}</td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {workforceIntel && workforceIntel.departments.length > 0 && (
            <div className="pt-2 border-t border-border/50 space-y-1.5">
              <div className="text-[11px] font-semibold text-umbra">
                Department-Wise Workforce Distribution (Verified Evidence)
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-[10px] uppercase text-muted-foreground border-b border-border/50">
                    <tr>
                      <th className="py-1.5 pr-3">Department</th>
                      <th className="py-1.5 pr-3 text-right">Employees</th>
                      <th className="py-1.5 pr-3 text-right">Workspace</th>
                      <th className="py-1.5 pr-3 text-right">Total Verified</th>
                      <th className="py-1.5 text-right">Visits</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono text-[11px]">
                    {workforceIntel.departments.map((d) => (
                      <tr key={d.department} className="border-b border-border/30 last:border-0">
                        <td className="py-1.5 pr-3 font-sans text-umbra">{d.department}</td>
                        <td className="py-1.5 pr-3 text-right text-umbra">{d.employeeCount}</td>
                        <td className="py-1.5 pr-3 text-right text-emerald-700">
                          {d.verifiedWorkspaceMinutes}m
                        </td>
                        <td className="py-1.5 pr-3 text-right text-umbra">
                          {d.totalVerifiedMinutes}m
                        </td>
                        <td className="py-1.5 text-right text-sage">{d.completedVisits}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {spaceIntel && spaceIntel.hourlyHeatmap.length > 0 && (
            <div className="pt-2 border-t border-border/50 space-y-1.5">
              <div className="text-[11px] font-semibold text-umbra">
                Hourly Zone Occupancy Heatmap (Verified Evidence · Asia/Kolkata)
              </div>
              <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
                {spaceIntel.hourlyHeatmap.map((cell) => (
                  <span
                    key={`${cell.zone}-${cell.hour}`}
                    className="rounded border border-emerald-200 bg-emerald-50/70 px-2 py-0.5 text-emerald-800"
                  >
                    {cell.zone.replace(/_/g, " ")} · {String(cell.hour).padStart(2, "0")}:00 ({cell.verifiedMinutes}m)
                  </span>
                ))}
              </div>
            </div>
          )}
          {attendanceEvidenceCounts && attendanceEvidenceCounts.rows.length > 0 && (
            <div className="pt-2 border-t border-border/50 space-y-1.5">
              <div className="text-[11px] font-semibold text-umbra">
                Employee-Wise Derived Attendance (Qualifying Workspace Evidence)
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-[10px] uppercase text-muted-foreground border-b border-border/50">
                    <tr>
                      <th className="py-1 pr-3">Employee ID</th>
                      <th className="py-1 pr-3">Classification</th>
                      <th className="py-1 pr-3">Evidence</th>
                      <th className="py-1 pr-3 text-right">Work</th>
                      <th className="py-1 pr-3 text-right">Late</th>
                      <th className="py-1 text-right">Early</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono text-[11px]">
                    {attendanceEvidenceCounts.rows.map((r) => (
                      <tr key={r.employeeId} className="border-b border-border/30 last:border-0">
                        <td className="py-1 pr-3 text-umbra">{r.employeeId}</td>
                        <td className="py-1 pr-3 text-umbra">{r.evaluation.classification}</td>
                        <td className="py-1 pr-3 text-sage">{r.evidenceStatus.replace(/_/g, " ")}</td>
                        <td className="py-1 pr-3 text-right text-emerald-700">{r.evaluation.workingMinutes}m</td>
                        <td className="py-1 pr-3 text-right text-amber-700">{r.evaluation.lateMinutes}m</td>
                        <td className="py-1 text-right text-rose-700">{r.evaluation.earlyDepartureMinutes}m</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

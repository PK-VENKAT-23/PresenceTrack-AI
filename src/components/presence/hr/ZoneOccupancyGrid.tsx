import { calculateZonePresence, type RawTransitEvent } from "@/lib/zone-presence";

interface ZoneOccupancyProps {
  workspaceCount: number;
  commonCount: number;
  enrolled: number;
  peakIngress: { count: number; hour: number | null };
  /** Optional authorized transit events for evidence-based zone breakdown. */
  evidenceTransits?: RawTransitEvent[];
}

/** Headcount split: workspace floors vs. cafeterias/lounges. */
export function ZoneOccupancyGrid({
  workspaceCount,
  commonCount,
  enrolled,
  peakIngress,
  evidenceTransits,
}: ZoneOccupancyProps) {
  const evidence =
    evidenceTransits && evidenceTransits.length > 0
      ? calculateZonePresence(evidenceTransits, { timezone: "Asia/Kolkata" })
      : null;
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
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-[10px] uppercase text-muted-foreground border-b border-border/50">
                <tr>
                  <th className="py-1.5 pr-3">Zone</th>
                  <th className="py-1.5 pr-3 text-right">Verified Dwell</th>
                  <th className="py-1.5 pr-3 text-right">Completed</th>
                  <th className="py-1.5 pr-3 text-right">Open</th>
                  <th className="py-1.5 text-right">Uncertain</th>
                </tr>
              </thead>
              <tbody className="font-mono text-[11px]">
                {evidence.zoneTotals.map((z) => (
                  <tr key={z.zone} className="border-b border-border/30 last:border-0">
                    <td className="py-1.5 pr-3 font-sans text-umbra">{z.zone.replace(/_/g, " ")}</td>
                    <td className="py-1.5 pr-3 text-right text-emerald-700">
                      {z.completedVisits > 0 ? `${z.verifiedDurationMinutes}m` : "—"}
                    </td>
                    <td className="py-1.5 pr-3 text-right text-umbra">{z.completedVisits}</td>
                    <td className="py-1.5 pr-3 text-right text-amber-700">{z.openVisits}</td>
                    <td className="py-1.5 text-right text-rose-700">{z.uncertainVisits}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

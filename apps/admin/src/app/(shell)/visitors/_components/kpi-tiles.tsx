import type { ReactNode } from "react";
import { Card } from "@ammari/ui";
import { formatNumber } from "@ammari/ui/lib";
import { computeDelta, formatDeltaPercent, formatPercentBps, type Delta } from "@/lib/overview/format";
import { conversionBps, type Totals } from "@/lib/visitors/metrics";

/** The arrow carries the meaning, so colour is never the only signal. */
function DeltaLine({ delta, comparison }: { delta: Delta; comparison: string }) {
  if (delta.direction === "none") return <p className="text-sm text-neutral-600">Belum ada data pembanding</p>;
  if (delta.direction === "same") return <p className="text-sm text-neutral-600">Sama dengan {comparison}</p>;
  const up = delta.direction === "up";
  return (
    <p className={up ? "text-sm text-success-700" : "text-sm text-danger-700"}>
      <span aria-hidden="true">{up ? "▲" : "▼"} </span>
      <span className="sr-only">{up ? "Naik " : "Turun "}</span>
      <span className="font-medium tabular-nums">{formatDeltaPercent(delta.changeBps ?? 0)}</span> dibanding {comparison}
    </p>
  );
}

function Tile({ label, value, delta, comparison, testId, children }: { label: string; value: ReactNode; delta: Delta; comparison: string; testId: string; children?: ReactNode }) {
  return (
    <Card className="flex min-w-0 flex-col gap-1" data-testid={testId}>
      <h3 className="text-sm font-medium text-neutral-600">{label}</h3>
      <p className="truncate text-2xl font-semibold tabular-nums text-neutral-900" data-testid={`${testId}-value`}>
        {value}
      </p>
      <DeltaLine delta={delta} comparison={comparison} />
      {children}
    </Card>
  );
}

/** Conversion in bps as "1,5%", or a dash when there were no sessions. */
export function formatConversion(bps: number | null): string {
  return bps === null ? "-" : formatPercentBps(bps);
}

/** Pengunjung unik, Sesi, Halaman dilihat and Tingkat konversi, each against the period before. The
 * conversion delta compares the rates themselves (basis points), not the counts. */
export function KpiTiles({ totals, previous, comparison }: { totals: Totals; previous: Totals; comparison: string }) {
  const rate = conversionBps(totals);
  const previousRate = conversionBps(previous);
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4" data-testid="visitors-kpis">
      <Tile label="Pengunjung unik" testId="kpi-visitors" value={formatNumber(totals.visitors)} delta={computeDelta(totals.visitors, previous.visitors)} comparison={comparison}>
        <p className="text-sm text-neutral-600">Pengunjung unik dihitung per hari</p>
      </Tile>
      <Tile label="Sesi" testId="kpi-sessions" value={formatNumber(totals.sessions)} delta={computeDelta(totals.sessions, previous.sessions)} comparison={comparison} />
      <Tile label="Halaman dilihat" testId="kpi-page-views" value={formatNumber(totals.pageViews)} delta={computeDelta(totals.pageViews, previous.pageViews)} comparison={comparison} />
      <Tile label="Tingkat konversi" testId="kpi-conversion" value={formatConversion(rate)} delta={computeDelta(rate ?? 0, previousRate ?? 0)} comparison={comparison}>
        <p className="text-sm text-neutral-600 tabular-nums">{formatNumber(totals.funnelPurchase)} sesi dengan pembelian lunas</p>
      </Tile>
    </div>
  );
}

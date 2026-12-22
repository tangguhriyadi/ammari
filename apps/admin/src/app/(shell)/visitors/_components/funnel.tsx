import { formatNumber } from "@ammari/ui/lib";
import { RankBar } from "@/components/charts/rank-bars";
import { formatPercentBps } from "@/lib/overview/format";
import type { FunnelStep } from "@/lib/visitors/metrics";

const pct = (bps: number | null) => (bps === null ? "-" : formatPercentBps(bps));

/** Corong penjualan: sessions reaching each step, with the share of the step before and of the first. */
export function Funnel({ steps }: { steps: readonly FunnelStep[] }) {
  const max = Math.max(1, ...steps.map((step) => step.count));
  return (
    <section aria-labelledby="visitors-funnel-title" className="flex flex-col gap-3" data-testid="visitors-funnel">
      <div className="flex flex-col gap-1">
        <h2 id="visitors-funnel-title" className="text-lg font-semibold text-neutral-900">
          Corong penjualan
        </h2>
        <p className="text-pretty text-sm text-neutral-600">Jumlah sesi yang sampai di tiap langkah, dari melihat produk sampai membayar.</p>
      </div>
      <ol className="flex flex-col gap-4 rounded-lg border border-neutral-200 bg-white p-4">
        {steps.map((step, index) => (
          <li key={step.key} className="flex flex-col gap-1.5" data-testid={`funnel-${step.key}`}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-medium text-neutral-900">{step.label}</span>
              <span className="text-lg font-semibold tabular-nums text-neutral-900" data-testid={`funnel-${step.key}-count`}>
                {formatNumber(step.count)}
              </span>
            </div>
            <RankBar value={step.count} max={max} />
            <p className="text-sm text-neutral-600 tabular-nums" data-testid={`funnel-${step.key}-rates`}>
              {index === 0 ? "Langkah pertama" : `${pct(step.stepBps)} dari langkah sebelumnya · ${pct(step.overallBps)} dari Lihat produk`}
            </p>
          </li>
        ))}
      </ol>
    </section>
  );
}

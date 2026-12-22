import { axisLabelStep, niceScale, scaleBps } from "@/lib/overview/charts";
import { ChartCard, ChartLegend, ChartTable, GridLines, XAxisLabels, YAxisLabels } from "./chart-parts";

export interface DailyLineDatum {
  /** "2026-12-20": the key. */
  key: string;
  /** "20 Des 2026", for the table and the hover title. */
  label: string;
  /** "20 Des", under the axis. */
  axisLabel: string;
  primary: number;
  secondary: number;
}

const STEP = 10;

/**
 * Two daily counts as lines: the primary one solid brand, the secondary dashed black, so line style
 * (not only colour) tells them apart and the legend names them. One point per day, at its column's
 * middle so it lines up with the x-axis labels. Server-rendered like the other charts, with a
 * visually hidden table holding every number (docs/plans/visitor-analytics.md §6).
 */
export function DailyLine({
  id,
  title,
  summary,
  data,
  primaryLabel,
  secondaryLabel,
  formatValue,
  testId,
}: {
  id: string;
  title: string;
  summary: string;
  data: readonly DailyLineDatum[];
  primaryLabel: string;
  secondaryLabel: string;
  formatValue: (value: number) => string;
  testId?: string;
}) {
  const scale = niceScale(Math.max(0, ...data.map((datum) => Math.max(datum.primary, datum.secondary))), { integer: true });
  const width = data.length * STEP;
  const x = (index: number) => (index + 0.5) * STEP;
  const y = (value: number) => 100 - scaleBps(value, scale.max) / 100;
  const points = (pick: (datum: DailyLineDatum) => number) => data.map((datum, index) => `${x(index)},${y(pick(datum))}`).join(" ");

  return (
    <ChartCard id={id} title={title} summary={summary} testId={testId}>
      <div className="flex flex-col gap-2">
        <div aria-hidden="true" className="flex h-44 gap-2 pt-2">
          <YAxisLabels scale={scale} formatTick={formatValue} />
          <div className="relative min-w-0 flex-1">
            <div className="relative h-full">
              <svg viewBox={`0 0 ${width} 100`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
                <GridLines scale={scale} width={width} />
                <polyline points={points((datum) => datum.secondary)} fill="none" strokeWidth={2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" className="stroke-black" />
                <polyline points={points((datum) => datum.primary)} fill="none" strokeWidth={3} vectorEffect="non-scaling-stroke" className="stroke-brand" />
              </svg>
              {data.length === 1 &&
                data.map((datum) => (
                  <span
                    key={`${datum.key}-secondary`}
                    className="absolute size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-black bg-white"
                    style={{ left: "50%", bottom: `${scaleBps(datum.secondary, scale.max) / 100}%` }}
                    title={`${datum.label}: ${formatValue(datum.secondary)} ${secondaryLabel.toLowerCase()}`}
                  />
                ))}
              {data.length <= 31 &&
                data.map((datum, index) => (
                  <span
                    key={datum.key}
                    className="absolute size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-white bg-brand"
                    style={{ left: `${((index + 0.5) / data.length) * 100}%`, bottom: `${scaleBps(datum.primary, scale.max) / 100}%` }}
                    title={`${datum.label}: ${formatValue(datum.primary)} ${primaryLabel.toLowerCase()}`}
                  />
                ))}
            </div>
          </div>
        </div>
        <XAxisLabels labels={data.map((datum) => datum.axisLabel)} step={axisLabelStep(data.length)} emphasizeLast />
        <ChartLegend
          items={[
            { kind: "line", label: primaryLabel },
            { kind: "dashed", label: secondaryLabel },
          ]}
        />
      </div>
      <ChartTable caption={title} headers={["Tanggal", primaryLabel, secondaryLabel]} rows={data.map((datum) => [datum.label, formatValue(datum.primary), formatValue(datum.secondary)])} />
    </ChartCard>
  );
}

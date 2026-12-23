import { Breadcrumb, PageHeader } from "@ammari/ui";
import { jakartaDate } from "@ammari/commerce/jakarta-day";
import { DailyLine } from "@/components/charts/daily-line";
import { requireVisitorAnalyticsAccess } from "@/lib/visitors/access";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { formatCalendarDate, formatDateRange } from "@/lib/overview/format";
import { formatNumber } from "@ammari/ui/lib";
import { loadVisitorReport } from "@/lib/visitors/queries";
import { resolveVisitorRange, visitorRangeParamsFromSearch } from "@/lib/visitors/range";
import { Cities, Devices, Sources, TopPages, TopProducts } from "./_components/breakdowns";
import { Funnel } from "./_components/funnel";
import { KpiTiles } from "./_components/kpi-tiles";
import { OptOutButtons } from "./_components/optout-button";
import { VisitorRangePicker } from "./_components/range-picker";

// "Pengunjung" (docs/plans/visitor-analytics.md §6): first-party storefront analytics for the owner.
// analytics.view is checked here and again inside every loader. Days before today are the daily
// rollups, today is the rollup's own SQL run live (see lib/visitors/queries.ts).

const shortDay = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "UTC" });
const axisDay = (day: string) => shortDay.format(new Date(`${day}T00:00:00Z`));

export default async function VisitorsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireVisitorAnalyticsAccess();
  const now = new Date();
  const resolved = resolveVisitorRange(visitorRangeParamsFromSearch(await searchParams), now);
  const report = await loadVisitorReport(resolved, now);
  const comparison = resolved.days === 1 ? formatCalendarDate(resolved.previousFromDate) : `${resolved.days} hari sebelumnya`;

  return (
    <>
      <Breadcrumb items={rootCrumbs("/visitors")} />
      <PageHeader title="Pengunjung" description={`Kunjungan ke situs ammari.id, ${formatDateRange(resolved.fromDate, resolved.toDate)}. Tanpa cookie dan tanpa data pribadi.`} />
      <div className="flex flex-col gap-8">
        <VisitorRangePicker resolved={resolved} today={jakartaDate(now)} />
        {!report.hasData && (
          <p className="rounded-lg border border-dashed border-neutral-300 p-4 text-neutral-700" role="status" data-testid="visitors-empty">
            Belum ada data kunjungan di rentang ini. Angka muncul setelah ada pengunjung, dan ringkasan hari kemarin diperbarui tiap jam.
          </p>
        )}
        <KpiTiles totals={report.totals} previous={report.previous} comparison={comparison} />
        <DailyLine
          id="visitors-daily"
          testId="visitors-daily"
          title="Pengunjung per hari"
          summary={`${formatNumber(report.totals.visitors)} pengunjung unik dan ${formatNumber(report.totals.pageViews)} halaman dilihat, ${formatDateRange(resolved.fromDate, resolved.toDate)}.`}
          data={report.daily.map((point) => ({ key: point.day, label: formatCalendarDate(point.day), axisLabel: axisDay(point.day), primary: point.visitors, secondary: point.pageViews }))}
          primaryLabel="Pengunjung"
          secondaryLabel="Halaman dilihat"
          formatValue={formatNumber}
        />
        <Funnel steps={report.funnel} />
        <Sources rows={report.sources} />
        <TopProducts rows={report.products} />
        <TopPages rows={report.pages} />
        <Devices devices={report.devices} browsers={report.browsers} />
        <Cities rows={report.locations} />
        <OptOutButtons />
      </div>
    </>
  );
}

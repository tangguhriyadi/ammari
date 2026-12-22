import { Button, FilterTabs, Input, Label } from "@ammari/ui";
import { DEFAULT_VISITOR_RANGE, MAX_CUSTOM_RANGE_DAYS, type ResolvedVisitorRange, type VisitorRange } from "@/lib/visitors/range";

const LABELS: Record<VisitorRange, string> = { today: "Hari ini", "7d": "7 hari", "30d": "30 hari", custom: "Pilih tanggal" };
const ORDER: readonly VisitorRange[] = ["today", "7d", "30d", "custom"];
// The default has no param, so a bare /visitors is "7 hari" and its tab is active there.
const OPTIONS = ORDER.map((range) => ({ label: LABELS[range], value: range === DEFAULT_VISITOR_RANGE ? undefined : range }));

/** URL-driven like every filter in the admin: no client state, so the range survives a reload and a
 * shared link. "Pilih tanggal" is a plain GET form: the server validates it (resolveVisitorRange). */
export function VisitorRangePicker({ resolved, today }: { resolved: ResolvedVisitorRange; today: string }) {
  const activeValue = resolved.customRequested ? "custom" : resolved.range === DEFAULT_VISITOR_RANGE ? undefined : resolved.range;
  return (
    <div className="flex flex-col gap-3">
      <FilterTabs basePath="/visitors" paramName="range" options={OPTIONS} activeValue={activeValue} aria-label="Pilih rentang tanggal" />
      {resolved.customRequested && (
        <form method="get" action="/visitors" className="flex flex-col gap-3 rounded-lg border border-neutral-200 bg-white p-4 sm:flex-row sm:items-end">
          <input type="hidden" name="range" value="custom" />
          <div className="grid grid-cols-2 gap-3 sm:flex">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="visitors-from">Dari</Label>
              <Input id="visitors-from" name="from" type="date" max={today} defaultValue={resolved.customInvalid ? "" : resolved.fromDate} required />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="visitors-to">Sampai</Label>
              <Input id="visitors-to" name="to" type="date" max={today} defaultValue={resolved.customInvalid ? "" : resolved.toDate} required />
            </div>
          </div>
          <Button type="submit" variant="secondary">
            Tampilkan
          </Button>
          {resolved.customInvalid && (
            <p role="alert" className="text-sm text-danger-700 sm:self-center">
              Pilih rentang yang valid, paling lama {MAX_CUSTOM_RANGE_DAYS} hari dan tidak melewati hari ini. Sekarang menampilkan 7 hari.
            </p>
          )}
        </form>
      )}
    </div>
  );
}

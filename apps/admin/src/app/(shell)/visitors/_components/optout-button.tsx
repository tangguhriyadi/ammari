import { cn } from "@ammari/ui";
import { getMainSiteUrl } from "@/lib/main-site-url";

const LINK = cn(
  "inline-flex min-h-11 items-center justify-center rounded-md border border-neutral-500 bg-white px-4 text-base font-medium text-neutral-700",
  "hover:bg-neutral-50 active:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2",
);

/** The staff opt-out (docs/plans/visitor-analytics.md §3.1): opening the storefront with
 * `?ammari_optout=1` makes its beacon store a yes/no flag in that browser, so this device is not
 * counted. `0` clears it. Both open in a new tab; nothing is stored by the admin. */
export function OptOutButtons() {
  const site = getMainSiteUrl();
  return (
    <section aria-labelledby="visitors-optout-title" className="flex flex-col gap-3 rounded-lg border border-neutral-200 bg-white p-4" data-testid="visitors-optout">
      <div className="flex flex-col gap-1">
        <h2 id="visitors-optout-title" className="text-lg font-semibold text-neutral-900">
          Perangkat ini
        </h2>
        <p className="text-pretty text-sm text-neutral-600">
          Supaya kunjungan tim sendiri tidak ikut terhitung, buka situs dengan tombol ini sekali di setiap perangkat yang dipakai staf. Browser hanya menyimpan tanda ya/tidak, tanpa kode pengenal.
        </p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <a href={`${site}/?ammari_optout=1`} target="_blank" rel="noopener noreferrer" className={LINK}>
          Jangan hitung perangkat ini di statistik
        </a>
        <a href={`${site}/?ammari_optout=0`} target="_blank" rel="noopener noreferrer" className={LINK}>
          Hitung lagi
        </a>
      </div>
    </section>
  );
}

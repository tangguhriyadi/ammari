import { formatNumber, formatRupiah } from "@ammari/ui/lib";
import { formatPercentBps } from "@/lib/overview/format";
import type { PageRow, ProductRow } from "@/lib/visitors/queries";
import type { ShareRow, SourceGroup } from "@/lib/visitors/metrics";
import { formatConversion } from "./kpi-tiles";
import { DataTable } from "./data-table";

export function TopPages({ rows }: { rows: readonly PageRow[] }) {
  return (
    <DataTable
      id="visitors-pages"
      title="Halaman teratas"
      empty="Belum ada halaman yang dilihat."
      rows={rows}
      rowKey={(row) => row.path}
      columns={[
        { header: "Halaman", cell: (row) => row.label },
        { header: "Dilihat", numeric: true, cell: (row) => formatNumber(row.pageViews) },
        { header: "Pengunjung", numeric: true, cell: (row) => formatNumber(row.visitors) },
      ]}
    />
  );
}

export function TopProducts({ rows }: { rows: readonly ProductRow[] }) {
  return (
    <DataTable
      id="visitors-products"
      title="Produk teratas"
      description="Dilihat, dimasukkan ke keranjang, lalu dibayar (dalam pcs, dari pesanan web yang sudah lunas)."
      empty="Belum ada produk yang dilihat."
      rows={rows}
      rowKey={(row) => row.productId}
      columns={[
        { header: "Produk", cell: (row) => row.name },
        { header: "Dilihat", numeric: true, cell: (row) => formatNumber(row.views) },
        { header: "Keranjang", numeric: true, cell: (row) => formatNumber(row.addToCarts) },
        { header: "Dibayar (pcs)", numeric: true, cell: (row) => formatNumber(row.purchases) },
      ]}
    />
  );
}

/** Each source row that has named campaigns expands (a native <details>, no client JS) to list them. */
function SourceName({ group }: { group: SourceGroup }) {
  if (group.campaigns.length === 0) return <>{group.label}</>;
  return (
    <details className="group">
      <summary className="cursor-pointer">{group.label}</summary>
      <ul className="mt-2 flex flex-col gap-1 text-sm font-normal text-neutral-700">
        {group.campaigns.map((campaign) => (
          <li key={campaign.campaign} data-testid="source-campaign">
            <span className="font-medium">{campaign.campaign}</span>
            <span className="tabular-nums">
              {" "}
              · {formatNumber(campaign.sessions)} sesi · {formatNumber(campaign.purchases)} pembelian · {formatRupiah(campaign.revenue)} · {formatConversion(campaign.conversionBps)}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function Sources({ rows }: { rows: readonly SourceGroup[] }) {
  return (
    <DataTable
      id="visitors-sources"
      title="Sumber pengunjung"
      description="Sumber diambil dari halaman pertama tiap sesi. Pembelian dihitung pada hari pesanan dibuat."
      empty="Belum ada data sumber."
      rows={rows}
      rowKey={(row) => row.key}
      columns={[
        { header: "Sumber", cell: (row) => <SourceName group={row} /> },
        { header: "Sesi", numeric: true, cell: (row) => formatNumber(row.sessions) },
        { header: "Pembelian", numeric: true, cell: (row) => formatNumber(row.purchases) },
        { header: "Omzet", numeric: true, cell: (row) => formatRupiah(row.revenue) },
        { header: "Konversi", numeric: true, cell: (row) => formatConversion(row.conversionBps) },
      ]}
    />
  );
}

const shareColumns = (first: string) =>
  [
    { header: first, cell: (row: ShareRow) => row.label },
    { header: "Sesi", numeric: true, cell: (row: ShareRow) => formatNumber(row.sessions) },
    { header: "Porsi", numeric: true, cell: (row: ShareRow) => formatPercentBps(row.shareBps) },
  ] as const;

export function Devices({ devices, browsers }: { devices: readonly ShareRow[]; browsers: readonly ShareRow[] }) {
  return (
    <div className="flex flex-col gap-6" data-testid="visitors-devices">
      <DataTable id="visitors-device-types" title="Perangkat" empty="Belum ada data perangkat." rows={devices} rowKey={(row) => row.key} columns={shareColumns("Perangkat")} />
      <DataTable id="visitors-browsers" title="Browser" empty="Belum ada data browser." rows={browsers} rowKey={(row) => row.key} columns={shareColumns("Browser")} />
    </div>
  );
}

export function Cities({ rows }: { rows: readonly ShareRow[] }) {
  return (
    <DataTable
      id="visitors-cities"
      title="Kota"
      description="Perkiraan dari jaringan pengunjung. Kosong kalau Cloudflare belum mengirim lokasi."
      empty="Belum ada data kota."
      rows={rows}
      rowKey={(row) => row.key}
      columns={shareColumns("Kota")}
    />
  );
}

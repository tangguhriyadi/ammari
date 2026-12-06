import Link from "next/link";
import { Breadcrumb, Button, FilterTabs, PageHeader, Pagination } from "@ammari/ui";
import { formatDateTime } from "@ammari/ui/lib";
import { requirePermission } from "@/lib/auth/require-permission";
import { parsePayoutTab, PAYOUT_TABS, PAYOUT_TAB_LABELS } from "@/lib/accounting/midtrans-payout-input";
import { listCoverageJournalChoices, listMidtransPayouts } from "@/lib/accounting/midtrans-payout-queries";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { MarkManualButton } from "./_components/mark-manual-button";
import { PayoutList } from "./_components/payout-list";
import { UploadEmailButton } from "./_components/upload-email-button";

// Akuntansi › Payout Midtrans (docs/plans/midtrans-payout-email.md §8): the payout emails by what happened to them.
// Read with accounting.view; every button needs accounting.manage (the actions re-check).

export default async function MidtransPayoutsPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[]; page?: string; perPage?: string }> }) {
  const session = await requirePermission("accounting.view");
  const canManage = session.permissionKeys.includes("accounting.manage");
  const raw = await searchParams;
  const tab = parsePayoutTab(raw.tab);
  const [{ rows, counts, pagination, lastReceivedAt }, choices] = await Promise.all([
    listMidtransPayouts(tab, raw.page, raw.perPage),
    canManage ? listCoverageJournalChoices() : Promise.resolve([]),
  ]);

  return (
    <>
      <Breadcrumb items={rootCrumbs("/accounting/midtrans-payouts")} />
      <PageHeader
        title="Payout Midtrans"
        description={`Pencairan Midtrans dari email Payout Request, dibukukan otomatis bila semua pemeriksaan lolos. Email terakhir diterima: ${lastReceivedAt ? formatDateTime(lastReceivedAt) : "belum ada"}.`}
      />
      {canManage && (
        <div className="mb-4 flex flex-wrap gap-3">
          <UploadEmailButton />
          <MarkManualButton label="Tandai payout manual" choices={choices} />
          <Link href="/accounting/midtrans-payouts/settings">
            <Button variant="secondary">Pengaturan rekening tujuan</Button>
          </Link>
        </div>
      )}
      <FilterTabs
        basePath="/accounting/midtrans-payouts"
        paramName="tab"
        options={PAYOUT_TABS.map((value) => ({ value, label: `${PAYOUT_TAB_LABELS[value]} (${counts[value]})` }))}
        activeValue={tab}
        aria-label="Filter payout"
      />
      <div className="mt-3">
        <PayoutList rows={rows} tab={tab} />
      </div>
      <Pagination pagination={pagination} basePath="/accounting/midtrans-payouts" searchParams={{ tab, perPage: raw.perPage }} itemLabel="payout" />
    </>
  );
}

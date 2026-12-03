import { AccountCombobox } from "@/components/accounting/account-combobox";
import Link from "next/link";
import { Breadcrumb, Button, Input, Label, PageHeader, Pagination, Select } from "@ammari/ui";
import { jakartaDate } from "@ammari/commerce/jakarta-day";
import { JOURNAL_ENTRY_KINDS } from "@ammari/db/schema";
import { requirePermission } from "@/lib/auth/require-permission";
import { defaultDb } from "@/lib/db";
import { isMonthStart } from "@/lib/accounting/period-rules";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { parseJournalFilters, toSearchParams, type RawJournalParams } from "@/lib/accounting/filters";
import { JOURNAL_KIND_LABELS, JOURNAL_SOURCE_TYPE_LABELS } from "@/lib/accounting/labels";
import { getJournalTotals, getPostingStatus, listJournalEntries, listOpenPostingIssues, listPostableAccounts } from "@/lib/accounting/queries";
import { JournalList } from "../_components/journal-list";
import { PostingIssues } from "../_components/posting-issues";
import { PostingStatusNotice } from "../_components/posting-status-notice";
import { RunPostingButton } from "../_components/run-posting-button";

// Jurnal umum (docs/plans/accounting.md §6, Session 2): every journal in a date range, newest
// first, filterable by source, kind and account. A manual journal's "Ubah" reverses and reposts it (D-29);
// by default the superseded pairs (an edited original and its automatic reversal) are hidden, in the list
// and in its totals alike, and "Tampilkan riwayat perubahan" shows them. Filters live in the URL (a
// plain GET form).

export default async function JournalPage({ searchParams }: { searchParams: Promise<RawJournalParams & { page?: string; perPage?: string; issueMonth?: string | string[] }> }) {
  const session = await requirePermission("accounting.view");
  const canManage = session.permissionKeys.includes("accounting.manage");
  const raw = await searchParams;
  const today = jakartaDate();
  const filters = parseJournalFilters(raw, today);
  // Perlu dicek for one month (linked from the Tutup buku review, books-from-october.md §7.3).
  const rawIssueMonth = Array.isArray(raw.issueMonth) ? raw.issueMonth[0] : raw.issueMonth;
  const issueMonth = rawIssueMonth && isMonthStart(rawIssueMonth) ? rawIssueMonth : null;
  const defaults = parseJournalFilters({}, today);
  const isDefault =
    filters.from === defaults.from && filters.to === defaults.to && !filters.sourceType && !filters.kind && !filters.accountCode && !filters.showHistory;

  const [{ rows, pagination }, totals, issues, accountOptions, postingStatus] = await Promise.all([
    listJournalEntries(filters, raw.page, raw.perPage),
    getJournalTotals(filters),
    listOpenPostingIssues(20, defaultDb, issueMonth ? { month: issueMonth } : {}),
    listPostableAccounts(),
    getPostingStatus(),
  ]);

  return (
    <>
      <Breadcrumb items={rootCrumbs("/accounting/journal")} />
      <PageHeader
        title="Jurnal Umum"
        description={
          `Jurnal dibuat otomatis dari transaksi yang dicatat aplikasi (setiap 15 menit, atau dengan Posting sekarang); jurnal manual untuk yang tidak dicatat aplikasi. ${postingStatus.summary}`
        }
        actions={
          canManage ? (
            <div className="flex flex-wrap gap-3">
              <Link href="/accounting/journal/new">
                <Button variant="secondary">Catat jurnal manual</Button>
              </Link>
              <RunPostingButton />
            </div>
          ) : undefined
        }
      />
      <PostingStatusNotice status={postingStatus} />
      <PostingIssues rows={issues.rows} totalCount={issues.totalCount} month={issueMonth} />
      <form method="GET" className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6 lg:items-end" aria-label="Filter jurnal">
        {raw.perPage && <input type="hidden" name="perPage" value={raw.perPage} />}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="journal-from">Dari tanggal</Label>
          <Input id="journal-from" name="from" type="date" defaultValue={filters.from} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="journal-to">Sampai tanggal</Label>
          <Input id="journal-to" name="to" type="date" defaultValue={filters.to} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="journal-source">Sumber</Label>
          <Select id="journal-source" name="source" defaultValue={filters.sourceType ?? ""}>
            <option value="">Semua</option>
            {Object.entries(JOURNAL_SOURCE_TYPE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="journal-kind">Jenis</Label>
          <Select id="journal-kind" name="kind" defaultValue={filters.kind ?? ""}>
            <option value="">Semua</option>
            {JOURNAL_ENTRY_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {JOURNAL_KIND_LABELS[kind]}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="journal-account">Akun</Label>
          <AccountCombobox key={filters.accountCode ?? ""} id="journal-account" name="account" defaultValue={filters.accountCode ?? ""} accounts={accountOptions} emptyLabel="Semua" />
        </div>
        <label className="flex min-h-11 items-center gap-3 text-base text-neutral-900 lg:col-span-2">
          <input type="checkbox" name="history" value="1" defaultChecked={filters.showHistory} className="size-5 shrink-0 accent-brand" />
          Tampilkan riwayat perubahan
        </label>
        <div className="flex items-center gap-3">
          <Button type="submit">Terapkan</Button>
          {!isDefault && (
            <Link href="/accounting/journal" className="text-base font-medium text-brand hover:underline">
              Reset
            </Link>
          )}
        </div>
      </form>
      <JournalList rows={rows} filtered={!isDefault} canManage={canManage} totals={{ ...totals, accountCode: filters.accountCode }} />
      <Pagination
        pagination={pagination}
        basePath="/accounting/journal"
        searchParams={{
          ...toSearchParams({ from: filters.from, to: filters.to, source: filters.sourceType, kind: filters.kind, account: filters.accountCode, history: filters.showHistory ? "1" : null }),
          perPage: raw.perPage,
        }}
        itemLabel="jurnal"
      />
    </>
  );
}

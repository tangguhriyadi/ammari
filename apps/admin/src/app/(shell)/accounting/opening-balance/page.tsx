import Link from "next/link";
import { Breadcrumb, Card, PageHeader } from "@ammari/ui";
import { formatDateTime } from "@ammari/ui/lib";
import { requirePermission } from "@/lib/auth/require-permission";
import { getOpeningBalancePage, OPENING_BALANCE_MESSAGES } from "@/lib/accounting/opening-balance";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { OpeningBalanceForm } from "./_components/opening-balance-form";

// Saldo awal dan setoran modal barang (docs/plans/accounting.md §5.4, D-22; books-from-october.md §5,
// Q-3, S6): the read-only 30 Sep 2026 statement (every balance zero: no journal can be dated before
// the books start), then the pre-October contribution proposal and its post action, one kind='opening'
// journal dated 1 Oct 2026, Dr each item / Cr 3-1001 Modal pemilik. Read with accounting.view; posting
// needs accounting.manage (the form is read-only without it, and the action re-checks). Only one is
// ever active; a wrong one is reversed on Jurnal Umum (while October is open) and entered again.

const ZERO_STATEMENT = ["Aset", "Kewajiban", "Ekuitas"] as const;

export default async function OpeningBalancePage() {
  const session = await requirePermission("accounting.view");
  const canManage = session.permissionKeys.includes("accounting.manage");
  const page = await getOpeningBalancePage();
  const blockedReason = !canManage
    ? "Hanya pemilik atau akuntan dengan izin kelola akuntansi yang bisa membukukan setoran modal barang."
    : page.activeOpening
      ? OPENING_BALANCE_MESSAGES.alreadyPosted
      : page.canPost
        ? null
        : OPENING_BALANCE_MESSAGES.tooEarly;

  return (
    <>
      <Breadcrumb items={rootCrumbs("/accounting/opening-balance")} />
      <PageHeader
        title="Saldo Awal"
        description="Pembukuan resmi mulai 1 Oktober 2026. Saldo awal per 30 September 2026 nol; barang dan saldo yang sudah ada sebelum 1 Oktober dibukukan pada 1 Oktober 2026 sebagai setoran modal dalam bentuk barang."
      />

      <section className="mb-6 flex flex-col gap-3" aria-labelledby="opening-zero-heading">
        <h2 id="opening-zero-heading" className="text-lg font-semibold text-neutral-900">
          Saldo awal 30 September 2026
        </h2>
        <Card className="flex flex-col gap-3" data-testid="opening-zero-statement">
          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {ZERO_STATEMENT.map((label) => (
              <div key={label} className="flex items-baseline justify-between gap-3 rounded-md bg-neutral-50 px-3 py-2 sm:flex-col sm:items-start">
                <dt className="text-sm text-neutral-600">{label}</dt>
                <dd className="text-base font-medium tabular-nums text-neutral-900">Rp 0</dd>
              </div>
            ))}
          </dl>
          <p className="text-sm text-neutral-600">
            Semua saldo nol: NIB terbit 2 Oktober 2026 dan tidak ada jurnal sebelum 1 Oktober 2026. Rekening Bank Ammari baru dibuka 9 Oktober 2026.
          </p>
        </Card>
      </section>

      {page.activeOpening && (
        <Card className="mb-6 flex flex-col gap-1" data-testid="active-opening">
          <span className="font-medium text-neutral-900">Setoran modal barang sudah dibukukan: {page.activeOpening.entryNo}</span>
          <span className="text-sm text-neutral-600">Dicatat {formatDateTime(page.activeOpening.createdAt)} WIB.</span>
          <Link href="/accounting/journal?from=2026-10-01&to=2026-10-31&kind=opening" className="text-sm font-medium text-brand hover:underline">
            Lihat di Jurnal Umum (untuk membalik bila salah)
          </Link>
        </Card>
      )}
      <OpeningBalanceForm
        // A changed proposal (after a revalidation) starts the form again from the new figures.
        key={page.items.map((item) => `${item.key}:${item.amount}`).join("|")}
        items={page.items.map(({ key, accountCode, accountName, label, basis, amount, count, legacyCount, links }) => ({ key, accountCode, accountName, label, basis, amount, count, legacyCount, links }))}
        notIncluded={page.notIncluded.map(({ key, accountCode, accountName, label, basis, amount }) => ({ key, accountCode, accountName, label, basis, amount }))}
        typedAccounts={page.typedAccounts}
        capitalAccountLabel={`${page.capitalAccount.code} ${page.capitalAccount.name}`}
        canPost={canManage && page.canPost}
        blockedReason={blockedReason}
      />
    </>
  );
}

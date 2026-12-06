import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Badge, Breadcrumb, Card, PageHeader, type BadgeVariant } from "@ammari/ui";
import { formatDateTime } from "@ammari/ui/lib";
import { requirePermission } from "@/lib/auth/require-permission";
import { formatBalance, formatDay } from "@/lib/accounting/format";
import { JOURNAL_KIND_LABELS } from "@/lib/accounting/labels";
import { DKIM_EXPIRED_NOTICE } from "@/lib/accounting/midtrans-payout-input";
import { getMidtransPayoutDetail, listCoverageJournalChoices, listRemainderAccounts, type PayoutCheckState, type PayoutDetail } from "@/lib/accounting/midtrans-payout-queries";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { MarkManualButton } from "../_components/mark-manual-button";
import { ApproveButton, RejectButton, ReparseButton, UnrejectButton, VoidButton } from "../_components/review-actions";

// One payout email (docs/plans/midtrans-payout-email.md §8): the parsed numbers, checks c1–c8 in plain words, the
// destination (never more than its last 4 digits), journals and history. Read with accounting.view; the actions and
// the original email need accounting.manage (re-checked by the actions and the download route). The raw email is
// never rendered here, and its "Download Payout Details" link is never shown.

const CHECK_BADGES: Record<PayoutCheckState, { label: string; variant: BadgeVariant }> = {
  pass: { label: "Lolos", variant: "success" },
  fail: { label: "Gagal", variant: "danger" },
  waived: { label: "Disetujui", variant: "warning" },
  skipped: { label: "Tidak diperiksa", variant: "neutral" },
};

const linkClass = "font-medium text-brand underline underline-offset-4 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <Card className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold text-neutral-900">{title}</h2>
        {children}
      </Card>
    </section>
  );
}

function Fields({ rows }: { rows: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-base sm:grid-cols-[minmax(0,16rem)_1fr]">
      {rows.map((row) => (
        <div key={row.label} className="flex flex-col sm:contents">
          <dt className="text-neutral-600">{row.label}</dt>
          <dd className="break-words tabular-nums text-neutral-900">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return <p className="text-pretty rounded-lg border border-warning-700/30 bg-warning-50 p-4 text-base text-warning-700">{children}</p>;
}

function Destination({ detail }: { detail: PayoutDetail }) {
  const { destination, settings } = detail;
  if (!destination) return null;
  return (
    <Section title="Rekening tujuan">
      <Fields
        rows={[
          { label: "Di email", value: `${destination.bankName}, ${destination.accountName}, ••••${destination.last4}` },
          { label: "Cabang", value: destination.branch ?? "Kosong di email" },
          { label: "Di pengaturan", value: settings ? `${settings.bankName}, ${settings.accountName}, ••••${settings.last4}` : "Belum diisi" },
          {
            label: "Hasil",
            value: destination.matches === null ? <Badge variant="warning">Pengaturan belum diisi</Badge> : destination.matches ? <Badge variant="success">Sama</Badge> : <Badge variant="danger">Berbeda</Badge>,
          },
        ]}
      />
    </Section>
  );
}

function Journals({ detail }: { detail: PayoutDetail }) {
  const { journals, coverage } = detail;
  if (journals.length === 0 && !coverage) return null;
  return (
    <Section title="Jurnal">
      {journals.length > 0 && (
        <ul className="flex flex-col gap-1 text-base">
          {journals.map((journal) => (
            <li key={journal.id} className="tabular-nums">
              <Link href={journal.href} className={linkClass}>
                {journal.entryNo}
              </Link>{" "}
              · {formatDay(journal.entryDate)} · {journal.kind === "reversal" ? JOURNAL_KIND_LABELS.reversal : journal.reversed ? "Otomatis, sudah dibalik" : "Otomatis, aktif"}
            </li>
          ))}
        </ul>
      )}
      {coverage && (
        <>
          <p className="text-base text-neutral-900">
            Dicatat manual: {coverage.note}
            <span className="block text-sm text-neutral-600">
              {coverage.markedBy ?? "Sistem"}, {formatDateTime(coverage.markedAt)}
            </span>
          </p>
          {coverage.journals.length === 0 ? (
            <p className="text-base text-neutral-600">Belum ada jurnal yang dikaitkan.</p>
          ) : (
            <ul className="flex flex-col gap-1 text-base">
              {coverage.journals.map((journal) => (
                <li key={journal.id} className="tabular-nums">
                  <Link href={journal.href} className={linkClass}>
                    {journal.entryNo}
                  </Link>
                  {journal.reversedByEntryNo ? ` (sudah dibalik oleh ${journal.reversedByEntryNo})` : ""}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Section>
  );
}

export default async function MidtransPayoutDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("accounting.view");
  const canManage = session.permissionKeys.includes("accounting.manage");
  const { id } = await params;
  const detail = await getMidtransPayoutDetail(id);
  if (!detail) notFound();
  const { approval, canVoid, canReject, canMarkManual, canUnreject, canReparse } = detail.actions;
  const [accounts, choices] = canManage
    ? await Promise.all([approval.ok && approval.remainder > 0 ? listRemainderAccounts() : Promise.resolve([]), canMarkManual ? listCoverageJournalChoices() : Promise.resolve([])])
    : [[], []];
  const title = detail.payoutId ?? "Email payout";
  const waitingOnApproval = !approval.ok && (detail.status === "needs_review" || detail.status === "pending");

  return (
    <>
      <Breadcrumb items={[...rootCrumbs("/accounting/midtrans-payouts"), { label: title }]} />
      <PageHeader
        title={title}
        description={`${detail.statusLabel}. ${detail.emailDate ? `Email ${formatDateTime(detail.emailDate)}. ` : ""}Diterima ${formatDateTime(detail.receivedAt)} lewat ${detail.ingestRoute === "upload" ? "unggahan" : "penerusan email"}.`}
      />
      <div className="flex max-w-3xl flex-col gap-4">
        {detail.dkimExpired && <Notice>{DKIM_EXPIRED_NOTICE}</Notice>}
        {detail.rejectReason && <Notice>{detail.rejectReason}</Notice>}
        {detail.rejection && (
          <Notice>
            ID payout {detail.payoutId} ditolak pada {formatDateTime(detail.rejection.at)}: {detail.rejection.reason}. Setiap email untuk ID ini masuk ke Ditolak dan tidak dibukukan sampai tolakannya dibatalkan.
          </Notice>
        )}
        {detail.issues.map((issue) => (
          <Notice key={issue}>{issue}</Notice>
        ))}
        {detail.parseProblems.length > 0 && (
          <Section title="Isi email tidak bisa dibaca">
            <ul className="list-disc pl-5 text-base text-neutral-900">
              {detail.parseProblems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </Section>
        )}

        {canManage && (
          <div className="flex flex-col gap-2" data-testid="payout-actions">
            <div className="flex flex-wrap gap-3">
              {approval.ok && detail.payoutId && <ApproveButton emailId={detail.id} payoutId={detail.payoutId} remainder={approval.remainder} waived={approval.waived} accounts={accounts} />}
              {canMarkManual && <MarkManualButton label="Tandai sudah dicatat manual" emailId={detail.id} choices={choices} />}
              {canVoid && detail.payoutId && <VoidButton emailId={detail.id} payoutId={detail.payoutId} />}
              {canReject && <RejectButton emailId={detail.id} payoutId={detail.payoutId} />}
              {canUnreject && detail.payoutId && <UnrejectButton emailId={detail.id} payoutId={detail.payoutId} />}
              {canReparse && <ReparseButton emailId={detail.id} manual={detail.status === "manual"} />}
            </div>
            {waitingOnApproval && !approval.ok && <p className="text-pretty text-sm text-neutral-600">{approval.message}</p>}
          </div>
        )}

        {detail.amounts.length > 0 && (
          <Section title="Angka di email">
            <Fields
              rows={[
                ...detail.amounts,
                ...(detail.recomputedNet ? [{ label: "Bersih dihitung ulang", value: detail.recomputedNet }] : []),
                ...(detail.openReceivable !== null ? [{ label: "Piutang Midtrans terbuka di tanggal email", value: formatBalance(detail.openReceivable) }] : []),
              ]}
            />
          </Section>
        )}

        {detail.checks.length > 0 && (
          <Section title="Pemeriksaan">
            <ul className="flex flex-col divide-y divide-neutral-100">
              {detail.checks.map((check) => (
                <li key={check.id} data-testid={`payout-check-${check.id}`} className="flex flex-col gap-1 py-2">
                  <span className="flex items-start justify-between gap-3">
                    <span className="text-base text-neutral-900">{check.label}</span>
                    <Badge variant={CHECK_BADGES[check.state].variant} className="shrink-0">
                      {CHECK_BADGES[check.state].label}
                    </Badge>
                  </span>
                  {check.reason && <span className="text-pretty text-sm text-neutral-600">{check.reason}</span>}
                </li>
              ))}
            </ul>
          </Section>
        )}

        {detail.refunds && (
          <Section title="Refund pesanan web 30 hari terakhir">
            <p className="text-pretty text-base text-neutral-600">
              Bila refund dicatat manual (kredit rekening bank) padahal lewat Midtrans, buat jurnal koreksinya dulu: debit rekening bank, kredit Piutang Midtrans.
            </p>
            {detail.refunds.length === 0 ? (
              <p className="text-base text-neutral-900">Tidak ada refund yang dibukukan.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-base">
                {detail.refunds.map((refund) => (
                  <li key={`${refund.entryNo}-${refund.accountCode}`} className="tabular-nums">
                    {refund.entryNo} · {formatDay(refund.entryDate)}
                    {refund.orderNo ? ` · ${refund.orderNo}` : ""} · kredit {refund.accountCode} {refund.accountName} {formatBalance(refund.amount)}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        )}

        <Destination detail={detail} />
        <Journals detail={detail} />

        {(detail.review || detail.voided) && (
          <Section title="Keputusan">
            <Fields
              rows={[
                ...(detail.review
                  ? [
                      { label: "Disetujui", value: `${formatDateTime(detail.review.reviewedAt)}: ${detail.review.note}` },
                      ...(detail.review.remainderAmount ? [{ label: "Selisih", value: `${formatBalance(detail.review.remainderAmount)} ke akun ${detail.review.remainderAccountCode}` }] : []),
                    ]
                  : []),
                ...(detail.voided ? [{ label: "Dibatalkan", value: `${formatDateTime(detail.voided.at)}: ${detail.voided.reason}` }] : []),
              ]}
            />
          </Section>
        )}

        {detail.siblings.length > 0 && (
          <Section title="Email lain untuk payout ini">
            <ul className="flex flex-col gap-1 text-base">
              {detail.siblings.map((sibling) => (
                <li key={sibling.id}>
                  <Link href={`/accounting/midtrans-payouts/${sibling.id}`} className={linkClass}>
                    Diterima {formatDateTime(sibling.receivedAt)}
                  </Link>{" "}
                  · {sibling.reason ?? sibling.statusLabel}
                </li>
              ))}
            </ul>
          </Section>
        )}

        <Section title="Email asli">
          {detail.raw !== "stored" ? (
            <p className="text-base text-neutral-900">
              {detail.raw === "never_stored" ? "Isi email tidak disimpan karena tidak punya tanda tangan Midtrans." : "Email asli sudah dihapus sesuai masa simpan."}
            </p>
          ) : canManage ? (
            <p className="text-base">
              <a href={`/accounting/midtrans-payouts/${detail.id}/eml`} className={linkClass} download>
                Unduh email asli (.eml)
              </a>
            </p>
          ) : (
            <p className="text-base text-neutral-900">Email asli tersimpan. Hanya staf yang boleh mengelola akuntansi yang bisa mengunduhnya.</p>
          )}
        </Section>

        {detail.history.length > 0 && (
          <Section title="Riwayat">
            <ul className="flex flex-col gap-2 text-base">
              {detail.history.map((entry) => (
                <li key={entry.id}>
                  <span className="text-neutral-900">{entry.what}</span>
                  <span className="block text-sm text-neutral-600">
                    {entry.who}, {formatDateTime(entry.at)}
                    {entry.note ? `: ${entry.note}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        )}
      </div>
    </>
  );
}

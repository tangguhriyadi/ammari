import Link from "next/link";
import { Badge, Card, CardList, EmptyState } from "@ammari/ui";
import { formatAmount, formatBalance, formatDay } from "@/lib/accounting/format";
import { JOURNAL_KIND_LABELS, sourceEventLabel, sourceTypeLabel } from "@/lib/accounting/labels";
import type { JournalEntryRow, JournalLineRow, JournalTotals, SourceRef } from "@/lib/accounting/queries";
import { AttachmentCountLink } from "@/components/attachments/attachment-count-link";
import { ReverseJournalButton } from "../journal/_components/reverse-journal-button";

// Jurnal umum (docs/plans/accounting.md §6): each entry with its lines; reversals linked both ways.
// Phones get a card per entry, tablet/desktop a table where each entry is its own row group.

function SourceLabel({ entry }: { entry: JournalEntryRow }) {
  const event = sourceEventLabel(entry.sourceEvent);
  const base = entry.sourceType === null && entry.kind === "opening" ? "Saldo awal" : sourceTypeLabel(entry.sourceType);
  const prefix = `${base}${event ? ` (${event.toLowerCase()})` : ""}${entry.postedByName ? `, dicatat ${entry.postedByName}` : ""}`;
  return (
    <span className="text-sm text-neutral-600">
      {prefix}
      {entry.source && (
        <>
          {": "}
          <SourceLink source={entry.source} />
        </>
      )}
    </span>
  );
}

function SourceLink({ source }: { source: SourceRef }) {
  if (!source.href) return <span className="text-neutral-900">{source.label}</span>;
  return (
    <Link href={source.href} className="font-medium text-brand hover:underline">
      {source.label}
    </Link>
  );
}

function EntryNotes({ entry, linkAttachments }: { entry: JournalEntryRow; linkAttachments: boolean }) {
  const notes: string[] = [];
  if (entry.replacesEntryNo) notes.push(`Menggantikan ${entry.replacesEntryNo}`);
  if (entry.reversesEntryNo) notes.push(`Membalik ${entry.reversesEntryNo}`);
  // An edited original: "diganti oleh" says it all (its reversal is the edit's own).
  if (entry.reversedByEntryNo && !entry.replacedByEntryNo) notes.push(`Dibalik oleh ${entry.reversedByEntryNo}`);
  if (entry.sourceDate && entry.sourceDate !== entry.entryDate) notes.push(`Tanggal sumber ${formatDay(entry.sourceDate)}`);
  // Only manual and opening journals carry attachments (an old one may have none, "Tanpa lampiran").
  const attachments = linkAttachments && (entry.kind === "manual" || entry.kind === "opening");
  if (notes.length === 0 && !attachments && !entry.replacedByEntryNo) return null;
  return (
    <span className="flex flex-col items-start text-sm text-neutral-600">
      {notes.length > 0 && <span>{notes.join(" · ")}</span>}
      {entry.replacedByEntryNo && entry.replacedById && (
        <span>
          Diganti oleh{" "}
          <Link href={`/accounting/journal/${entry.replacedById}`} className="font-medium text-brand hover:underline">
            {entry.replacedByEntryNo}
          </Link>
        </span>
      )}
      {attachments && <AttachmentCountLink count={entry.attachmentCount} href={`/accounting/journal/${entry.id}`} recordLabel={entry.entryNo} />}
    </span>
  );
}

// Underlined at rest: the brand colour alone reads as plain text among the journal lines.
const actionLinkClass =
  "inline-flex min-h-11 items-center rounded-sm text-base font-medium text-brand underline underline-offset-4 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2";

/** "Ubah" (D-29: an active manual journal in an open month), "Balik", and on an active automatic journal
 * "Ubah di sumber" (its lines are never edited here: the source record's edit reposts it). */
function EntryActions({ entry, canManage }: { entry: JournalEntryRow; canManage: boolean }) {
  const edit = canManage && entry.canEdit;
  const reverse = canManage && entry.canReverse;
  const source = canManage && entry.editSourceHref !== null;
  if (!edit && !reverse && !source) return null;
  return (
    <span className="flex flex-wrap items-center gap-3">
      {edit && (
        <Link href={`/accounting/journal/${entry.id}/edit`} className={actionLinkClass}>
          Ubah<span className="sr-only"> {entry.entryNo}</span>
        </Link>
      )}
      {reverse && <ReverseJournalButton entryId={entry.id} entryNo={entry.entryNo} />}
      {source && entry.editSourceHref && (
        <Link href={entry.editSourceHref} className={actionLinkClass}>
          Ubah di sumber<span className="sr-only"> untuk {entry.entryNo}</span>
        </Link>
      )}
    </span>
  );
}

function KindBadge({ entry }: { entry: JournalEntryRow }) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      <Badge variant={entry.kind === "reversal" ? "warning" : "neutral"}>{JOURNAL_KIND_LABELS[entry.kind]}</Badge>
      {entry.replacesEntryNo && (
        // The latest version of an edited journal; its earlier versions are on its page.
        <Link href={`/accounting/journal/${entry.id}#riwayat-perubahan`} className="inline-flex min-h-11 items-center text-sm font-medium text-brand hover:underline" data-testid="edited-marker">
          diubah<span className="sr-only">, lihat riwayat perubahan {entry.entryNo}</span>
        </Link>
      )}
      {(entry.replacedByEntryNo || entry.isEditReversal) && <Badge variant="neutral">riwayat</Badge>}
    </span>
  );
}

function AccountName({ line }: { line: JournalLineRow }) {
  // Credit lines are indented, the usual journal layout.
  return (
    <span className={line.credit > 0 ? "pl-6" : undefined}>
      <span className="tabular-nums text-neutral-600">{line.accountCode}</span> {line.accountName}
    </span>
  );
}

/** Totals of every journal matching the filters. With `accountCode` set they cover only that
 * account's lines, so no balance verdict is shown. */
type PeriodTotals = JournalTotals & { accountCode: string | null };

function totalsLabel(totals: PeriodTotals): string {
  return totals.accountCode ? `Total periode ini, akun ${totals.accountCode}` : "Total periode ini";
}

function BalanceVerdict({ totals }: { totals: PeriodTotals }) {
  if (totals.accountCode) return null;
  return totals.debit === totals.credit ? <Badge variant="success">Seimbang</Badge> : <Badge variant="danger">Tidak seimbang</Badge>;
}

function TotalsCard({ totals }: { totals: PeriodTotals }) {
  return (
    <div className="mb-3 md:hidden" data-testid="journal-totals-card">
      <Card className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-neutral-900">{totalsLabel(totals)}</span>
          <BalanceVerdict totals={totals} />
        </div>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-base tabular-nums">
          <dt className="text-neutral-600">Total debit</dt>
          <dd className="text-right font-semibold">{formatBalance(totals.debit)}</dd>
          <dt className="text-neutral-600">Total kredit</dt>
          <dd className="text-right font-semibold">{formatBalance(totals.credit)}</dd>
        </dl>
      </Card>
    </div>
  );
}

/** A row of the table's own head, so both totals sit exactly over the Debit and Kredit columns. */
function TotalsRow({ totals }: { totals: PeriodTotals }) {
  return (
    <tr data-testid="journal-totals-row" className="border-b border-neutral-200 text-base text-neutral-900">
      <td colSpan={3} className="px-4 py-3">
        <span className="flex flex-wrap items-center gap-2 font-semibold">
          {totalsLabel(totals)}
          <BalanceVerdict totals={totals} />
        </span>
      </td>
      {[
        ["Total debit", totals.debit] as const,
        ["Total kredit", totals.credit] as const,
      ].map(([label, amount]) => (
        <td key={label} className="whitespace-nowrap px-4 py-3 text-right tabular-nums">
          <span className="block text-sm text-neutral-600">{label}</span>
          <span className="font-semibold">{formatBalance(amount)}</span>
        </td>
      ))}
    </tr>
  );
}

export function JournalList({
  rows,
  filtered,
  canManage = false,
  linkAttachments = true,
  totals,
  label = "Jurnal umum",
}: {
  rows: JournalEntryRow[];
  filtered: boolean;
  canManage?: boolean;
  /** False on a journal's own page, which lists its attachments below. */
  linkAttachments?: boolean;
  /** The list page's totals; a journal's own page has none. */
  totals?: PeriodTotals;
  /** The table's accessible name (a journal's page also lists its history). */
  label?: string;
}) {
  if (rows.length === 0) {
    return filtered ? (
      <EmptyState title="Tidak ada jurnal yang cocok" description="Ubah tanggal atau filter, lalu terapkan lagi." />
    ) : (
      <EmptyState title="Belum ada jurnal bulan ini" description="Jurnal dibuat otomatis dari biaya dan pembayaran supplier saat posting dijalankan, atau dicatat manual." />
    );
  }

  return (
    <>
      {totals && <TotalsCard totals={totals} />}
      <CardList>
        {rows.map((entry) => (
          <li key={entry.id} data-testid="journal-entry-card">
            <Card className="flex flex-col gap-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex flex-col">
                  <span className="font-medium tabular-nums text-neutral-900">{entry.entryNo}</span>
                  <span className="text-sm tabular-nums text-neutral-600">{formatDay(entry.entryDate)}</span>
                </div>
                <KindBadge entry={entry} />
              </div>
              <div className="flex flex-col gap-1">
                <span className="break-words text-neutral-900">{entry.description}</span>
                <SourceLabel entry={entry} />
                <EntryNotes entry={entry} linkAttachments={linkAttachments} />
              </div>
              <EntryActions entry={entry} canManage={canManage} />
              <ul className="flex flex-col divide-y divide-neutral-100 border-t border-neutral-100">
                {entry.lines.map((line) => (
                  <li key={line.lineNo} className="flex items-start justify-between gap-3 py-2 text-base">
                    <AccountName line={line} />
                    <span className="flex shrink-0 flex-col items-end tabular-nums">
                      {line.debit > 0 ? <span>Debit {formatAmount(line.debit)}</span> : <span>Kredit {formatAmount(line.credit)}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          </li>
        ))}
      </CardList>

      <div className="hidden overflow-x-auto rounded-lg border border-neutral-200 md:block">
        <table className="w-full text-left text-base" aria-label={label}>
          <thead className="border-b border-neutral-200 bg-neutral-50 text-sm text-neutral-600">
            {totals && <TotalsRow totals={totals} />}
            <tr>
              <th className="whitespace-nowrap px-4 py-3 font-semibold">Tanggal</th>
              <th className="whitespace-nowrap px-4 py-3 font-semibold">No. jurnal</th>
              <th className="px-4 py-3 font-semibold">Keterangan dan akun</th>
              <th className="whitespace-nowrap px-4 py-3 text-right font-semibold">Debit</th>
              <th className="whitespace-nowrap px-4 py-3 text-right font-semibold">Kredit</th>
            </tr>
          </thead>
          {rows.map((entry) => (
            <tbody key={entry.id} data-testid="journal-entry-row" className="border-b border-neutral-200 last:border-0">
              <tr>
                <td className="whitespace-nowrap px-4 pb-1 pt-3 align-top tabular-nums text-neutral-700" rowSpan={entry.lines.length + 1}>
                  {formatDay(entry.entryDate)}
                </td>
                <th scope="rowgroup" className="whitespace-nowrap px-4 pb-1 pt-3 text-left align-top font-normal" rowSpan={entry.lines.length + 1}>
                  <span className="flex flex-col items-start gap-1">
                    <span className="font-medium tabular-nums text-neutral-900">{entry.entryNo}</span>
                    <KindBadge entry={entry} />
                  </span>
                </th>
                <td className="px-4 pb-1 pt-3" colSpan={3}>
                  <span className="flex flex-col gap-0.5">
                    <span className="break-words text-neutral-900">{entry.description}</span>
                    <SourceLabel entry={entry} />
                    <EntryNotes entry={entry} linkAttachments={linkAttachments} />
                    <span className="mt-1">
                      <EntryActions entry={entry} canManage={canManage} />
                    </span>
                  </span>
                </td>
              </tr>
              {entry.lines.map((line) => (
                // The divider sits on the cells, so it stays clear of the row-spanning date and number.
                <tr key={line.lineNo} className="[&:not(:nth-child(2))>td]:border-t [&>td]:border-neutral-100">
                  <td className="px-4 py-1.5">
                    <AccountName line={line} />
                  </td>
                  <td className="whitespace-nowrap px-4 py-1.5 text-right tabular-nums">{formatAmount(line.debit)}</td>
                  <td className="whitespace-nowrap px-4 py-1.5 text-right tabular-nums">{formatAmount(line.credit)}</td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </>
  );
}

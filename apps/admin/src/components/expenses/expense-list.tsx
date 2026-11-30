import { monthStartOf } from "@ammari/accounting";
import { Badge, Card, CardList, EmptyState, TableContainer, TableHead, Td, Th, Tr } from "@ammari/ui";
import { formatDate, formatDateTime, formatRupiah } from "@ammari/ui/lib";
import type { BusinessExpenseRow } from "@/lib/expenses/records";
import type { ExpenseCategoryInfo } from "@/lib/expense-categories/catalog";
import { EXPENSE_METHOD_LABELS, type ExpenseCategoryGroup } from "@/lib/expenses/labels";
import { expenseMenuPath } from "@/lib/expenses/search-params";
import { AttachmentCountLink } from "@/components/attachments/attachment-count-link";
import { PaidFromValue } from "@/components/paid-from/paid-from-value";
import { Struck, voidedLine } from "@/components/supplier-payments/payment-history";
import { VoidRecordButton } from "@/components/supplier-payments/void-record-button";
import { voidBusinessExpenseAction } from "./actions";
import { categoryAndItem, marketingLine } from "./expense-labels";

// The expense list of "Iklan" and "Biaya" (docs/plans/growth.md §6; expense-master-data.md §3.8): a card per expense on phones, a table on
// tablet/desktop. Voided rows (shown only on request) stay struck through with "Dibatalkan" and
// the reason. Each row shows its attachment count, which opens its detail view (books-from-october.md
// §7.2). The page is gated by ads_expenses.manage + finance.view_profit, which is also what opening an
// attachment and voiding need.

/** `categories` is the whole catalog (inactive included), so a past expense keeps its category's
 * current name. */
export function ExpenseList({
  rows,
  categories,
  scope,
  closedMonths,
}: {
  rows: BusinessExpenseRow[];
  categories: readonly Pick<ExpenseCategoryInfo, "code" | "name">[];
  scope: ExpenseCategoryGroup;
  /** First days of the closed months: "Dibayar dari" cannot change in them. */
  closedMonths: ReadonlySet<string>;
}) {
  if (rows.length === 0) {
    return scope === "marketing" ? (
      <EmptyState title="Belum ada biaya iklan" description="Belum ada biaya iklan atau endorse yang cocok dengan filter ini. Catat dengan tombol Catat iklan." />
    ) : (
      <EmptyState title="Belum ada biaya" description="Belum ada biaya operasional yang cocok dengan filter ini. Catat dengan tombol Catat biaya." />
    );
  }

  // The page's keys (ads_expenses.manage + finance.view_profit) are also what changing needs (§8).
  const paidFromCell = (row: BusinessExpenseRow, showLabel: boolean) => (
    <PaidFromValue
      record={{
        paidFrom: row.paidFrom,
        setByStaff: row.paidFromSetByStaff,
        date: row.expenseDate,
        method: row.method,
        voided: row.voidedAt !== null,
        monthClosed: closedMonths.has(monthStartOf(row.expenseDate)),
      }}
      target={{ kind: "expense", id: row.id }}
      documentLabel={row.expenseNo}
      canChange
      showLabel={showLabel}
    />
  );
  const attachmentCell = (row: BusinessExpenseRow) => (
    <AttachmentCountLink count={row.attachmentCount} href={`${expenseMenuPath(scope)}/${row.id}`} recordLabel={row.expenseNo} />
  );
  const voidButton = (row: BusinessExpenseRow) =>
    row.voidedAt === null ? <VoidRecordButton kind="expense" id={row.id} label={row.expenseNo} voidAction={voidBusinessExpenseAction} /> : null;

  return (
    <>
      <CardList>
        {rows.map((row) => {
          const voided = row.voidedAt !== null;
          const marketing = marketingLine(row);
          return (
            <li key={row.id} data-testid="expense-card">
              <Card className="flex flex-col gap-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-base font-medium text-neutral-900">
                      <Struck voided={voided}>{categoryAndItem(categories, row)}</Struck>
                    </p>
                    <p className="text-sm text-neutral-600">
                      {row.expenseNo} · {formatDate(new Date(row.expenseDate))} · {EXPENSE_METHOD_LABELS[row.method]}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className="text-base font-semibold tabular-nums text-neutral-900">
                      <Struck voided={voided}>{formatRupiah(row.amount)}</Struck>
                    </span>
                    {voided && <Badge variant="neutral">Dibatalkan</Badge>}
                  </div>
                </div>
                {paidFromCell(row, true)}
                {marketing && <p className="text-sm text-neutral-800">{marketing}</p>}
                {row.note && <p className="text-sm text-neutral-800">{row.note}</p>}
                <p className="text-sm text-neutral-600">
                  Dicatat {formatDateTime(row.createdAt)}
                  {row.recordedByName ? ` oleh ${row.recordedByName}` : ""}
                </p>
                {voided && <p className="text-sm text-neutral-700">{voidedLine(row)}</p>}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {attachmentCell(row)}
                  {voidButton(row)}
                </div>
              </Card>
            </li>
          );
        })}
      </CardList>
      <TableContainer>
        <TableHead>
          <Th>No. biaya</Th>
          <Th>Tanggal</Th>
          <Th>Kategori</Th>
          <Th>Kanal / kampanye</Th>
          <Th>Jumlah</Th>
          <Th>Metode</Th>
          <Th>Dibayar dari</Th>
          <Th>Dicatat oleh</Th>
          <Th>Lampiran</Th>
          <Th>Catatan</Th>
          <Th>Aksi</Th>
        </TableHead>
        <tbody>
          {rows.map((row) => {
            const voided = row.voidedAt !== null;
            return (
              <Tr key={row.id} data-testid="expense-row">
                <Td className="font-medium text-neutral-900">
                  <div className="flex flex-col items-start gap-1">
                    <Struck voided={voided}>{row.expenseNo}</Struck>
                    {voided && <Badge variant="neutral">Dibatalkan</Badge>}
                  </div>
                </Td>
                <Td className="text-neutral-700">{formatDate(new Date(row.expenseDate))}</Td>
                <Td className="text-neutral-700">{categoryAndItem(categories, row)}</Td>
                <Td className="text-neutral-700">{marketingLine(row) ?? "-"}</Td>
                <Td className="tabular-nums text-neutral-900">
                  <Struck voided={voided}>{formatRupiah(row.amount)}</Struck>
                </Td>
                <Td className="text-neutral-700">{EXPENSE_METHOD_LABELS[row.method]}</Td>
                <Td>{paidFromCell(row, false)}</Td>
                <Td className="text-neutral-700">
                  {row.recordedByName ?? "-"}
                  <span className="block text-sm text-neutral-600">{formatDateTime(row.createdAt)}</span>
                </Td>
                <Td>{attachmentCell(row)}</Td>
                <Td className="max-w-64 text-neutral-700">
                  {row.note ?? (voided ? null : "-")}
                  {voided && <span className="block text-sm text-neutral-700">{voidedLine(row)}</span>}
                </Td>
                <Td>{voidButton(row)}</Td>
              </Tr>
            );
          })}
        </tbody>
      </TableContainer>
    </>
  );
}

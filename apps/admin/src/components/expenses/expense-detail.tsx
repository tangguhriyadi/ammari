import { notFound, redirect } from "next/navigation";
import { monthStartOf } from "@ammari/accounting";
import { Badge, Breadcrumb, Card, PageHeader } from "@ammari/ui";
import { formatDate, formatDateTime, formatRupiah } from "@ammari/ui/lib";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { lockedMonthLabel } from "@/lib/attachments/period";
import { listRecordAttachments } from "@/lib/attachments/queries";
import { ATTACHMENT_MANAGE_PERMISSIONS, keepsOneAttachment } from "@/lib/attachments/rules";
import { expenseGroupOfKind } from "@/lib/expense-categories/catalog";
import { loadExpenseCategoryCatalog } from "@/lib/expense-categories/queries";
import { EXPENSE_METHOD_LABELS, type ExpenseCategoryGroup } from "@/lib/expenses/labels";
import { getBusinessExpense } from "@/lib/expenses/records";
import { expenseMenuPath } from "@/lib/expenses/search-params";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { listClosedMonths } from "@/lib/paid-from/closed-months";
import { AttachmentList } from "@/components/attachments/attachment-list";
import { PaidFromValue } from "@/components/paid-from/paid-from-value";
import { voidedLine } from "@/components/supplier-payments/payment-history";
import { VoidRecordButton } from "@/components/supplier-payments/void-record-button";
import { addExpenseAttachmentAction, findExpenseProofDuplicatesAction, voidBusinessExpenseAction } from "./actions";
import { categoryAndItem, marketingLine } from "./expense-labels";

// The detail view of one expense, on "Biaya" (/expenses/[id]) and "Iklan" (/ads/[id])
// (docs/plans/books-from-october.md §7.2, session S8): the saved record, "Dibayar dari", "Batalkan"
// and "Lampiran (n)". Gated like the lists, by the keys that also manage its attachments.

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-neutral-600">{label}</dt>
      <dd className="text-base break-words text-neutral-900">{children}</dd>
    </div>
  );
}

export async function ExpenseDetail({ id, scope }: { id: string; scope: ExpenseCategoryGroup }) {
  await requireAllPermissions(ATTACHMENT_MANAGE_PERMISSIONS.business_expense);
  const row = await getBusinessExpense(id);
  if (!row) notFound();
  // An ad opened under Biaya (or the reverse) goes to its own menu.
  const group = expenseGroupOfKind(row.kind);
  if (group !== scope) redirect(`${expenseMenuPath(group)}/${row.id}`);

  const [catalog, closedMonths, attachments] = await Promise.all([
    loadExpenseCategoryCatalog(),
    listClosedMonths(),
    listRecordAttachments({ type: "business_expense", id: row.id }),
  ]);
  const basePath = expenseMenuPath(scope);
  const voided = row.voidedAt !== null;
  const marketing = marketingLine(row);

  return (
    <>
      <Breadcrumb items={[...rootCrumbs(basePath), { label: row.expenseNo }]} />
      <PageHeader title={row.expenseNo} description={categoryAndItem(catalog.categories, row)} />
      <div className="flex max-w-3xl flex-col gap-6">
        <Card className="flex flex-col gap-3">
          {voided && (
            <div className="flex flex-col items-start gap-1">
              <Badge variant="neutral">Dibatalkan</Badge>
              <p className="text-sm text-neutral-700">{voidedLine(row)}</p>
            </div>
          )}
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Row label="Jumlah">
              <span className="font-semibold tabular-nums">{formatRupiah(row.amount)}</span>
            </Row>
            <Row label="Tanggal bayar">{formatDate(new Date(row.expenseDate))}</Row>
            <Row label="Metode">{EXPENSE_METHOD_LABELS[row.method]}</Row>
            <Row label="Dibayar dari">
              <PaidFromValue
                record={{
                  paidFrom: row.paidFrom,
                  setByStaff: row.paidFromSetByStaff,
                  date: row.expenseDate,
                  method: row.method,
                  voided,
                  monthClosed: closedMonths.has(monthStartOf(row.expenseDate)),
                }}
                target={{ kind: "expense", id: row.id }}
                documentLabel={row.expenseNo}
                canChange
              />
            </Row>
            {marketing && <Row label="Kanal / kampanye">{marketing}</Row>}
            {row.note && <Row label="Catatan">{row.note}</Row>}
            <Row label="Dicatat">
              {formatDateTime(row.createdAt)}
              {row.recordedByName ? ` oleh ${row.recordedByName}` : ""}
            </Row>
          </dl>
          {!voided && (
            <div>
              <VoidRecordButton kind="expense" id={row.id} label={row.expenseNo} voidAction={voidBusinessExpenseAction} />
            </div>
          )}
        </Card>
        <AttachmentList
          attachments={attachments}
          keepOne={keepsOneAttachment("business_expense")}
          addTarget={{ expenseId: row.id }}
          addAction={addExpenseAttachmentAction}
          lockedMonth={lockedMonthLabel(row.expenseDate, closedMonths)}
          findDuplicates={findExpenseProofDuplicatesAction}
        />
      </div>
    </>
  );
}

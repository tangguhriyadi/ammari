import Link from "next/link";
import { Badge, Card, CardList, EmptyState, TableContainer, TableHead, Td, Th, Tr, type BadgeVariant } from "@ammari/ui";
import { formatDate } from "@ammari/ui/lib";
import { formatSen, type PayoutTab } from "@/lib/accounting/midtrans-payout-input";
import type { PayoutListRow } from "@/lib/accounting/midtrans-payout-queries";

// The Payout Midtrans list (docs/plans/midtrans-payout-email.md §8): a card per payout on phones, a table on
// tablet and desktop. Both show the same columns.

const BADGE_VARIANTS: Record<PayoutTab, BadgeVariant> = { booked: "success", review: "warning", rejected: "danger", manual: "neutral" };

const EMPTY: Record<PayoutTab, string> = {
  booked: "Belum ada payout yang dibukukan",
  review: "Tidak ada payout yang perlu dicek",
  rejected: "Tidak ada email yang ditolak",
  manual: "Belum ada payout yang dicatat manual",
};

const linkClass = "inline-flex min-h-11 items-center font-medium text-brand underline underline-offset-4 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

const money = (sen: number | null) => (sen === null ? "-" : formatSen(sen));

function PayoutName({ row }: { row: PayoutListRow }) {
  const label = row.payoutId ?? "ID tidak terbaca";
  if (!row.emailId) return <span className="font-medium tabular-nums text-neutral-900">{label}</span>;
  return (
    <Link href={`/accounting/midtrans-payouts/${row.emailId}`} className={`${linkClass} tabular-nums`}>
      {label}
    </Link>
  );
}

function Journals({ row }: { row: PayoutListRow }) {
  if (row.journals.length === 0) return <span className="text-neutral-500">-</span>;
  return (
    <span className="flex flex-col items-start">
      {row.journals.map((journal) => (
        <Link key={journal.id} href={journal.href} className={`${linkClass} tabular-nums`}>
          {journal.entryNo}
          {journal.reversedByEntryNo ? " (sudah dibalik)" : ""}
        </Link>
      ))}
    </span>
  );
}

/** A coverage row without an email has no email date: the date it was marked. */
const dateLabel = (row: PayoutListRow) => (row.hasEmail ? formatDate(row.date) : `Ditandai ${formatDate(row.date)}`);

export function PayoutList({ rows, tab }: { rows: PayoutListRow[]; tab: PayoutTab }) {
  if (rows.length === 0) return <EmptyState title={EMPTY[tab]} />;
  return (
    <>
      <CardList>
        {rows.map((row) => (
          <li key={row.key} data-testid="payout-card">
            <Card className="flex flex-col gap-2">
              <div className="flex items-start justify-between gap-3">
                <span className="flex flex-col">
                  <PayoutName row={row} />
                  <span className="text-sm tabular-nums text-neutral-600">{dateLabel(row)}</span>
                </span>
                <Badge variant={BADGE_VARIANTS[tab]} className="shrink-0">
                  {row.hasEmail ? "Email diterima" : "Email belum masuk"}
                </Badge>
              </div>
              <p className="text-pretty break-words text-base text-neutral-900">{row.statusText}</p>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-base tabular-nums">
                <dt className="text-neutral-600">Bruto</dt>
                <dd className="text-right">{money(row.grossSen)}</dd>
                <dt className="text-neutral-600">MDR + biaya</dt>
                <dd className="text-right">{money(row.feesSen)}</dd>
                <dt className="text-neutral-600">Bersih</dt>
                <dd className="text-right font-semibold">{money(row.netSen)}</dd>
                <dt className="text-neutral-600">Jurnal</dt>
                <dd className="flex justify-end">
                  <Journals row={row} />
                </dd>
              </dl>
            </Card>
          </li>
        ))}
      </CardList>
      <TableContainer>
        <TableHead>
          <Th>Tanggal email</Th>
          <Th>Payout</Th>
          <Th className="text-right">Bruto</Th>
          <Th className="text-right">MDR + biaya</Th>
          <Th className="text-right">Bersih</Th>
          <Th>Status</Th>
          <Th>Jurnal</Th>
        </TableHead>
        <tbody>
          {rows.map((row) => (
            <Tr key={row.key} data-testid="payout-row">
              <Td className="whitespace-nowrap tabular-nums">{dateLabel(row)}</Td>
              <Td className="whitespace-nowrap">
                <PayoutName row={row} />
              </Td>
              <Td className="whitespace-nowrap text-right tabular-nums">{money(row.grossSen)}</Td>
              <Td className="whitespace-nowrap text-right tabular-nums">{money(row.feesSen)}</Td>
              <Td className="whitespace-nowrap text-right tabular-nums">{money(row.netSen)}</Td>
              <Td className="min-w-48 text-pretty">{row.statusText}</Td>
              <Td className="whitespace-nowrap">
                <Journals row={row} />
              </Td>
            </Tr>
          ))}
        </tbody>
      </TableContainer>
    </>
  );
}

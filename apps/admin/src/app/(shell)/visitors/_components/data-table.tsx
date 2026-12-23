import type { ReactNode } from "react";
import { Card, CardList, TableContainer, TableHead, Td, Th, Tr } from "@ammari/ui";

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  /** Numbers: right-aligned on the table. */
  numeric?: boolean;
}

/** A section's table. At ≥ md a real table; on a phone a card per row (CardList, the shared list
 * layout): the first column is the card's title, the rest are label/value lines. Both layouts render
 * the same rows, so a test at 390px and at 1280px reads the same numbers. */
export function DataTable<T>({ id, title, description, columns, rows, rowKey, empty }: { id: string; title: string; description?: ReactNode; columns: readonly Column<T>[]; rows: readonly T[]; rowKey: (row: T) => string; empty: string }) {
  const [primary, ...rest] = columns;
  if (!primary) return null;
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3" data-testid={id}>
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-title`} className="text-lg font-semibold text-neutral-900">
          {title}
        </h2>
        {description && <p className="text-pretty text-sm text-neutral-600">{description}</p>}
      </div>
      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-neutral-300 p-4 text-sm text-neutral-600">{empty}</p>
      ) : (
        <>
          <CardList>
            {rows.map((row) => (
              <li key={rowKey(row)}>
                <Card className="flex flex-col gap-1.5">
                  <div className="min-w-0 break-words font-medium text-neutral-900">{primary.cell(row)}</div>
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                    {rest.map((column) => (
                      <div key={column.header} className="flex flex-col">
                        <dt className="text-neutral-600">{column.header}</dt>
                        <dd className="tabular-nums text-neutral-900">{column.cell(row)}</dd>
                      </div>
                    ))}
                  </dl>
                </Card>
              </li>
            ))}
          </CardList>
          <TableContainer>
            <TableHead>
              {columns.map((column) => (
                <Th key={column.header} className={column.numeric ? "text-right" : undefined}>
                  {column.header}
                </Th>
              ))}
            </TableHead>
            <tbody>
              {rows.map((row) => (
                <Tr key={rowKey(row)}>
                  {columns.map((column, index) => (
                    <Td key={column.header} className={column.numeric ? "text-right tabular-nums" : index === 0 ? "min-w-0 break-words" : undefined}>
                      {column.cell(row)}
                    </Td>
                  ))}
                </Tr>
              ))}
            </tbody>
          </TableContainer>
        </>
      )}
    </section>
  );
}

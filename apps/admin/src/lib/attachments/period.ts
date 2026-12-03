import "server-only";
import { eq } from "drizzle-orm";
import { monthStartOf } from "@ammari/accounting";
import { loadClosedMonths } from "@ammari/accounting/ledger-write";
import { accessoryMovements, businessExpenses, fabricStockMovements, journalEntries, supplierPayments } from "@ammari/db/schema";
import { defaultDb, type Database } from "@/lib/db";
import { ActionError } from "@/lib/errors";
import { monthLabel } from "@/lib/accounting/period-rules";
import type { AttachmentTarget } from "./rules";

// D-29: "Ganti file", "Ubah keterangan" and "Hapus" only while the record's month is open; after it is
// closed an attachment can only be added. The record's month is the date its journal counts on. A PO's
// notas (target "purchase") have no month of their own and are never locked. Migration 0070's
// record_attachments_guard_period trigger is the backstop (it takes the month's lock shared).

export const ATTACHMENT_PERIOD_MESSAGES = {
  closed: (label: string) => `${label} sudah ditutup. Lampiran catatan di bulan itu hanya bisa ditambah; ganti, ubah keterangan, dan hapus tidak bisa lagi.`,
  closedNow: "Bulan catatan ini baru saja ditutup. Lampiran hanya bisa ditambah. Muat ulang halaman.",
} as const;

/** The date the record's journal counts on, or null (a PO, or an unknown record). */
export async function attachmentRecordDate(target: AttachmentTarget, db: Database = defaultDb): Promise<string | null> {
  switch (target.type) {
    case "business_expense": {
      const [row] = await db.select({ date: businessExpenses.expenseDate }).from(businessExpenses).where(eq(businessExpenses.id, target.id)).limit(1);
      return row?.date ?? null;
    }
    case "supplier_payment": {
      const [row] = await db.select({ date: supplierPayments.paidAt }).from(supplierPayments).where(eq(supplierPayments.id, target.id)).limit(1);
      return row?.date ?? null;
    }
    case "legacy_purchase_fabric": {
      const [row] = await db.select({ date: fabricStockMovements.purchasedAt }).from(fabricStockMovements).where(eq(fabricStockMovements.id, target.id)).limit(1);
      return row?.date ?? null;
    }
    case "legacy_purchase_accessory": {
      const [row] = await db.select({ date: accessoryMovements.purchasedAt }).from(accessoryMovements).where(eq(accessoryMovements.id, target.id)).limit(1);
      return row?.date ?? null;
    }
    case "journal_entry": {
      const [row] = await db.select({ date: journalEntries.entryDate }).from(journalEntries).where(eq(journalEntries.id, target.id)).limit(1);
      return row?.date ?? null;
    }
    case "purchase":
      return null;
  }
}

/** The same answer from a date and the closed months a page has already loaded. */
export function lockedMonthLabel(date: string | null, closedMonths: ReadonlySet<string>): string | null {
  if (!date) return null;
  const month = monthStartOf(date);
  return closedMonths.has(month) ? monthLabel(month) : null;
}

/** The closed month's label ("Oktober 2026") when the record's attachments are locked, else null. For
 * the detail pages; the write paths call assertAttachmentMonthOpen. */
export async function attachmentLockFor(target: AttachmentTarget, db: Database = defaultDb): Promise<string | null> {
  const date = await attachmentRecordDate(target, db);
  return date ? lockedMonthLabel(date, await loadClosedMonths(db)) : null;
}

/** Refuses a replace, description edit or delete on a record whose month is closed. */
export async function assertAttachmentMonthOpen(target: AttachmentTarget, db: Database = defaultDb): Promise<void> {
  const locked = await attachmentLockFor(target, db);
  if (locked) throw new ActionError(ATTACHMENT_PERIOD_MESSAGES.closed(locked));
}

import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { insertStaffUser } from "@ammari/db/test-fixtures";
import { auditLog, fiscalPeriods, privateFiles, recordAttachments, type PrivateFilePurpose } from "@ammari/db/schema";
import { ActionError } from "@/lib/errors";
import { recordBusinessExpense } from "@/lib/expenses/records";
import type { StoredPrivateFile } from "@/lib/supplier-payments/store-upload";
import { ATTACHMENT_PERIOD_MESSAGES, attachmentLockFor } from "./period";
import { addAttachment, DEFAULT_REPLACE_REASON, replaceAttachment, updateAttachmentDescription, voidAttachment } from "./records";
import { ATTACHMENT_MESSAGES } from "./rules";

// D-29 against ammari_test (each test rolls back): "Ganti file", "Ubah keterangan" and "Hapus" while the
// record's month is open (never a hard delete: the old row is voided, its file kept, audited); all three
// refused after the month is closed, by the app and by 0070's trigger, while "Tambah lampiran" still works;
// the last active attachment is never deleted; a replace works at the 10-file cap.

const EXPENSE_DATE = "2026-12-01";

function storedFile(purpose: PrivateFilePurpose = "expense_proof"): StoredPrivateFile {
  const id = randomUUID();
  const sha = createHash("sha256").update(id).digest("hex");
  return {
    id,
    purpose,
    storageKey: `test/${purpose}/2026/12/${id}.jpg`,
    processed: {
      body: Buffer.alloc(0),
      contentType: "image/jpeg",
      extension: "jpg",
      byteSize: 1234,
      sha256: sha,
      originalFilename: "nota-baru.jpg",
      originalContentType: "image/jpeg",
      originalByteSize: 2345,
      originalSha256: sha,
      jpegQuality: 82,
    },
  };
}

async function newExpense(tx: TestTx, staffId: string) {
  return recordBusinessExpense(
    { expenseDate: EXPENSE_DATE, category: "packaging", amount: 150_000, method: "cash", paidFrom: "owner_personal", channelId: null },
    storedFile(),
    staffId,
    tx,
  );
}

async function attachmentsOf(tx: TestTx, expenseId: string) {
  return tx.select().from(recordAttachments).where(eq(recordAttachments.businessExpenseId, expenseId)).orderBy(asc(recordAttachments.createdAt), asc(recordAttachments.id));
}

async function closeDecember(tx: TestTx, staffId: string) {
  await tx
    .insert(fiscalPeriods)
    .values({ month: "2026-12-01", status: "closed", closedAt: new Date(), closedByStaffUserId: staffId })
    .onConflictDoUpdate({ target: fiscalPeriods.month, set: { status: "closed", closedAt: new Date(), closedByStaffUserId: staffId } });
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error("expected a rejection");
}

describe("open month", () => {
  test("Ganti file: the new attachment takes the old one's place; the old one is voided with its file kept, audited", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      const [old] = await attachmentsOf(tx, expense.id);
      // The only attachment: replacing it never trips the last-active rule.
      const added = await replaceAttachment(old!.id, storedFile(), "Struk asli", null, staff.id, tx);
      const rows = await attachmentsOf(tx, expense.id);
      expect(rows).toHaveLength(2);
      const voided = rows.find((row) => row.id === old!.id)!;
      expect(voided.voidedAt).not.toBeNull();
      expect(voided.voidReason).toBe(DEFAULT_REPLACE_REASON);
      expect(voided.voidedByStaffUserId).toBe(staff.id);
      expect(rows.find((row) => row.id === added.id)).toMatchObject({ voidedAt: null, description: "Struk asli" });
      expect(await tx.select().from(privateFiles).where(eq(privateFiles.id, old!.fileId))).toHaveLength(1);
      const [audit] = await tx.select().from(auditLog).where(and(eq(auditLog.entityType, "record_attachment"), eq(auditLog.entityId, old!.id), eq(auditLog.action, "replace")));
      expect(audit).toMatchObject({ actorStaffUserId: staff.id });
    });
  });

  test("Ganti file at the 10-file cap voids first, then adds", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      for (let index = 0; index < 9; index += 1) await addAttachment({ type: "business_expense", id: expense.id }, storedFile(), `Nota ${index + 2}`, staff.id, tx);
      const [first] = await attachmentsOf(tx, expense.id);
      await replaceAttachment(first!.id, storedFile(), "Nota pengganti", "Salah foto", staff.id, tx);
      const active = (await attachmentsOf(tx, expense.id)).filter((row) => row.voidedAt === null);
      expect(active).toHaveLength(10);
    });
  });

  test("Ubah keterangan is audited with the old and the new value; Hapus needs a reason and never the last one", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      const [first] = await attachmentsOf(tx, expense.id);
      await updateAttachmentDescription(first!.id, "Struk toko", staff.id, tx);
      const [audit] = await tx.select().from(auditLog).where(and(eq(auditLog.entityId, first!.id), eq(auditLog.action, "update_description")));
      expect((audit!.before as { attachment: { description: string } }).attachment.description).toBe("Bukti bayar");
      expect((audit!.after as { attachment: { description: string } }).attachment.description).toBe("Struk toko");
      expect(audit!.actorStaffUserId).toBe(staff.id);

      // The minimum (1 for an expense) holds: the last active one is never deleted.
      const last = await rejection(voidAttachment(first!.id, "Salah file", staff.id, tx));
      expect(last.message).toBe(ATTACHMENT_MESSAGES.lastActive);

      const second = await addAttachment({ type: "business_expense", id: expense.id }, storedFile(), "Foto kedua", staff.id, tx);
      const noReason = await rejection(voidAttachment(second.id, "", staff.id, tx));
      expect(noReason.message).toMatch(/alasan|karakter/i);
      await voidAttachment(second.id, "Foto dobel", staff.id, tx);
      const [row] = await tx.select().from(recordAttachments).where(eq(recordAttachments.id, second.id));
      expect(row).toMatchObject({ voidReason: "Foto dobel", voidedByStaffUserId: staff.id });
      expect(await tx.select().from(privateFiles).where(eq(privateFiles.id, second.fileId))).toHaveLength(1);
    });
  });
});

describe("closed month", () => {
  test("replace, describe and delete refused; adding still allowed", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      const second = await addAttachment({ type: "business_expense", id: expense.id }, storedFile(), "Foto kedua", staff.id, tx);
      await closeDecember(tx, staff.id);
      expect(await attachmentLockFor({ type: "business_expense", id: expense.id }, tx)).toBe("Desember 2026");

      const closed = ATTACHMENT_PERIOD_MESSAGES.closed("Desember 2026");
      // One after the other: they share the test's connection.
      for (const attempt of [
        () => replaceAttachment(second.id, storedFile(), "Ganti", null, staff.id, tx),
        () => updateAttachmentDescription(second.id, "Keterangan baru", staff.id, tx),
        () => voidAttachment(second.id, "Salah file", staff.id, tx),
      ]) {
        const error = await rejection(attempt());
        expect(error).toBeInstanceOf(ActionError);
        expect(error.message).toBe(closed);
      }
      const added = await addAttachment({ type: "business_expense", id: expense.id }, storedFile(), "Ditambah setelah tutup buku", staff.id, tx);
      expect(added.voidedAt).toBeNull();
    });
  });

  test("the database refuses it too (0070's trigger), whatever the app checks", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      const second = await addAttachment({ type: "business_expense", id: expense.id }, storedFile(), "Foto kedua", staff.id, tx);
      await closeDecember(tx, staff.id);
      await expect(
        tx.execute(sql`update record_attachments set description = 'Langsung', description_updated_at = now(), description_updated_by_staff_user_id = ${staff.id} where id = ${second.id}`),
      ).rejects.toThrow();
    });
  });
});

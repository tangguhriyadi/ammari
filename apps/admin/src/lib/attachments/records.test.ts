import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { insertStaffUser } from "@ammari/db/test-fixtures";
import { auditLog, businessExpenses, fabrics, fabricStockMovements, purchaseAttachments, purchases, recordAttachments, suppliers, type PrivateFilePurpose } from "@ammari/db/schema";
import { ActionError, FieldError } from "@/lib/errors";
import { recordBusinessExpense } from "@/lib/expenses/records";
import { insertSupplierPayment } from "@/lib/supplier-payments/payment-records";
import type { StoredPrivateFile } from "@/lib/supplier-payments/store-upload";
import { addAttachment, attachmentTargetOf, findRecordAttachment, updateAttachmentDescription, voidAttachment } from "./records";
import { ATTACHMENT_MESSAGES } from "./rules";

// docs/plans/books-from-october.md §6.1 (S7), against ammari_test (each test rolls back): the create
// paths write attachment #1 for the record's proof file, and lib/attachments adds, describes and voids,
// audit-logged, with 0069's refusals as Indonesian messages. The concurrency and mirror cases that need a
// real COMMIT are in packages/db/test/migration-0069.test.ts.

function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function storedFile(purpose: PrivateFilePurpose): StoredPrivateFile {
  const id = randomUUID();
  return {
    id,
    purpose,
    storageKey: `test/${purpose}/2026/12/${id}.jpg`,
    processed: {
      body: Buffer.alloc(0),
      contentType: "image/jpeg",
      extension: "jpg",
      byteSize: 1234,
      sha256: sha(id),
      originalFilename: "nota.jpg",
      originalContentType: "image/jpeg",
      originalByteSize: 2345,
      originalSha256: sha(`${id}-original`),
      jpegQuality: 82,
    },
  };
}

async function newExpense(tx: TestTx, staffId: string) {
  return recordBusinessExpense(
    { expenseDate: "2026-10-05", category: "packaging", amount: 150_000, method: "cash", paidFrom: "owner_personal", channelId: null },
    storedFile("expense_proof"),
    staffId,
    tx,
  );
}

async function attachmentsOf(tx: TestTx, column: "businessExpenseId" | "supplierPaymentId" | "purchaseId" | "fabricStockMovementId", id: string) {
  return tx.select().from(recordAttachments).where(eq(recordAttachments[column], id)).orderBy(asc(recordAttachments.createdAt), asc(recordAttachments.id));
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

describe("create with the first file", () => {
  test("an expense's proof is its attachment #1 ('Bukti bayar' by default, or the given description), audit-logged", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      const [first] = await attachmentsOf(tx, "businessExpenseId", expense.id);
      expect(first).toMatchObject({ targetType: "business_expense", fileId: expense.proofFileId, filePurpose: "expense_proof", description: "Bukti bayar", createdByStaffUserId: staff.id });
      const [audit] = await tx.select().from(auditLog).where(and(eq(auditLog.entityType, "record_attachment"), eq(auditLog.entityId, first!.id)));
      expect(audit).toMatchObject({ action: "add", actorStaffUserId: staff.id });
      expect(JSON.stringify(audit!.after)).toContain("Bukti bayar");

      const described = await recordBusinessExpense(
        { expenseDate: "2026-10-06", category: "packaging", amount: 10_000, method: "cash", paidFrom: "owner_personal", channelId: null },
        storedFile("expense_proof"),
        staff.id,
        tx,
        "  Struk toko plastik ",
      );
      expect((await attachmentsOf(tx, "businessExpenseId", described.id)).map((row) => row.description)).toEqual(["Struk toko plastik"]);
    });
  });

  test("a supplier payment's proof is its attachment #1", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const [supplier] = await tx.insert(suppliers).values({ name: `Toko ${randomUUID().slice(0, 8)}` }).returning();
      const [purchase] = await tx.insert(purchases).values({ purchaseNo: `PO-S7-${randomUUID().slice(0, 8)}`, supplierId: supplier!.id, orderedAt: "2026-10-01" }).returning();
      const payment = await insertSupplierPayment(
        tx,
        { target: { type: "purchase", purchaseId: purchase!.id }, supplierId: supplier!.id, supplierName: supplier!.name, paidAt: "2026-10-06", amount: 1000, method: "transfer", paidFrom: "owner_personal", note: null },
        storedFile("payment_proof"),
        staff.id,
      );
      const rows = await attachmentsOf(tx, "supplierPaymentId", payment.id);
      expect(rows.map((row) => ({ fileId: row.fileId, description: row.description }))).toEqual([{ fileId: payment.proofFileId, description: "Bukti bayar" }]);
    });
  });
});

describe("addAttachment", () => {
  test("adds a described file to an existing record; an 11th active one is refused with the Indonesian message", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      for (let n = 2; n <= 10; n += 1) await addAttachment({ type: "business_expense", id: expense.id }, storedFile("expense_proof"), `Lampiran ${n}`, staff.id, tx);
      expect(await attachmentsOf(tx, "businessExpenseId", expense.id)).toHaveLength(10);

      const tooMany = await rejection(addAttachment({ type: "business_expense", id: expense.id }, storedFile("expense_proof"), "Lampiran 11", staff.id, tx));
      expect(tooMany).toBeInstanceOf(FieldError);
      expect(tooMany.message).toBe(ATTACHMENT_MESSAGES.tooMany);
      expect(await attachmentsOf(tx, "businessExpenseId", expense.id)).toHaveLength(10);
    });
  });

  test("a description of 2 or 201 characters is refused before anything is written; a wrong purpose is a bug", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      for (const description of ["ab", "x".repeat(201)]) {
        const error = await rejection(addAttachment({ type: "business_expense", id: expense.id }, storedFile("expense_proof"), description, staff.id, tx));
        expect(error.message).toBe(ATTACHMENT_MESSAGES.description);
      }
      await expect(addAttachment({ type: "business_expense", id: expense.id }, storedFile("payment_proof"), "Bukti", staff.id, tx)).rejects.toThrow(/expected a expense_proof file/);
      expect(await attachmentsOf(tx, "businessExpenseId", expense.id)).toHaveLength(1);
    });
  });

  test("a legacy purchase (no file yet) takes its first attachment; an unknown record is 'Catatan tidak ditemukan.'", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const [fabric] = await tx.insert(fabrics).values({ name: `Kain S7 ${randomUUID().slice(0, 8)}` }).returning();
      const [legacy] = await tx
        .insert(fabricStockMovements)
        .values({ fabricId: fabric!.id, qty: 10, valueAmount: 1_000_000, type: "purchase", refType: "manual", purchasedAt: "2026-10-03", supplier: "Toko Lama", createdByStaffUserId: staff.id })
        .returning();
      const row = await addAttachment({ type: "legacy_purchase_fabric", id: legacy!.id }, storedFile("legacy_purchase_proof"), "Nota toko lama", staff.id, tx);
      expect(row).toMatchObject({ targetType: "legacy_purchase_fabric", fileId: expect.any(String), filePurpose: "legacy_purchase_proof" });

      const missing = await rejection(addAttachment({ type: "business_expense", id: randomUUID() }, storedFile("expense_proof"), "Bukti", staff.id, tx));
      expect(missing).toBeInstanceOf(ActionError);
      expect(missing.message).toBe(ATTACHMENT_MESSAGES.recordNotFound);
    });
  });

  test("a PO nota added here appears in purchase_attachments too (the previous release lists it)", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const [supplier] = await tx.insert(suppliers).values({ name: `Toko ${randomUUID().slice(0, 8)}` }).returning();
      const [purchase] = await tx.insert(purchases).values({ purchaseNo: `PO-S7-${randomUUID().slice(0, 8)}`, supplierId: supplier!.id, orderedAt: "2026-10-01" }).returning();
      const nota = await addAttachment({ type: "purchase", id: purchase!.id }, storedFile("purchase_invoice"), "Nota kain", staff.id, tx);
      const [mirrored] = await tx.select().from(purchaseAttachments).where(eq(purchaseAttachments.fileId, nota.fileId));
      expect(mirrored).toMatchObject({ purchaseId: purchase!.id, note: "Nota kain", voidedAt: null });

      // Its last nota may be voided (0-10).
      await voidAttachment(nota.id, "Nota salah toko", staff.id, tx);
      const [voided] = await tx.select().from(purchaseAttachments).where(eq(purchaseAttachments.fileId, nota.fileId));
      expect(voided!.voidReason).toBe("Nota salah toko");
    });
  });
});

describe("updateAttachmentDescription and voidAttachment", () => {
  test("the description changes with its stamp and an audit entry; a voided one cannot change", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      const [first] = await attachmentsOf(tx, "businessExpenseId", expense.id);
      const updated = await updateAttachmentDescription(first!.id, " Struk bensin ", staff.id, tx);
      expect(updated).toMatchObject({ description: "Struk bensin", descriptionUpdatedByStaffUserId: staff.id });
      expect(updated.descriptionUpdatedAt).toBeInstanceOf(Date);
      const audits = await tx.select().from(auditLog).where(and(eq(auditLog.entityId, first!.id), eq(auditLog.action, "update_description")));
      expect(audits).toHaveLength(1);

      const second = await addAttachment({ type: "business_expense", id: expense.id }, storedFile("expense_proof"), "Bukti kedua", staff.id, tx);
      await voidAttachment(second.id, "Salah file", staff.id, tx);
      expect((await rejection(updateAttachmentDescription(second.id, "Lagi", staff.id, tx))).message).toBe(ATTACHMENT_MESSAGES.alreadyVoided);
      expect((await rejection(voidAttachment(second.id, "Dua kali", staff.id, tx))).message).toBe(ATTACHMENT_MESSAGES.alreadyVoided);
      expect((await rejection(updateAttachmentDescription(randomUUID(), "Apa saja", staff.id, tx))).message).toBe(ATTACHMENT_MESSAGES.notFound);
    });
  });

  test("the last active attachment of a money-out record cannot be voided; after adding a replacement it can", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      const [first] = await attachmentsOf(tx, "businessExpenseId", expense.id);
      const last = await rejection(voidAttachment(first!.id, "Salah file", staff.id, tx));
      expect(last).toBeInstanceOf(ActionError);
      expect(last.message).toBe(ATTACHMENT_MESSAGES.lastActive);

      await addAttachment({ type: "business_expense", id: expense.id }, storedFile("expense_proof"), "Pengganti", staff.id, tx);
      const voided = await voidAttachment(first!.id, "Salah file", staff.id, tx);
      expect(voided).toMatchObject({ voidReason: "Salah file", voidedByStaffUserId: staff.id });
      const [audit] = await tx.select().from(auditLog).where(and(eq(auditLog.entityId, first!.id), eq(auditLog.action, "void")));
      expect(audit).toMatchObject({ entityType: "record_attachment", actorStaffUserId: staff.id });
    });
  });

  test("a reason of 2 or 501 characters is refused", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      const second = await addAttachment({ type: "business_expense", id: expense.id }, storedFile("expense_proof"), "Bukti kedua", staff.id, tx);
      expect((await rejection(voidAttachment(second.id, "ab", staff.id, tx))).message).toBe(ATTACHMENT_MESSAGES.reasonLength);
      expect((await rejection(voidAttachment(second.id, "x".repeat(501), staff.id, tx))).message).toBe(ATTACHMENT_MESSAGES.reasonLength);
    });
  });
});

describe("edge cases", () => {
  test("an attachment is added to a voided record too (B11); its target is read from the row", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      await tx.update(businessExpenses).set({ voidedAt: new Date(), voidedByStaffUserId: staff.id, voidReason: "Salah input" }).where(eq(businessExpenses.id, expense.id));
      const added = await addAttachment({ type: "business_expense", id: expense.id }, storedFile("expense_proof"), "Bukti susulan", staff.id, tx);
      const found = await findRecordAttachment(added.id, tx);
      expect(found && attachmentTargetOf(found)).toEqual({ type: "business_expense", id: expense.id });
      expect(await findRecordAttachment(randomUUID(), tx)).toBeNull();
    });
  });

  test("a staff FK problem is not reported as a missing record (only the six target FKs are)", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      const ghost = await rejection(addAttachment({ type: "business_expense", id: expense.id }, storedFile("expense_proof"), "Staf hilang", randomUUID(), tx));
      expect(ghost).not.toBeInstanceOf(ActionError);
      expect(ghost.message).not.toBe(ATTACHMENT_MESSAGES.recordNotFound);
    });
  });
});

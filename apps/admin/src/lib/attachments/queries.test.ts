import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { insertStaffUser } from "@ammari/db/test-fixtures";
import { privateFiles, purchases, recordAttachments, suppliers, type PrivateFilePurpose } from "@ammari/db/schema";
import type { PermissionKey } from "@ammari/db/rbac";
import { listBusinessExpenses, getBusinessExpense, recordBusinessExpense, voidBusinessExpense } from "@/lib/expenses/records";
import { insertSupplierPayment, voidSupplierPayment } from "@/lib/supplier-payments/payment-records";
import { privateFileValues } from "@/lib/supplier-payments/private-file-values";
import { findServablePrivateFile } from "@/lib/supplier-payments/private-files";
import type { StoredPrivateFile } from "@/lib/supplier-payments/store-upload";
import { findAttachmentHashUses } from "./duplicates";
import { listRecordAttachments } from "./queries";
import { addAttachment, voidAttachment } from "./records";

// docs/plans/books-from-october.md §6.1, §7.2 (S8), against ammari_test (each test rolls back): what the
// detail view reads, the lists' paperclip count, and the duplicate-proof warning over every attachment.

function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function storedFile(purpose: PrivateFilePurpose, originalSha256 = sha(randomUUID())): StoredPrivateFile {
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
      originalSha256,
      jpegQuality: 82,
    },
  };
}

const EXPENSE_VIEW: PermissionKey[] = ["ads_expenses.manage", "finance.view_profit"];
const BOTH_VIEW: PermissionKey[] = [...EXPENSE_VIEW, "supplier_payments.manage"];

async function newExpense(tx: TestTx, staffId: string, file = storedFile("expense_proof")) {
  return recordBusinessExpense(
    { expenseDate: "2026-10-05", category: "packaging", amount: 150_000, method: "cash", paidFrom: "owner_personal", channelId: null },
    file,
    staffId,
    tx,
    "Struk toko",
  );
}

async function newPayment(tx: TestTx, staffId: string, file: StoredPrivateFile) {
  const [supplier] = await tx.insert(suppliers).values({ name: `Supplier Lampiran ${randomUUID().slice(0, 8)}` }).returning();
  const [purchase] = await tx
    .insert(purchases)
    .values({ purchaseNo: `PO-209901-${randomUUID().slice(0, 6)}`, supplierId: supplier!.id, orderedAt: "2026-10-01", createdByStaffUserId: staffId })
    .returning();
  return insertSupplierPayment(
    tx,
    {
      target: { type: "purchase", purchaseId: purchase!.id },
      supplierId: supplier!.id,
      supplierName: supplier!.name,
      paidAt: "2026-10-02",
      amount: 1000,
      method: "transfer",
      paidFrom: "owner_personal",
      note: null,
    },
    file,
    staffId,
  );
}

describe("listRecordAttachments", () => {
  test("every attachment in the order added, numbered like the download name, voided ones included", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      const target = { type: "business_expense", id: expense.id } as const;
      // One transaction gives every default created_at the same now(), so the later rows carry their
      // own, inserted newest first: the order must come from the time, not the insert.
      for (const [description, minutes] of [["Screenshot transfer", 20], ["Foto barang", 10]] as const) {
        const [file] = await tx.insert(privateFiles).values(privateFileValues(storedFile("expense_proof"), staff.id)).returning();
        await tx.insert(recordAttachments).values({
          targetType: "business_expense",
          businessExpenseId: expense.id,
          fileId: file!.id,
          filePurpose: "expense_proof",
          description,
          createdByStaffUserId: staff.id,
          createdAt: new Date(Date.now() + minutes * 60_000),
        });
      }
      const middle = (await listRecordAttachments(target, tx))[1]!;
      await voidAttachment(middle.id, "Foto buram", staff.id, tx);

      const rows = await listRecordAttachments(target, tx);
      expect(rows.map((row) => [row.number, row.description])).toEqual([
        [1, "Struk toko"],
        [2, "Foto barang"],
        [3, "Screenshot transfer"],
      ]);
      for (const row of rows) {
        await expect(findServablePrivateFile(tx, row.file.id)).resolves.toMatchObject({ downloadName: `${expense.expenseNo}-lampiran-${row.number}.jpg` });
      }
      expect(rows[1]).toMatchObject({ voidReason: "Foto buram", voidedByName: staff.name });
      expect(rows[1]!.voidedAt).toBeInstanceOf(Date);
      expect(rows[0]).toMatchObject({
        file: { id: expense.proofFileId, contentType: "image/jpeg", originalFilename: "nota.jpg" },
        byteSize: 1234,
        createdByName: staff.name,
        voidedAt: null,
      });
    });
  });
});

describe("the lists' paperclip count", () => {
  test("counts the active attachments of each expense; getBusinessExpense reads one", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const expense = await newExpense(tx, staff.id);
      const target = { type: "business_expense", id: expense.id } as const;
      const second = await addAttachment(target, storedFile("expense_proof"), "Foto barang", staff.id, tx);
      await addAttachment(target, storedFile("expense_proof"), "Screenshot transfer", staff.id, tx);
      await voidAttachment(second.id, "Foto buram", staff.id, tx);

      const { rows } = await listBusinessExpenses({ month: "2026-10", q: expense.expenseNo }, undefined, undefined, tx);
      expect(rows).toMatchObject([{ id: expense.id, attachmentCount: 2 }]);
      await expect(getBusinessExpense(expense.id, tx)).resolves.toMatchObject({ id: expense.id, expenseNo: expense.expenseNo, attachmentCount: 2, kind: "operating" });
      await expect(getBusinessExpense(randomUUID(), tx)).resolves.toBeNull();
      await expect(getBusinessExpense("not-a-uuid", tx)).resolves.toBeNull();
    });
  });
});

describe("findAttachmentHashUses (duplicate-proof warning over every attachment)", () => {
  test("finds a later attachment too, not only the first file", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const hash = sha(randomUUID());
      const expense = await newExpense(tx, staff.id);
      await addAttachment({ type: "business_expense", id: expense.id }, storedFile("expense_proof", hash), "Foto barang", staff.id, tx);
      expect(await findAttachmentHashUses(hash, EXPENSE_VIEW, tx)).toEqual([expense.expenseNo]);
      expect(await findAttachmentHashUses(sha("never uploaded"), BOTH_VIEW, tx)).toEqual([]);
      expect(await findAttachmentHashUses("not-a-hash", BOTH_VIEW, tx)).toEqual([]);
    });
  });

  test("a voided attachment and a voided record no longer count; one record is named once", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const hash = sha(randomUUID());
      const first = await newExpense(tx, staff.id, storedFile("expense_proof", hash));
      await addAttachment({ type: "business_expense", id: first.id }, storedFile("expense_proof", hash), "Foto yang sama", staff.id, tx);
      expect(await findAttachmentHashUses(hash, EXPENSE_VIEW, tx)).toEqual([first.expenseNo]);

      const other = await newExpense(tx, staff.id);
      const extra = await addAttachment({ type: "business_expense", id: other.id }, storedFile("expense_proof", hash), "Salah file", staff.id, tx);
      expect(await findAttachmentHashUses(hash, EXPENSE_VIEW, tx)).toEqual([first.expenseNo, other.expenseNo].sort());
      await voidAttachment(extra.id, "Salah file", staff.id, tx);
      expect(await findAttachmentHashUses(hash, EXPENSE_VIEW, tx)).toEqual([first.expenseNo]);

      await voidBusinessExpense(first.id, "dobel", staff.id, tx);
      expect(await findAttachmentHashUses(hash, EXPENSE_VIEW, tx)).toEqual([]);
    });
  });

  test("names only records whose files the viewer may open", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const hash = sha(randomUUID());
      const expense = await newExpense(tx, staff.id, storedFile("expense_proof", hash));
      const payment = await newPayment(tx, staff.id, storedFile("payment_proof", hash));
      expect(await findAttachmentHashUses(hash, EXPENSE_VIEW, tx)).toEqual([expense.expenseNo]);
      expect((await findAttachmentHashUses(hash, BOTH_VIEW, tx)).sort()).toEqual([expense.expenseNo, payment.paymentNo].sort());
      expect(await findAttachmentHashUses(hash, ["supplier_payments.manage", "finance.view_profit"], tx)).toEqual([payment.paymentNo]);
      expect(await findAttachmentHashUses(hash, ["finance.view_profit"], tx)).toEqual([]);

      await voidSupplierPayment(payment.id, "Dobel", staff.id, tx);
      expect(await findAttachmentHashUses(hash, BOTH_VIEW, tx)).toEqual([expense.expenseNo]);
      // The attachment rows themselves are untouched by voiding a record.
      expect(await tx.select().from(recordAttachments).where(eq(recordAttachments.supplierPaymentId, payment.id))).toHaveLength(1);
    });
  });

  test("a PO's nota is named by its PO number, to a viewer who may open notas", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const hash = sha(randomUUID());
      const [supplier] = await tx.insert(suppliers).values({ name: `Supplier Nota ${randomUUID().slice(0, 8)}` }).returning();
      const [purchase] = await tx
        .insert(purchases)
        .values({ purchaseNo: `PO-209901-${randomUUID().slice(0, 6)}`, supplierId: supplier!.id, orderedAt: "2026-10-01", createdByStaffUserId: staff.id })
        .returning();
      await addAttachment({ type: "purchase", id: purchase!.id }, storedFile("purchase_invoice", hash), "Nota kain", staff.id, tx);
      expect(await findAttachmentHashUses(hash, ["inventory.view", "finance.view_profit"], tx)).toEqual([purchase!.purchaseNo]);
      expect(await findAttachmentHashUses(hash, BOTH_VIEW, tx)).toEqual([]);
    });
  });
});

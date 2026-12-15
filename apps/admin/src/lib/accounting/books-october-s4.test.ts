import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { EXPENSE_RULE_VERSION, jakartaDateOf, LEGACY_PURCHASE_RULE_VERSION, PRODUCTION_CHAIN_RULE_VERSION, PURCHASE_CHAIN_RULE_VERSION, SALES_RULE_VERSION, TIKTOK_PAYOUT_RULE_VERSION } from "@ammari/accounting";
import { runPosting, type Database as LedgerDatabase } from "@ammari/accounting/runner";
import {
  businessExpenses,
  fabrics,
  journalEntries,
  journalLines,
  postingIssues,
  productionBatches,
  productionBatchItems,
  purchaseItems,
  stockMovements,
  supplierPayments,
  suppliers,
  type PrivateFilePurpose,
} from "@ammari/db/schema";
import { insertProductVariant, insertStaffUser } from "@ammari/db/test-fixtures";
import { withRollback, withTriggerDisabled, type TestTx } from "@ammari/db/test-utils";
import { recordBusinessExpense, voidBusinessExpense } from "@/lib/expenses/records";
import { recordFabricPurchase, voidFabricPurchase } from "@/lib/inventory/fabric-stock";
import { createOrderWithManualPayment, recordManualOrderPayment } from "@/lib/orders/manual-payment";
import { changeExpensePaidFrom, changeSupplierPaymentPaidFrom, setLegacyPurchasePaidFrom } from "@/lib/paid-from/change";
import { markPayoutToOwner, unmarkPayoutToOwner } from "@/lib/paid-from/payout-destination";
import { createPurchase } from "@/lib/purchases/queries";
import { recordPurchasePayment } from "@/lib/supplier-payments/purchase-payments";
import type { StoredPrivateFile } from "@/lib/supplier-payments/store-upload";
import { postingIssueMessage } from "./labels";
import { getReconciliation } from "./reconciliation";
import { cashFlowNonCashNotes } from "./statement-content";
import { getCashFlow } from "./statements";

// docs/plans/books-from-october.md §4.2-§4.4, session S4, through the app's REAL write paths (the S3
// forms' server code) and the 0067 triggers in ammari_test: "Dibayar dari" on expenses and supplier
// payments (owner → 3-1001 without a cash dimension, NULL → paid_from_missing, a change → reverse +
// repost), legacy purchases on their purchase date, money received into the owner's personal account
// (manual orders, TikTok payouts) as Prive, the Arus kas non-cash note, Rekonsiliasi check 1 on
// purchased_at, and the prod-shaped fixture: records from before the books start with no journal post
// nothing and repost nothing. The books start is the database's (2026-10-01 since 0068, S5; the
// prod-shaped test pins S4's 2026-12-01 inside its own transaction). Every test rolls
// back; assertions are per key, since ammari_test may hold seeded rows the runner also scans.

afterEach(() => {
  vi.useRealTimers();
});

function setToday(day: string) {
  vi.useFakeTimers({ now: new Date(`${day}T03:00:00Z`), toFake: ["Date"] });
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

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
      originalFilename: "bukti.jpg",
      originalContentType: "image/jpeg",
      originalByteSize: 2345,
      originalSha256: sha(`${id}-original`),
      jpegQuality: 82,
    },
  };
}

/** `postingStartDate` overrides the database's books start (2026-10-01 since 0068) where a test needs a row
 * stamped by the database clock (created_at = the real today) inside the books. */
async function postAll(tx: TestTx, postingStartDate?: string) {
  const result = await runPosting(tx as unknown as LedgerDatabase, { trigger: "cron", ...(postingStartDate ? { postingStartDate } : {}) });
  await tx.execute(sql`set constraints all immediate`);
  await tx.execute(sql`set constraints all deferred`);
  expect(result.failedCount).toBe(0);
  return result;
}

/** Every journal (active, superseded and reversals) for one source id, oldest first. */
async function journalsFor(tx: TestTx, sourceId: string) {
  const entries = await tx.select().from(journalEntries).where(eq(journalEntries.sourceId, sourceId)).orderBy(asc(journalEntries.entryNo));
  return Promise.all(
    entries.map(async (entry) => {
      const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, entry.id)).orderBy(asc(journalLines.lineNo));
      return {
        ...entry,
        lines,
        sides: lines.map((line) => (line.debit > 0 ? `Dr ${line.accountCode} ${line.debit}` : `Cr ${line.accountCode} ${line.credit}`)),
      };
    }),
  );
}

async function openIssues(tx: TestTx, sourceIds: string[]) {
  return tx
    .select({ sourceId: postingIssues.sourceId, sourceEvent: postingIssues.sourceEvent, code: postingIssues.issueCode, details: postingIssues.details })
    .from(postingIssues)
    .where(and(inArray(postingIssues.sourceId, sourceIds), isNull(postingIssues.resolvedAt)));
}

async function journalCountFor(tx: TestTx, sourceIds: string[]): Promise<number> {
  const [row] = await tx.select({ count: sql<number>`count(*)::int` }).from(journalEntries).where(inArray(journalEntries.sourceId, sourceIds));
  return row?.count ?? 0;
}

const expenseInput = (expenseDate: string, paidFrom: "bank" | "cash" | "owner_personal") => ({
  expenseDate,
  category: "ads_shopee" as const,
  amount: 500_000,
  method: "transfer" as const,
  paidFrom,
  channelId: null,
});

async function purchaseFixture(tx: TestTx, staffId: string, orderedAt = "2026-12-01") {
  const [supplier] = await tx.insert(suppliers).values({ name: `Uji Pemasok S4 ${randomUUID().slice(0, 8)}` }).returning();
  const [fabric] = await tx.insert(fabrics).values({ name: `Uji Katun S4 ${randomUUID().slice(0, 8)}` }).returning();
  const purchase = await createPurchase(
    { supplierId: supplier!.id, orderedAt, lines: [{ itemType: "fabric", itemId: fabric!.id, qtyOrdered: 10, totalAmount: 1_000_000 }] },
    staffId,
    tx,
  );
  const [line] = await tx.select().from(purchaseItems).where(eq(purchaseItems.purchaseId, purchase.id));
  return { supplier: supplier!, fabric: fabric!, purchase, line: line! };
}

async function insertTikTokPayout(tx: TestTx, paymentId: string, paidTime: string, amount = 205_000) {
  const [snapshot] = await tx.execute<{ id: string }>(
    sql`insert into tiktok_finance_snapshots (kind, external_id, content_sha256, payload) values ('payment', ${paymentId}, ${sha(paymentId)}, '{}'::jsonb) returning id`,
  );
  await tx.execute(sql`
    insert into tiktok_payouts (payment_id, amount, currency, status, create_time, paid_time, content_sha256, latest_snapshot_id, fetched_at)
    values (${paymentId}, ${amount}, 'IDR', 'PAID', ${paidTime}::timestamptz, ${paidTime}::timestamptz, ${sha(paymentId)}, ${snapshot!.id}::uuid, now())`);
}

describe("S4 rule versions", () => {
  test("E1/E2 v2, purchase_chain v3, production_chain v4 (D-30; 'planned' batches keep 3), legacy_raw_purchase v1, sales v3 (D-31; orders without a defect line keep 2), TikTok payout v2", () => {
    expect([EXPENSE_RULE_VERSION, PURCHASE_CHAIN_RULE_VERSION, PRODUCTION_CHAIN_RULE_VERSION, LEGACY_PURCHASE_RULE_VERSION, SALES_RULE_VERSION, TIKTOK_PAYOUT_RULE_VERSION]).toEqual([2, 3, 4, 1, 3, 2]);
  });
});

describe("\"Dibayar dari\" through the real write paths", () => {
  test("an owner-funded expense credits 3-1001 with no cash dimension; Ubah to Bank Ammari reverses and re-posts in the same month; a void negates; idempotent", async () => {
    await withRollback(async (tx) => {
      setToday("2026-12-05");
      const staff = await insertStaffUser(tx);
      const expense = await recordBusinessExpense(expenseInput("2026-12-05", "owner_personal"), storedFile("expense_proof"), staff.id, tx);
      await postAll(tx);
      let journals = await journalsFor(tx, expense.id);
      expect(journals.map((entry) => [entry.kind, entry.sourceEvent, entry.ruleVersion, entry.sides])).toEqual([["system", "paid", 2, ["Dr 6-1101 500000", "Cr 3-1001 500000"]]]);
      expect(journals[0]!.lines.every((line) => line.cashAccountCode === null)).toBe(true);

      setToday("2026-12-08");
      expect(await changeExpensePaidFrom(expense.id, "bank", staff.id, tx)).toEqual({ changed: true });
      const changed = await postAll(tx);
      expect(changed.reversedCount).toBeGreaterThanOrEqual(1);
      journals = await journalsFor(tx, expense.id);
      expect(journals.map((entry) => [entry.kind, entry.entryDate, entry.sides])).toEqual([
        ["system", "2026-12-05", ["Dr 6-1101 500000", "Cr 3-1001 500000"]],
        ["reversal", "2026-12-05", ["Cr 6-1101 500000", "Dr 3-1001 500000"]],
        ["system", "2026-12-05", ["Dr 6-1101 500000", "Cr 1-1201 500000"]],
      ]);
      expect(journals[2]!.lines.every((line) => line.cashAccountCode === "1-1201")).toBe(true);

      await voidBusinessExpense(expense.id, "Salah catat", staff.id, tx);
      await postAll(tx);
      const voided = (await journalsFor(tx, expense.id)).filter((entry) => entry.sourceEvent === "void");
      expect(voided.map((entry) => entry.sides)).toEqual([["Cr 6-1101 500000", "Dr 1-1201 500000"]]);

      expect(await postAll(tx)).toMatchObject({ insertedCount: 0, reversedCount: 0 });
      expect(await journalsFor(tx, expense.id)).toHaveLength(4);
    });
  });

  test("an expense left without \"Dibayar dari\" (written by a release before S3) is paid_from_missing until someone picks; then it posts and the issue resolves", async () => {
    await withRollback(async (tx) => {
      setToday("2026-12-05");
      const staff = await insertStaffUser(tx);
      const recorded = await recordBusinessExpense(expenseInput("2026-12-04", "cash"), storedFile("expense_proof"), staff.id, tx);
      // What the previous release writes: no paid_from at all (0067 leaves new rows NULL).
      const [file] = await tx.execute<{ id: string }>(sql`select proof_file_id as id from business_expenses where id = ${recorded.id}`);
      const [old] = await tx
        .insert(businessExpenses)
        .values({
          expenseNo: `BYA-T-${randomUUID().slice(0, 8)}`,
          expenseDate: "2026-12-04",
          category: "ads_shopee",
          channelId: "shopee",
          amount: 75_000,
          method: "cash",
          proofFileId: (await tx.execute<{ id: string }>(sql`
            insert into private_files (purpose, storage_key, content_type, byte_size, sha256, original_filename, original_content_type, original_byte_size, original_sha256, uploaded_by_staff_user_id)
            select purpose, storage_key || '-old', content_type, byte_size, ${sha(randomUUID())}, original_filename, original_content_type, original_byte_size, ${sha(randomUUID())}, uploaded_by_staff_user_id
            from private_files where id = ${file!.id}::uuid returning id`))[0]!.id,
          recordedByStaffUserId: staff.id,
        })
        .returning();
      await postAll(tx);
      expect(await journalsFor(tx, old!.id)).toEqual([]);
      const issues = await openIssues(tx, [old!.id]);
      expect(issues.map((issue) => [issue.sourceEvent, issue.code])).toEqual([["paid", "paid_from_missing"]]);
      expect(postingIssueMessage("paid_from_missing", issues[0]!.details as Record<string, unknown>)).toBe(
        `Biaya ${old!.expenseNo} tanggal 4 Des 2026 belum diisi Dibayar dari. Pilih sumber dananya (Bank Ammari, Kas atau Dana pribadi pemilik) agar bisa dibukukan.`,
      );

      await changeExpensePaidFrom(old!.id, "cash", staff.id, tx);
      await postAll(tx);
      expect((await journalsFor(tx, old!.id)).map((entry) => entry.sides)).toEqual([["Dr 6-1101 75000", "Cr 1-1101 75000"]]);
      expect(await openIssues(tx, [old!.id])).toEqual([]);
    });
  });

  test("a PO payment from Dana pribadi pemilik: Cr 3-1001, no cash dimension; Ubah to Kas re-posts only that payment", async () => {
    await withRollback(async (tx) => {
      setToday("2026-12-03");
      const staff = await insertStaffUser(tx);
      const { purchase } = await purchaseFixture(tx, staff.id);
      const { payment } = await recordPurchasePayment(
        { purchaseId: purchase.id, paidAt: "2026-12-03", amount: 400_000, method: "transfer", paidFrom: "owner_personal" },
        storedFile("payment_proof"),
        staff.id,
        tx,
      );
      await postAll(tx);
      let journals = await journalsFor(tx, payment.id);
      expect(journals.map((entry) => [entry.ruleVersion, entry.sides])).toEqual([[3, ["Dr 1-1601 400000", "Cr 3-1001 400000"]]]);
      expect(journals[0]!.lines.every((line) => line.cashAccountCode === null)).toBe(true);

      await changeSupplierPaymentPaidFrom(payment.id, "cash", staff.id, tx);
      await postAll(tx);
      journals = await journalsFor(tx, payment.id);
      expect(journals.map((entry) => [entry.kind, entry.sides])).toEqual([
        ["system", ["Dr 1-1601 400000", "Cr 3-1001 400000"]],
        ["reversal", ["Cr 1-1601 400000", "Dr 3-1001 400000"]],
        ["system", ["Dr 1-1601 400000", "Cr 1-1101 400000"]],
      ]);
      expect(journals[2]!.lines.every((line) => line.cashAccountCode === "1-1101")).toBe(true);
    });
  });

  test("a supplier payment without \"Dibayar dari\" holds its document's chain (paid_from_missing)", async () => {
    await withRollback(async (tx) => {
      setToday("2026-12-03");
      const staff = await insertStaffUser(tx);
      const { purchase } = await purchaseFixture(tx, staff.id);
      const { payment } = await recordPurchasePayment(
        { purchaseId: purchase.id, paidAt: "2026-12-03", amount: 400_000, method: "transfer", paidFrom: "bank" },
        storedFile("payment_proof"),
        staff.id,
        tx,
      );
      // A row as the previous release writes it (0067 allows NULL from any release).
      const [old] = await tx
        .insert(supplierPayments)
        .values({ ...payment, id: randomUUID(), paymentNo: `BYR-T-${randomUUID().slice(0, 8)}`, paidAt: "2026-12-02", proofFileId: (await tx.execute<{ id: string }>(sql`
            insert into private_files (purpose, storage_key, content_type, byte_size, sha256, original_filename, original_content_type, original_byte_size, original_sha256, uploaded_by_staff_user_id)
            select purpose, storage_key || '-old', content_type, byte_size, ${sha(randomUUID())}, original_filename, original_content_type, original_byte_size, ${sha(randomUUID())}, uploaded_by_staff_user_id
            from private_files where id = ${payment.proofFileId}::uuid returning id`))[0]!.id, paidFrom: null, paidFromSetAt: null, paidFromSetByStaffUserId: null, createdAt: new Date("2026-12-02T03:00:00Z") })
        .returning();
      await postAll(tx);
      expect(await journalCountFor(tx, [old!.id, payment.id])).toBe(0);
      expect((await openIssues(tx, [old!.id, payment.id])).map((issue) => [issue.sourceId === old!.id ? "old" : "later", issue.code]).sort()).toEqual([
        ["later", "paid_from_missing"],
        ["old", "paid_from_missing"],
      ]);
      await changeSupplierPaymentPaidFrom(old!.id, "owner_personal", staff.id, tx);
      await postAll(tx);
      expect(await openIssues(tx, [old!.id, payment.id])).toEqual([]);
      expect((await journalsFor(tx, payment.id)).map((entry) => entry.sides)).toEqual([["Dr 1-1601 400000", "Cr 1-1201 400000"]]);
    });
  });
});

describe("legacy purchases (legacy_raw_purchase v1) through the real write paths", () => {
  test("Dr 1-1501 / Cr the funding account on purchased_at; no funding row → paid_from_missing; its void negates it", async () => {
    await withRollback(async (tx) => {
      // The void row's created_at is the database's clock (today), so this runs with the October
      // books start S5 brings: the purchase on 3 Nov, its void today.
      const start = "2026-10-01";
      const staff = await insertStaffUser(tx);
      const [fabric] = await tx.insert(fabrics).values({ name: `Uji Kain Lama ${randomUUID().slice(0, 8)}` }).returning();
      const movement = await recordFabricPurchase({ fabricId: fabric!.id, qty: 5, totalAmountPaid: 250_000, purchasedAt: "2026-11-03", supplier: "Toko Pasar Baru" }, staff.id, tx);
      await postAll(tx, start);
      expect(await journalsFor(tx, movement.id)).toEqual([]);
      expect((await openIssues(tx, [movement.id])).map((issue) => [issue.sourceEvent, issue.code])).toEqual([["legacy_purchase", "paid_from_missing"]]);

      await setLegacyPurchasePaidFrom("fabric", movement.id, "owner_personal", staff.id, tx);
      await postAll(tx, start);
      const [posted] = await journalsFor(tx, movement.id);
      expect(posted).toMatchObject({ sourceType: "fabric_stock_movement", sourceEvent: "legacy_purchase", sourceDate: "2026-11-03", entryDate: "2026-11-03", ruleVersion: 1 });
      expect(posted!.sides).toEqual(["Dr 1-1501 250000", "Cr 3-1001 250000"]);
      expect(posted!.lines.every((line) => line.cashAccountCode === null)).toBe(true);
      expect(await openIssues(tx, [movement.id])).toEqual([]);

      await voidFabricPurchase(movement.id, staff.id, tx);
      await postAll(tx, start);
      const [voidRow] = await tx.execute<{ id: string; day: string }>(
        sql`select id, ((created_at at time zone 'Asia/Jakarta')::date)::text as day from fabric_stock_movements where voids_movement_id = ${movement.id}::uuid`,
      );
      expect((await journalsFor(tx, voidRow!.id)).map((entry) => [entry.sourceEvent, entry.entryDate, entry.sides])).toEqual([
        ["legacy_purchase_void", voidRow!.day, ["Cr 1-1501 250000", "Dr 3-1001 250000"]],
      ]);
      expect(await postAll(tx, start)).toMatchObject({ insertedCount: 0, reversedCount: 0 });
      // With today's books start (1 Dec) the same purchase and void are outside the books: nothing.
      expect(await postAll(tx)).toMatchObject({ insertedCount: 0 });
    });
  });

  test("Rekonsiliasi check 1 compares it on purchased_at and lists the row when it was typed in another month", async () => {
    await withRollback(async (tx) => {
      // Typed in the database's today (created_at = now(), which no fake JS timer moves) and dated the
      // 20th of the FOLLOWING month, so the stock ledger row and its journal always fall in different
      // months whatever day the suite runs; that month is after the books start, and asOf covers it.
      const [days] = await tx.execute<{ purchased_at: string; as_of: string }>(sql`
        select (date_trunc('month', (now() at time zone 'Asia/Jakarta')::date) + interval '1 month 19 days')::date::text as purchased_at,
          (date_trunc('month', (now() at time zone 'Asia/Jakarta')::date) + interval '2 months' - interval '1 day')::date::text as as_of`);
      const { purchased_at: purchasedAt, as_of: asOf } = days!;
      const fabricRow = async () => (await getReconciliation(asOf, tx)).materials.find((row) => row.material === "fabric")!;
      await postAll(tx);
      const before = await fabricRow();

      const staff = await insertStaffUser(tx);
      const [fabric] = await tx.insert(fabrics).values({ name: `Uji Kain Telat ${randomUUID().slice(0, 8)}` }).returning();
      const movement = await recordFabricPurchase({ fabricId: fabric!.id, qty: 2, totalAmountPaid: 90_000, purchasedAt }, staff.id, tx);
      await setLegacyPurchasePaidFrom("fabric", movement.id, "bank", staff.id, tx);
      await postAll(tx);

      const after = await fabricRow();
      expect(after.legacyPurchases - before.legacyPurchases).toBe(90_000);
      expect(after.ledger - before.ledger).toBe(90_000);
      expect(after.difference).toBe(before.difference);
      expect(after.legacyDateShifts.find((shift) => shift.movementId === movement.id)).toEqual({
        movementId: movement.id,
        itemName: fabric!.name,
        purchasedAt,
        recordedOn: jakartaDateOf(movement.createdAt),
        value: 90_000,
      });
    });
  });
});

describe("money received into the owner's personal account (Prive) through the real write paths", () => {
  test("a manual order paid to \"Rekening pribadi pemilik (prive)\": S6 is Dr 3-1002 / Cr 2-1201 with no cash dimension; changing it to Kas re-posts", async () => {
    await withRollback(async (tx) => {
      const now = new Date("2026-12-10T05:00:00Z");
      setToday("2026-12-10");
      const { variant } = await insertProductVariant(tx);
      const staff = await insertStaffUser(tx);
      await tx.insert(stockMovements).values({ sku: variant.sku, qty: 5, valueAmount: 500_000, type: "production", refType: "manual" });
      const order = await createOrderWithManualPayment(
        { channelId: "whatsapp", orderDate: "2026-12-10", items: [{ sku: variant.sku, qty: 1, unitPrice: 259_000 }], discountAmount: 0, shippingAmount: 0, status: "to_ship" },
        { method: "transfer", receivedInto: "owner_personal", paidOn: "2026-12-10" },
        staff.id,
        tx,
        now,
      );
      await postAll(tx);
      const collected = () => journalsFor(tx, order.id).then((all) => all.filter((entry) => entry.sourceEvent === "collected"));
      let s6 = await collected();
      expect(s6.map((entry) => [entry.ruleVersion, entry.sides])).toEqual([[2, ["Dr 3-1002 259000", "Cr 2-1201 259000"]]]);
      expect(s6[0]!.lines.every((line) => line.cashAccountCode === null && line.orderId === order.id)).toBe(true);

      await recordManualOrderPayment(order.id, { method: "cash", cashAccountCode: "1-1101", paidOn: "2026-12-10" }, staff.id, tx, now);
      await postAll(tx);
      s6 = await collected();
      expect(s6.map((entry) => [entry.kind, entry.sides])).toEqual([
        ["system", ["Dr 3-1002 259000", "Cr 2-1201 259000"]],
        ["reversal", ["Cr 3-1002 259000", "Dr 2-1201 259000"]],
        ["system", ["Dr 1-1101 259000", "Cr 2-1201 259000"]],
      ]);
    });
  });

  test("a TikTok payout marked \"Dicairkan ke rekening pribadi pemilik\" posts Dr 3-1002 / Cr 1-1303; Batalkan moves it back to the bank", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const paymentId = `P-S4-${randomUUID().slice(0, 8)}`;
      await insertTikTokPayout(tx, paymentId, "2026-12-14T03:00:00Z");
      await markPayoutToOwner(paymentId, staff.id, tx);
      await postAll(tx);
      let journals = await journalsFor(tx, paymentId);
      expect(journals.map((entry) => [entry.ruleVersion, entry.sides])).toEqual([[2, ["Dr 3-1002 205000", "Cr 1-1303 205000"]]]);
      expect(journals[0]!.lines.every((line) => line.cashAccountCode === null)).toBe(true);

      await unmarkPayoutToOwner(paymentId, staff.id, tx);
      await postAll(tx);
      journals = await journalsFor(tx, paymentId);
      expect(journals.map((entry) => [entry.kind, entry.sides])).toEqual([
        ["system", ["Dr 3-1002 205000", "Cr 1-1303 205000"]],
        ["reversal", ["Cr 3-1002 205000", "Dr 1-1303 205000"]],
        ["system", ["Dr 1-1201 205000", "Cr 1-1303 205000"]],
      ]);
    });
  });

  test("Arus kas: owner-paid costs and Prive receipts are no cash flow; the Transaksi nonkas note lists both totals (Q-8)", async () => {
    await withRollback(async (tx) => {
      const range = { from: "2026-12-01", to: "2026-12-31" };
      await postAll(tx);
      const before = await getCashFlow(range, tx);

      setToday("2026-12-05");
      const staff = await insertStaffUser(tx);
      await recordBusinessExpense(expenseInput("2026-12-05", "owner_personal"), storedFile("expense_proof"), staff.id, tx);
      const paymentId = `P-S4-${randomUUID().slice(0, 8)}`;
      await insertTikTokPayout(tx, paymentId, "2026-12-06T03:00:00Z", 120_000);
      await markPayoutToOwner(paymentId, staff.id, tx);
      await postAll(tx);

      const after = await getCashFlow(range, tx);
      expect(after.nonCash.ownerPaid - before.nonCash.ownerPaid).toBe(500_000);
      expect(after.nonCash.priveReceipts - before.nonCash.priveReceipts).toBe(120_000);
      expect(after.statement.figures.netChange).toBe(before.statement.figures.netChange);
      expect(cashFlowNonCashNotes({ ownerPaid: 500_000, priveReceipts: 120_000, inKindContribution: 0 })).toEqual([
        "Transaksi nonkas (tidak termasuk arus kas di atas): setoran modal dalam bentuk pembayaran langsung oleh pemilik Rp 500.000; prive dalam bentuk penerimaan ke rekening pribadi pemilik Rp 120.000.",
      ]);
      expect(cashFlowNonCashNotes({ ownerPaid: 0, priveReceipts: 0, inKindContribution: 0 })).toEqual([]);
    });
  });
});

describe("prod-shaped fixture: Oct-Nov records, no journals, books start 1 Dec", () => {
  test("posting after S4 inserts, reverses and reposts nothing for them, and raises no issue over them", async () => {
    await withRollback(async (tx) => {
      // Prod as S4 deployed it, before release B (0068): the books start on 1 Dec 2026. The test user
      // owns accounting_books (as the migrator does), so it may move the start inside this rollback.
      await tx.execute(sql`update accounting_books set books_start = '2026-12-01'`);
      // Whatever ammari_test already holds is posted first, so the second run sees only the fixture.
      await postAll(tx);

      setToday("2026-11-28");
      const staff = await insertStaffUser(tx);
      const expense = await recordBusinessExpense(expenseInput("2026-10-20", "owner_personal"), storedFile("expense_proof"), staff.id, tx);
      const { purchase } = await purchaseFixture(tx, staff.id, "2026-10-01");
      const { payment } = await recordPurchasePayment(
        { purchaseId: purchase.id, paidAt: "2026-11-02", amount: 300_000, method: "transfer", paidFrom: "bank" },
        storedFile("payment_proof"),
        staff.id,
        tx,
      );
      const [fabric] = await tx.insert(fabrics).values({ name: `Uji Kain Okt ${randomUUID().slice(0, 8)}` }).returning();
      const legacy = await recordFabricPurchase({ fabricId: fabric!.id, qty: 4, totalAmountPaid: 160_000, purchasedAt: "2026-10-05" }, staff.id, tx);
      await setLegacyPurchasePaidFrom("fabric", legacy.id, "owner_personal", staff.id, tx);
      const unfunded = await recordFabricPurchase({ fabricId: fabric!.id, qty: 1, totalAmountPaid: 40_000, purchasedAt: "2026-10-06" }, staff.id, tx);

      // A batch posted before 0025 (15 Oct): its stock went in at posting (prod has such rows).
      const { variant, fabric: variantFabric } = await insertProductVariant(tx);
      const [batch] = await tx
        .insert(productionBatches)
        .values({ fabricId: variantFabric.id, batchNo: `BTC-T-${randomUUID().slice(0, 8)}`, producedAt: "2026-10-15" })
        .returning();
      const [item] = await tx.insert(productionBatchItems).values({ productionBatchId: batch!.id, fabricId: variantFabric.id, sku: variant.sku, qty: 3, unitCostAmount: 80_000 }).returning();
      await tx
        .update(productionBatches)
        .set({ status: "posted", postedAt: new Date("2026-10-15T03:00:00Z"), postedByStaffUserId: staff.id, receiptStatus: "received" })
        .where(eq(productionBatches.id, batch!.id));
      await tx.insert(stockMovements).values({ sku: variant.sku, qty: 3, valueAmount: 240_000, type: "production", refType: "production_batch_item", refId: item!.id, createdAt: new Date("2026-10-15T03:00:00Z") });

      const order = await createOrderWithManualPayment(
        { channelId: "whatsapp", orderDate: "2026-10-12", items: [{ sku: variant.sku, qty: 1, unitPrice: 259_000 }], discountAmount: 0, shippingAmount: 0, status: "to_ship" },
        { method: "transfer", receivedInto: "owner_personal", paidOn: "2026-10-12" },
        staff.id,
        tx,
        new Date("2026-11-28T03:00:00Z"),
      );
      // setToday fakes only the JS clock; the order's sale movement is stamped with the database's
      // now() (the real today), which S1 dates by and which is inside the 1 Dec books from December
      // on. Pinned to the fixture's own day so JS and database time agree and the row is a
      // November record like the rest (stock_movements is append-only: its guard is lifted for this
      // one update, inside the rollback).
      await withTriggerDisabled(tx, "stock_movements", "prevent_stock_movement_mutation", () =>
        tx.update(stockMovements).set({ createdAt: new Date("2026-11-28T03:00:00Z") }).where(and(eq(stockMovements.sku, variant.sku), eq(stockMovements.type, "sale"))),
      );
      const paymentId = `P-S4-${randomUUID().slice(0, 8)}`;
      await insertTikTokPayout(tx, paymentId, "2026-10-25T03:00:00Z");
      await markPayoutToOwner(paymentId, staff.id, tx);

      const result = await postAll(tx);
      expect(result).toMatchObject({ insertedCount: 0, reversedCount: 0, newerRuleCount: 0, beforeBooksCount: 0 });
      const ids = [expense.id, payment.id, purchase.id, legacy.id, unfunded.id, batch!.id, order.id, paymentId];
      expect(await journalCountFor(tx, ids)).toBe(0);
      expect(await openIssues(tx, ids)).toEqual([]);
      expect(await postAll(tx)).toMatchObject({ insertedCount: 0, reversedCount: 0 });
      // Sanity: the same fixture's rows carry the funding the backfill would have set.
      const [row] = await tx.select({ paidFrom: businessExpenses.paidFrom }).from(businessExpenses).where(eq(businessExpenses.id, expense.id));
      expect(row?.paidFrom).toBe("owner_personal");
    });
  });
});

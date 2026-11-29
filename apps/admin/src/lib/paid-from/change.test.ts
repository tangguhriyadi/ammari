import { createHash, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { insertAccessory, insertStaffUser } from "@ammari/db/test-fixtures";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import {
  accessoryMovements,
  auditLog,
  businessExpenses,
  fabricStockMovements,
  fabrics,
  fiscalPeriods,
  legacyPurchaseFunding,
  privateFiles,
  tiktokPayoutDestinations,
} from "@ammari/db/schema";
import { ActionError, FieldError } from "@/lib/errors";
import { listBusinessExpenses } from "@/lib/expenses/records";
import { changeExpensePaidFrom, setLegacyPurchasePaidFrom } from "./change";
import { mapPaidFromWriteError } from "./db-errors";
import { PAYOUT_DESTINATION_MESSAGES, markPayoutToOwner, unmarkPayoutToOwner } from "./payout-destination";
import { PAID_FROM_MESSAGES, type PaidFromFilter } from "./rules";

// docs/plans/books-from-october.md §7.1, session S3: "Ubah" / "Pilih" on saved records, the TikTok
// payout override and the Indonesian messages of migration 0067's refusals, against the real
// triggers in ammari_test. Every test rolls back. (Supplier payments run through the same code
// shape; their change is covered in purchase-payments.test.ts.)

const SHA = createHash("sha256").update("0067").digest("hex");

async function rejection(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error as Error,
  );
}

async function expense(
  tx: TestTx,
  staffId: string,
  options: { date?: string; paidFrom?: "bank" | "cash" | "owner_personal" | null; method?: "cash" | "transfer" | "platform_balance"; backfilled?: boolean } = {},
) {
  const id = randomUUID();
  const [file] = await tx
    .insert(privateFiles)
    .values({ id, purpose: "expense_proof", storageKey: `test/${id}.jpg`, contentType: "image/jpeg", byteSize: 10, sha256: SHA, originalFilename: "a.jpg", originalContentType: "image/jpeg", originalByteSize: 10, originalSha256: SHA, uploadedByStaffUserId: staffId })
    .returning();
  const paidFrom = options.paidFrom === undefined ? "owner_personal" : options.paidFrom;
  const method = options.method ?? "transfer";
  const [row] = await tx
    .insert(businessExpenses)
    .values({
      expenseNo: `BYA-T-${randomUUID().slice(0, 8)}`,
      expenseDate: options.date ?? "2026-10-12",
      category: method === "platform_balance" ? "ads_tiktok" : "packaging",
      channelId: method === "platform_balance" ? "tiktok" : null,
      amount: 100_000,
      method,
      paidFrom,
      paidFromSetAt: paidFrom ? new Date() : null,
      paidFromSetByStaffUserId: paidFrom && !options.backfilled ? staffId : null,
      proofFileId: file!.id,
      recordedByStaffUserId: staffId,
    })
    .returning();
  return row!;
}

async function closeMonth(tx: TestTx, month: string, staffId: string) {
  await tx.insert(fiscalPeriods).values({ month, status: "closed", closedAt: new Date(), closedByStaffUserId: staffId });
}

async function voidExpense(tx: TestTx, id: string, staffId: string) {
  await tx.update(businessExpenses).set({ voidedAt: new Date(), voidedByStaffUserId: staffId, voidReason: "Salah input" }).where(eq(businessExpenses.id, id));
}

async function paidFromOf(tx: TestTx, id: string) {
  const [row] = await tx
    .select({ paidFrom: businessExpenses.paidFrom, setBy: businessExpenses.paidFromSetByStaffUserId })
    .from(businessExpenses)
    .where(eq(businessExpenses.id, id));
  return row;
}

async function audits(tx: TestTx, entityId: string) {
  return tx
    .select({ action: auditLog.action, before: auditLog.before, after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.entityId, entityId), sql`${auditLog.action} <> 'record'`));
}

describe("changeExpensePaidFrom", () => {
  test("changes while the month is open, audited with before and after", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const row = await expense(tx, staff.id);
      expect(await changeExpensePaidFrom(row.id, "bank", staff.id, tx)).toEqual({ changed: true });
      expect(await paidFromOf(tx, row.id)).toEqual({ paidFrom: "bank", setBy: staff.id });
      expect(await audits(tx, row.id)).toEqual([
        expect.objectContaining({
          action: "update_paid_from",
          before: { paidFrom: "owner_personal", paidFromSetByStaffUserId: staff.id },
          after: { expenseNo: row.expenseNo, paidFrom: "bank", paidFromSetByStaffUserId: staff.id },
        }),
      ]);
    });
  });

  test("saving the backfilled default confirms it; saving a checked value again writes nothing", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const row = await expense(tx, staff.id, { backfilled: true });
      expect(await changeExpensePaidFrom(row.id, "owner_personal", staff.id, tx)).toEqual({ changed: true });
      expect(await paidFromOf(tx, row.id)).toEqual({ paidFrom: "owner_personal", setBy: staff.id });
      expect(await changeExpensePaidFrom(row.id, "owner_personal", staff.id, tx)).toEqual({ changed: false });
      expect(await audits(tx, row.id)).toHaveLength(1);
    });
  });

  test("a closed month refuses a change in Indonesian, but still takes a first choice", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const chosen = await expense(tx, staff.id);
      const unchosen = await expense(tx, staff.id, { paidFrom: null });
      await closeMonth(tx, "2026-10-01", staff.id);
      const error = await rejection(changeExpensePaidFrom(chosen.id, "cash", staff.id, tx));
      expect(error).toBeInstanceOf(ActionError);
      expect(error.message).toBe(PAID_FROM_MESSAGES.monthClosed);
      expect(await paidFromOf(tx, chosen.id)).toMatchObject({ paidFrom: "owner_personal" });
      expect(await changeExpensePaidFrom(unchosen.id, "cash", staff.id, tx)).toEqual({ changed: true });
    });
  });

  test("a voided record cannot change, but may still get its first choice", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const chosen = await expense(tx, staff.id);
      const unchosen = await expense(tx, staff.id, { paidFrom: null });
      await voidExpense(tx, chosen.id, staff.id);
      await voidExpense(tx, unchosen.id, staff.id);
      expect((await rejection(changeExpensePaidFrom(chosen.id, "cash", staff.id, tx))).message).toBe(PAID_FROM_MESSAGES.voided);
      expect(await changeExpensePaidFrom(unchosen.id, "cash", staff.id, tx)).toEqual({ changed: true });
    });
  });

  test("Bank Ammari is refused for 8 Oct and accepted for 9 Oct; a marketplace balance takes none", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const early = await expense(tx, staff.id, { date: "2026-10-08" });
      const opening = await expense(tx, staff.id, { date: "2026-10-09" });
      const platform = await expense(tx, staff.id, { method: "platform_balance", paidFrom: null });
      const error = await rejection(changeExpensePaidFrom(early.id, "bank", staff.id, tx));
      expect(error).toBeInstanceOf(FieldError);
      expect(error.message).toBe(PAID_FROM_MESSAGES.bankNotOpened);
      expect(await changeExpensePaidFrom(opening.id, "bank", staff.id, tx)).toEqual({ changed: true });
      expect((await rejection(changeExpensePaidFrom(platform.id, "cash", staff.id, tx))).message).toBe(PAID_FROM_MESSAGES.notApplicable);
    });
  });

  test("an unknown id", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      expect((await rejection(changeExpensePaidFrom(randomUUID(), "cash", staff.id, tx))).message).toBe(PAID_FROM_MESSAGES.notFound);
    });
  });
});

describe("the database's own refusals become Indonesian messages", () => {
  async function dbRefusal(tx: TestTx, write: (inner: TestTx) => Promise<unknown>): Promise<Error> {
    // A savepoint, so the outer test transaction stays usable.
    const raw = await rejection(tx.transaction(write));
    try {
      mapPaidFromWriteError(raw);
    } catch (mapped) {
      return mapped as Error;
    }
  }

  test("Bank Ammari floor, marketplace-balance pairing, voided row, closed month", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const early = await expense(tx, staff.id, { date: "2026-10-08" });
      const platform = await expense(tx, staff.id, { method: "platform_balance", paidFrom: null });
      const voided = await expense(tx, staff.id);
      await voidExpense(tx, voided.id, staff.id);
      const set = (id: string, paidFrom: "bank" | "cash") => (inner: TestTx) =>
        inner.update(businessExpenses).set({ paidFrom, paidFromSetAt: new Date(), paidFromSetByStaffUserId: staff.id }).where(eq(businessExpenses.id, id));

      expect((await dbRefusal(tx, set(early.id, "bank"))).message).toBe(PAID_FROM_MESSAGES.bankNotOpened);
      expect((await dbRefusal(tx, set(platform.id, "cash"))).message).toBe(PAID_FROM_MESSAGES.notApplicable);
      expect((await dbRefusal(tx, set(voided.id, "cash"))).message).toBe(PAID_FROM_MESSAGES.voided);
      await closeMonth(tx, "2026-10-01", staff.id);
      expect((await dbRefusal(tx, set(early.id, "cash"))).message).toBe(PAID_FROM_MESSAGES.monthClosed);
    });
  });

  test("anything else is rethrown unchanged", () => {
    const error = new Error("connection lost");
    expect(() => mapPaidFromWriteError(error)).toThrow(error);
  });
});

describe("listBusinessExpenses: Dibayar dari", () => {
  test("returns the source and filters by source, unchecked default, and not chosen", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const date = "2026-10-20";
      const unchecked = await expense(tx, staff.id, { date, backfilled: true });
      const cash = await expense(tx, staff.id, { date, paidFrom: "cash" });
      const unset = await expense(tx, staff.id, { date, paidFrom: null });
      await expense(tx, staff.id, { date, method: "platform_balance", paidFrom: null });
      const numbers = async (paidFrom?: PaidFromFilter) =>
        (await listBusinessExpenses({ month: "2026-10", range: { from: date, to: date }, paidFrom }, undefined, "100", tx)).rows.map((row) => row.expenseNo).sort();

      expect(await numbers()).toHaveLength(4);
      expect(await numbers("cash")).toEqual([cash.expenseNo]);
      expect(await numbers("owner_personal")).toEqual([unchecked.expenseNo]);
      expect(await numbers("unreviewed")).toEqual([unchecked.expenseNo]);
      // A marketplace-balance payment is not "belum dipilih".
      expect(await numbers("unset")).toEqual([unset.expenseNo]);
      const { rows, total } = await listBusinessExpenses({ month: "2026-10", range: { from: date, to: date }, paidFrom: "cash" }, undefined, undefined, tx);
      expect(rows[0]).toMatchObject({ paidFrom: "cash", paidFromSetByStaff: true });
      expect(total).toBe(100_000);
    });
  });
});

describe("setLegacyPurchasePaidFrom", () => {
  async function legacyFabric(tx: TestTx, purchasedAt: string, refType = "manual") {
    const [fabric] = await tx.insert(fabrics).values({ name: `Katun lama ${randomUUID().slice(0, 8)}` }).returning();
    const [row] = await tx
      .insert(fabricStockMovements)
      .values({ fabricId: fabric!.id, qty: 10, valueAmount: 1_000_000, type: "purchase", refType: refType as (typeof fabricStockMovements.$inferInsert)["refType"], purchasedAt })
      .returning();
    return row!;
  }

  async function fundingOf(tx: TestTx, movementId: string) {
    const [row] = await tx.select().from(legacyPurchaseFunding).where(eq(legacyPurchaseFunding.fabricStockMovementId, movementId));
    return row;
  }

  test("first choice, then change, each audited; the same value again writes nothing", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const movement = await legacyFabric(tx, "2026-10-12");
      expect(await setLegacyPurchasePaidFrom("fabric", movement.id, "owner_personal", staff.id, tx)).toEqual({ changed: true });
      expect(await setLegacyPurchasePaidFrom("fabric", movement.id, "owner_personal", staff.id, tx)).toEqual({ changed: false });
      expect(await setLegacyPurchasePaidFrom("fabric", movement.id, "bank", staff.id, tx)).toEqual({ changed: true });
      expect(await fundingOf(tx, movement.id)).toMatchObject({ paidFrom: "bank", setByStaffUserId: staff.id });
      expect(await audits(tx, movement.id)).toHaveLength(2);
    });
  });

  test("an accessory purchase, Bank Ammari floor, and a closed month", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const accessory = await insertAccessory(tx);
      const [movement] = await tx
        .insert(accessoryMovements)
        .values({ accessoryId: accessory.id, qty: 10, valueAmount: 50_000, type: "purchase", refType: "manual", purchasedAt: "2026-10-08" })
        .returning();
      expect((await rejection(setLegacyPurchasePaidFrom("accessory", movement!.id, "bank", staff.id, tx))).message).toBe(PAID_FROM_MESSAGES.bankNotOpened);
      await setLegacyPurchasePaidFrom("accessory", movement!.id, "owner_personal", staff.id, tx);
      await closeMonth(tx, "2026-10-01", staff.id);
      expect((await rejection(setLegacyPurchasePaidFrom("accessory", movement!.id, "cash", staff.id, tx))).message).toBe(PAID_FROM_MESSAGES.monthClosed);
    });
  });

  test("a goods-receipt row is not a legacy purchase", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const movement = await legacyFabric(tx, "2026-10-12", "goods_receipt");
      expect((await rejection(setLegacyPurchasePaidFrom("fabric", movement.id, "cash", staff.id, tx))).message).toBe(PAID_FROM_MESSAGES.notFound);
    });
  });
});

describe("TikTok payout override", () => {
  async function payout(tx: TestTx, paymentId: string, paidTime: string) {
    const [snapshot] = await tx.execute<{ id: string }>(
      sql`insert into tiktok_finance_snapshots (kind, external_id, content_sha256, payload) values ('payment', ${paymentId}, ${SHA}, '{}'::jsonb) returning id`,
    );
    await tx.execute(sql`
      insert into tiktok_payouts (payment_id, amount, currency, status, create_time, paid_time, content_sha256, latest_snapshot_id, fetched_at)
      values (${paymentId}, 205000, 'IDR', 'PAID', ${paidTime}::timestamptz, ${paidTime}::timestamptz, ${SHA}, ${snapshot!.id}::uuid, now())`);
  }

  const rowsOf = (tx: TestTx, paymentId: string) => tx.select().from(tiktokPayoutDestinations).where(eq(tiktokPayoutDestinations.paymentId, paymentId));

  test("set, refused twice, removed, refused twice, and set again; audited", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const id = `P-${randomUUID().slice(0, 8)}`;
      await payout(tx, id, "2026-10-20T03:00:00Z");
      await markPayoutToOwner(id, staff.id, tx);
      expect((await rejection(markPayoutToOwner(id, staff.id, tx))).message).toBe(PAYOUT_DESTINATION_MESSAGES.alreadySet);
      await unmarkPayoutToOwner(id, staff.id, tx);
      expect((await rejection(unmarkPayoutToOwner(id, staff.id, tx))).message).toBe(PAYOUT_DESTINATION_MESSAGES.notSet);
      await markPayoutToOwner(id, staff.id, tx);
      expect(await rowsOf(tx, id)).toHaveLength(2);
      expect((await audits(tx, id)).map((row) => row.action).sort()).toEqual(["remove_owner_destination", "set_owner_destination", "set_owner_destination"]);
    });
  });

  test("a closed month refuses both setting and removing, in Indonesian", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const marked = `P-${randomUUID().slice(0, 8)}`;
      const unmarked = `P-${randomUUID().slice(0, 8)}`;
      await payout(tx, marked, "2026-10-20T03:00:00Z");
      await payout(tx, unmarked, "2026-10-21T03:00:00Z");
      await markPayoutToOwner(marked, staff.id, tx);
      await closeMonth(tx, "2026-10-01", staff.id);
      expect((await rejection(markPayoutToOwner(unmarked, staff.id, tx))).message).toBe(PAYOUT_DESTINATION_MESSAGES.monthClosed);
      expect((await rejection(unmarkPayoutToOwner(marked, staff.id, tx))).message).toBe(PAYOUT_DESTINATION_MESSAGES.monthClosed);
    });
  });

  test("an unknown payout", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      expect((await rejection(markPayoutToOwner("TIDAK-ADA", staff.id, tx))).message).toBe(PAYOUT_DESTINATION_MESSAGES.notFound);
    });
  });
});

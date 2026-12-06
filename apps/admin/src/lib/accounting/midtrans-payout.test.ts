import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { beforeAll, describe, expect, test } from "vitest";
import { midtransPayoutRule, MIDTRANS_PAYOUT_ISSUES, type MidtransPayoutSnapshot } from "@ammari/accounting";
import type { Database } from "@ammari/accounting/ledger-write";
import { midtransPayoutSource } from "@ammari/accounting/runner";
import { insertMidtransPayoutCoverage, MidtransPayoutActiveJournalError } from "@ammari/accounting/midtrans-payout/coverage";
import { runPostingExclusive } from "@ammari/accounting/runner";
import {
  journalEntries,
  journalLines,
  midtransPayoutCoverage,
  midtransPayoutEmails,
  midtransPayoutSettings,
  postingIssues,
} from "@ammari/db/schema";
import { insertStaffUser } from "@ammari/db/test-fixtures";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import {
  DEFAULT_DESTINATION,
  buildPayoutMime,
  generateTestKey,
  keyName,
  signMessage,
  stubResolver,
  type TestKey,
} from "../../../../../packages/accounting/test/midtrans-payout/fixtures";
import { handleMidtransPayoutInbound, MIDTRANS_PAYOUT_INBOUND_PATH, type InboundDeps } from "@/lib/inbound/midtrans-payout-email";
import { midtransReceivableAging, payoutNotReceivedWarning, runMidtransPayoutPosting } from "./midtrans-payout";

// Rule W12 against `ammari_test` (docs/plans/midtrans-payout-email.md §6, §7, §11 row 4), each test in one
// rolled-back transaction: a covered payout never posts, even from a forced snapshot (the 0071 trigger); a
// dkim_expired row never posts unless the owner approved it; P784240377 sent again posts nothing and leaves the
// ledger as it was; the post-commit run after an ingest posts a valid payout exactly once, however often it runs;
// a genuine email for another merchant's account lands in review; coverage is refused while W12 is active (0073).
// DKIM keys come from a stub resolver; every name and digit is made up.

const NOW = new Date("2026-12-04T03:00:00Z");
const HMAC_KEY = "test-only-hmac-key-not-a-secret-0123456789";
const SETTINGS = { bankName: "BCA", accountName: "Toko Contoh Sejahtera", accountLast4: "5678" };
const P784240377 = "P784240377";

let dkimKey: TestKey;
beforeAll(() => {
  dkimKey = generateTestKey();
});

function freshPayoutId(): string {
  return `P${randomInt(100_000_000, 999_999_999)}${randomInt(100, 999)}`;
}

function inboundRequest(body: Buffer): Request {
  const timestamp = Math.floor(NOW.getTime() / 1000);
  const digest = createHash("sha256").update(body).digest("hex");
  return new Request(`https://admin.example.test${MIDTRANS_PAYOUT_INBOUND_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "message/rfc822",
      "content-length": String(body.length),
      "x-ammari-timestamp": String(timestamp),
      "x-ammari-signature": `v1=${createHmac("sha256", HMAC_KEY).update(`${timestamp}.${digest}`).digest("hex")}`,
    },
    body: new Uint8Array(body),
    duplex: "half",
  } as RequestInit);
}

/** The endpoint as route.ts wires it, with `after` replaced by a queue the test drains. */
function endpoint(tx: TestTx) {
  const tasks: (() => Promise<void>)[] = [];
  const deps: InboundDeps = {
    db: tx as unknown as Database,
    hmacKey: HMAC_KEY,
    now: () => NOW,
    resolver: stubResolver({ [keyName()]: dkimKey }),
    log: () => {},
    afterIngest: (task) => tasks.push(task),
  };
  return {
    tasks,
    send: async (body: Buffer) => (await (await handleMidtransPayoutInbound(inboundRequest(body), deps)).json()) as { status: string },
    drain: async () => {
      for (const task of tasks.splice(0)) await task();
    },
  };
}

async function signedEmail(payoutId: string, destination = DEFAULT_DESTINATION): Promise<Buffer> {
  return Buffer.from(await signMessage(buildPayoutMime({ payoutId, destination }), dkimKey));
}

async function ensureSettings(tx: TestTx) {
  await tx.insert(midtransPayoutSettings).values(SETTINGS).onConflictDoUpdate({ target: midtransPayoutSettings.id, set: SETTINGS });
}

/** A manual journal Dr 1-1301 / Cr 4-1101 on `date`, so the open receivable covers a payout. */
async function fundReceivable(tx: TestTx, staffId: string, date: string, amount: number) {
  const [entry] = await tx
    .insert(journalEntries)
    .values({ entryNo: `JU-${date.slice(0, 4)}${date.slice(5, 7)}-${String(randomInt(5000, 9999))}`, entryDate: date, kind: "manual", description: "Uji piutang Midtrans", postedByStaffUserId: staffId })
    .returning({ id: journalEntries.id });
  await tx.insert(journalLines).values([
    { entryId: entry!.id, lineNo: 1, accountCode: "1-1301", debit: amount, credit: 0 },
    { entryId: entry!.id, lineNo: 2, accountCode: "4-1101", debit: 0, credit: amount },
  ]);
}

async function w12Journals(tx: TestTx, payoutId: string) {
  return tx
    .select({ id: journalEntries.id, kind: journalEntries.kind, reversedBy: journalEntries.reversedByEntryId })
    .from(journalEntries)
    .where(and(eq(journalEntries.sourceType, "midtrans_payout"), eq(journalEntries.sourceId, payoutId)));
}

async function openIssues(tx: TestTx, payoutId: string) {
  return tx
    .select({ code: postingIssues.issueCode, details: postingIssues.details })
    .from(postingIssues)
    .where(and(eq(postingIssues.sourceType, "midtrans_payout"), eq(postingIssues.sourceId, payoutId), isNull(postingIssues.resolvedAt)));
}

async function balances(tx: TestTx): Promise<Record<string, number>> {
  const rows = await tx
    .select({ account: journalLines.accountCode, balance: sql<string>`sum(${journalLines.debit} - ${journalLines.credit})` })
    .from(journalLines)
    .where(inArray(journalLines.accountCode, ["1-1201", "1-1301", "6-1203"]))
    .groupBy(journalLines.accountCode);
  return Object.fromEntries(rows.map((row) => [row.account, Number(row.balance)]));
}

/** W12 with the loader's answer overridden: what a loader bug would hand the rule. */
function forced(overrides: Partial<MidtransPayoutSnapshot>) {
  return midtransPayoutSource({ ...midtransPayoutRule, events: (snapshot, context) => midtransPayoutRule.events({ ...snapshot, ...overrides }, context) });
}

async function runW12(tx: TestTx, source = midtransPayoutSource()) {
  const run = await runPostingExclusive(tx as unknown as Database, { trigger: "cron", sources: [source] });
  if (!run.ran) throw new Error("posting run lock busy");
  await tx.execute(sql`set constraints all immediate`);
  await tx.execute(sql`set constraints all deferred`);
  return run.result;
}

async function insertEmailRow(tx: TestTx, payoutId: string, values: Partial<typeof midtransPayoutEmails.$inferInsert>): Promise<string> {
  const [row] = await tx
    .insert(midtransPayoutEmails)
    .values({
      ingestRoute: "email_worker",
      rawSha256: randomBytes(32).toString("hex"),
      rawMime: Buffer.from("synthetic"),
      emailDate: new Date("2026-11-20T02:00:00Z"),
      dkimDomain: "reporting.mp.midtrans.com",
      dkimSelector: "fake2026",
      status: "pending",
      payoutId,
      grossSen: 23_900_000,
      mdrSen: 444_000,
      transactionFeeSen: 0,
      refundSen: 0,
      transferFeeSen: 0,
      netSen: 23_456_000,
      destBankName: "BCA",
      destAccountName: "Toko Contoh Sejahtera",
      destBranch: "KCP Contoh Raya",
      destAccountLast4: "5678",
      ...values,
    })
    .returning({ id: midtransPayoutEmails.id });
  return row!.id;
}

describe("covered payouts never post", () => {
  test("covered → the covered issue, no journal; even a forced uncovered snapshot is refused by the 0071 trigger", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await ensureSettings(tx);
      await fundReceivable(tx, staff.id, "2026-11-01", 239_000);
      const payoutId = freshPayoutId();
      await tx.insert(midtransPayoutCoverage).values({ payoutId, note: "Dicatat manual (uji)", markedByStaffUserId: staff.id });
      await insertEmailRow(tx, payoutId, {});

      await runW12(tx);
      expect(await w12Journals(tx, payoutId)).toEqual([]);
      expect((await openIssues(tx, payoutId)).map((issue) => issue.code)).toEqual([MIDTRANS_PAYOUT_ISSUES.covered]);

      const result = await runW12(tx, forced({ covered: false }));
      expect(result.insertedCount).toBe(0);
      expect(result.failedCount).toBe(1);
      expect(await w12Journals(tx, payoutId)).toEqual([]);
      expect((await openIssues(tx, payoutId)).map((issue) => issue.code)).toContain("posting_failed");
    });
  });
});

describe("dkim_expired rows (§4.3)", () => {
  test("never post on their own, even from a forced `pending` snapshot; post once the owner approved", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await ensureSettings(tx);
      await fundReceivable(tx, staff.id, "2026-11-01", 239_000);
      const payoutId = freshPayoutId();
      const id = await insertEmailRow(tx, payoutId, { status: "needs_review", reviewReason: "dkim_expired", dkimExpired: true });

      await runW12(tx);
      await runW12(tx, forced({ status: "pending" }));
      expect(await w12Journals(tx, payoutId)).toEqual([]);
      expect(await openIssues(tx, payoutId)).toEqual([expect.objectContaining({ code: MIDTRANS_PAYOUT_ISSUES.notEligible })]);

      await tx
        .update(midtransPayoutEmails)
        .set({ status: "approved", reviewedByStaffUserId: staff.id, reviewedAt: new Date(), reviewNote: "Dicek di dashboard Midtrans" })
        .where(eq(midtransPayoutEmails.id, id));
      expect((await runW12(tx)).insertedCount).toBe(1);
      expect(await w12Journals(tx, payoutId)).toHaveLength(1);
      expect(await openIssues(tx, payoutId)).toEqual([]);
    });
  });
});

describe("P784240377 (already booked by hand, §1)", () => {
  test("sent again through the endpoint: stored as manual, nothing posted, the ledger unchanged", async () => {
    await withRollback(async (tx) => {
      await ensureSettings(tx);
      const before = await balances(tx);
      const { send, tasks, drain } = endpoint(tx);

      expect(await send(await signedEmail(P784240377))).toEqual({ status: "manual" });
      expect(tasks).toHaveLength(0);
      await runMidtransPayoutPosting(tx as unknown as Database);
      await runW12(tx, forced({ status: "pending", covered: false }));
      await drain();

      expect(await w12Journals(tx, P784240377)).toEqual([]);
      expect(await balances(tx)).toEqual(before);
    });
  });
});

describe("post-commit posting run (§3.3 step 7)", () => {
  test("a valid payout is journaled right after ingest, exactly once however often the run repeats", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await ensureSettings(tx);
      await fundReceivable(tx, staff.id, "2026-11-01", 239_000);
      const payoutId = freshPayoutId();
      const { send, tasks, drain } = endpoint(tx);

      expect(await send(await signedEmail(payoutId))).toEqual({ status: "pending" });
      expect(tasks).toHaveLength(1);
      await drain();
      await tx.execute(sql`set constraints all immediate`);
      await tx.execute(sql`set constraints all deferred`);
      const journals = await w12Journals(tx, payoutId);
      expect(journals).toEqual([expect.objectContaining({ kind: "system", reversedBy: null })]);
      const lines = await tx
        .select({ account: journalLines.accountCode, debit: journalLines.debit, credit: journalLines.credit })
        .from(journalLines)
        .where(eq(journalLines.entryId, journals[0]!.id));
      expect(lines).toEqual([
        { account: "1-1201", debit: 234_560, credit: 0 },
        { account: "6-1203", debit: 4_440, credit: 0 },
        { account: "1-1301", debit: 0, credit: 239_000 },
      ]);

      // Twice more (the cron, a second post-commit run): unchanged.
      expect((await runMidtransPayoutPosting(tx as unknown as Database)) as { inserted?: number }).toMatchObject({ ran: true, inserted: 0 });
      expect((await runW12(tx)).insertedCount).toBe(0);
      expect(await w12Journals(tx, payoutId)).toHaveLength(1);
    });
  });

  test("a genuine Midtrans email for another account (foreign destination) lands in review and is never posted", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await ensureSettings(tx);
      await fundReceivable(tx, staff.id, "2026-11-01", 239_000);
      const payoutId = freshPayoutId();
      const foreign = [
        ["Account Number", "******4321"],
        ["Account Name", "PT Pedagang Lain"],
        ["Bank Name", "Mandiri"],
        ["Branch", "KCP Lain"],
      ] as const;
      const { send, drain } = endpoint(tx);

      expect(await send(await signedEmail(payoutId, foreign))).toEqual({ status: "pending" });
      await drain();
      await runW12(tx);
      expect(await w12Journals(tx, payoutId)).toEqual([]);
      expect((await openIssues(tx, payoutId)).map((issue) => issue.code)).toEqual([MIDTRANS_PAYOUT_ISSUES.destinationMismatch]);
    });
  });

  test("a posting failure never fails the ingest", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      const tasks: (() => Promise<void>)[] = [];
      const deps: InboundDeps = {
        db: tx as unknown as Database,
        hmacKey: HMAC_KEY,
        now: () => NOW,
        resolver: stubResolver({ [keyName()]: dkimKey }),
        log: () => {},
        afterIngest: (task) => tasks.push(task),
        postPayouts: async () => {
          throw new Error("boom");
        },
      };
      const response = await handleMidtransPayoutInbound(inboundRequest(await signedEmail(payoutId)), deps);
      expect(await response.json()).toEqual({ status: "pending" });
      await expect(tasks[0]!()).resolves.toBeUndefined();

      // Scheduling itself throwing (no request scope) still answers 200 with the row stored.
      const throwing = await handleMidtransPayoutInbound(inboundRequest(await signedEmail(freshPayoutId())), {
        ...deps,
        afterIngest: () => {
          throw new Error("no request scope");
        },
      });
      expect(throwing.status).toBe(200);
      expect(await throwing.json()).toEqual({ status: "pending" });
    });
  });
});

describe("coverage while W12 is active (§8, 0073)", () => {
  test("refused by the server-side check and by the database while the journal is active; allowed after the void", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await ensureSettings(tx);
      await fundReceivable(tx, staff.id, "2026-11-01", 239_000);
      const payoutId = freshPayoutId();
      const id = await insertEmailRow(tx, payoutId, {});
      await runW12(tx);
      expect(await w12Journals(tx, payoutId)).toHaveLength(1);

      await expect(insertMidtransPayoutCoverage(tx as unknown as Database, { payoutId, note: "Dicatat manual", markedByStaffUserId: staff.id })).rejects.toBeInstanceOf(
        MidtransPayoutActiveJournalError,
      );
      await expect(
        tx.transaction((sp) => sp.insert(midtransPayoutCoverage).values({ payoutId, note: "Dicatat manual", markedByStaffUserId: staff.id })),
      ).rejects.toThrow();

      await tx
        .update(midtransPayoutEmails)
        .set({ status: "voided", voidedByStaffUserId: staff.id, voidedAt: new Date(), voidReason: "Dicatat manual" })
        .where(eq(midtransPayoutEmails.id, id));
      expect((await runW12(tx)).reversedCount).toBe(1);
      expect(await insertMidtransPayoutCoverage(tx as unknown as Database, { payoutId, note: "Dicatat manual", markedByStaffUserId: staff.id })).toBe(true);
    });
  });
});

describe("close warning: Payout Midtrans belum masuk (§9.5)", () => {
  test("1-1301 at month end above the last 7 days of W1 → warning with the amount; nothing open → none", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const before = await midtransReceivableAging(tx as unknown as Parameters<typeof midtransReceivableAging>[0], "2027-07-01");
      await fundReceivable(tx, staff.id, "2027-07-05", 150_000);
      const after = await midtransReceivableAging(tx as unknown as Parameters<typeof midtransReceivableAging>[0], "2027-07-01");
      expect(after.balance - before.balance).toBe(150_000);
      expect(after.recentPaid).toBe(before.recentPaid);
      expect(payoutNotReceivedWarning(after)).toMatch(/^Payout Midtrans belum masuk/);
      expect(payoutNotReceivedWarning({ balance: 100_000, recentPaid: 100_000 })).toBeNull();
    });
  });
});

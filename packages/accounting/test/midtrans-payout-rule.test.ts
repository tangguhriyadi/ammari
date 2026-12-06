import { randomBytes, randomInt } from "node:crypto";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { fiscalPeriods, journalEntries, journalLines, midtransPayoutEmails, midtransPayoutSettings, postingIssues } from "@ammari/db/schema";
import { insertStaffUser } from "@ammari/db/test-fixtures";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { planEvent } from "../src/plan";
import {
  MIDTRANS_PAYOUT_ISSUES,
  destinationMatches,
  midtransPayoutRule,
  roundHalfUpToRupiahSen,
  type MidtransPayoutSnapshot,
} from "../src/rules/midtrans-payout";
import type { PostingOutcome } from "../src/rules/types";
import { loadMidtransPayoutSnapshots, midtransPayoutSource, runPosting, type Database } from "../src/runner";
import { defaultContext } from "./context";

// Rule W12 v1 (docs/plans/midtrans-payout-email.md §6, §11 row 4): the c1–c8 checks, rounding edges, the remainder
// (never guessed), the refund hold, a foreign destination, the eligibility gate (an expired signature never posts
// without the owner's approval), and, on `ammari_test` inside rolled-back transactions, void → reversal and a closed
// month → the first open month. Every name and digit is made up.

const SETTINGS = { bankName: "BCA", accountName: "Toko Contoh Sejahtera", accountLast4: "5678" };

function snapshot(overrides: Partial<MidtransPayoutSnapshot> = {}): MidtransPayoutSnapshot {
  return {
    id: "email-1",
    payoutId: "P900000001",
    status: "pending",
    dkimExpired: false,
    reviewedByStaffUserId: null,
    // 20 Dec 2026 03:12 Jakarta.
    emailDate: new Date("2026-12-19T20:12:00Z"),
    grossSen: 23_900_000,
    mdrSen: 444_000,
    transactionFeeSen: 0,
    refundSen: 0,
    transferFeeSen: 0,
    netSen: 23_456_000,
    destBankName: "BCA",
    destAccountName: "Toko  Contoh   Sejahtera",
    destAccountLast4: "5678",
    remainderAccountCode: null,
    remainderAmount: null,
    openReceivable: 500_000,
    covered: false,
    conflict: false,
    otherLiveRows: 0,
    hasActiveJournal: false,
    ownerRejected: false,
    unpostedPaidCount: 0,
    unpostedPaidAmount: 0,
    settings: SETTINGS,
    ...overrides,
  };
}

const approved = { status: "approved" as const, reviewedByStaffUserId: "staff-1" };

function outcomeOf(row: MidtransPayoutSnapshot, context = defaultContext()): PostingOutcome {
  const events = midtransPayoutRule.events(row, context);
  expect(events).toHaveLength(1);
  expect(events[0]!.key).toEqual({ sourceType: "midtrans_payout", sourceId: row.payoutId, sourceEvent: "paid_out" });
  return events[0]!.outcome;
}

function sides(outcome: PostingOutcome): string[] {
  if (outcome.kind !== "journal") throw new Error(`expected a journal, got ${JSON.stringify(outcome)}`);
  return outcome.lines.map((line) => (line.debit > 0 ? `Dr ${line.accountCode} ${line.debit}` : `Cr ${line.accountCode} ${line.credit}`));
}

function issueOf(outcome: PostingOutcome): { code: string; details: Record<string, unknown> } {
  if (outcome.kind !== "issue") throw new Error(`expected an issue, got ${JSON.stringify(outcome)}`);
  return { code: outcome.issueCode, details: outcome.details };
}

function failedChecks(outcome: PostingOutcome): string[] {
  return (issueOf(outcome).details.failedChecks as { check: string }[]).map((entry) => entry.check);
}

describe("W12 journal (§6.3)", () => {
  test("Dr Bank net (cash.midtrans_payout) / Dr 6-1203 fee / Cr 1-1301 gross, dated on the email's Jakarta date", () => {
    const row = snapshot();
    const [event] = midtransPayoutRule.events(row, defaultContext());
    expect(event!.sourceDate).toBe("2026-12-20");
    expect(sides(event!.outcome)).toEqual(["Dr 1-1201 234560", "Dr 6-1203 4440", "Cr 1-1301 239000"]);
    if (event!.outcome.kind !== "journal") throw new Error("journal");
    expect(event!.outcome.description).toBe("Pencairan Midtrans P900000001");
    expect(event!.outcome.lines[0]!.cashAccountCode).toBe("1-1201");
    const planned = planEvent(event!, midtransPayoutRule.ruleVersion, defaultContext());
    expect(planned.kind).toBe("journal");
  });

  test("the bank line follows the cash.midtrans_payout mapping", () => {
    expect(sides(outcomeOf(snapshot(), defaultContext({ mappings: { "cash.midtrans_payout": "1-1202" } })))[0]).toBe("Dr 1-1202 234560");
  });

  test("no fee line when gross − refund = net", () => {
    expect(sides(outcomeOf(snapshot({ mdrSen: 0, netSen: 23_900_000 })))).toEqual(["Dr 1-1201 239000", "Cr 1-1301 239000"]);
  });

  test("dated before the books start → none", () => {
    expect(outcomeOf(snapshot({ emailDate: new Date("2026-11-20T00:00:00Z") }), defaultContext({ postingStartDate: "2026-12-01" }))).toEqual({ kind: "none" });
  });
});

describe("rounding (§5.3) and c1–c3", () => {
  test("round half up on sen", () => {
    expect(roundHalfUpToRupiahSen(23_455_950)).toBe(23_456_000);
    expect(roundHalfUpToRupiahSen(23_455_949)).toBe(23_455_900);
    expect(roundHalfUpToRupiahSen(0)).toBe(0);
    expect(() => roundHalfUpToRupiahSen(-1)).toThrow(RangeError);
  });

  test("an MDR of Rp 4.440,50 rounds the net up (,50 → up) and posts a fee of 4.440 (c3 within the email's rounding)", () => {
    expect(sides(outcomeOf(snapshot({ mdrSen: 444_050 })))).toEqual(["Dr 1-1201 234560", "Dr 6-1203 4440", "Cr 1-1301 239000"]);
  });

  test("an MDR of Rp 4.440,49 rounds down to the same net", () => {
    expect(sides(outcomeOf(snapshot({ mdrSen: 444_049 })))).toEqual(["Dr 1-1201 234560", "Dr 6-1203 4440", "Cr 1-1301 239000"]);
  });

  test("c1: an MDR of Rp 4.440,51 makes the stated net wrong → amounts mismatch", () => {
    const outcome = outcomeOf(snapshot({ mdrSen: 444_051 }));
    expect(issueOf(outcome).code).toBe(MIDTRANS_PAYOUT_ISSUES.amountsMismatch);
    expect(failedChecks(outcome)).toContain("c1");
  });

  test("c1 + c3: a net that does not follow from the summary → amounts mismatch, never approvable", () => {
    const outcome = outcomeOf(snapshot({ netSen: 23_500_000 }, ), defaultContext());
    expect(issueOf(outcome).code).toBe(MIDTRANS_PAYOUT_ISSUES.amountsMismatch);
    expect(failedChecks(outcome)).toEqual(expect.arrayContaining(["c1", "c3"]));
    // Approval never waives arithmetic.
    expect(issueOf(outcomeOf(snapshot({ netSen: 23_500_000, ...approved }))).code).toBe(MIDTRANS_PAYOUT_ISSUES.amountsMismatch);
  });

  test("c1: deductions above gross → amounts mismatch (never a negative fee)", () => {
    expect(issueOf(outcomeOf(snapshot({ mdrSen: 24_000_000 }))).code).toBe(MIDTRANS_PAYOUT_ISSUES.amountsMismatch);
  });

  test("c2: a gross with sen → fractional amount", () => {
    const outcome = outcomeOf(snapshot({ grossSen: 23_900_050, mdrSen: 444_050 }));
    expect(issueOf(outcome)).toMatchObject({ code: MIDTRANS_PAYOUT_ISSUES.fractionalAmount, details: { fields: ["grossSen"] } });
  });
});

describe("c4 destination (§6.1)", () => {
  test("case- and whitespace-insensitive match", () => {
    expect(destinationMatches({ destBankName: " bca ", destAccountName: "TOKO contoh  sejahtera", destAccountLast4: "5678" }, SETTINGS)).toBe(true);
  });

  test("a genuine Midtrans email for another merchant (foreign name, bank or digits) is never posted", () => {
    for (const foreign of [{ destAccountName: "PT Lain Sekali" }, { destBankName: "Mandiri" }, { destAccountLast4: "9999" }]) {
      expect(issueOf(outcomeOf(snapshot(foreign))).code).toBe(MIDTRANS_PAYOUT_ISSUES.destinationMismatch);
    }
  });

  test("no settings row → settings missing", () => {
    expect(issueOf(outcomeOf(snapshot({ settings: null }))).code).toBe(MIDTRANS_PAYOUT_ISSUES.settingsMissing);
  });

  test("never re-checked once booked: a settings change does not flag a payout with an active journal", () => {
    const row = snapshot({ openReceivable: 239_000, hasActiveJournal: true, settings: { ...SETTINGS, accountLast4: "9999" } });
    expect(outcomeOf(row).kind).toBe("journal");
    expect(outcomeOf({ ...row, settings: null }).kind).toBe("journal");
  });

  test("a covered payout is held by c5 only, never also by c4", () => {
    expect(failedChecks(outcomeOf(snapshot({ openReceivable: 239_000, covered: true, settings: { ...SETTINGS, accountLast4: "9999" } })))).toEqual(["c5"]);
  });

  test("the owner's approval confirms the destination", () => {
    expect(outcomeOf(snapshot({ destAccountName: "PT Lain Sekali", ...approved })).kind).toBe("journal");
  });
});

describe("c5 covered / duplicate / conflict", () => {
  test("a covered payout is never posted, approved or not", () => {
    expect(issueOf(outcomeOf(snapshot({ covered: true }))).code).toBe(MIDTRANS_PAYOUT_ISSUES.covered);
    expect(issueOf(outcomeOf(snapshot({ covered: true, ...approved }))).code).toBe(MIDTRANS_PAYOUT_ISSUES.covered);
  });

  test("another live row for the payout → duplicate", () => {
    expect(issueOf(outcomeOf(snapshot({ otherLiveRows: 1, ...approved }))).code).toBe(MIDTRANS_PAYOUT_ISSUES.duplicate);
  });

  test("a conflicting later email holds the row until the owner approves", () => {
    expect(issueOf(outcomeOf(snapshot({ conflict: true }))).code).toBe(MIDTRANS_PAYOUT_ISSUES.conflict);
    expect(outcomeOf(snapshot({ conflict: true, ...approved })).kind).toBe("journal");
  });
});

describe("c6 gross vs open 1-1301 and the remainder (§6.2)", () => {
  test("gross above the open receivable is held with gross, open and the remainder shown, never guessed", () => {
    const outcome = outcomeOf(snapshot({ openReceivable: 229_000 }));
    expect(issueOf(outcome)).toMatchObject({ code: MIDTRANS_PAYOUT_ISSUES.grossExceedsOpen, details: { gross: 239_000, open: 229_000, remainder: 10_000 } });
  });

  test("gross equal to open posts", () => {
    expect(outcomeOf(snapshot({ openReceivable: 239_000 })).kind).toBe("journal");
  });

  test("approved without a remainder is still held", () => {
    expect(issueOf(outcomeOf(snapshot({ openReceivable: 229_000, ...approved }))).code).toBe(MIDTRANS_PAYOUT_ISSUES.grossExceedsOpen);
  });

  test("approved with the owner's remainder: P784240377's shape (Cr 1-1301 229.000 / Cr 4-1101 10.000)", () => {
    const row = snapshot({ openReceivable: 229_000, remainderAccountCode: "4-1101", remainderAmount: 10_000, ...approved });
    expect(sides(outcomeOf(row))).toEqual(["Dr 1-1201 234560", "Dr 6-1203 4440", "Cr 1-1301 229000", "Cr 4-1101 10000"]);
  });

  test("a remainder that still leaves 1-1301 above open is held", () => {
    expect(issueOf(outcomeOf(snapshot({ openReceivable: 220_000, remainderAccountCode: "4-1101", remainderAmount: 10_000, ...approved }))).code).toBe(
      MIDTRANS_PAYOUT_ISSUES.grossExceedsOpen,
    );
  });

  test("a remainder larger than the excess is held as stale: it would leave paid orders open and count them twice", () => {
    const row = snapshot({ openReceivable: 229_000, remainderAccountCode: "4-1101", remainderAmount: 20_000, ...approved });
    expect(issueOf(outcomeOf(row))).toMatchObject({ code: MIDTRANS_PAYOUT_ISSUES.remainderStale, details: { chosenRemainder: 20_000, remainder: 10_000 } });
  });

  test("an approved remainder that W1 caught up with since (open grew) is held, never posted as approved", () => {
    // Approved at open 229.000 (remainder 10.000); a paid order of 4.000 then posted: the real remainder is 6.000.
    const row = snapshot({ openReceivable: 233_000, remainderAccountCode: "4-1101", remainderAmount: 10_000, ...approved });
    expect(issueOf(outcomeOf(row)).code).toBe(MIDTRANS_PAYOUT_ISSUES.remainderStale);
  });

  test("gross above open while a paid web payment has no W1 journal yet: held as orders_unposted, before the remainder", () => {
    const outcome = outcomeOf(snapshot({ openReceivable: 229_000, unpostedPaidCount: 1, unpostedPaidAmount: 4_000 }));
    expect(issueOf(outcome)).toMatchObject({ code: MIDTRANS_PAYOUT_ISSUES.ordersUnposted, details: { count: 1, amount: 4_000 } });
    expect((issueOf(outcome).details.failedChecks as { code: string }[]).map((entry) => entry.code)).toEqual([MIDTRANS_PAYOUT_ISSUES.ordersUnposted, MIDTRANS_PAYOUT_ISSUES.grossExceedsOpen]);
  });

  test("an approved remainder is never posted while a paid web payment has no W1 journal yet", () => {
    const row = snapshot({ openReceivable: 229_000, remainderAccountCode: "4-1101", remainderAmount: 10_000, unpostedPaidCount: 2, unpostedPaidAmount: 7_000, ...approved });
    expect(issueOf(outcomeOf(row)).code).toBe(MIDTRANS_PAYOUT_ISSUES.ordersUnposted);
  });

  test("no remainder involved: an unposted W1 payment does not hold the payout (nothing can be counted twice)", () => {
    expect(outcomeOf(snapshot({ openReceivable: 239_000, unpostedPaidCount: 1, unpostedPaidAmount: 4_000 })).kind).toBe("journal");
  });

  test("a remainder above gross − refund is invalid", () => {
    expect(issueOf(outcomeOf(snapshot({ remainderAccountCode: "4-1101", remainderAmount: 240_000, ...approved }))).code).toBe(MIDTRANS_PAYOUT_ISSUES.remainderInvalid);
  });

  test("a pending remainder is ignored (only an approved row books one)", () => {
    expect(issueOf(outcomeOf(snapshot({ openReceivable: 229_000, remainderAccountCode: "4-1101", remainderAmount: 10_000 }))).code).toBe(MIDTRANS_PAYOUT_ISSUES.grossExceedsOpen);
  });

  test("once posted, c6 no longer holds the payout (the journal stays as booked)", () => {
    expect(outcomeOf(snapshot({ openReceivable: 0, hasActiveJournal: true })).kind).toBe("journal");
  });
});

describe("c7 refund (§6.4)", () => {
  const withRefund = { refundSen: 1_000_000, netSen: 22_456_000 };

  test("a refund in the payout is held", () => {
    expect(issueOf(outcomeOf(snapshot(withRefund)))).toMatchObject({ code: MIDTRANS_PAYOUT_ISSUES.refundPresent, details: { refund: 10_000 } });
  });

  test("approved, the refund only reduces the Cr 1-1301 (W4 booked the refund itself)", () => {
    expect(sides(outcomeOf(snapshot({ ...withRefund, ...approved })))).toEqual(["Dr 1-1201 224560", "Dr 6-1203 4440", "Cr 1-1301 229000"]);
  });
});

describe("c8 mappings", () => {
  test("cash.midtrans_payout unmapped → unmapped_payment_method", () => {
    expect(issueOf(outcomeOf(snapshot(), defaultContext({ mappings: { "cash.midtrans_payout": null } })))).toMatchObject({
      code: "unmapped_payment_method",
      details: { mappingKey: "cash.midtrans_payout" },
    });
  });

  test("a missing system account → missing_system_account", () => {
    const context = defaultContext();
    (context.systemAccounts as Map<string, string>).delete("expense.payment_gateway");
    expect(issueOf(outcomeOf(snapshot(), context)).code).toBe("missing_system_account");
  });
});

describe("eligibility first (§6.1, eligibility.ts)", () => {
  test("a dkim_expired row never posts on its own, even from a forced `pending` snapshot", () => {
    expect(issueOf(outcomeOf(snapshot({ dkimExpired: true })))).toMatchObject({ code: MIDTRANS_PAYOUT_ISSUES.notEligible, details: { reason: "dkim_expired_unreviewed" } });
    expect(issueOf(outcomeOf(snapshot({ dkimExpired: true, status: "approved", reviewedByStaffUserId: null }))).code).toBe(MIDTRANS_PAYOUT_ISSUES.notEligible);
  });

  test("a dkim_expired row approved by the owner posts, and every check still runs", () => {
    expect(outcomeOf(snapshot({ dkimExpired: true, ...approved })).kind).toBe("journal");
    expect(issueOf(outcomeOf(snapshot({ dkimExpired: true, covered: true, ...approved }))).code).toBe(MIDTRANS_PAYOUT_ISSUES.covered);
  });

  test("voided, manual and needs_review rows post nothing (voided: the runner reverses)", () => {
    for (const status of ["voided", "manual", "needs_review"] as const) expect(outcomeOf(snapshot({ status }))).toEqual({ kind: "none" });
  });

  test("a payout the owner rejected never posts, even from a forced live snapshot; it is held, never reversed", () => {
    expect(issueOf(outcomeOf(snapshot({ openReceivable: 239_000, ownerRejected: true })))).toMatchObject({ code: MIDTRANS_PAYOUT_ISSUES.notEligible, details: { reason: "owner_rejected" } });
    expect(issueOf(outcomeOf(snapshot({ openReceivable: 239_000, ownerRejected: true, ...approved }))).code).toBe(MIDTRANS_PAYOUT_ISSUES.notEligible);
  });

  test("an unparsed pending row is held", () => {
    expect(issueOf(outcomeOf(snapshot({ grossSen: null }))).details.reason).toBe("not_parsed");
  });
});

// ---------- on ammari_test (rolled back) ----------

async function run(tx: TestTx) {
  const result = await runPosting(tx as Database, { trigger: "cron", sources: [midtransPayoutSource()] });
  await tx.execute(sql`set constraints all immediate`);
  await tx.execute(sql`set constraints all deferred`);
  return result;
}

function freshPayoutId(): string {
  return `P${randomInt(100_000_000, 999_999_999)}${randomInt(100, 999)}`;
}

async function ensureSettings(tx: TestTx) {
  await tx.insert(midtransPayoutSettings).values(SETTINGS).onConflictDoUpdate({ target: midtransPayoutSettings.id, set: SETTINGS });
}

async function insertPendingEmail(tx: TestTx, payoutId: string, emailDate: Date): Promise<string> {
  const [row] = await tx
    .insert(midtransPayoutEmails)
    .values({
      ingestRoute: "email_worker",
      rawSha256: randomBytes(32).toString("hex"),
      rawMime: Buffer.from("synthetic"),
      emailDate,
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
    })
    .returning({ id: midtransPayoutEmails.id });
  return row!.id;
}

/** A manual journal Dr 1-1301 / Cr 4-1101 that brings the open receivable up to at least `needed` on `date`. */
async function fundReceivable(tx: TestTx, staffId: string, payoutId: string, date: string, needed: number) {
  const [snap] = await loadMidtransPayoutSnapshots(tx as Database, { payoutId });
  const missing = needed - (snap?.openReceivable ?? 0);
  if (missing <= 0) return;
  const [entry] = await tx
    .insert(journalEntries)
    .values({ entryNo: `JU-${date.slice(0, 4)}${date.slice(5, 7)}-${String(randomInt(5000, 9999))}`, entryDate: date, kind: "manual", description: "Uji piutang Midtrans", postedByStaffUserId: staffId })
    .returning({ id: journalEntries.id });
  await tx.insert(journalLines).values([
    { entryId: entry!.id, lineNo: 1, accountCode: "1-1301", debit: missing, credit: 0 },
    { entryId: entry!.id, lineNo: 2, accountCode: "4-1101", debit: 0, credit: missing },
  ]);
}

async function w12Journals(tx: TestTx, payoutId: string) {
  return tx
    .select({ id: journalEntries.id, kind: journalEntries.kind, entryDate: journalEntries.entryDate, sourceDate: journalEntries.sourceDate, reversedBy: journalEntries.reversedByEntryId })
    .from(journalEntries)
    .where(and(eq(journalEntries.sourceType, "midtrans_payout"), eq(journalEntries.sourceId, payoutId)))
    .orderBy(asc(journalEntries.entryNo));
}

describe("W12 through the runner", () => {
  test("void → the active journal is reversed (§6.5)", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await ensureSettings(tx);
      const payoutId = freshPayoutId();
      const id = await insertPendingEmail(tx, payoutId, new Date("2027-03-10T02:00:00Z"));
      await fundReceivable(tx, staff.id, payoutId, "2027-03-01", 239_000);

      expect((await run(tx)).insertedCount).toBe(1);
      expect(await w12Journals(tx, payoutId)).toEqual([expect.objectContaining({ kind: "system", sourceDate: "2027-03-10", reversedBy: null })]);

      await tx
        .update(midtransPayoutEmails)
        .set({ status: "voided", voidedByStaffUserId: staff.id, voidedAt: new Date(), voidReason: "Salah rekening" })
        .where(eq(midtransPayoutEmails.id, id));
      expect((await run(tx)).reversedCount).toBe(1);
      const journals = await w12Journals(tx, payoutId);
      expect(journals.map((journal) => journal.kind)).toEqual(["system", "reversal"]);
      expect(journals[0]!.reversedBy).toBe(journals[1]!.id);
      // Run again: nothing more.
      const again = await run(tx);
      expect([again.insertedCount, again.reversedCount]).toEqual([0, 0]);
    });
  });

  test("an email dated in a closed month is booked in the first open month and keeps its source date", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await ensureSettings(tx);
      const payoutId = freshPayoutId();
      await insertPendingEmail(tx, payoutId, new Date("2027-04-20T02:00:00Z"));
      await fundReceivable(tx, staff.id, payoutId, "2027-04-01", 239_000);
      await tx.insert(fiscalPeriods).values({ month: "2027-04-01", status: "closed", closedAt: new Date(), closedByStaffUserId: staff.id });

      await run(tx);
      expect((await w12Journals(tx, payoutId)).map((journal) => [journal.entryDate, journal.sourceDate])).toEqual([["2027-05-01", "2027-04-20"]]);
    });
  });

  test("gross above open is held as an issue with the remainder shown, and nothing is posted", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      await ensureSettings(tx);
      const payoutId = freshPayoutId();
      await insertPendingEmail(tx, payoutId, new Date("2027-06-10T02:00:00Z"));
      await fundReceivable(tx, staff.id, payoutId, "2027-06-01", 229_000);
      const [snap] = await loadMidtransPayoutSnapshots(tx as Database, { payoutId });

      await run(tx);
      expect(await w12Journals(tx, payoutId)).toEqual([]);
      const issues = await tx
        .select({ code: postingIssues.issueCode, details: postingIssues.details })
        .from(postingIssues)
        .where(and(eq(postingIssues.sourceId, payoutId), isNull(postingIssues.resolvedAt)));
      expect(issues).toEqual([{ code: MIDTRANS_PAYOUT_ISSUES.grossExceedsOpen, details: expect.objectContaining({ gross: 239_000, open: snap!.openReceivable, remainder: 239_000 - snap!.openReceivable }) }]);
    });
  });
});

import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { beforeAll, describe, expect, test } from "vitest";
import { MIDTRANS_PAYOUT_ISSUES } from "@ammari/accounting";
import type { Database } from "@ammari/accounting/ledger-write";
import { midtransPayoutSource, runPostingExclusive } from "@ammari/accounting/runner";
import {
  auditLog,
  journalEntries,
  journalLines,
  midtransPayoutCoverage,
  midtransPayoutCoverageJournals,
  midtransPayoutEmails,
  midtransPayoutSettings,
  postingIssues,
} from "@ammari/db/schema";
import { insertStaffUser } from "@ammari/db/test-fixtures";
import { testDb, withRollback, type TestTx } from "@ammari/db/test-utils";
import { buildPayoutMime, generateTestKey, keyName, signMessage, stubResolver, type TestKey } from "../../../../../packages/accounting/test/midtrans-payout/fixtures";
import type { CopyPrivateFile } from "@/lib/attachments/copy-file";
import { ActionError, FieldError } from "@/lib/errors";
import type { StoredPrivateFile } from "@/lib/supplier-payments/store-upload";
import { editManualJournal, loadJournalForEdit } from "./journal-edit";
import { postManualJournal } from "./manual-journals";
import { PAYOUT_MESSAGES } from "./midtrans-payout-input";
import { getMidtransPayoutDetail, listCoverageJournalChoices, listMidtransPayouts, listPayoutsCoveredByJournal } from "./midtrans-payout-queries";
import {
  approveMidtransPayout,
  markMidtransPayoutManual,
  rejectMidtransPayout,
  saveMidtransPayoutSettings,
  uploadMidtransPayoutEmail,
  voidMidtransPayout,
} from "./midtrans-payout-review";

// The staff writes of Akuntansi › Payout Midtrans (docs/plans/midtrans-payout-email.md §8) against the real 0071–0073
// constraints and triggers on `ammari_test`, each test in one rolled-back transaction. Every name and digit is made up.

const NOW = new Date("2026-12-08T05:00:00Z");
const SETTINGS = { bankName: "BCA", accountName: "Toko Contoh Sejahtera", accountLast4: "5678" };

let dkimKey: TestKey;
beforeAll(() => {
  dkimKey = generateTestKey();
});

const freshPayoutId = () => `P${randomInt(100_000_000, 999_999_999)}${randomInt(100, 999)}`;
const asDb = (tx: TestTx) => tx as unknown as Database;

async function setup(tx: TestTx) {
  const staff = await insertStaffUser(tx);
  await tx.insert(midtransPayoutSettings).values(SETTINGS).onConflictDoUpdate({ target: midtransPayoutSettings.id, set: SETTINGS });
  return staff;
}

async function manualJournal(tx: TestTx, staffId: string, amount: number, debit = "1-1301", credit = "4-1101", date = "2026-11-01") {
  const entryNo = `JU-${date.slice(0, 4)}${date.slice(5, 7)}-${randomInt(5000, 9999)}`;
  const [entry] = await tx
    .insert(journalEntries)
    .values({ entryNo, entryDate: date, kind: "manual", description: "Uji payout", postedByStaffUserId: staffId })
    .returning({ id: journalEntries.id });
  await tx.insert(journalLines).values([
    { entryId: entry!.id, lineNo: 1, accountCode: debit, debit: amount, credit: 0 },
    { entryId: entry!.id, lineNo: 2, accountCode: credit, debit: 0, credit: amount },
  ]);
  return { id: entry!.id, entryNo };
}

/** What is already open on 1-1301 on the test emails' date, so each test funds exactly the balance it means. */
async function openReceivable(tx: TestTx): Promise<number> {
  const [row] = (await tx.execute(sql`
    select coalesce(sum(l.debit - l.credit), 0)::bigint as open from journal_lines l join journal_entries j on j.id = l.entry_id
    where l.account_code = '1-1301' and j.reversed_by_entry_id is null and j.kind <> 'reversal' and j.entry_date between '2026-10-01' and '2026-11-20'`)) as unknown as { open: string }[];
  return Number(row!.open);
}

async function fundTo(tx: TestTx, staffId: string, target: number) {
  const delta = target - (await openReceivable(tx));
  if (delta > 0) await manualJournal(tx, staffId, delta);
  if (delta < 0) await manualJournal(tx, staffId, -delta, "4-1101", "1-1301");
}

async function emailRow(tx: TestTx, values: Partial<typeof midtransPayoutEmails.$inferInsert> = {}) {
  const payoutId = freshPayoutId();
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
  return { id: row!.id, payoutId };
}

async function runW12(tx: TestTx) {
  const run = await runPostingExclusive(asDb(tx), { trigger: "cron", sources: [midtransPayoutSource()] });
  if (!run.ran) throw new Error("posting run lock busy");
  await tx.execute(sql`set constraints all immediate`);
  await tx.execute(sql`set constraints all deferred`);
}

const activeJournals = (tx: TestTx, payoutId: string) =>
  tx.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.sourceId, payoutId), eq(journalEntries.kind, "system"), isNull(journalEntries.reversedByEntryId)));

const openIssueCodes = async (tx: TestTx, payoutId: string) =>
  (await tx.select({ code: postingIssues.issueCode }).from(postingIssues).where(and(eq(postingIssues.sourceId, payoutId), isNull(postingIssues.resolvedAt)))).map((row) => row.code);

const rowOf = async (tx: TestTx, id: string) => (await tx.select().from(midtransPayoutEmails).where(eq(midtransPayoutEmails.id, id)))[0]!;

async function refusal(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error as Error,
  );
}

describe("Bukukan setelah dicek", () => {
  test("a gross above the open receivable needs the shown remainder and an allowed account, then posts", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 229_000);
      const { id, payoutId } = await emailRow(tx);
      await runW12(tx);
      expect(await openIssueCodes(tx, payoutId)).toEqual([MIDTRANS_PAYOUT_ISSUES.grossExceedsOpen]);
      const detail = await getMidtransPayoutDetail(id, tx);
      expect(detail!.actions.approval).toMatchObject({ ok: true, remainder: 10_000 });

      const base = { emailId: id, note: "Transaksi uji, cocok dengan mutasi", expectedRemainder: 10_000 };
      expect(await refusal(approveMidtransPayout({ ...base, remainderAccountCode: null }, staff.id, tx, NOW))).toBeInstanceOf(FieldError);
      expect((await refusal(approveMidtransPayout({ ...base, remainderAccountCode: "1-1201" }, staff.id, tx, NOW))).message).toBe(PAYOUT_MESSAGES.remainderAccount);
      expect((await refusal(approveMidtransPayout({ ...base, remainderAccountCode: "4-1101", expectedRemainder: 9_000 }, staff.id, tx, NOW))).message).toBe(PAYOUT_MESSAGES.remainderChanged);
      expect((await refusal(approveMidtransPayout({ ...base, note: "x", remainderAccountCode: "4-1101" }, staff.id, tx, NOW))).message).toBe(PAYOUT_MESSAGES.note);
      expect((await rowOf(tx, id)).status).toBe("pending");

      await approveMidtransPayout({ ...base, remainderAccountCode: "4-1101" }, staff.id, tx, NOW);
      await runW12(tx);
      const [journal] = await activeJournals(tx, payoutId);
      const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, journal!.id));
      expect(lines.map((line) => [line.accountCode, line.debit, line.credit])).toEqual([
        ["1-1201", 234_560, 0],
        ["6-1203", 4_440, 0],
        ["1-1301", 0, 229_000],
        ["4-1101", 0, 10_000],
      ]);
      expect(await openIssueCodes(tx, payoutId)).toEqual([]);
      expect((await listMidtransPayouts("booked", undefined, "100", tx)).rows.map((row) => row.payoutId)).toContain(payoutId);
    });
  });

  test.each([
    ["wrong arithmetic (c1)", { netSen: 20_000_000 }],
    ["a failed parse", { status: "needs_review" as const, reviewReason: "parse_failed" as const, parseProblems: ["missing:mdr"], grossSen: null, mdrSen: null, transactionFeeSen: null, refundSen: null, transferFeeSen: null, netSen: null, destBankName: null, destAccountName: null, destBranch: null, destAccountLast4: null }],
    ["nothing to approve", {}],
  ])("%s is refused", async (_name, values) => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 239_000);
      const { id } = await emailRow(tx, values);
      const error = await refusal(approveMidtransPayout({ emailId: id, note: "Sudah dicek", remainderAccountCode: null, expectedRemainder: 0 }, staff.id, tx, NOW));
      expect(error).toBeInstanceOf(ActionError);
      expect((await rowOf(tx, id)).status).not.toBe("approved");
    });
  });

  test("a covered payout is refused", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 239_000);
      const { id, payoutId } = await emailRow(tx, { destAccountLast4: "1111" });
      await tx.insert(midtransPayoutCoverage).values({ payoutId, note: "Dicatat manual (uji)", markedByStaffUserId: staff.id });
      expect(await refusal(approveMidtransPayout({ emailId: id, note: "Sudah dicek", remainderAccountCode: null, expectedRemainder: 0 }, staff.id, tx, NOW))).toBeInstanceOf(ActionError);
    });
  });

  test("an expired signature posts after approval; void reverses it and it can be approved again", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 239_000);
      const { id, payoutId } = await emailRow(tx, { status: "needs_review", reviewReason: "dkim_expired", dkimExpired: true });
      const approve = () => approveMidtransPayout({ emailId: id, note: "Cocok dengan mutasi", remainderAccountCode: null, expectedRemainder: 0 }, staff.id, tx, NOW);
      await approve();
      await runW12(tx);
      expect(await activeJournals(tx, payoutId)).toHaveLength(1);
      expect((await refusal(approve())).message).toBe(PAYOUT_MESSAGES.activeJournal);

      await voidMidtransPayout({ emailId: id, reason: "Salah rekening" }, staff.id, tx, NOW);
      await runW12(tx);
      expect(await activeJournals(tx, payoutId)).toEqual([]);
      expect((await rowOf(tx, id)).status).toBe("voided");
      await approve();
      await runW12(tx);
      expect(await activeJournals(tx, payoutId)).toHaveLength(1);
    });
  });
});

describe("Batalkan pembukuan and Tolak", () => {
  test("void is refused for an unbooked pending row; reject frees it and closes its issues", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 0);
      const { id, payoutId } = await emailRow(tx);
      await runW12(tx);
      expect((await refusal(voidMidtransPayout({ emailId: id, reason: "Salah" }, staff.id, tx, NOW))).message).toBe(PAYOUT_MESSAGES.notVoidable);
      expect((await refusal(rejectMidtransPayout({ emailId: id, reason: " " }, staff.id, tx))).message).toBe(PAYOUT_MESSAGES.reason);

      await rejectMidtransPayout({ emailId: id, reason: "Bukan payout kita" }, staff.id, tx);
      expect(await rowOf(tx, id)).toMatchObject({ status: "duplicate", rejectReason: "owner_rejected" });
      expect(await openIssueCodes(tx, payoutId)).toEqual([]);
      await runW12(tx);
      expect(await activeJournals(tx, payoutId)).toEqual([]);
      expect((await refusal(rejectMidtransPayout({ emailId: id, reason: "Lagi" }, staff.id, tx))).message).toBe(PAYOUT_MESSAGES.notRejectable);
    });
  });

  test("an issue recorded after the rejection is resolved by the next run", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 0);
      const { id, payoutId } = await emailRow(tx);
      await runW12(tx);
      await rejectMidtransPayout({ emailId: id, reason: "Bukan payout kita" }, staff.id, tx);
      await tx.update(postingIssues).set({ resolvedAt: null }).where(eq(postingIssues.sourceId, payoutId));
      await runW12(tx);
      expect(await openIssueCodes(tx, payoutId)).toEqual([]);
    });
  });

  test("a booked payout cannot be rejected or marked manual", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 239_000);
      const { id, payoutId } = await emailRow(tx);
      await runW12(tx);
      expect(await activeJournals(tx, payoutId)).toHaveLength(1);
      expect((await refusal(rejectMidtransPayout({ emailId: id, reason: "Salah" }, staff.id, tx))).message).toBe(PAYOUT_MESSAGES.activeJournal);
      const journal = await manualJournal(tx, staff.id, 1_000);
      const mark = markMidtransPayoutManual({ emailId: id, entryNos: [journal.entryNo], note: "Sudah dicatat", acknowledgeNoPayoutAccount: false }, staff.id, tx);
      expect((await refusal(mark)).message).toBe(PAYOUT_MESSAGES.activeJournal);
    });
  });
});

describe("Tandai sudah dicatat manual", () => {
  test("refuses unknown and non-payout journals until acknowledged, then covers the payout and links", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      const { id, payoutId } = await emailRow(tx);
      const other = await manualJournal(tx, staff.id, 5_000, "1-1101", "4-1101");
      const base = { emailId: id, note: "Dicatat manual", acknowledgeNoPayoutAccount: false };
      expect((await refusal(markMidtransPayoutManual({ ...base, entryNos: ["JU-209901-0001"] }, staff.id, tx))).message).toBe("Jurnal JU-209901-0001 tidak ditemukan.");
      expect((await refusal(markMidtransPayoutManual({ ...base, entryNos: [] }, staff.id, tx))).message).toBe(PAYOUT_MESSAGES.journalsRequired);
      const warned = await refusal(markMidtransPayoutManual({ ...base, entryNos: [other.entryNo] }, staff.id, tx));
      expect(warned).toMatchObject({ field: "acknowledge" });
      expect((await rowOf(tx, id)).status).toBe("pending");

      await markMidtransPayoutManual({ ...base, entryNos: [other.entryNo], acknowledgeNoPayoutAccount: true }, staff.id, tx);
      expect((await rowOf(tx, id)).status).toBe("manual");
      expect(await listPayoutsCoveredByJournal(other.id, tx)).toEqual([{ payoutId, emailId: id }]);
      expect((await refusal(markMidtransPayoutManual({ ...base, entryNos: [other.entryNo] }, staff.id, tx))).message).toBe(PAYOUT_MESSAGES.alreadyManual);
    });
  });

  test("a payout with no email yet is covered by its typed id and listed as manual", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      const journal = await manualJournal(tx, staff.id, 5_000, "1-1201", "1-1301");
      const payoutId = freshPayoutId();
      expect((await refusal(markMidtransPayoutManual({ payoutId: "123", entryNos: [journal.entryNo], note: "Dicatat", acknowledgeNoPayoutAccount: false }, staff.id, tx))).message).toBe(PAYOUT_MESSAGES.payoutId);
      await markMidtransPayoutManual({ payoutId, entryNos: [journal.entryNo], note: "Dicatat manual", acknowledgeNoPayoutAccount: false }, staff.id, tx);
      const row = (await listMidtransPayouts("manual", undefined, "100", tx)).rows.find((candidate) => candidate.payoutId === payoutId);
      expect(row).toMatchObject({ emailId: null, statusText: "Dicatat manual, email belum masuk" });
      expect(row!.journals.map((link) => link.entryNo)).toEqual([journal.entryNo]);
    });
  });
});

/** Runs `write` while another connection holds the payout's lock: it must wait there (lock timeout). */
async function blockedByPayoutLock(tx: TestTx, payoutId: string, write: () => Promise<unknown>) {
  await testDb.transaction(async (holder) => {
    await holder.execute(sql`select pg_advisory_xact_lock(hashtext(${`midtrans_payout:${payoutId}`}))`);
    await tx.execute(sql`set local lock_timeout = '300ms'`);
    const error = await refusal(write());
    expect((error.cause as { code?: string } | undefined)?.code ?? (error as { code?: string }).code).toBe("55P03");
  });
}

describe("lock order (carry-over): the per-payout advisory lock comes before any other lock", () => {
  test("void and mark-manual wait on it", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      const { id, payoutId } = await emailRow(tx);
      await blockedByPayoutLock(tx, payoutId, () => voidMidtransPayout({ emailId: id, reason: "Salah" }, staff.id, tx, NOW));
      await blockedByPayoutLock(tx, payoutId, () => markMidtransPayoutManual({ emailId: id, entryNos: ["JU-209901-0001"], note: "Dicatat", acknowledgeNoPayoutAccount: false }, staff.id, tx));
    });
  });
});

describe("editing a journal that covers a payout (carry-over, D-29)", () => {
  function fakeAttachment(): StoredPrivateFile {
    const id = randomUUID();
    const sha = id.replaceAll("-", "").padEnd(64, "d");
    return {
      id,
      purpose: "journal_attachment",
      storageKey: `test/journal_attachment/2026/12/${id}.jpg`,
      processed: { body: Buffer.from([1]), contentType: "image/jpeg", extension: "jpg", byteSize: 1, sha256: sha, originalFilename: "bukti.jpg", originalContentType: "image/jpeg", originalByteSize: 1, originalSha256: sha, jpegQuality: 82 },
    };
  }
  const copyFile: CopyPrivateFile = async (source) => {
    const id = randomUUID();
    return { id, storageKey: `test/journal_attachment/2026/12/${id}.jpg`, sourceId: source.id };
  };
  const journal = (amount: string) => ({
    entryDate: "2026-12-03",
    description: "Payout Midtrans manual",
    lines: [
      { accountCode: "1-1201", debit: amount, credit: "" },
      { accountCode: "1-1301", debit: "", credit: amount },
    ],
  });

  test("the coverage link moves to the replacement in the same transaction", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      const original = await postManualJournal(journal("100.000"), fakeAttachment(), staff.id, tx, NOW);
      const payoutId = freshPayoutId();
      await markMidtransPayoutManual({ payoutId, entryNos: [original.entryNo], note: "Dicatat manual", acknowledgeNoPayoutAccount: false }, staff.id, tx);
      const form = (await loadJournalForEdit(original.id, tx))!;

      const edited = await editManualJournal({ entryId: original.id, version: form.version, journal: journal("120.000") }, staff.id, { db: tx, now: NOW, copyFile });
      await tx.execute(sql`set constraints all immediate`);

      const links = await tx.select().from(midtransPayoutCoverageJournals).where(eq(midtransPayoutCoverageJournals.payoutId, payoutId));
      expect(links).toEqual([{ payoutId, journalEntryId: edited.id }]);
      const [audit] = await tx.select().from(auditLog).where(and(eq(auditLog.entityId, payoutId), eq(auditLog.action, "move_coverage_link")));
      expect(audit!.after).toEqual({ fromEntryNo: original.entryNo, toEntryNo: edited.entryNo });
    });
  });

  test("the edit waits on the covered payout's lock before it touches the journal", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      const original = await postManualJournal(journal("100.000"), fakeAttachment(), staff.id, tx, NOW);
      // The seeded coverage of P784240377 (migration 0071): linking to it takes no payout lock in this transaction.
      await tx.insert(midtransPayoutCoverageJournals).values({ payoutId: "P784240377", journalEntryId: original.id });
      const form = (await loadJournalForEdit(original.id, tx))!;
      const edit = () => editManualJournal({ entryId: original.id, version: form.version, journal: journal("120.000") }, staff.id, { db: tx, now: NOW, copyFile });
      await blockedByPayoutLock(tx, "P784240377", edit);
      const [untouched] = await tx.select().from(journalEntries).where(eq(journalEntries.id, original.id));
      expect(untouched!.reversedByEntryId).toBeNull();
      await edit();
    });
  });
});

describe("Pengaturan rekening tujuan and Unggah email (.eml)", () => {
  test("a database failure never carries the account or the email in its error (§9.2)", async () => {
    await withRollback(async (tx) => {
      await setup(tx);
      const unknownStaff = randomUUID(); // violates the staff foreign key
      const raw = Buffer.from(await signMessage(buildPayoutMime({ payoutId: freshPayoutId() }), dkimKey));
      const options = { db: asDb(tx), resolver: stubResolver({ [keyName()]: dkimKey }), now: new Date("2026-12-04T03:00:00Z") };
      for (const write of [() => saveMidtransPayoutSettings(SETTINGS, unknownStaff, tx), () => uploadMidtransPayoutEmail(raw, unknownStaff, options)]) {
        const error = await refusal(write());
        expect(error.message).toMatch(/failed: \w+:23503$/);
        expect(error.cause).toBeUndefined();
      }
    });
  });

  test("a journal choice shows the journal's amount once, not both sides added up", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      const journal = await manualJournal(tx, staff.id, 150_000, "1-1201", "1-1301", "2026-12-07");
      expect((await listCoverageJournalChoices(tx)).find((choice) => choice.entryNo === journal.entryNo)?.amount).toBe(150_000);
    });
  });

  test("a full account number is refused; a change is audited with old and new values", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      const refused = await refusal(saveMidtransPayoutSettings({ ...SETTINGS, accountLast4: "1234567890" }, staff.id, tx));
      expect(refused).toMatchObject({ field: "accountLast4" });
      await saveMidtransPayoutSettings({ ...SETTINGS, accountLast4: "9999" }, staff.id, tx);
      const [audit] = await tx.select().from(auditLog).where(and(eq(auditLog.entityType, "midtrans_payout_settings"), eq(auditLog.actorStaffUserId, staff.id)));
      expect(audit).toMatchObject({ before: SETTINGS, after: { ...SETTINGS, accountLast4: "9999" } });
    });
  });

  test("an uploaded email goes through the same ingest: verified, stored with its uploader, idempotent", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      const payoutId = freshPayoutId();
      const raw = Buffer.from(await signMessage(buildPayoutMime({ payoutId }), dkimKey));
      const options = { db: asDb(tx), resolver: stubResolver({ [keyName()]: dkimKey }), now: new Date("2026-12-04T03:00:00Z") };
      const first = await uploadMidtransPayoutEmail(raw, staff.id, options);
      expect(first.status).toBe("pending");
      const [row] = await tx.select().from(midtransPayoutEmails).where(eq(midtransPayoutEmails.payoutId, payoutId));
      expect(row).toMatchObject({ ingestRoute: "upload", uploadedByStaffUserId: staff.id });
      expect(await uploadMidtransPayoutEmail(raw, staff.id, options)).toMatchObject({ status: "duplicate", reason: "same_email" });
      expect((await refusal(uploadMidtransPayoutEmail(Buffer.alloc(524_289, 97), staff.id, options))).message).toBe(PAYOUT_MESSAGES.emlTooLarge);
    });
  });
});

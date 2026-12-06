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
  midtransPayoutRejections,
  midtransPayoutSettings,
  payments,
  postingIssues,
} from "@ammari/db/schema";
import { insertOrder, insertStaffUser } from "@ammari/db/test-fixtures";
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
  unrejectMidtransPayout,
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

      const base = { emailId: id, note: "Transaksi uji, cocok dengan mutasi", expectedRemainder: 10_000, expectedWaived: [] };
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
      const error = await refusal(approveMidtransPayout({ emailId: id, note: "Sudah dicek", remainderAccountCode: null, expectedRemainder: 0, expectedWaived: [] }, staff.id, tx, NOW));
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
      expect(await refusal(approveMidtransPayout({ emailId: id, note: "Sudah dicek", remainderAccountCode: null, expectedRemainder: 0, expectedWaived: [] }, staff.id, tx, NOW))).toBeInstanceOf(ActionError);
    });
  });

  test("an expired signature posts after approval; void reverses it and it can be approved again", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 239_000);
      const { id, payoutId } = await emailRow(tx, { status: "needs_review", reviewReason: "dkim_expired", dkimExpired: true });
      const approve = () => approveMidtransPayout({ emailId: id, note: "Cocok dengan mutasi", remainderAccountCode: null, expectedRemainder: 0, expectedWaived: [] }, staff.id, tx, NOW);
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

// ---------- Open findings of the Session 1–5 review (6 Dec 2026) ----------

describe("destination settings never re-check a booked payout (finding 1)", () => {
  test("book a payout, change the settings: it stays booked with no new issue", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 239_000);
      const { id, payoutId } = await emailRow(tx);
      await runW12(tx);
      const [journal] = await activeJournals(tx, payoutId);
      expect(journal).toBeDefined();

      await saveMidtransPayoutSettings({ ...SETTINGS, bankName: "Mandiri", accountLast4: "9999" }, staff.id, tx);
      await runW12(tx);
      expect(await activeJournals(tx, payoutId)).toEqual([journal]);
      expect(await openIssueCodes(tx, payoutId)).toEqual([]);
      const detail = await getMidtransPayoutDetail(id, tx);
      expect(detail!.checks.find((check) => check.id === "c4")).toMatchObject({ state: "skipped" });
      expect((await listMidtransPayouts("booked", undefined, "100", tx)).rows.map((row) => row.payoutId)).toContain(payoutId);
    });
  });

  test("an unbooked payout is still held when the settings do not match", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 239_000);
      const { payoutId } = await emailRow(tx, { destAccountLast4: "1111" });
      await runW12(tx);
      expect(await openIssueCodes(tx, payoutId)).toEqual([MIDTRANS_PAYOUT_ISSUES.destinationMismatch]);
      expect(await activeJournals(tx, payoutId)).toEqual([]);
    });
  });
});

describe("a remainder never includes a paid order whose W1 is not posted (finding 2)", () => {
  /** A paid web payment on 15 Nov (before the emails' 20 Nov) with no W1 journal yet. */
  async function unpostedPaidPayment(tx: TestTx, amount: number) {
    const order = await insertOrder(tx);
    const [payment] = await tx
      .insert(payments)
      .values({ orderId: order.id, provider: "midtrans", providerOrderId: `AMR-${randomUUID().slice(0, 8)}`, attempt: 1, grossAmount: amount, status: "paid", paidAt: new Date("2026-11-15T03:00:00Z") })
      .returning({ id: payments.id });
    return payment!.id;
  }

  /** What W1 posts for it (Dr 1-1301 / Cr 2-1201), dated on its paid day. */
  async function postW1(tx: TestTx, paymentId: string, amount: number) {
    const [entry] = await tx
      .insert(journalEntries)
      .values({ entryNo: `JU-202611-${randomInt(5000, 9999)}`, entryDate: "2026-11-15", sourceDate: "2026-11-15", kind: "system", description: "W1 uji", sourceType: "payment", sourceId: paymentId, sourceEvent: "paid", ruleVersion: 1, contentHash: "d".repeat(64) })
      .returning({ id: journalEntries.id });
    await tx.insert(journalLines).values([
      { entryId: entry!.id, lineNo: 1, accountCode: "1-1301", debit: amount, credit: 0 },
      { entryId: entry!.id, lineNo: 2, accountCode: "2-1201", debit: 0, credit: amount },
    ]);
  }

  test("held while the paid order is unposted; no remainder offered or approvable; posts the right remainder once W1 is in", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 229_000);
      const { id, payoutId } = await emailRow(tx);
      const paymentId = await unpostedPaidPayment(tx, 4_000);

      await runW12(tx);
      expect(await openIssueCodes(tx, payoutId)).toEqual([MIDTRANS_PAYOUT_ISSUES.ordersUnposted]);
      const detail = await getMidtransPayoutDetail(id, tx);
      expect(detail!.actions.approval).toMatchObject({ ok: false });
      // The remainder the page would have offered before this fix (gross − open = 10.000) is refused.
      const approve = (expectedRemainder: number) =>
        approveMidtransPayout({ emailId: id, note: "Transaksi uji", remainderAccountCode: "4-1101", expectedRemainder, expectedWaived: [] }, staff.id, tx, NOW);
      expect(await refusal(approve(10_000))).toBeInstanceOf(ActionError);
      expect((await rowOf(tx, id)).status).toBe("pending");

      await postW1(tx, paymentId, 4_000);
      await runW12(tx);
      expect(await openIssueCodes(tx, payoutId)).toEqual([MIDTRANS_PAYOUT_ISSUES.grossExceedsOpen]);
      expect((await getMidtransPayoutDetail(id, tx))!.actions.approval).toMatchObject({ ok: true, remainder: 6_000 });
      await approve(6_000);
      await runW12(tx);
      const [journal] = await activeJournals(tx, payoutId);
      const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, journal!.id));
      expect(lines.map((line) => [line.accountCode, line.debit, line.credit])).toEqual([
        ["1-1201", 234_560, 0],
        ["6-1203", 4_440, 0],
        ["1-1301", 0, 233_000],
        ["4-1101", 0, 6_000],
      ]);
    });
  });

  test("approved with a remainder, then an unposted paid order appears and posts: held, never booked with the old remainder", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 229_000);
      const { id, payoutId } = await emailRow(tx, { destAccountLast4: "1111" });
      await approveMidtransPayout({ emailId: id, note: "Transaksi uji", remainderAccountCode: "4-1101", expectedRemainder: 10_000, expectedWaived: [MIDTRANS_PAYOUT_ISSUES.destinationMismatch] }, staff.id, tx, NOW);
      const paymentId = await unpostedPaidPayment(tx, 4_000);
      await runW12(tx);
      expect(await openIssueCodes(tx, payoutId)).toEqual([MIDTRANS_PAYOUT_ISSUES.ordersUnposted]);
      expect(await activeJournals(tx, payoutId)).toEqual([]);

      await postW1(tx, paymentId, 4_000);
      await runW12(tx);
      expect(await openIssueCodes(tx, payoutId)).toEqual([MIDTRANS_PAYOUT_ISSUES.remainderStale]);
      expect(await activeJournals(tx, payoutId)).toEqual([]);
    });
  });
});

describe("Tolak rejects the payout id, Batalkan tolakan lifts it (finding 3)", () => {
  const received = (n: number) => Buffer.from(`Received: from mx${n}.example.test; Fri, 20 Nov 2026 05:00:00 +0700\r\n`);

  test("reject, then a re-forwarded copy with different bytes never posts; after Batalkan tolakan it posts", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 239_000);
      const payoutId = freshPayoutId();
      const original = Buffer.from(await signMessage(buildPayoutMime({ payoutId }), dkimKey));
      const options = { db: asDb(tx), resolver: stubResolver({ [keyName()]: dkimKey }), now: new Date("2026-12-04T03:00:00Z") };
      const first = await uploadMidtransPayoutEmail(original, staff.id, options);
      expect(first.status).toBe("pending");

      await rejectMidtransPayout({ emailId: first.id!, reason: "Bukan payout kita" }, staff.id, tx);
      expect(await tx.select({ reason: midtransPayoutRejections.reason }).from(midtransPayoutRejections).where(eq(midtransPayoutRejections.payoutId, payoutId))).toEqual([{ reason: "Bukan payout kita" }]);

      const copy = await uploadMidtransPayoutEmail(Buffer.concat([received(1), original]), staff.id, options);
      expect(copy).toMatchObject({ status: "duplicate", reason: "owner_rejected" });
      await runW12(tx);
      expect(await activeJournals(tx, payoutId)).toEqual([]);
      const copyId = copy.status === "duplicate" && copy.id ? copy.id : "";
      expect((await getMidtransPayoutDetail(copyId, tx))!.actions).toMatchObject({ canUnreject: true, canReject: false });

      // Even a copy forced live by hand never posts (eligibility; the 0074 journal guard is tested in packages/db).
      await tx.execute(sql`savepoint forced`);
      await tx.update(midtransPayoutEmails).set({ status: "pending", rejectReason: null }).where(eq(midtransPayoutEmails.id, copyId));
      await runW12(tx);
      expect(await activeJournals(tx, payoutId)).toEqual([]);
      await tx.execute(sql`rollback to savepoint forced`);

      expect((await refusal(unrejectMidtransPayout({ emailId: copyId, reason: "x" }, staff.id, tx))).message).toBe(PAYOUT_MESSAGES.reason);
      const lifted = await unrejectMidtransPayout({ emailId: copyId, reason: "Ternyata payout kita" }, staff.id, tx);
      expect(lifted).toEqual({ payoutId, restored: "pending" });
      expect(await tx.select().from(midtransPayoutRejections).where(eq(midtransPayoutRejections.payoutId, payoutId))).toEqual([]);
      const [audit] = await tx.select().from(auditLog).where(and(eq(auditLog.entityId, payoutId), eq(auditLog.action, "unreject")));
      expect(audit).toMatchObject({ actorStaffUserId: staff.id, after: { reason: "Ternyata payout kita", emailId: copyId, restored: "pending" } });
      await runW12(tx);
      expect(await activeJournals(tx, payoutId)).toHaveLength(1);

      // The first rejected copy stays rejected; un-rejecting it again is refused.
      expect((await refusal(unrejectMidtransPayout({ emailId: first.id!, reason: "Lagi" }, staff.id, tx))).message).toBe(PAYOUT_MESSAGES.notRejected);
    });
  });

  test("a copy whose raw email was purged lifts the rejection without coming back; an expired copy comes back for review", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      const { id, payoutId } = await emailRow(tx, { status: "needs_review", reviewReason: "dkim_expired", dkimExpired: true });
      await rejectMidtransPayout({ emailId: id, reason: "Bukan payout kita" }, staff.id, tx);
      const purged = await emailRow(tx, { payoutId, status: "duplicate", rejectReason: "owner_rejected", rawMime: null, rawPurgedAt: new Date("2026-12-01T00:00:00Z") });
      expect(await unrejectMidtransPayout({ emailId: purged.id, reason: "Ternyata payout kita" }, staff.id, tx)).toEqual({ payoutId, restored: null });

      await tx.insert(midtransPayoutRejections).values({ payoutId, reason: "Tolak lagi" });
      expect(await unrejectMidtransPayout({ emailId: id, reason: "Ternyata payout kita" }, staff.id, tx)).toEqual({ payoutId, restored: "needs_review" });
      expect(await rowOf(tx, id)).toMatchObject({ status: "needs_review", reviewReason: "dkim_expired", rejectReason: null });
    });
  });
});

describe("Batalkan pembukuan reports the real outcome (finding 4)", () => {
  test("the reversing journal exists when the void returns, without a posting run", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 239_000);
      const { id, payoutId } = await emailRow(tx);
      await runW12(tx);
      const [journal] = await activeJournals(tx, payoutId);

      expect(await voidMidtransPayout({ emailId: id, reason: "Salah rekening" }, staff.id, tx, NOW)).toEqual({ payoutId, hadJournal: true, reversed: true });
      expect(await activeJournals(tx, payoutId)).toEqual([]);
      const [reversal] = await tx.select().from(journalEntries).where(eq(journalEntries.reversesEntryId, journal!.id));
      expect(reversal).toMatchObject({ kind: "reversal", sourceId: payoutId });
      // A later run has nothing left to do for it.
      await runW12(tx);
      expect(await tx.select().from(journalEntries).where(eq(journalEntries.reversesEntryId, journal!.id))).toHaveLength(1);
    });
  });

  test("an approved payout with no journal yet: nothing to reverse, said so", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 239_000);
      const { id, payoutId } = await emailRow(tx, { destAccountLast4: "1111" });
      await approveMidtransPayout({ emailId: id, note: "Cocok mutasi", remainderAccountCode: null, expectedRemainder: 0, expectedWaived: [MIDTRANS_PAYOUT_ISSUES.destinationMismatch] }, staff.id, tx, NOW);
      expect(await voidMidtransPayout({ emailId: id, reason: "Batal" }, staff.id, tx, NOW)).toEqual({ payoutId, hadJournal: false, reversed: false });
    });
  });
});

describe("the smaller correctness findings (finding 5)", () => {
  test("approval refuses a failure that appeared after the page loaded", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      await fundTo(tx, staff.id, 239_000);
      const { id } = await emailRow(tx, { destAccountLast4: "1111" });
      const base = { emailId: id, note: "Cocok mutasi", remainderAccountCode: null, expectedRemainder: 0 };
      // The page loaded before the destination check failed: it showed nothing to waive.
      expect((await refusal(approveMidtransPayout({ ...base, expectedWaived: [] }, staff.id, tx, NOW))).message).toBe(PAYOUT_MESSAGES.checksChanged);
      expect((await rowOf(tx, id)).status).toBe("pending");
      await approveMidtransPayout({ ...base, expectedWaived: [MIDTRANS_PAYOUT_ISSUES.destinationMismatch] }, staff.id, tx, NOW);
      expect((await rowOf(tx, id)).status).toBe("approved");
    });
  });

  test("a row with no payout id and an expired signature can be closed with Tolak", async () => {
    await withRollback(async (tx) => {
      const staff = await setup(tx);
      const unparsed = { grossSen: null, mdrSen: null, transactionFeeSen: null, refundSen: null, transferFeeSen: null, netSen: null, destBankName: null, destAccountName: null, destBranch: null, destAccountLast4: null };
      const { id } = await emailRow(tx, { status: "needs_review", reviewReason: "parse_failed", parseProblems: ["missing:payout_id"], dkimExpired: true, payoutId: null, ...unparsed });
      expect((await getMidtransPayoutDetail(id, tx))!.actions.canReject).toBe(true);
      await rejectMidtransPayout({ emailId: id, reason: "Bukan email payout" }, staff.id, tx);
      expect(await rowOf(tx, id)).toMatchObject({ status: "rejected", rejectReason: "owner_rejected", dkimExpired: true, parseProblems: null });
      expect((await listMidtransPayouts("rejected", undefined, "100", tx)).rows.map((row) => row.emailId)).toContain(id);
    });
  });
});

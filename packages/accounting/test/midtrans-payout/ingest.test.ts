import { createHash, randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { midtransPayoutCoverage, midtransPayoutEmails, midtransPayoutRejections } from "@ammari/db/schema";
import { insertStaffUser } from "@ammari/db/test-fixtures";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { ingestMidtransPayoutEmail, MidtransPayoutVerifyTimeoutError, type IngestMidtransPayoutResult } from "../../src/midtrans-payout/ingest";
import { MidtransPayoutTemporaryError } from "../../src/midtrans-payout/verify";
import type { Database } from "../../src/ledger-write";
import {
  buildPayoutMime,
  DEFAULT_SUMMARY,
  FAKE_FULL_ACCOUNT_NUMBER,
  generateTestKey,
  keyName,
  MIDTRANS_SIGNING_DOMAIN,
  signMessage,
  stubResolver,
  wrapAsAttachment,
  type MimeOptions,
  type Row,
  type TestKey,
} from "./fixtures";

// §3.3 steps 5–6, §5.2, §5.4 and §7 of docs/plans/midtrans-payout-email.md: verify → parse → coverage → store,
// against the real 0071 constraints on `ammari_test`, each test in one rolled-back transaction. Payout ids are
// random per test so nothing depends on other suites' rows (P784240377's seeded coverage is used on purpose).

const NOW = new Date("2026-12-04T03:00:00Z");

let key: TestKey;
beforeAll(() => {
  key = generateTestKey();
});

function freshPayoutId(): string {
  return `P${randomInt(100_000_000, 999_999_999)}${randomInt(100, 999)}`;
}

function goodResolver() {
  return stubResolver({ [keyName()]: key });
}

async function payoutEmail(options: MimeOptions = {}): Promise<Buffer> {
  return Buffer.from(await signMessage(buildPayoutMime(options), key));
}

/** Signed with t= 20 Nov and x= 27 Nov 2026: past its expiry at NOW, valid as of its t= (§4.3). */
async function expiredPayoutEmail(options: MimeOptions = {}): Promise<Buffer> {
  return Buffer.from(
    await signMessage(buildPayoutMime(options), key, { signTime: new Date("2026-11-19T21:12:00Z"), expires: new Date("2026-11-26T21:12:00Z") }),
  );
}

async function ingest(tx: TestTx, raw: Buffer, extra: { resolver?: ReturnType<typeof stubResolver>; uploadedBy?: string } = {}): Promise<IngestMidtransPayoutResult> {
  return ingestMidtransPayoutEmail(tx as Database, {
    raw,
    route: extra.uploadedBy ? "upload" : "email_worker",
    uploadedByStaffUserId: extra.uploadedBy ?? null,
    resolver: extra.resolver ?? goodResolver(),
    now: NOW,
  });
}

async function rowById(tx: TestTx, id: string) {
  const [row] = await tx.select().from(midtransPayoutEmails).where(eq(midtransPayoutEmails.id, id));
  if (!row) throw new Error(`no midtrans_payout_emails row ${id}`);
  return row;
}

async function rowsForPayout(tx: TestTx, payoutId: string) {
  return tx.select().from(midtransPayoutEmails).where(eq(midtransPayoutEmails.payoutId, payoutId));
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("ingestMidtransPayoutEmail: new emails", () => {
  test("an authenticated, parsed email is stored pending with its fields in sen", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      const raw = await payoutEmail({ payoutId });
      const result = await ingest(tx, raw);
      expect(result).toMatchObject({ status: "pending", payoutId });
      if (result.status !== "pending") return;
      const row = await rowById(tx, result.id);
      expect(row).toMatchObject({
        ingestRoute: "email_worker",
        status: "pending",
        rawSha256: sha256(raw),
        emailDate: new Date("2026-11-19T21:12:00Z"),
        messageId: "<fake-0001@reporting.mp.midtrans.com>",
        dkimDomain: MIDTRANS_SIGNING_DOMAIN,
        payoutId,
        grossSen: 23_900_000,
        mdrSen: 444_000,
        transactionFeeSen: 0,
        refundSen: 0,
        transferFeeSen: 0,
        netSen: 23_456_000,
        destBankName: "BCA",
        destAccountName: "Toko Contoh Sejahtera",
        destBranch: null,
        destAccountLast4: "5678",
        rejectReason: null,
        parseProblems: null,
      });
      expect(row.rawMime?.equals(raw)).toBe(true);
      expect(row.authDetails).toEqual({ dkim: [{ message: "top", domain: MIDTRANS_SIGNING_DOMAIN, selector: "fake2026", result: "pass" }], arc: "none", wrapped: false });
    });
  });

  test("a parse failure is needs_review with codes only, and keeps a clean payout id", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      const result = await ingest(tx, await payoutEmail({ payoutId, summary: DEFAULT_SUMMARY.slice(0, 5) }));
      expect(result).toMatchObject({ status: "needs_review", payoutId });
      const row = await rowById(tx, result.status === "needs_review" ? result.id : "");
      expect(row).toMatchObject({ status: "needs_review", reviewReason: "parse_failed", parseProblems: ["missing:net"], payoutId, grossSen: null });
    });
  });

  test("a rejected email is stored rejected with its reason, never parsed", async () => {
    await withRollback(async (tx) => {
      const raw = Buffer.from(buildPayoutMime());
      const result = await ingest(tx, raw);
      expect(result).toMatchObject({ status: "rejected", reason: "dkim_missing" });
      const row = await rowById(tx, result.status === "rejected" ? result.id : "");
      expect(row).toMatchObject({ status: "rejected", rejectReason: "dkim_missing", payoutId: null, grossSen: null, emailDate: null, rawSha256: sha256(raw) });
      // No acceptable Midtrans signature: the bytes are junk and are never kept (stored as already purged).
      expect(row.rawMime).toBeNull();
      expect(row.rawPurgedAt).toEqual(NOW);
    });
  });

  test("a failed Midtrans-domain signature (e.g. a rotated key) keeps its bytes for diagnosis", async () => {
    await withRollback(async (tx) => {
      const raw = await payoutEmail({ payoutId: freshPayoutId() });
      const result = await ingest(tx, raw, { resolver: stubResolver({ [keyName()]: generateTestKey() }) });
      expect(result).toMatchObject({ status: "rejected", reason: "dkim_fail" });
      const row = await rowById(tx, result.status === "rejected" ? result.id : "");
      expect(row.rawMime?.equals(raw)).toBe(true);
      expect(row.rawPurgedAt).toBeNull();
    });
  });

  test("a rejection after a valid Midtrans signature keeps its bytes (from_mismatch)", async () => {
    await withRollback(async (tx) => {
      const raw = await payoutEmail({ from: "Midtrans <someone@midtrans.com>" });
      const result = await ingest(tx, raw);
      expect(result).toMatchObject({ status: "rejected", reason: "from_mismatch" });
      const row = await rowById(tx, result.status === "rejected" ? result.id : "");
      expect(row.rawMime?.equals(raw)).toBe(true);
      expect(row.rawPurgedAt).toBeNull();
    });
  });

  test("a forward-as-attachment stores the attached original (its bytes and hash)", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      const inner = await payoutEmail({ payoutId });
      const result = await ingest(tx, Buffer.from(wrapAsAttachment(inner.toString("binary"))));
      expect(result).toMatchObject({ status: "pending", payoutId });
      const row = await rowById(tx, result.status === "pending" ? result.id : "");
      expect(row.rawSha256).toBe(sha256(inner));
      expect(row.rawMime?.equals(inner)).toBe(true);
      expect(row.authDetails).toMatchObject({ wrapped: true });
    });
  });

  test("the upload route records the uploader", async () => {
    await withRollback(async (tx) => {
      const staff = await insertStaffUser(tx);
      const result = await ingest(tx, await payoutEmail({ payoutId: freshPayoutId() }), { uploadedBy: staff.id });
      const row = await rowById(tx, result.status === "pending" ? result.id : "");
      expect(row).toMatchObject({ ingestRoute: "upload", uploadedByStaffUserId: staff.id });
    });
  });

  test("route and uploader must agree", async () => {
    const raw = await payoutEmail();
    await expect(ingestMidtransPayoutEmail({} as Database, { raw, route: "upload", now: NOW })).rejects.toThrow(/requires an uploader/);
  });
});

describe("ingestMidtransPayoutEmail: the real layout (live test 6 Dec 2026) never stores the full account number", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("empty Branch Name + full account number: pending, branch NULL, last 4 only, the number in no stored field or log line", async () => {
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg) ?? String(arg))).join(" "));
      });
    }
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      const raw = await payoutEmail({ payoutId });
      expect(raw.toString("utf8")).toContain(FAKE_FULL_ACCOUNT_NUMBER); // the fixture really carries it
      const result = await ingest(tx, raw);
      expect(result).toMatchObject({ status: "pending", payoutId });
      expect(JSON.stringify(result)).not.toContain(FAKE_FULL_ACCOUNT_NUMBER);
      const row = await rowById(tx, result.status === "pending" ? result.id : "");
      expect(row).toMatchObject({ destBranch: null, destAccountLast4: "5678", parseProblems: null, reviewReason: null });
      // Every stored column but the raw email itself (kept as-is under its retention and permission rules).
      const { rawMime, ...stored } = row;
      expect(rawMime).not.toBeNull();
      const serialized = JSON.stringify(stored);
      expect(serialized).not.toContain(FAKE_FULL_ACCOUNT_NUMBER);
      expect(serialized).not.toContain(FAKE_FULL_ACCOUNT_NUMBER.slice(0, -4));
    });
    for (const line of logged) expect(line).not.toContain(FAKE_FULL_ACCOUNT_NUMBER);
  });
});

describe("ingestMidtransPayoutEmail: covered payout ids → manual", () => {
  test("a payout id with a coverage row is stored manual straight away", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      await tx.insert(midtransPayoutCoverage).values({ payoutId, note: "Dicatat manual (test)" });
      const result = await ingest(tx, await payoutEmail({ payoutId }));
      expect(result).toMatchObject({ status: "manual", payoutId });
      const row = await rowById(tx, result.status === "manual" ? result.id : "");
      expect(row).toMatchObject({ status: "manual", grossSen: 23_900_000 });
    });
  });

  test("P784240377 (seeded by migration 0071) is manual, never pending", async () => {
    await withRollback(async (tx) => {
      expect(await ingest(tx, await payoutEmail({ payoutId: "P784240377" }))).toMatchObject({ status: "manual", payoutId: "P784240377" });
    });
  });

  test("covered with a parse failure: manual, problems kept", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      await tx.insert(midtransPayoutCoverage).values({ payoutId, note: "Dicatat manual (test)" });
      const result = await ingest(tx, await payoutEmail({ payoutId, summary: [...DEFAULT_SUMMARY, ["Bonus", "Rp 1,00"] as Row] }));
      expect(result).toMatchObject({ status: "manual", payoutId });
      const row = await rowById(tx, result.status === "manual" ? result.id : "");
      expect(row).toMatchObject({ status: "manual", reviewReason: "parse_failed", parseProblems: ["extra_summary_row"] });
    });
  });
});

describe("ingestMidtransPayoutEmail: identical email (duplicate) vs different email, same payout id (conflict)", () => {
  test("the identical email again: duplicate same_email, no new row", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      const raw = await payoutEmail({ payoutId });
      const first = await ingest(tx, raw);
      const second = await ingest(tx, raw);
      expect(second).toEqual({ status: "duplicate", id: null, reason: "same_email", existingId: first.status === "pending" ? first.id : "", existingStatus: "pending", existingRejectReason: null, payoutId });
      expect(await rowsForPayout(tx, payoutId)).toHaveLength(1);
    });
  });

  test("the same original again inside a new forward-as-attachment: same_email (hash of the original)", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      const inner = (await payoutEmail({ payoutId })).toString("binary");
      await ingest(tx, Buffer.from(inner));
      const again = await ingest(tx, Buffer.from(wrapAsAttachment(inner)));
      expect(again).toMatchObject({ status: "duplicate", reason: "same_email", id: null });
      expect(await rowsForPayout(tx, payoutId)).toHaveLength(1);
    });
  });

  test("the identical rejected email again: same_email, no new row", async () => {
    await withRollback(async (tx) => {
      const raw = Buffer.from(buildPayoutMime({ payoutId: freshPayoutId() }));
      const first = await ingest(tx, raw);
      // The earlier verdict is reported with it, so a re-send of a rejected email never reads as success.
      expect(await ingest(tx, raw)).toMatchObject({ status: "duplicate", reason: "same_email", id: null, existingId: first.status === "rejected" ? first.id : "", existingStatus: "rejected" });
      expect(await tx.select().from(midtransPayoutEmails).where(eq(midtransPayoutEmails.rawSha256, sha256(raw)))).toHaveLength(1);
    });
  });

  test("a different email for the same payout with the same values: stored duplicate (payout_duplicate), live row untouched", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      const first = await ingest(tx, await payoutEmail({ payoutId }));
      // e.g. the Gmail filter's forward (an added Received header) after an upload of the same message
      const other = Buffer.concat([Buffer.from("Received: from mx.example.test; Fri, 20 Nov 2026 05:00:00 +0700\r\n"), await payoutEmail({ payoutId })]);
      const second = await ingest(tx, other);
      expect(second).toMatchObject({ status: "duplicate", reason: "payout_duplicate", existingId: first.status === "pending" ? first.id : "", payoutId });
      const rows = await rowsForPayout(tx, payoutId);
      expect(rows.map((row) => [row.status, row.rejectReason]).sort()).toEqual([
        ["duplicate", "payout_duplicate"],
        ["pending", null],
      ]);
      const duplicate = rows.find((row) => row.status === "duplicate")!;
      expect(duplicate.id).toBe(second.status === "duplicate" ? second.id : "");
      expect(duplicate.rawSha256).toBe(sha256(other));
    });
  });

  test("a different email for the same payout with different values: stored duplicate (payout_conflict)", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      await ingest(tx, await payoutEmail({ payoutId }));
      const summary = DEFAULT_SUMMARY.map(([label, value]): Row => [label, label === "Net (Rounded) Payout Amount" ? "Rp 234.561,00" : value]);
      const result = await ingest(tx, await payoutEmail({ payoutId, summary }));
      expect(result).toMatchObject({ status: "duplicate", reason: "payout_conflict", payoutId });
      const row = await rowById(tx, result.status === "duplicate" && result.id ? result.id : "");
      expect(row).toMatchObject({ status: "duplicate", rejectReason: "payout_conflict", netSen: 23_456_100 });
      expect((await rowsForPayout(tx, payoutId)).filter((r) => r.status === "pending")).toHaveLength(1);
    });
  });

  test("a different email whose destination differs is a conflict too", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      await ingest(tx, await payoutEmail({ payoutId }));
      const destination: Row[] = [
        ["Account Number", "******9999"],
        ["Account Name", "Toko Contoh Sejahtera"],
        ["Bank Name", "BCA"],
        ["Branch", "KCP Contoh Raya"],
      ];
      expect(await ingest(tx, await payoutEmail({ payoutId, destination }))).toMatchObject({ status: "duplicate", reason: "payout_conflict" });
    });
  });

  test("a later parsed copy of a payout whose live row failed to parse is a conflict", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      expect(await ingest(tx, await payoutEmail({ payoutId, summary: DEFAULT_SUMMARY.slice(1) }))).toMatchObject({ status: "needs_review" });
      expect(await ingest(tx, await payoutEmail({ payoutId }))).toMatchObject({ status: "duplicate", reason: "payout_conflict" });
    });
  });

  test("a later email for a covered payout whose email is already in: duplicate, still one live row", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      await tx.insert(midtransPayoutCoverage).values({ payoutId, note: "Dicatat manual (test)" });
      await ingest(tx, await payoutEmail({ payoutId }));
      const other = Buffer.concat([Buffer.from("Received: from mx.example.test; Fri, 20 Nov 2026 05:00:00 +0700\r\n"), await payoutEmail({ payoutId })]);
      expect(await ingest(tx, other)).toMatchObject({ status: "duplicate", reason: "payout_duplicate" });
      expect((await rowsForPayout(tx, payoutId)).map((row) => row.status).sort()).toEqual(["duplicate", "manual"]);
    });
  });
});

describe("ingestMidtransPayoutEmail: a payout id the owner rejected (0074) → duplicate owner_rejected", () => {
  const received = "Received: from mx.example.test; Fri, 20 Nov 2026 05:00:00 +0700\r\n";

  test("every copy, parsed, unparsed or expired, is stored duplicate owner_rejected and none is live", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      await tx.insert(midtransPayoutRejections).values({ payoutId, reason: "Bukan payout kita" });
      const fresh = await ingest(tx, await payoutEmail({ payoutId }));
      expect(fresh).toMatchObject({ status: "duplicate", reason: "owner_rejected", existingId: null, payoutId });
      expect(await ingest(tx, Buffer.concat([Buffer.from(received), await expiredPayoutEmail({ payoutId })]))).toMatchObject({ status: "duplicate", reason: "owner_rejected" });
      expect(await ingest(tx, await payoutEmail({ payoutId, summary: DEFAULT_SUMMARY.slice(1) }))).toMatchObject({ status: "duplicate", reason: "owner_rejected" });
      const rows = await rowsForPayout(tx, payoutId);
      expect(rows.map((row) => [row.status, row.rejectReason])).toEqual(Array.from({ length: 3 }, () => ["duplicate", "owner_rejected"]));
      // The same bytes again are still answered same_email, with no new row.
      expect(await ingest(tx, await rowById(tx, fresh.status === "duplicate" && fresh.id ? fresh.id : "").then((row) => row.rawMime!))).toMatchObject({ status: "duplicate", reason: "same_email" });
    });
  });

  test("the rejection wins over coverage: still owner_rejected", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      await tx.insert(midtransPayoutCoverage).values({ payoutId, note: "Dicatat manual (test)" });
      await tx.insert(midtransPayoutRejections).values({ payoutId, reason: "Bukan payout kita" });
      expect(await ingest(tx, await payoutEmail({ payoutId }))).toMatchObject({ status: "duplicate", reason: "owner_rejected" });
    });
  });
});

describe("ingestMidtransPayoutEmail: temporary verification failures are retryable, never stored", () => {
  test.each([["ESERVFAIL"], ["ETIMEOUT"]])("%s on the DKIM key: throws, stores nothing; the same bytes ingest later", async (code) => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      const raw = await payoutEmail({ payoutId });
      const failing = stubResolver({ [keyName()]: key }, { [keyName()]: code });
      await expect(ingest(tx, raw, { resolver: failing })).rejects.toBeInstanceOf(MidtransPayoutTemporaryError);
      expect(await tx.select().from(midtransPayoutEmails).where(eq(midtransPayoutEmails.rawSha256, sha256(raw)))).toHaveLength(0);

      expect(await ingest(tx, raw)).toMatchObject({ status: "pending", payoutId });
    });
  });

  test("verification past verifyTimeoutMs throws MidtransPayoutVerifyTimeoutError and stores nothing", async () => {
    await withRollback(async (tx) => {
      const raw = await payoutEmail({ payoutId: freshPayoutId() });
      const hanging = () => new Promise<string[][]>(() => {});
      await expect(
        ingestMidtransPayoutEmail(tx as Database, { raw, route: "email_worker", resolver: hanging, now: NOW, verifyTimeoutMs: 50 }),
      ).rejects.toBeInstanceOf(MidtransPayoutVerifyTimeoutError);
      expect(await tx.select().from(midtransPayoutEmails).where(eq(midtransPayoutEmails.rawSha256, sha256(raw)))).toHaveLength(0);
    });
  });

  test("admit sees the verdict before anything is stored; a throw stores nothing", async () => {
    await withRollback(async (tx) => {
      const verdicts: string[] = [];
      const refuse = async (verdict: string) => {
        verdicts.push(verdict);
        throw new Error("throttled");
      };
      const good = await payoutEmail({ payoutId: freshPayoutId() });
      const junk = Buffer.from(buildPayoutMime());
      for (const raw of [good, junk]) {
        await expect(
          ingestMidtransPayoutEmail(tx as Database, { raw, route: "email_worker", resolver: goodResolver(), now: NOW, admit: refuse }),
        ).rejects.toThrow("throttled");
        expect(await tx.select().from(midtransPayoutEmails).where(eq(midtransPayoutEmails.rawSha256, sha256(raw)))).toHaveLength(0);
      }
      expect(verdicts).toEqual(["authenticated", "rejected"]);
    });
  });

  test("identical bytes already stored: duplicate without calling admit (a replay never spends the budget)", async () => {
    await withRollback(async (tx) => {
      const raw = await payoutEmail({ payoutId: freshPayoutId() });
      expect(await ingest(tx, raw)).toMatchObject({ status: "pending" });
      let admitted = 0;
      const result = await ingestMidtransPayoutEmail(tx as Database, {
        raw,
        route: "email_worker",
        resolver: goodResolver(),
        now: NOW,
        admit: async () => {
          admitted++;
        },
      });
      expect(result).toMatchObject({ status: "duplicate", reason: "same_email" });
      expect(admitted).toBe(0);
    });
  });

  test("a definitive failure (no key: NXDOMAIN) is stored rejected", async () => {
    await withRollback(async (tx) => {
      const raw = await payoutEmail({ payoutId: freshPayoutId() });
      expect(await ingest(tx, raw, { resolver: stubResolver({}) })).toMatchObject({ status: "rejected", reason: "dkim_fail" });
    });
  });
});

describe("ingestMidtransPayoutEmail: expired Midtrans signature (§4.3) → Perlu dicek, never pending", () => {
  test("expired but valid: needs_review with review_reason dkim_expired, parsed fields kept", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      const result = await ingest(tx, await expiredPayoutEmail({ payoutId }));
      expect(result).toMatchObject({ status: "needs_review", reason: "dkim_expired", payoutId });
      const row = await rowById(tx, result.status === "needs_review" ? result.id : "");
      expect(row).toMatchObject({
        status: "needs_review",
        reviewReason: "dkim_expired",
        dkimExpired: true,
        parseProblems: null,
        payoutId,
        grossSen: 23_900_000,
        dkimDomain: MIDTRANS_SIGNING_DOMAIN,
      });
    });
  });

  test("a fresh signature is stored pending with dkim_expired = false, as before", async () => {
    await withRollback(async (tx) => {
      const result = await ingest(tx, await payoutEmail({ payoutId: freshPayoutId() }));
      expect(result).toMatchObject({ status: "pending" });
      expect(await rowById(tx, result.status === "pending" ? result.id : "")).toMatchObject({ dkimExpired: false, reviewReason: null });
    });
  });

  test("expired and covered (P784240377): manual, sudah dicatat manual", async () => {
    await withRollback(async (tx) => {
      const result = await ingest(tx, await expiredPayoutEmail({ payoutId: "P784240377" }));
      expect(result).toMatchObject({ status: "manual", payoutId: "P784240377" });
      expect(await rowById(tx, result.status === "manual" ? result.id : "")).toMatchObject({ dkimExpired: true, reviewReason: null });
    });
  });

  test("expired with a parse failure: needs_review parse_failed, still flagged dkim_expired", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      const result = await ingest(tx, await expiredPayoutEmail({ payoutId, summary: DEFAULT_SUMMARY.slice(0, 5) }));
      expect(result).toMatchObject({ status: "needs_review", reason: "parse_failed", payoutId });
      expect(await rowById(tx, result.status === "needs_review" ? result.id : "")).toMatchObject({ reviewReason: "parse_failed", dkimExpired: true });
    });
  });

  test("a fresh email after an expired one for the same payout is a duplicate; the expired row stays for review", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      const first = await ingest(tx, await expiredPayoutEmail({ payoutId }));
      expect(first).toMatchObject({ status: "needs_review", reason: "dkim_expired" });
      const second = await ingest(tx, await payoutEmail({ payoutId }));
      expect(second).toMatchObject({ status: "duplicate", reason: "payout_duplicate", payoutId });
      expect(await rowById(tx, first.status === "needs_review" ? first.id : "")).toMatchObject({ status: "needs_review", dkimExpired: true });
    });
  });

  test("the database refuses an expired-signature row in pending (0072)", async () => {
    await withRollback(async (tx) => {
      const result = await ingest(tx, await expiredPayoutEmail({ payoutId: freshPayoutId() }));
      const id = result.status === "needs_review" ? result.id : "";
      const error = await tx
        .transaction(async (sp) => sp.update(midtransPayoutEmails).set({ status: "pending", reviewReason: null }).where(eq(midtransPayoutEmails.id, id)))
        .then(() => null, (caught: unknown) => caught);
      expect(String((error as { cause?: { constraint_name?: string } } | null)?.cause?.constraint_name)).toBe("midtrans_payout_emails_dkim_expired_check");
    });
  });
});

import { randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { midtransPayoutCoverage, midtransPayoutEmails, midtransPayoutRejections } from "@ammari/db/schema";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { ingestMidtransPayoutEmail } from "../../src/midtrans-payout/ingest";
import { MidtransPayoutReparseError, parseStoredMidtransPayoutEmail, reparseMidtransPayoutEmail, type MidtransPayoutReparseOutcome } from "../../src/midtrans-payout/reparse";
import type { Database } from "../../src/ledger-write";
import { buildPayoutMime, DEFAULT_SUMMARY, FAKE_FULL_ACCOUNT_NUMBER, generateTestKey, keyName, signMessage, stubResolver, wrapAsAttachment, type MimeOptions, type TestKey } from "./fixtures";

// "Baca ulang email" (live test 6 Dec 2026): a stored email that the old parser refused (empty Branch Name, full
// account number) is parsed again from its stored raw_mime, without DNS, under the per-payout lock. It follows
// ingest's choice, never posts a covered or rejected payout, and never stores the full account number.

const NOW = new Date("2026-12-04T03:00:00Z");
/** What the parser before the fix stored for the real email. */
const OLD_PROBLEMS = ["missing:branch", "unmasked_account_number"];
const UNPARSED = {
  grossSen: null,
  mdrSen: null,
  transactionFeeSen: null,
  refundSen: null,
  transferFeeSen: null,
  netSen: null,
  destBankName: null,
  destAccountName: null,
  destBranch: null,
  destAccountLast4: null,
} as const;

let key: TestKey;
beforeAll(() => {
  key = generateTestKey();
});
afterEach(() => {
  vi.restoreAllMocks();
});

function freshPayoutId(): string {
  return `P${randomInt(100_000_000, 999_999_999)}${randomInt(100, 999)}`;
}

async function signed(options: MimeOptions = {}, expired = false): Promise<Buffer> {
  const mime = buildPayoutMime(options);
  return Buffer.from(
    expired
      ? await signMessage(mime, key, { signTime: new Date("2026-11-19T21:12:00Z"), expires: new Date("2026-11-26T21:12:00Z") })
      : await signMessage(mime, key),
  );
}

async function ingest(tx: TestTx, raw: Buffer) {
  return ingestMidtransPayoutEmail(tx as Database, { raw, route: "email_worker", resolver: stubResolver({ [keyName()]: key }), now: NOW });
}

async function rowById(tx: TestTx, id: string) {
  const [row] = await tx.select().from(midtransPayoutEmails).where(eq(midtransPayoutEmails.id, id));
  if (!row) throw new Error(`no row ${id}`);
  return row;
}

/** Ingests `raw`, then rewinds the row to what the parser before the fix stored: needs_review (or manual when
 * covered) / parse_failed with the old codes and nothing parsed. */
async function storedBeforeTheFix(tx: TestTx, raw: Buffer): Promise<{ id: string; payoutId: string }> {
  const result = await ingest(tx, raw);
  if (result.status !== "pending" && result.status !== "manual" && result.status !== "needs_review") throw new Error(`unexpected ${result.status}`);
  const status = result.status === "manual" ? "manual" : "needs_review";
  await tx.update(midtransPayoutEmails).set({ ...UNPARSED, status, reviewReason: "parse_failed", parseProblems: OLD_PROBLEMS }).where(eq(midtransPayoutEmails.id, result.id));
  return { id: result.id, payoutId: result.payoutId! };
}

async function reparse(tx: TestTx, id: string, onReparsed?: (outcome: MidtransPayoutReparseOutcome) => void) {
  return reparseMidtransPayoutEmail(tx as Database, id, { onReparsed: async (_tx, outcome) => onReparsed?.(outcome) });
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof MidtransPayoutReparseError) return error.code;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("parseStoredMidtransPayoutEmail", () => {
  test("parses the stored message's bodies (no DNS): the real layout is ok, last 4 only", async () => {
    const result = await parseStoredMidtransPayoutEmail(Buffer.from(buildPayoutMime()));
    expect(result.ok && [result.fields.destBranch, result.fields.destAccountLast4]).toEqual([null, "5678"]);
    expect(JSON.stringify(result)).not.toContain(FAKE_FULL_ACCOUNT_NUMBER);
  });
});

describe("reparseMidtransPayoutEmail", () => {
  test("needs_review/parse_failed from the old parser → pending with the parsed numbers; the full number stored nowhere", async () => {
    await withRollback(async (tx) => {
      const { id, payoutId } = await storedBeforeTheFix(tx, await signed({ payoutId: freshPayoutId() }));
      const outcomes: MidtransPayoutReparseOutcome[] = [];
      const outcome = await reparse(tx, id, (o) => outcomes.push(o));
      expect(outcome).toEqual({
        emailId: id,
        payoutId,
        parsed: true,
        before: { status: "needs_review", reviewReason: "parse_failed", parseProblems: OLD_PROBLEMS },
        after: { status: "pending", reviewReason: null, parseProblems: null },
      });
      expect(outcomes).toEqual([outcome]);
      const row = await rowById(tx, id);
      expect(row).toMatchObject({ status: "pending", reviewReason: null, parseProblems: null, grossSen: 23_900_000, netSen: 23_456_000, destBranch: null, destAccountLast4: "5678" });
      const { rawMime, ...stored } = row;
      expect(rawMime).not.toBeNull();
      expect(JSON.stringify(stored)).not.toContain(FAKE_FULL_ACCOUNT_NUMBER);
      expect(JSON.stringify(outcome)).not.toContain(FAKE_FULL_ACCOUNT_NUMBER);
    });
  });

  test("P784240377-like: a covered (manual) row stays manual, gets its numbers, never posts", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      await tx.insert(midtransPayoutCoverage).values({ payoutId, note: "Dicatat manual (test)" });
      const { id } = await storedBeforeTheFix(tx, await signed({ payoutId }));
      expect(await rowById(tx, id)).toMatchObject({ status: "manual", reviewReason: "parse_failed" });
      const outcome = await reparse(tx, id);
      expect(outcome.after).toEqual({ status: "manual", reviewReason: null, parseProblems: null });
      expect(await rowById(tx, id)).toMatchObject({ status: "manual", grossSen: 23_900_000, mdrSen: 444_000, netSen: 23_456_000, destAccountLast4: "5678" });
    });
  });

  test("P784240377 itself (coverage seeded by 0071): manual, never pending", async () => {
    await withRollback(async (tx) => {
      const { id } = await storedBeforeTheFix(tx, await signed({ payoutId: "P784240377" }));
      expect((await reparse(tx, id)).after.status).toBe("manual");
    });
  });

  test("a needs_review row whose payout got covered meanwhile goes to manual, not pending", async () => {
    await withRollback(async (tx) => {
      const { id, payoutId } = await storedBeforeTheFix(tx, await signed({ payoutId: freshPayoutId() }));
      await tx.insert(midtransPayoutCoverage).values({ payoutId, note: "Dicatat manual (test)" });
      expect((await reparse(tx, id)).after.status).toBe("manual");
    });
  });

  test("a payout id the owner rejected is refused, nothing changes", async () => {
    await withRollback(async (tx) => {
      const { id, payoutId } = await storedBeforeTheFix(tx, await signed({ payoutId: freshPayoutId() }));
      await tx.insert(midtransPayoutRejections).values({ payoutId, reason: "Ditolak (test)" });
      expect(await refusal(() => reparse(tx, id))).toBe("owner_rejected");
      expect(await rowById(tx, id)).toMatchObject({ status: "needs_review", parseProblems: OLD_PROBLEMS, grossSen: null });
    });
  });

  test("an expired signature stays needs_review (dkim_expired) once parsed: never pending", async () => {
    await withRollback(async (tx) => {
      const { id } = await storedBeforeTheFix(tx, await signed({ payoutId: freshPayoutId() }, true));
      expect(await rowById(tx, id)).toMatchObject({ dkimExpired: true });
      expect((await reparse(tx, id)).after).toEqual({ status: "needs_review", reviewReason: "dkim_expired", parseProblems: null });
      expect(await rowById(tx, id)).toMatchObject({ status: "needs_review", reviewReason: "dkim_expired", grossSen: 23_900_000 });
    });
  });

  test("still failing: stays needs_review with the current codes", async () => {
    await withRollback(async (tx) => {
      const { id } = await storedBeforeTheFix(tx, await signed({ payoutId: freshPayoutId(), summary: DEFAULT_SUMMARY.slice(0, 5) }));
      expect((await reparse(tx, id)).after).toEqual({ status: "needs_review", reviewReason: "parse_failed", parseProblems: ["missing:net"] });
    });
  });

  test("a parsed row is never wiped by a parse that now fails (parser regression): refused, values kept", async () => {
    await withRollback(async (tx) => {
      const payoutId = freshPayoutId();
      await tx.insert(midtransPayoutCoverage).values({ payoutId, note: "Dicatat manual (test)" });
      const result = await ingest(tx, await signed({ payoutId, summary: DEFAULT_SUMMARY.slice(0, 5) }));
      const id = result.status === "manual" ? result.id : "";
      // As if an earlier parser had read it: parsed values, no problems.
      await tx
        .update(midtransPayoutEmails)
        .set({ reviewReason: null, parseProblems: null, grossSen: 1, mdrSen: 0, transactionFeeSen: 0, refundSen: 0, transferFeeSen: 0, netSen: 1, destBankName: "BCA", destAccountName: "Toko", destAccountLast4: "5678" })
        .where(eq(midtransPayoutEmails.id, id));
      expect(await refusal(() => reparse(tx, id))).toBe("would_lose_parse");
      expect(await rowById(tx, id)).toMatchObject({ status: "manual", grossSen: 1, parseProblems: null });
    });
  });

  test("a forward-as-attachment row re-parses its stored original", async () => {
    await withRollback(async (tx) => {
      const inner = (await signed({ payoutId: freshPayoutId() })).toString("utf8");
      const { id } = await storedBeforeTheFix(tx, Buffer.from(wrapAsAttachment(inner)));
      expect((await reparse(tx, id)).after.status).toBe("pending");
    });
  });

  test("refused: a parsed status (pending), a payout id that would change, an unknown row", async () => {
    await withRollback(async (tx) => {
      const pending = await ingest(tx, await signed({ payoutId: freshPayoutId() }));
      expect(await refusal(() => reparse(tx, pending.status === "pending" ? pending.id : ""))).toBe("not_reparsable");

      const { id } = await storedBeforeTheFix(tx, await signed({ payoutId: freshPayoutId() }));
      const other = freshPayoutId();
      await tx.update(midtransPayoutEmails).set({ payoutId: other }).where(eq(midtransPayoutEmails.id, id));
      expect(await refusal(() => reparse(tx, id))).toBe("payout_id_changed");
      expect(await rowById(tx, id)).toMatchObject({ status: "needs_review", payoutId: other, grossSen: null });

      expect(await refusal(() => reparse(tx, "00000000-0000-4000-8000-000000000000"))).toBe("not_found");
    });
  });

  test("no log line carries the full account number", async () => {
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg) ?? String(arg))).join(" "));
      });
    }
    await withRollback(async (tx) => {
      const { id } = await storedBeforeTheFix(tx, await signed({ payoutId: freshPayoutId() }));
      await reparse(tx, id);
    });
    for (const line of logged) expect(line).not.toContain(FAKE_FULL_ACCOUNT_NUMBER);
  });
});

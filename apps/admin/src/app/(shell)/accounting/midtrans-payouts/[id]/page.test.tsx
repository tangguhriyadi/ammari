import { randomInt } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { Database } from "@ammari/accounting/ledger-write";
import { ingestMidtransPayoutEmail } from "@ammari/accounting/midtrans-payout/ingest";
import { auditLog, midtransPayoutCoverage, midtransPayoutEmails } from "@ammari/db/schema";
import { insertStaffUser } from "@ammari/db/test-fixtures";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import {
  buildPayoutMime,
  FAKE_FULL_ACCOUNT_NUMBER,
  generateTestKey,
  keyName,
  signMessage,
  stubResolver,
  type TestKey,
} from "../../../../../../../../packages/accounting/test/midtrans-payout/fixtures";

// "Baca ulang email" end to end on `ammari_test` (live test 6 Dec 2026): the real layout (empty Branch Name, full
// account number) stored by the parser before the fix is read again through the staff write, and the full account
// number appears in no stored field, audit row, log line, detail data or rendered page. Only its last 4 digits do.

const state = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/auth/require-permission", () => ({
  requirePermission: vi.fn(async () => ({ staffUser: { id: "staff-1", name: "Uji" }, permissionKeys: ["accounting.view"] })),
}));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("notFound");
  }),
}));
// The page reads through defaultDb; inside the rolled-back test transaction it must read through that transaction.
vi.mock("@/lib/accounting/midtrans-payout-queries", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/accounting/midtrans-payout-queries")>();
  return { ...original, getMidtransPayoutDetail: (id: string) => original.getMidtransPayoutDetail(id, state.tx as Database) };
});

const { default: MidtransPayoutDetailPage } = await import("./page");
const { getMidtransPayoutDetail } = await import("@/lib/accounting/midtrans-payout-queries");
const { reparseMidtransPayoutEmailForStaff } = await import("@/lib/accounting/midtrans-payout-review");

const NOW = new Date("2026-12-04T03:00:00Z");
let key: TestKey;
beforeAll(() => {
  key = generateTestKey();
});
afterEach(() => {
  vi.restoreAllMocks();
  state.tx = null;
});

const freshPayoutId = () => `P${randomInt(100_000_000, 999_999_999)}${randomInt(100, 999)}`;

/** Ingests the real-layout email, then rewinds the row to what the parser before the fix stored. */
async function storedBeforeTheFix(tx: TestTx, payoutId: string): Promise<string> {
  const raw = Buffer.from(await signMessage(buildPayoutMime({ payoutId }), key));
  expect(raw.toString("utf8")).toContain(FAKE_FULL_ACCOUNT_NUMBER);
  const result = await ingestMidtransPayoutEmail(tx as unknown as Database, { raw, route: "email_worker", resolver: stubResolver({ [keyName()]: key }), now: NOW });
  if (result.status !== "manual" && result.status !== "pending") throw new Error(`unexpected ${result.status}`);
  await tx
    .update(midtransPayoutEmails)
    .set({
      status: result.status === "manual" ? "manual" : "needs_review",
      reviewReason: "parse_failed",
      parseProblems: ["missing:branch", "unmasked_account_number"],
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
    })
    .where(eq(midtransPayoutEmails.id, result.id));
  return result.id;
}

function captureLogs(): string[] {
  const logged: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((arg) => (typeof arg === "string" ? arg : (JSON.stringify(arg) ?? String(arg)))).join(" "));
    });
  }
  return logged;
}

async function renderPage(id: string): Promise<string> {
  return renderToStaticMarkup(await MidtransPayoutDetailPage({ params: Promise.resolve({ id }) }));
}

describe("Baca ulang email: a covered payout (as P784240377) with the real layout", () => {
  test("shows its parsed numbers after the re-parse, stays manual, and the full account number is nowhere", async () => {
    const logged = captureLogs();
    await withRollback(async (tx) => {
      state.tx = tx;
      const staff = await insertStaffUser(tx);
      const payoutId = freshPayoutId();
      await tx.insert(midtransPayoutCoverage).values({ payoutId, note: "Dicatat manual (test)" });
      const id = await storedBeforeTheFix(tx, payoutId);

      const before = await renderPage(id);
      expect(before).toContain("Isi email tidak bisa dibaca");
      expect(before).not.toContain("Angka di email");

      const outcome = await reparseMidtransPayoutEmailForStaff({ emailId: id }, staff.id, tx as unknown as Database);
      expect(outcome.after).toEqual({ status: "manual", reviewReason: null, parseProblems: null });

      const [row] = await tx.select().from(midtransPayoutEmails).where(eq(midtransPayoutEmails.id, id));
      expect(row).toMatchObject({ status: "manual", grossSen: 23_900_000, netSen: 23_456_000, destBranch: null, destAccountLast4: "5678" });
      const { rawMime, ...stored } = row!;
      expect(rawMime).not.toBeNull(); // the raw email stays as-is, under its own retention and permission
      expect(JSON.stringify(stored)).not.toContain(FAKE_FULL_ACCOUNT_NUMBER);

      const audits = await tx.select().from(auditLog).where(and(eq(auditLog.entityType, "midtrans_payout"), eq(auditLog.action, "reparse_email"), eq(auditLog.entityId, payoutId)));
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ actorStaffUserId: staff.id, after: { status: "manual", parsed: true, emailId: id } });
      expect(JSON.stringify(audits)).not.toContain(FAKE_FULL_ACCOUNT_NUMBER);

      const detail = await getMidtransPayoutDetail(id);
      expect(detail?.destination).toMatchObject({ branch: null, last4: "5678" });
      expect(detail?.actions.canReparse).toBe(true);
      expect(JSON.stringify(detail)).not.toContain(FAKE_FULL_ACCOUNT_NUMBER);

      const html = await renderPage(id);
      expect(html).toContain("Angka di email");
      expect(html).toContain("Rp 239.000");
      expect(html).toContain("••••5678");
      expect(html).toContain("Kosong di email");
      expect(html).toContain("Email dibaca ulang");
      expect(html).not.toContain("Isi email tidak bisa dibaca");
      expect(html).not.toContain(FAKE_FULL_ACCOUNT_NUMBER);
      expect(html).not.toContain(FAKE_FULL_ACCOUNT_NUMBER.slice(0, -4));
    });
    for (const line of logged) expect(line).not.toContain(FAKE_FULL_ACCOUNT_NUMBER);
  });

  test("a refused re-parse (rejected status) changes nothing and writes no audit row", async () => {
    await withRollback(async (tx) => {
      state.tx = tx;
      const staff = await insertStaffUser(tx);
      const id = await storedBeforeTheFix(tx, freshPayoutId());
      await tx.update(midtransPayoutEmails).set({ status: "duplicate", rejectReason: "owner_rejected" }).where(eq(midtransPayoutEmails.id, id));
      await expect(reparseMidtransPayoutEmailForStaff({ emailId: id }, staff.id, tx as unknown as Database)).rejects.toThrow(/dicek atau sudah dicatat manual/);
      const audits = await tx.select().from(auditLog).where(and(eq(auditLog.action, "reparse_email"), eq(auditLog.actorStaffUserId, staff.id)));
      expect(audits).toEqual([]);
      expect((await getMidtransPayoutDetail(id))?.actions.canReparse).toBe(false);
    });
  });
});

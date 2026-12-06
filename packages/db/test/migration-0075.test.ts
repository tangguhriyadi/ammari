import { rmSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { dropScratchDatabase, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0075 (live test 6 Dec 2026, P784240377): the real Midtrans "Payout Request" email shows "Branch Name"
// with an EMPTY value, stored as NULL. midtrans_payout_emails_parsed_check is relaxed for dest_branch only:
//   - a parsed row may hold dest_branch NULL; a set branch is still non-blank and at most 200 characters;
//   - a branch is never set on a row with nothing else parsed;
//   - every other part of 0071's rule is unchanged, and rows stored before 0075 still pass.
// test/midtrans-payouts.test.ts pins 0071's own rule (a NULL branch refused) on databases migrated only to 0071.
// One disposable database of its own; nothing touches `ammari` or `ammari_test`.

const DATABASE = "ammari_scratch_migration_0075";

type Client = ReturnType<typeof postgres>;
let client: Client;
let upTo0074: string;
let upTo0075: string;
let seq = 0;

const AUTH = { email_date: "2026-12-02T21:12:00Z", dkim_domain: "reporting.mp.midtrans.com", dkim_selector: "s1" };

function parsed(payoutId: string) {
  return {
    payout_id: payoutId,
    gross_sen: 23_900_000,
    mdr_sen: 444_000,
    transaction_fee_sen: 0,
    refund_sen: 0,
    transfer_fee_sen: 0,
    net_sen: 23_456_000,
    dest_bank_name: "BCA",
    dest_account_name: "Contoh Nama",
    dest_branch: "Bandung" as string | null,
    dest_account_last4: "1234",
  };
}

async function email(fields: Record<string, unknown>): Promise<string> {
  seq += 1;
  const row = { ingest_route: "email_worker", raw_sha256: seq.toString(16).padStart(64, "0"), raw_mime: Buffer.from("From: x\r\n\r\nbody"), ...fields };
  const [result] = await client`insert into midtrans_payout_emails ${client(row as Record<string, postgres.ParameterOrJSON<never>>)} returning id`;
  return result!.id as string;
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the statement was accepted although it had to be refused");
}

let before0075: string;

beforeAll(async () => {
  upTo0074 = migrationsUpTo(74);
  upTo0075 = migrationsUpTo(75);
  await recreateScratchDatabase(DATABASE);
  client = postgres(scratchUrl(DATABASE), { max: 4, onnotice: () => {} });
  await migrate(drizzle(client), { migrationsFolder: upTo0074 });
  // Before 0075: a NULL branch on a parsed row is refused (0071's rule); a filled one is stored.
  expect(await refusal(() => email({ status: "pending", ...AUTH, ...parsed("P500000000"), dest_branch: null }))).toMatch(/parsed_check/);
  before0075 = await email({ status: "pending", ...AUTH, ...parsed("P500000001") });
  await migrate(drizzle(client), { migrationsFolder: upTo0075 });
}, 90_000);

afterAll(async () => {
  await client?.end();
  for (const dir of [upTo0074, upTo0075]) if (dir) rmSync(dir, { recursive: true, force: true });
  await dropScratchDatabase(DATABASE);
});

describe("0075: dest_branch may be NULL on a parsed row", () => {
  test("a row stored before 0075 is kept and still valid", async () => {
    const [row] = await client`select dest_branch from midtrans_payout_emails where id = ${before0075}`;
    expect(row?.dest_branch).toBe("Bandung");
    const [validated] = await client`select convalidated from pg_constraint where conname = 'midtrans_payout_emails_parsed_check'`;
    expect(validated?.convalidated).toBe(true);
  });

  test("a parsed row with an empty branch (NULL) is stored, pending or manual", async () => {
    await email({ status: "pending", ...AUTH, ...parsed("P500000002"), dest_branch: null });
    await email({ status: "manual", ...AUTH, ...parsed("P500000003"), dest_branch: null });
    const rows = await client`select dest_branch from midtrans_payout_emails where payout_id in ('P500000002', 'P500000003')`;
    expect(rows.map((row) => row.dest_branch)).toEqual([null, null]);
  });

  test("a set branch is still non-blank and at most 200 characters", async () => {
    expect(await refusal(() => email({ status: "pending", ...AUTH, ...parsed("P500000004"), dest_branch: "   " }))).toMatch(/parsed_check/);
    expect(await refusal(() => email({ status: "pending", ...AUTH, ...parsed("P500000005"), dest_branch: "A".repeat(201) }))).toMatch(/parsed_check/);
    await email({ status: "pending", ...AUTH, ...parsed("P500000006"), dest_branch: "A".repeat(200) });
  });

  test("a branch is never set without the rest of the parsed group", async () => {
    expect(
      await refusal(() => email({ status: "needs_review", ...AUTH, payout_id: "P500000007", review_reason: "parse_failed", parse_problems: ["missing:mdr"], dest_branch: "Bandung" })),
    ).toMatch(/parsed_check/);
  });

  test("everything else in the rule is unchanged", async () => {
    const base = { status: "pending", ...AUTH };
    expect(await refusal(() => email({ ...base, ...parsed("P500000010"), dest_branch: null, refund_sen: null }))).toMatch(/parsed_check/);
    expect(await refusal(() => email({ ...base, ...parsed("P500000011"), dest_branch: null, mdr_sen: -444_000 }))).toMatch(/parsed_check/);
    expect(await refusal(() => email({ ...base, ...parsed("P500000012"), dest_branch: null, net_sen: 0 }))).toMatch(/parsed_check/);
    expect(await refusal(() => email({ ...base, ...parsed("P500000013"), dest_branch: null, dest_account_last4: "123" }))).toMatch(/parsed_check/);
    expect(await refusal(() => email({ ...base, ...parsed("P500000014"), dest_branch: null, dest_bank_name: " " }))).toMatch(/parsed_check/);
    expect(await refusal(() => email({ ...base, ...parsed("P500000015"), dest_branch: null, dest_account_name: null }))).toMatch(/parsed_check/);
    expect(await refusal(() => email({ ...base, ...parsed("P500000016"), dest_branch: null, dest_account_last4: null }))).toMatch(/parsed_check/);
    expect(
      await refusal(() => email({ status: "manual", ...AUTH, ...parsed("P500000017"), dest_branch: null, review_reason: "parse_failed", parse_problems: ["missing:mdr"] })),
    ).toMatch(/parsed_check/);
    // Nothing parsed at all is still fine (a parse failure).
    await email({ status: "needs_review", ...AUTH, payout_id: "P500000018", review_reason: "parse_failed", parse_problems: ["missing:branch"] });
  });

  test("re-running the migrator changes nothing", async () => {
    await migrate(drizzle(client), { migrationsFolder: upTo0075 });
    const [{ count }] = (await client`select count(*)::int as count from pg_constraint where conname = 'midtrans_payout_emails_parsed_check'`) as unknown as [{ count: number }];
    expect(count).toBe(1);
  });
});

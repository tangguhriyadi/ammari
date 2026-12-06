import { rmSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { dropScratchDatabase, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0074 (docs/plans/midtrans-payout-email.md §8 "Tolak", owner decision 6 Dec 2026: the rejection applies
// to the PAYOUT ID). Upgrades a database at 0073 that already holds rejected copies, then checks:
//   - the backfill: a payout with an owner_rejected copy and no live row is rejected (reason, actor and time from
//     its newest "reject" audit row, a fixed text without one); a payout that is live again is left alone;
//   - the extended journal_entries guard refuses a W12 system journal for a rejected payout, and nothing else;
//   - the widened dkim_expired CHECK: `rejected` only through the owner's rejection;
//   - re-running the migrator is a no-op.
// One disposable database of its own; nothing touches `ammari` or `ammari_test`.

const DATABASE = "ammari_scratch_migration_0074";

type Client = ReturnType<typeof postgres>;
let client: Client;
let upTo0073: string;
let upTo0074: string;
let staffId = "";
let seq = 0;

const sha = () => {
  seq += 1;
  return seq.toString(16).padStart(64, "0");
};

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
    dest_branch: "Bandung",
    dest_account_last4: "1234",
  };
}

async function email(fields: Record<string, unknown>): Promise<string> {
  const row = { ingest_route: "email_worker", raw_sha256: sha(), raw_mime: Buffer.from("From: x\r\n\r\nbody"), ...fields };
  const [result] = await client`insert into midtrans_payout_emails ${client(row as Record<string, postgres.ParameterOrJSON<never>>)} returning id`;
  return result!.id as string;
}

/** Inserts a W12 system journal header for `payoutId` and rolls it back: the guard fires BEFORE INSERT. */
async function w12Insert(payoutId: string): Promise<string> {
  try {
    await client.begin(async (tx) => {
      seq += 1;
      await tx`insert into journal_entries (entry_no, entry_date, kind, description, source_type, source_id, source_event, rule_version, content_hash)
        values (${`JU-202612-${String(9000 + seq)}`}, '2026-12-03', 'system', 'Uji 0074', 'midtrans_payout', ${payoutId}, 'paid_out', 1, ${"c".repeat(64)})`;
      throw new Error("inserted");
    });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "committed";
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the statement was accepted although it had to be refused");
}

beforeAll(async () => {
  upTo0073 = migrationsUpTo(73);
  upTo0074 = migrationsUpTo(74);
  await recreateScratchDatabase(DATABASE);
  client = postgres(scratchUrl(DATABASE), { max: 4, onnotice: () => {} });
  await migrate(drizzle(client), { migrationsFolder: upTo0073 });
  const [role] = await client`select id from roles where key = 'owner'`;
  const [staff] = await client`insert into staff_users (name, email, role_id) values ('Owner', ${`owner-${Math.random()}@example.test`}, ${role!.id}) returning id`;
  staffId = staff!.id as string;

  // P300000001: rejected under the old rule, nothing live since; its audit row carries the reason.
  await email({ status: "duplicate", reject_reason: "owner_rejected", ...AUTH, ...parsed("P300000001") });
  await client`insert into audit_log (actor_staff_user_id, action, entity_type, entity_id, after, created_at)
    values (${staffId}, 'reject', 'midtrans_payout', 'P300000001', ${JSON.stringify({ reason: "Bukan payout kita" })}::jsonb, '2026-12-04T01:00:00Z')`;
  // P300000002: rejected, then a later copy became live again under the old rule: left alone.
  await email({ status: "duplicate", reject_reason: "owner_rejected", ...AUTH, ...parsed("P300000002") });
  await email({ status: "pending", ...AUTH, ...parsed("P300000002") });
  // P300000003: rejected with no audit row (e.g. a hand edit): the fixed text, no actor.
  await email({ status: "duplicate", reject_reason: "owner_rejected", ...AUTH, ...parsed("P300000003") });

  await migrate(drizzle(client), { migrationsFolder: upTo0074 });
}, 90_000);

afterAll(async () => {
  await client?.end();
  for (const dir of [upTo0073, upTo0074]) if (dir) rmSync(dir, { recursive: true, force: true });
  await dropScratchDatabase(DATABASE);
});

describe("backfill of earlier rejections", () => {
  test("rejects payouts with no live row, from their newest audit row; leaves a live payout alone", async () => {
    const rows = await client`select payout_id, reason, rejected_by_staff_user_id, rejected_at = '2026-12-04T01:00:00Z'::timestamptz as at_audit_time from midtrans_payout_rejections order by payout_id`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { payout_id: "P300000001", reason: "Bukan payout kita", rejected_by_staff_user_id: staffId, at_audit_time: true },
      { payout_id: "P300000003", reason: "Ditolak sebelum migrasi 0074", rejected_by_staff_user_id: null, at_audit_time: false },
    ]);
  });

  test("re-running the migrator changes nothing", async () => {
    await migrate(drizzle(client), { migrationsFolder: upTo0074 });
    const [{ count }] = (await client`select count(*)::int as count from midtrans_payout_rejections`) as unknown as [{ count: number }];
    expect(count).toBe(2);
  });
});

describe("journal_entries_midtrans_payout_guard", () => {
  test("refuses a W12 journal for a rejected payout, admits it once the rejection is lifted", async () => {
    expect(await w12Insert("P300000001")).toMatch(/was rejected by the owner/);
    await client`delete from midtrans_payout_rejections where payout_id = 'P300000001'`;
    expect(await w12Insert("P300000001")).toBe("inserted");
    // Covered payouts are still refused (0071's half of the function).
    expect(await w12Insert("P784240377")).toMatch(/is covered by a manual journal/);
  });
});

describe("midtrans_payout_emails_dkim_expired_check (widened)", () => {
  test("an expired signature is `rejected` only through the owner's Tolak, and never `pending`", async () => {
    await email({ status: "rejected", reject_reason: "owner_rejected", dkim_expired: true, ...AUTH });
    expect(await refusal(() => email({ status: "rejected", reject_reason: "dkim_fail", dkim_expired: true, ...AUTH }))).toMatch(/dkim_expired_check/);
    expect(await refusal(() => email({ status: "pending", dkim_expired: true, ...AUTH, ...parsed("P300000004") }))).toMatch(/dkim_expired_check/);
  });

  test("a rejection reason must be 3 to 500 characters and the payout id well formed", async () => {
    expect(await refusal(() => client`insert into midtrans_payout_rejections (payout_id, reason) values ('P300000005', 'x')`)).toMatch(/reason_check/);
    expect(await refusal(() => client`insert into midtrans_payout_rejections (payout_id, reason) values ('X1', 'Bukan payout')`)).toMatch(/payout_id_check/);
  });
});

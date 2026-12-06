import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { dropScratchDatabase, migrationsFolder, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0071 (docs/plans/midtrans-payout-email.md §5.4, §7, §11 row 1). Two disposable databases, each
// upgraded from 0070 to 0071 with journals already in place:
//   - EXACT: JU-202611-0018, JU-202611-0019 and JU-202612-0001 are the three manual journals of §1, line for
//     line, so the seed links all three to P784240377;
//   - MISMATCHED: the same numbers, but one is reversed, one has an extra line pair and one a wrong account,
//     so the seed links none of them (the coverage row alone still blocks posting).
// Then, on EXACT: the CHECKs and partial unique of midtrans_payout_emails, the single settings row, the
// coverage-link trigger and the journal_entries guard. Every statement commits for real (deferred triggers).

const EXACT = "ammari_scratch_midtrans_payouts_exact";
const MISMATCHED = "ammari_scratch_midtrans_payouts_mismatched";
const PAYOUT = "P784240377";
const SHA = (n: number) => n.toString(16).padStart(64, "0");

type Client = ReturnType<typeof postgres>;
type Tx = postgres.TransactionSql;
type Line = [account: string, debit: number, credit: number];

let upTo0070: string;
let upTo0071: string;
let exact: Client;
let mismatched: Client;
let staffId = "";
let seq = 0;

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the statement was accepted although it had to be refused");
}

async function insertLines(tx: Tx, entryId: string, lines: Line[]): Promise<void> {
  for (const [index, [account, debit, credit]] of lines.entries()) {
    await tx`insert into journal_lines (entry_id, line_no, account_code, debit, credit) values (${entryId}, ${index + 1}, ${account}, ${debit}, ${credit})`;
  }
}

async function manualJournal(c: Client, entryNo: string, date: string, lines: Line[], posterId: string): Promise<string> {
  return (await c.begin(async (tx) => {
    const [entry] = await tx`
      insert into journal_entries (entry_no, entry_date, kind, description, posted_by_staff_user_id)
      values (${entryNo}, ${date}, 'manual', 'Pencairan Midtrans (manual)', ${posterId}) returning id`;
    await insertLines(tx, entry!.id as string, lines);
    return entry!.id as string;
  })) as string;
}

/** Reverses `targetId` with its mirrored lines, dated `date`. */
async function reverseJournal(c: Client, targetId: string, entryNo: string, date: string, lines: Line[], posterId: string): Promise<string> {
  return (await c.begin(async (tx) => {
    const [entry] = await tx`
      insert into journal_entries (entry_no, entry_date, kind, description, posted_by_staff_user_id, reverses_entry_id)
      values (${entryNo}, ${date}, 'reversal', 'Pembalik', ${posterId}, ${targetId}) returning id`;
    await insertLines(tx, entry!.id as string, lines.map(([account, debit, credit]) => [account, credit, debit] as Line));
    await tx`update journal_entries set reversed_by_entry_id = ${entry!.id} where id = ${targetId}`;
    return entry!.id as string;
  })) as string;
}

async function w12Journal(c: Client, payoutId: string, date = "2026-12-20"): Promise<string> {
  seq += 1;
  return (await c.begin(async (tx) => {
    const [entry] = await tx`
      insert into journal_entries (entry_no, entry_date, kind, description, source_type, source_id, source_event, rule_version)
      values (${`JU-202612-${String(500 + seq).padStart(4, "0")}`}, ${date}, 'system', ${`Pencairan Midtrans ${payoutId}`},
        'midtrans_payout', ${payoutId}, 'paid_out', 1) returning id`;
    await insertLines(tx, entry!.id as string, [
      ["1-1201", 1000, 0],
      ["1-1301", 0, 1000],
    ]);
    return entry!.id as string;
  })) as string;
}

async function createOwner(c: Client): Promise<string> {
  const [role] = await c`select id from roles where key = 'owner'`;
  const [staff] = await c`insert into staff_users (name, email, role_id) values ('Owner', ${`owner-${Math.random()}@example.test`}, ${role!.id}) returning id`;
  return staff!.id as string;
}

async function upgradedDatabase(name: string, arrange: (c: Client, ownerId: string) => Promise<void>): Promise<{ client: Client; ownerId: string }> {
  await recreateScratchDatabase(name);
  const client = postgres(scratchUrl(name), { max: 4, onnotice: () => {} });
  await migrate(drizzle(client), { migrationsFolder: upTo0070 });
  const ownerId = await createOwner(client);
  await arrange(client, ownerId);
  await migrate(drizzle(client), { migrationsFolder: upTo0071 });
  return { client, ownerId };
}

/** The seed statements of 0071 (between its seed markers), for re-running them. */
function seedStatements(): string[] {
  const sqlText = readFileSync(path.join(migrationsFolder, "0071_midtrans_payout_emails.sql"), "utf8");
  const start = sqlText.indexOf("-- seed:begin");
  const end = sqlText.indexOf("-- seed:end");
  if (start < 0 || end < start) throw new Error("0071 seed markers not found");
  return sqlText
    .slice(start, end)
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement.replace(/^--.*$/gm, "").trim() !== "");
}

async function linkedEntryNos(c: Client): Promise<string[]> {
  const rows = await c`
    select j.entry_no from midtrans_payout_coverage_journals l join journal_entries j on j.id = l.journal_entry_id
    where l.payout_id = ${PAYOUT} order by j.entry_no`;
  return rows.map((row) => row.entry_no as string);
}

const NOV_0018: Line[] = [
  ["1-1201", 229_000, 0],
  ["1-1301", 0, 229_000],
];
const NOV_0019: Line[] = [
  ["6-1203", 4_440, 0],
  ["1-1201", 0, 4_440],
];
const DEC_0001: Line[] = [
  ["1-1201", 10_000, 0],
  ["4-1101", 0, 10_000],
];

beforeAll(async () => {
  upTo0070 = migrationsUpTo(70);
  upTo0071 = migrationsUpTo(71);

  const a = await upgradedDatabase(EXACT, async (c, ownerId) => {
    await manualJournal(c, "JU-202611-0018", "2026-11-20", NOV_0018, ownerId);
    await manualJournal(c, "JU-202611-0019", "2026-11-20", NOV_0019, ownerId);
    await manualJournal(c, "JU-202612-0001", "2026-12-01", DEC_0001, ownerId);
  });
  exact = a.client;
  staffId = a.ownerId;

  const b = await upgradedDatabase(MISMATCHED, async (c, ownerId) => {
    // Right lines, but reversed.
    const reversedId = await manualJournal(c, "JU-202611-0018", "2026-11-20", NOV_0018, ownerId);
    await reverseJournal(c, reversedId, "JU-202611-0020", "2026-11-21", NOV_0018, ownerId);
    // Right lines plus an extra pair.
    await manualJournal(c, "JU-202611-0019", "2026-11-20", [...NOV_0019, ["6-1203", 1, 0], ["1-1201", 0, 1]], ownerId);
    // Right amounts, wrong credit account.
    await manualJournal(
      c,
      "JU-202612-0001",
      "2026-12-01",
      [
        ["1-1201", 10_000, 0],
        ["3-1001", 0, 10_000],
      ],
      ownerId,
    );
  });
  mismatched = b.client;
}, 180_000);

afterAll(async () => {
  await exact?.end();
  await mismatched?.end();
  for (const dir of [upTo0070, upTo0071]) if (dir) rmSync(dir, { recursive: true, force: true });
  await dropScratchDatabase(EXACT);
  await dropScratchDatabase(MISMATCHED);
});

describe("seed of P784240377", () => {
  test("links the three manual journals on an exact line match", async () => {
    const [coverage] = await exact`select note, marked_by_staff_user_id from midtrans_payout_coverage where payout_id = ${PAYOUT}`;
    expect(coverage!.note).toBe("Dicatat manual (JU-202611-0018, JU-202611-0019, JU-202612-0001)");
    expect(coverage!.marked_by_staff_user_id).toBeNull();
    expect(await linkedEntryNos(exact)).toEqual(["JU-202611-0018", "JU-202611-0019", "JU-202612-0001"]);
  });

  test("links nothing on mismatched JU rows, but still covers the payout", async () => {
    expect((await mismatched`select 1 from midtrans_payout_coverage where payout_id = ${PAYOUT}`).length).toBe(1);
    expect(await linkedEntryNos(mismatched)).toEqual([]);
  });

  test("is idempotent", async () => {
    const statements = seedStatements();
    expect(statements.length).toBe(2);
    for (const client of [exact, mismatched]) {
      const before = await linkedEntryNos(client);
      for (let run = 0; run < 2; run += 1) for (const statement of statements) await client.unsafe(statement);
      expect((await client`select count(*)::int as n from midtrans_payout_coverage where payout_id = ${PAYOUT}`)[0]!.n).toBe(1);
      expect(await linkedEntryNos(client)).toEqual(before);
    }
  });
});

describe("journal_entries_midtrans_payout_guard", () => {
  test("a W12 system journal for a covered payout is refused", async () => {
    expect(await refusal(() => w12Journal(exact, PAYOUT))).toMatch(/is covered by a manual journal/);
    expect(await refusal(() => w12Journal(mismatched, PAYOUT))).toMatch(/is covered by a manual journal/);
  });

  test("an uncovered payout posts; once covered, its journal can still be reversed but not posted again", async () => {
    const payout = "P100000001";
    const id = await w12Journal(exact, payout);
    await exact`insert into midtrans_payout_coverage (payout_id, note, marked_by_staff_user_id) values (${payout}, 'Dicatat manual', ${staffId})`;
    await exact.begin(async (tx) => {
      const [reversal] = await tx`
        insert into journal_entries (entry_no, entry_date, kind, description, source_type, source_id, source_event, rule_version, reverses_entry_id)
        values ('JU-202612-0900', '2026-12-20', 'reversal', 'Pembalik', 'midtrans_payout', ${payout}, 'paid_out', 1, ${id}) returning id`;
      await insertLines(tx, reversal!.id as string, [
        ["1-1201", 0, 1000],
        ["1-1301", 1000, 0],
      ]);
      await tx`update journal_entries set reversed_by_entry_id = ${reversal!.id} where id = ${id}`;
    });
    expect(await refusal(() => w12Journal(exact, payout))).toMatch(/is covered/);
  });

  test("other sources and manual journals are untouched", async () => {
    const id = await manualJournal(exact, "JU-202612-0901", "2026-12-21", NOV_0018, staffId);
    expect(id).toBeTruthy();
  });
});

describe("midtrans_payout_coverage_journals_guard", () => {
  test("only an active manual journal can be linked", async () => {
    await exact`insert into midtrans_payout_coverage (payout_id, note) values ('P100000002', 'Dicatat manual')`;
    const systemId = await w12Journal(exact, "P100000003");
    expect(await refusal(() => exact`insert into midtrans_payout_coverage_journals (payout_id, journal_entry_id) values ('P100000002', ${systemId})`)).toMatch(
      /only be linked to a manual journal/,
    );
    const reversedId = await manualJournal(exact, "JU-202612-0902", "2026-12-21", DEC_0001, staffId);
    await reverseJournal(exact, reversedId, "JU-202612-0903", "2026-12-21", DEC_0001, staffId);
    expect(await refusal(() => exact`insert into midtrans_payout_coverage_journals (payout_id, journal_entry_id) values ('P100000002', ${reversedId})`)).toMatch(
      /because it is reversed/,
    );
    const activeId = await manualJournal(exact, "JU-202612-0904", "2026-12-21", DEC_0001, staffId);
    await exact`insert into midtrans_payout_coverage_journals (payout_id, journal_entry_id) values ('P100000002', ${activeId})`;
    expect(await refusal(() => exact`insert into midtrans_payout_coverage (payout_id, note) values ('X1', 'Dicatat manual')`)).toMatch(
      /midtrans_payout_coverage_payout_id_check/,
    );
  });
});

describe("midtrans_payout_emails", () => {
  let n = 0;
  type Row = Record<string, unknown>;

  function parsed(payoutId: string): Row {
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

  function authenticated(): Row {
    return { email_date: "2026-12-02T21:12:00Z", dkim_domain: "reporting.mp.midtrans.com", dkim_selector: "s1" };
  }

  async function insert(fields: Row): Promise<string> {
    n += 1;
    const row: Row = { ingest_route: "email_worker", raw_sha256: SHA(n), raw_mime: Buffer.from("From: x\r\n\r\nbody"), ...fields };
    if (row.auth_details !== undefined) row.auth_details = JSON.stringify(row.auth_details);
    const [result] = await exact`insert into midtrans_payout_emails ${exact(row as Record<string, postgres.ParameterOrJSON<never>>)} returning id`;
    return result!.id as string;
  }

  test("a pending row, then the same payout again: refused as a second live row, accepted as duplicate", async () => {
    await insert({ status: "pending", ...authenticated(), ...parsed("P200000001"), auth_details: { dkim: [], arc: "pass", wrapped: false } });
    expect(await refusal(() => insert({ status: "pending", ...authenticated(), ...parsed("P200000001") }))).toMatch(/midtrans_payout_emails_live_payout_id_unique/);
    expect(await refusal(() => insert({ status: "manual", ...authenticated(), payout_id: "P200000001" }))).toMatch(/live_payout_id_unique/);
    await insert({ status: "duplicate", reject_reason: "payout_conflict", ...authenticated(), ...parsed("P200000001") });
    await insert({ status: "duplicate", reject_reason: "duplicate_payout", ...authenticated(), ...parsed("P200000001") });
    // A rejected row has no payout id, so it never collides.
    await insert({ status: "rejected", reject_reason: "dkim_missing" });
  });

  test("raw_sha256 is unique and hex", async () => {
    n += 1;
    const sha = SHA(9_000 + n);
    await insert({ raw_sha256: sha, status: "rejected", reject_reason: "dkim_fail" });
    expect(await refusal(() => insert({ raw_sha256: sha, status: "rejected", reject_reason: "dkim_fail" }))).toMatch(/raw_sha256_unique/);
    expect(await refusal(() => insert({ raw_sha256: "A".repeat(64), status: "rejected", reject_reason: "dkim_fail" }))).toMatch(/raw_sha256_check/);
  });

  test("ingest route and uploader go together", async () => {
    await insert({ ingest_route: "upload", uploaded_by_staff_user_id: staffId, status: "rejected", reject_reason: "dkim_missing" });
    expect(await refusal(() => insert({ ingest_route: "upload", status: "rejected", reject_reason: "dkim_missing" }))).toMatch(/uploaded_by_check/);
    expect(await refusal(() => insert({ uploaded_by_staff_user_id: staffId, status: "rejected", reject_reason: "dkim_missing" }))).toMatch(/uploaded_by_check/);
    expect(await refusal(() => insert({ ingest_route: "imap", status: "rejected", reject_reason: "dkim_missing" }))).toMatch(/ingest_route_check/);
  });

  test("raw MIME: at most 512 KiB; purged only on rejected/duplicate rows, with its stamp", async () => {
    await insert({ raw_mime: Buffer.alloc(524_288, 0x61), status: "rejected", reject_reason: "dkim_missing" });
    expect(await refusal(() => insert({ raw_mime: Buffer.alloc(524_289, 0x61), status: "rejected", reject_reason: "dkim_missing" }))).toMatch(/raw_mime_size_check/);
    await insert({ raw_mime: null, raw_purged_at: "2026-12-03T03:00:00Z", status: "rejected", reject_reason: "dkim_missing" });
    expect(await refusal(() => insert({ raw_mime: null, status: "rejected", reject_reason: "dkim_missing" }))).toMatch(/raw_purge_check/);
    expect(await refusal(() => insert({ raw_mime: null, raw_purged_at: "2026-12-03T03:00:00Z", status: "pending", ...authenticated(), ...parsed("P200000002") }))).toMatch(
      /raw_purge_check/,
    );
  });

  test("status and reasons", async () => {
    expect(await refusal(() => insert({ status: "posted", ...authenticated(), ...parsed("P200000003") }))).toMatch(/status_check/);
    expect(await refusal(() => insert({ status: "rejected" }))).toMatch(/reject_reason_check/);
    expect(await refusal(() => insert({ status: "pending", reject_reason: "dkim_fail", ...authenticated(), ...parsed("P200000003") }))).toMatch(/reject_reason_check/);
    expect(await refusal(() => insert({ status: "rejected", reject_reason: "DKIM fail" }))).toMatch(/reject_reason_check/);
    // A rejected row has nothing parsed.
    expect(await refusal(() => insert({ status: "rejected", reject_reason: "dkim_fail", ...authenticated(), ...parsed("P200000004") }))).toMatch(/status_fields_check/);
    // Anything but rejected is authenticated.
    expect(await refusal(() => insert({ status: "pending", ...parsed("P200000005") }))).toMatch(/authenticated_check/);
    expect(await refusal(() => insert({ status: "pending", ...authenticated(), dkim_domain: "Midtrans.com", ...parsed("P200000005") }))).toMatch(/dkim_check/);
  });

  test("auth_details carries only the allowlisted keys", async () => {
    expect(await refusal(() => insert({ status: "rejected", reject_reason: "dkim_fail", auth_details: { subject: "Payout Request" } }))).toMatch(/auth_details_check/);
    expect(await refusal(() => insert({ status: "rejected", reject_reason: "dkim_fail", auth_details: [] }))).toMatch(/auth_details_check/);
  });

  test("parse failure: needs_review with codes only, nothing parsed", async () => {
    await insert({ status: "needs_review", ...authenticated(), payout_id: "P200000006", review_reason: "parse_failed", parse_problems: ["extra_summary_row", "missing:transfer_fee", "bad_amount:mdr"] });
    // A parse failure may lack the payout id.
    await insert({ status: "needs_review", ...authenticated(), review_reason: "parse_failed", parse_problems: ["missing:payout_id"] });
    expect(await refusal(() => insert({ status: "needs_review", ...authenticated(), payout_id: "P200000007" }))).toMatch(/parse_problems_check/);
    expect(await refusal(() => insert({ status: "needs_review", ...authenticated(), review_reason: "parse_failed", parse_problems: [] }))).toMatch(/parse_problems_check/);
    expect(
      await refusal(() => insert({ status: "needs_review", ...authenticated(), review_reason: "parse_failed", parse_problems: ["bad_amount:mdr=Rp 4.440,00"] })),
    ).toMatch(/parse_problems_check/);
    expect(
      await refusal(() => insert({ status: "needs_review", ...authenticated(), review_reason: "parse_failed", parse_problems: ["missing:mdr"], ...parsed("P200000008") })),
    ).toMatch(/parsed_check/);
    expect(await refusal(() => insert({ status: "pending", ...authenticated(), review_reason: "parse_failed", parse_problems: ["missing:mdr"], payout_id: "P200000009" }))).toMatch(
      /parse_problems_check|status_fields_check/,
    );
  });

  test("parsed amounts: all set or none, non-negative, net > 0; payout id and last 4 digits shaped", async () => {
    expect(await refusal(() => insert({ status: "pending", ...authenticated(), payout_id: "P200000010" }))).toMatch(/status_fields_check/);
    expect(await refusal(() => insert({ status: "pending", ...authenticated(), ...parsed("P200000011"), refund_sen: null }))).toMatch(/parsed_check/);
    expect(await refusal(() => insert({ status: "pending", ...authenticated(), ...parsed("P200000012"), mdr_sen: -444_000 }))).toMatch(/parsed_check/);
    expect(await refusal(() => insert({ status: "pending", ...authenticated(), ...parsed("P200000013"), net_sen: 0 }))).toMatch(/parsed_check/);
    expect(await refusal(() => insert({ status: "pending", ...authenticated(), ...parsed("P200000014"), dest_account_last4: "123" }))).toMatch(/parsed_check/);
    expect(await refusal(() => insert({ status: "pending", ...authenticated(), ...parsed("P200000015"), dest_branch: null }))).toMatch(/parsed_check/);
    expect(await refusal(() => insert({ status: "pending", ...authenticated(), ...parsed("P12345") }))).toMatch(/payout_id_check/);
  });

  test("review, remainder and void stamps", async () => {
    const review = { reviewed_by_staff_user_id: staffId, reviewed_at: "2026-12-03T01:00:00Z", review_note: "Sudah dicek" };
    await insert({ status: "approved", ...authenticated(), ...parsed("P200000020"), ...review, remainder_account_code: "4-1101", remainder_amount: 10_000 });
    expect(await refusal(() => insert({ status: "approved", ...authenticated(), ...parsed("P200000021") }))).toMatch(/reviewed_check/);
    expect(await refusal(() => insert({ status: "approved", ...authenticated(), ...parsed("P200000022"), ...review, review_note: "ok" }))).toMatch(/reviewed_check/);
    expect(await refusal(() => insert({ status: "approved", ...authenticated(), ...parsed("P200000028"), ...review, review_note: null }))).toMatch(/reviewed_check/);
    expect(await refusal(() => insert({ status: "pending", ...authenticated(), ...parsed("P200000023"), ...review }))).toMatch(/reviewed_check/);
    expect(
      await refusal(() => insert({ status: "approved", ...authenticated(), ...parsed("P200000024"), ...review, remainder_account_code: "4-1101" })),
    ).toMatch(/remainder_check/);
    expect(
      await refusal(() => insert({ status: "approved", ...authenticated(), ...parsed("P200000025"), ...review, remainder_account_code: "4-1101", remainder_amount: 0 })),
    ).toMatch(/remainder_check/);
    expect(
      await refusal(() => insert({ status: "pending", ...authenticated(), ...parsed("P200000026"), remainder_account_code: "4-1101", remainder_amount: 10_000 })),
    ).toMatch(/remainder_check/);
    expect(
      await refusal(() => insert({ status: "approved", ...authenticated(), ...parsed("P200000027"), ...review, remainder_account_code: "9-9999", remainder_amount: 1 })),
    ).toMatch(/remainder_account_code/);

    const voided = { voided_by_staff_user_id: staffId, voided_at: "2026-12-03T02:00:00Z", void_reason: "Salah posting" };
    await insert({ status: "voided", ...authenticated(), ...parsed("P200000030"), ...voided });
    expect(await refusal(() => insert({ status: "voided", ...authenticated(), ...parsed("P200000031") }))).toMatch(/voided_check/);
    expect(await refusal(() => insert({ status: "voided", ...authenticated(), ...parsed("P200000032"), ...voided, void_reason: "  " }))).toMatch(/voided_check/);
    expect(await refusal(() => insert({ status: "voided", ...authenticated(), ...parsed("P200000034"), ...voided, voided_at: null }))).toMatch(/voided_check/);
    expect(await refusal(() => insert({ status: "pending", ...authenticated(), ...parsed("P200000033"), ...voided }))).toMatch(/voided_check/);
    // Approved with a remainder, then voided ("Batalkan pembukuan"): the remainder stays as history.
    const approvedId = await insert({ status: "approved", ...authenticated(), ...parsed("P200000035"), ...review, remainder_account_code: "4-1101", remainder_amount: 10_000 });
    await exact`update midtrans_payout_emails set status = 'voided', voided_by_staff_user_id = ${staffId}, voided_at = now(), void_reason = 'Salah posting' where id = ${approvedId}`;
    expect(await refusal(() => exact`update midtrans_payout_emails set status = 'manual' where id = ${approvedId}`)).toMatch(/remainder_check/);
  });
});

describe("midtrans_payout_settings", () => {
  test("exactly one row, with the last 4 digits", async () => {
    await exact`insert into midtrans_payout_settings (bank_name, account_name, account_last4, updated_by_staff_user_id) values ('BCA', 'Contoh Nama', '1234', ${staffId})`;
    expect(await refusal(() => exact`insert into midtrans_payout_settings (bank_name, account_name, account_last4) values ('BCA', 'Lain', '5678')`)).toMatch(
      /midtrans_payout_settings_pkey|duplicate key/,
    );
    expect(
      await refusal(() => exact`insert into midtrans_payout_settings (id, bank_name, account_name, account_last4) values (false, 'BCA', 'Lain', '5678')`),
    ).toMatch(/single_row_check/);
    expect(await refusal(() => exact`update midtrans_payout_settings set account_last4 = '12345'`)).toMatch(/account_last4_check/);
    await exact`update midtrans_payout_settings set updated_at = '2026-01-01T00:00:00Z'`;
    await exact`update midtrans_payout_settings set bank_name = 'BCA '`;
    const [after] = await exact`select (updated_at > '2026-01-01T00:00:00Z'::timestamptz) as moved from midtrans_payout_settings`;
    expect(after!.moved).toBe(true);
  });
});

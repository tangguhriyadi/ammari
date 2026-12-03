import { rmSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { dropScratchDatabase, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0070 (docs/plans/accounting-decisions.md D-29). Upgrades a database at 0069, then checks:
//   - journal_entries.replaces_entry_id: only a manual journal replaces, never itself, an original once; the
//     deferred check that the original is a manual journal reversed in the same transaction, in its own month;
//     the column is immutable like every other journal column;
//   - record_attachments_guard_period: a description change and a void refused once the record's month is
//     closed, an add still allowed; a PO's notas untouched by it; allowed again after a reopen.
// One disposable database of its own; every check commits for real (the deferred triggers fire at COMMIT).

const DATABASE = "ammari_scratch_migration_0070";
const SHA = "b".repeat(64);

type Client = ReturnType<typeof postgres>;
type Tx = postgres.TransactionSql;
let client: Client;
let upTo0069: string;
let upTo0070: string;
let staffId = "";
let seq = 0;

async function file(c: Client | Tx, purpose: string): Promise<string> {
  seq += 1;
  const [row] = await c`
    insert into private_files (purpose, storage_key, content_type, byte_size, sha256, original_filename,
      original_content_type, original_byte_size, original_sha256, uploaded_by_staff_user_id)
    values (${purpose}, ${`k/0070-${seq}.jpg`}, 'image/jpeg', 1000, ${SHA}, 'bukti.jpg', 'image/jpeg', 1000, ${SHA}, ${staffId})
    returning id`;
  return row!.id as string;
}

/** A balanced manual journal, its lines in the same transaction. */
async function insertManual(c: Tx, date: string, replaces: string | null = null): Promise<{ id: string; entryNo: string }> {
  seq += 1;
  const entryNo = `JU-${date.slice(0, 4)}${date.slice(5, 7)}-${String(seq).padStart(4, "0")}`;
  const [entry] = await c`
    insert into journal_entries (entry_no, entry_date, kind, description, posted_by_staff_user_id, replaces_entry_id)
    values (${entryNo}, ${date}, 'manual', 'Uji 0070', ${staffId}, ${replaces}) returning id`;
  await c`insert into journal_lines (entry_id, line_no, account_code, debit) values (${entry!.id}, 1, '1-1501', 10)`;
  await c`insert into journal_lines (entry_id, line_no, account_code, credit) values (${entry!.id}, 2, '3-1001', 10)`;
  return { id: entry!.id as string, entryNo };
}

/** The mirrored reversal of `targetId` dated `date`, and the stamp on the target. */
async function reverse(c: Tx, targetId: string, date: string): Promise<string> {
  seq += 1;
  const entryNo = `JU-${date.slice(0, 4)}${date.slice(5, 7)}-${String(seq).padStart(4, "0")}`;
  const [entry] = await c`
    insert into journal_entries (entry_no, entry_date, kind, description, posted_by_staff_user_id, reverses_entry_id)
    values (${entryNo}, ${date}, 'reversal', 'Pembalik uji', ${staffId}, ${targetId}) returning id`;
  await c`insert into journal_lines (entry_id, line_no, account_code, credit) values (${entry!.id}, 1, '1-1501', 10)`;
  await c`insert into journal_lines (entry_id, line_no, account_code, debit) values (${entry!.id}, 2, '3-1001', 10)`;
  await c`update journal_entries set reversed_by_entry_id = ${entry!.id} where id = ${targetId}`;
  return entry!.id as string;
}

async function manual(date: string): Promise<{ id: string; entryNo: string }> {
  return (await client.begin((tx) => insertManual(tx, date))) as { id: string; entryNo: string };
}

async function closeMonth(month: string): Promise<void> {
  await client`insert into fiscal_periods (month, status, closed_at, closed_by_staff_user_id) values (${month}, 'closed', now(), ${staffId})
    on conflict (month) do update set status = 'closed', closed_at = now(), closed_by_staff_user_id = ${staffId}`;
}

async function reopenMonth(month: string): Promise<void> {
  await client`update fiscal_periods set status = 'open', reopened_at = clock_timestamp(), reopened_by_staff_user_id = ${staffId}, reopened_reason = 'Koreksi uji' where month = ${month}`;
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
  upTo0069 = migrationsUpTo(69);
  upTo0070 = migrationsUpTo(70);
  await recreateScratchDatabase(DATABASE);
  client = postgres(scratchUrl(DATABASE), { max: 4, onnotice: () => {} });
  await migrate(drizzle(client), { migrationsFolder: upTo0069 });
  const [role] = await client`select id from roles where key = 'owner'`;
  const [staff] = await client`insert into staff_users (name, email, role_id) values ('Owner', ${`owner-${Math.random()}@example.test`}, ${role!.id}) returning id`;
  staffId = staff!.id as string;
  await migrate(drizzle(client), { migrationsFolder: upTo0070 });
}, 90_000);

afterAll(async () => {
  await client?.end();
  for (const dir of [upTo0069, upTo0070]) if (dir) rmSync(dir, { recursive: true, force: true });
  await dropScratchDatabase(DATABASE);
});

describe("journal_entries.replaces_entry_id", () => {
  test("an edit: the original reversed in its own month and the replacement posted, in one transaction", async () => {
    const original = await manual("2026-12-05");
    const replacement = await client.begin(async (tx) => {
      const next = await insertManual(tx, "2026-12-06", original.id);
      await reverse(tx, original.id, "2026-12-05");
      return next;
    });
    const [row] = await client`select replaces_entry_id from journal_entries where id = ${replacement.id}`;
    expect(row!.replaces_entry_id).toBe(original.id);
  });

  test("refused at commit when the original is not reversed in the same transaction", async () => {
    const original = await manual("2026-12-07");
    expect(await refusal(() => client.begin((tx) => insertManual(tx, "2026-12-07", original.id)))).toMatch(/must be reversed in the same transaction/);
    // Reversed earlier (a plain "Balik"), then "replaced" later: also refused.
    await client.begin((tx) => reverse(tx, original.id, "2026-12-07"));
    expect(await refusal(() => client.begin((tx) => insertManual(tx, "2026-12-08", original.id)))).toMatch(/must be reversed in the same transaction/);
  });

  test("refused when the reversal is dated outside the original's month", async () => {
    const original = await manual("2026-12-09");
    const message = await refusal(() =>
      client.begin(async (tx) => {
        await insertManual(tx, "2027-01-02", original.id);
        await reverse(tx, original.id, "2027-01-02");
      }),
    );
    expect(message).toMatch(/dated in its own month/);
  });

  test("an original is replaced once; only a manual journal replaces; never itself", async () => {
    const original = await manual("2026-12-10");
    await client.begin(async (tx) => {
      await insertManual(tx, "2026-12-10", original.id);
      await reverse(tx, original.id, "2026-12-10");
    });
    expect(await refusal(() => client.begin((tx) => insertManual(tx, "2026-12-11", original.id)))).toMatch(/journal_entries_replaces_entry_id_unique|duplicate key/);
    const other = await manual("2026-12-12");
    expect(
      await refusal(() =>
        client.begin(async (tx) => {
          seq += 1;
          await tx`insert into journal_entries (entry_no, entry_date, kind, description, source_type, source_id, source_event, rule_version, replaces_entry_id)
            values (${`JU-202612-${String(seq).padStart(4, "0")}`}, '2026-12-12', 'system', 'Uji', 'uji', ${`s-${seq}`}, 'posted', 1, ${other.id})`;
        }),
      ),
    ).toMatch(/journal_entries_replaces_check/);
    const id = "00000000-0000-4000-8000-000000000070";
    expect(
      await refusal(() =>
        client.begin(async (tx) => {
          seq += 1;
          await tx`insert into journal_entries (id, entry_no, entry_date, kind, description, posted_by_staff_user_id, replaces_entry_id)
            values (${id}, ${`JU-202612-${String(seq).padStart(4, "0")}`}, '2026-12-12', 'manual', 'Uji', ${staffId}, ${id})`;
        }),
      ),
    ).toMatch(/journal_entries_replaces_check/);
  });

  test("a reversal cannot be replaced", async () => {
    const original = await manual("2026-12-13");
    const reversalId = await client.begin((tx) => reverse(tx, original.id, "2026-12-13"));
    expect(await refusal(() => client.begin((tx) => insertManual(tx, "2026-12-13", reversalId as string)))).toMatch(/only a manual journal can be replaced/);
  });

  test("the link is immutable like the rest of the journal", async () => {
    const original = await manual("2026-12-14");
    const other = await manual("2026-12-14");
    expect(await refusal(() => client`update journal_entries set replaces_entry_id = ${original.id} where id = ${other.id}`)).toMatch(/append-only/);
  });
});

describe("record_attachments_guard_period", () => {
  async function journalWithTwoAttachments(date: string): Promise<{ journalId: string; attachmentIds: string[] }> {
    const journal = await manual(date);
    const attachmentIds: string[] = [];
    for (const description of ["Mutasi bank", "Bukti kedua"]) {
      const fileId = await file(client, "journal_attachment");
      const [row] = await client`
        insert into record_attachments (target_type, journal_entry_id, file_id, file_purpose, description, created_by_staff_user_id)
        values ('journal_entry', ${journal.id}, ${fileId}, 'journal_attachment', ${description}, ${staffId}) returning id`;
      attachmentIds.push(row!.id as string);
    }
    return { journalId: journal.id, attachmentIds };
  }

  test("open month: describe and void allowed; closed: both refused, adding still allowed; reopened: allowed again", async () => {
    const { journalId, attachmentIds } = await journalWithTwoAttachments("2027-02-10");
    const [first, second] = attachmentIds as [string, string];
    await client`update record_attachments set description = 'Mutasi BCA', description_updated_at = now(), description_updated_by_staff_user_id = ${staffId} where id = ${first}`;

    await closeMonth("2027-02-01");
    expect(
      await refusal(() => client`update record_attachments set description = 'Mutasi lain', description_updated_at = now(), description_updated_by_staff_user_id = ${staffId} where id = ${first}`),
    ).toMatch(/month 2027-02 .* is closed/);
    expect(await refusal(() => client`update record_attachments set voided_at = now(), voided_by_staff_user_id = ${staffId}, void_reason = 'Salah file' where id = ${second}`)).toMatch(
      /is closed/,
    );
    const fileId = await file(client, "journal_attachment");
    await client`
      insert into record_attachments (target_type, journal_entry_id, file_id, file_purpose, description, created_by_staff_user_id)
      values ('journal_entry', ${journalId}, ${fileId}, 'journal_attachment', 'Tambahan', ${staffId})`;

    await reopenMonth("2027-02-01");
    await client`update record_attachments set voided_at = now(), voided_by_staff_user_id = ${staffId}, void_reason = 'Salah file' where id = ${second}`;
    const [row] = await client`select voided_at, file_id from record_attachments where id = ${second}`;
    expect(row!.voided_at).not.toBeNull();
    // The stored file stays.
    expect((await client`select 1 from private_files where id = ${row!.file_id}`).length).toBe(1);
  });

  test("an expense's month is its expense_date", async () => {
    const expenseFile = await file(client, "expense_proof");
    seq += 1;
    const [expense] = await client`
      insert into business_expenses (expense_no, expense_date, category, amount, method, proof_file_id, recorded_by_staff_user_id, paid_from, paid_from_set_at)
      values (${`BYA-202703-${String(seq).padStart(3, "0")}`}, '2027-03-04', 'packaging', 150000, 'transfer', ${expenseFile}, ${staffId}, 'owner_personal', now()) returning id`;
    const [attachment] = await client`select id from record_attachments where business_expense_id = ${expense!.id}`;
    await closeMonth("2027-03-01");
    expect(
      await refusal(() => client`update record_attachments set description = 'Struk', description_updated_at = now(), description_updated_by_staff_user_id = ${staffId} where id = ${attachment!.id}`),
    ).toMatch(/is closed/);
  });
});

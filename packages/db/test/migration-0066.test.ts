import { randomBytes } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { setupAppRole } from "../src/ops/app-role";
import { dropScratchDatabase, migrationsFolder, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0066 (books from October, release A, docs/plans/books-from-october.md §3.1, S1): the books
// start becomes data (`accounting_books`, one row, 2026-12-01 = today's behaviour), only the migrator
// (the table owner) can change it, the journal date floor is lowered to 2026-10-01, a 2026-10-01
// tax_settings row is copied from the live 2026-12-01 one without overwriting a row that is already
// there, and posting_runs gets the two guard counters (newer_rule, before_books), defaulted so the
// previous release's inserts keep working.
//
// Two disposable databases of their own (an edited 2026-12-01 tax row; a 2026-10-01 row already
// present), and a throwaway app role (cluster-wide, random name, dropped afterwards).

const EDITED_DATABASE = "ammari_scratch_migration_0066";
const PRESET_DATABASE = "ammari_scratch_migration_0066_preset";
const APP_ROLE = `ammari_scratch_app_${randomBytes(4).toString("hex")}`;
const APP_PASSWORD = randomBytes(24).toString("hex");
/** A second login that is neither the owner nor the app role (e.g. an admin's own login). */
const OTHER_ROLE = `ammari_scratch_other_${randomBytes(4).toString("hex")}`;

type Client = ReturnType<typeof postgres>;
let edited: Client;
let preset: Client;
let app: Client | undefined;
let upTo0065: string;
let upTo0066: string;

function appUrl(): string {
  const url = new URL(scratchUrl(EDITED_DATABASE));
  url.username = APP_ROLE;
  url.password = APP_PASSWORD;
  return url.toString();
}

async function staffId(client: Client): Promise<string> {
  const [role] = await client`select id from roles where key = 'owner'`;
  const [staff] = await client`insert into staff_users (name, email, role_id) values ('Owner', ${`owner-${Math.random()}@example.test`}, ${role!.id}) returning id`;
  return staff!.id as string;
}

/** A balanced manual journal, committed. */
async function post(client: Client, staff: string, entryNo: string, entryDate: string): Promise<void> {
  await client.begin(async (tx) => {
    const [entry] = await tx`
      insert into journal_entries (entry_no, entry_date, kind, description, posted_by_staff_user_id)
      values (${entryNo}, ${entryDate}, 'manual', 'Uji 0066', ${staff}) returning id`;
    await tx`insert into journal_lines (entry_id, line_no, account_code, debit) values (${entry!.id}, 1, '1-1201', 10)`;
    await tx`insert into journal_lines (entry_id, line_no, account_code, credit) values (${entry!.id}, 2, '3-1001', 10)`;
  });
}

const taxRows = (client: Client) => client`
  select effective_from::text as effective_from, taxpayer_type, taxpayer_label, npwp_registered_year, rate_bps,
         annual_exemption_amount::text as annual_exemption_amount, rate_valid_until::text as rate_valid_until, note
  from tax_settings order by effective_from`;

/** Runs `body` in a transaction that is always rolled back. */
async function rolledBack(client: Client, body: (tx: postgres.TransactionSql) => Promise<void>): Promise<void> {
  await client
    .begin(async (tx) => {
      await body(tx);
      throw new Error("rollback");
    })
    .catch((error: unknown) => {
      if (!(error instanceof Error && error.message === "rollback")) throw error;
    });
}

beforeAll(async () => {
  upTo0065 = migrationsUpTo(65);
  upTo0066 = migrationsUpTo(66);
  await recreateScratchDatabase(EDITED_DATABASE);
  await recreateScratchDatabase(PRESET_DATABASE);
  edited = postgres(scratchUrl(EDITED_DATABASE), { max: 2, onnotice: () => {} });
  preset = postgres(scratchUrl(PRESET_DATABASE), { max: 2, onnotice: () => {} });
  await migrate(drizzle(edited), { migrationsFolder: upTo0065 });
  await migrate(drizzle(preset), { migrationsFolder: upTo0065 });

  // The accountant already edited the live row (0049's text said "Perbarui tanggal akhir ...").
  const staff = await staffId(edited);
  await edited`
    update tax_settings set taxpayer_label = 'Ajeng, orang pribadi', note = 'Diperiksa akuntan.', updated_by_staff_user_id = ${staff}
    where effective_from = '2026-12-01'`;
  // A 2026-10-01 row someone already created by hand (the settings page allows it) is never overwritten.
  await preset`
    insert into tax_settings (effective_from, taxpayer_type, taxpayer_label, npwp_registered_year, rate_bps, annual_exemption_amount, rate_valid_until, note)
    values ('2026-10-01', 'individual', 'Dibuat manual', 2020, 50, 500000000, '2026-11-30', null)`;
  // The previous release's posting run, finished, before the upgrade.
  await edited`
    insert into posting_runs (trigger, status, finished_at, inserted_count, reversed_count, unchanged_count, issue_count)
    values ('cron', 'succeeded', now(), 1, 0, 2, 0)`;

  await migrate(drizzle(edited), { migrationsFolder: upTo0066 });
  await migrate(drizzle(preset), { migrationsFolder: upTo0066 });
}, 60_000);

afterAll(async () => {
  await app?.end();
  await edited?.end();
  await preset?.end();
  for (const dir of [upTo0065, upTo0066]) if (dir) rmSync(dir, { recursive: true, force: true });
  await dropScratchDatabase(EDITED_DATABASE);
  await dropScratchDatabase(PRESET_DATABASE);
  const admin = postgres(scratchUrl(EDITED_DATABASE).replace(/\/ammari_scratch_migration_0066$/, "/postgres"), { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop role if exists "${APP_ROLE}"`);
    await admin.unsafe(`drop role if exists "${OTHER_ROLE}"`);
  } finally {
    await admin.end();
  }
});

describe("accounting_books", () => {
  test("holds exactly one row, books_start = 2026-12-01 (today's behaviour)", async () => {
    for (const client of [edited, preset]) {
      const rows = await client`select id, books_start::text as books_start from accounting_books`;
      expect(rows.map((row) => ({ ...row }))).toEqual([{ id: 1, books_start: "2026-12-01" }]);
    }
  });

  test("re-running the migrator applies nothing; the two data INSERTs are idempotent on their own", async () => {
    await migrate(drizzle(edited), { migrationsFolder: upTo0066 });
    const statements = readFileSync(path.join(migrationsFolder, "0066_accounting_books_start.sql"), "utf8")
      .split("--> statement-breakpoint")
      .filter((part) => /INSERT INTO "(accounting_books|tax_settings)"/.test(part));
    expect(statements).toHaveLength(2);
    const before = await taxRows(edited);
    await edited.begin(async (tx) => {
      for (const statement of statements) await tx.unsafe(statement);
    });
    const [row] = await edited`select count(*)::int as count, min(books_start)::text as books_start from accounting_books`;
    expect({ ...row }).toEqual({ count: 1, books_start: "2026-12-01" });
    expect(await taxRows(edited)).toEqual(before);
  });

  test("the CHECKs: id 1 only, a first of the month, never before 2026-10-01", async () => {
    await rolledBack(edited, async (tx) => {
      await expect(tx`update accounting_books set books_start = '2026-09-01'`).rejects.toThrow(/accounting_books_books_start_check/);
    });
    await rolledBack(edited, async (tx) => {
      await expect(tx`update accounting_books set books_start = '2026-10-15'`).rejects.toThrow(/accounting_books_books_start_check/);
    });
    await rolledBack(edited, async (tx) => {
      await expect(tx`insert into accounting_books (id, books_start) values (2, '2026-10-01')`).rejects.toThrow(/accounting_books_single_row_check/);
    });
  });

  test("the owner (the migrator) may update it, never delete it", async () => {
    await rolledBack(edited, async (tx) => {
      const rows = await tx`
        update accounting_books set books_start = '2026-10-01'
        returning books_start::text as books_start, updated_at = now() as bumped`;
      expect(rows[0]!.books_start).toBe("2026-10-01");
      // set_updated_at stamps the change (now() is this transaction's start, later than the insert's).
      expect(rows[0]!.bumped).toBe(true);
    });
    await rolledBack(edited, async (tx) => {
      await expect(tx`delete from accounting_books`).rejects.toThrow(/accounting_books is never deleted/);
    });
    const [row] = await edited`select books_start::text as books_start from accounting_books`;
    expect(row!.books_start).toBe("2026-12-01");
  });

  test("the app role (ammari_app) can neither update, insert nor delete it, only read it", async () => {
    await setupAppRole(edited, APP_ROLE, APP_PASSWORD);
    app = postgres(appUrl(), { max: 1, onnotice: () => {} });
    const [read] = await app`select books_start::text as books_start from accounting_books`;
    expect(read!.books_start).toBe("2026-12-01");
    await expect(app`update accounting_books set books_start = '2026-10-01'`).rejects.toThrow(/only the migrator may change accounting_books/);
    await expect(app`update accounting_books set updated_at = now()`).rejects.toThrow(/only the migrator may change accounting_books/);
    await expect(app`delete from accounting_books`).rejects.toThrow(/accounting_books is never deleted/);
    await expect(app`insert into accounting_books (id, books_start) values (1, '2026-10-01') on conflict do nothing`).rejects.toThrow(
      /only the migrator may change accounting_books/,
    );
    await expect(app`truncate accounting_books`).rejects.toThrow(/permission denied/);
    const [row] = await edited`select books_start::text as books_start from accounting_books`;
    expect(row!.books_start).toBe("2026-12-01");
  });

  test("owner only, not merely 'not the app role': another role with UPDATE is refused too", async () => {
    await edited.unsafe(`create role "${OTHER_ROLE}" nologin`);
    await edited.unsafe(`grant select, update on accounting_books to "${OTHER_ROLE}"`);
    await rolledBack(edited, async (tx) => {
      await tx.unsafe(`set local role "${OTHER_ROLE}"`);
      await expect(tx`update accounting_books set books_start = '2026-10-01'`).rejects.toThrow(/only the migrator may change accounting_books/);
    });
    await edited.unsafe(`revoke all on accounting_books from "${OTHER_ROLE}"`);
  });
});

describe("journal_entries_entry_date_floor_check", () => {
  test("lowered to 2026-10-01: 1 Oct is accepted, 30 Sep refused", async () => {
    const staff = await staffId(edited);
    await post(edited, staff, "JU-202610-0001", "2026-10-01");
    await post(edited, staff, "JU-202611-0001", "2026-11-30");
    await expect(post(edited, staff, "JU-202609-0001", "2026-09-30")).rejects.toThrow(/journal_entries_entry_date_floor_check/);
    const [check] = await edited`
      select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'journal_entries_entry_date_floor_check'`;
    expect(check!.def).toContain("'2026-10-01'");
  });
});

describe("tax_settings 2026-10-01", () => {
  test("copied from the live 2026-12-01 row, carrying the accountant's edit", async () => {
    const rows = await taxRows(edited);
    expect(rows.map((row) => ({ ...row }))).toEqual([
      {
        effective_from: "2026-10-01",
        taxpayer_type: "individual",
        taxpayer_label: "Ajeng, orang pribadi",
        npwp_registered_year: 2020,
        rate_bps: 50,
        annual_exemption_amount: "500000000",
        rate_valid_until: "2026-12-31",
        note: "Diperiksa akuntan.",
      },
      {
        effective_from: "2026-12-01",
        taxpayer_type: "individual",
        taxpayer_label: "Ajeng, orang pribadi",
        npwp_registered_year: 2020,
        rate_bps: 50,
        annual_exemption_amount: "500000000",
        rate_valid_until: "2026-12-31",
        note: "Diperiksa akuntan.",
      },
    ]);
  });

  test("a 2026-10-01 row already there is kept as it was", async () => {
    const rows = await taxRows(preset);
    expect(rows.map((row) => [row.effective_from, row.taxpayer_label, row.rate_valid_until])).toEqual([
      ["2026-10-01", "Dibuat manual", "2026-11-30"],
      ["2026-12-01", "Istri pemilik, orang pribadi", "2026-12-31"],
    ]);
  });
});

describe("posting_runs guard counters", () => {
  test("an existing run reads 0 for both; the previous release's insert (without them) still works", async () => {
    const [old] = await edited`select newer_rule_count, before_books_count from posting_runs where inserted_count = 1 and unchanged_count = 2`;
    expect({ ...old }).toEqual({ newer_rule_count: 0, before_books_count: 0 });
    const [run] = await edited`insert into posting_runs (trigger) values ('cron') returning newer_rule_count, before_books_count`;
    expect({ ...run }).toEqual({ newer_rule_count: 0, before_books_count: 0 });
    await expect(edited`update posting_runs set newer_rule_count = -1 where id = (select id from posting_runs limit 1)`).rejects.toThrow(
      /posting_runs_guard_counts_check/,
    );
  });
});

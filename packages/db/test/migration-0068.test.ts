import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { setupAppRole } from "../src/ops/app-role";
import { dropScratchDatabase, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0068 (books from October, release B, docs/plans/books-from-october.md §3.3, S5): the books
// start moves to 2026-10-01, December stops being a never-closed trial month, the one opening journal
// (the 1 Oct in-kind contribution, Q-3) is dated 2026-10-01, and the TikTok history floor moves to
// 1 Oct. It refuses to run while a journal dated 2026-10-01..2026-11-30 or any opening journal exists.
//
// Who may run it (§3.3, runbook): accounting_books_guard (0066) lets only the table OWNER change the
// row. On prod the migrator logs in with env/migrator.env, the Postgres container's superuser URL copied
// from admin.env before R1, the same login that created every table (so it is the owner). Here the
// scratch databases are migrated by the local superuser, which likewise owns what it creates: the
// "migrator is owner" shape of prod. A superuser that is not the owner, and the app role, are refused.
//
// Disposable databases of their own (clean upgrade; an October journal; an opening journal) and two
// throwaway roles (cluster-wide, random names, dropped afterwards).

const CLEAN_DATABASE = "ammari_scratch_migration_0068";
const OCTOBER_DATABASE = "ammari_scratch_migration_0068_october";
const OPENING_DATABASE = "ammari_scratch_migration_0068_opening";
const APP_ROLE = `ammari_scratch_app_${randomBytes(4).toString("hex")}`;
const APP_PASSWORD = randomBytes(24).toString("hex");
const OTHER_SUPERUSER = `ammari_scratch_super_${randomBytes(4).toString("hex")}`;
const BOOKS_START_UPDATE = `UPDATE "accounting_books" SET "books_start" = '2026-10-01' WHERE "id" = 1`;

type Client = ReturnType<typeof postgres>;
let clean: Client;
let october: Client;
let opening: Client;
let app: Client | undefined;
let upTo0067: string;
let upTo0068: string;

async function staffId(client: Client): Promise<string> {
  const [role] = await client`select id from roles where key = 'owner'`;
  const [staff] = await client`insert into staff_users (name, email, role_id) values ('Owner', ${`owner-${Math.random()}@example.test`}, ${role!.id}) returning id`;
  return staff!.id as string;
}

/** A balanced journal, committed. */
async function post(client: Client, staff: string, entryNo: string, entryDate: string, kind: "manual" | "opening" = "manual"): Promise<void> {
  await client.begin(async (tx) => {
    const [entry] = await tx`
      insert into journal_entries (entry_no, entry_date, kind, description, posted_by_staff_user_id)
      values (${entryNo}, ${entryDate}, ${kind}, 'Uji 0068', ${staff}) returning id`;
    await tx`insert into journal_lines (entry_id, line_no, account_code, debit) values (${entry!.id}, 1, '1-1501', 10)`;
    await tx`insert into journal_lines (entry_id, line_no, account_code, credit) values (${entry!.id}, 2, '3-1001', 10)`;
  });
}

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

const booksStart = async (client: Client) => (await client`select books_start::text as books_start from accounting_books`)[0]!.books_start as string;
const constraintDef = async (client: Client, name: string) =>
  ((await client`select pg_get_constraintdef(oid) as def from pg_constraint where conname = ${name}`)[0]?.def as string | undefined) ?? null;

/** The database's own error message from a migration run that must fail (drizzle wraps it as "Failed query"). */
async function refusal(client: Client): Promise<string> {
  try {
    await migrate(drizzle(client), { migrationsFolder: upTo0068 });
  } catch (error) {
    const cause = error instanceof Error ? (error.cause as { message?: string } | undefined) : undefined;
    return cause?.message ?? String(error);
  }
  throw new Error("migration 0068 ran although it had to refuse");
}

beforeAll(async () => {
  upTo0067 = migrationsUpTo(67);
  upTo0068 = migrationsUpTo(68);
  for (const database of [CLEAN_DATABASE, OCTOBER_DATABASE, OPENING_DATABASE]) await recreateScratchDatabase(database);
  clean = postgres(scratchUrl(CLEAN_DATABASE), { max: 2, onnotice: () => {} });
  october = postgres(scratchUrl(OCTOBER_DATABASE), { max: 2, onnotice: () => {} });
  opening = postgres(scratchUrl(OPENING_DATABASE), { max: 2, onnotice: () => {} });
  for (const client of [clean, october, opening]) await migrate(drizzle(client), { migrationsFolder: upTo0067 });

  // The previous release's December journal (the trial month, practice or real): kept as it is.
  await post(clean, await staffId(clean), "JU-202612-0001", "2026-12-05");
  // 0066 lowered the floor to 2026-10-01, so an October journal is possible before 0068 (by hand in
  // psql; no release before B writes one). 0068 must refuse rather than make it official silently.
  const octoberStaff = await staffId(october);
  await post(october, octoberStaff, "JU-202610-0001", "2026-10-20");
  await post(october, octoberStaff, "JU-202611-0001", "2026-11-30");
  // The old opening (dated the old cut-over 2027-01-01): the new CHECK would refuse it.
  await post(opening, await staffId(opening), "JU-202701-0001", "2027-01-01", "opening");

  await migrate(drizzle(clean), { migrationsFolder: upTo0068 });
}, 90_000);

afterAll(async () => {
  await app?.end();
  for (const client of [clean, october, opening]) await client?.end();
  for (const dir of [upTo0067, upTo0068]) if (dir) rmSync(dir, { recursive: true, force: true });
  for (const database of [CLEAN_DATABASE, OCTOBER_DATABASE, OPENING_DATABASE]) await dropScratchDatabase(database);
  const admin = postgres(scratchUrl(CLEAN_DATABASE).replace(/\/ammari_scratch_migration_0068$/, "/postgres"), { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop role if exists "${APP_ROLE}"`);
    await admin.unsafe(`drop role if exists "${OTHER_SUPERUSER}"`);
  } finally {
    await admin.end();
  }
});

describe("the upgrade", () => {
  test("books_start = 2026-10-01; the December journal is untouched", async () => {
    expect(await booksStart(clean)).toBe("2026-10-01");
    const rows = await clean`select entry_no, entry_date::text as entry_date from journal_entries order by entry_no`;
    expect(rows.map((row) => ({ ...row }))).toEqual([{ entry_no: "JU-202612-0001", entry_date: "2026-12-05" }]);
  });

  test("December 2026 can be closed (fiscal_periods_trial_month_open_check dropped)", async () => {
    expect(await constraintDef(clean, "fiscal_periods_trial_month_open_check")).toBeNull();
    const staff = await staffId(clean);
    await rolledBack(clean, async (tx) => {
      const [row] = await tx`
        insert into fiscal_periods (month, status, closed_at, closed_by_staff_user_id)
        values ('2026-12-01', 'closed', now(), ${staff}) returning status`;
      expect(row!.status).toBe("closed");
    });
  });

  test("the one opening journal (the 1 Oct in-kind contribution) is dated 2026-10-01, never 2027-01-01", async () => {
    expect(await constraintDef(clean, "journal_entries_opening_date_check")).toContain("'2026-10-01'");
    const staff = await staffId(clean);
    await expect(post(clean, staff, "JU-202701-0001", "2027-01-01", "opening")).rejects.toThrow(/journal_entries_opening_date_check/);
    await expect(post(clean, staff, "JU-202610-0002", "2026-10-02", "opening")).rejects.toThrow(/journal_entries_opening_date_check/);
    await rolledBack(clean, async (tx) => {
      const [entry] = await tx`
        insert into journal_entries (entry_no, entry_date, kind, description, posted_by_staff_user_id)
        values ('JU-202610-0001', '2026-10-01', 'opening', 'Setoran modal barang 1 Oktober 2026', ${staff}) returning entry_date::text as entry_date`;
      expect(entry!.entry_date).toBe("2026-10-01");
    });
  });

  test("the TikTok history floor is 1 Oct 2026 00:00 WIB", async () => {
    // Compared as an instant, whatever the session's TimeZone prints it as.
    const [row] = await clean`
      select (regexp_match(pg_get_constraintdef(oid), '''([^'']+)''::timestamp'))[1]::timestamptz = '2026-10-01T00:00:00+07:00'::timestamptz as floor_is_october
      from pg_constraint where conname = 'tiktok_backfills_from_floor_check'`;
    expect(row!.floor_is_october).toBe(true);
  });

  test("the journal floor stays 2026-10-01 (0066)", async () => {
    expect(await constraintDef(clean, "journal_entries_entry_date_floor_check")).toContain("'2026-10-01'");
  });
});

describe("refusals (runbook P1): the whole migration rolls back, the books start stays 2026-12-01", () => {
  test("journals dated 2026-10-01..2026-11-30 exist", async () => {
    expect(await refusal(october)).toMatch(/^0068 books_from_october: refusing .* 2 journal\(s\) dated 2026-10-01\.\.2026-11-30 and 0 opening journal\(s\) exist/);
    expect(await booksStart(october)).toBe("2026-12-01");
    expect(await constraintDef(october, "fiscal_periods_trial_month_open_check")).not.toBeNull();
    expect(await constraintDef(october, "journal_entries_opening_date_check")).toContain("'2027-01-01'");
  });

  test("an opening journal exists (reversed or not)", async () => {
    expect(await refusal(opening)).toMatch(/^0068 books_from_october: refusing .* 0 journal\(s\) dated 2026-10-01\.\.2026-11-30 and 1 opening journal\(s\) exist/);
    expect(await booksStart(opening)).toBe("2026-12-01");
  });
});

describe("who may move the books start (accounting_books_guard, 0066)", () => {
  test("the migrator as on prod: the login that created the table is its owner and a superuser, and its UPDATE passes", async () => {
    const [me] = await clean`
      select current_user::text as me, (select pg_get_userbyid(relowner)::text from pg_class where oid = 'accounting_books'::regclass) as owner,
             (select rolsuper from pg_roles where rolname = current_user) as superuser`;
    expect(me!.me).toBe(me!.owner);
    expect(me!.superuser).toBe(true);
    // 0068's own statement, re-run by the owner (it already ran inside the migration above).
    await rolledBack(clean, async (tx) => {
      const rows = await tx.unsafe(BOOKS_START_UPDATE + " RETURNING books_start::text AS books_start");
      expect(rows[0]!.books_start).toBe("2026-10-01");
    });
  });

  test("ammari_app is refused", async () => {
    await setupAppRole(clean, APP_ROLE, APP_PASSWORD);
    const url = new URL(scratchUrl(CLEAN_DATABASE));
    url.username = APP_ROLE;
    url.password = APP_PASSWORD;
    app = postgres(url.toString(), { max: 1, onnotice: () => {} });
    await expect(app.unsafe(BOOKS_START_UPDATE)).rejects.toThrow(/only the migrator may change accounting_books/);
    expect(await booksStart(clean)).toBe("2026-10-01");
  });

  test("owner only: a superuser that is NOT the owner is refused too (prod passes because its migrator login is the owner)", async () => {
    await clean.unsafe(`create role "${OTHER_SUPERUSER}" nologin superuser`);
    await rolledBack(clean, async (tx) => {
      await tx.unsafe(`set local role "${OTHER_SUPERUSER}"`);
      await expect(tx.unsafe(BOOKS_START_UPDATE)).rejects.toThrow(/only the migrator may change accounting_books/);
    });
  });
});

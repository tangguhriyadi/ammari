import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { FUNDING_ACCOUNT_MAPPINGS } from "../src/accounting/chart-of-accounts";
import { BUSINESS_EXPENSE_METHODS, PAID_FROM_SOURCES, SUPPLIER_PAYMENT_METHODS } from "../src/schema/constants";
import { dropScratchDatabase, migrationsFolder, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0067 ("Dibayar dari", docs/plans/books-from-october.md §3.2, session S2). Upgrades a database
// at 0066 holding the previous release's Oct-Dec records, then checks:
//   - the backfill (Oct-Nov expenses, payments and legacy purchases → owner_personal, voided ones too;
//     platform_balance and rows from 1 Dec stay NULL / get no row);
//   - prevent_money_out_mutation: everything 0038 refused is still refused; paid_from NULL → value at any
//     time (voided, closed month), value → value only while not voided and the month is open, never → NULL;
//   - the Bank Ammari floor (2026-10-09) on expenses, payments, legacy purchases and manual-order payments
//     on 1-1201; any method with any source except platform_balance (Q-10);
//   - legacy_purchase_funding and tiktok_payout_destinations guards;
//   - the 1-1201 rename (skipped when the name was edited, or when "Bank Ammari" is taken);
//   - the four mapping keys and their guard family.
//
// Three disposable databases of their own (the main one; 1-1201 renamed by the accountant; another
// account already called "Bank Ammari").

const MAIN_DATABASE = "ammari_scratch_migration_0067";
const EDITED_DATABASE = "ammari_scratch_migration_0067_edited";
const TAKEN_DATABASE = "ammari_scratch_migration_0067_taken";
const SHA = "a".repeat(64);

type Client = ReturnType<typeof postgres>;
type Tx = postgres.TransactionSql;
let main: Client;
let edited: Client;
let taken: Client;
let upTo0066: string;
let upTo0067: string;

const ids: Record<string, string> = {};
let staffId = "";
let purchaseId = "";
let supplierId = "";
let fabricId = "";
let accessoryId = "";
let sku = "";
let seq = 0;

/** Runs `body` in a transaction that is always rolled back. */
async function rolledBack(client: Client, body: (tx: Tx) => Promise<void>): Promise<void> {
  await client
    .begin(async (tx) => {
      await body(tx);
      throw new Error("rollback");
    })
    .catch((error: unknown) => {
      if (!(error instanceof Error && error.message === "rollback")) throw error;
    });
}

/** Expects `query` to be refused, inside a savepoint so the surrounding transaction stays usable. */
async function refuses(tx: Tx, query: (sp: Tx) => Promise<unknown>, message: RegExp): Promise<void> {
  await expect(tx.savepoint((sp) => query(sp))).rejects.toThrow(message);
}

async function proof(c: Client | Tx, purpose: "expense_proof" | "payment_proof"): Promise<string> {
  seq += 1;
  const [row] = await c`
    insert into private_files (purpose, storage_key, content_type, byte_size, sha256, original_filename,
      original_content_type, original_byte_size, original_sha256, uploaded_by_staff_user_id)
    values (${purpose}, ${`k/0067-${seq}.jpg`}, 'image/jpeg', 1000, ${SHA}, 'bukti.jpg', 'image/jpeg', 1000, ${SHA}, ${staffId})
    returning id`;
  return row!.id as string;
}

interface ExpenseInput {
  date: string;
  method?: string;
  paidFrom?: string | null;
  category?: string;
  channel?: string | null;
}

/** The previous release's insert (no paid_from columns) unless paidFrom is given. */
async function insertExpense(c: Client | Tx, input: ExpenseInput): Promise<string> {
  const file = await proof(c, "expense_proof");
  seq += 1;
  const no = `BYA-${input.date.slice(0, 4)}${input.date.slice(5, 7)}-${String(seq).padStart(3, "0")}`;
  const method = input.method ?? "transfer";
  const category = input.category ?? (method === "platform_balance" ? "ads_shopee" : "packaging");
  const channel = input.channel === undefined ? (category === "ads_shopee" ? "shopee" : null) : input.channel;
  if (input.paidFrom === undefined) {
    const [row] = await c`
      insert into business_expenses (expense_no, expense_date, category, amount, method, channel_id, proof_file_id, recorded_by_staff_user_id)
      values (${no}, ${input.date}, ${category}, 150000, ${method}, ${channel}, ${file}, ${staffId}) returning id`;
    return row!.id as string;
  }
  const [row] = await c`
    insert into business_expenses (expense_no, expense_date, category, amount, method, channel_id, proof_file_id, recorded_by_staff_user_id,
      paid_from, paid_from_set_at, paid_from_set_by_staff_user_id)
    values (${no}, ${input.date}, ${category}, 150000, ${method}, ${channel}, ${file}, ${staffId},
      ${input.paidFrom}, ${input.paidFrom === null ? null : new Date().toISOString()}, ${input.paidFrom === null ? null : staffId}) returning id`;
  return row!.id as string;
}

async function insertPayment(c: Client | Tx, input: { date: string; method?: string; paidFrom?: string }): Promise<string> {
  const file = await proof(c, "payment_proof");
  seq += 1;
  const no = `BYR-${input.date.slice(0, 4)}${input.date.slice(5, 7)}-${String(seq).padStart(3, "0")}`;
  const method = input.method ?? "transfer";
  if (input.paidFrom === undefined) {
    const [row] = await c`
      insert into supplier_payments (payment_no, target_type, purchase_id, supplier_id, supplier_name, paid_at, amount, method, proof_file_id, recorded_by_staff_user_id)
      values (${no}, 'purchase', ${purchaseId}, ${supplierId}, 'Toko Kain', ${input.date}, 1000, ${method}, ${file}, ${staffId}) returning id`;
    return row!.id as string;
  }
  const [row] = await c`
    insert into supplier_payments (payment_no, target_type, purchase_id, supplier_id, supplier_name, paid_at, amount, method, proof_file_id, recorded_by_staff_user_id,
      paid_from, paid_from_set_at, paid_from_set_by_staff_user_id)
    values (${no}, 'purchase', ${purchaseId}, ${supplierId}, 'Toko Kain', ${input.date}, 1000, ${method}, ${file}, ${staffId},
      ${input.paidFrom}, now(), ${staffId}) returning id`;
  return row!.id as string;
}

async function voidRow(c: Client | Tx, table: "business_expenses" | "supplier_payments", id: string): Promise<void> {
  await c.unsafe(`update ${table} set voided_at = now(), voided_by_staff_user_id = $1, void_reason = 'Salah input' where id = $2`, [staffId, id]);
}

async function legacyFabric(c: Client | Tx, purchasedAt: string): Promise<string> {
  const [row] = await c`
    insert into fabric_stock_movements (fabric_id, qty, value_amount, type, ref_type, purchased_at, supplier, created_by_staff_user_id)
    values (${fabricId}, 10, 1000000, 'purchase', 'manual', ${purchasedAt}, 'Toko Lama', ${staffId}) returning id`;
  return row!.id as string;
}

async function legacyAccessory(c: Client | Tx, purchasedAt: string): Promise<string> {
  const [row] = await c`
    insert into accessory_movements (accessory_id, qty, value_amount, type, ref_type, purchased_at, created_by_staff_user_id)
    values (${accessoryId}, 100, 50000, 'purchase', 'manual', ${purchasedAt}, ${staffId}) returning id`;
  return row!.id as string;
}

/** A manual (WhatsApp) order whose stock has left, so it may get a payment record (0053). */
async function soldManualOrder(c: Client | Tx): Promise<string> {
  seq += 1;
  const [order] = await c`
    insert into orders (channel_id, order_no, status, order_date, subtotal_amount, shipping_amount, discount_amount, total_amount)
    values ('whatsapp', ${`ORD-0067-${seq}`}, 'to_ship', now(), 259000, 0, 0, 259000) returning id`;
  const [item] = await c`insert into order_items (order_id, sku, qty, unit_price, unit_cost) values (${order!.id}, ${sku}, 1, 259000, 0) returning id`;
  await c`insert into stock_movements (sku, qty, value_amount, type, ref_type, ref_id) values (${sku}, -1, -100000, 'sale', 'order_item', ${item!.id})`;
  return order!.id as string;
}

async function payout(c: Client | Tx, paymentId: string, paidTime: string | null, createTime: string | null = null): Promise<void> {
  const [snapshot] = await c`
    insert into tiktok_finance_snapshots (kind, external_id, content_sha256, payload) values ('payment', ${paymentId}, ${SHA}, '{}'::jsonb) returning id`;
  await c`
    insert into tiktok_payouts (payment_id, amount, currency, status, create_time, paid_time, content_sha256, latest_snapshot_id, fetched_at)
    values (${paymentId}, 205000, 'IDR', 'PAID', ${createTime}, ${paidTime}, ${SHA}, ${snapshot!.id}, now())`;
}

async function closeMonth(c: Client | Tx, month: string): Promise<void> {
  await c`insert into fiscal_periods (month, status, closed_at, closed_by_staff_user_id) values (${month}, 'closed', now(), ${staffId})`;
}

async function setUpPreviousRelease(client: Client): Promise<void> {
  const [role] = await client`select id from roles where key = 'owner'`;
  const [staff] = await client`insert into staff_users (name, email, role_id) values ('Owner', ${`owner-${Math.random()}@example.test`}, ${role!.id}) returning id`;
  staffId = staff!.id as string;
  const [supplier] = await client`insert into suppliers (name) values ('Toko Kain') returning id`;
  supplierId = supplier!.id as string;
  const [purchase] = await client`
    insert into purchases (purchase_no, supplier_id, ordered_at, created_by_staff_user_id)
    values ('PO-202610-001', ${supplierId}, '2026-10-01', ${staffId}) returning id`;
  purchaseId = purchase!.id as string;
  const [fabric] = await client`insert into fabrics (name) values ('Katun 0067') returning id`;
  fabricId = fabric!.id as string;
  const [accessory] = await client`insert into accessories (name) values ('Kancing 0067') returning id`;
  accessoryId = accessory!.id as string;
  const [color] = await client`insert into fabric_colors (fabric_id, name) values (${fabricId}, 'Hitam') returning id`;
  const [product] = await client`
    insert into products (name, code, slug, fabric_id, closure, size_mode, base_price)
    values ('Gamis 0067', 'G0067', 'gamis-0067', ${fabricId}, 'front_zip', 'sized', 259000) returning id`;
  sku = "G0067-HITAM-M";
  await client`insert into product_variants (sku, product_id, fabric_id, fabric_color_id, closure, size) values (${sku}, ${product!.id}, ${fabricId}, ${color!.id}, 'front_zip', 'M')`;
  await client`insert into stock_movements (sku, qty, value_amount, type, ref_type) values (${sku}, 50, 5000000, 'production', 'manual')`;

  // Expenses as the previous release wrote them (no paid_from).
  ids.expOct = await insertExpense(client, { date: "2026-10-05", method: "transfer" });
  ids.expOctVoided = await insertExpense(client, { date: "2026-10-06", method: "cash" });
  await voidRow(client, "business_expenses", ids.expOctVoided);
  ids.expOct08 = await insertExpense(client, { date: "2026-10-08", method: "cash" });
  ids.expNov = await insertExpense(client, { date: "2026-11-30", method: "card" });
  ids.expNovPlatform = await insertExpense(client, { date: "2026-11-10", method: "platform_balance" });
  ids.expDec = await insertExpense(client, { date: "2026-12-01", method: "transfer" });
  ids.expDecVoided = await insertExpense(client, { date: "2026-12-02", method: "transfer" });
  await voidRow(client, "business_expenses", ids.expDecVoided);

  ids.payOct = await insertPayment(client, { date: "2026-10-06", method: "transfer" });
  ids.payOctVoided = await insertPayment(client, { date: "2026-10-07", method: "cash" });
  await voidRow(client, "supplier_payments", ids.payOctVoided);
  ids.payNov = await insertPayment(client, { date: "2026-11-15", method: "cash" });
  ids.payDec = await insertPayment(client, { date: "2026-12-03", method: "transfer" });

  // Legacy purchases (one voided by a purchase_void row), plus rows that are not legacy purchases.
  ids.legacyFabric = await legacyFabric(client, "2026-10-03");
  ids.legacyAccessoryVoided = await legacyAccessory(client, "2026-10-04");
  await client`
    insert into accessory_movements (accessory_id, qty, value_amount, type, ref_type, voids_movement_id, created_by_staff_user_id)
    values (${accessoryId}, -100, -50000, 'purchase_void', 'manual', ${ids.legacyAccessoryVoided}, ${staffId})`;
  await client`update accessory_movements set voided_at = now(), voided_by_staff_user_id = ${staffId} where id = ${ids.legacyAccessoryVoided}`;
  ids.legacyFabricDec = await legacyFabric(client, "2026-12-04");
  const [receiptRow] = await client`
    insert into fabric_stock_movements (fabric_id, qty, value_amount, type, ref_type, ref_id, purchased_at, created_by_staff_user_id)
    values (${fabricId}, 1, 100, 'purchase', 'goods_receipt', 'receipt-item-0067', '2026-10-10', ${staffId}) returning id`;
  ids.receiptFabric = receiptRow!.id as string;
  const [adjustment] = await client`
    insert into fabric_stock_movements (fabric_id, qty, value_amount, type, ref_type, reason, created_by_staff_user_id)
    values (${fabricId}, -1, -100000, 'adjustment', 'manual', 'damaged', ${staffId}) returning id`;
  ids.adjustmentFabric = adjustment!.id as string;

  // A manual-order payment recorded on 1-1201 before the account existed (pre-check P1 lists such rows;
  // the migration leaves it as it is).
  ids.orderEarlyBank = await soldManualOrder(client);
  await client`
    insert into order_manual_payments (order_id, method, cash_account_code, paid_on, recorded_by_staff_user_id)
    values (${ids.orderEarlyBank}, 'transfer', '1-1201', '2026-10-05', ${staffId})`;

  await payout(client, "pay-oct", "2026-10-20T03:00:00Z");
  await payout(client, "pay-nov", "2026-11-30T18:00:00Z"); // 1 Dec 01:00 in Jakarta
  await payout(client, "pay-created-only", null, "2026-10-21T03:00:00Z");
}

beforeAll(async () => {
  upTo0066 = migrationsUpTo(66);
  upTo0067 = migrationsUpTo(67);
  for (const database of [MAIN_DATABASE, EDITED_DATABASE, TAKEN_DATABASE]) await recreateScratchDatabase(database);
  main = postgres(scratchUrl(MAIN_DATABASE), { max: 3, onnotice: () => {} });
  edited = postgres(scratchUrl(EDITED_DATABASE), { max: 1, onnotice: () => {} });
  taken = postgres(scratchUrl(TAKEN_DATABASE), { max: 1, onnotice: () => {} });
  for (const client of [main, edited, taken]) await migrate(drizzle(client), { migrationsFolder: upTo0066 });

  await edited`update accounts set name = 'Bank BCA' where code = '1-1201'`;
  await taken`insert into accounts (code, name, type, normal_balance, parent_code) values ('1-1202', 'Bank Ammari', 'asset', 'debit', '1-1200')`;
  await setUpPreviousRelease(main);

  for (const client of [main, edited, taken]) await migrate(drizzle(client), { migrationsFolder: upTo0067 });
}, 120_000);

afterAll(async () => {
  await main?.end();
  await edited?.end();
  await taken?.end();
  for (const dir of [upTo0066, upTo0067]) if (dir) rmSync(dir, { recursive: true, force: true });
  for (const database of [MAIN_DATABASE, EDITED_DATABASE, TAKEN_DATABASE]) await dropScratchDatabase(database);
});

const funding = async (table: "business_expenses" | "supplier_payments", id: string) => {
  const [row] = await main.unsafe(
    `select paid_from, paid_from_set_at is not null as stamped, paid_from_set_by_staff_user_id as set_by from ${table} where id = $1`,
    [id],
  );
  return { ...row };
};

describe("upgrade from 0066", () => {
  test("every constraint is validated; the new tables have their triggers", async () => {
    const [{ invalid }] = (await main`select count(*)::int as invalid from pg_constraint where not convalidated`) as unknown as [{ invalid: number }];
    expect(invalid).toBe(0);
    const triggers = async (table: string) =>
      (await main`select tgname from pg_trigger where tgrelid = ${table}::regclass and not tgisinternal order by tgname`).map((row) => row.tgname);
    expect(await triggers("business_expenses")).toEqual(expect.arrayContaining(["business_expenses_paid_from_insert", "prevent_business_expense_mutation"]));
    expect(await triggers("supplier_payments")).toEqual(expect.arrayContaining(["prevent_supplier_payment_mutation", "supplier_payments_paid_from_insert"]));
    expect(await triggers("legacy_purchase_funding")).toEqual(["legacy_purchase_funding_guard"]);
    expect(await triggers("tiktok_payout_destinations")).toEqual(["tiktok_payout_destinations_guard"]);
    // prevent_voidable_record_mutation stays for purchase_attachments.
    const [{ fn }] = (await main`
      select p.proname as fn from pg_trigger t join pg_proc p on p.oid = t.tgfoid
      where t.tgrelid = 'purchase_attachments'::regclass and t.tgname = 'prevent_purchase_attachment_mutation'`) as unknown as [{ fn: string }];
    expect(fn).toBe("prevent_voidable_record_mutation");
  });

  test("backfill: Oct-Nov expenses → owner_personal (voided too, set_by NULL); platform_balance and December stay NULL", async () => {
    for (const id of [ids.expOct, ids.expOctVoided, ids.expOct08, ids.expNov]) {
      expect(await funding("business_expenses", id!)).toEqual({ paid_from: "owner_personal", stamped: true, set_by: null });
    }
    for (const id of [ids.expNovPlatform, ids.expDec, ids.expDecVoided]) {
      expect(await funding("business_expenses", id!)).toEqual({ paid_from: null, stamped: false, set_by: null });
    }
    const counts = await main`
      select (expense_date < '2026-12-01') as before_dec, method = 'platform_balance' as platform, paid_from, count(*)::int as n
      from business_expenses group by 1, 2, 3 order by 1, 2, 3`;
    expect(counts.map((row) => ({ ...row }))).toEqual([
      { before_dec: false, platform: false, paid_from: null, n: 2 },
      { before_dec: true, platform: false, paid_from: "owner_personal", n: 4 },
      { before_dec: true, platform: true, paid_from: null, n: 1 },
    ]);
  });

  test("backfill: Oct-Nov payments → owner_personal (voided too); December stays NULL", async () => {
    for (const id of [ids.payOct, ids.payOctVoided, ids.payNov]) {
      expect(await funding("supplier_payments", id!)).toEqual({ paid_from: "owner_personal", stamped: true, set_by: null });
    }
    expect(await funding("supplier_payments", ids.payDec!)).toEqual({ paid_from: null, stamped: false, set_by: null });
  });

  test("backfill: one legacy_purchase_funding row per legacy purchase before 1 Dec, voided included; none for receipts, adjustments, voids or December", async () => {
    const rows = await main`
      select fabric_stock_movement_id as fabric, accessory_movement_id as accessory, paid_from, set_by_staff_user_id as set_by
      from legacy_purchase_funding order by created_at, fabric_stock_movement_id nulls last`;
    expect(rows.map((row) => ({ ...row })).sort((a, b) => String(a.fabric).localeCompare(String(b.fabric)))).toEqual(
      [
        { fabric: ids.legacyFabric, accessory: null, paid_from: "owner_personal", set_by: null },
        { fabric: null, accessory: ids.legacyAccessoryVoided, paid_from: "owner_personal", set_by: null },
      ].sort((a, b) => String(a.fabric).localeCompare(String(b.fabric))),
    );
  });

  test("the previous release keeps working: its inserts (no new columns) and voids", async () => {
    await rolledBack(main, async (tx) => {
      const expense = await insertExpense(tx, { date: "2026-12-10", method: "cash" });
      await voidRow(tx, "business_expenses", expense);
      const payment = await insertPayment(tx, { date: "2026-12-10", method: "cash" });
      await voidRow(tx, "supplier_payments", payment);
      const order = await soldManualOrder(tx);
      await tx`
        insert into order_manual_payments (order_id, method, cash_account_code, paid_on, recorded_by_staff_user_id)
        values (${order}, 'transfer', '1-1201', '2026-12-10', ${staffId})`;
      await tx`update order_manual_payments set method = 'card' where order_id = ${order}`;
    });
  });

  test("re-running the migrator applies nothing; the data statements are idempotent", async () => {
    await migrate(drizzle(main), { migrationsFolder: upTo0067 });
    const statements = readFileSync(path.join(migrationsFolder, "0067_money_out_paid_from.sql"), "utf8")
      .split("--> statement-breakpoint")
      .filter((part) => /^\s*(?:--[^\n]*\n\s*)*(INSERT INTO|UPDATE) "/m.test(part));
    expect(statements.length).toBeGreaterThanOrEqual(5);
    const snapshot = async () => ({
      expenses: await main`select id, paid_from, paid_from_set_at from business_expenses order by id`,
      payments: await main`select id, paid_from, paid_from_set_at from supplier_payments order by id`,
      legacy: await main`select fabric_stock_movement_id, accessory_movement_id, paid_from, set_at from legacy_purchase_funding order by id`,
      mappings: await main`select mapping_key, account_code from account_mappings order by mapping_key`,
      accounts: await main`select code, name::text from accounts order by code`,
    });
    const before = await snapshot();
    await main.begin(async (tx) => {
      for (const statement of statements) await tx.unsafe(statement);
    });
    expect(await snapshot()).toEqual(before);
  });
});

describe("prevent_money_out_mutation", () => {
  test("every column outside paid_from and the void stamp is still refused (expenses and payments)", async () => {
    for (const table of ["business_expenses", "supplier_payments"] as const) {
      const columns = (
        await main`select column_name from information_schema.columns where table_schema = 'public' and table_name = ${table} order by ordinal_position`
      ).map((row) => row.column_name as string);
      const allowed = ["paid_from", "paid_from_set_at", "paid_from_set_by_staff_user_id", "voided_at", "voided_by_staff_user_id", "void_reason"];
      const target = table === "business_expenses" ? ids.expNov! : ids.payNov!;
      let tried = 0;
      for (const column of columns.filter((name) => !allowed.includes(name))) {
        // Another row's different value, so the UPDATE really changes the column.
        const [other] = await main.unsafe(
          `select ${column}::text as value from ${table} where ${column} is distinct from (select ${column} from ${table} where id = $1) and ${column} is not null limit 1`,
          [target],
        );
        if (!other) continue;
        tried += 1;
        await rolledBack(main, async (tx) => {
          await expect(
            tx.unsafe(`update ${table} set ${column} = (select ${column} from ${table} where ${column}::text = $1 limit 1) where id = $2`, [other.value, target]),
          ).rejects.toThrow(/append-only/);
        });
      }
      expect(tried).toBeGreaterThanOrEqual(table === "business_expenses" ? 8 : 6);
      await rolledBack(main, async (tx) => {
        await expect(tx.unsafe(`delete from ${table} where id = $1`, [target])).rejects.toThrow(/append-only; rows are never deleted/);
      });
    }
  });

  test("a voided record still refuses every change but a NULL → value fill", async () => {
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update business_expenses set void_reason = 'Lain' where id = ${ids.expOctVoided!}`, /already been voided/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update business_expenses set paid_from = 'cash', paid_from_set_at = now(), paid_from_set_by_staff_user_id = ${staffId} where id = ${ids.expOctVoided!}`, 
        /already been voided/,
      );
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update supplier_payments set paid_from = 'cash', paid_from_set_at = now() where id = ${ids.payOctVoided!}`, /already been voided/);
    });
    // NULL → value on a voided record (a late fill): allowed.
    await rolledBack(main, async (tx) => {
      const [row] = await tx`
        update business_expenses set paid_from = 'cash', paid_from_set_at = now(), paid_from_set_by_staff_user_id = ${staffId}
        where id = ${ids.expDecVoided!} returning paid_from`;
      expect(row!.paid_from).toBe("cash");
    });
    // ...but not together with another column.
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update business_expenses set paid_from = 'cash', paid_from_set_at = now(), note = 'x' where id = ${ids.expDecVoided!}`, /already been voided/);
    });
  });

  test("value → value while open and not voided; never back to NULL; voiding and changing at once is refused", async () => {
    await rolledBack(main, async (tx) => {
      const [row] = await tx`
        update business_expenses set paid_from = 'cash', paid_from_set_at = now(), paid_from_set_by_staff_user_id = ${staffId}
        where id = ${ids.expNov!} returning paid_from`;
      expect(row!.paid_from).toBe("cash");
      const [payment] = await tx`
        update supplier_payments set paid_from = 'bank', paid_from_set_at = now(), paid_from_set_by_staff_user_id = ${staffId}
        where id = ${ids.payNov!} returning paid_from`;
      expect(payment!.paid_from).toBe("bank");
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update business_expenses set paid_from = null, paid_from_set_at = null, paid_from_set_by_staff_user_id = null where id = ${ids.expNov!}`, /never cleared/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update supplier_payments set paid_from = null, paid_from_set_at = null where id = ${ids.payNov!}`, /never cleared/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update business_expenses set paid_from = 'cash', paid_from_set_at = now(), voided_at = now(), voided_by_staff_user_id = ${staffId}, void_reason = 'x'
           where id = ${ids.expNov!}`, /voided record/);
    });
    // The void alone, and a fill together with a void, stay allowed.
    await rolledBack(main, async (tx) => {
      await voidRow(tx, "business_expenses", ids.expNov!);
      await tx`
        update business_expenses set paid_from = 'bank', paid_from_set_at = now(), voided_at = now(), voided_by_staff_user_id = ${staffId}, void_reason = 'x'
        where id = ${ids.expDec!}`;
    });
  });

  test("a closed month refuses a change but still accepts a NULL → value fill", async () => {
    await rolledBack(main, async (tx) => {
      await closeMonth(tx, "2026-10-01");
      await refuses(tx, (sp) => sp`update business_expenses set paid_from = 'cash', paid_from_set_at = now(), paid_from_set_by_staff_user_id = ${staffId} where id = ${ids.expOct!}`, /2026-10 is closed/);
      await refuses(tx, (sp) => sp`update supplier_payments set paid_from = 'cash', paid_from_set_at = now(), paid_from_set_by_staff_user_id = ${staffId} where id = ${ids.payOct!}`, /2026-10 is closed/);
      // Even only re-stamping the same value is a change.
      await refuses(tx, (sp) => sp`update business_expenses set paid_from_set_by_staff_user_id = ${staffId} where id = ${ids.expOct!}`, /2026-10 is closed/);
      // November is open.
      await tx`update business_expenses set paid_from = 'cash', paid_from_set_at = now(), paid_from_set_by_staff_user_id = ${staffId} where id = ${ids.expNov!}`;
      // A record the previous release inserts into the closed month (NULL) can still be filled.
      const late = await insertExpense(tx, { date: "2026-10-20", method: "cash" });
      await tx`update business_expenses set paid_from = 'owner_personal', paid_from_set_at = now(), paid_from_set_by_staff_user_id = ${staffId} where id = ${late}`;
      // The void stamp is unaffected by the close (as before 0067).
      await voidRow(tx, "business_expenses", ids.expOct!);
    });
  });

  test("a change is refused outside READ COMMITTED (the closed-month read must see the latest close)", async () => {
    await rolledBack(main, async (tx) => {
      await tx`set transaction isolation level repeatable read`;
      await refuses(tx, (sp) => sp`update business_expenses set paid_from = 'cash', paid_from_set_at = now(), paid_from_set_by_staff_user_id = ${staffId} where id = ${ids.expNov!}`, /READ COMMITTED/);
    });
  });
});

describe("Bank Ammari floor (opened 2026-10-09)", () => {
  test("expenses: refused before 9 Oct on insert and fill or change, accepted on 9 Oct", async () => {
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => insertExpense(sp, { date: "2026-10-08", method: "transfer", paidFrom: "bank" }), /Bank Ammari.*2026-10-09/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update business_expenses set paid_from = 'bank', paid_from_set_at = now(), paid_from_set_by_staff_user_id = ${staffId} where id = ${ids.expOct08!}`, /Bank Ammari/);
    });
    await rolledBack(main, async (tx) => {
      const id = await insertExpense(tx, { date: "2026-10-09", method: "transfer", paidFrom: "bank" });
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      const early = await insertExpense(tx, { date: "2026-10-01", method: "cash" });
      await refuses(tx, (sp) => sp`update business_expenses set paid_from = 'bank', paid_from_set_at = now(), paid_from_set_by_staff_user_id = ${staffId} where id = ${early}`, /Bank Ammari/);
    });
  });

  test("payments: refused before 9 Oct, accepted on 9 Oct", async () => {
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => insertPayment(sp, { date: "2026-10-08", paidFrom: "bank" }), /Bank Ammari/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update supplier_payments set paid_from = 'bank', paid_from_set_at = now(), paid_from_set_by_staff_user_id = ${staffId} where id = ${ids.payOct!}`, /Bank Ammari/);
    });
    await rolledBack(main, async (tx) => {
      await insertPayment(tx, { date: "2026-10-09", paidFrom: "bank" });
      await insertPayment(tx, { date: "2026-10-08", paidFrom: "owner_personal" });
      await insertPayment(tx, { date: "2026-10-08", paidFrom: "cash" });
    });
  });

  test("legacy purchases: refused before 9 Oct, accepted on 9 Oct", async () => {
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update legacy_purchase_funding set paid_from = 'bank', set_at = now(), set_by_staff_user_id = ${staffId} where fabric_stock_movement_id = ${ids.legacyFabric!}`, /Bank Ammari/);
    });
    await rolledBack(main, async (tx) => {
      const early = await legacyAccessory(tx, "2026-10-08");
      await refuses(tx, (sp) => sp`insert into legacy_purchase_funding (accessory_movement_id, paid_from, set_by_staff_user_id) values (${early}, 'bank', ${staffId})`, 
        /Bank Ammari/,
      );
    });
    await rolledBack(main, async (tx) => {
      const onTheDay = await legacyFabric(tx, "2026-10-09");
      await tx`insert into legacy_purchase_funding (fabric_stock_movement_id, paid_from, set_by_staff_user_id) values (${onTheDay}, 'bank', ${staffId})`;
    });
  });

  test("manual-order payments: 1-1201 refused before 9 Oct unless received into the owner's account; accepted on 9 Oct", async () => {
    await rolledBack(main, async (tx) => {
      const order = await soldManualOrder(tx);
      await refuses(tx, (sp) => sp`insert into order_manual_payments (order_id, method, cash_account_code, paid_on, recorded_by_staff_user_id) values (${order}, 'transfer', '1-1201', '2026-10-08', ${staffId})`, /Bank Ammari/);
    });
    await rolledBack(main, async (tx) => {
      const order = await soldManualOrder(tx);
      await tx`
        insert into order_manual_payments (order_id, method, cash_account_code, paid_on, recorded_by_staff_user_id, received_into)
        values (${order}, 'transfer', '1-1201', '2026-10-08', ${staffId}, 'owner_personal')`;
      // Clearing received_into would leave 1-1201 before 9 Oct.
      await refuses(tx, (sp) => sp`update order_manual_payments set received_into = null where order_id = ${order}`, /Bank Ammari/);
      await tx`update order_manual_payments set received_into = null, cash_account_code = '1-1101' where order_id = ${order}`;
      await refuses(tx, (sp) => sp`update order_manual_payments set cash_account_code = '1-1201' where order_id = ${order}`, /Bank Ammari/);
    });
    await rolledBack(main, async (tx) => {
      const order = await soldManualOrder(tx);
      await tx`
        insert into order_manual_payments (order_id, method, cash_account_code, paid_on, recorded_by_staff_user_id)
        values (${order}, 'transfer', '1-1201', '2026-10-09', ${staffId})`;
      await refuses(tx, (sp) => sp`update order_manual_payments set paid_on = '2026-10-08' where order_id = ${order}`, /Bank Ammari/);
      await refuses(tx, (sp) => sp`update order_manual_payments set received_into = 'elsewhere' where order_id = ${order}`, /received_into_check/);
    });
    // The row recorded before 0067 stays, and an edit that does not touch account, date or destination still works.
    await rolledBack(main, async (tx) => {
      await tx`update order_manual_payments set method = 'card' where order_id = ${ids.orderEarlyBank!}`;
      await tx`update order_manual_payments set received_into = 'owner_personal' where order_id = ${ids.orderEarlyBank!}`;
    });
  });
});

describe("method and source (Q-10)", () => {
  test("any expense method with any source, except platform_balance, which never has one", async () => {
    await rolledBack(main, async (tx) => {
      for (const method of BUSINESS_EXPENSE_METHODS.filter((value) => value !== "platform_balance")) {
        for (const source of PAID_FROM_SOURCES) await insertExpense(tx, { date: "2026-10-09", method, paidFrom: source });
      }
      await insertExpense(tx, { date: "2026-10-09", method: "platform_balance", paidFrom: null });
    });
    for (const source of PAID_FROM_SOURCES) {
      await rolledBack(main, async (tx) => {
        await refuses(tx, (sp) => insertExpense(sp, { date: "2026-10-10", method: "platform_balance", paidFrom: source }), 
          /business_expenses_platform_balance_paid_from_check/,
        );
      });
    }
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update business_expenses set paid_from = 'cash', paid_from_set_at = now(), paid_from_set_by_staff_user_id = ${staffId} where id = ${ids.expNovPlatform!}`, /platform_balance_paid_from_check/);
    });
  });

  test("any payment method with any source", async () => {
    await rolledBack(main, async (tx) => {
      for (const method of SUPPLIER_PAYMENT_METHODS) for (const source of PAID_FROM_SOURCES) await insertPayment(tx, { date: "2026-10-09", method, paidFrom: source });
    });
  });

  test("the CHECKs: a known source, and a source always stamped", async () => {
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => insertExpense(sp, { date: "2026-10-10", paidFrom: "loan" }), /business_expenses_paid_from_check/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update business_expenses set paid_from = 'cash' where id = ${ids.expDec!}`, /business_expenses_paid_from_stamp_check/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update supplier_payments set paid_from = 'cash' where id = ${ids.payDec!}`, /supplier_payments_paid_from_stamp_check/);
    });
  });
});

describe("legacy_purchase_funding", () => {
  test("only a legacy purchase row may be a target, exactly one, once", async () => {
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`insert into legacy_purchase_funding (fabric_stock_movement_id, paid_from) values (${ids.receiptFabric!}, 'cash')`, /not a legacy purchase/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`insert into legacy_purchase_funding (fabric_stock_movement_id, paid_from) values (${ids.adjustmentFabric!}, 'cash')`, /not a legacy purchase/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`insert into legacy_purchase_funding (fabric_stock_movement_id, paid_from) values (${ids.legacyFabric!}, 'cash')`, /unique/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`insert into legacy_purchase_funding (fabric_stock_movement_id, accessory_movement_id, paid_from) values (${ids.legacyFabricDec!}, ${ids.legacyAccessoryVoided!}, 'cash')`, /exactly_one_target_check/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`insert into legacy_purchase_funding (paid_from) values ('cash')`, /exactly_one_target_check/);
    });
    await rolledBack(main, async (tx) => {
      // December's legacy row got no default; it can get its row now.
      await tx`insert into legacy_purchase_funding (fabric_stock_movement_id, paid_from, set_by_staff_user_id) values (${ids.legacyFabricDec!}, 'bank', ${staffId})`;
    });
  });

  test("a change while open; never on a voided purchase, a closed month, the target, or a delete", async () => {
    await rolledBack(main, async (tx) => {
      const [row] = await tx`
        update legacy_purchase_funding set paid_from = 'cash', set_at = now(), set_by_staff_user_id = ${staffId}
        where fabric_stock_movement_id = ${ids.legacyFabric!} returning paid_from`;
      expect(row!.paid_from).toBe("cash");
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update legacy_purchase_funding set paid_from = 'cash', set_at = now() where accessory_movement_id = ${ids.legacyAccessoryVoided!}`, /voided/);
    });
    await rolledBack(main, async (tx) => {
      await closeMonth(tx, "2026-10-01");
      await refuses(tx, (sp) => sp`update legacy_purchase_funding set paid_from = 'cash', set_at = now() where fabric_stock_movement_id = ${ids.legacyFabric!}`, /2026-10 is closed/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update legacy_purchase_funding set fabric_stock_movement_id = ${ids.legacyFabricDec!} where fabric_stock_movement_id = ${ids.legacyFabric!}`, /only paid_from/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`delete from legacy_purchase_funding where fabric_stock_movement_id = ${ids.legacyFabric!}`, /never deleted/);
    });
  });
});

describe("tiktok_payout_destinations", () => {
  test("set, remove and set again while the month is open; one active row; no delete, no other change", async () => {
    await rolledBack(main, async (tx) => {
      const [first] = await tx`insert into tiktok_payout_destinations (payment_id, destination, set_by_staff_user_id) values ('pay-oct', 'owner_personal', ${staffId}) returning id`;
      await refuses(tx, (sp) => sp`insert into tiktok_payout_destinations (payment_id, destination, set_by_staff_user_id) values ('pay-oct', 'owner_personal', ${staffId})`, 
        /active_payment_id_key/,
      );
      await refuses(tx, (sp) => sp`update tiktok_payout_destinations set set_at = now() - interval '1 day' where id = ${first!.id}`, /only the removal stamp/);
      await refuses(tx, (sp) => sp`delete from tiktok_payout_destinations where id = ${first!.id}`, /never deleted/);
      await tx`update tiktok_payout_destinations set removed_at = now(), removed_by_staff_user_id = ${staffId} where id = ${first!.id}`;
      await refuses(tx, (sp) => sp`update tiktok_payout_destinations set removed_at = now() + interval '1 minute' where id = ${first!.id}`, /already removed/);
      await tx`insert into tiktok_payout_destinations (payment_id, destination, set_by_staff_user_id) values ('pay-oct', 'owner_personal', ${staffId})`;
      await refuses(tx, (sp) => sp`insert into tiktok_payout_destinations (payment_id, destination, set_by_staff_user_id) values ('pay-oct-x', 'owner_personal', ${staffId})`, 
        /foreign key/,
      );
      await refuses(
        tx,
        (sp) => sp`insert into tiktok_payout_destinations (payment_id, destination, set_by_staff_user_id, removed_at, removed_by_staff_user_id)
          values ('pay-nov', 'owner_personal', ${staffId}, now(), ${staffId})`,
        /never already removed/,
      );
      await refuses(tx, (sp) => sp`insert into tiktok_payout_destinations (payment_id, destination, set_by_staff_user_id) values ('pay-nov', 'bank', ${staffId})`, 
        /destination_check/,
      );
    });
  });

  test("adding and removing are refused once the payout's Jakarta month is closed", async () => {
    await rolledBack(main, async (tx) => {
      const [nov] = await tx`insert into tiktok_payout_destinations (payment_id, destination, set_by_staff_user_id) values ('pay-oct', 'owner_personal', ${staffId}) returning id`;
      await closeMonth(tx, "2026-10-01");
      await refuses(tx, (sp) => sp`update tiktok_payout_destinations set removed_at = now(), removed_by_staff_user_id = ${staffId} where id = ${nov!.id}`, 
        /2026-10 is closed/,
      );
      // Dated by create_time when TikTok has not reported paid_time yet.
      await refuses(tx, (sp) => sp`insert into tiktok_payout_destinations (payment_id, destination, set_by_staff_user_id) values ('pay-created-only', 'owner_personal', ${staffId})`, 
        /2026-10 is closed/,
      );
    });
    await rolledBack(main, async (tx) => {
      // 30 Nov 18:00 UTC is 1 Dec in Jakarta: November's close does not lock it.
      await closeMonth(tx, "2026-11-01");
      await tx`insert into tiktok_payout_destinations (payment_id, destination, set_by_staff_user_id) values ('pay-nov', 'owner_personal', ${staffId})`;
    });
  });
});

describe("1-1201 rename", () => {
  test("Bank utama becomes Bank Ammari", async () => {
    const [row] = await main`select name::text as name from accounts where code = '1-1201'`;
    expect(row!.name).toBe("Bank Ammari");
  });

  test("a name the accountant already edited is kept", async () => {
    const [row] = await edited`select name::text as name from accounts where code = '1-1201'`;
    expect(row!.name).toBe("Bank BCA");
  });

  test("when another account already holds the name, the rename is skipped and the migration still applies", async () => {
    const rows = await taken`select code, name::text as name from accounts where code in ('1-1201', '1-1202') order by code`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { code: "1-1201", name: "Bank utama" },
      { code: "1-1202", name: "Bank Ammari" },
    ]);
    const [{ applied }] = (await taken`select count(*)::int as applied from drizzle.__drizzle_migrations`) as unknown as [{ applied: number }];
    const journal = JSON.parse(readFileSync(path.join(upTo0067, "meta", "_journal.json"), "utf8")) as { entries: unknown[] };
    expect(applied).toBe(journal.entries.length);
  });
});

describe("mapping keys", () => {
  test("the four keys point at Bank Ammari, Kas tunai, Modal pemilik and Prive", async () => {
    const rows = await main`
      select mapping_key, account_code from account_mappings where mapping_key like 'paid_from.%' or mapping_key like 'received_into.%' order by mapping_key`;
    expect(rows.map((row) => ({ ...row }))).toEqual(
      [...FUNDING_ACCOUNT_MAPPINGS]
        .map((mapping) => ({ mapping_key: mapping.mappingKey, account_code: mapping.accountCode }))
        .sort((a, b) => (a.mapping_key < b.mapping_key ? -1 : 1)),
    );
    expect(rows.map((row) => [row.mapping_key, row.account_code])).toEqual([
      ["paid_from.bank", "1-1201"],
      ["paid_from.cash", "1-1101"],
      ["paid_from.owner_personal", "3-1001"],
      ["received_into.owner_personal", "3-1002"],
    ]);
  });

  test("the guard family: paid_from.bank/cash only Kas & Bank, owner keys only equity, never 1-15xx", async () => {
    const refused: [string, string, RegExp][] = [
      ["paid_from.bank", "1-1501", /cash or bank/],
      ["paid_from.cash", "3-1001", /cash or bank/],
      ["paid_from.cash", "6-2901", /cash or bank/],
      ["paid_from.owner_personal", "1-1501", /equity/],
      ["paid_from.owner_personal", "1-1201", /equity/],
      ["paid_from.owner_personal", "2-1101", /equity/],
      ["received_into.owner_personal", "1-1502", /equity/],
      ["received_into.owner_personal", "6-2901", /equity/],
      ["received_into.owner_personal", "1-1101", /equity/],
    ];
    for (const [key, code, message] of refused) {
      await rolledBack(main, async (tx) => {
        await refuses(tx, (sp) => sp`update account_mappings set account_code = ${code} where mapping_key = ${key}`, message);
      });
      await rolledBack(main, async (tx) => {
        await tx`delete from account_mappings where mapping_key = ${key}`;
        await refuses(tx, (sp) => sp`insert into account_mappings (mapping_key, account_code) values (${key}, ${code})`, message);
      });
    }
    await rolledBack(main, async (tx) => {
      await tx`update account_mappings set account_code = '3-1002' where mapping_key = 'paid_from.owner_personal'`;
      await tx`update account_mappings set account_code = '3-1001' where mapping_key = 'received_into.owner_personal'`;
      await tx`update account_mappings set account_code = '1-1101' where mapping_key = 'paid_from.bank'`;
      await tx`update account_mappings set account_code = '1-1201' where mapping_key = 'paid_from.cash'`;
    });
  });

  test("the earlier families are unchanged", async () => {
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update account_mappings set account_code = '1-1501' where mapping_key = 'expense.category.packaging'`, /inventory/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update account_mappings set account_code = '3-1001' where mapping_key = 'cash.tiktok_payout'`, /cash or bank/);
    });
    await rolledBack(main, async (tx) => {
      await refuses(tx, (sp) => sp`update account_mappings set account_code = '1-1101' where mapping_key = 'revenue.channel.shopee'`, /revenue account/);
    });
  });

  test("the edited and taken databases got their mappings too", async () => {
    for (const client of [edited, taken]) {
      const [{ count }] = (await client`select count(*)::int as count from account_mappings where mapping_key like 'paid_from.%' or mapping_key like 'received_into.%'`) as unknown as [
        { count: number },
      ];
      expect(count).toBe(4);
    }
  });
});

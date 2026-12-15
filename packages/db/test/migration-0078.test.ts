import { rmSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, describe, expect, test } from "vitest";
import { dropScratchDatabase, migrationsFolder, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0078 (accounting Keputusan 31, docs/plans/suppliers-goods-receipt.md D31): defect goods sold
// through manual orders. Upgrades a database at 0077 holding an order line and a batch closing as the
// previous release writes them, then checks:
//   - order_items.stock_source defaults to 'sellable' (the previous release's inserts never name it), a
//     'defect' line needs a 3-200 char condition note and no list price, a sellable line has no note;
//   - defect_movements accepts a 'sale' (negative, naming its order line, a SKU) and its exact reversal,
//     refuses a sale without an order line, an order line on another type, and a reversal naming another line;
//   - order_manual_payments_guard accepts the payment of an order whose only "stock left" is a defect sale;
//   - production_batch_closing_lines.defect_sold_qty defaults to 0 and joins the delivered identity;
//   - 4-1106 "Penjualan barang cacat" (locked, system_key revenue.defect_goods) and its mapping exist,
//     and the mapping guard refuses a non-revenue target;
//   - every existing row still passes every constraint, and re-running the migrator is a no-op.

const DATABASE = "ammari_scratch_migration_0078";

afterAll(async () => {
  await dropScratchDatabase(DATABASE);
});

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the statement was accepted although it had to be refused");
}

describe("migration 0078 (defect goods sold through manual orders)", () => {
  test("expand-only columns and CHECKs, the defect sale ledger rows, and the 4-1106 account with its mapping", async () => {
    await recreateScratchDatabase(DATABASE);
    const client = postgres(scratchUrl(DATABASE), { max: 1, onnotice: () => {} });
    const upTo0077 = migrationsUpTo(77);
    try {
      await migrate(drizzle(client), { migrationsFolder: upTo0077 });

      // ---- State at 0077, as the previous release leaves it. ----
      const [role] = await client`insert into roles (key, name, is_system) values ('super_admin', 'super_admin', true) on conflict (key) do update set name = excluded.name returning id`;
      const [staff] = await client`insert into staff_users (name, email, role_id) values ('Owner', 'owner@example.test', ${role!.id}) returning id`;
      const [fabric] = await client`insert into fabrics (name) values ('Marbella Anti UV') returning id`;
      const [sage] = await client`insert into fabric_colors (fabric_id, name) values (${fabric!.id}, 'Sage') returning id`;
      const [cyra] = await client`
        insert into products (name, code, slug, fabric_id, closure, size_mode, base_price)
        values ('Cyra', 'CYRA', 'cyra', ${fabric!.id}, 'front_zip', 'sized', 299000) returning id`;
      await client`
        insert into product_variants (sku, product_id, fabric_id, fabric_color_id, closure, size)
        values ('CYRA-SAGE-XL', ${cyra!.id}, ${fabric!.id}, ${sage!.id}, 'front_zip', 'XL')`;
      const [batch] = await client`
        insert into production_batches (fabric_id, batch_no, produced_at, fabric_yards)
        values (${fabric!.id}, 'PRD-202612-001', '2026-12-01', 10) returning id`;
      const [line] = await client`
        insert into production_batch_items (production_batch_id, fabric_id, sku, qty, unit_cost_amount)
        values (${batch!.id}, ${fabric!.id}, 'CYRA-SAGE-XL', 16, 100000) returning id`;
      const [order] = await client`
        insert into orders (channel_id, order_no, status, order_date, subtotal_amount, shipping_amount, discount_amount, total_amount)
        values ('whatsapp', 'ORD-202612-0001', 'to_ship', now(), 299000, 0, 0, 299000) returning id`;
      const [oldLine] = await client`
        insert into order_items (order_id, sku, qty, unit_price, unit_cost) values (${order!.id}, 'CYRA-SAGE-XL', 1, 299000, 100000) returning id`;
      const [close] = await client`
        insert into production_batch_closings (production_batch_id, kind, seq, closed_on, created_by_staff_user_id)
        values (${batch!.id}, 'close', 1, '2026-12-09', ${staff!.id}) returning id`;

      await migrate(drizzle(client), { migrationsFolder });

      const [{ invalid }] = (await client`select count(*)::int as invalid from pg_constraint where not convalidated`) as unknown as [{ invalid: number }];
      expect(invalid).toBe(0);
      const [existing] = await client`select stock_source, condition_note from order_items where id = ${oldLine!.id}`;
      expect(existing).toMatchObject({ stock_source: "sellable", condition_note: null });

      // ---- The previous release's writes keep working (they never name the new columns). ----
      const [order2] = await client`
        insert into orders (channel_id, order_no, status, order_date, subtotal_amount, shipping_amount, discount_amount, total_amount)
        values ('whatsapp', 'ORD-202612-0002', 'to_ship', now(), 150000, 0, 0, 150000) returning id`;
      const [prevRelease] = await client`
        insert into order_items (order_id, sku, qty, unit_price, unit_cost) values (${order2!.id}, 'CYRA-SAGE-XL', 1, 150000, 0) returning stock_source`;
      expect(prevRelease!.stock_source).toBe("sellable");
      await client`
        insert into production_batch_closing_lines (closing_id, production_batch_item_id, sku, provisional_unit_cost, final_unit_cost,
          delivered_qty, accepted_qty, in_stock_qty, held_qty, released_qty, stock_amount, sold_amount, defect_amount, released_amount)
        values (${close!.id}, ${line!.id}, 'CYRA-SAGE-XL', 100000, 90000, 13, 10, 10, 3, 0, -100000, 0, -30000, 0)`;
      const [closingLine] = await client`select defect_sold_qty from production_batch_closing_lines where closing_id = ${close!.id}`;
      expect(closingLine!.defect_sold_qty).toBe(0);

      // ---- order_items: defect lines. ----
      await client`delete from order_items where order_id = ${order2!.id}`;
      expect(
        await refusal(() => client`insert into order_items (order_id, sku, qty, unit_price, unit_cost, stock_source) values (${order2!.id}, 'CYRA-SAGE-XL', 1, 150000, 0, 'defect')`),
      ).toMatch(/order_items_condition_note_check/);
      expect(
        await refusal(
          () => client`insert into order_items (order_id, sku, qty, unit_price, unit_cost, stock_source, condition_note) values (${order2!.id}, 'CYRA-SAGE-XL', 1, 150000, 0, 'defect', ' ab ')`,
        ),
      ).toMatch(/order_items_condition_note_check/);
      expect(
        await refusal(
          () => client`insert into order_items (order_id, sku, qty, unit_price, unit_cost, stock_source, condition_note) values (${order2!.id}, 'CYRA-SAGE-XL', 1, 150000, 0, 'defect', ${"x".repeat(201)})`,
        ),
      ).toMatch(/order_items_condition_note_check/);
      expect(
        await refusal(() => client`insert into order_items (order_id, sku, qty, unit_price, unit_cost, condition_note) values (${order2!.id}, 'CYRA-SAGE-XL', 1, 150000, 0, 'robek')`),
      ).toMatch(/order_items_condition_note_check/);
      expect(
        await refusal(
          () => client`insert into order_items (order_id, sku, qty, unit_price, unit_cost, stock_source, condition_note, list_unit_price) values (${order2!.id}, 'CYRA-SAGE-XL', 1, 150000, 0, 'defect', 'robek', 299000)`,
        ),
      ).toMatch(/order_items_defect_list_price_check/);
      expect(
        await refusal(() => client`insert into order_items (order_id, sku, qty, unit_price, unit_cost, stock_source) values (${order2!.id}, 'CYRA-SAGE-XL', 1, 150000, 0, 'rusak')`),
      ).toMatch(/order_items_stock_source_check/);
      const [defectLine] = await client`
        insert into order_items (order_id, sku, qty, unit_price, unit_cost, stock_source, condition_note)
        values (${order2!.id}, 'CYRA-SAGE-XL', 2, 150000, 0, 'defect', 'jahitan lengan lepas') returning id`;

      // ---- defect_movements: sale and its reversal. ----
      const insertSale = (orderItemId: string | null, type = "sale", qty = -2) => client`
        insert into defect_movements (item_kind, sku, type, qty, value_amount, production_batch_item_id, order_item_id, occurred_at, created_by_staff_user_id)
        values ('sku', 'CYRA-SAGE-XL', ${type}, ${qty}, -200000, ${line!.id}, ${orderItemId}, '2026-12-16', ${staff!.id}) returning id`;
      expect(await refusal(() => insertSale(null))).toMatch(/defect_movements_sale_order_item_check/);
      expect(await refusal(() => insertSale(defectLine!.id, "sale", 2))).toMatch(/defect_movements_outflow_qty_check/);
      expect(await refusal(() => insertSale(defectLine!.id, "dispose"))).toMatch(/defect_movements_sale_order_item_check|defect_movements_dispose/);
      const [saleRow] = await insertSale(defectLine!.id);
      expect(
        await refusal(
          () => client`
            insert into defect_movements (item_kind, sku, type, qty, value_amount, production_batch_item_id, order_item_id, occurred_at, reverses_movement_id, created_by_staff_user_id)
            values ('sku', 'CYRA-SAGE-XL', 'reversal', 2, 200000, ${line!.id}, ${oldLine!.id}, '2026-12-16', ${saleRow!.id}, ${staff!.id})`,
        ),
      ).toMatch(/exact negation/);
      await client`
        insert into defect_movements (item_kind, sku, type, qty, value_amount, production_batch_item_id, order_item_id, occurred_at, reverses_movement_id, created_by_staff_user_id)
        values ('sku', 'CYRA-SAGE-XL', 'reversal', 2, 200000, ${line!.id}, ${defectLine!.id}, '2026-12-16', ${saleRow!.id}, ${staff!.id})`;
      expect(await refusal(() => client`delete from order_items where id = ${defectLine!.id}`)).toMatch(/defect_movements_order_item_id_order_items_id_fk/);

      // ---- order_manual_payments_guard: an order whose only "stock left" is a defect sale is paid. ----
      const [order3] = await client`
        insert into orders (channel_id, order_no, status, order_date, subtotal_amount, shipping_amount, discount_amount, total_amount)
        values ('offline', 'ORD-202612-0003', 'to_ship', now(), 120000, 0, 0, 120000) returning id`;
      const [line3] = await client`
        insert into order_items (order_id, sku, qty, unit_price, unit_cost, stock_source, condition_note)
        values (${order3!.id}, 'CYRA-SAGE-XL', 1, 120000, 0, 'defect', 'kancing hilang') returning id`;
      const pay = () => client`insert into order_manual_payments (order_id, method, cash_account_code, paid_on, recorded_by_staff_user_id) values (${order3!.id}, 'cash', '1-1101', '2026-12-16', ${staff!.id})`;
      expect(await refusal(pay)).toMatch(/has not reached to_ship/);
      await insertSale(line3!.id, "sale", -1);
      await pay();

      // ---- Closing lines: defect sold joins the delivered identity. ----
      const [close2] = await client`
        insert into production_batch_closings (production_batch_id, kind, seq, reverses_closing_id, closed_on, created_by_staff_user_id)
        values (${batch!.id}, 'reopen', 1, ${close!.id}, '2026-12-10', ${staff!.id}) returning id`;
      expect(
        await refusal(
          () => client`
            insert into production_batch_closing_lines (closing_id, production_batch_item_id, sku, provisional_unit_cost, final_unit_cost,
              delivered_qty, accepted_qty, in_stock_qty, held_qty, released_qty, defect_sold_qty, stock_amount, sold_amount, defect_amount, released_amount)
            values (${close2!.id}, ${line!.id}, 'CYRA-SAGE-XL', 100000, 90000, 13, 10, 10, 1, 0, 1, 0, 0, 0, 0)`,
        ),
      ).toMatch(/production_batch_closing_lines_qty_check/);
      await client`
        insert into production_batch_closing_lines (closing_id, production_batch_item_id, sku, provisional_unit_cost, final_unit_cost,
          delivered_qty, accepted_qty, in_stock_qty, held_qty, released_qty, defect_sold_qty, stock_amount, sold_amount, defect_amount, released_amount)
        values (${close2!.id}, ${line!.id}, 'CYRA-SAGE-XL', 100000, 90000, 13, 10, 10, 1, 0, 2, 0, 0, 0, 0)`;

      // ---- 4-1106 and its mapping. ----
      const [account] = await client`select code, name::text as name, type, parent_code, is_system, system_key, is_header, is_active from accounts where system_key = 'revenue.defect_goods'`;
      expect(account).toMatchObject({ code: "4-1106", name: "Penjualan barang cacat", type: "revenue", parent_code: "4-1100", is_system: true, is_header: false, is_active: true });
      const [mapping] = await client`select account_code from account_mappings where mapping_key = 'revenue.defect_goods'`;
      expect(mapping!.account_code).toBe("4-1106");
      expect(await refusal(() => client`update account_mappings set account_code = '1-1201' where mapping_key = 'revenue.defect_goods'`)).toMatch(/must be a revenue account/);

      // ---- Re-running the migrator is a no-op. ----
      await migrate(drizzle(client), { migrationsFolder });
      const [{ accounts }] = (await client`select count(*)::int as accounts from accounts where system_key = 'revenue.defect_goods'`) as unknown as [{ accounts: number }];
      expect(accounts).toBe(1);
    } finally {
      await client.end();
      rmSync(upTo0077, { recursive: true, force: true });
    }
  });
});

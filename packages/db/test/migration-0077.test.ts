import { rmSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, describe, expect, test } from "vitest";
import { dropScratchDatabase, migrationsFolder, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0077 (docs/plans/suppliers-goods-receipt.md §4.4, D30, accounting Keputusan 30): production
// batches costed on delivered pcs. Upgrades a database at 0076 holding a draft, a pending, a partially
// received, a received, a closed and a legacy (stock at posting) batch, then checks:
//   - costing_method: 'planned' for every batch already finished receiving (and the legacy one),
//     'delivered' for drafts and batches still waiting for output; the previous release's inserts
//     (which never name the column) get the DEFAULT 'planned', so its own rules keep applying;
//   - stock_movements / defect_movements accept a value-only 'revaluation' row (qty 0) tied to a
//     batch closing, refuse qty 0 for every other type and a revaluation with qty or without its closing;
//   - production_batch_closings / _lines are append-only and alternate close → reopen per seq;
//   - every existing row still passes every constraint, and re-running the migrator is a no-op.
// One disposable database of its own; nothing touches `ammari` or `ammari_test`.

const DATABASE = "ammari_scratch_migration_0077";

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

describe("migration 0077 (production batches costed on delivered pcs)", () => {
  test("backfills planned for finished batches, accepts revaluation rows and append-only closings", async () => {
    await recreateScratchDatabase(DATABASE);
    const client = postgres(scratchUrl(DATABASE), { max: 1, onnotice: () => {} });
    const upTo0076 = migrationsUpTo(76);
    try {
      await migrate(drizzle(client), { migrationsFolder: upTo0076 });

      // ---- State at 0076, as the previous release leaves it. ----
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

      let n = 0;
      const batch = async (receiptStatus: "pending" | "partially_received" | "received" | "closed" | null) => {
        n += 1;
        const [row] = await client`
          insert into production_batches (fabric_id, batch_no, produced_at, fabric_yards)
          values (${fabric!.id}, ${`PRD-202612-00${n}`}, '2026-12-01', 10) returning id`;
        const [item] = await client`
          insert into production_batch_items (production_batch_id, fabric_id, sku, qty, unit_cost_amount)
          values (${row!.id}, ${fabric!.id}, 'CYRA-SAGE-XL', 16, 0) returning id`;
        if (receiptStatus !== null) {
          await client`update production_batches set status = 'posted', posted_at = now(), posted_by_staff_user_id = ${staff!.id} where id = ${row!.id}`;
          if (receiptStatus === "closed") {
            await client`
              update production_batches set receipt_status = 'closed', closed_at = now(), closed_by_staff_user_id = ${staff!.id}, close_reason = 'Salah potong'
              where id = ${row!.id}`;
          } else {
            await client`update production_batches set receipt_status = ${receiptStatus} where id = ${row!.id}`;
          }
        }
        return { id: row!.id as string, itemId: item!.id as string };
      };
      const draft = await batch(null);
      const pending = await batch("pending");
      const partial = await batch("partially_received");
      const received = await batch("received");
      const closed = await batch("closed");
      // A batch the previous-previous release stocked at posting (stored 'pending', 0025's backfill missed it).
      const legacy = await batch("pending");
      await client`
        insert into stock_movements (sku, qty, value_amount, type, ref_type, ref_id)
        values ('CYRA-SAGE-XL', 16, 1600000, 'production', 'production_batch_item', ${legacy.itemId})`;

      await migrate(drizzle(client), { migrationsFolder });

      // ---- Backfill. ----
      const methods = await client`select id, costing_method from production_batches`;
      const methodOf = (id: string) => methods.find((row) => row.id === id)?.costing_method;
      expect(methodOf(draft.id)).toBe("delivered");
      expect(methodOf(pending.id)).toBe("delivered");
      expect(methodOf(partial.id)).toBe("delivered");
      expect(methodOf(received.id)).toBe("planned");
      expect(methodOf(closed.id)).toBe("planned");
      expect(methodOf(legacy.id)).toBe("planned");
      const [{ invalid }] = (await client`select count(*)::int as invalid from pg_constraint where not convalidated`) as unknown as [{ invalid: number }];
      expect(invalid).toBe(0);

      // ---- The previous release's writes keep working. ----
      const [fresh] = await client`
        insert into production_batches (fabric_id, batch_no, produced_at, fabric_yards)
        values (${fabric!.id}, 'PRD-202612-009', '2026-12-09', 5) returning costing_method`;
      expect(fresh!.costing_method).toBe("planned");
      // The previous release's ledger writes still pass the rewritten CHECKs.
      await client`
        insert into stock_movements (sku, qty, value_amount, type, ref_type, ref_id)
        values ('CYRA-SAGE-XL', 2, 200000, 'production', 'goods_receipt_item', gen_random_uuid()::text)`;
      // Re-running the backfill statement changes nothing.
      const backfill = await client`
        update production_batches b set costing_method = 'delivered'
        where b.costing_method = 'planned' and b.status = 'posted' and b.receipt_status in ('pending', 'partially_received')
          and b.id in (${draft.id}, ${pending.id}, ${partial.id}) returning id`;
      expect(backfill).toHaveLength(0);
      expect(await refusal(() => client`update production_batches set costing_method = 'sometimes' where id = ${partial.id}`)).toMatch(
        /production_batches_costing_method_check/,
      );

      // ---- Closings: append-only, kinds alternate per seq. ----
      const [close] = await client`
        insert into production_batch_closings (production_batch_id, kind, seq, closed_on, created_by_staff_user_id)
        values (${partial.id}, 'close', 1, '2026-12-09', ${staff!.id}) returning id`;
      expect(
        await refusal(
          () => client`
            insert into production_batch_closings (production_batch_id, kind, seq, closed_on, created_by_staff_user_id)
            values (${partial.id}, 'close', 1, '2026-12-09', ${staff!.id})`,
        ),
      ).toMatch(/production_batch_closings_batch_kind_seq_key/);
      expect(
        await refusal(
          () => client`
            insert into production_batch_closings (production_batch_id, kind, seq, closed_on, created_by_staff_user_id)
            values (${partial.id}, 'reopen', 1, '2026-12-09', ${staff!.id})`,
        ),
      ).toMatch(/production_batch_closings_reverses_pair_check/);
      await client`
        insert into production_batch_closing_lines (closing_id, production_batch_item_id, sku, provisional_unit_cost, final_unit_cost,
          delivered_qty, accepted_qty, in_stock_qty, held_qty, released_qty, stock_amount, sold_amount, defect_amount, released_amount)
        values (${close!.id}, ${partial.itemId}, 'CYRA-SAGE-XL', 100000, 90000, 20, 20, 15, 0, 0, -150000, -50000, 0, 0)`;
      expect(
        await refusal(
          () => client`
            insert into production_batch_closing_lines (closing_id, production_batch_item_id, sku, provisional_unit_cost, final_unit_cost,
              delivered_qty, accepted_qty, in_stock_qty, held_qty, released_qty, stock_amount, sold_amount, defect_amount, released_amount)
            values (${close!.id}, ${pending.itemId}, 'CYRA-SAGE-XL', 1, 1, 5, 4, 5, 0, 0, 0, 0, 0, 0)`,
        ),
      ).toMatch(/production_batch_closing_lines_qty_check/);
      expect(await refusal(() => client`update production_batch_closings set reason = 'x' where id = ${close!.id}`)).toMatch(/append-only/);
      expect(await refusal(() => client`delete from production_batch_closing_lines where closing_id = ${close!.id}`)).toMatch(/append-only/);
      const [reopen] = await client`
        insert into production_batch_closings (production_batch_id, kind, seq, reverses_closing_id, closed_on, reason, created_by_staff_user_id)
        values (${partial.id}, 'reopen', 1, ${close!.id}, '2026-12-10', 'Masih ada 4 XL', ${staff!.id}) returning id`;
      expect(
        await refusal(
          () => client`
            insert into production_batch_closings (production_batch_id, kind, seq, reverses_closing_id, closed_on, created_by_staff_user_id)
            values (${partial.id}, 'reopen', 2, ${close!.id}, '2026-12-10', ${staff!.id})`,
        ),
      ).toMatch(/production_batch_closings_reverses_closing_id_key/);

      // ---- stock_movements revaluation: value only, tied to its closing, once per SKU. ----
      await client`
        insert into stock_movements (sku, qty, value_amount, type, ref_type, ref_id)
        values ('CYRA-SAGE-XL', 0, -150000, 'revaluation', 'production_batch_closing', ${close!.id})`;
      expect(
        await refusal(
          () => client`
            insert into stock_movements (sku, qty, value_amount, type, ref_type, ref_id)
            values ('CYRA-SAGE-XL', 0, -1, 'revaluation', 'production_batch_closing', ${close!.id})`,
        ),
      ).toMatch(/stock_movements_revaluation_unique_idx/);
      expect(
        await refusal(
          () => client`
            insert into stock_movements (sku, qty, value_amount, type, ref_type, ref_id)
            values ('CYRA-SAGE-XL', 1, 1, 'revaluation', 'production_batch_closing', ${reopen!.id})`,
        ),
      ).toMatch(/stock_movements_qty_check/);
      expect(
        await refusal(
          () => client`
            insert into stock_movements (sku, qty, value_amount, type, ref_type, ref_id)
            values ('CYRA-SAGE-XL', 0, 1, 'revaluation', 'manual', null)`,
        ),
      ).toMatch(/stock_movements_revaluation_ref_check/);
      expect(
        await refusal(
          () => client`
            insert into stock_movements (sku, qty, value_amount, type, ref_type, ref_id)
            values ('CYRA-SAGE-XL', 0, 0, 'production', 'goods_receipt_item', gen_random_uuid()::text)`,
        ),
      ).toMatch(/stock_movements_qty_check|stock_movements_revaluation_ref_check/);

      // ---- defect_movements revaluation: value only, on a batch line, naming its closing. ----
      await client`
        insert into defect_movements (item_kind, sku, type, qty, value_amount, production_batch_item_id, production_batch_closing_id, occurred_at, created_by_staff_user_id)
        values ('sku', 'CYRA-SAGE-XL', 'revaluation', 0, -10000, ${partial.itemId}, ${close!.id}, '2026-12-09', ${staff!.id})`;
      expect(
        await refusal(
          () => client`
            insert into defect_movements (item_kind, sku, type, qty, value_amount, production_batch_item_id, occurred_at, created_by_staff_user_id)
            values ('sku', 'CYRA-SAGE-XL', 'revaluation', 0, 5, ${partial.itemId}, '2026-12-09', ${staff!.id})`,
        ),
      ).toMatch(/defect_movements_revaluation_closing_check/);
      expect(
        await refusal(
          () => client`
            insert into defect_movements (item_kind, sku, type, qty, value_amount, production_batch_item_id, production_batch_closing_id, occurred_at, created_by_staff_user_id)
            values ('sku', 'CYRA-SAGE-XL', 'revaluation', 1, 5, ${partial.itemId}, ${reopen!.id}, '2026-12-09', ${staff!.id})`,
        ),
      ).toMatch(/defect_movements_qty_nonzero_check/);
      expect(
        await refusal(
          () => client`
            insert into defect_movements (item_kind, sku, type, qty, value_amount, production_batch_item_id, production_batch_closing_id, occurred_at, created_by_staff_user_id)
            values ('sku', 'CYRA-SAGE-XL', 'revaluation', 0, 7, ${partial.itemId}, ${close!.id}, '2026-12-09', ${staff!.id})`,
        ),
      ).toMatch(/defect_movements_revaluation_unique_idx/);
      expect(await refusal(() => client`delete from defect_movements where production_batch_closing_id = ${close!.id}`)).toMatch(/append-only/);

      // ---- Re-running the migrator is a no-op. ----
      await migrate(drizzle(client), { migrationsFolder });
      const [{ triggers }] = (await client`
        select count(*)::int as triggers from pg_trigger
        where tgname in ('prevent_production_batch_closing_mutation', 'prevent_production_batch_closing_line_mutation')`) as unknown as [{ triggers: number }];
      expect(triggers).toBe(2);
    } finally {
      await client.end();
      rmSync(upTo0076, { recursive: true, force: true });
    }
  });
});

ALTER TABLE "defect_movements" DROP CONSTRAINT "defect_movements_type_check";--> statement-breakpoint
ALTER TABLE "defect_movements" DROP CONSTRAINT "defect_movements_outflow_qty_check";--> statement-breakpoint
ALTER TABLE "production_batch_closing_lines" DROP CONSTRAINT "production_batch_closing_lines_qty_check";--> statement-breakpoint
ALTER TABLE "defect_movements" ADD COLUMN "order_item_id" uuid;--> statement-breakpoint
ALTER TABLE "production_batch_closing_lines" ADD COLUMN "defect_sold_qty" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "stock_source" text DEFAULT 'sellable' NOT NULL;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "condition_note" text;--> statement-breakpoint
ALTER TABLE "defect_movements" ADD CONSTRAINT "defect_movements_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "defect_movements_order_item_id_idx" ON "defect_movements" USING btree ("order_item_id");--> statement-breakpoint
ALTER TABLE "defect_movements" ADD CONSTRAINT "defect_movements_sale_order_item_check" CHECK (("defect_movements"."type" <> 'sale' or ("defect_movements"."order_item_id" is not null and "defect_movements"."item_kind" = 'sku')) and ("defect_movements"."order_item_id" is null or "defect_movements"."type" in ('sale', 'reversal')));--> statement-breakpoint
ALTER TABLE "defect_movements" ADD CONSTRAINT "defect_movements_type_check" CHECK ("defect_movements"."type" in ('reject', 'return_out', 'dispose', 'reversal', 'revaluation', 'sale'));--> statement-breakpoint
ALTER TABLE "defect_movements" ADD CONSTRAINT "defect_movements_outflow_qty_check" CHECK ("defect_movements"."type" not in ('return_out', 'dispose', 'sale') or "defect_movements"."qty" < 0);--> statement-breakpoint
ALTER TABLE "production_batch_closing_lines" ADD CONSTRAINT "production_batch_closing_lines_qty_check" CHECK ("production_batch_closing_lines"."accepted_qty" >= 0 and "production_batch_closing_lines"."in_stock_qty" >= 0 and "production_batch_closing_lines"."in_stock_qty" <= "production_batch_closing_lines"."accepted_qty" and "production_batch_closing_lines"."held_qty" >= 0 and "production_batch_closing_lines"."released_qty" >= 0 and "production_batch_closing_lines"."defect_sold_qty" >= 0 and "production_batch_closing_lines"."delivered_qty" = "production_batch_closing_lines"."accepted_qty" + "production_batch_closing_lines"."held_qty" + "production_batch_closing_lines"."released_qty" + "production_batch_closing_lines"."defect_sold_qty");--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_stock_source_check" CHECK ("order_items"."stock_source" in ('sellable', 'defect'));--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_condition_note_check" CHECK (("order_items"."stock_source" = 'defect') = ("order_items"."condition_note" is not null) and ("order_items"."condition_note" is null or char_length(btrim("order_items"."condition_note")) between 3 and 200));--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_defect_list_price_check" CHECK ("order_items"."stock_source" <> 'defect' or "order_items"."list_unit_price" is null);--> statement-breakpoint
-- Hand-authored (accounting-decisions.md Keputusan 31, docs/plans/suppliers-goods-receipt.md D31): defect
-- goods sold through manual orders. Everything above is expand-only: new nullable / defaulted columns and
-- CHECKs that every existing row and every insert of the previous release (which never names the new
-- columns) still pass, so a rollback to that release runs against this schema unchanged.
--
-- check_defect_reversal_matches: a reversal must also name the same order line as the row it reverses
-- (a cancelled defect sale copies order_item_id). Rows of the previous release have it NULL on both sides.
CREATE OR REPLACE FUNCTION check_defect_reversal_matches()
RETURNS trigger AS $$
DECLARE
  original defect_movements%ROWTYPE;
BEGIN
  IF NEW.type <> 'reversal' THEN
    RETURN NEW;
  END IF;
  SELECT * INTO original FROM defect_movements WHERE id = NEW.reverses_movement_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF original.type = 'reversal' THEN
    RAISE EXCEPTION 'a defect reversal cannot itself be reversed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.item_kind IS DISTINCT FROM original.item_kind
     OR NEW.sku IS DISTINCT FROM original.sku
     OR NEW.fabric_id IS DISTINCT FROM original.fabric_id
     OR NEW.accessory_id IS DISTINCT FROM original.accessory_id
     OR NEW.purchase_item_id IS DISTINCT FROM original.purchase_item_id
     OR NEW.production_batch_item_id IS DISTINCT FROM original.production_batch_item_id
     OR NEW.order_item_id IS DISTINCT FROM original.order_item_id
     OR NEW.disposal_type IS DISTINCT FROM original.disposal_type
     OR NEW.qty <> -original.qty
     OR NEW.value_amount <> -original.value_amount
     OR NEW.proceeds_amount IS DISTINCT FROM -original.proceeds_amount THEN
    RAISE EXCEPTION 'a defect reversal must be the exact negation of the row it reverses (same item, source line, order line and disposal type; qty, value and proceeds negated)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
-- account_mappings_guard_target (as 0067 left it) plus one family: `revenue.defect_goods` must be a revenue
-- account, like a channel's sales.
CREATE OR REPLACE FUNCTION account_mappings_guard_target()
RETURNS trigger AS $$
DECLARE
  target accounts%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' AND EXISTS (SELECT 1 FROM account_mappings WHERE mapping_key = NEW.mapping_key) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO target FROM accounts WHERE code = NEW.account_code FOR SHARE;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF target.is_header OR NOT target.is_active THEN
    RAISE EXCEPTION 'account_mappings %: target account % must be active and not a header', NEW.mapping_key, NEW.account_code
      USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.mapping_key LIKE 'expense.category.%' OR NEW.mapping_key LIKE 'expense.item.%' OR NEW.mapping_key LIKE 'tiktok.adjustment.%')
     AND target.code ~ '^1-15[0-9]{2}$' THEN
    RAISE EXCEPTION 'account_mappings %: an expense is never mapped to inventory account % (D-14)', NEW.mapping_key, NEW.account_code
      USING ERRCODE = 'check_violation', CONSTRAINT = 'account_mappings_target_kind', TABLE = 'account_mappings';
  END IF;
  IF NEW.mapping_key LIKE 'tiktok.adjustment.%' AND target.system_key = 'seller_balance.tiktok' THEN
    RAISE EXCEPTION 'account_mappings %: a TikTok adjustment is never mapped to the seller balance % itself', NEW.mapping_key, NEW.account_code
      USING ERRCODE = 'check_violation', CONSTRAINT = 'account_mappings_target_kind', TABLE = 'account_mappings';
  END IF;
  IF (NEW.mapping_key LIKE 'cash.method.%' OR NEW.mapping_key = 'cash.midtrans_payout' OR NEW.mapping_key = 'cash.tiktok_payout'
      OR NEW.mapping_key IN ('paid_from.bank', 'paid_from.cash'))
     AND target.code !~ '^1-1[12][0-9]{2}$' THEN
    RAISE EXCEPTION 'account_mappings %: target % must be a cash or bank account (1-11xx, 1-12xx)', NEW.mapping_key, NEW.account_code
      USING ERRCODE = 'check_violation', CONSTRAINT = 'account_mappings_target_kind', TABLE = 'account_mappings';
  END IF;
  IF NEW.mapping_key IN ('paid_from.owner_personal', 'received_into.owner_personal') AND target.type <> 'equity' THEN
    RAISE EXCEPTION 'account_mappings %: target % must be an equity account (owner funds and Prive)', NEW.mapping_key, NEW.account_code
      USING ERRCODE = 'check_violation', CONSTRAINT = 'account_mappings_target_kind', TABLE = 'account_mappings';
  END IF;
  IF (NEW.mapping_key LIKE 'revenue.channel.%' OR NEW.mapping_key = 'revenue.defect_goods') AND target.type <> 'revenue' THEN
    RAISE EXCEPTION 'account_mappings %: target % must be a revenue account', NEW.mapping_key, NEW.account_code
      USING ERRCODE = 'check_violation', CONSTRAINT = 'account_mappings_target_kind', TABLE = 'account_mappings';
  END IF;
  IF NEW.mapping_key LIKE 'supplier_payable.%' AND target.type <> 'liability' THEN
    RAISE EXCEPTION 'account_mappings %: target % must be a liability account', NEW.mapping_key, NEW.account_code
      USING ERRCODE = 'check_violation', CONSTRAINT = 'account_mappings_target_kind', TABLE = 'account_mappings';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
-- order_manual_payments_guard (as 0067 left it): an order "reached to_ship" when its stock left, sellable
-- (a stock_movements sale) OR, now, defect (a defect_movements sale of one of its lines). An order of defect
-- lines only is paid like any other manual order.
CREATE OR REPLACE FUNCTION order_manual_payments_guard()
RETURNS trigger AS $$
DECLARE
  target accounts%ROWTYPE;
  ord record;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.order_id IS DISTINCT FROM OLD.order_id THEN
    RAISE EXCEPTION 'order_manual_payments: order_id is immutable'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'order_manual_payments_order', TABLE = 'order_manual_payments';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT o.channel_id, o.payment_status INTO ord FROM orders o WHERE o.id = NEW.order_id;
    -- An unknown order is left to the FK.
    IF FOUND THEN
      IF ord.payment_status IS NOT NULL OR ord.channel_id IN ('shopee', 'tiktok') THEN
        RAISE EXCEPTION 'order_manual_payments: order % is not a manual order (checkout or marketplace)', NEW.order_id
          USING ERRCODE = 'check_violation', CONSTRAINT = 'order_manual_payments_order', TABLE = 'order_manual_payments';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM order_items oi
        JOIN stock_movements sm ON sm.ref_type = 'order_item' AND sm.ref_id = oi.id::text AND sm.type = 'sale'
        WHERE oi.order_id = NEW.order_id
      ) AND NOT EXISTS (
        SELECT 1 FROM order_items oi
        JOIN defect_movements dm ON dm.order_item_id = oi.id AND dm.type = 'sale'
        WHERE oi.order_id = NEW.order_id
      ) THEN
        RAISE EXCEPTION 'order_manual_payments: order % has not reached to_ship (no sale movement), so it was not paid yet', NEW.order_id
          USING ERRCODE = 'check_violation', CONSTRAINT = 'order_manual_payments_order', TABLE = 'order_manual_payments';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'INSERT' OR NEW.cash_account_code IS DISTINCT FROM OLD.cash_account_code THEN
    SELECT * INTO target FROM accounts WHERE code = NEW.cash_account_code FOR SHARE;
    -- An unknown account is left to the FK.
    IF FOUND AND (NOT target.is_active OR target.is_header) THEN
      RAISE EXCEPTION 'order_manual_payments: account % must be active and postable', NEW.cash_account_code
        USING ERRCODE = 'check_violation', CONSTRAINT = 'order_manual_payments_account', TABLE = 'order_manual_payments';
    END IF;
  END IF;

  IF NEW.received_into IS NULL AND NEW.cash_account_code = '1-1201' AND NEW.paid_on < DATE '2026-10-09'
     AND (TG_OP = 'INSERT' OR NEW.cash_account_code IS DISTINCT FROM OLD.cash_account_code
          OR NEW.paid_on IS DISTINCT FROM OLD.paid_on OR NEW.received_into IS DISTINCT FROM OLD.received_into) THEN
    RAISE EXCEPTION 'order_manual_payments: Bank Ammari (1-1201) was opened on 2026-10-09; a payment received on % cannot have gone into it', NEW.paid_on
      USING ERRCODE = 'check_violation', CONSTRAINT = 'money_out_bank_opened', TABLE = 'order_manual_payments';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
-- Reference data the code depends on (CLAUDE.md): the locked revenue account "Penjualan barang cacat" and the
-- mapping key rule S3 reads. The code is the next free one after the sales group's highest (4-1105 → 4-1106
-- on a database as 0049 seeded it; further on when the accountant already used 4-1106). Idempotent: nothing
-- happens when an account with system_key 'revenue.defect_goods' exists; an existing mapping key is kept.
-- Fails loudly when the sales header 4-1100 is missing (it always exists after 0049): rule S3 depends on this row.
DO $$
DECLARE
  next_code text;
  account_name text := 'Penjualan barang cacat';
BEGIN
  IF EXISTS (SELECT 1 FROM accounts WHERE system_key = 'revenue.defect_goods') THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM accounts WHERE code = '4-1100' AND is_header) THEN
    RAISE EXCEPTION 'migration 0078: the sales header account 4-1100 is missing or not a header; cannot add Penjualan barang cacat';
  END IF;
  SELECT '4-' || lpad((coalesce(max(substr(code, 3)::int), 1105) + 1)::text, 4, '0') INTO next_code
  FROM accounts WHERE code ~ '^4-11[0-9]{2}$';
  IF lower(account_name) IN (SELECT lower(name::text) FROM accounts) THEN
    account_name := 'Penjualan barang cacat (D-31)';
  END IF;
  INSERT INTO accounts (code, name, type, normal_balance, parent_code, is_header, is_system, system_key, cash_flow_group, sort_order)
  VALUES (next_code, account_name, 'revenue', 'credit', '4-1100', false, true, 'revenue.defect_goods', 'operating',
          coalesce((SELECT sort_order FROM accounts WHERE code = '4-1105'), 530) + 5);
END;
$$;
--> statement-breakpoint
INSERT INTO "account_mappings" ("mapping_key", "account_code")
SELECT 'revenue.defect_goods', a."code" FROM "accounts" a
WHERE a."system_key" = 'revenue.defect_goods' AND a."is_active" AND NOT a."is_header"
ON CONFLICT ("mapping_key") DO NOTHING;

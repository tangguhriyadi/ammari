CREATE TABLE "production_batch_closing_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"closing_id" uuid NOT NULL,
	"production_batch_item_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"provisional_unit_cost" bigint NOT NULL,
	"final_unit_cost" bigint NOT NULL,
	"delivered_qty" integer NOT NULL,
	"accepted_qty" integer NOT NULL,
	"in_stock_qty" integer NOT NULL,
	"held_qty" integer NOT NULL,
	"released_qty" integer NOT NULL,
	"stock_amount" bigint NOT NULL,
	"sold_amount" bigint NOT NULL,
	"defect_amount" bigint NOT NULL,
	"released_amount" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "production_batch_closing_lines_closing_item_key" UNIQUE("closing_id","production_batch_item_id"),
	CONSTRAINT "production_batch_closing_lines_unit_cost_check" CHECK ("production_batch_closing_lines"."provisional_unit_cost" >= 0 and "production_batch_closing_lines"."final_unit_cost" >= 0),
	CONSTRAINT "production_batch_closing_lines_qty_check" CHECK ("production_batch_closing_lines"."accepted_qty" >= 0 and "production_batch_closing_lines"."in_stock_qty" >= 0 and "production_batch_closing_lines"."in_stock_qty" <= "production_batch_closing_lines"."accepted_qty" and "production_batch_closing_lines"."held_qty" >= 0 and "production_batch_closing_lines"."released_qty" >= 0 and "production_batch_closing_lines"."delivered_qty" = "production_batch_closing_lines"."accepted_qty" + "production_batch_closing_lines"."held_qty" + "production_batch_closing_lines"."released_qty")
);
--> statement-breakpoint
CREATE TABLE "production_batch_closings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"production_batch_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"seq" integer NOT NULL,
	"reverses_closing_id" uuid,
	"closed_on" date NOT NULL,
	"reason" text,
	"created_by_staff_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "production_batch_closings_batch_kind_seq_key" UNIQUE("production_batch_id","kind","seq"),
	CONSTRAINT "production_batch_closings_reverses_closing_id_key" UNIQUE("reverses_closing_id"),
	CONSTRAINT "production_batch_closings_kind_check" CHECK ("production_batch_closings"."kind" in ('close', 'reopen')),
	CONSTRAINT "production_batch_closings_seq_check" CHECK ("production_batch_closings"."seq" > 0),
	CONSTRAINT "production_batch_closings_reverses_pair_check" CHECK (("production_batch_closings"."kind" = 'reopen') = ("production_batch_closings"."reverses_closing_id" is not null)),
	CONSTRAINT "production_batch_closings_reason_check" CHECK ("production_batch_closings"."reason" is null or btrim("production_batch_closings"."reason") <> '')
);
--> statement-breakpoint
ALTER TABLE "defect_movements" DROP CONSTRAINT "defect_movements_type_check";--> statement-breakpoint
ALTER TABLE "defect_movements" DROP CONSTRAINT "defect_movements_qty_nonzero_check";--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_qty_check";--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_type_check";--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_ref_type_check";--> statement-breakpoint
ALTER TABLE "defect_movements" ADD COLUMN "production_batch_closing_id" uuid;--> statement-breakpoint
ALTER TABLE "production_batches" ADD COLUMN "costing_method" text DEFAULT 'planned' NOT NULL;--> statement-breakpoint
ALTER TABLE "production_batch_closing_lines" ADD CONSTRAINT "production_batch_closing_lines_closing_id_production_batch_closings_id_fk" FOREIGN KEY ("closing_id") REFERENCES "public"."production_batch_closings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_batch_closing_lines" ADD CONSTRAINT "production_batch_closing_lines_production_batch_item_id_production_batch_items_id_fk" FOREIGN KEY ("production_batch_item_id") REFERENCES "public"."production_batch_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_batch_closings" ADD CONSTRAINT "production_batch_closings_production_batch_id_production_batches_id_fk" FOREIGN KEY ("production_batch_id") REFERENCES "public"."production_batches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_batch_closings" ADD CONSTRAINT "production_batch_closings_reverses_closing_id_production_batch_closings_id_fk" FOREIGN KEY ("reverses_closing_id") REFERENCES "public"."production_batch_closings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_batch_closings" ADD CONSTRAINT "production_batch_closings_created_by_staff_user_id_staff_users_id_fk" FOREIGN KEY ("created_by_staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "production_batch_closing_lines_production_batch_item_id_idx" ON "production_batch_closing_lines" USING btree ("production_batch_item_id");--> statement-breakpoint
CREATE INDEX "production_batch_closings_created_by_staff_user_id_idx" ON "production_batch_closings" USING btree ("created_by_staff_user_id");--> statement-breakpoint
ALTER TABLE "defect_movements" ADD CONSTRAINT "defect_movements_production_batch_closing_id_production_batch_closings_id_fk" FOREIGN KEY ("production_batch_closing_id") REFERENCES "public"."production_batch_closings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "defect_movements_revaluation_unique_idx" ON "defect_movements" USING btree ("production_batch_closing_id","production_batch_item_id") WHERE "defect_movements"."type" = 'revaluation';--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movements_revaluation_unique_idx" ON "stock_movements" USING btree ("ref_id","sku") WHERE "stock_movements"."type" = 'revaluation';--> statement-breakpoint
ALTER TABLE "defect_movements" ADD CONSTRAINT "defect_movements_revaluation_closing_check" CHECK (("defect_movements"."type" = 'revaluation') = ("defect_movements"."production_batch_closing_id" is not null) and ("defect_movements"."type" <> 'revaluation' or "defect_movements"."production_batch_item_id" is not null));--> statement-breakpoint
ALTER TABLE "defect_movements" ADD CONSTRAINT "defect_movements_type_check" CHECK ("defect_movements"."type" in ('reject', 'return_out', 'dispose', 'reversal', 'revaluation'));--> statement-breakpoint
ALTER TABLE "defect_movements" ADD CONSTRAINT "defect_movements_qty_nonzero_check" CHECK (("defect_movements"."type" = 'revaluation') = ("defect_movements"."qty" = 0));--> statement-breakpoint
ALTER TABLE "production_batches" ADD CONSTRAINT "production_batches_costing_method_check" CHECK ("production_batches"."costing_method" in ('planned', 'delivered'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_revaluation_ref_check" CHECK (("stock_movements"."type" = 'revaluation') = ("stock_movements"."ref_type" = 'production_batch_closing') and ("stock_movements"."type" <> 'revaluation' or "stock_movements"."ref_id" is not null));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_qty_check" CHECK (("stock_movements"."type" = 'revaluation') = ("stock_movements"."qty" = 0));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_type_check" CHECK ("stock_movements"."type" in ('production', 'sale', 'return', 'adjustment', 'revaluation'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_ref_type_check" CHECK ("stock_movements"."ref_type" in ('production_batch_item', 'order_item', 'manual', 'goods_receipt_item', 'production_batch_closing'));--> statement-breakpoint
-- Hand-authored (docs/plans/suppliers-goods-receipt.md §4.4, D30). The column DEFAULT is 'planned'
-- (expand/contract): the previous release does not know the column, so every batch it creates or
-- short-closes during the deploy window, or after a rollback, keeps the rules that release applies.
-- The new release names 'delivered' explicitly on every batch it creates (createDraft). Here, drafts
-- and batches still waiting for output move to 'delivered'; every batch that already finished
-- receiving (received / closed), or whose output was stocked at posting by a release before 0025
-- (legacy 'production_batch_item' rows), stays 'planned' with its journals. Idempotent: only rows still
-- at 'planned' that qualify are touched, and nothing ever sets a batch back.
UPDATE "production_batches" b SET "costing_method" = 'delivered'
WHERE b."costing_method" = 'planned'
  AND (
    b."status" = 'draft'
    OR (
      b."status" = 'posted'
      AND b."receipt_status" IN ('pending', 'partially_received')
      AND NOT EXISTS (
        SELECT 1 FROM "stock_movements" m
        JOIN "production_batch_items" i ON m."ref_id" = i."id"::text
        WHERE m."ref_type" = 'production_batch_item' AND m."type" = 'production' AND i."production_batch_id" = b."id"
      )
    )
  );--> statement-breakpoint
-- Append-only, like every other ledger here: a close is undone by a 'reopen' row, never by an edit.
CREATE OR REPLACE FUNCTION prevent_production_batch_closing_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS prevent_production_batch_closing_mutation ON "production_batch_closings";--> statement-breakpoint
CREATE TRIGGER prevent_production_batch_closing_mutation BEFORE UPDATE OR DELETE ON "production_batch_closings"
  FOR EACH ROW EXECUTE FUNCTION prevent_production_batch_closing_mutation();--> statement-breakpoint
DROP TRIGGER IF EXISTS prevent_production_batch_closing_line_mutation ON "production_batch_closing_lines";--> statement-breakpoint
CREATE TRIGGER prevent_production_batch_closing_line_mutation BEFORE UPDATE OR DELETE ON "production_batch_closing_lines"
  FOR EACH ROW EXECUTE FUNCTION prevent_production_batch_closing_mutation();

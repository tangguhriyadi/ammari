-- 0081: the link-in-bio page /links. Expand-only: one new table nothing in the previous release reads
-- or writes. The singleton row is reference data the code depends on, so it ships here (not seed.ts):
-- never saved (draft_buttons null) and never published, so the admin shows the defaults.
CREATE TABLE "storefront_link_page" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"singleton" boolean DEFAULT true NOT NULL,
	"draft_buttons" jsonb,
	"draft_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_buttons" jsonb,
	"published_at" timestamp with time zone,
	"published_by_staff_user_id" uuid,
	CONSTRAINT "storefront_link_page_singleton_unique" UNIQUE("singleton"),
	CONSTRAINT "storefront_link_page_singleton_check" CHECK ("storefront_link_page"."singleton")
);
--> statement-breakpoint
ALTER TABLE "storefront_link_page" ADD CONSTRAINT "storefront_link_page_published_by_staff_user_id_staff_users_id_fk" FOREIGN KEY ("published_by_staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "storefront_link_page_published_by_staff_user_id_idx" ON "storefront_link_page" USING btree ("published_by_staff_user_id");--> statement-breakpoint
INSERT INTO "storefront_link_page" ("singleton") VALUES (true) ON CONFLICT ("singleton") DO NOTHING;

-- 0084: the blog "Catatan Ammari" (docs/plans/blog.md §3). Expand-only: three new tables that nothing
-- in the previous release reads or writes; no existing table, column, constraint or row changes, so a
-- rollback to the previous image runs unchanged against this schema (its /content and /content/pages
-- read only storefront_homepage_sections and info_pages). No reference data: the blog reuses the
-- existing content.manage permission. The app role's grants come from the default privileges
-- (packages/db/src/ops/app-role.ts), so no GRANT here.
CREATE TABLE "blog_post_products" (
	"post_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"sort_order" smallint NOT NULL,
	CONSTRAINT "blog_post_products_pkey" PRIMARY KEY("post_id","product_id"),
	CONSTRAINT "blog_post_products_sort_order_check" CHECK ("blog_post_products"."sort_order" between 0 and 3)
);
--> statement-breakpoint
CREATE TABLE "blog_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"excerpt" text DEFAULT '' NOT NULL,
	"body_html" text DEFAULT '' NOT NULL,
	"cover_image" jsonb,
	"og_image_key" text,
	"seo_title" text,
	"seo_description" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"published_at" timestamp with time zone,
	"revision" integer DEFAULT 1 NOT NULL,
	"content_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_by_staff_user_id" uuid,
	"updated_by_staff_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blog_posts_status_check" CHECK ("blog_posts"."status" in ('draft', 'published')),
	CONSTRAINT "blog_posts_slug_check" CHECK (char_length("blog_posts"."slug") between 3 and 80 and "blog_posts"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "blog_posts_title_check" CHECK (char_length(btrim("blog_posts"."title")) between 1 and 120),
	CONSTRAINT "blog_posts_excerpt_check" CHECK (char_length("blog_posts"."excerpt") <= 200),
	CONSTRAINT "blog_posts_seo_title_check" CHECK ("blog_posts"."seo_title" is null or char_length(btrim("blog_posts"."seo_title")) between 1 and 70),
	CONSTRAINT "blog_posts_seo_description_check" CHECK ("blog_posts"."seo_description" is null or char_length(btrim("blog_posts"."seo_description")) between 1 and 160),
	CONSTRAINT "blog_posts_cover_image_check" CHECK ("blog_posts"."cover_image" is null or jsonb_typeof("blog_posts"."cover_image") = 'object'),
	CONSTRAINT "blog_posts_published_at_check" CHECK ("blog_posts"."status" = 'draft' or "blog_posts"."published_at" is not null),
	CONSTRAINT "blog_posts_published_complete_check" CHECK ("blog_posts"."status" = 'draft' or ("blog_posts"."cover_image" is not null and btrim("blog_posts"."excerpt") <> '' and btrim("blog_posts"."body_html") <> '')),
	CONSTRAINT "blog_posts_revision_check" CHECK ("blog_posts"."revision" >= 1)
);
--> statement-breakpoint
CREATE TABLE "blog_slug_redirects" (
	"from_slug" text PRIMARY KEY NOT NULL,
	"post_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blog_slug_redirects_from_slug_check" CHECK (char_length("blog_slug_redirects"."from_slug") between 3 and 80 and "blog_slug_redirects"."from_slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);
--> statement-breakpoint
ALTER TABLE "blog_post_products" ADD CONSTRAINT "blog_post_products_post_id_blog_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."blog_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blog_post_products" ADD CONSTRAINT "blog_post_products_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blog_posts" ADD CONSTRAINT "blog_posts_created_by_staff_user_id_staff_users_id_fk" FOREIGN KEY ("created_by_staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blog_posts" ADD CONSTRAINT "blog_posts_updated_by_staff_user_id_staff_users_id_fk" FOREIGN KEY ("updated_by_staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blog_slug_redirects" ADD CONSTRAINT "blog_slug_redirects_post_id_blog_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."blog_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "blog_post_products_post_id_sort_order_key" ON "blog_post_products" USING btree ("post_id","sort_order");--> statement-breakpoint
CREATE INDEX "blog_post_products_product_id_idx" ON "blog_post_products" USING btree ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "blog_posts_slug_live_key" ON "blog_posts" USING btree ("slug") WHERE "blog_posts"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "blog_posts_published_at_idx" ON "blog_posts" USING btree ("published_at" DESC NULLS LAST) WHERE "blog_posts"."status" = 'published' and "blog_posts"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "blog_posts_updated_at_idx" ON "blog_posts" USING btree ("updated_at" DESC NULLS LAST) WHERE "blog_posts"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "blog_posts_created_by_staff_user_id_idx" ON "blog_posts" USING btree ("created_by_staff_user_id");--> statement-breakpoint
CREATE INDEX "blog_posts_updated_by_staff_user_id_idx" ON "blog_posts" USING btree ("updated_by_staff_user_id");--> statement-breakpoint
CREATE INDEX "blog_slug_redirects_post_id_idx" ON "blog_slug_redirects" USING btree ("post_id");--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON "blog_posts" FOR EACH ROW EXECUTE FUNCTION set_updated_at();

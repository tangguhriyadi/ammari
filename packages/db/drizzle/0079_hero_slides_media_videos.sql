-- 0079: hero carousel slides + product/hero videos (docs/plans/hero-carousel-and-product-video.md §2).
-- Expand-only: a new table the previous release never reads, and a `slides` key ADDED to the hero
-- row's JSONB next to the legacy single-hero keys, which stay (the previous release keeps rendering
-- them; the new admin keeps mirroring slide 1 into them on every save).
CREATE TABLE "media_videos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_kind" text NOT NULL,
	"product_id" uuid,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'uploading' NOT NULL,
	"failure_reason" text,
	"source_key" text NOT NULL,
	"source_content_type" text NOT NULL,
	"source_bytes" bigint NOT NULL,
	"storage_key" text,
	"renditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"poster_storage_key" text,
	"poster_width" integer,
	"poster_height" integer,
	"poster_is_custom" boolean DEFAULT false NOT NULL,
	"duration_ms" integer,
	"width" integer,
	"height" integer,
	"attempts" integer DEFAULT 0 NOT NULL,
	"processing_started_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"created_by_staff_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_videos_source_key_unique" UNIQUE("source_key"),
	CONSTRAINT "media_videos_owner_kind_check" CHECK ("media_videos"."owner_kind" in ('product', 'hero')),
	CONSTRAINT "media_videos_status_check" CHECK ("media_videos"."status" in ('uploading', 'processing', 'ready', 'failed')),
	CONSTRAINT "media_videos_owner_product_check" CHECK (("media_videos"."owner_kind" = 'product') = ("media_videos"."product_id" is not null)),
	CONSTRAINT "media_videos_failure_reason_check" CHECK (("media_videos"."status" = 'failed') = ("media_videos"."failure_reason" is not null)),
	CONSTRAINT "media_videos_ready_check" CHECK ("media_videos"."status" <> 'ready' or ("media_videos"."storage_key" is not null and "media_videos"."duration_ms" is not null and "media_videos"."poster_storage_key" is not null)),
	CONSTRAINT "media_videos_source_bytes_check" CHECK ("media_videos"."source_bytes" > 0),
	CONSTRAINT "media_videos_attempts_check" CHECK ("media_videos"."attempts" >= 0),
	CONSTRAINT "media_videos_duration_ms_check" CHECK ("media_videos"."duration_ms" is null or "media_videos"."duration_ms" > 0)
);
--> statement-breakpoint
ALTER TABLE "media_videos" ADD CONSTRAINT "media_videos_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_videos" ADD CONSTRAINT "media_videos_created_by_staff_user_id_staff_users_id_fk" FOREIGN KEY ("created_by_staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_videos_product_id_sort_order_idx" ON "media_videos" USING btree ("product_id","sort_order");--> statement-breakpoint
CREATE INDEX "media_videos_pending_idx" ON "media_videos" USING btree ("created_at") WHERE "media_videos"."status" in ('uploading', 'processing');--> statement-breakpoint
CREATE INDEX "media_videos_created_by_staff_user_id_idx" ON "media_videos" USING btree ("created_by_staff_user_id");--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON "media_videos" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
-- Backfill: the existing single hero becomes slide 1, in draft and (when published) in published
-- content. Only a hero that has a headline and an image and no `slides` yet (idempotent; a hero
-- without an image stays slide-less, the admin form then starts with one empty slide). The text
-- tone/position match how the single hero renders today (ink text, top-left). The slide id is the
-- section row's own id, so draft and published get the SAME id and an unchanged hero does not
-- start showing "Ada perubahan belum diterbitkan" (the admin compares the two JSON values).
UPDATE "storefront_homepage_sections" AS s
SET "draft_content" = s."draft_content" || jsonb_build_object('slides', jsonb_build_array(jsonb_build_object(
      'id', s."id",
      'isActive', true,
      'media', jsonb_build_object('kind', 'image', 'image', s."draft_content"->'image'),
      'eyebrow', coalesce(s."draft_content"->>'eyebrow', ''),
      'title', s."draft_content"->>'headline',
      'subtitle', '',
      'ctaLabel', coalesce(s."draft_content"->>'ctaLabel', ''),
      'ctaTarget', coalesce(s."draft_content"->'ctaTarget', '{"type":"anchor"}'::jsonb),
      'textTone', 'dark',
      'textPosition', 'left'
    )))
WHERE s."key" = 'hero'
  AND jsonb_typeof(s."draft_content") = 'object'
  AND NOT (s."draft_content" ? 'slides')
  AND coalesce(s."draft_content"->>'headline', '') <> ''
  AND jsonb_typeof(s."draft_content"->'image') = 'object';
--> statement-breakpoint
UPDATE "storefront_homepage_sections" AS s
SET "published_content" = s."published_content" || jsonb_build_object('slides', jsonb_build_array(jsonb_build_object(
      'id', s."id",
      'isActive', true,
      'media', jsonb_build_object('kind', 'image', 'image', s."published_content"->'image'),
      'eyebrow', coalesce(s."published_content"->>'eyebrow', ''),
      'title', s."published_content"->>'headline',
      'subtitle', '',
      'ctaLabel', coalesce(s."published_content"->>'ctaLabel', ''),
      'ctaTarget', coalesce(s."published_content"->'ctaTarget', '{"type":"anchor"}'::jsonb),
      'textTone', 'dark',
      'textPosition', 'left'
    )))
WHERE s."key" = 'hero'
  AND jsonb_typeof(s."published_content") = 'object'
  AND NOT (s."published_content" ? 'slides')
  AND coalesce(s."published_content"->>'headline', '') <> ''
  AND jsonb_typeof(s."published_content"->'image') = 'object';

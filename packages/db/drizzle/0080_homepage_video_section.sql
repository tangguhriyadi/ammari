-- 0080: the homepage "Video" section (docs/plans/hero-carousel-and-product-video.md §14). Expand-only: both CHECKs
-- only WIDEN (a new section key `video`, a new media_videos owner kind `home_video`), and the new
-- section row is reference data the code depends on, so it ships here (not seed.ts), seeded like
-- migration 0019 seeded the other four: empty draft, visible, never published. The previous release
-- never writes either new value and ignores a section key it does not know.
ALTER TABLE "storefront_homepage_sections" DROP CONSTRAINT "storefront_homepage_sections_key_check";--> statement-breakpoint
ALTER TABLE "media_videos" DROP CONSTRAINT "media_videos_owner_kind_check";--> statement-breakpoint
ALTER TABLE "storefront_homepage_sections" ADD CONSTRAINT "storefront_homepage_sections_key_check" CHECK ("storefront_homepage_sections"."key" in ('hero', 'product_grid', 'video', 'feature_block', 'why_ammari'));--> statement-breakpoint
ALTER TABLE "media_videos" ADD CONSTRAINT "media_videos_owner_kind_check" CHECK ("media_videos"."owner_kind" in ('product', 'hero', 'home_video'));--> statement-breakpoint
INSERT INTO "storefront_homepage_sections" ("key", "draft_is_visible", "draft_content")
VALUES ('video', true, '{}'::jsonb)
ON CONFLICT ("key") DO NOTHING;

-- 0076: Pengaturan Toko "Akun resmi" (Organization JSON-LD sameAs) and an uploaded homepage share image (og:image).
-- Six nullable columns, no default, no constraint: expand-only, the previous release never reads them (rollback-safe).
ALTER TABLE "store_settings" ADD COLUMN "social_tiktok_url" text;--> statement-breakpoint
ALTER TABLE "store_settings" ADD COLUMN "social_instagram_url" text;--> statement-breakpoint
ALTER TABLE "store_settings" ADD COLUMN "social_shopee_url" text;--> statement-breakpoint
ALTER TABLE "store_settings" ADD COLUMN "social_facebook_url" text;--> statement-breakpoint
ALTER TABLE "store_settings" ADD COLUMN "social_youtube_url" text;--> statement-breakpoint
ALTER TABLE "store_settings" ADD COLUMN "share_image_key" text;
-- Migration 0083: first-party visitor analytics (docs/plans/visitor-analytics.md §5, session S1).
-- Expand-only: nine new tables plus the analytics.view permission row and its grants to super_admin
-- and owner. Nothing the previously deployed release reads or writes changes, so a rollback to it is
-- safe with these tables present (it never touches them; its permission matrix is built from its own
-- PERMISSIONS catalog, and an unknown key in a role's set only falls back to a raw label).
-- The two FKs are ON DELETE CASCADE, so an order or product delete by the previous release never fails
-- on an analytics row. Grants: the apps' role (ammari_app) gets DML on these tables from the default
-- privileges setupAppRole set (packages/db/src/ops/app-role.ts); nothing is added to PROTECTED_TABLES
-- (retention deletes from analytics_events and analytics_order_attribution).
-- No IP and no User-Agent is stored anywhere: visitor_key is a 16-byte HMAC under a per-day salt
-- (analytics_salts), deleted when its Jakarta day is over.
CREATE TABLE "analytics_daily" (
	"day" date PRIMARY KEY NOT NULL,
	"visitors" integer NOT NULL,
	"sessions" integer NOT NULL,
	"page_views" integer NOT NULL,
	"funnel_view_item" integer NOT NULL,
	"funnel_add_to_cart" integer NOT NULL,
	"funnel_begin_checkout" integer NOT NULL,
	"funnel_purchase" integer NOT NULL,
	"purchases" integer NOT NULL,
	"purchase_revenue" bigint NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analytics_daily_counts_check" CHECK ("analytics_daily"."visitors" >= 0 and "analytics_daily"."sessions" >= 0 and "analytics_daily"."page_views" >= 0 and "analytics_daily"."funnel_view_item" >= 0
        and "analytics_daily"."funnel_add_to_cart" >= 0 and "analytics_daily"."funnel_begin_checkout" >= 0 and "analytics_daily"."funnel_purchase" >= 0
        and "analytics_daily"."purchases" >= 0 and "analytics_daily"."purchase_revenue" >= 0 and "analytics_daily"."funnel_purchase" <= "analytics_daily"."sessions")
);
--> statement-breakpoint
CREATE TABLE "analytics_daily_devices" (
	"day" date NOT NULL,
	"device" text NOT NULL,
	"browser" text NOT NULL,
	"sessions" integer NOT NULL,
	CONSTRAINT "analytics_daily_devices_pkey" PRIMARY KEY("day","device","browser"),
	CONSTRAINT "analytics_daily_devices_device_check" CHECK ("analytics_daily_devices"."device" in ('mobile', 'tablet', 'desktop')),
	CONSTRAINT "analytics_daily_devices_browser_check" CHECK ("analytics_daily_devices"."browser" in ('chrome', 'safari', 'samsung', 'firefox', 'edge', 'instagram', 'facebook', 'tiktok', 'other')),
	CONSTRAINT "analytics_daily_devices_sessions_check" CHECK ("analytics_daily_devices"."sessions" >= 0)
);
--> statement-breakpoint
CREATE TABLE "analytics_daily_locations" (
	"day" date NOT NULL,
	"country" text NOT NULL,
	"region" text NOT NULL,
	"city" text NOT NULL,
	"sessions" integer NOT NULL,
	CONSTRAINT "analytics_daily_locations_pkey" PRIMARY KEY("day","country","region","city"),
	CONSTRAINT "analytics_daily_locations_check" CHECK (("analytics_daily_locations"."country" = '' or "analytics_daily_locations"."country" ~ '^[A-Z]{2}$')
        and char_length("analytics_daily_locations"."region") <= 80
        and char_length("analytics_daily_locations"."city") <= 80
        and "analytics_daily_locations"."sessions" >= 0)
);
--> statement-breakpoint
CREATE TABLE "analytics_daily_pages" (
	"day" date NOT NULL,
	"path" text NOT NULL,
	"page_views" integer NOT NULL,
	"visitors" integer NOT NULL,
	CONSTRAINT "analytics_daily_pages_pkey" PRIMARY KEY("day","path"),
	CONSTRAINT "analytics_daily_pages_check" CHECK (("analytics_daily_pages"."path" = '(lainnya)' or (left("analytics_daily_pages"."path", 1) = '/' and char_length("analytics_daily_pages"."path") <= 200))
        and "analytics_daily_pages"."page_views" >= 0 and "analytics_daily_pages"."visitors" >= 0)
);
--> statement-breakpoint
CREATE TABLE "analytics_daily_products" (
	"day" date NOT NULL,
	"product_id" uuid NOT NULL,
	"views" integer NOT NULL,
	"add_to_carts" integer NOT NULL,
	"purchases" integer NOT NULL,
	CONSTRAINT "analytics_daily_products_pkey" PRIMARY KEY("day","product_id"),
	CONSTRAINT "analytics_daily_products_counts_check" CHECK ("analytics_daily_products"."views" >= 0 and "analytics_daily_products"."add_to_carts" >= 0 and "analytics_daily_products"."purchases" >= 0)
);
--> statement-breakpoint
CREATE TABLE "analytics_daily_sources" (
	"day" date NOT NULL,
	"source" text NOT NULL,
	"via_link_in_bio" boolean NOT NULL,
	"campaign" text NOT NULL,
	"sessions" integer NOT NULL,
	"visitors" integer NOT NULL,
	"purchases" integer NOT NULL,
	"revenue" bigint NOT NULL,
	CONSTRAINT "analytics_daily_sources_pkey" PRIMARY KEY("day","source","via_link_in_bio","campaign"),
	CONSTRAINT "analytics_daily_sources_source_check" CHECK ("analytics_daily_sources"."source" in ('google', 'instagram', 'tiktok', 'facebook', 'whatsapp', 'shopee', 'direct', 'other')),
	CONSTRAINT "analytics_daily_sources_check" CHECK (char_length("analytics_daily_sources"."campaign") <= 100
        and "analytics_daily_sources"."sessions" >= 0 and "analytics_daily_sources"."visitors" >= 0 and "analytics_daily_sources"."purchases" >= 0 and "analytics_daily_sources"."revenue" >= 0)
);
--> statement-breakpoint
CREATE TABLE "analytics_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "analytics_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"day" date NOT NULL,
	"visitor_key" "bytea" NOT NULL,
	"event_type" text NOT NULL,
	"path" text NOT NULL,
	"product_id" uuid,
	"referrer_host" text,
	"utm_source" text,
	"utm_medium" text,
	"utm_campaign" text,
	"source" text NOT NULL,
	"device" text NOT NULL,
	"browser" text NOT NULL,
	"country" text,
	"region" text,
	"city" text,
	CONSTRAINT "analytics_events_visitor_key_length_check" CHECK (octet_length("analytics_events"."visitor_key") = 16),
	CONSTRAINT "analytics_events_event_type_check" CHECK ("analytics_events"."event_type" in ('page_view', 'view_item', 'add_to_cart', 'begin_checkout')),
	CONSTRAINT "analytics_events_path_check" CHECK (left("analytics_events"."path", 1) = '/' and char_length("analytics_events"."path") <= 200),
	CONSTRAINT "analytics_events_product_id_check" CHECK (("analytics_events"."event_type" in ('view_item', 'add_to_cart')) = ("analytics_events"."product_id" is not null)),
	CONSTRAINT "analytics_events_referrer_host_check" CHECK ("analytics_events"."referrer_host" is null or char_length("analytics_events"."referrer_host") between 1 and 253),
	CONSTRAINT "analytics_events_utm_check" CHECK (("analytics_events"."utm_source" is null or char_length("analytics_events"."utm_source") between 1 and 100)
        and ("analytics_events"."utm_medium" is null or char_length("analytics_events"."utm_medium") between 1 and 100)
        and ("analytics_events"."utm_campaign" is null or char_length("analytics_events"."utm_campaign") between 1 and 100)),
	CONSTRAINT "analytics_events_source_check" CHECK ("analytics_events"."source" in ('google', 'instagram', 'tiktok', 'facebook', 'whatsapp', 'shopee', 'direct', 'other')),
	CONSTRAINT "analytics_events_device_check" CHECK ("analytics_events"."device" in ('mobile', 'tablet', 'desktop')),
	CONSTRAINT "analytics_events_browser_check" CHECK ("analytics_events"."browser" in ('chrome', 'safari', 'samsung', 'firefox', 'edge', 'instagram', 'facebook', 'tiktok', 'other')),
	CONSTRAINT "analytics_events_geo_check" CHECK (("analytics_events"."country" is null or "analytics_events"."country" ~ '^[A-Z]{2}$')
        and ("analytics_events"."region" is null or char_length("analytics_events"."region") between 1 and 80)
        and ("analytics_events"."city" is null or char_length("analytics_events"."city") between 1 and 80))
);
--> statement-breakpoint
CREATE TABLE "analytics_order_attribution" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "analytics_order_attribution_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"order_id" uuid NOT NULL,
	"visitor_key" "bytea" NOT NULL,
	"day" date NOT NULL,
	"placed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "analytics_order_attribution_order_id_key" UNIQUE("order_id"),
	CONSTRAINT "analytics_order_attribution_visitor_key_length_check" CHECK (octet_length("analytics_order_attribution"."visitor_key") = 16)
);
--> statement-breakpoint
CREATE TABLE "analytics_salts" (
	"day" date PRIMARY KEY NOT NULL,
	"salt" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analytics_salts_salt_length_check" CHECK (octet_length("analytics_salts"."salt") = 32)
);
--> statement-breakpoint
ALTER TABLE "analytics_daily_products" ADD CONSTRAINT "analytics_daily_products_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_order_attribution" ADD CONSTRAINT "analytics_order_attribution_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "analytics_daily_products_product_id_idx" ON "analytics_daily_products" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "analytics_events_day_visitor_idx" ON "analytics_events" USING btree ("day","visitor_key","occurred_at");--> statement-breakpoint
CREATE INDEX "analytics_events_occurred_at_brin" ON "analytics_events" USING brin ("occurred_at");--> statement-breakpoint
CREATE INDEX "analytics_order_attribution_day_idx" ON "analytics_order_attribution" USING btree ("day");--> statement-breakpoint
CREATE INDEX "analytics_order_attribution_placed_at_idx" ON "analytics_order_attribution" USING btree ("placed_at");--> statement-breakpoint

-- Plan §6, owner answer 2: the "Pengunjung" page's permission (PERMISSIONS in
-- packages/db/src/rbac/permissions.ts), granted to super_admin and owner only. Same idempotent
-- pattern as 0012/0057.
INSERT INTO "permissions" ("key", "description", "group") VALUES
  ('analytics.view', 'View storefront visitor analytics', 'analytics')
ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r, "permissions" p
WHERE r."key" IN ('super_admin', 'owner') AND p."key" = 'analytics.view'
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

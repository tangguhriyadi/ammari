import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { checkIn, timestamps } from "./columns";
import { HOMEPAGE_SECTION_KEYS, INFO_PAGE_SLUGS, SIZES, type Size } from "./constants";
import { staffUsers } from "./rbac";
import {
  ANNOUNCEMENT_BAR_DEFAULT_TEXT,
  ANNOUNCEMENT_BAR_TEXT_MAX_LENGTH,
  HOMEPAGE_META_DESCRIPTION_MAX_LENGTH,
  HOMEPAGE_META_TITLE_MAX_LENGTH,
} from "../storefront/settings";

// ---------- Homepage content (docs/plans/storefront-cms.md, migration 0019) ----------

// One row per fixed section key — NOT a generic page builder. Draft/publish is modeled as two
// parallel JSONB columns on the SAME row, not a child table per section (tiles, "Kenapa Ammari"
// points): this content is edited by exactly one person at a time, never joined against by
// anything else, and its "child rows" have no identity or lifecycle of their own — same
// reasoning this schema already applies to products.highlights (a plain array, not a child
// table). This shape also makes "publish every section atomically" a single
// `UPDATE ... WHERE key = ANY(...)` in one transaction, not a copy-step across several child
// tables per section. Each `*_content` value is validated by a per-key Zod schema at save time
// (app code, a later session) — never trusted as-is from the client, and NOT enforced by a DB
// CHECK here (Postgres JSONB has no per-shape constraint short of a much larger hand-written
// CHECK expression, which would just duplicate the Zod schema in SQL).
//
// The 4 rows (one per HOMEPAGE_SECTION_KEYS key) are seeded by migration 0019 itself, not
// seed.ts — CLAUDE.md's "reference data the code depends on ships in a migration" rule: the
// storefront needs these rows to exist in order to render at all (the renderer, session 7,
// simply reads 4 rows and skips any that are hidden/unpublished), same category as a permission
// key or a channel id. Seeded with an empty `{}` placeholder `draft_content`/`published_content`
// left null (unpublished) — not a shape that already satisfies the future save-time Zod schema,
// since nothing reads or renders this column yet and locking in a shape here would only risk
// drifting from whatever that schema ends up being.
export const storefrontHomepageSections = pgTable(
  "storefront_homepage_sections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").notNull().unique(),
    draftIsVisible: boolean("draft_is_visible").notNull().default(true),
    draftContent: jsonb("draft_content").notNull().default({}),
    // Bumped by application code on every draft save (not a DB trigger) — a single-column
    // "last touched" timestamp, distinct from the `timestamps()` helper's created/updated pair
    // (this table has no created_at; a section row is never "created" by a user action, only
    // seeded once).
    draftUpdatedAt: timestamp("draft_updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    // Null until the first "Terbitkan" — see getPublishedHomepageContent (storefront/queries.ts),
    // which treats a null published_content/published_is_visible as "never published, render
    // nothing for this section."
    publishedIsVisible: boolean("published_is_visible"),
    publishedContent: jsonb("published_content"),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
    publishedByStaffUserId: uuid("published_by_staff_user_id").references(() => staffUsers.id, {
      onDelete: "restrict",
    }),
    // Hero row only (migration 0029): the object key of the 1200x630 Open Graph JPEG generated
    // from the PUBLISHED Hero image at "Terbitkan" time (apps/admin lib/content/hero-og-image.ts).
    // Null = no Hero image published, or generation failed, and apps/web falls back to its static
    // placeholder OG image. A column rather than a key derived from the published image's
    // storageKey because a Hero published before this column existed has no generated JPEG at
    // all, and a derived key would point every social preview at a 404 until the next publish.
    publishedOgImageKey: text("published_og_image_key"),
  },
  (table) => [
    check("storefront_homepage_sections_key_check", checkIn(table.key, HOMEPAGE_SECTION_KEYS)),
    index("storefront_homepage_sections_published_by_staff_user_id_idx").on(table.publishedByStaffUserId),
  ],
);

// ---------- Link-in-bio page (/links, migration 0081) ----------

// A singleton row (the `singleton` CHECK + UNIQUE keep it to one): the /links button list with its
// own draft/publish, independent of the homepage's atomic publish. A table of its own rather than a
// new homepage section key or info-page slug on purpose: both of those have key CHECKs, and a
// release that does not know the new key would list the extra row in /content (Beranda: a row with
// no label and no route). Nothing in the previous release reads this table. `draft_buttons` null =
// never saved (the admin shows the defaults); `published_buttons` null = never published (the
// storefront renders the same defaults). Each value is validated by the admin's Zod schema at save
// time, not by a DB CHECK (same reasoning as storefront_homepage_sections).
export const storefrontLinkPage = pgTable(
  "storefront_link_page",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    singleton: boolean("singleton").notNull().default(true).unique(),
    draftButtons: jsonb("draft_buttons"),
    draftUpdatedAt: timestamp("draft_updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    publishedButtons: jsonb("published_buttons"),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
    publishedByStaffUserId: uuid("published_by_staff_user_id").references(() => staffUsers.id, { onDelete: "restrict" }),
  },
  (table) => [
    check("storefront_link_page_singleton_check", sql`${table.singleton}`),
    index("storefront_link_page_published_by_staff_user_id_idx").on(table.publishedByStaffUserId),
  ],
);

// ---------- Size charts (docs/plans/storefront-cms.md, migration 0019) ----------

// A reusable, named group of size_chart_rows that a product points to (products.size_chart_id,
// see catalog.ts) — most products likely share one chart, nothing forces it.
export const sizeCharts = pgTable("size_charts", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  ...timestamps(),
});

// Fixed measurement columns, not admin-defined ones — replaces an earlier
// columns/values-parallel-array design that needed app-level "same length as the parent's
// column list" validation; a plain relational table with named, individually-CHECKed columns is
// simpler and safer now that the 4 measurements are fixed. `size` excludes ALLSIZE: an
// `all_size` product has nothing to tabulate (products.allsize_fit_note is shown instead).
export const sizeChartRows = pgTable(
  "size_chart_rows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sizeChartId: uuid("size_chart_id")
      .notNull()
      .references(() => sizeCharts.id, { onDelete: "cascade" }),
    size: text("size").$type<Size>().notNull(),
    bustCm: integer("bust_cm").notNull(), // Lingkar dada
    lengthCm: integer("length_cm").notNull(), // Panjang gamis
    sleeveLengthCm: integer("sleeve_length_cm").notNull(), // Panjang lengan
    // Rekomendasi tinggi badan, stored as two integers (CHECK max >= min) rather than a single
    // pre-formatted "150-160" string, so the range stays queryable/validated instead of being
    // baked into display text at write time — the PDP formats it as "150-160 cm", or just
    // "150 cm" when min = max.
    heightRecommendationMinCm: integer("height_recommendation_min_cm").notNull(),
    heightRecommendationMaxCm: integer("height_recommendation_max_cm").notNull(),
    ...timestamps(),
  },
  (table) => [
    index("size_chart_rows_size_chart_id_idx").on(table.sizeChartId),
    unique("size_chart_rows_size_chart_id_size_key").on(table.sizeChartId, table.size),
    check("size_chart_rows_size_check", checkIn(table.size, SIZES)),
    check("size_chart_rows_size_not_allsize_check", sql`${table.size} <> 'ALLSIZE'`),
    check("size_chart_rows_bust_cm_check", sql`${table.bustCm} > 0`),
    check("size_chart_rows_length_cm_check", sql`${table.lengthCm} > 0`),
    check("size_chart_rows_sleeve_length_cm_check", sql`${table.sleeveLengthCm} > 0`),
    check("size_chart_rows_height_recommendation_min_cm_check", sql`${table.heightRecommendationMinCm} > 0`),
    check("size_chart_rows_height_recommendation_max_cm_check", sql`${table.heightRecommendationMaxCm} > 0`),
    check(
      "size_chart_rows_height_recommendation_range_check",
      sql`${table.heightRecommendationMaxCm} >= ${table.heightRecommendationMinCm}`,
    ),
  ],
);

// ---------- Info pages (docs/plans/storefront-cms.md Phase 2, session 8, migration 0020) ----------

// A fixed set of 5 slugs (INFO_PAGE_SLUGS), not a generic page builder — same reasoning
// HOMEPAGE_SECTION_KEYS already gives. Each page gets its OWN independent draft/publish (unlike
// the homepage's one atomic "Terbitkan" across all 4 sections): these pages have no cross-page
// consistency requirement the way the homepage's 4 sections do, so publishing one never needs to
// wait on another. Body format matches the storefront description exactly — sanitized HTML via
// @ammari/content-sanitize (TipTap on the admin side), not Markdown — see the plan's "Phase 2"
// section for the owner decision overriding this doc's own earlier Markdown design.
//
// "privacy-policy"/"terms-of-service" are seeded by migration 0020 with their CURRENT hard-coded
// placeholder text (apps/web/src/app/privacy-policy, terms-of-service) already in
// published_body — not starting from an empty draft like a new info page would — because both
// routes are registered in the Google OAuth consent screen and used for payment-gateway
// verification, so they can never 404 or go blank even for a moment. That seed is placeholder
// text, not real legal copy; the owner must replace it before launch (see the session's own
// implementation report).
export const infoPages = pgTable(
  "info_pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    draftBody: text("draft_body").notNull(),
    draftUpdatedAt: timestamp("draft_updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    // Null until the first publish — same "never render a null published value" contract
    // storefrontHomepageSections.publishedContent already uses.
    publishedBody: text("published_body"),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
    publishedByStaffUserId: uuid("published_by_staff_user_id").references(() => staffUsers.id, {
      onDelete: "restrict",
    }),
  },
  (table) => [
    check("info_pages_slug_check", checkIn(table.slug, INFO_PAGE_SLUGS)),
    index("info_pages_published_by_staff_user_id_idx").on(table.publishedByStaffUserId),
  ],
);

// ---------- Store settings (docs/plans/storefront-cms.md Phase 2, session 8, migration 0020) ----------

// A genuine singleton — `id` fixed to 1 by the CHECK below, same idiom any single-row settings
// table uses (there is exactly one store, so there is exactly one row, ever). Save = live, no
// draft/publish pair (unlike the homepage or info pages): these are single factual values with
// no "half-finished composition" risk the draft/publish mechanism exists to protect against —
// same reasoning the original plan gives for products.is_published_on_storefront. `whatsappNumber`
// is stored already normalized to `wa.me` format (country code, digits only, e.g.
// "6281234567890") by the admin action that writes it (apps/admin/src/lib/content/
// store-settings.ts's normalizeWhatsappNumber) — never re-validated/re-normalized by a reader.
export const storeSettings = pgTable(
  "store_settings",
  {
    id: integer("id").primaryKey().default(1),
    whatsappNumber: text("whatsapp_number"),
    supportEmail: text("support_email"),
    businessAddress: text("business_address"),
    // The PDP trust row's 3rd item + (optionally) linked from the "Pengembalian & penukaran" info
    // page — a short plain-text summary, not rich text (one line, no formatting need, same
    // reasoning products.allsize_fit_note is plain text).
    returnPolicySummary: text("return_policy_summary"),
    // Migration 0029: the full-width bar above the storefront nav. On by default with the
    // default text, so the bar appears as soon as this ships. Null/empty text hides the bar the
    // same as `enabled = false`.
    announcementBarEnabled: boolean("announcement_bar_enabled").notNull().default(true),
    announcementBarText: text("announcement_bar_text").default(ANNOUNCEMENT_BAR_DEFAULT_TEXT),
    // Migration 0029: "/"'s <title>/meta description/og:title/og:description. Null = the code
    // default (@ammari/db/storefront-settings), so the default can be reworded without a migration.
    homepageMetaTitle: text("homepage_meta_title"),
    homepageMetaDescription: text("homepage_meta_description"),
    // Migration 0076: "Akun resmi" profile URLs, rendered as the Organization JSON-LD's sameAs.
    // Stored already normalized (normalizeSocialProfileUrl); null = not linked.
    socialTiktokUrl: text("social_tiktok_url"),
    socialInstagramUrl: text("social_instagram_url"),
    socialShopeeUrl: text("social_shopee_url"),
    socialFacebookUrl: text("social_facebook_url"),
    socialYoutubeUrl: text("social_youtube_url"),
    // Migration 0076: object key of the owner-uploaded 1200x630 share JPEG (buildShareImageKey).
    // Null = the Hero-derived OG image, then the static placeholder.
    shareImageKey: text("share_image_key"),
    ...timestamps(),
  },
  (table) => [
    check("store_settings_id_check", sql`${table.id} = 1`),
    check(
      "store_settings_announcement_bar_text_length_check",
      sql`char_length(${table.announcementBarText}) <= ${sql.raw(String(ANNOUNCEMENT_BAR_TEXT_MAX_LENGTH))}`,
    ),
    check(
      "store_settings_homepage_meta_title_length_check",
      sql`char_length(${table.homepageMetaTitle}) <= ${sql.raw(String(HOMEPAGE_META_TITLE_MAX_LENGTH))}`,
    ),
    check(
      "store_settings_homepage_meta_description_length_check",
      sql`char_length(${table.homepageMetaDescription}) <= ${sql.raw(String(HOMEPAGE_META_DESCRIPTION_MAX_LENGTH))}`,
    ),
  ],
);

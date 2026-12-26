# Plan: Blog "Catatan Ammari" (`/blog`)

Status (2026-12-25): **Approved.** The owner answered all of §12 on 2026-12-25, and the answers are
written into the sections below. **S1, S2, S3, S4 and S5 built** (see the notes at the end of §10);
S6 is not built yet.

Goal: the owner's wife can write, schedule and publish articles from admin (Konten → Blog), and
they appear on the main site at `/blog` with full SEO/GEO plumbing (JSON-LD, sitemap, llms.txt,
RSS), linking to the products they mention. No comments.

Reference inspected: jamisesyari.com/id/blogs/jamises-note. Listing = newest post as a
full-width hero card (cover, uppercase title, "Read more"), then a 3-column grid (cover, date,
title, excerpt). Post = wide cover, date, uppercase title, ~900-word body with h2/h3 and several
images, "Read more" to other posts, Article + BreadcrumbList JSON-LD.

---

## 1. Grounding: what exists and what it means for this feature

| Existing piece | Where | Consequence |
|---|---|---|
| Info-page rich text: TipTap with individual extensions, `allowHeading` → **h2 only**; sanitizer allows `p strong em ul ol li br h2`, **no attributes at all** | `apps/admin/src/app/(shell)/products/_components/rich-text-editor.tsx`, `packages/content-sanitize/src/index.ts` | "Same format as info pages" is **not enough**: the blog needs h3, links and inline images with alt and caption. This plan adds a **third, wider allowlist** (`sanitizeBlogPostHtml`), so the description and info-page allowlists stay unchanged. |
| Content image pipeline: `uploadContentImage` (sniff, EXIF rotate, strip, WebP 400/800/1600), min 1200×600 desktop / 750×1000 phone, orphan cleanup `cleanupOrphanedContentImages`, key builder `buildContentImageStorageKey` (typed to `HomepageSectionKey`) | `apps/admin/src/lib/content/content-image-*.ts` | Reused. The key builder gets a blog variant, `content/blog/<postId>/<imageId>`. Responsive `<picture>` helpers (`buildContentImageSrcSet`, `contentVariantWidth`, `feature-block-picture.ts`) give real-width srcsets. |
| Revalidation: admin → `WEB_INTERNAL_URL/api/revalidate` (secret header, never throws, 1 h TTL floor), hand-synced tag literals | `apps/admin/src/lib/revalidate.ts`, `apps/web/src/app/api/revalidate/route.ts` | New tags `storefront:blog` and `storefront:blog:post:<slug>`, same mechanism. |
| Storefront caching: **every route is `force-dynamic`**. The root layout does (cached) DB reads, and the PDP went dynamic for per-request discount pricing. Data is cached with `unstable_cache` + tags + 1 h TTL. | `apps/web/src/app/layout.tsx`, `lib/content/*-data.ts` | See §6 for whether blog pages can be ISR. |
| Conditional nav: the footer already shows About/FAQ only once published (`getPublishedExtraPages`, read in the layout). The header is a DB-free server component. The **desktop header centre is empty at the owner's request**. The mobile menu has a static `LINKS` array. | `components/header.tsx`, `mobile-nav.tsx`, `footer.tsx`, `lib/content/extra-pages-data.ts` | "Blog" follows the same pattern: the layout computes `hasPublishedBlogPost` and passes it down. On desktop, the centre nav shows "KOLEKSI · BLOG" only while a post is live, and stays empty otherwise (owner answer 2). |
| SEO helpers: `buildBreadcrumbJsonLd`, `buildOrganizationJsonLd` (logo `/logos/ammari-mark-512.png`), `serializeJsonLd`, `buildSitemap`, `buildLlmsTxt` + `containsForbiddenText` (drops lines naming "Bandung", "dikirim dari", "midtrans"), `publicPageRobots`/noindex on non-prod | `apps/web/src/lib/seo/*` | Extended, not duplicated. |
| `ProductTileGrid` (2/3/4 cols) + storefront product query by ids (active **and** `is_published_on_storefront`) + `PricedProductTile` | `components/product-tile-grid.tsx`, `packages/db/src/storefront/queries.ts` | "Produk di artikel ini" reuses both, so hidden or inactive products drop out by construction. |
| Signed draft preview (HMAC, 15 min) for the homepage; `/preview` is a private, noindex path | `apps/admin/src/lib/content/preview-token.ts`, `apps/web/src/app/preview` | Reused for a post preview with purpose `blog-draft:<postId>`. |
| RBAC `content.manage` gates all of Konten (one permission, no view/manage split) | `packages/db/src/rbac/permissions.ts`, `apps/admin/src/lib/nav/config.ts` | **Reuse `content.manage`**: no new permission, so no RBAC migration. A blog-only writer role can still be built later by granting `content.manage`. That grants the rest of Konten too, so a separate `blog.manage` is the follow-up if that is ever unwanted (owner answer 7: reuse `content.manage` for now). |
| `audit_log` (open-ended `entity_type`/`action`) + label catalog with a test that fails on any unlabelled write | `apps/admin/src/lib/activity-log/catalog.ts` | New `blog_post` pairs are labelled in the catalog. |
| App DB role: default privileges give tables created by later migrations the same grants; `appRoleProblems` checks this | `packages/db/src/ops/app-role.ts`, `test/app-role.test.ts` | No hand-written GRANT. The migration test asserts `appRoleProblems` is empty after 0084. |
| Last migration `0083_visitor_analytics.sql` | `packages/db/drizzle` | This feature is **`0084_blog.sql`**. |

## 2. Scope / non-goals

In scope: §3–§8. Out of scope for v1:
- comments, tags/categories, search, per-person author bylines, multiple languages;
- restoring a soft-deleted post from the UI (it can be restored in the DB);
- a separate draft copy of a published post (owner answer 1: saving a published post is live,
  and "Pratinjau" is how to check first);
- an inline product block inside the body (owner answer 10: products show only in "Produk di
  artikel ini" for v1; see §11);
- a cron job (scheduling works without one, §6.2).

## 3. Data model — migration `0084_blog.sql` (expand-only)

Three new tables. Nothing existing is altered, so the previous release never reads or writes
them.

### 3.1 `blog_posts`

| column | type | notes |
|---|---|---|
| `id` | uuid pk default random | |
| `slug` | text not null | CHECK `^[a-z0-9]+(-[a-z0-9]+)*$`, 3–80 chars. Partial UNIQUE `WHERE deleted_at IS NULL`, so a soft-deleted post's slug can be reused (owner answer 5). |
| `title` | text not null | 1–120 chars (CHECK). |
| `excerpt` | text not null default '' | ≤ 200 chars (CHECK). Required at publish (app). |
| `body_html` | text not null default '' | Sanitized with `sanitizeBlogPostHtml` on save, ≤ 200 000 chars. |
| `cover_image` | jsonb null | The existing `ContentImage` shape (`storageKey`, `width`, `height`, `sizes`, `alt`, optional `mobileStorageKey`/mobile dims), Zod-validated, same as the homepage. |
| `og_image_key` | text null | A 1200×630 JPEG generated from the cover when it is saved (reuses the `hero-og-image.ts` generator). Null falls back to the site OG image. |
| `seo_title` | text null | ≤ 70 (CHECK). Null → `title`. |
| `seo_description` | text null | ≤ 160 (CHECK). Null → `excerpt`. |
| `status` | text not null default 'draft' | CHECK IN (`draft`, `published`). "Scheduled" is **derived** (`published` + `published_at > now()`), never stored, so no job is needed to flip it. |
| `published_at` | timestamptz null | CHECK `status = 'draft' OR published_at IS NOT NULL`. A future value = scheduled. |
| `content_updated_at` | timestamptz not null default now() | Bumped by the app only when visible content changes. It feeds `dateModified`/`lastmod`, not plain `updated_at`, so a status flip or product re-order does not fake freshness. |
| `deleted_at` | timestamptz null | Soft delete. |
| `created_by_staff_user_id` / `updated_by_staff_user_id` | uuid → staff_users, ON DELETE SET NULL | |
| `revision` | integer not null default 1 | The optimistic-concurrency token (§5.4), bumped by every application write. |
| `created_at` / `updated_at` | `timestamps()` | `updated_at` is maintained by the shared `set_updated_at` trigger. |

Indexes:
- `blog_posts_published_idx` on (`published_at` desc) `WHERE status = 'published' AND deleted_at IS NULL`, for the storefront list;
- (`updated_at` desc) `WHERE deleted_at IS NULL`, for the admin list;
- FK indexes on both staff columns.

Publish-time completeness (cover with alt, excerpt, body, slug) is enforced by Zod in the publish
action, not by the DB, so a draft can be saved half-finished. The one DB backstop:
CHECK `status = 'draft' OR (cover_image IS NOT NULL AND excerpt <> '' AND body_html <> '')`.

### 3.2 `blog_post_products`

`post_id` → blog_posts ON DELETE CASCADE, `product_id` → products **ON DELETE CASCADE** (so a
product delete by any release never fails on a blog link, same reasoning as the analytics FKs),
`sort_order` smallint CHECK `0..3`. PK (`post_id`, `product_id`), UNIQUE (`post_id`,
`sort_order`). The DB itself therefore caps a post at **4 products**, and the save replaces the
set (delete + insert) in the same transaction as the post update. There is an index on
`product_id`.

### 3.3 `blog_slug_redirects`

`from_slug` text **PK** (same slug CHECK), `post_id` → blog_posts ON DELETE CASCADE, `created_at`. Written only by
the "Ubah slug" action, in the same transaction as the slug update:
1. `UPDATE blog_posts SET slug = $new WHERE id = $id AND updated_at = $expected RETURNING`;
2. `INSERT INTO blog_slug_redirects (from_slug, post_id) VALUES ($old, $id) ON CONFLICT (from_slug) DO UPDATE SET post_id = excluded.post_id`;
3. `DELETE FROM blog_slug_redirects WHERE from_slug = $new`, so a live slug always wins over an old redirect.

A unique violation on the slug (23505) is mapped to "Slug sudah dipakai artikel lain", never
pre-checked with a SELECT. Chains (A→B→C) resolve in one hop, because every old slug points at
the post id, not at a slug.

### 3.4 Rollback / backward compatibility

- The previous release never touches the three tables. Its `/content` overview reads only
  `storefront_homepage_sections`, and `/content/pages` reads only `info_pages`. Neither table
  gets a row or column change. A blog is deliberately **not** an `info_pages` slug or a homepage
  key: both have key CHECKs, and an old release would list the unknown row, the same trap
  `storefront_link_page` avoided.
- The old `/activity-log` shows `blog_post` rows with its generic fallback label. **S1 checks that
  the fallback exists**, and if the viewer throws on an unknown pair, fixes it in a release
  *before* this one.
- Rolling back to the old release with the migration applied: the blog vanishes from the storefront
  and admin, and data and images stay. No data loss and no crash.
- Reference data: none (permission reused, no lookup rows), so nothing belongs in `seed.ts`
  beyond optional demo posts for `seed-dev.ts`.
- Retention: n/a (no personal data). Backups: included by default.

## 4. Rich text: format, sanitizer, editor

### 4.1 Allowed output (`sanitizeBlogPostHtml`, new export in `@ammari/content-sanitize`)

Tags: `p strong em ul ol li br h2 h3 a figure img figcaption`. All other tags are unwrapped
(text kept), and `script`/`style` are dropped with their contents, as today.

Attributes (the only ones that survive):
- `a[href]`: `https:` or `mailto:` absolute, or site-relative (`/products/...`, `/blog/...`).
  `rel` and `target` are **set by the renderer**, never taken from input: external links get
  `rel="noopener noreferrer"` and open in the same tab. No `javascript:`/`data:`, and
  protocol-relative `//` is rejected.
- `img`: **no `src`**. Only `data-key` (must match `^content/blog/[0-9a-f-]{36}/[0-9a-f-]{36}$`
  after stripping the env key prefix), `alt` (required: an `img` without non-empty alt is
  dropped), `width`, `height` (positive ints), and `data-sizes` (the variant list). The storefront
  builds `src`/`srcset` from the key, so the body can never point at a third-party URL.
- `figure` wraps exactly one `img` plus an optional `figcaption` (plain text + `em`). The editor
  produces that structure; the sanitizer enforces only tags and attributes (a structure slip is a
  layout problem, not a security one). One exception: a figure left without a valid image is
  dropped together with its caption.

200 000-char cap, rejected before parsing (`ContentTooLargeError`). Called on every save **and**
again at render time (defence in depth, same as info pages). Unit tests use the existing sanitizer
suite style: XSS vectors, attribute smuggling, a foreign `img src`, a missing alt, bad `href`
schemes and nested figures.

### 4.2 Editor (`RichTextEditor` grows opt-in flags; existing callers unchanged)

- `allowHeading` becomes `headingLevels?: (2 | 3)[]`, with the old boolean kept as an alias for
  `[2]`.
- `allowLinks`: `@tiptap/extension-link` pinned at `3.32.0` like the other TipTap packages, with
  `protocols` restricted, `autolink` off, and a small URL dialog (in-app dialog, no `window.prompt`).
- `allowImages`: a custom `blogImage` node rendered as `figure > img + figcaption`. The toolbar
  "Foto" button opens an upload dialog with a file input, a **required** "Teks alternatif (alt)"
  field and an optional "Keterangan". It uploads through the blog image action and inserts the
  node with `data-key`, dimensions and sizes. Alt and caption are editable afterwards by clicking
  the image.
- Pasting HTML or images from elsewhere: pasted images are blocked (toast "Unggah foto lewat
  tombol Foto"), so nothing bypasses the pipeline.
- The blog editor only: a soft lint row under the editor, with no hard block. It warns about:
  - a forbidden word ("Bandung", "dikirim dari"; same regex as llms.txt). Owner answer 9: the
    blog follows the storefront rule and never names the origin city;
  - an image without a caption is fine; an h3 without a preceding h2 gets a warning.

## 5. Admin (`apps/admin`, Konten → Blog)

Every page and action calls `requirePermission("content.manage")` on the server. There is a nav
item "Blog" (group Konten, icon `Newspaper`, permission `content.manage`, `mobilePrimary: false`).

### 5.1 `/content/blog`: list

It shows title, status badge, date and last change, using `CardList` (phones) and
`TableContainer` (md+), both layouts.
- Status badges: **Draf** (muted), **Terjadwal** (with the date), **Terbit** (olive).
- Date: `published_at` in Asia/Jakarta, Indonesian format; "—" for drafts.
- Default sort: drafts and scheduled first, then published by date desc. Filter chips: Semua /
  Draf / Terjadwal / Terbit.
- Empty state: "Belum ada artikel" with a "Tulis artikel" CTA.

### 5.2 `/content/blog/new` and `/content/blog/[id]`: editor

Sections:
- **Judul.** **Slug**: auto from the title (Indonesian-safe slugify, removing diacritics) until
  the user edits it, or until first publish. After first publish it is read-only, with an "Ubah
  slug" button. That opens a dialog: "Link lama akan dialihkan ke link baru." Then it runs the
  §3.3 transaction.
- **Ringkasan**: textarea with a live counter (0/200).
- **Foto sampul**: existing `ContentImageField`, with alt required and an optional "Foto versi HP".
  The minimum is the existing 1200 px; below 1600 px it shows the hint "Disarankan minimal
  1600 px agar tajam di layar besar".
- **Isi artikel**: `RichTextEditor` with `headingLevels={[2,3]} allowLinks allowImages`.
- **Produk di artikel ini**: a picker of **active + storefront-published** products (search by
  name), 0–4, up/down reorder. A linked product that later becomes hidden is flagged "Produk ini
  tidak tampil di toko" and is skipped by the storefront.
- **SEO** (collapsed): SEO title (≤70) and description (≤160), each with a counter. The
  placeholder shows the fallback. A live **Google preview** card (title truncated at about
  60 chars, `ammari.id › blog › slug`, description at about 155) uses the effective values.
- **Publikasi**:
  - status radio Draf/Terbit;
  - "Tanggal terbit" datetime in Asia/Jakarta, defaulting to now on first publish; a future date
    shows "Akan tampil otomatis pada …";
  - "Pratinjau" (signed preview link, §7.4);
  - "Hapus artikel" (an in-app confirm dialog, not `window.confirm`).
- `useUnsavedChangesGuard` covers all fields.

**Never-saved state** (`/new`): only the text fields are live. Cover, inline-image and products
are disabled with the hint "Simpan draf dulu untuk menambahkan foto" (images are keyed by post
id). The first "Simpan draf" creates the row and `router.replace`s to `/content/blog/[id]`. Title
is the only field required to create.

### 5.3 Actions (`apps/admin/src/lib/content/blog.ts` + `blog-schemas.ts`, Zod)

The actions are:
- `createBlogPostAction`
- `saveBlogPostAction(id, expectedRevision, values)`: draft or published. Saving a published post
  updates it live (owner answer 1). The editor shows "Perubahan langsung tampil di toko" next to
  the save button of a published post, and "Pratinjau" next to it.
- `publishBlogPostAction`, `unpublishBlogPostAction` (back to draft)
- `changeBlogPostSlugAction`
- `deleteBlogPostAction` (sets `deleted_at`)
- `uploadBlogImageAction(postId, kind: "cover" | "inline", file)`

Each one:
- writes `audit_log` (`entity_type = "blog_post"`, actions `create`, `update`, `publish`,
  `unpublish`, `change_slug`, `delete`). `before`/`after` carry every field except `body_html`,
  which is recorded as `{ length, sha256 }` so the log stays small. Labels are added to
  `activity-log/catalog.ts`.
- on success, if the post is or was published, calls `revalidateBlog({ slugs: [current, previous?] })`,
  which never throws. The revalidation runs on every published-post save, including a future
  `published_at`, because the cached rows include scheduled posts (§6.2).
- runs orphan image cleanup after save (keys in the old cover and body minus keys in the new
  ones). Soft delete keeps the images.

### 5.4 Concurrency

All writes are `UPDATE … SET …, revision = revision + 1 WHERE id = $id AND deleted_at IS NULL AND revision = $expected RETURNING`.
The token is an integer `revision`, not `updated_at`: the trigger stores microseconds, and a JS `Date`
round-trip keeps only milliseconds, so an `updated_at` equality would never match.
Zero rows means "Artikel ini baru diubah di tab/perangkat lain. Muat ulang halaman." Slug
uniqueness comes from a constraint (23505 mapping), and the product links are replaced inside the
same transaction. There is no check-then-write anywhere.

## 6. Storefront (`apps/web`)

### 6.1 Routes

**`/blog` "Catatan Ammari"**
- H1 "Catatan Ammari" (Cormorant 30 px) and an eyebrow "BLOG".
- Hero card (newest post): full-width cover with a mobile `<source>`, date, title in sentence
  case (Cormorant, no forced uppercase: owner answer 8, per the brand kit), excerpt and
  "BACA SELENGKAPNYA" (the button style is uppercase, as all storefront buttons are).
- Grid: 1/2/3 columns (`grid-cols-1 md:grid-cols-2 lg:grid-cols-3`). A card has a 4:3 cover, date,
  title and a 3-line-clamped excerpt.
- Page 1 shows the hero plus 12 cards. Further pages show 12 cards at `/blog?page=N`.
- "Muat lebih banyak" is a real `<a href="/blog?page=2">` (crawlable, no JS). Each page is
  self-canonical, and an out-of-range page returns 404 (owner answer 4).

**`/blog/[slug]`**
- Lookup: a live post by slug → render. Otherwise a redirect row → `permanentRedirect` (308) to
  the current slug. Otherwise `notFound()`. Draft, scheduled-not-yet and deleted posts all return
  **404**: the same response as a slug that never existed, with no hint the post exists.
- Layout: a wide cover (max 1280 px container, 16:9 desktop, mobile source 4:5), date as
  `<time dateTime>`, the h1 in sentence case (Cormorant, owner answer 8) and a ~680 px reading
  column.
- Body: rendered from re-sanitized HTML via a `transformTags` pass that turns each `img[data-key]`
  into `<img src srcset sizes width height loading="lazy" decoding="async" alt>` and adds link
  `rel`.
- **Produk di artikel ini** (`ProductTileGrid` with the linked, still-published products in
  `sort_order`; the section is hidden if none).
- **Baca juga**: 3 other live posts, newest first, excluding this one, as the same cards as the
  listing.

**Header/footer**: unchanged chrome. The layout's `Promise.all` gains `hasPublishedBlogPost()`
from the same cached list. When it is true:
- the mobile menu gets "Blog" after "Koleksi";
- the footer gets "Blog" in its links column;
- the desktop header's centre nav shows "KOLEKSI · BLOG" (owner answer 2). With no live post the
  centre stays empty as today, since a lone "Koleksi" read as a page title.

The nav label is "Blog", and the listing H1 is "Catatan Ammari" (owner answer 3).

**Dates**: `Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" })`,
for example "25 Desember 2026".

**Analytics**: check `lib/analytics/paths.ts` buckets `/blog/*` sensibly. Page views come for free
from the existing beacon.

### 6.2 Caching, ISR and scheduled visibility

**Can blog pages be ISR? Technically yes, but this plan does not recommend it for v1.** The
reasons:
- The root layout renders store settings, the announcement bar and the conditional
  footer/nav links into every page. An ISR blog page would freeze that chrome until something
  revalidates the blog path, so every Konten save would also have to revalidate `/blog/*`.
- "Produk di artikel ini" shows prices, which resolve discount windows **per request**. That is
  exactly why the PDP went `force-dynamic` (product-discount.md §7). An ISR post could show an
  expired discount.
- A scheduled post would not appear on an ISR listing at its time without a cron to revalidate it,
  and the brief requires "no deploy, automatically".

So blog routes are **`force-dynamic` with tag-cached data**, the same model as every other
storefront page. Render cost is a few cached reads, and Cloudflare does not cache HTML today.

Data caches (`apps/web/src/lib/content/blog-data.ts`, `unstable_cache`, `revalidate: 3600`):
- `getCachedBlogIndex()` (tag `storefront:blog`) holds every `status = 'published' AND deleted_at IS NULL`
  row **including future `published_at`**, without the body: id, slug, title, excerpt, cover,
  published_at and content_updated_at. That is small even at several hundred posts.
- `getCachedBlogPost(slug)` (tags `storefront:blog`, `storefront:blog:post:<slug>`) holds the body
  and product ids. It caches positive results only, like the product cache.
- `getCachedBlogRedirect(slug)` (tag `storefront:blog`).

**Scheduling without cron:** every reader filters `published_at <= now` **at request time** on
the cached rows. A scheduled post becomes visible on the first request after its time, with no
revalidation, job or deploy. The same filter applies to the nav flag, sitemap, llms.txt and RSS.

**Revalidate on publish/update**: `revalidateBlog` posts tags `storefront:blog` and
`storefront:blog:post:<slug>` (plus the old slug on a rename). The 1 h TTL is the floor if the
call fails. Product tiles inside a post come from the existing product-tile caches
(`storefront:products`), so a product save already refreshes them.

If a post grows hot later: revisit the `"use cache"`/Cache Components setup app-wide, not per
route.

### 6.3 Performance (CLS 0, LCP)

- **Post cover** is the LCP element: a `<picture>` with a mobile `<source media>`, and `srcset`
  from **real variant widths** (`contentVariantWidth`, so it never lies about a 1600 that is
  really 1200). The `sizes` value matches the container. It has `fetchPriority="high"`, no lazy,
  and explicit `width`/`height` plus an `aspect-ratio` box. There is no client JS on the page
  beyond the existing beacon.
- **Listing**: the hero card cover gets priority; grid cards use `loading="lazy"` with fixed-ratio
  boxes.
- **Inline images** are lazy, with `width`/`height` from stored dims, so CLS stays 0. Captions are
  plain text.
- Fonts are unchanged (already self-hosted with size-adjusted fallbacks). The Lighthouse check in
  S5 targets CLS 0 and LCP < 2.5 s on mobile for `/blog` and a long post.

## 7. SEO / GEO

### 7.1 Metadata

| | `/blog` | `/blog/[slug]` |
|---|---|---|
| title | "Catatan Ammari \| Ammari" | `(seo_title ?? title) \| Ammari` |
| description | "Tips memilih gamis syar'i dan abaya yang nyaman: panduan bahan, ukuran, busui dan wudhu friendly dari Ammari." (owner answer 3) | `seo_description ?? excerpt` |
| canonical | `/blog` (page N: `/blog?page=N`) | `/blog/<current slug>` |
| OG | site OG image, `og:type website` | `og_image_key` JPEG, else the cover 1600, then the site image. `og:type article`, `article:published_time`, `article:modified_time` |
| robots | `publicPageRobots` (noindex on non-prod, as everywhere) | same |

`<link rel="alternate" type="application/rss+xml" title="Catatan Ammari">` is emitted via
`metadata.alternates.types` on `/blog` and every post. Adding it site-wide would need the root
layout's metadata to depend on the DB, so this plan does not do it.

### 7.2 JSON-LD (new builders in `lib/seo/json-ld.ts`, unit-tested)

- Post: `BlogPosting` with the following properties:
  - `headline` (title, ≤ 110 chars), `description`
  - `image` (cover URLs 1600 + OG)
  - `datePublished` (`published_at`), `dateModified` (`max(published_at, content_updated_at)`)
  - `author` (`{ "@type": "Organization", "@id": "<origin>/#organization", name: "Ammari", url }`;
    always the Organization, never a person: owner answer 6)
  - `publisher` (same `@id`, with `logo` `ImageObject` from `ORGANIZATION_LOGO_PATH`)
  - `mainEntityOfPage`, `inLanguage: "id-ID"`, `isPartOf` → the `Blog` `@id`
- Post breadcrumb: `BreadcrumbList` Beranda › Catatan Ammari › title.
- Listing: `Blog` (`@id <origin>/blog#blog`, `name`, `blogPost` [the first page's posts as
  `BlogPosting` stubs]) plus `BreadcrumbList` Beranda › Catatan Ammari.

### 7.3 Sitemap, llms.txt, RSS

- **sitemap.xml**: `/blog` (lastmod = newest live `content_updated_at`) plus each live post
  (lastmod = `max(published_at, content_updated_at)`). Pagination pages are not included. Data is
  added to `getStorefrontSitemapData` or read from `getCachedBlogIndex`.
- **/llms.txt**: a new "## Blog" section, written only if there is at least one live post. It has
  the latest 20 as `- [Title](url): excerpt`, with the excerpt run through
  `containsForbiddenText` (drop the excerpt, keep the link).
- **/blog/rss.xml**: a route handler, `force-dynamic`, RSS 2.0 with `atom:link rel=self`. It has
  the latest 20 live posts:
  - `title`, `link`, `guid isPermaLink` (the URL), `pubDate` (RFC 822), `description` (excerpt);
  - `enclosure` for the cover, typed `image/webp` with its length unknown. That is legal but
    optional, so it is left out if validators complain.

  Everything is XML-escaped and served as `Content-Type: application/rss+xml; charset=utf-8`. If
  no post is live the response is 404, not an empty feed.
- **robots.ts**: nothing to do (`/blog` is public, `/preview` is already private).

### 7.4 Draft preview

`/preview/blog/[id]?token=…` (under the existing private, noindex `/preview` prefix). The token
is the HMAC from `preview-token.ts` with purpose `blog-draft:<id>` and a 15-minute TTL. The route
renders the same post component **uncached**, with a "Pratinjau — belum tampil di toko" bar, for
any status (draft, scheduled or published) except deleted. Without a valid token it returns 404.

## 8. Security checklist

- `content.manage` is checked server-side in every page, action and upload; customer sessions
  never reach admin (unchanged middleware).
- The sanitizer is the boundary (§4.1). It runs on save and on render, and images are key-only,
  so there is no foreign `src`.
- Upload: the existing sniff/size/dimension limits, keyed under the post id. `postId` is
  verified to exist and not be deleted before upload.
- 404 parity for draft, scheduled, deleted and nonexistent posts. The redirect lookup returns only
  live targets (a redirect to a draft post is a 404).
- No new secrets: `PREVIEW_SECRET` and `REVALIDATE_SECRET` are reused.

## 9. Testing plan

**Unit / integration (Vitest)**
- `content-sanitize`: the blog allowlist matrix (§4.1).
- `blog-schemas`: draft vs publish rules, counters, slugify (Indonesian titles, diacritics,
  punctuation, an empty result → error).
- `blog.ts` actions against `ammari_test`:
  - create; save with a stale `revision` → conflict;
  - publish without a cover → rejected;
  - slug change writes a redirect; slug reuse after redirect; duplicate slug → friendly error;
  - products capped at 4 and replaced atomically;
  - soft delete hides the post; audit rows plus catalog labels;
  - revalidation called with the right tags, and the action still succeeds when it fails.
- web pure modules:
  - `blog-view` (now-filter: past, future and exact-boundary `published_at`; pagination slices;
    "Baca juga" excludes self);
  - body `transformTags` (img → srcset with real widths, link rel);
  - JSON-LD builders; RSS builder (escaping, RFC 822 dates in UTC); sitemap and llms.txt
    additions (forbidden-text drop).

**Migration (`packages/db/test/migration-0084.test.ts`, scratch DB)**
- CHECKs: slug format, length caps, the status/published_at pairing, the publish completeness
  backstop, sort_order 0..3, the 5th product rejected.
- Uniqueness: partial unique slug (a deleted post frees the slug, owner answer 5); redirect PK.
- Cascades: product delete removes links; post hard delete removes links and redirects.
- `appRoleProblems` is empty after migrating.
- Old-release compatibility: the 0083-era `/content` queries (`listHomepageSections`,
  `listInfoPages`) run unchanged on the migrated schema.

**Admin e2e (Playwright, `apps/admin/e2e/content-blog.spec.ts`; the list at 390 and 1280)**
- Never-saved `/new`: the image and product sections are disabled with the hint; the unsaved-guard
  fires. First save → URL becomes `/content/blog/<id>` and uploads are enabled.
- Full flow: title → auto slug → cover upload (memory storage) → inline image with alt (save
  blocked without alt) → link → 2 products → SEO fields update the Google preview → publish →
  list shows "Terbit".
- Scheduled: a future date → "Terjadwal" badge.
- Slug change after publish → confirm dialog → redirect row (verified via the web e2e).
- Delete → gone from the list; the activity-log shows the labelled entries.
- RBAC: a role without `content.manage` gets "Akses ditolak" on the page and the action, and no
  nav item.

**Web e2e (`apps/web/e2e/blog.spec.ts`, every test at 390 and 1280)**
- Seeded posts: published ×14, draft, scheduled (+1 day), past-scheduled (−1 min, must show),
  deleted, and renamed (old slug).
- Listing:
  - the hero card is the newest; the grid has 12 on page 1; "Muat lebih banyak" goes to page 2;
    page 99 is a 404;
  - column count by viewport (1 at 390, 3 at 1280) via bounding boxes;
  - no draft, scheduled or deleted titles anywhere.
- Post:
  - cover `<img>` has `fetchpriority=high`, inline images are lazy with width/height, the date is
    in Indonesian format;
  - products section shows only published products; "Baca juga" shows 3 others;
  - JSON-LD `BlogPosting` + `BreadcrumbList` parse and carry the expected fields;
  - canonical and og tags are correct.
- 404 for draft, scheduled, deleted and nonexistent slugs; the old slug → 308 to the new one.
- Nav: "Blog" is absent with zero live posts and present in the mobile menu and footer after one
  is published, including the desktop centre "KOLEKSI · BLOG"; with zero live posts the desktop
  centre stays empty.
- `sitemap.xml` contains live posts with lastmod and no drafts. `llms.txt` has a "Blog" section
  with ≤ 20 entries. `/blog/rss.xml` parses as XML, has the right content type and items, and
  excludes non-live posts. Every blog page has a `<link rel=alternate type=application/rss+xml>`.
- Revalidation: an admin publish followed by a storefront fetch shows the post (existing
  `fresh-after-save` pattern).

## 10. Sessions

| # | Scope | Model |
|---|---|---|
| **S1** | Migration 0084 + Drizzle schema + migration test. `@ammari/db` storefront read functions (index/post/redirect). `sanitizeBlogPostHtml` (TDD). Check that the old `/activity-log` falls back for unknown pairs. | **Opus** (schema, sanitizer = security boundary) |
| **S2** | Admin: list/get queries (in `apps/admin/src/lib/content/blog.ts`, next to the other Konten queries), nav item, list page (both layouts), create/edit without images. Slug auto/lock/change+redirect, excerpt, SEO + Google preview, product picker, status/schedule, soft delete, audit + catalog labels, optimistic concurrency, `revalidateBlog`. Action tests + e2e (never-saved, flow, RBAC). | **Opus** (atomic writes, RBAC) |
| **S3** | Admin images: cover via `ContentImageField` + OG JPEG, blog image upload action, TipTap h3/link/`blogImage` node with alt/caption dialog, paste guard, orphan cleanup, forbidden-word lint. E2e image steps. | **Opus** (editor ↔ sanitizer contract) |
| **S4** | Web: `blog-data.ts` caches + now-filter, `/blog` listing + pagination, `/blog/[slug]` (cover picture, body transform, products, Baca juga, 308/404), header/mobile/footer "Blog" flag, `/preview/blog/[id]`. Unit tests + web e2e at 390/1280. | **Sonnet** (follows existing page patterns; switch to Opus if the body transform gets hairy) |
| **S5** | SEO/GEO: metadata, BlogPosting/Blog/Breadcrumb JSON-LD, sitemap, llms.txt section, RSS route + `<head>` link, analytics path bucket. Tests + e2e. Lighthouse pass (CLS 0, LCP). | **Sonnet** |
| **S6** | `docs/SPEC.md` (tables, content.manage scope, storefront routes), dev seed demo posts, `/code-review` (typescript, react, database, security reviewers), release notes for the owner (how to write, schedule and change a slug). | **Sonnet** |

Each session ends with lint, typecheck, unit and e2e passing, and is committed separately by the
owner. S1–S3 can ship to dev before S4, because the admin works with no storefront consumer yet
and there is nothing for the storefront to show.

### S1 notes (built 2026-12-25; where the build differs from or adds to the text above)

- **Migration `0084_blog.sql`** is generated by drizzle-kit and was read. It contains the three tables of
  §3, their CHECKs and indexes, plus one hand-added statement: the shared `set_updated_at` trigger on
  `blog_posts`. It adds no GRANT and no reference data. The app role gets the tables through the
  default privileges, and `test/app-role.test.ts` passes on the migrated schema.
- **Concurrency token:** an integer `revision` column, not `updated_at`. The trigger stores
  microseconds, and a JS `Date` keeps milliseconds, so §3.1 and §5.4 were changed to match.
- **Slugs are `text`, not citext.** The CHECK forces lowercase, which makes the plain unique index
  case-insensitive in effect. A citext `~` would match case-insensitively and accept `Gamis` past
  that same CHECK.
- **Code:**
  - `packages/db/src/blog/rules.ts` (`@ammari/db/blog-rules`) holds pure constants and helpers with
    no drizzle import, so client forms can use them: statuses, length limits, the slug pattern,
    `isValidBlogSlug`, `isBlogPostLive` (inclusive at the boundary), `BlogCoverImage` and
    `parseBlogCoverImage`. The parser is defensive: any malformed shape reads as `null`, and unknown
    keys are dropped. The schema's CHECKs are built from the same constants.
  - `packages/db/src/schema/blog.ts` holds the Drizzle tables.
  - `packages/db/src/storefront/blog.ts` (`@ammari/db/blog`) has `getPublishedBlogPostIndex`,
    `getPublishedBlogPost` (with `productIds` in sort order) and `getBlogSlugRedirect`. All three
    use explicit column lists. All three include scheduled posts, so the caller filters with
    `liveBlogPosts` / `liveBlogPost`.
- **Admin list/get queries moved to S2.** They live with the other Konten queries in `apps/admin`.
- **Sanitizer:** `sanitizeBlogPostHtml`, `isAllowedBlogHref`, `BLOG_IMAGE_KEY_PATTERN` and
  `MAX_BLOG_POST_HTML_LENGTH` are in `@ammari/content-sanitize`. The image key may carry the
  environment prefix (`dev/content/blog/<uuid>/<uuid>`). A valid image's `src` is stripped rather
  than dropping the image. A bad `data-sizes` value is dropped, and the renderer falls back to the
  default sizes. Structure inside a figure is not enforced (see §4.1).
- **Activity log:** checked, and nothing needs to change before this release.
  `describeAction`/`fallbackEntity` never throw, and an unknown `blog_post` pair renders its raw key
  under "Lainnya" in the previous release. The labels come in S2, with the first audit write.
- **Tests added:**
  - `packages/db/test/migration-0084.test.ts`, which upgrades from 0083 and covers unchanged
    homepage/info-page/product rows, every CHECK, live-only slug reuse, the 4-product cap, cascades,
    staff SET NULL, the trigger and a re-run no-op;
  - `test/storefront-blog.test.ts`;
  - `test/blog-rules.test.ts`;
  - `packages/content-sanitize/test/blog.test.ts`, written red first (17 failing), now 48/48 in
    the package.
- **`/code-review` follow-ups:**
  - Fixed in S1:
    - `parseBlogCoverImage` refuses an empty `sizes`/`mobileSizes` (it would render an empty
      srcset);
    - a storage key outside `[a-z0-9_-]` segments (`..`, a scheme, a leading slash) is refused,
      because the storefront joins the key to a URL;
    - alt text is trimmed;
    - `getBlogSlugRedirect` ignores a redirect from a post's own current slug, so there is no loop
      after A→B→A.
  - Carried into S2:
    - reorder products as delete + insert in one transaction. The `(post_id, sort_order)` unique
      index is not deferrable, so an in-place swap fails;
    - the publish Zod rule must check real text in the body (`<p></p>` passes the DB backstop's
      `btrim`);
    - every write path (save, publish, unpublish, slug change, delete) must use
      `revision = revision + 1 … WHERE revision = $n`, with a test for each.
  - Carried into S4 (renderer; the security review found nothing exploitable in the sanitizer):
    - build `src` only from a `data-key` that starts with this deploy's own `S3_KEY_PREFIX`. The
      sanitizer accepts any prefix segments before `content/blog/<uuid>/<uuid>`, so a dev body
      could otherwise name a prod object;
    - set link `rel`/`target` in the renderer;
    - do not assume exactly one image per figure (structure is not enforced);
    - re-sanitize at render time.
- **Test-suite failures not caused by S1:** in the full `@ammari/db` suite, 7 tests in 4 files fail
  for reasons outside the blog:
  - `migration-0049` and `migration-0051` re-run today's `seed.ts` (homepage key `video`) on an
    older schema;
  - `sql-correlation-guard` flags `apps/admin/src/lib/inbound/midtrans-payout-email.ts:210`;
  - `storefront-queries` `getStoreSettings` expects the pre-0076 field set.

  None of these reads a blog file.


### S2 notes (built 2026-12-25; where the build differs from or adds to the text above)

- **No migration.** S2 is admin code only, on the S1 tables. Rollback to the previous release just
  hides Konten > Blog again.
- **Code:**
  - `apps/admin/src/lib/content/blog-schemas.ts` is pure and client-safe: Zod field schemas,
    `slugifyBlogTitle` (diacritics folded, apostrophes dropped, cut at a word within 80 chars),
    `blogDisplayStatus`, `hasBlogBodyText`, and the Google preview truncation.
  - `apps/admin/src/lib/content/blog.ts` (server-only) holds the reads (`listBlogPosts`,
    `getBlogPostForEdit`, `listBlogProductOptions`) and the writes (`createBlogPost`,
    `saveBlogPost` with `publish: true|false`, `unpublishBlogPost`, `changeBlogPostSlug`,
    `deleteBlogPost`).
  - `app/(shell)/content/blog/actions.ts` holds the actions; the pages are `/content/blog`,
    `/new` and `/[id]`.
  - `revalidateBlog(slugs)` in `lib/revalidate.ts` sends paths `/blog` + `/blog/<slug>` and tags
    `storefront:blog` + `storefront:blog:post:<slug>`. It is called only when the post was or
    is published, with the old slug too after a rename.
- **S1 handover items, all done:**
  - **Revision guard on every write path.** Each write is
    `UPDATE … SET revision = revision + 1 WHERE id AND deleted_at IS NULL AND revision = $n`,
    preceded by a read for the audit `before` and a fast stale check. `blog.test.ts` has one
    stale-revision test covering save, publish, unpublish, slug change and delete, and the e2e
    has a two-tab test.
  - **Products** are replaced delete-then-insert in the same transaction, and the reorder is
    tested.
  - **Real body text before publish:** `hasBlogBodyText` refuses `<p></p>`, `&nbsp;`, zero-width
    characters and image-only bodies. It also applies to saving an already-published post, since
    that save is live.
- **Where the UI differs from §5.2:**
  - **Publikasi uses buttons, not a status radio:** "Terbitkan" (labelled "Jadwalkan" when the
    date is in the future) and "Jadikan draf". Publishing saves the on-screen fields in the same
    transaction, so no separate save is needed first.
  - **The date applies to a publish, or to a save of a published post (reschedule).** A draft
    save ignores the date, so typing one never locks a never-published slug.
  - **Unpublish keeps `published_at`.** The slug stays locked (it was public), and a re-publish
    keeps the original date unless a new one is entered.
  - **"Ubah slug" is disabled while other fields have unsaved edits.** The form remounts after
    every write (`key` = revision, also exposed as `data-revision` for e2e), and a remount would
    drop those edits.
  - **Linked products:** a newly linked product must be active and storefront-published. One
    already linked and hidden since is kept and flagged "Produk ini tidak tampil di toko".
  - **Deferred to later sessions:**
    - "Pratinjau" moves to S4, together with the `/preview/blog/[id]` route it opens;
    - the cover card is a placeholder until S3. Publishing is refused without a cover, and the
      e2e sets the cover in the DB;
    - the body editor is the existing one (h2 only) until S3 adds h3, links and images. The
      server already sanitizes with `sanitizeBlogPostHtml`.
- **Activity log:**
  - `blog_post` labels for create, update, publish, unpublish, change_slug and delete;
  - the entity link goes to `/content/blog/<id>`, with no link once deleted;
  - search by title or slug;
  - the body is logged as `{ length, sha256 }`.
- **Nav:** "Blog" under Konten (`Newspaper`), gated by `content.manage`.
- **Tests:**
  - `blog-schemas.test.ts` (13);
  - `blog.test.ts` (20, `ammari_test`);
  - `content/blog/actions.test.ts` (13: RBAC on all six actions, validation before writes,
    revalidation wiring, a failed revalidation still succeeding);
  - `revalidate.test.ts` (+2);
  - `e2e/content-blog.spec.ts` (5, chromium): never-saved state at 390 and 1280, the list's cards
    at 390 and table at 1280 plus filters, the full write flow with the stub's revalidation call
    and the activity-log labels, the two-tab conflict, and RBAC (no nav item, "Akses ditolak").
    It passed twice, and the nav specs (`nav-rbac`, `nav-loading`, `mobile-bottom-nav`) still pass.
- **Already-failing tests, untouched by S2:**
  - `catalog.test.ts` flags unlabelled `media_video` writes in `lib/videos/queries.ts`;
  - `info-pages.test.ts` expects 5 pages where there are now 7;
  - `content/actions.test.ts` has a hero-slide title case;
  - `content-image-field.test.tsx` has 3 shape assertions.
- **`/code-review` follow-ups** (TypeScript, React and security/DB reviewers; no CRITICAL
  findings). Fixed in S2:
  - **Slug dialog submitted the form:** the native `<dialog>` sat inside the `<form>`, so Enter
    in "Slug baru" saved instead. Both dialogs now render outside the form.
  - **Buttons stayed clickable after a write:** a `settled` flag keeps every button disabled,
    and the unsaved guard off, between a successful write and the remount. Before, a quick
    second click sent the old revision, or created a duplicate draft on `/new`.
  - **SEO section and status text:**
    - the `<details>` no longer closes itself when its last character is deleted (`onToggle` state);
    - "Perubahan langsung tampil di toko" shows only for a live post, not a scheduled one.
  - **"Jadikan draf" is disabled while there are unsaved edits,** which the remount would drop.
  - **Accessibility:** the counters no longer announce every keystroke, and the Google preview is
    a labelled `role="group"`.
  - **Write path:**
    - a write that has committed can no longer come back as an error: `afterWrite` catches and
      reports `revalidationOk: false`;
    - FK (23503) and deadlock (40P01) races map to "Coba lagi";
    - revision is capped at int4, and `publishAt` at 32 characters;
    - a draft save no longer parses a date it ignores;
    - a new or never-published post taking a slug drops an old redirect row from it.
  - **Tests:**
    - added: a refused publish rolls the product links back; the stale-redirect cleanup; a
      malformed date on a draft save; `afterWrite` never failing a committed write; the e2e asserts
      the rename revalidates both slugs;
    - fixed: the e2e two-tab test now waits for the first save.
  - **Not changed:**
    - an e2e cleanup hook (`ammari_e2e` is truncated at every run);
    - focus management after a product reorder;
    - `slugifyBlogTitle` dropping letters NFKD cannot fold (ß, ø). Titles are Indonesian.
- **For S4:** `lib/revalidate.ts` records that info pages once moved off `unstable_cache`, because
  a publish was not reliably visible within the same apps/web process. S4 must verify that
  tag-revalidation of the blog caches actually shows a publish on the next request (the plan's
  `fresh-after-save` e2e), before relying on it.

### S3 notes (built 2026-12-26; where the build differs from or adds to the text above)

- **No migration.** S3 is admin code on the S1 columns (`cover_image`, `og_image_key`), plus
  one new subpath in `@ammari/content-sanitize`. Rollback to S2 hides the cover field and the new
  editor tools again. Covers and body images already saved stay in the DB and the bucket, and S2
  keeps them as they are, because it never sends `coverImage`.
- **Cover** (§5.2):
  - The cover uses the shared `ContentImageField` with a new `upload` prop, so it goes under
    `content/blog/<postId>/<imageId>` through the same pipeline: sniff, EXIF rotate, metadata
    strip, WebP 400/800/1600 (+ retina).
  - Alt text is required. The optional phone crop ("Foto versi HP") is supported. Below 1600 px the
    long-edge hint shows.
  - The cover is part of the editor's save, so it carries the same revision guard.
  - `coverImage` absent means unchanged, and `null` removes the cover. A published post cannot drop
    its cover.
- **OG JPEG:** `generateHeroOgImage` is reused unchanged. It writes `<coverKey>/og.jpg` (1200×630),
  stored in `og_image_key`.
  - It is generated when the cover changes, or when an earlier attempt failed (null).
  - It runs before the transaction, from an unlocked read of the same revision, which the
    transaction re-checks. No pooled connection is held during the S3 calls.
  - It never fails the save: null falls back to the site OG image.
- **Upload action:** `uploadBlogImageAction(formData: postId, kind cover|inline, variant)`.
  - It requires `content.manage`, and the post must exist and not be deleted.
  - Inline images have no phone crop.
  - **Inline minimum is 600×300.** The plan named no minimum. A body image renders at the text
    column's width; the cover keeps the homepage's 1200×600.
- **Editor** (§4.2): `RichTextEditor` grew opt-in props. The product description and info-page
  editors are unchanged, and `allowHeading` is kept as an alias for `[2]`.
  - **Props:**
    - `headingLevels`;
    - `allowLinks`;
    - `allowImages`, which also takes `imageUpload`, `imagePreviewUrls` and `imagesDisabledHint`.
  - **Links are a small custom mark, not `@tiptap/extension-link`.** The custom mark has no autolink
    and no linkify dependency, and needs no new package. Its href check is
    `isAllowedBlogHref` from the new client-safe subpath `@ammari/content-sanitize/blog-href`, the
    exact function the server sanitizer uses.
  - **`blogImage`** is an atom node serialized as
    `figure > img[data-key alt width height data-sizes] + figcaption`, with no `src`. The editor
    shows previews from server-built URLs keyed by storage key.
  - **The caption is plain text**, a node attribute. §4.1 also allows `em`; the editor does not
    produce it.
  - **Dialogs** are portalled to `<body>`, so Enter confirms the dialog and never saves the post.
    They are:
    - link: Enter confirms, and empty removes the link;
    - "Tambah foto": file, required alt, optional caption;
    - "Ubah keterangan foto": shown when an image is selected.
  - **Toolbar:**
    - active states come from `useEditorState`, since TipTap 3 does not re-render on every
      transaction;
    - commands run on click, with mousedown only keeping the selection, so screen readers can
      use them;
    - the contenteditable is a labelled `role="textbox"`.
  - **Paste guard:**
    - an image-only paste or drop is refused with a toast;
    - pasted `<img>` the editor did not upload is stripped, so cut-and-paste of the post's own
      image still works;
    - a mixed paste (text plus image, as Word copies) keeps its text.
  - **While a save is in flight:** the editor and fields are read-only, and saving waits for a
    cover upload in flight.
- **Lint row** (`blogLintWarnings`, soft, never blocks):
  - the storefront's forbidden-text rule (`dikirim dari`, `bandung`, `midtrans`), over the
    title, excerpt, body and image alt text;
  - an h3 before any h2.
- **Server-side image rules** (lib/content/blog.ts):
  - Every cover and body key must be this post's own, under this deploy's key prefix:
    `<S3_KEY_PREFIX>content/blog/<postId>/<uuid>`.
  - A key that is new in this save must exist in storage (its 400px variant). This catches an
    editor Undo that brings back an image a previous save already deleted.
  - A never-saved post cannot carry images.
  - Cover dimensions are capped at 20 000 px, and `sizes` must be widths the pipeline writes.
- **Orphan cleanup:**
  - It runs after the save commits: keys of the stored cover and body minus the keys still used,
    limited to this post's own folder. It also removes an old cover's og.jpg.
  - It never throws. Soft delete keeps every image.
  - Uploaded but never saved images stay orphans, the accepted trade-off of upload-then-reference.
- **Tests:**
  - `rich-text-blog-extensions.test.ts` (7, jsdom) checks the editor ↔ sanitizer contract both
    ways (h2/h3, links, figures with and without a caption), bad links and images dropped on
    load, node view previews, and the paste guard;
  - `blog.test.ts` (+11 image tests, 31 in all): cover save and publish, OG 1200×630, OG retry,
    replace and remove cleanup, a refused save deleting nothing, another post's or deploy's key
    refused, a missing key refused, images refused on create, upload checks, soft delete keeping
    images;
  - `blog-schemas.test.ts` (+7, 20 in all);
  - `actions.test.ts` (+3, 16 in all: upload RBAC, validation, wiring);
  - e2e `content-blog.spec.ts`:
    - never-saved: "Foto" is disabled with the hint;
    - the write flow uploads a real cover (memory storage), checks the stored key, alt and og key,
      adds an h3, a link (bad href refused, Enter confirms without saving) and a body photo (alt
      required), checks the stored body shape, and shows both lint warnings;
    - the e2e helper's direct cover write (`setBlogCover`) is gone.
- **`/code-review` follow-ups** (TypeScript, React and security reviewers; no CRITICAL findings).
  Fixed in S3:
  - an Undo could bring back an image already deleted: new keys are now checked against storage;
  - the OG JPEG was generated inside the transaction;
  - the env prefix was not pinned;
  - ids are now lowercased at the action boundary;
  - `isBlogImageKeyOfPost` now validates its id before building a pattern;
  - cover dimension and size bounds;
  - writes are now held during a cover upload, and the fields are read-only while saving;
  - the paste guard swallowed mixed text+image pastes;
  - dialogs: focus restored on cancel, Enter confirms, `useId` ids, aria-required and
    describedby;
  - the toolbar now runs commands on click;
  - the contenteditable now has a name;
  - `clientValidationError` moved to `lib/products/client-image-validation.ts`, so the plain
    editors stay light;
  - `@ammari/content-sanitize` added to `transpilePackages`.
- **For S4** (accepted here, owned by the storefront session):
  - Cleanup deletes a live post's old images right after commit, before the storefront
    revalidates. A cached page, or a failed revalidation (up to the 1 h TTL), can briefly point at
    deleted image variants. S4 should either delay deletion for live posts until revalidation
    succeeds, or accept and document the window.
  - Alt and caption lengths are capped only in the dialog. The 200 000-character body cap
    applies, and the renderer must not assume short alt text.
- **Not changed:**
  - "Hapus foto" has no confirm (Undo covers it);
  - focus after a product reorder.
- **Test-only quirk:** in `next dev`, a keystroke sent in the same instant as a click in the
  editor can land at the old caret. The e2e pauses 150 ms after placing the caret. No person
  types that fast.

### S4 notes (built 2026-12-26; where the build differs from or adds to the text above)

- **Migration `0085_blog_image_deletions.sql`** (generated, read): one new table `blog_image_deletions`
  (`storage_key` PK, `delete_after`, `created_at`, index on `delete_after`). Expand-only: the previous
  release never reads it. Rolling back leaves the table and its queued keys alone; the queued photos then
  just stay in the bucket as orphans (no data loss, no crash).
- **Storefront** (`apps/web`): `/blog`, `/blog/[slug]`, `/preview/blog/[id]`, "Produk di artikel ini", "Baca juga", the
  desktop centre nav "KOLEKSI · BLOG", the mobile menu and footer "Blog" links, all driven by one cached index read in
  the root layout (`hasLiveBlogPost`).
  - **Caching:** `lib/content/blog-data.ts`, `unstable_cache` with tags `storefront:blog` /
    `storefront:blog:post:<slug>` and a 1 h TTL, Dates stored as ISO strings inside the cached function, the
    live filter applied per request. The post cache holds positive results only.
  - **No live post is a 404 for `/blog`** (the plan did not say; it matches the hidden nav and the planned RSS 404).
    `?page=` must be a plain positive integer, anything else is 404.
  - **Metadata is minimal** (title, description, canonical); OG/JSON-LD/RSS/sitemap/llms.txt stay in S5. The analytics
    path allowlist (`lib/analytics/paths.ts`) got `/blog` and `/blog/<slug>` because its test fails for an unknown route.
- **Preview:** admin "Pratinjau" button (editor) -> `createBlogPreviewLinkAction` -> 15-minute HMAC token whose purpose is
  `blog-draft:<postId>` (a token never opens another post or the homepage preview) -> `/preview/blog/<id>`. Any status,
  never cached, noindex, uncached product tiles, banner "Pratinjau — belum tampil di toko". Every failure is the same 404.
- **Revalidation proof:** `apps/web/e2e/blog.spec.ts` (390 and 1280) edits a post in the DB, shows the cached copy is still
  served, then sends the exact paths+tags `revalidateBlog` sends and sees the change on the next request; also publish,
  unpublish (404 and nav gone) and a post scheduled 4 s ahead that appears with no revalidation. Result: the blog stays on
  `unstable_cache` (unlike info pages).
- **Photos of a live post are deleted late:** a save of a post that was published queues its removed cover/body keys in
  `blog_image_deletions` for `BLOG_IMAGE_DELETE_GRACE_MS` (2 h) instead of deleting them. A draft's photos still go at once.
  `sweepBlogImageDeletions` runs after blog saves and when the blog list opens (not the web retention job: that job
  runs in apps/web, which holds no S3 credentials). It leases rows (`FOR UPDATE SKIP LOCKED`, due time pushed 10 min),
  skips any key a post still references (`strpos`), deletes objects, then the rows. A key put back by an Undo is removed from
  the queue in that save's transaction.
- **Renderer** (`renderBlogPostHtml` in `@ammari/content-sanitize`, `lib/content/blog-body.ts`): sanitizes again, builds image
  URLs only through a resolver that accepts keys exactly `<S3_KEY_PREFIX>content/blog/<post>/<image>`
  (`isBlogImageKeyUnderPrefix`; covers too), real-width srcsets, lazy images with width/height, any number of images per
  figure, long alt/captions untouched, external links `rel="noopener" target="_blank"` (own tab, owner's instruction replaces
  the plan's same-tab `noreferrer`), internal and mailto links with neither.
- **New env var for apps/web: `S3_KEY_PREFIX`** (same value as admin's: `dev/` on dev, empty on prod). Unset = empty, which is
  right for prod; on dev it must be set or no blog photo shows (fail closed, logged). Documented in `deploy/env/web.env.example`.
- **Tests:** content-sanitize `blog-render` (12), db `migration-0085` (3) and `getBlogPostForPreview` (2), admin
  sweep/deferred-deletion (6), preview token (admin 1, web 4), preview action (2), web `blog-view` (14), `blog-body` (6),
  `blog-picture` (5), header/footer/mobile-nav, `paths`; e2e `blog.spec.ts` (5 tests x 390/1280, chromium and webkit).

### S5 notes (built 2026-12-26; where the build differs from or adds to the text above)

- **No migration.** S5 reads `og_image_key` (S1 column); `ogImageKey` moved from the post to the summary type so the
  listing can use the newest post's image. Rollback to S4 just drops the meta/JSON-LD/RSS/sitemap/llms additions.
- **Image choice** (`lib/content/blog-og.ts`, one function for og:image, twitter:image and the JSON-LD `image`): the
  generated JPEG, else the cover 1600 WebP, else the site image. The JPEG key is used only when it is exactly
  `<cover key>/og.jpg` and the cover is under this deploy's prefix. `/blog` uses the newest live post's image.
- **Title:** `blogPageTitle` (`@ammari/db/blog-rules`) strips any trailing "| Ammari" (any spacing/case, repeated) and
  appends it once. og:title is the stripped title. The admin Google preview calls the same function.
- **JSON-LD:** `BlogPosting` (+ `BreadcrumbList`) on posts; `Blog` (+ breadcrumb) on `/blog`.
- **Sitemap / llms.txt / RSS** read `getLiveBlogIndex()` (request-time live filter), so a draft, a scheduled or a deleted
  post is in none of them. `/blog` is in the sitemap only with a live post. llms.txt "## Blog": newest 20. RSS: newest 20
  at `/blog/rss.xml`, 404 with no live post, **no `<enclosure>`** (length unknown). The `<link rel=alternate>` is on `/blog`
  and every post.
- **OG regeneration:** a save already regenerates a null/failed OG JPEG (S3). New one-off: the "Buat ulang gambar
  pratinjau" button on Konten > Blog (`regenerateBlogOgImagesAction`) rewrites the JPEG of every non-deleted post with a
  cover, updates `og_image_key` without bumping the revision, and revalidates published posts whose key changed.
- **Not done here:** the Lighthouse pass (CLS 0, LCP) from the S5 row; the web e2e already asserts zero layout shift.

## 11. Known limits / follow-ups

- Editing a published post is live on save (owner answer 1). There is no "unpublished changes"
  copy.
- **Inline product block** (a product card node inside the body, owner answer 10). It is a later
  follow-up: v1 shows linked products only in "Produk di artikel ini". When it is built, it is a
  TipTap node carrying only a product id. The storefront resolves it through the same
  active + published product query, and skips the block if the product is hidden.
- Blog listing pagination filters in memory over the cached index. Fine to ~1 000 posts; beyond
  that, move to a keyset query.
- RSS `enclosure` size is unknown, so it is omitted if validators complain.
- A dedicated `blog.manage` permission if a blog-only writer role is ever needed.

## 12. Owner answers (2026-12-25)

1. **Editing a published post:** live on save, with "Pratinjau" to check first (§5.3, §11).
2. **Desktop header:** show "KOLEKSI · BLOG" in the centre nav. "Blog" appears only once at least
   one post is live; until then the centre stays empty as today (§1, §6.1).
3. **Naming:** nav label "Blog", listing H1 "Catatan Ammari". The listing meta description is
   "Tips memilih gamis syar'i dan abaya yang nyaman: panduan bahan, ukuran, busui dan wudhu
   friendly dari Ammari." (§6.1, §7.1)
4. **Pagination:** a crawlable "Muat lebih banyak" link to `?page=2`, with 12 per page plus the
   hero on page 1 (§6.1).
5. **Slug reuse:** yes, a soft-deleted post's slug may be reused (partial unique index, §3.1).
6. **Author:** always "Ammari" (Organization), with no personal byline (§7.2).
7. **Permission:** reuse `content.manage` for now (§1).
8. **Titles:** sentence case in Cormorant everywhere (cards and post h1), per the brand kit, with
   no forced uppercase (§6.1).
9. **Origin city:** same rule as the storefront: never name Bandung. Keep the editor warning
   (§4.2).
10. **Linked products:** 0–4, shown only in "Produk di artikel ini" at the end for v1. An inline
    product block is a later follow-up (§2, §11).

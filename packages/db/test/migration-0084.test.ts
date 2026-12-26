import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { dropScratchDatabase, migrationsFolder, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0084: the blog tables (docs/plans/blog.md §3). Upgrades a database at 0083 that holds
// homepage content, info pages and a product as the previous release writes them, then checks:
//   - nothing existing changed, and the previous release's /content and /content/pages queries
//     still read the same rows (the rollback rule: an old image runs against this schema);
//   - every CHECK, the live-only slug uniqueness, the 4-product cap and the cascades;
//   - the shared updated_at trigger covers blog_posts;
//   - re-running the migrator is a no-op.

const DATABASE = "ammari_scratch_migration_0084";
let client: postgres.Sql;

const COVER = '{"storageKey":"content/blog/x/y","altText":"Gamis hitam","width":1600,"height":900,"mobileStorageKey":null,"mobileWidth":null,"mobileHeight":null}';

beforeAll(async () => {
  await recreateScratchDatabase(DATABASE);
  client = postgres(scratchUrl(DATABASE), { max: 1, onnotice: () => {} });
}, 60_000);

afterAll(async () => {
  await client?.end();
  await dropScratchDatabase(DATABASE);
});

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the statement was accepted although it had to be refused");
}

async function insertPost(values: Record<string, unknown>): Promise<string> {
  const row = { slug: "tips-memilih-gamis", title: "Tips memilih gamis", ...values };
  const [inserted] = await client`insert into blog_posts ${client(row)} returning id`;
  return inserted!.id as string;
}

/** Each test starts from empty blog tables (the scratch DB is shared within this file). */
async function clearBlog(): Promise<void> {
  await client`delete from blog_posts`;
}

describe("migration 0084 (blog)", () => {
  let productId: string;

  test("upgrades a 0083 database without touching existing content", async () => {
    await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(83) });
    await client`
      update storefront_homepage_sections
      set draft_content = '{"title":"Koleksi"}'::jsonb, published_content = '{"title":"Koleksi"}'::jsonb,
          published_is_visible = true, published_at = now()
      where key = 'product_grid'`;
    const [fabric] = await client`insert into fabrics (name) values ('Katun Rayon') returning id`;
    const [product] = await client`
      insert into products (name, code, slug, fabric_id, closure, size_mode, base_price)
      values ('Gamis Basic', 'BASIC0084', 'gamis-basic', ${fabric!.id}, 'front_zip', 'sized', 259000)
      returning id`;
    productId = product!.id as string;

    // The previous release's /content (listHomepageSections) and /content/pages (listInfoPages) read these.
    const sectionsBefore = await client`select key, draft_content, draft_is_visible, published_content, published_is_visible from storefront_homepage_sections order by key`;
    const pagesBefore = await client`select slug, title, draft_body, published_body from info_pages order by slug`;
    const productsBefore = await client`select * from products order by id`;

    await migrate(drizzle(client), { migrationsFolder });

    expect(await client`select key, draft_content, draft_is_visible, published_content, published_is_visible from storefront_homepage_sections order by key`).toEqual(sectionsBefore);
    expect(await client`select slug, title, draft_body, published_body from info_pages order by slug`).toEqual(pagesBefore);
    expect(await client`select * from products order by id`).toEqual(productsBefore);
    for (const table of ["blog_posts", "blog_post_products", "blog_slug_redirects"]) {
      const [{ count }] = (await client.unsafe(`select count(*)::int as count from ${table}`)) as unknown as [{ count: number }];
      expect(count).toBe(0);
    }

    const [{ invalid }] = (await client`select count(*)::int as invalid from pg_constraint where not convalidated`) as unknown as [{ invalid: number }];
    expect(invalid).toBe(0);
  });

  test("a new post defaults to a draft at revision 1 and the trigger maintains updated_at", async () => {
    await clearBlog();
    const id = await insertPost({});
    const [row] = await client`select status, excerpt, body_html, revision, published_at, deleted_at from blog_posts where id = ${id}`;
    expect(row).toMatchObject({ status: "draft", excerpt: "", body_html: "", revision: 1, published_at: null, deleted_at: null });
    const [triggers] = await client`
      select count(*)::int as count from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where t.tgname = 'set_updated_at' and c.relname = 'blog_posts'`;
    expect(triggers!.count).toBe(1);
    // Postgres pins now() to the transaction start, so the update runs in a later transaction.
    await client`select pg_sleep(0.01)`;
    await client`update blog_posts set title = 'Tips memilih gamis syar''i' where id = ${id}`;
    const [after] = await client`select updated_at > created_at as moved from blog_posts where id = ${id}`;
    expect(after!.moved).toBe(true);
  });

  test("slug, title, excerpt, SEO, status and cover CHECKs", async () => {
    await clearBlog();
    for (const slug of ["Tips-Gamis", "tips--gamis", "-tips", "tips-", "ab", "a".repeat(81), "tips gamis", "tips_gamis", "tips/gamis"]) {
      expect(await refusal(() => insertPost({ slug }))).toMatch(/blog_posts_slug_check/);
    }
    await insertPost({ slug: "abc" });
    await insertPost({ slug: "a".repeat(80) });
    await insertPost({ slug: "gamis-2026-busui" });

    expect(await refusal(() => insertPost({ slug: "t1", title: "   " }))).toMatch(/blog_posts_(title|slug)_check/);
    expect(await refusal(() => insertPost({ slug: "judul-kosong", title: "   " }))).toMatch(/blog_posts_title_check/);
    expect(await refusal(() => insertPost({ slug: "judul-panjang", title: "x".repeat(121) }))).toMatch(/blog_posts_title_check/);
    await insertPost({ slug: "judul-pas", title: "x".repeat(120) });
    expect(await refusal(() => insertPost({ slug: "ringkas", excerpt: "x".repeat(201) }))).toMatch(/blog_posts_excerpt_check/);
    await insertPost({ slug: "ringkas-pas", excerpt: "x".repeat(200) });
    expect(await refusal(() => insertPost({ slug: "seo-1", seo_title: "x".repeat(71) }))).toMatch(/blog_posts_seo_title_check/);
    expect(await refusal(() => insertPost({ slug: "seo-2", seo_title: " " }))).toMatch(/blog_posts_seo_title_check/);
    expect(await refusal(() => insertPost({ slug: "seo-3", seo_description: "x".repeat(161) }))).toMatch(/blog_posts_seo_description_check/);
    expect(await refusal(() => insertPost({ slug: "seo-4", seo_description: "" }))).toMatch(/blog_posts_seo_description_check/);
    await insertPost({ slug: "seo-ok", seo_title: "x".repeat(70), seo_description: "x".repeat(160) });
    expect(await refusal(() => client`
      insert into blog_posts (slug, title, status, published_at, cover_image, excerpt, body_html)
      values ('status', 'Status', 'scheduled', now(), ${COVER}::jsonb, 'Ringkasan', '<p>Isi</p>')`)).toMatch(/blog_posts_status_check/);
    expect(await refusal(() => client`insert into blog_posts (slug, title, cover_image) values ('sampul', 'Sampul', '[1]'::jsonb)`)).toMatch(/blog_posts_cover_image_check/);
    expect(await refusal(() => insertPost({ slug: "revisi", revision: 0 }))).toMatch(/blog_posts_revision_check/);
  });

  test("a published post needs a publish time, a cover, an excerpt and a body", async () => {
    await clearBlog();
    const complete = { status: "published", published_at: new Date().toISOString(), excerpt: "Ringkasan", body_html: "<p>Isi</p>" };
    expect(await refusal(() => client`
      insert into blog_posts (slug, title, status, cover_image, excerpt, body_html)
      values ('tanpa-tanggal', 'Tanpa tanggal', 'published', ${COVER}::jsonb, 'Ringkasan', '<p>Isi</p>')`)).toMatch(/blog_posts_published_at_check/);
    const missingCover = () => insertPost({ ...complete, slug: "tanpa-sampul" });
    expect(await refusal(missingCover)).toMatch(/blog_posts_published_complete_check/);
    for (const [slug, field] of [["tanpa-ringkasan", "excerpt"], ["tanpa-isi", "body_html"]] as const) {
      expect(await refusal(() => client`
        insert into blog_posts (slug, title, status, published_at, cover_image, excerpt, body_html)
        values (${slug}, 'Judul', 'published', now(), ${COVER}::jsonb,
                ${field === "excerpt" ? "  " : "Ringkasan"}, ${field === "body_html" ? " " : "<p>Isi</p>"})`)).toMatch(/blog_posts_published_complete_check/);
    }
    await client`
      insert into blog_posts (slug, title, status, published_at, cover_image, excerpt, body_html)
      values ('lengkap', 'Lengkap', 'published', now() + interval '1 day', ${COVER}::jsonb, 'Ringkasan', '<p>Isi</p>')`;
    // A draft may be saved half-finished.
    await insertPost({ slug: "draf-kosong" });
  });

  test("slugs are unique among live posts only, so a soft-deleted post's slug can be reused", async () => {
    await clearBlog();
    const first = await insertPost({ slug: "panduan-ukuran" });
    expect(await refusal(() => insertPost({ slug: "panduan-ukuran" }))).toMatch(/blog_posts_slug_live_key/);
    await client`update blog_posts set deleted_at = now() where id = ${first}`;
    const second = await insertPost({ slug: "panduan-ukuran" });
    expect(second).not.toBe(first);
    // Restoring the deleted one while the slug is taken is refused, never a silent duplicate.
    expect(await refusal(() => client`update blog_posts set deleted_at = null where id = ${first}`)).toMatch(/blog_posts_slug_live_key/);
  });

  test("a post links at most 4 products, each once, and the links cascade", async () => {
    await clearBlog();
    const postId = await insertPost({});
    const extra: string[] = [];
    const [fabric] = await client`select fabric_id from products where id = ${productId}`;
    for (let i = 0; i < 4; i += 1) {
      const [product] = await client`
        insert into products (name, code, slug, fabric_id, closure, size_mode, base_price)
        values (${`Gamis ${i}`}, ${`BLOG0084${i}`}, ${`gamis-blog-${i}`}, ${fabric!.fabric_id}, 'front_zip', 'sized', 259000)
        returning id`;
      extra.push(product!.id as string);
    }
    for (const [index, id] of [productId, ...extra.slice(0, 3)].entries()) {
      await client`insert into blog_post_products (post_id, product_id, sort_order) values (${postId}, ${id}, ${index})`;
    }
    expect(await refusal(() => client`insert into blog_post_products (post_id, product_id, sort_order) values (${postId}, ${extra[3]!}, 4)`)).toMatch(/blog_post_products_sort_order_check/);
    expect(await refusal(() => client`insert into blog_post_products (post_id, product_id, sort_order) values (${postId}, ${extra[3]!}, 0)`)).toMatch(/blog_post_products_post_id_sort_order_key/);
    expect(await refusal(() => client`insert into blog_post_products (post_id, product_id, sort_order) values (${postId}, ${productId}, 3)`)).toMatch(/blog_post_products_pkey/);
    expect(await refusal(() => client`insert into blog_post_products (post_id, product_id, sort_order) values (${postId}, ${extra[3]!}, -1)`)).toMatch(/blog_post_products_sort_order_check/);

    // A product delete (any release) removes its link instead of failing.
    await client`delete from products where id = ${extra[0]!}`;
    const [{ count: afterProductDelete }] = (await client`select count(*)::int as count from blog_post_products where post_id = ${postId}`) as unknown as [{ count: number }];
    expect(afterProductDelete).toBe(3);

    await client`delete from blog_posts where id = ${postId}`;
    const [{ count: afterPostDelete }] = (await client`select count(*)::int as count from blog_post_products`) as unknown as [{ count: number }];
    expect(afterPostDelete).toBe(0);
  });

  test("slug redirects: one row per old slug, valid slugs only, cascading with the post", async () => {
    await clearBlog();
    const postId = await insertPost({ slug: "slug-baru" });
    await client`insert into blog_slug_redirects (from_slug, post_id) values ('slug-lama', ${postId})`;
    expect(await refusal(() => client`insert into blog_slug_redirects (from_slug, post_id) values ('slug-lama', ${postId})`)).toMatch(/blog_slug_redirects_pkey/);
    expect(await refusal(() => client`insert into blog_slug_redirects (from_slug, post_id) values ('Slug-Lama', ${postId})`)).toMatch(/blog_slug_redirects_from_slug_check/);
    await client`delete from blog_posts where id = ${postId}`;
    const [{ count }] = (await client`select count(*)::int as count from blog_slug_redirects`) as unknown as [{ count: number }];
    expect(count).toBe(0);
  });

  test("staff user references are cleared, not blocking, when a staff user is deleted", async () => {
    await clearBlog();
    const [role] = await client`select id from roles where key = 'owner'`;
    const [staff] = await client`insert into staff_users (name, email, role_id) values ('Penulis', 'penulis-0084@example.com', ${role!.id}) returning id`;
    const postId = await insertPost({ created_by_staff_user_id: staff!.id, updated_by_staff_user_id: staff!.id });
    await client`delete from staff_users where id = ${staff!.id}`;
    const [row] = await client`select created_by_staff_user_id, updated_by_staff_user_id from blog_posts where id = ${postId}`;
    expect(row).toEqual({ created_by_staff_user_id: null, updated_by_staff_user_id: null });
  });

  test("re-running the migrator is a no-op", async () => {
    await clearBlog();
    const id = await insertPost({ slug: "tetap-ada" });
    await migrate(drizzle(client), { migrationsFolder });
    const rows = await client`select id, slug from blog_posts`;
    expect(rows).toEqual([{ id, slug: "tetap-ada" }]);
  });
});

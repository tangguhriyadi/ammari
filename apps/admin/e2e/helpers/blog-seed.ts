import { existsSync } from "node:fs";

// Direct ammari_e2e access for content-blog.spec.ts: a publishable product for the picker, and
// reading back what the admin stored (post row, redirect table). Same
// fail-closed guards as link-page-seed.ts. Touches only rows this spec creates (title or name
// prefix "E2E Blog").

function e2eDatabaseUrl(): string {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const url = new URL(process.env.DATABASE_URL ?? "");
  url.pathname = "/ammari_e2e";
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") throw new Error(`Refusing to seed blog data on "${url.hostname}"`);
  return url.toString();
}

async function e2eDb() {
  // Set before the first @ammari/db import: its client reads DATABASE_URL when the module is evaluated.
  process.env.DATABASE_URL = e2eDatabaseUrl();
  const { db } = await import("@ammari/db");
  const { sql } = await import("drizzle-orm");
  const [{ name } = { name: "" }] = (await db.execute(sql`select current_database() as name`)) as unknown as { name: string }[];
  if (name !== "ammari_e2e") throw new Error(`Refusing to seed blog data in "${name}"`);
  return { db, sql };
}

export const E2E_BLOG_PREFIX = "E2E Blog";

/** An active product published on the storefront (all the picker needs), with its own fabric. */
export async function createPublishedProduct(label: string): Promise<{ id: string; name: string }> {
  const { db, sql } = await e2eDb();
  const unique = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const name = `${E2E_BLOG_PREFIX} Gamis ${label} ${unique}`;
  const [fabric] = (await db.execute(sql`insert into fabrics (name) values (${`${E2E_BLOG_PREFIX} Bahan ${unique}`}) returning id`)) as unknown as { id: string }[];
  const [product] = (await db.execute(sql`
    insert into products (name, code, slug, fabric_id, closure, size_mode, base_price, is_published_on_storefront)
    values (${name}, ${`EB${unique}`.slice(0, 20)}, ${`e2e-blog-${unique}`}, ${fabric!.id}, 'front_zip', 'sized', 259000, true)
    returning id`)) as unknown as { id: string }[];
  return { id: product!.id, name };
}

export async function blogRedirectTarget(fromSlug: string): Promise<string | null> {
  const { db, sql } = await e2eDb();
  const [row] = (await db.execute(sql`
    select p.slug from blog_slug_redirects r join blog_posts p on p.id = r.post_id where r.from_slug = ${fromSlug}`)) as unknown as { slug: string }[];
  return row?.slug ?? null;
}

export interface BlogPostState {
  status: string;
  deleted: boolean;
  slug: string;
  bodyHtml: string;
  coverStorageKey: string | null;
  coverAltText: string | null;
  ogImageKey: string | null;
}

export async function blogPostState(postId: string): Promise<BlogPostState | null> {
  const { db, sql } = await e2eDb();
  const [row] = (await db.execute(sql`
    select status, deleted_at is not null as deleted, slug, body_html as "bodyHtml",
      cover_image->>'storageKey' as "coverStorageKey", cover_image->>'altText' as "coverAltText", og_image_key as "ogImageKey"
    from blog_posts where id = ${postId}`)) as unknown as BlogPostState[];
  return row ?? null;
}

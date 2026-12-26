import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { E2E_REVALIDATE_SECRET } from "./revalidate-secret";

// Direct writes to the blog tables in ammari_e2e (the storefront specs have no admin to write
// through) and the same /api/revalidate call apps/admin's revalidateBlog makes after a write. Same
// fail-closed target guard as the other helpers: only host localhost/127.0.0.1, database "ammari_e2e".

function e2eDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is not set");
  const url = new URL(raw);
  url.pathname = "/ammari_e2e";
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    throw new Error(`Refusing to write e2e blog posts to non-local host "${url.hostname}".`);
  }
  return url.toString();
}

/** playwright.config.ts's S3_KEY_PREFIX for the e2e server. */
export const E2E_KEY_PREFIX = "api/test/fixtures/";

export interface E2eBlogPost {
  slug: string;
  title: string;
  /** Minutes from now (negative = past). Null = a draft. */
  publishedInMinutes: number | null;
  excerpt?: string;
  bodyHtml?: string;
  deleted?: boolean;
  /** Slugs of products (by products.slug) to link, in order. */
  productSlugs?: string[];
  /** A cover key under a foreign prefix, to prove it is not rendered. */
  foreignCover?: boolean;
  mobileCover?: boolean;
  seoTitle?: string;
  seoDescription?: string;
  /** Sets og_image_key to the cover's generated JPEG (`<coverKey>/og.jpg`), as an admin save does. */
  withOgImage?: boolean;
}

export const imageKey = (postId: string, prefix = E2E_KEY_PREFIX) => `${prefix}content/blog/${postId}/${randomUUID()}`;

export async function seedBlogPost(post: E2eBlogPost): Promise<string> {
  const sql = postgres(e2eDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const id = randomUUID();
    const cover = {
      storageKey: imageKey(id, post.foreignCover ? "dev/" : E2E_KEY_PREFIX),
      altText: `Sampul ${post.title}`,
      width: 1600,
      height: 900,
      mobileStorageKey: post.mobileCover ? imageKey(id) : null,
      mobileWidth: post.mobileCover ? 750 : null,
      mobileHeight: post.mobileCover ? 1000 : null,
      sizes: [400, 800, 1600],
    };
    const published = post.publishedInMinutes !== null;
    await sql`
      insert into blog_posts (id, slug, title, excerpt, body_html, cover_image, seo_title, seo_description, og_image_key, status, published_at, deleted_at)
      values (${id}, ${post.slug}, ${post.title}, ${post.excerpt ?? `Ringkasan ${post.title}`}, ${post.bodyHtml ?? `<p>Isi ${post.title}</p>`},
        ${sql.json(cover)}, ${post.seoTitle ?? null}, ${post.seoDescription ?? null}, ${post.withOgImage ? `${cover.storageKey}/og.jpg` : null}, ${published ? "published" : "draft"},
        ${published ? new Date(Date.now() + post.publishedInMinutes! * 60_000) : null}, ${post.deleted ? new Date() : null})`;
    let order = 0;
    for (const productSlug of post.productSlugs ?? []) {
      await sql`insert into blog_post_products (post_id, product_id, sort_order) select ${id}, id, ${order++} from products where slug = ${productSlug}`;
    }
    return id;
  } finally {
    await sql.end();
  }
}

export async function updateBlogPost(slug: string, values: { title?: string; status?: "draft" | "published"; slug?: string }): Promise<void> {
  const sql = postgres(e2eDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    if (values.title !== undefined) await sql`update blog_posts set title = ${values.title} where slug = ${slug} and deleted_at is null`;
    if (values.status !== undefined) await sql`update blog_posts set status = ${values.status} where slug = ${slug} and deleted_at is null`;
    if (values.slug !== undefined) {
      await sql`insert into blog_slug_redirects (from_slug, post_id) select slug, id from blog_posts where slug = ${slug} and deleted_at is null`;
      await sql`update blog_posts set slug = ${values.slug} where slug = ${slug} and deleted_at is null`;
    }
  } finally {
    await sql.end();
  }
}

export async function clearBlog(): Promise<void> {
  const sql = postgres(e2eDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    await sql`delete from blog_posts`;
  } finally {
    await sql.end();
  }
}

/** Exactly the request apps/admin's revalidateBlog sends (lib/revalidate.ts): paths and tags. */
export async function revalidateBlogCaches(baseURL: string, slugs: string[]): Promise<void> {
  const response = await fetch(`${baseURL}/api/revalidate`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-revalidate-secret": E2E_REVALIDATE_SECRET },
    body: JSON.stringify({ paths: ["/blog", ...slugs.map((slug) => `/blog/${slug}`)], tags: ["storefront:blog", ...slugs.map((slug) => `storefront:blog:post:${slug}`)] }),
  });
  if (!response.ok) throw new Error(`revalidate failed: ${response.status}`);
}

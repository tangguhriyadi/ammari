import postgres from "postgres";
import type { APIRequestContext } from "@playwright/test";
import { E2E_REVALIDATE_SECRET } from "./revalidate-secret";

// Hero carousel slides and product videos for hero-carousel.spec.ts / pdp-video.spec.ts
// (docs/plans/hero-carousel-and-product-video.md §10), written straight into ammari_e2e and then
// refreshed through /api/revalidate the way the admin does. Same fail-closed target guard as the
// other helpers: only host localhost/127.0.0.1, database "ammari_e2e". Poster/image keys point at
// the committed fixture images (api/test/fixtures/<name>); there is no committed video file, so
// the specs assert the player markup, not decoded frames.

function e2eDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is not set");
  const url = new URL(raw);
  url.pathname = "/ammari_e2e";
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    throw new Error(`Refusing to write e2e media to non-local host "${url.hostname}".`);
  }
  return url.toString();
}

async function withSql<T>(fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(e2eDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

async function revalidate(request: APIRequestContext, body: { paths: string[]; tags: string[] }): Promise<void> {
  const response = await request.post("/api/revalidate", { headers: { "x-revalidate-secret": E2E_REVALIDATE_SECRET }, data: body });
  if (!response.ok()) throw new Error(`/api/revalidate answered ${response.status()}`);
}

export const E2E_SLIDE_TITLES = ["Koleksi Raya E2E", "Outer Dress E2E", "Khimar Instan E2E"] as const;

function fixtureImage(name: string, alt: string) {
  return { storageKey: `api/test/fixtures/${name}`, altText: alt, width: 1600, height: 2400, mobileStorageKey: null, mobileWidth: null, mobileHeight: null };
}

/** Publishes a 3-slide hero; returns the previous published content (as JSON text) to restore. */
export async function publishHeroSlides(request: APIRequestContext, options: { textlessLast?: boolean; titlelessFirst?: boolean } = {}): Promise<string | null> {
  const slides: Record<string, unknown>[] = E2E_SLIDE_TITLES.map((title, index) => ({
    id: `00000000-0000-4000-8000-00000000000${index + 1}`,
    isActive: true,
    media: { kind: "image", image: fixtureImage(["hero", "feature", "general"][index]!, `Slide E2E ${index + 1}`) },
    eyebrow: "",
    title,
    subtitle: index === 1 ? "Subjudul slide dua" : "",
    ctaLabel: `LIHAT ${index + 1}`,
    ctaTarget: index === 2 ? { type: "path", path: "/about-e2e" } : { type: "anchor" },
    textTone: index === 1 ? "light" : "dark",
    // Slide 3: dark tone, but its headline colour is set to white per slide.
    textColor: index === 2 ? "white" : "default",
    textPosition: (["left", "center", "right"] as const)[index],
  }));
  // Slide 1 with no headline (the storefront then renders a hidden h1 with the site title).
  if (options.titlelessFirst) slides[0] = { ...slides[0], title: "" };
  // A 4th slide with no eyebrow, headline or body (only a button), for the optional-text tests.
  if (options.textlessLast) {
    slides.push({
      id: "00000000-0000-4000-8000-000000000004",
      isActive: true,
      media: { kind: "image", image: fixtureImage("hero", "Slide E2E 4") },
      eyebrow: "",
      title: "",
      subtitle: "",
      ctaLabel: "LIHAT 4",
      ctaTarget: { type: "anchor" },
      textTone: "dark",
      textColor: "default",
      textPosition: "left",
    });
  }
  const previous = await withSql(async (sql) => {
    const [row] = await sql`select published_content::text as content from storefront_homepage_sections where key = 'hero'`;
    await sql`update storefront_homepage_sections set published_content = ${JSON.stringify({ headline: options.titlelessFirst ? "" : E2E_SLIDE_TITLES[0], slides })}::jsonb where key = 'hero'`;
    return (row?.content as string | null | undefined) ?? null;
  });
  await revalidate(request, { paths: ["/"], tags: ["storefront:homepage"] });
  return previous;
}

export async function restoreHero(request: APIRequestContext, previous: string | null): Promise<void> {
  await withSql((sql) => sql`update storefront_homepage_sections set published_content = ${previous}::jsonb where key = 'hero'`);
  await revalidate(request, { paths: ["/"], tags: ["storefront:homepage"] });
}

/** Adds one ready video in front of the product's general photos; returns its id. */
export async function addReadyProductVideo(request: APIRequestContext, slug: string): Promise<string> {
  const id = await withSql(async (sql) => {
    const [product] = await sql`select id from products where slug = ${slug}`;
    if (!product) throw new Error(`no e2e product with slug ${slug}`);
    const renditions = [
      { file: "720.mp4", mime: "video/mp4", width: 720, height: 1080, bytes: 1_200_000 },
      { file: "1080.mp4", mime: "video/mp4", width: 1080, height: 1620, bytes: 2_400_000 },
      { file: "720.webm", mime: "video/webm", width: 720, height: 1080, bytes: 900_000 },
    ];
    const [row] = await sql`
      insert into media_videos (owner_kind, product_id, sort_order, status, source_key, source_content_type, source_bytes,
        storage_key, renditions, poster_storage_key, poster_width, poster_height, duration_ms, width, height, ready_at, created_at)
      values ('product', ${product.id}, 0, 'ready', ${`e2e/video-sources/${crypto.randomUUID()}/source.mp4`}, 'video/mp4', 1000,
        'api/test/fixtures/video-e2e', ${JSON.stringify(renditions)}::jsonb, 'api/test/fixtures/beige', 1600, 2400, 12500, 1080, 1620,
        now(), '2026-12-20T03:00:00Z')
      returning id`;
    return row!.id as string;
  });
  await revalidate(request, { paths: [`/products/${slug}`], tags: [`storefront:product:${slug}`] });
  return id;
}

export async function removeProductVideo(request: APIRequestContext, slug: string, id: string): Promise<void> {
  await withSql((sql) => sql`delete from media_videos where id = ${id}`);
  await revalidate(request, { paths: [`/products/${slug}`], tags: [`storefront:product:${slug}`] });
}

/** Moves a product video to `position` general photos in (0 = first), like the admin's "Posisi". */
export async function setVideoPosition(request: APIRequestContext, slug: string, id: string, position: number): Promise<void> {
  await withSql((sql) => sql`update media_videos set sort_order = ${position} where id = ${id}`);
  await revalidate(request, { paths: [`/products/${slug}`], tags: [`storefront:product:${slug}`] });
}

// ---------- Homepage "Video" section (home-video.spec.ts, docs/plans/hero-carousel-and-product-video.md §14) ----------

export interface PublishedHomeVideos {
  ids: string[];
  /** The `video` row's published columns before, to restore. */
  previous: { content: string | null; visible: boolean | null };
  linkedProductName: string | null;
}

/** Inserts `count` ready vertical (1080x1920) home videos and publishes the section with them; the
 * first clip links to `linkSlug`'s product when given. Same fixture poster and (absent) video files
 * as the product video above. */
export async function publishHomeVideos(
  request: APIRequestContext,
  options: { count: number; title?: string; subtitle?: string; linkSlug?: string },
): Promise<PublishedHomeVideos> {
  const result = await withSql(async (sql) => {
    const product = options.linkSlug ? (await sql`select id, name from products where slug = ${options.linkSlug}`)[0] : undefined;
    if (options.linkSlug && !product) throw new Error(`no e2e product with slug ${options.linkSlug}`);
    const renditions = [
      { file: "720.mp4", mime: "video/mp4", width: 720, height: 1280, bytes: 1_200_000 },
      { file: "1080.mp4", mime: "video/mp4", width: 1080, height: 1920, bytes: 2_400_000 },
      { file: "720.webm", mime: "video/webm", width: 720, height: 1280, bytes: 900_000 },
    ];
    const ids: string[] = [];
    for (let index = 0; index < options.count; index += 1) {
      const [row] = await sql`
        insert into media_videos (owner_kind, status, source_key, source_content_type, source_bytes,
          storage_key, renditions, poster_storage_key, poster_width, poster_height, duration_ms, width, height, ready_at, created_at)
        values ('home_video', 'ready', ${`e2e/video-sources/${crypto.randomUUID()}/source.mp4`}, 'video/mp4', 1000,
          'api/test/fixtures/video-e2e', ${JSON.stringify(renditions)}::jsonb, 'api/test/fixtures/beige', 1080, 1920, 9000, 1080, 1920,
          now(), '2026-12-21T03:00:00Z')
        returning id`;
      ids.push(row!.id as string);
    }
    const content = {
      title: options.title ?? "",
      subtitle: options.subtitle ?? "",
      videos: ids.map((videoId, index) => ({
        videoId,
        description: `Video E2E ${index + 1}: model berjalan memakai gamis`,
        linkedProductId: index === 0 && product ? (product.id as string) : null,
      })),
    };
    const [before] = await sql`select published_content::text as content, published_is_visible as visible from storefront_homepage_sections where key = 'video'`;
    if (!before) throw new Error("no `video` homepage section row: is ammari_e2e migrated to 0080?");
    await sql`update storefront_homepage_sections set published_content = ${JSON.stringify(content)}::jsonb, published_is_visible = true where key = 'video'`;
    return {
      ids,
      previous: { content: (before.content as string | null) ?? null, visible: (before.visible as boolean | null) ?? null },
      linkedProductName: (product?.name as string | undefined) ?? null,
    };
  });
  await revalidate(request, { paths: ["/"], tags: ["storefront:homepage"] });
  return result;
}

export async function restoreHomeVideos(request: APIRequestContext, published: PublishedHomeVideos): Promise<void> {
  await withSql(async (sql) => {
    await sql`update storefront_homepage_sections set published_content = ${published.previous.content}::jsonb, published_is_visible = ${published.previous.visible} where key = 'video'`;
    if (published.ids.length > 0) await sql`delete from media_videos where id in ${sql(published.ids)}`;
  });
  await revalidate(request, { paths: ["/"], tags: ["storefront:homepage"] });
}

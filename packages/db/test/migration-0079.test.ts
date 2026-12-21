import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, describe, expect, test } from "vitest";
import { dropScratchDatabase, migrationsFolder, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0079 (docs/plans/hero-carousel-and-product-video.md §2.3): hero carousel slides and
// media_videos. Upgrades a database at 0078 holding a published hero exactly as the previous
// release writes it, then checks:
//   - draft and published hero content each gain `slides` with ONE slide built from the legacy
//     fields, with the same slide id (so the admin's "unpublished changes" check stays false), and
//     every legacy key is still there (the previous release keeps reading them);
//   - a hero without an image is left slide-less;
//   - media_videos' CHECKs (owner/product pairing, failure reason only when failed, ready needs
//     its outputs), the product cascade and the updated_at trigger;
//   - re-running the migrator is a no-op and leaves the backfill unchanged.

const DATABASE = "ammari_scratch_migration_0079";

afterAll(async () => {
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

const LEGACY_HERO = {
  eyebrow: "Koleksi Terbaru",
  headline: "Gamis Syar'i\nuntuk Setiap Momen",
  ctaLabel: "Belanja Sekarang",
  ctaTarget: { type: "anchor" },
  image: {
    storageKey: "local/content/hero/abc",
    altText: "Model memakai gamis",
    width: 3200,
    height: 2000,
    mobileStorageKey: null,
    mobileWidth: null,
    mobileHeight: null,
    sizes: [400, 800, 1600, 2400, 3200],
  },
};

describe("migration 0079 (hero slides, media_videos)", () => {
  test("backfills slide 1 from the legacy hero, keeps legacy keys, and adds media_videos with its CHECKs", async () => {
    await recreateScratchDatabase(DATABASE);
    const client = postgres(scratchUrl(DATABASE), { max: 1, onnotice: () => {} });
    try {
      await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(78) });

      // ---- State at 0078, as the previous release leaves it: hero published, draft = published. ----
      const [hero] = await client`
        update storefront_homepage_sections
        set draft_content = ${JSON.stringify(LEGACY_HERO)}::jsonb, published_content = ${JSON.stringify(LEGACY_HERO)}::jsonb,
            published_is_visible = true, published_at = now()
        where key = 'hero' returning id`;
      // Feature block has an image too; it must NOT be touched.
      await client`
        update storefront_homepage_sections set draft_content = ${JSON.stringify({ title: "x", image: LEGACY_HERO.image })}::jsonb
        where key = 'feature_block'`;

      await migrate(drizzle(client), { migrationsFolder });

      const [after] = await client`select draft_content, published_content from storefront_homepage_sections where key = 'hero'`;
      const draft = after!.draft_content as Record<string, unknown>;
      const published = after!.published_content as Record<string, unknown>;
      for (const content of [draft, published]) {
        // Legacy keys untouched.
        expect(content).toMatchObject(LEGACY_HERO);
        expect(content.slides).toEqual([
          {
            id: hero!.id,
            isActive: true,
            media: { kind: "image", image: LEGACY_HERO.image },
            eyebrow: "Koleksi Terbaru",
            title: "Gamis Syar'i\nuntuk Setiap Momen",
            subtitle: "",
            ctaLabel: "Belanja Sekarang",
            ctaTarget: { type: "anchor" },
            textTone: "dark",
            textPosition: "left",
          },
        ]);
      }
      // Byte-identical JSON in both columns: the admin's unpublished-changes check stays false.
      expect(JSON.stringify(draft)).toBe(JSON.stringify(published));

      const [feature] = await client`select draft_content from storefront_homepage_sections where key = 'feature_block'`;
      expect(feature!.draft_content).not.toHaveProperty("slides");

      // ---- Re-running is a no-op. ----
      await migrate(drizzle(client), { migrationsFolder });
      const [again] = await client`select draft_content from storefront_homepage_sections where key = 'hero'`;
      expect(JSON.stringify(again!.draft_content)).toBe(JSON.stringify(draft));

      // ---- media_videos ----
      const [fabric] = await client`insert into fabrics (name) values ('Marbella') returning id`;
      const [product] = await client`
        insert into products (name, code, slug, fabric_id, closure, size_mode, base_price)
        values ('Cyra', 'CYRA', 'cyra', ${fabric!.id}, 'front_zip', 'sized', 299000) returning id`;

      const [video] = await client`
        insert into media_videos (owner_kind, product_id, source_key, source_content_type, source_bytes)
        values ('product', ${product!.id}, 'local/video-sources/a/source.mp4', 'video/mp4', 1000) returning id, status, attempts, renditions`;
      expect(video).toMatchObject({ status: "uploading", attempts: 0, renditions: [] });

      expect(
        await refusal(() => client`
          insert into media_videos (owner_kind, source_key, source_content_type, source_bytes)
          values ('product', 'k2', 'video/mp4', 1)`),
      ).toMatch(/media_videos_owner_product_check/);
      expect(
        await refusal(() => client`
          insert into media_videos (owner_kind, product_id, source_key, source_content_type, source_bytes)
          values ('hero', ${product!.id}, 'k3', 'video/mp4', 1)`),
      ).toMatch(/media_videos_owner_product_check/);
      expect(await refusal(() => client`update media_videos set status = 'failed' where id = ${video!.id}`)).toMatch(
        /media_videos_failure_reason_check/,
      );
      expect(await refusal(() => client`update media_videos set status = 'ready' where id = ${video!.id}`)).toMatch(/media_videos_ready_check/);
      expect(
        await refusal(() => client`
          insert into media_videos (owner_kind, source_key, source_content_type, source_bytes)
          values ('hero', 'local/video-sources/a/source.mp4', 'video/mp4', 1)`),
      ).toMatch(/media_videos_source_key_unique/);

      const [before] = await client`select updated_at from media_videos where id = ${video!.id}`;
      await client`
        update media_videos set status = 'ready', storage_key = 'local/videos/a', duration_ms = 9000,
          poster_storage_key = 'local/videos/a/poster-1' where id = ${video!.id}`;
      const [readyRow] = await client`select status, updated_at from media_videos where id = ${video!.id}`;
      expect(readyRow!.status).toBe("ready");
      expect(new Date(readyRow!.updated_at as string).getTime()).toBeGreaterThanOrEqual(new Date(before!.updated_at as string).getTime());

      await client`insert into media_videos (owner_kind, source_key, source_content_type, source_bytes) values ('hero', 'local/video-sources/h/source.webm', 'video/webm', 5)`;
      await client`delete from products where id = ${product!.id}`;
      const rows = await client`select owner_kind from media_videos`;
      expect(rows.map((row) => row.owner_kind)).toEqual(["hero"]);

      const [{ invalid }] = (await client`select count(*)::int as invalid from pg_constraint where not convalidated`) as unknown as [{ invalid: number }];
      expect(invalid).toBe(0);
    } finally {
      await client.end();
    }
  });

  test("a hero without an image is left without slides", async () => {
    await recreateScratchDatabase(DATABASE);
    const client = postgres(scratchUrl(DATABASE), { max: 1, onnotice: () => {} });
    try {
      await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(78) });
      await client`update storefront_homepage_sections set draft_content = ${JSON.stringify({ ...LEGACY_HERO, image: null })}::jsonb where key = 'hero'`;
      await migrate(drizzle(client), { migrationsFolder });
      const [row] = await client`select draft_content, published_content from storefront_homepage_sections where key = 'hero'`;
      expect(row!.draft_content).not.toHaveProperty("slides");
      expect(row!.published_content).toBeNull();
    } finally {
      await client.end();
    }
  });
});

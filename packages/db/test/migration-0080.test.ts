import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, describe, expect, test } from "vitest";
import { dropScratchDatabase, migrationsFolder, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0080 (docs/plans/hero-carousel-and-product-video.md §14): the homepage "Video" section.
// Upgrades a database at 0079 holding published homepage content and videos as the previous
// release writes them, then checks:
//   - the `video` section row exists once, seeded like the other four (empty draft, visible,
//     never published), and no existing section row changed;
//   - media_videos accepts the new owner kind `home_video` (no product), still refuses unknown
//     kinds and a product id on a non-product video; existing rows are untouched;
//   - the section key CHECK accepts `video` and still refuses unknown keys;
//   - re-running the migrator is a no-op (still exactly one `video` row, its draft untouched).

const DATABASE = "ammari_scratch_migration_0080";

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

describe("migration 0080 (homepage video section)", () => {
  test("adds the `video` section row and the `home_video` owner kind, leaving existing data alone", async () => {
    await recreateScratchDatabase(DATABASE);
    const client = postgres(scratchUrl(DATABASE), { max: 1, onnotice: () => {} });
    try {
      await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(79) });

      // ---- State at 0079, as the previous release leaves it. ----
      await client`
        update storefront_homepage_sections
        set draft_content = '{"title":"Koleksi"}'::jsonb, published_content = '{"title":"Koleksi"}'::jsonb,
            published_is_visible = true, published_at = now()
        where key = 'product_grid'`;
      const [heroVideo] = await client`
        insert into media_videos (owner_kind, source_key, source_content_type, source_bytes)
        values ('hero', 'local/video-sources/h/source.mp4', 'video/mp4', 10) returning id`;
      expect(await refusal(() => client`
        insert into media_videos (owner_kind, source_key, source_content_type, source_bytes)
        values ('home_video', 'local/video-sources/x/source.mp4', 'video/mp4', 10)`)).toMatch(/media_videos_owner_kind_check/);
      const sectionsBefore = await client`select key, draft_content, draft_is_visible, published_content from storefront_homepage_sections order by key`;

      await migrate(drizzle(client), { migrationsFolder });

      // ---- The new row: seeded like 0019's rows. ----
      const [video] = await client`
        select draft_content, draft_is_visible, published_content, published_is_visible, published_at
        from storefront_homepage_sections where key = 'video'`;
      expect(video).toEqual({ draft_content: {}, draft_is_visible: true, published_content: null, published_is_visible: null, published_at: null });
      const sectionsAfter = await client`select key, draft_content, draft_is_visible, published_content from storefront_homepage_sections where key <> 'video' order by key`;
      expect(sectionsAfter).toEqual(sectionsBefore);

      expect(await refusal(() => client`insert into storefront_homepage_sections (key) values ('banner')`)).toMatch(
        /storefront_homepage_sections_key_check/,
      );

      // ---- media_videos owner kinds. ----
      await client`
        insert into media_videos (owner_kind, source_key, source_content_type, source_bytes)
        values ('home_video', 'local/video-sources/v/source.mp4', 'video/mp4', 10)`;
      const [fabric] = await client`insert into fabrics (name) values ('Marbella') returning id`;
      const [product] = await client`
        insert into products (name, code, slug, fabric_id, closure, size_mode, base_price)
        values ('Cyra', 'CYRA', 'cyra', ${fabric!.id}, 'front_zip', 'sized', 299000) returning id`;
      expect(await refusal(() => client`
        insert into media_videos (owner_kind, product_id, source_key, source_content_type, source_bytes)
        values ('home_video', ${product!.id}, 'k1', 'video/mp4', 1)`)).toMatch(/media_videos_owner_product_check/);
      expect(await refusal(() => client`
        insert into media_videos (owner_kind, source_key, source_content_type, source_bytes)
        values ('banner', 'k2', 'video/mp4', 1)`)).toMatch(/media_videos_owner_kind_check/);
      const kinds = await client`select id, owner_kind from media_videos order by created_at, owner_kind`;
      expect(kinds.map((row) => row.owner_kind).sort()).toEqual(["hero", "home_video"]);
      expect(kinds.some((row) => row.id === heroVideo!.id)).toBe(true);

      // ---- Re-running is a no-op; an edited draft survives it. ----
      await client`update storefront_homepage_sections set draft_content = '{"title":"Video"}'::jsonb where key = 'video'`;
      await migrate(drizzle(client), { migrationsFolder });
      const rows = await client`select draft_content from storefront_homepage_sections where key = 'video'`;
      expect(rows).toEqual([{ draft_content: { title: "Video" } }]);

      const [{ invalid }] = (await client`select count(*)::int as invalid from pg_constraint where not convalidated`) as unknown as [{ invalid: number }];
      expect(invalid).toBe(0);
    } finally {
      await client.end();
    }
  });
});

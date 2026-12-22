import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, describe, expect, test } from "vitest";
import { dropScratchDatabase, migrationsFolder, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0081: the /links page table. Upgrades a database at 0080 holding homepage content and
// info pages as the previous release writes them, then checks:
//   - the singleton row exists once, never saved and never published, and nothing else changed;
//   - a second row is refused (singleton UNIQUE + CHECK);
//   - re-running the migrator is a no-op (an edited draft survives it).

const DATABASE = "ammari_scratch_migration_0081";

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

describe("migration 0081 (link-in-bio page)", () => {
  test("adds one never-saved row and leaves existing content alone", async () => {
    await recreateScratchDatabase(DATABASE);
    const client = postgres(scratchUrl(DATABASE), { max: 1, onnotice: () => {} });
    try {
      await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(80) });
      await client`
        update storefront_homepage_sections
        set draft_content = '{"title":"Koleksi"}'::jsonb, published_content = '{"title":"Koleksi"}'::jsonb,
            published_is_visible = true, published_at = now()
        where key = 'product_grid'`;
      const sectionsBefore = await client`select key, draft_content, draft_is_visible, published_content from storefront_homepage_sections order by key`;
      const pagesBefore = await client`select slug, title, draft_body, published_body from info_pages order by slug`;

      await migrate(drizzle(client), { migrationsFolder });

      const rows = await client`select singleton, draft_buttons, published_buttons, published_at, published_by_staff_user_id from storefront_link_page`;
      expect(rows).toEqual([{ singleton: true, draft_buttons: null, published_buttons: null, published_at: null, published_by_staff_user_id: null }]);
      expect(await client`select key, draft_content, draft_is_visible, published_content from storefront_homepage_sections order by key`).toEqual(sectionsBefore);
      expect(await client`select slug, title, draft_body, published_body from info_pages order by slug`).toEqual(pagesBefore);

      expect(await refusal(() => client`insert into storefront_link_page (singleton) values (true)`)).toMatch(/storefront_link_page_singleton_unique/);
      expect(await refusal(() => client`insert into storefront_link_page (singleton) values (false)`)).toMatch(/storefront_link_page_singleton_check/);

      await client`update storefront_link_page set draft_buttons = '[{"id":"a"}]'::jsonb`;
      await migrate(drizzle(client), { migrationsFolder });
      expect(await client`select draft_buttons from storefront_link_page`).toEqual([{ draft_buttons: [{ id: "a" }] }]);

      const [{ invalid }] = (await client`select count(*)::int as invalid from pg_constraint where not convalidated`) as unknown as [{ invalid: number }];
      expect(invalid).toBe(0);
    } finally {
      await client.end();
    }
  });
});

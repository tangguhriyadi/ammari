import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, describe, expect, test } from "vitest";
import { dropScratchDatabase, migrationsFolder, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0082: info_pages accepts the slugs "about" and "faq". Upgrades a database at 0081 holding
// info pages as the previous release writes them, then checks:
//   - the existing rows are untouched and no row is added (the two pages are created on first save);
//   - "about" and "faq" can now be inserted, any other slug is still refused;
//   - re-running the migrator is a no-op.

const DATABASE = "ammari_scratch_migration_0082";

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

describe("migration 0082 (about and faq info pages)", () => {
  test("widens the slug check without touching existing pages", async () => {
    await recreateScratchDatabase(DATABASE);
    const client = postgres(scratchUrl(DATABASE), { max: 1, onnotice: () => {} });
    try {
      await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(81) });
      expect(await refusal(() => client`insert into info_pages (slug, title, draft_body) values ('about', 'Tentang', '')`)).toMatch(/info_pages_slug_check/);
      await client`update info_pages set draft_body = '<p>draf</p>', published_body = '<p>tayang</p>', published_at = now() where slug = 'shipping'`;
      const before = await client`select slug, title, draft_body, published_body, published_at from info_pages order by slug`;

      await migrate(drizzle(client), { migrationsFolder });

      expect(await client`select slug, title, draft_body, published_body, published_at from info_pages order by slug`).toEqual(before);

      await client`insert into info_pages (slug, title, draft_body) values ('about', 'Tentang Ammari', '<p>x</p>'), ('faq', 'FAQ', '')`;
      expect(await client`select slug, published_body from info_pages where slug in ('about', 'faq') order by slug`).toEqual([
        { slug: "about", published_body: null },
        { slug: "faq", published_body: null },
      ]);
      expect(await refusal(() => client`insert into info_pages (slug, title, draft_body) values ('contact', 'Kontak', '')`)).toMatch(/info_pages_slug_check/);
      expect(await refusal(() => client`insert into info_pages (slug, title, draft_body) values ('about', 'Lagi', '')`)).toMatch(/info_pages_slug_unique/);

      await client`update info_pages set draft_body = '<p>diubah</p>' where slug = 'about'`;
      await migrate(drizzle(client), { migrationsFolder });
      expect(await client`select draft_body from info_pages where slug = 'about'`).toEqual([{ draft_body: "<p>diubah</p>" }]);

      const [{ invalid }] = (await client`select count(*)::int as invalid from pg_constraint where not convalidated`) as unknown as [{ invalid: number }];
      expect(invalid).toBe(0);
    } finally {
      await client.end();
    }
  });
});

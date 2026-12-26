import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { dropScratchDatabase, migrationsFolder, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0085: blog_image_deletions (docs/plans/blog.md S4), the grace-period queue for images a
// live post stopped using. Expand-only: one new table nothing in the previous release reads, so a
// rollback just leaves it (and the keys in it) alone. Upgrades a 0084 database holding a post and
// checks that nothing existing changed, the table's shape, and that re-running is a no-op.

const DATABASE = "ammari_scratch_migration_0085";
let client: postgres.Sql;

beforeAll(async () => {
  await recreateScratchDatabase(DATABASE);
  client = postgres(scratchUrl(DATABASE), { max: 1, onnotice: () => {} });
}, 60_000);

afterAll(async () => {
  await client?.end();
  await dropScratchDatabase(DATABASE);
});

describe("migration 0085 (blog image deletions)", () => {
  test("upgrades a 0084 database without touching blog rows", async () => {
    await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(84) });
    await client`
      insert into blog_posts (slug, title, status, published_at, cover_image, excerpt, body_html)
      values ('tips-gamis', 'Tips gamis', 'published', now(), '{"storageKey":"content/blog/a/b"}'::jsonb, 'Ringkas', '<p>Isi</p>')`;
    const before = await client`select * from blog_posts order by id`;

    await migrate(drizzle(client), { migrationsFolder });

    expect(await client`select * from blog_posts order by id`).toEqual(before);
    const [{ exists }] = (await client`select to_regclass('public.blog_image_deletions') is not null as exists`) as unknown as [{ exists: boolean }];
    expect(exists).toBe(true);
  });

  test("one row per storage key, a due time is required, created_at defaults", async () => {
    await client`insert into blog_image_deletions (storage_key, delete_after) values ('content/blog/p/i', now() + interval '2 hours')`;
    const [row] = await client`select storage_key, created_at is not null as has_created from blog_image_deletions`;
    expect(row).toEqual({ storage_key: "content/blog/p/i", has_created: true });
    await expect(client`insert into blog_image_deletions (storage_key, delete_after) values ('content/blog/p/i', now())`).rejects.toThrow(/blog_image_deletions_pkey/);
    await expect(client`insert into blog_image_deletions (storage_key) values ('content/blog/p/j')`).rejects.toThrow(/delete_after/);
  });

  test("re-running the migrator is a no-op", async () => {
    await migrate(drizzle(client), { migrationsFolder });
    const rows = await client`select storage_key from blog_image_deletions`;
    expect(rows).toEqual([{ storage_key: "content/blog/p/i" }]);
  });
});

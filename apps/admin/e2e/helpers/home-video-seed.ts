import { existsSync } from "node:fs";

// Puts the `video` homepage section row back to "never saved" (draft_content = '{}', the migration's
// placeholder) in ammari_e2e, for home-video-empty.spec.ts. Same fail-closed guards as video-seed.ts.

function e2eDatabaseUrl(): string {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const url = new URL(process.env.DATABASE_URL ?? "");
  url.pathname = "/ammari_e2e";
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") throw new Error(`Refusing to reset the home video section on "${url.hostname}"`);
  return url.toString();
}

export async function resetHomeVideoSectionToEmpty(): Promise<void> {
  // Set before the first @ammari/db import: its client reads DATABASE_URL when the module is evaluated.
  process.env.DATABASE_URL = e2eDatabaseUrl();
  const { db } = await import("@ammari/db");
  const { sql } = await import("drizzle-orm");
  const [{ name } = { name: "" }] = (await db.execute(sql`select current_database() as name`)) as unknown as { name: string }[];
  if (name !== "ammari_e2e") throw new Error(`Refusing to reset the home video section in "${name}"`);
  await db.execute(sql`update storefront_homepage_sections set draft_content = '{}'::jsonb where key = 'video'`);
}

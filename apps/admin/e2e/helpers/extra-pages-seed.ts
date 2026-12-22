import { existsSync } from "node:fs";

// Deletes the "about" and "faq" info_pages rows in ammari_e2e (the never-saved state: those two have
// no seeded row), for content-extra-pages.spec.ts. Same fail-closed guards as link-page-seed.ts.

function e2eDatabaseUrl(): string {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const url = new URL(process.env.DATABASE_URL ?? "");
  url.pathname = "/ammari_e2e";
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") throw new Error(`Refusing to reset the about/faq pages on "${url.hostname}"`);
  return url.toString();
}

export async function resetExtraPagesToNeverSaved(): Promise<void> {
  // Set before the first @ammari/db import: its client reads DATABASE_URL when the module is evaluated.
  process.env.DATABASE_URL = e2eDatabaseUrl();
  const { db } = await import("@ammari/db");
  const { sql } = await import("drizzle-orm");
  const [{ name } = { name: "" }] = (await db.execute(sql`select current_database() as name`)) as unknown as { name: string }[];
  if (name !== "ammari_e2e") throw new Error(`Refusing to reset the about/faq pages in "${name}"`);
  await db.execute(sql`delete from info_pages where slug in ('about', 'faq')`);
}

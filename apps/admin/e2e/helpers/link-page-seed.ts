import { existsSync } from "node:fs";

// Puts the /links page row back to "never saved, never published" in ammari_e2e, for
// content-links.spec.ts. Same fail-closed guards as home-video-seed.ts.

function e2eDatabaseUrl(): string {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const url = new URL(process.env.DATABASE_URL ?? "");
  url.pathname = "/ammari_e2e";
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") throw new Error(`Refusing to reset the link page on "${url.hostname}"`);
  return url.toString();
}

export async function resetLinkPageToNeverSaved(): Promise<void> {
  // Set before the first @ammari/db import: its client reads DATABASE_URL when the module is evaluated.
  process.env.DATABASE_URL = e2eDatabaseUrl();
  const { db } = await import("@ammari/db");
  const { sql } = await import("drizzle-orm");
  const [{ name } = { name: "" }] = (await db.execute(sql`select current_database() as name`)) as unknown as { name: string }[];
  if (name !== "ammari_e2e") throw new Error(`Refusing to reset the link page in "${name}"`);
  await db.execute(sql`update storefront_link_page set draft_buttons = null, published_buttons = null, published_at = null, published_by_staff_user_id = null`);
}

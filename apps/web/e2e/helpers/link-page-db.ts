import postgres from "postgres";

// Sets the PUBLISHED /links buttons in ammari_e2e (null = never published). Same fail-closed target
// guard as the other helpers: only host localhost/127.0.0.1, database "ammari_e2e". /links is read
// per request, so nothing needs revalidating.

function e2eDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is not set");
  const url = new URL(raw);
  url.pathname = "/ammari_e2e";
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    throw new Error(`Refusing to write e2e link page content to non-local host "${url.hostname}".`);
  }
  return url.toString();
}

export async function setPublishedLinkButtons(buttons: unknown[] | null): Promise<void> {
  const sql = postgres(e2eDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const rows = await sql`
      update storefront_link_page
      set published_buttons = ${buttons === null ? null : sql.json(buttons as never)}, published_at = ${buttons === null ? null : new Date()}
      returning id`;
    if (rows.length !== 1) throw new Error("the e2e database has no storefront_link_page row");
  } finally {
    await sql.end();
  }
}

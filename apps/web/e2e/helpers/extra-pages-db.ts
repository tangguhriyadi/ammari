import postgres from "postgres";

// Publishes / unpublishes the "about" and "faq" info pages in ammari_e2e. Those two have no seeded
// row, so this creates it on demand. Same fail-closed target guard as the other helpers: only host
// localhost/127.0.0.1, database "ammari_e2e". Pages are read per request, nothing to revalidate.

function e2eDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is not set");
  const url = new URL(raw);
  url.pathname = "/ammari_e2e";
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    throw new Error(`Refusing to write e2e info pages to non-local host "${url.hostname}".`);
  }
  return url.toString();
}

const TITLES = { about: "Tentang Ammari", faq: "FAQ" } as const;

/** `body` null = leave the row unpublished (draft only); a string = published with that body. For
 * "faq" the body is the JSON list text. `remove` deletes the row (the never-saved state). */
export async function setExtraPage(slug: "about" | "faq", state: { body: string | null } | "remove"): Promise<void> {
  const sql = postgres(e2eDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    if (state === "remove") {
      await sql`delete from info_pages where slug = ${slug}`;
      return;
    }
    const published = state.body !== null;
    await sql`
      insert into info_pages (slug, title, draft_body, published_body, published_at)
      values (${slug}, ${TITLES[slug]}, ${state.body ?? ""}, ${state.body}, ${published ? new Date() : null})
      on conflict (slug) do update
      set draft_body = excluded.draft_body, published_body = excluded.published_body, published_at = excluded.published_at`;
  } finally {
    await sql.end();
  }
}

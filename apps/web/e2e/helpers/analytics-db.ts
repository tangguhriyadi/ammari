import postgres from "postgres";

// Reads (and clears) analytics_events in ammari_e2e. Same fail-closed target guard as the other
// helpers: only host localhost/127.0.0.1, database "ammari_e2e".

function e2eDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is not set");
  const url = new URL(raw);
  url.pathname = "/ammari_e2e";
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    throw new Error(`Refusing to touch analytics in non-local host "${url.hostname}".`);
  }
  return url.toString();
}

export interface StoredEvent {
  event_type: string;
  path: string;
  product_id: string | null;
  referrer_host: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
}

async function withSql<T>(run: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(e2eDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

export async function clearAnalyticsEvents(): Promise<void> {
  await withSql((sql) => sql`delete from analytics_events`);
}

export async function analyticsEvents(): Promise<StoredEvent[]> {
  return withSql((sql) => sql<StoredEvent[]>`
    select event_type, path, product_id, referrer_host, utm_source, utm_medium, utm_campaign
    from analytics_events order by id`);
}

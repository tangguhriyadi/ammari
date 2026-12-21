import postgres from "postgres";
import type { APIRequestContext } from "@playwright/test";
import { E2E_REVALIDATE_SECRET } from "./revalidate-secret";

// Adds/removes the feature block's optional phone image ("Foto versi HP", the shared mobile*
// fields) on the PUBLISHED homepage content in ammari_e2e, then refreshes the homepage cache the way
// an admin publish does (docs/plans/hero-carousel-and-product-video.md Part D). Same fail-closed
// target guard as the other helpers: only host localhost/127.0.0.1, database "ammari_e2e".

function e2eDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is not set");
  const url = new URL(raw);
  url.pathname = "/ammari_e2e";
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    throw new Error(`Refusing to write e2e homepage content to non-local host "${url.hostname}".`);
  }
  return url.toString();
}

async function setFeatureBlockMobile(request: APIRequestContext, mobile: { key: string; width: number; height: number } | null): Promise<void> {
  const sql = postgres(e2eDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const patch = JSON.stringify({ mobileStorageKey: mobile?.key ?? null, mobileWidth: mobile?.width ?? null, mobileHeight: mobile?.height ?? null });
    const rows = await sql`
      update storefront_homepage_sections
      set published_content = jsonb_set(published_content, '{image}', (published_content->'image') || ${patch}::text::jsonb)
      where key = 'feature_block' and jsonb_typeof(published_content->'image') = 'object'
      returning id`;
    if (rows.length !== 1) throw new Error("the e2e feature block has no published image");
  } finally {
    await sql.end();
  }
  const response = await request.post("/api/revalidate", { headers: { "x-revalidate-secret": E2E_REVALIDATE_SECRET }, data: { paths: ["/"], tags: ["storefront:homepage"] } });
  if (!response.ok()) throw new Error(`/api/revalidate answered ${response.status()}`);
}

/** The committed 750x1000 fixture (api/test/fixtures/hero-mobile) as the phone image. */
export const E2E_FEATURE_MOBILE = { key: "api/test/fixtures/hero-mobile", width: 750, height: 1000 } as const;

export function addFeatureBlockMobileImage(request: APIRequestContext): Promise<void> {
  return setFeatureBlockMobile(request, E2E_FEATURE_MOBILE);
}

export function removeFeatureBlockMobileImage(request: APIRequestContext): Promise<void> {
  return setFeatureBlockMobile(request, null);
}

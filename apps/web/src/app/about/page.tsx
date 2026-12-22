import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { sanitizeInfoPageHtml } from "@ammari/content-sanitize";
import { InfoPageBody } from "@/components/info-page";
import { JsonLd } from "@/components/json-ld";
import { getCachedPublishedInfoPage, infoPageBreadcrumb } from "@/lib/content/info-page-data";
import { infoPageMetaDescription } from "@/lib/seo/descriptions";
import { buildAboutPageJsonLd } from "@/lib/seo/json-ld";
import { siteOrigin } from "@/lib/site-origin";

const NAME = "Tentang Ammari";
const FALLBACK_DESCRIPTION = "Kenali Ammari, brand gamis syar'i yang menutup aurat, tidak menerawang, dan nyaman dipakai seharian.";

// Written in Konten > Halaman Info. Until it is published it is a 404 (no "sedang disiapkan" stub),
// and the footer, sitemap and llms.txt leave it out. Read per request, like the other info pages.
export const dynamic = "force-dynamic";

function descriptionOf(body: string): string {
  return infoPageMetaDescription({ sanitizedBodyHtml: sanitizeInfoPageHtml(body), fallback: FALLBACK_DESCRIPTION });
}

export async function generateMetadata(): Promise<Metadata> {
  const page = await getCachedPublishedInfoPage("about");
  if (!page) return { title: `${NAME} | Ammari` };
  return { title: `${NAME} | Ammari`, description: descriptionOf(page.body), alternates: { canonical: "/about" } };
}

export default async function AboutPage() {
  const page = await getCachedPublishedInfoPage("about");
  if (!page) notFound();
  return (
    <>
      <JsonLd data={infoPageBreadcrumb("about", NAME)} />
      <JsonLd data={buildAboutPageJsonLd({ origin: siteOrigin(), name: NAME, description: descriptionOf(page.body) })} />
      <InfoPageBody title={NAME} body={page.body} />
    </>
  );
}

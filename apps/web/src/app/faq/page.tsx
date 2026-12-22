import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { splitFaqAnswer, type FaqItem } from "@ammari/db/faq";
import { JsonLd } from "@/components/json-ld";
import { getCachedPublishedFaqItems } from "@/lib/content/extra-pages-data";
import { infoPageBreadcrumb } from "@/lib/content/info-page-data";
import { truncateAtWord } from "@/lib/seo/text";
import { buildFaqPageJsonLd } from "@/lib/seo/json-ld";
import { siteOrigin } from "@/lib/site-origin";

const NAME = "FAQ";
const FALLBACK_DESCRIPTION = "Pertanyaan yang sering ditanyakan tentang gamis syar'i Ammari: pemesanan, pengiriman, ukuran, dan penukaran.";

// Written in Konten > Halaman Info. A 404 until published (no "sedang disiapkan" stub); the footer,
// sitemap and llms.txt leave it out until then. Read per request, like the other info pages.
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const items = await getCachedPublishedFaqItems();
  if (!items) return { title: `${NAME} | Ammari` };
  const description = truncateAtWord(`${items.slice(0, 3).map((item) => item.question).join(" ")}`, 160) || FALLBACK_DESCRIPTION;
  return { title: `${NAME} | Ammari`, description, alternates: { canonical: "/faq" } };
}

function Answer({ item }: { item: FaqItem }) {
  return (
    // whitespace-pre-line keeps the line breaks the admin typed; links are real <a>, never raw HTML.
    <p className="whitespace-pre-line px-1 pb-4 text-[15px] text-ink-soft">
      {splitFaqAnswer(item.answer).map((part, index) =>
        part.type === "link" ? (
          <a key={index} href={part.href} target="_blank" rel="noopener noreferrer" className="break-all underline underline-offset-2">
            {part.text}
          </a>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </p>
  );
}

export default async function FaqPage() {
  const items = await getCachedPublishedFaqItems();
  if (!items) notFound();
  return (
    <>
      <JsonLd data={infoPageBreadcrumb("faq", NAME)} />
      <JsonLd data={buildFaqPageJsonLd({ origin: siteOrigin(), name: NAME, items })} />
      <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 py-10">
        <h1 className="font-serif text-2xl font-light text-brand">{NAME}</h1>
        {/* details/summary: keyboard and screen-reader support built in, and every answer is in the
            HTML whether or not it is open, so crawlers read all of them. */}
        <div className="flex flex-col divide-y divide-line border-y border-line" data-testid="faq-list">
          {items.map((item) => (
            <details key={item.id} className="group" data-testid="faq-item">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 px-1 py-4 text-left text-[15px] font-bold text-ink marker:hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand [&::-webkit-details-marker]:hidden">
                <span>{item.question}</span>
                <span aria-hidden="true" className="shrink-0 text-lg leading-none text-brand transition-transform group-open:rotate-45">
                  +
                </span>
              </summary>
              <Answer item={item} />
            </details>
          ))}
        </div>
      </div>
    </>
  );
}

import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { getLinkPageItems } from "@/lib/content/link-page-data";

export const metadata: Metadata = {
  title: "Link | Ammari",
  robots: { index: false, follow: true },
};

// Read per request: a publish in the admin shows on the next visit, nothing to revalidate.
export const dynamic = "force-dynamic";

const BUTTON_CLASS =
  "flex h-11 w-full items-center justify-center rounded-[6px] bg-[#695A5A] px-6 text-center text-[13px] uppercase tracking-[0.12em] text-white transition-colors hover:bg-[#574a4a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#695A5A] focus-visible:ring-offset-2";

/** Link in bio: the monogram and the buttons, nothing else. */
export default async function LinksPage() {
  const items = await getLinkPageItems();
  return (
    <main className="mx-auto flex w-full max-w-[400px] flex-col items-center gap-4 px-4 py-10">
      <div className="mb-4 flex size-24 items-center justify-center rounded-full bg-[#695A5A]" data-testid="links-monogram">
        <Image src="/logos/ammari-white.png" alt="Ammari" width={94} height={112} className="h-12 w-auto" priority />
      </div>
      {items.map((item) =>
        item.external ? (
          <a key={item.id} href={item.href} target="_blank" rel="noopener" className={BUTTON_CLASS}>
            {item.label}
          </a>
        ) : (
          <Link key={item.id} href={item.href} className={BUTTON_CLASS}>
            {item.label}
          </Link>
        ),
      )}
    </main>
  );
}

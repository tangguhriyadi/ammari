import type { ResolvedHero } from "@/lib/content/homepage-resolve";
import { getStoragePublicBaseUrl } from "@/lib/storage/public-url";
import { HeroCarousel } from "./hero-carousel";
import { HeroScrollButton } from "./hero-scroll-button";

/** docs/design/storefront.md §5 item 1 and docs/plans/hero-carousel-and-product-video.md §4: the
 * homepage hero, 1-6 slides. The carousel is a client component, but it renders on the server
 * too: slide 1 (text and media, eager and high priority) is in the first HTML, so the LCP image
 * never waits for hydration. The storage base URL is resolved here and passed down as a plain
 * string (it is not a NEXT_PUBLIC_ variable, see lib/storage/public-url.ts). */
export function HeroSection({ hero, fallbackHeading, nextSectionId }: { hero: ResolvedHero; fallbackHeading: string; nextSectionId?: string | null }) {
  const needsBase = hero.slides.some((slide) => slide.image || slide.video);
  return (
    <div className="relative">
      <HeroCarousel slides={hero.slides} base={needsBase ? getStoragePublicBaseUrl() : ""} fallbackHeading={fallbackHeading} />
      {nextSectionId && <HeroScrollButton targetId={nextSectionId} />}
    </div>
  );
}

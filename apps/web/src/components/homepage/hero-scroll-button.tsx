"use client";

import type { MouseEvent } from "react";

/** Round "scroll to the next section" button centred on the hero's bottom edge. A real in-page
 * link (works without JS); the click handler only adds smooth scrolling. The target carries
 * `scroll-mt-14` so its top lands just under the 56px sticky header. Absolutely positioned, so it
 * takes no flow space (no layout shift). Rendered outside the hero's `overflow-hidden` section. */
export function HeroScrollButton({ targetId }: { targetId: string }) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    const target = document.getElementById(targetId);
    if (!target) return;
    event.preventDefault();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    history.replaceState(null, "", `#${targetId}`);
  }

  return (
    <a
      href={`#${targetId}`}
      onClick={handleClick}
      aria-label="Gulir ke bagian berikutnya"
      data-testid="hero-scroll-button"
      className="group absolute bottom-0 left-1/2 z-20 flex size-12 -translate-x-1/2 translate-y-1/2 items-center justify-center rounded-full bg-white text-[#695A5A] shadow-[0_2px_8px_rgb(0_0_0/0.12)] outline-none transition-transform active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-[#695A5A] focus-visible:ring-offset-2 md:size-14"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width="20"
        height="20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="transition-transform group-hover:translate-y-[2px] motion-reduce:transition-none"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </a>
  );
}

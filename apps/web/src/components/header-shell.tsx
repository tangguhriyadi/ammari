"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

/** Scroll distance after which the header leaves its over-the-hero look. */
export const HEADER_SCROLL_THRESHOLD_PX = 16;

const MenuOpenContext = createContext<(open: boolean) => void>(() => {});

/** The mobile menu reports whether it is open, so the header can force its solid state. */
export function useReportMenuOpen(open: boolean) {
  const report = useContext(MenuOpenContext);
  useEffect(() => {
    report(open);
    return () => report(false);
  }, [open, report]);
}

/** The sticky `<header>` element and its two state attributes (docs/design/storefront.md §4
 * "Header"). It only reports `data-scrolled` (past 16px) and `data-menu-open`; whether the header
 * may be transparent at all is decided in CSS (globals.css, `.site-header`) by the presence of the
 * homepage hero on the page, so it is right in the server HTML and the other pages keep their solid
 * white header. One passive scroll listener, rAF-throttled, touching no layout. */
export function HeaderShell({ children }: { children: ReactNode }) {
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      setScrolled(window.scrollY > HEADER_SCROLL_THRESHOLD_PX);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <MenuOpenContext.Provider value={setMenuOpen}>
      <header data-site-header data-scrolled={scrolled} data-menu-open={menuOpen} className="site-header sticky top-0 z-30 h-14 border-b border-line bg-bg">
        {children}
      </header>
    </MenuOpenContext.Provider>
  );
}

import { Cormorant_Garamond } from "next/font/google";
import localFont from "next/font/local";

// docs/design/storefront.md §3 "Typography" — self-hosted via next/font (display: swap), NOT
// apps/admin's own Inter/Cormorant pair (packages/ui/src/fonts/index.ts): the storefront spec
// names "Cormorant Garamond" specifically (a distinct Google Fonts family from plain
// "Cormorant", which admin uses) and self-hosted TeX Gyre Heros for UI/body text (never Inter on
// this app; files + license under src/fonts/tex-gyre-heros). Kept
// local to apps/web rather than added to the shared @ammari/ui font module, since admin's own
// fonts must stay untouched.

/** Display/headings — weights 300/400/500/600/700 only, per the spec's typography table. */
export const cormorantGaramond = Cormorant_Garamond({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
  variable: "--font-cormorant-garamond",
  display: "swap",
});

/** UI chrome, body text, eyebrows, buttons, badges — TeX Gyre Heros, which only has 400, 700 and
 * 400 italic (never use `font-medium`/`font-semibold`: the browser would fake them). `adjustFontFallback`
 * emits a size-adjusted Arial fallback face so the swap doesn't shift layout. */
/** The regular face — the only one preloaded (critical path for body text). */
export const texGyreHeros = localFont({
  src: [{ path: "../fonts/tex-gyre-heros/texgyreheros-regular.woff2", weight: "400", style: "normal" }],
  variable: "--font-heros",
  display: "swap",
  adjustFontFallback: "Arial",
  declarations: [{ prop: "font-family", value: "TeX Gyre Heros" }],
});

/** Bold + italic faces of the same family: loaded only when something on the page uses them, so
 * not preloaded (an unused italic would otherwise cost every visitor ~26 KB). */
export const texGyreHerosExtra = localFont({
  src: [
    { path: "../fonts/tex-gyre-heros/texgyreheros-bold.woff2", weight: "700", style: "normal" },
    { path: "../fonts/tex-gyre-heros/texgyreheros-italic.woff2", weight: "400", style: "italic" },
  ],
  variable: "--font-heros-extra",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "font-family", value: "TeX Gyre Heros" }],
});

/** Applied to the root `<html>` element so both font CSS variables are available everywhere —
 * globals.css's storefront `@theme` block then points `--font-serif`/`--font-sans` at them. */
export const storefrontFontVariables = `${cormorantGaramond.variable} ${texGyreHeros.variable} ${texGyreHerosExtra.variable}`;

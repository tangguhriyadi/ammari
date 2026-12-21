# TeX Gyre Heros (storefront UI + body font)

- **Source:** https://mirrors.ctan.org/fonts/tex-gyre/opentype/ (`texgyreheros-regular.otf`,
  `texgyreheros-bold.otf`, `texgyreheros-italic.otf`), CTAN package `tex-gyre`.
- **Version:** 2.004 (from the font's own `name` table, ID 5).
- **License:** GUST Font License (LPPL 1.3c based), see `LICENSE.txt`. Free to use and embed.
- **What we ship:** WOFF2 subsets made with `fonttools pyftsubset --flavor=woff2 --layout-features='*' --no-hinting`,
  keeping Basic Latin, Latin-1 Supplement, Latin Extended-A, general punctuation (U+2010-2015,
  2018-201E, 2020-2022, 2026, 2030, 2039-203A), € (U+20AC), ™ (U+2122), − (U+2212) and arrows
  (U+2190-2193). The font's own name is unchanged (the license only *requests* a rename for
  derived works).
- **Weights:** 400 and 700 (+ 400 italic) exist, nothing else. Use `font-normal`/`font-bold` only;
  `font-medium`/`font-semibold` would be synthesised by the browser.
- **Loaded by:** `apps/web/src/lib/fonts.ts` (`next/font/local`). Admin does not use it.

To regenerate: download the three `.otf` files from the URL above, then run `pyftsubset <in>.otf
--output-file=<out>.woff2 --flavor=woff2 --layout-features='*' --no-hinting --name-IDs='*'
--notdef-outline --unicodes=<the ranges above>`.

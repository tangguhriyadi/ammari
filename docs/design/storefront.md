# Ammari storefront — design spec (apps/web)

Source of truth for the storefront UI. Mockups: `docs/design/mockup-*.png` (mobile, 390 px wide).
Data and CMS behaviour are defined in `docs/plans/storefront-cms.md`; this file only covers how things look and behave.

## 1. Direction

Minimal, editorial, Zara-like: white ground, large photography, small refined type, generous whitespace, no decoration.
Calm and modest (brand sells syar'i gamis): no loud colours, no badges/stickers, no countdown/urgency tricks, no emoji.
Mobile first. Most visitors arrive from Instagram/TikTok on phones.

## 2. Hard rules

- All UI copy in Indonesian. Route paths in English (`/products/[slug]`).
- Never mention the payment gateway name (no "Midtrans") or the shipping origin city (no "Bandung", no "dikirim dari …") anywhere.
- No invented claims (no customer counts, ratings or testimonials unless they come from real data).
- Never show stock counts. Availability is only "available" vs "habis" (crossed out).
- Never render cost/HPP or internal fields; only use the allowlisted storefront read layer.

## 3. Tokens

### Colour
| Token | Hex | Use |
|---|---|---|
| `--color-bg` | `#FFFFFF` | page background |
| `--color-ink` | `#1E1A1A` | primary text, icons, outlines, selected states |
| `--color-ink-muted` | `#5F5656` | secondary text, captions (≥ 4.5:1 on white) |
| `--color-ink-soft` | `#3E3636` | long-form body text inside accordions |
| `--color-brand` | `#695A5A` | brand colour: wordmark, PRIMARY buttons (white text), section eyebrows, footer background |
| `--color-pay` | `#F07A1A` | ONLY the final "Bayar sekarang" button. Text on it must be `--color-ink` (white on this orange fails contrast) |
| `--color-surface` | `#F6F3F1` | soft section background ("Kenapa Ammari", summaries, status boxes) |
| `--color-image-bg` | `#EEEAE7` | placeholder behind images while loading |
| `--color-line` | `#ECE7E4` | hairline dividers |
| `--color-line-strong` | `#D9D2CE` | input and unselected control borders |
| `--color-disabled` | `#8A7F7F` | disabled primary button background |
| `--color-error` | `#8C1D18` text / `#B3261E` border | inline errors |

Footer (on `--color-brand`): text `#FFFFFF`, dividers `#857676`, chip borders `#A39595`.

### Typography
| Role | Font | Size / weight | Notes |
|---|---|---|---|
| Wordmark "AMMARI" | Alta (NOT licensed yet — see §9) | 22 px header, 26 px footer | letter-spacing 0.34em, colour `--color-brand` (white in footer); brand logo mark to its left, see §9 |
| Display / headings | Cormorant Garamond | H1 hero 40 px / 300, line-height 1.05; page H1 30 px / 400; section H2 24–28 px / 400 | Load weights 300/400/500/600/700 only |
| UI + body | TeX Gyre Heros (self-hosted, `next/font/local`) | body 13–15 px / 400; emphasis 700 | Only 400, 700 and 400 italic exist — never `font-medium`/`font-semibold`. Files, GUST licence and subset recipe: `apps/web/src/fonts/tex-gyre-heros/`. Arial fallback is size-adjusted (`adjustFontFallback`), only the regular file is the critical one |
| Eyebrow / labels, badges | TeX Gyre Heros | 13 px / 400, letter-spacing 0.12em, uppercase | e.g. "KOLEKSI PERDANA", "KEUNGGULAN" |
| Buttons, nav links | TeX Gyre Heros | 13 px / 400, letter-spacing 0.12em, uppercase | Underlined text links ("Lihat keranjang") use the same style |

Use `next/font` (self-hosted, `display: swap`). No Inter/Roboto/Arial.

Button variants (`apps/web/src/components/buttons.tsx`): `PrimaryLink`/`PrimaryButton` (solid
`--color-brand`, white text — PDP, cart, checkout), `OutlineLink` (static outline, no hover-fill
— PDP secondary action), `HeroCtaLink` (Hero only — outlined by default, fills to the solid look
on hover/focus, see §5 item 1). The hero variant's hover-fill only applies on devices that
support hover (`can-hover:`, a custom variant in `globals.css`) so a tap on a touch screen never
leaves it stuck filled; touch gets its own brief fill on `:active` instead.

### Spacing, shape, motion
- Base unit 4 px. Page gutter 16 px on mobile, 24 px on hero overlays; desktop container max-width 1440 px with 40 px gutter.
- Corners: square (radius 0) everywhere, except colour swatches (circles).
- Touch targets ≥ 44 × 44 px. Primary buttons 52 px tall, "Bayar sekarang" 54 px.
- Motion: subtle only (opacity/transform 150–200 ms). Respect `prefers-reduced-motion`.
- Icons: lucide-react, stroke 1.3–1.5, 18–24 px, `aria-hidden` when decorative.

## 4. Global layout

### Announcement bar (above the header)
Full width, `--color-brand` background, white text, centred, one line. Height exactly 36 px on mobile and 40 px from 1024 px (the header's desktop breakpoint). Type follows the nav link style: TeX Gyre Heros 400, uppercase, 13 px with 0.12em tracking; `truncate` guards against wrapping. NOT sticky: it sits in normal flow above the header and scrolls away, and the header (`sticky top-0`) takes over the top edge exactly when the bar is gone, so nothing jumps and no sticky offset (the header itself, the PDP's `md:top-20` columns, the "Panduan ukuran" `scroll-mt-20` landing) depends on the bar. Text and on/off come from store settings (admin Pengaturan Toko; default on, "Gratis Ongkir Ke Seluruh Indonesia", max 40 characters so it fits a 360 px phone). Off or empty: not rendered at all, no gap. A labelled region (`aria-label="Pengumuman"`).

### Header (56 px, white, bottom hairline)
Mobile: menu button (left) · wordmark (logo mark + "AMMARI") centred · search + cart (right, cart shows count). Desktop (≥ 1024 px): wordmark left, account/cart right, nothing in the centre (the former centre "Koleksi" nav link was removed; the 3-column grid stays so both ends keep their positions). Sticky on scroll. The wordmark's logo mark renders `tone="primary"` here (brand-coloured mark on white), ~24 px. Cart (only with `STOREFRONT_CART_ENABLED` on): a plain outline shopping bag (body with the handle above it, nothing inside; owner choice 2026-10-21, inline SVG with the account icon's 1.4 stroke) right after the account icon, at the right edge on every width (on mobile it shares the right side with account until a search page exists); the piece count is a notification badge at the bag's upper right (16 px filled circle in `--color-badge` #B3261E with a white 10 px number, "9+" above 9, hidden at 0; the exact count stays in the link's accessible name "Keranjang, 12 barang"), fetched per page in the browser, never part of the cached HTML. The badge is the one filled red on the storefront (owner request 2026-10-21).

### Footer (`--color-brand` background, white text)
Wordmark (logo mark + "AMMARI", `tone="white"`, ~28 px) + tagline "Graceful in every thread"; help links (Cara pemesanan, Pengiriman, Pengembalian & penukaran, Panduan ukuran, Syarat & ketentuan → `/terms-of-service`, Kebijakan privasi → `/privacy-policy`); contact (WhatsApp — shown as the formatted number, e.g. "+62 888 0854 1442", linking to wa.me — email, business address — from store settings, CMS session 8; until then hide the block); payment-method chips (QRIS, Virtual Account, GoPay, ShopeePay; no card, cards are not accepted) without naming the gateway; "© 2026 Ammari".

## 5. Homepage `/` (all content from the published CMS sections; a hidden or empty section is not rendered)

1. **Hero carousel** (plan: `docs/plans/hero-carousel-and-product-video.md`) — 1-6 slides, full-bleed, fixed box (mobile 620 px tall, desktop 85vh), so slides never shift layout. Each slide: image (desktop + optional mobile crop) or a muted looping video (its poster as the still), eyebrow, title (Cormorant 40 px / 300 mobile, 56 px desktop; CMS line breaks kept; slide 1's title is the page H1, others H2), optional subtitle, optional button (`HeroCtaLink`, outlined, filling on hover/focus as in §3; white outline on light text), text tone light (white) or dark (ink) and position left/centre/right, chosen per slide in the admin. Text and button are HTML over the media, never part of the image. A soft gradient at the bottom keeps text legible. Autoplay every 5 s (counted from when the slide's entrance starts), crossfade 300 ms; pause on hover, focus inside, touch, a hidden tab, and with the pause button; no autoplay at all under `prefers-reduced-motion` (and no video, the poster shows). Controls: pause button + square dots at the bottom (44 px targets), prev/next chevrons from `md`, swipe on touch, Left/Right keys when focus is in the carousel. Accessibility: `aria-roledescription="carousel"`, slides labelled "Slide 1 dari 3", inactive slides hidden from assistive tech and the tab order. Slide 1 is the LCP (server-rendered, eager, high priority); other slides load their media only shortly before they show. One slide = no controls, renders like a single hero.
2. **Product grid** — H2 section title + count ("6 produk"). Tiles: image 2:3, then name (12 px), colour name (12 px muted), price (13 px / 500). 2 columns mobile with 2 px column gap and 20 px row gap; 3 columns ≥ 768 px; 4 columns ≥ 1280 px. Whole tile is a link to `/products/[slug]` (with `?color=` when the tile is a colour variant). Filter chips are out of scope.
2a. **Video** (`id="video"`, plan: `docs/plans/hero-carousel-and-product-video.md` §14) — right after the product grid; optional H2 title + subtitle (muted); 1-3 muted, looping clips with no controls, no pause and no play overlay (ambient, like the hero video). Below 768 px: stacked, full container width, 16 px apart, each in a box with the clip's own aspect (9:16 when unknown). From 768 px: one clip = two columns (clip at most 640 px tall beside the title, subtitle and an outlined "Lihat produk" when it links a product); 2-3 clips = one centred row of equal height (600 px, less when the row would not fit), 24 px apart. Posters show first (lazy); sources attach only once the section is within 200 px of the viewport (`preload="none"`); a clip plays while at least 30% visible and the tab is visible, and pauses otherwise. Reduced motion or Save-Data: posters only. A clip linked to a product is one link ("Lihat {produk}"). One `VideoObject` per clip.
3. **Kenapa Ammari** — `--color-surface` band; eyebrow + H2; up to 4 points in a 2-column grid (4 columns on desktop): icon (from the fixed icon-key map), title 14 px / 500, short text 12 px muted.
4. **Feature block** — large image in a full-bleed box 600 px tall at every width; an optional portrait/square phone image ("Foto versi HP") replaces the wide desktop image below 768 px through a `<picture>` (otherwise the desktop image is cut and scaled up on phones; plan: `docs/plans/hero-carousel-and-product-video.md` §13); white caption bar at the bottom: title (Cormorant 22 px) + subtitle (muted) and an underlined text-link CTA ("LIHAT") to the linked product.

## 6. Product page `/products/[slug]`

Mobile order:
1. **Gallery** (plan: `docs/plans/pdp-gallery.md`; videos: `docs/plans/hero-carousel-and-product-video.md` §5) — up to 3 product videos sit among the general photos at the position the admin picked; a video item shows its poster with a square play button, plays muted, looped and inline with native controls on tap (never the full-screen viewer), starts by itself only when it is the first item, in view, and the shopper has neither reduced motion nor Save-Data on; its thumbnail carries a small play mark. One large 2:3 main image with a counter "1 / N" bottom-right on a white chip and a magnifier icon top-right, then a horizontal strip of 2:3 thumbnails (64 px phone, 80 px desktop; active = 1 px ink outline, 2 px offset; the strip scrolls when there are many). Thumbnails = every photo: general photos first, then each colour's photos in swatch order. Selecting a colour (or re-tapping the selected one) jumps to that colour's first photo and scrolls the strip to it; a colour without photos jumps to the first general photo. Browsing photos never changes the colour, size or URL. Landing with `?color=` starts on that colour's first photo, otherwise on the first photo. Navigation wraps (last to first and back). Phone: swipe on the main image. Desktop: prev/next chevrons on the main image, shown on hover and keyboard focus; the gallery column is sticky and sized so main image + strip fit the viewport, the info column (max ~440 px) scrolls. Tapping the main image opens a full-screen white viewer with prev/next, "Tutup" (X), a counter, swipe and pinch-to-zoom on phones, arrow keys and Esc on desktop (no desktop zoom). One photo: no strip, counter or arrows. No photo: the placeholder, not clickable. The PDP's canonical URL is `/products/<slug>` without `?color=`.
2. **Name** (Cormorant 30 px) · **price** (17 px / 500, "Rp269.000" format) · one short muted line.
3. **Colour** — label "Warna: <name>"; 44 px circular swatches with 4 px white inner gap; selected = 1 px ink ring. Changing colour updates gallery and URL (`?color=`), replace not push.
4. **Size** — label "Ukuran" (+ ": M" when selected) with "Panduan ukuran" link (opens/scrolls to the Ukuran accordion). 5-column grid of 46 px buttons; only sizes with an active variant in the selected colour are shown (size chart order); selected = ink fill, white text; no stock = muted grey fill, struck-through, `aria-disabled`, not selectable, `aria-label="Ukuran M habis"`. The "Panduan ukuran" link opens the Ukuran accordion (it holds the size chart), then smooth-scrolls to and focuses the chart heading.
5. **Primary button** (brand colour; when the selected colour has no stock, or the product has none, a muted disabled "SOLD OUT" replaces it, WhatsApp included when it is the main CTA): "PILIH UKURAN" (disabled look) until a size is chosen, then "TAMBAH KE KERANJANG". After adding: inline status box "Masuk keranjang: Beige, M · Lihat". (With `STOREFRONT_CART_ENABLED` off the WhatsApp button is the primary CTA. With it on (owner request 2026-10-21): primary "BELI SEKARANG" (brand colour; adds the selected size if the cart lacks it and opens /checkout with the whole cart), then the outlined "TAMBAH KE KERANJANG", then a small underlined text link "Tanya via WhatsApp" instead of item 6's button. A visitor whose own order holding this product still awaits payment sees the "Kamu punya pesanan ORD-... yang menunggu pembayaran" reminder above the buttons. Plan: `docs/plans/cart-checkout.md`.)
6. **Secondary button** — outlined "TANYA VIA WHATSAPP" (prefilled message with product name, colour, size, URL).
7. **Trust row** — exactly 3 small items: "Pembayaran Aman", "Subsidi Ongkir hingga Rp20.000", "Proses Cepat" (was "Gratis Ongkir Ke Seluruh Indonesia" until the 2026-10-21 shipping subsidy decision). The "Pengiriman & Pengembalian" accordion's fixed line says "Subsidi ongkir hingga Rp20.000 per pesanan." The store return policy summary (settings) is the first paragraph of the "Pengiriman & Pengembalian" accordion instead. Product tiles show a small "Sold out" label when no colour has stock.
8. **Keunggulan** — eyebrow "KEUNGGULAN"; numbered rows 01–05 (Cormorant numeral in brand colour + 15 px label + the icon for the key), canonical key order, hairline between rows.
9. **Accordions** (one open at a time, "Deskripsi" open by default; `+`/`−`, `aria-expanded`): **Deskripsi** (sanitized rich text), **Perawatan** (fabric care text), **Ukuran** (size chart table: Ukuran · Lingkar dada · Panjang gamis · Panjang lengan · Rekomendasi tinggi badan; horizontal scroll inside the accordion on small screens; plus all-size fit note when applicable), **Pengiriman & pengembalian** (general text; no origin city).
10. **"Lengkapi koleksimu"** — 2 related tiles (same tile component as the grid).

SEO: unique `<title>`/description per product, Open Graph image = first gallery photo, `Product` JSON-LD with price in IDR and availability, plus one `VideoObject` per product video. Dev environment stays `noindex`.

### SEO and social previews (all other pages)
- `/`: `<title>`, meta description, `og:title`, `og:description` from store settings (admin Pengaturan Toko, "Judul dan deskripsi beranda"), defaulting to "Ammari | Graceful in every thread" and a short brand description. Guidance about 60 / 160 characters.
- `/` and every non-product page (info pages, account, login, claim, not-found): `og:image` = a 1200x630 JPEG generated from the published Hero image at publish time (centre crop, same framing as the Hero's `object-cover`), absolute URL on the public image domain, with `og:image:width`/`height`/`alt` (the Hero's alt text) and `twitter:card` `summary_large_image`. No published Hero image: the static placeholder `/images/product-placeholder-og.jpg`. Other pages keep their "Name | Ammari" titles, which also become their `og:title`.

## 7. Cart and checkout (approved plan: `docs/plans/cart-checkout.md`; mockups `mockup-cart.png`, `mockup-checkout.png`)

Everything here ships behind `STOREFRONT_CART_ENABLED`. Flag off: `/cart` and `/checkout` are not-found and the PDP keeps WhatsApp as the primary CTA. The mockup's courier list is superseded: since 2026-10-21 Ammari subsidizes shipping up to Rp20.000 per order and the buyer pays the rest as "Ongkir"; the server picks the cheapest allowed regular service, so there is no courier choice and no delivery estimate (plan §4.5).

Cart (`/cart`, no drawer in v1): line items (image 96×144, name, "Warna · Ukuran", line total, qty stepper 1–10, remove ×; the stepper and × are optimistic since 2026-10-21: quantity, line total, subtotal, "N barang" and the header badge change on the tap, a refusal rolls them back with the server's message), "N barang", subtotal, "Ongkir: Dihitung saat checkout", primary "LANJUT KE CHECKOUT", text link "LANJUT BELANJA". Max 20 pieces per order ("Maksimal 20 barang per pesanan."). An unavailable line shows "Habis" muted with only "Hapus"; a quantity above availability shows "Stok tidak cukup untuk jumlah ini"; a deactivated product shows "Tidak tersedia lagi". Stock counts are never shown. Empty state: primary button back to the collection. The header cart icon with count appears only when the flag is on.

Checkout (`/checkout`, single page, numbered sections 1 Kontak · 2 Alamat pengiriman · 3 Pengiriman · 4 Ringkasan) — behaviour decided by the owner:
- Guest checkout; email + WhatsApp number required (normalized to +62). Checkout NEVER signs the guest in: an account row is linked or created by email in the background (no password), but the guest gets a session only by a later explicit login (see below). Required consent checkbox (S&K + privacy links); separate optional promo checkbox.
- Logged-in: email and phone are LOCKED (read-only card + "Bukan kamu? Keluar"); a customer without a phone types it here. The last order's address shows as a summary card (surface background) with "Ganti alamat", which opens the normal form prefilled ("Pakai alamat tersimpan" goes back); its ongkir is quoted afresh. Every logged-in order replaces the saved address; orders store an address SNAPSHOT.
- Waiting order reminder (owner request 2026-10-21): on /cart, /checkout and the product pages of its items, a visitor's own order still awaiting payment shows a surface box with a 2 px brand left border: "Kamu punya pesanan ORD-... yang menunggu pembayaran", the deadline, primary "Lanjutkan pembayaran", outlined "Ganti metode pembayaran", text link "Lihat detail pesanan". Never a stock count.
- Section 2: recipient name, recipient phone, one search field "Kecamatan atau kode pos" (shipping-provider areas, which stop at kecamatan + kode pos; the chosen area shows read-only as "Kecamatan, Kota, Provinsi 12345" with "Ganti"; a Kode pos input only when the area has none), full address with the hint "Jalan, nomor rumah, RT/RW, kelurahan" (the kelurahan is typed there, owner decision 2026-10-21), optional courier note. Never name the shipping provider. No map pin. (Replaces the 2026-10-20 plain fields.)
- Section 3 is one fixed, non-selectable row: before an area is chosen "Pilih alamat dulu untuk menghitung ongkir."; then the service ("JNE Reguler") and the ongkir rows, and "Nomor resi dikirim lewat email setelah pesanan dikirim." **Ongkir rows (owner request 2026-10-21, the subsidy must be clearly visible; same rows in section 4, the finish page, `/orders/<no>` and the emails):** "Ongkir kurir" with the courier cost struck through (muted), a highlighted "Subsidi ongkir Ammari -Rp20.000" row (brand colour, medium weight, 2 px brand left border, white on surface backgrounds or surface on white), then what the buyer pays: "Ongkir Rp15.000", or "Gratis ongkir Rp0" when the subsidy covers it all. Without a quote (manual orders) only "Ongkir". No courier radio rows, no ETA. Failure states: "Ongkir belum bisa dihitung. Coba lagi sebentar lagi." with a retry button, or "Pengiriman ke alamat ini belum tersedia lewat website. Hubungi kami lewat WhatsApp." with the WhatsApp link; "Bayar sekarang" then refuses.
- Section 4: lines, voucher field, Subtotal, the ongkir rows (above; just "Ongkir -" until quoted), "Voucher -Rp20.000" (plain line, no "Hemat" badge; vouchers never apply to ongkir), Total.
- Voucher: single dropdown field (Shopee-like); best voucher auto-selected (largest discount, then soonest expiry); × clears it; guests see "MASUK UNTUK PAKAI VOUCHER" (goes to `/login?next=/checkout`, the cart merges on return) — vouchers never usable by just typing an email.
- "BAYAR SEKARANG" always enabled, colour `--color-pay` with ink text; when something is missing show one inline alert listing what to fix. Under it: "Metode pembayaran dipilih di langkah berikutnya: QRIS, virtual account, atau e-wallet." Never the gateway name, never cards.

After submit the buyer goes to the payment page, then returns to `/checkout/finish?order=<orderNo>` with one of three states: "Pembayaran berhasil", "Menunggu pembayaran" (with "Lanjutkan pembayaran", the outlined "Ganti metode pembayaran" under it, and the deadline in WIB), "Pembayaran gagal atau kedaluwarsa" (with "Pesan lagi" refilling the cart). The finish page shows success only from our own database / a server-side status check, never from the redirect alone. For a guest it also offers "Masuk untuk melihat semua pesanan" (email OTP, contact email prefilled); it never logs in by itself.

Order access:
- "Pesanan saya": `/account` list, `/orders` full list, `/orders/[orderNo]` detail (lines, totals, address, status timeline, "Lanjutkan pembayaran" while pending, "Pesan lagi" when cancelled) with a "Lacak pengiriman" block: courier and resi first, then the tracking timeline with the latest status on top once courier tracking is live. Customer status labels: "Menunggu pembayaran", "Diproses", "Dikirim", "Selesai", "Dibatalkan", "Dikembalikan". An unknown or unauthorized order shows the same not-found page.
- Guest order emails carry two separate links: "Lihat pesanan" (view-only, that one order, 120 days) and "Masuk ke akun" (one-time login link, 24 hours). Opening "Masuk ke akun" lands on `/login/link`, which only asks "Masuk sebagai a***@gmail.com" with a "Masuk" button; the login happens on that button's POST, never on opening the link. An invalid, used or expired link shows "Link sudah tidak berlaku" with an OTP login link.
- Every list page is checked at 390 px and 1280 px.

## 8. States and accessibility

- Every page: loading skeletons in `--color-image-bg`, empty states with a primary button back to the collection, friendly Indonesian error messages.
- Real `<button>`/`<a>`/`<label>`; visible focus ring (2 px ink outline, 2 px offset); `alt` from CMS alt text (required in admin).
- Text contrast ≥ 4.5:1 (≥ 3:1 for ≥ 24 px).
- Must work and be checked at 390 px and 1280 px (Playwright screenshots), Chromium + WebKit; real iPhone Safari check by the owner.

## 9. Wordmark (temporary) + logo mark

The Alta font is not licensed yet. Until the owner buys a licence: render "AMMARI" as text in Cormorant Garamond 700, letter-spacing 0.34em, colour `--color-brand`, inside a component (`<Wordmark />`) so it can later be swapped for an SVG logo without touching pages. Do NOT add any Alta font file to the repo.

The real Ammari logo mark (not a placeholder) renders immediately to the left of the text, vertically centred, 8 px gap (`gap-2`) — `<Wordmark />` takes a `tone` prop (`"primary" | "white"`) selecting which generated PNG to show, defaulting to match `size` the same way the text colour already does: `size="header"` → `tone="primary"` (`/logos/ammari-primary.png`, displayed 24 px tall), `size="footer"` → `tone="white"` (`/logos/ammari-white.png`, displayed 28 px tall). Both are `next/image` with explicit intrinsic `width`/`height` (94×112, the generated files' own real pixel size — not a 1:1 square) and a `style={{ height, width: "auto" }}` override for the displayed size, so there's no layout shift and no distortion; `alt=""` since the logo is decorative next to the text, the surrounding `<Link>` already carries the accessible name ("Ammari — beranda").

The two served files are GENERATED, not copied verbatim, by `packages/ui/assets/copy-brand-logos.mjs` (`node packages/ui/assets/copy-brand-logos.mjs` from the repo root — re-run after replacing the source art):
- Source: `packages/ui/assets/logo-ammari-primary.png` only (1254×1254, true alpha cutout). `logo-ammari-white.png` in that same directory is kept only as a reference source file — it is NEVER used to produce a served file (see below).
- The script trims the source's transparent padding, resizes to 112 px tall (4x the largest displayed size, 28 px, for crisp 2x/3x-DPI phone screens), and writes an optimized PNG — `ammari-primary.png`, currently ~94×112 px, ~4.7 KB.
- `ammari-white.png` is DERIVED from the trimmed/resized primary's own alpha channel (every opaque pixel repainted pure `#FFFFFF`, alpha untouched) rather than from the source `logo-ammari-white.png` file, which is not a clean cutout — every pixel across its canvas carries a translucent white alpha wash (roughly 20–25%) instead of true `alpha=0` outside the mark, which showed as a faint whitish box behind the mark against the footer's `--color-brand` background before this fix. Currently ~94×112 px, ~3.2 KB. This recolour technique is only valid because the primary mark is a single flat colour (verified by sampling: every fully-opaque pixel falls within R 90–106/G 73–88/B 72–86, consistent with anti-aliasing noise around one colour) — re-verify that by hand before reusing the technique if the source art ever becomes multi-colour.
- Both generated files are written to both apps' `public/logos/` (not committed from a manual edit) — never hand-edit them, always regenerate via the script.

Checked at 390 px: menu button, logo+wordmark, and account icon keep a comfortable ~50 px gap on each side at the current sizes — no collision, no mobile-only size reduction needed. Checked at 1280 px: the footer's white mark has no whitish-box artifact.

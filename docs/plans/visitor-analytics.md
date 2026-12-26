# Plan: Visitor analytics (Pengunjung)

Status (2026-12-22): **Approved.** Owner answers to the open questions are recorded in §12 and
written into the sections below. **S1 to S5 built and committed; S6 (docs, `scheduleOrderAttribution`
unit test) built**, not yet committed. **Collection went live in prod on 2026-12-23 at 06:25 WIB**
(`ANALYTICS_ENABLED=true`); see the go-live record after the S6 notes.

Owner decisions: first-party only (no GA, no third-party script or service), and the dashboard
shows visitors and page views, traffic sources, the sales funnel, and device and city.

S1 notes (where the build differs from or adds to the text below):
- Migration `0083_visitor_analytics.sql` creates the nine tables of §5.1 plus `analytics.view`,
  granted to super_admin and owner. The `analytics_order_attribution` table got a surrogate
  `id bigint identity` PK with `order_id` UNIQUE, because the shared retention `deleteBatch`
  deletes by `table.id`.
- CHECKs in the DB enforce the ingest's contract:
  - `visitor_key` is exactly 16 bytes and the salt exactly 32.
  - Enums for event, source, device and browser come from TS constants in
    `packages/db/src/schema/analytics.ts`.
  - `product_id` is present if and only if the event is `view_item`/`add_to_cart`.
  - `path` starts with `/` and is at most 200 characters.
  - `country` is null or `^[A-Z]{2}$`. Region and city are null or 1–80 characters, so an empty
    header can never be stored as `''`.
  - UTM values are 1–100 characters, and `funnel_purchase <= sessions`.
  - Rollup tables use `''` for "no campaign" or an unknown location, because they are part of the PK.
- Both FKs (`analytics_daily_products.product_id`, `analytics_order_attribution.order_id`) are
  ON DELETE CASCADE, so a product or order delete by the previous release never fails on an analytics
  row.
- `analytics_events.product_id` has no FK, as planned.
- Admin: `analytics.view` has the label "Lihat statistik pengunjung situs (tanpa data pribadi)" in a
  new permission area "Pengunjung" (`apps/admin/src/lib/staff/permission-labels.ts`). It is not marked
  sensitive.
- Retention: `analytics_events` (by `occurred_at`) and `analytics_order_attribution` (by
  `placed_at`) are in `RETENTION_RULES` at 90 days.
- Backups: `deploy-prod/backup/pg-backup.sh` runs `pg_dump ... --exclude-table-data=analytics_salts`.
  The owner installs it on the VPS, since the script is outside the routine rsync.
- `docs/SPEC.md` (§9 permission list, tables, retention) is still S6, as planned.

S2 notes (where the build differs from or adds to the text below):
- Code is in `apps/web/src/lib/analytics/`:
  - pure, client-safe modules: `source.ts`, `user-agent.ts`, `bots.ts`, `payload.ts`, `paths.ts`,
    `geo.ts`, `rate-limit.ts`, `log-throttle.ts`;
  - server modules: `visitor-key.ts`, `salt.ts`, `ingest.ts`.

  The route `app/api/a/route.ts` only wires `after()` and the process-wide state. `handleBeacon`
  takes a `schedule` callback, so tests run the post-response insert themselves (`after()` throws
  outside a request).
- Check order in `handleBeacon`: off → Content-Length (413) → GPC/DNT/prefetch → Origin → bot →
  client IP → capped body read (413; a failed stream gives 400) → schema (400) → salt (503 if it cannot
  load) → global, per-address and per-visitor limits (429) → in-flight cap (503) → 204 + insert.
  - The "Host" check is the Origin check: `Origin` (else the `Referer` origin) must be the site
    origin from `BETTER_AUTH_URL`, apex or `www`. A missing or `null` origin is dropped.
  - Without `CF-Connecting-IP`, a production deploy drops the event and logs once; locally the IP
    counts as 127.0.0.1.
- On/off: `ANALYTICS_ENABLED=true` is required everywhere, and a `DEPLOY_ENV` typo turns it off
  (`readDeployEnv`, now exported as `@ammari/commerce/deploy-env`). Dev can opt in with the flag, as
  §3.2 intends, because it has its own database.
- Source: `utm_source` values that name the link page (`linkinbio`, `link_in_bio`, `bio`,
  `linktree`) are ignored. Links with the old `/links` `utm_source=linkinbio` are already out in bios,
  and with this rule they still show their real source. `android-app://<package>` referrers map to
  their app (Instagram, Facebook, TikTok, WhatsApp, Google, Shopee).
- Payload: a referrer string is at most 2048 characters, and only its host is kept (http, https and
  android-app only). UTM values are at most 100 raw characters with no control characters, then
  trimmed and lowercased; an empty value is absent. A product id is any-version uuid, lowercased.
  Paths are refused as described in §3.2.
- Bots: an in-house regex, deliberately not a bare `/bot/` (the "CUBOT" phone brand). WhatsApp's link
  previewer (`WhatsApp/...`) counts as a bot.
- Geo: a UTF-8 city name that arrives as Latin-1 header bytes is re-decoded. After 100 production
  events with no `cf-ipcountry` and none with it, the route logs one warning.
- Limits (`route.ts`), all keyed on HMACs so no raw address sits in memory:
  - per process 50/s, burst 200 (the ceiling a many-address flood can push into the shared
    five-connection pool);
  - per address bucket 300/min, burst 100 (rotating User-Agents cannot bypass the visitor limit);
  - per visitor key 60/min, burst 20;
  - at most 100 inserts waiting after their response, after which events get 503 with a logged
    warning.

  The per-address and per-visitor maps are LRU-bounded at 50,000 keys.
- **Stored path = route allowlist** (`paths.ts`, from the security review): known public route
  shapes are stored as is; `/products/<slug>` only with admin's slug format. `/claim/<token>` and
  `/orders/<orderNo>` are stored as their pattern. Anything else is stored as `/(lainnya)`: encoded or
  doubled variants (`/%63laim/<token>`), new routes, and made-up URLs. `paths.test.ts` fails when a new
  `app/**/page.tsx` route is missing from the list. Random product ids and free-text campaigns stay
  bounded at rollup time (S4: inner join on products, top campaigns per day).
- Salt store: a failed load fails fast for 5 s before retrying. A day older than the newest salted day
  is refused, so a backwards clock never recreates a deleted salt.
- Logs (silent-failure review): conditions that drop every event are logged at most hourly per kind,
  for as long as they last, with a held-back count, instead of once per process:
  - `ANALYTICS_ENABLED=true` with a bad `DEPLOY_ENV`;
  - a malformed `BETTER_AUTH_URL`;
  - a missing `CF-Connecting-IP` in production;
  - salt or insert failures, the latter per Postgres code.

  The geo warning re-arms: it fires after 100 production events in a row without `cf-ipcountry`. A
  failed body stream gets 400, not 500. Logs carry only `errorLogFields` (error name and code), never
  messages, so no row values leak.
- Measured (2026-12-22, local `next build` + `next start`, scratch DB, final code):
  - paced at 45 events/s (under the global limit), 2,000 requests: **p95 4.8 ms** (p50 3.0, p99 5.9),
    all 204;
  - a flat-out flood at 20 concurrent, 3,000 requests: p95 8.5 ms. 144 were accepted, 2,767 got 429
    and 89 got 503 (in-flight cap), with one throttled log line.

  Every accepted event was inserted (2,244 rows). The budget is 50 ms. A first run before the review
  fixes, which had no global limit, measured p95 10.8 ms at 20 concurrent with all 3,000 accepted.
- Collection must not start before S4's hourly cron exists: until then yesterday's salt is deleted
  only by the first request of the next day (security review).

S4 notes (where the build differs from or adds to the text below):
- No migration. Attribution lives in `apps/web/src/lib/analytics/`:
  - `attribution.ts`: `recordOrderAttribution(deps, orderId, { headers, at })`, with a result of
    `recorded`, `off`, `opted_out`, `bot`, `no_address`, `salt_failed` or `failed`. It reuses the
    ingest's `optedOut` (now exported) and bot check, the same visitor-key derivation, and the same salt
    store.
  - `attribute-order.ts`: `scheduleOrderAttribution(orderId)`, called by `placeOrderAction` right after
    `placeOrder` succeeds. It copies the request headers and the placing time before the response,
    schedules the insert in `after()`, and never throws (a failure only logs), so it cannot fail or
    delay the order.
- The salt day is the Jakarta day of the placing instant (`at`), not of when the task runs. If that
  day's salt is already gone the attribution is skipped, never keyed under another day's salt.
- The insert reads `day` and `placed_at` from the order row itself (`orders.created_at`), so they always
  agree with the order. `ON CONFLICT (order_id) DO NOTHING` keeps the first row on a repeat submit.
- Skipped (no row) for analytics off, a bad `DEPLOY_ENV`, GPC/DNT/prefetch, a bot UA or a verified-bot
  header, and, in production only, a missing `CF-Connecting-IP`. Logs are hourly-throttled per kind and
  carry only `errorLogFields`.
- Rollup: `packages/commerce/src/analytics/rollup.ts`.
  - `rollupDay(db, day)` rebuilds one Jakarta day in one transaction: delete that day's `analytics_daily*`
    rows, then one `INSERT ... SELECT` with data-modifying CTEs, so a re-run replaces and never adds.
  - `runAnalyticsRollup` runs today minus 3 days through yesterday (a payment can land a day later), then
    deletes salts of finished days as the backstop to the ingest. Today is never rolled up. A failing day
    is logged and reported while the others still run.
  - Days in the future, malformed, or older than 88 days throw `RollupDayError` (raw events go at 90).
  - Bounds: top 500 pages (rest summed as `/(lainnya)`), top 50 campaigns a day (rest `(lainnya)`),
    products by inner join.
  - A purchase is a paid-like order (`paid`, `refunded`, `partially_refunded`, `chargeback`, with
    `paid_at`) placed that day. It joins the visitor's latest session that began before the order. An
    order with no such session still counts in the day's purchases and revenue but in no source row and
    not in `funnel_purchase`.
- Route: `POST /api/internal/analytics/rollup` (`apps/web/src/app/api/internal/analytics/rollup/route.ts`),
  bearer-authorized like the other cron routes, under the shared advisory lock (`CRON_JOBS` gained
  `analyticsRollup`). 200 with the days done, 200 `{skipped:"running"}` if another cron job holds the
  lock, 500 when any day failed. It is not behind `ANALYTICS_ENABLED`: with collection off it writes empty
  days.
- `deploy/cron/cron.sh` and `deploy-prod/cron/cron.sh`: one call an hour (first about 30 s after start,
  240 s max time). A failed or skipped call retries on the next 5-minute tick, and 3 failures in a row log
  an `ALERT` line on every further one.
- Tests: `attribution.test.ts` (DB: the same key as the beacon, the placing Jakarta day, repeat call,
  every skip reason), `rollup.test.ts` (DB: idempotent re-run, 30-minute sessions, midnight split, source
  from the first page view, link-in-bio flag, purchase on the placing day, the 88-day guard),
  `route.test.ts` (auth, skipped, failed) and, added in S6, `attribute-order.test.ts` (the scheduling
  wrapper: runs in `after()` not inline, copies the headers and time, never throws).

S5 notes (where the build differs from or adds to the text below):
- Page `apps/admin/src/app/(shell)/visitors/`, loaders and pure helpers in `apps/admin/src/lib/visitors/`
  (`range.ts`, `metrics.ts`, `queries.ts`, `access.ts`). `analytics.view` is checked in the page and again
  in `loadVisitorReport`. Nav item "Pengunjung" is in group "Pertumbuhan".
- **Today is the rollup's own SQL, run live and rolled back.** `packages/commerce` got
  `previewRollupDay(db, day, read)`: it runs `rebuildDay` (the body `rollupDay` always had) in a
  transaction, lets `read` select the rebuilt rows through that transaction, then throws to roll back.
  Nothing is persisted, and "Hari ini" can never disagree with what the hourly rollup stores.
- Ranges: `today` / `7d` (default, bare `/visitors`) / `30d` / `custom`. The comparison period is the same
  number of days right before. A chart over fewer than 7 days is drawn with the days before it as context.
- Conversion delta compares the rates (bps), not the counts. A step with an empty previous step shows "-".
- Rows are aggregated in SQL (pages top 200, products top 100, cities top 300 per query), then the page
  shows top 10 and sums the rest of the cities as "Lainnya". Sources expand to their campaigns with a native
  `<details>` (no client JS).
- The opt-out buttons use `MAIN_SITE_URL` (so dev points at the dev site, prod at ammari.id).
- e2e `visitors.spec.ts`: seeded rollups for yesterday and the day before (global-setup), empty custom range
  and "Hari ini", both layouts, plus a role without `analytics.view`.

S6 notes (docs only, plus one unit test):
- Cloudflare: a "Visitor analytics: location headers" section in `deploy-prod/cloudflare/README.md` and
  `deploy/cloudflare/README.md`. Settings now enabled: "Add visitor location headers" is **ON for both
  `ammari.my.id` (dev) and `ammari.id` (prod)**. The verified-bot rule (`x-ammari-verified-bot`) is **not
  set**, so bots are filtered by the UA list alone; §3.4 item 2 stays optional.
- `docs/SPEC.md`: new §5.5 (tables, privacy design, retention, rollup), `analytics.view` in the §9
  permission list and role notes.
- `ANALYTICS_ENABLED` documented in `deploy/env/web.env.example` (`false`; dev may opt in) and
  `deploy-prod/env/web.env.example` (`true`, live).
- The staff opt-out is documented in SPEC §5.5: `?ammari_optout=1` sets the device flag, `=0` clears it,
  and the parameter is removed from the URL.
- S4 leftovers closed: the S4 notes above, and `attribute-order.test.ts` for `scheduleOrderAttribution`.

Go-live record:
- **2026-12-23 06:25 WIB: collection went live in prod** (`ANALYTICS_ENABLED=true`), after S4's hourly
  cron was deployed (§10). Admin's Pengunjung page shows data from that time on.
- **`pg-backup.sh` with the `analytics_salts` data exclusion is installed on the prod VPS** (owner
  answer 9). The script lives outside the routine rsync, so a later change to it must be installed by hand
  again.

## 1. Scope and non-goals

In scope:
- a beacon in `apps/web` and an ingest route;
- raw event storage (90 days) and daily rollups (kept indefinitely);
- purchase attribution from paid web orders;
- an admin "Pengunjung" page and a staff-device opt-out button;
- the `/links` UTM change and a privacy policy paragraph.

Not in scope:
- cross-day visitor identity (ruled out by the privacy design);
- heatmaps, session replay, scroll depth, A/B tests;
- marketplace (Shopee/TikTok) traffic, a real-time view, exports.

## 2. Privacy model

- **No cookies, no ID in localStorage or sessionStorage, and no IP stored.** The only thing written
  to a browser is the staff opt-out boolean (§3.1). It holds no ID and exists only on staff devices.
- **Visitor key** = `HMAC-SHA256(salt_today, ip_bucket ‖ "\n" ‖ user_agent)`, cut to 16 bytes.
  `ip_bucket` is `rateLimitBucketForIp` (`apps/web/src/lib/cart/ip-bucket.ts`): IPv4 as is, IPv6 as
  its /64.
- **Salt**: 32 random bytes per Jakarta day in `analytics_salts`.
  - The ingest creates today's row with `INSERT ... ON CONFLICT DO NOTHING`, then `SELECT`, so both
    prod slots during a flip get the same salt. The same statement deletes every row with
    `day < today`. The hourly cron repeats the delete as a backstop.
  - The salt is cached in process memory per day.
- **Backups** leave out the salt table's data (`--exclude-table-data=analytics_salts`, built in S1).
  A restore starts with no salt, and the ingest makes a new one.
- **Session** = the same visitor key with no event for 30 minutes. Sessions are derived at query and
  rollup time with `lag(occurred_at)`, never at ingest. A session crossing Jakarta midnight becomes two.
- **Opt-out signals**: the beacon does nothing on `navigator.globalPrivacyControl === true` or
  `navigator.doNotTrack === "1"`. The route also drops `Sec-GPC: 1` / `DNT: 1`.
- **Unique visitors over a range** = the sum of daily uniques. The UI says so: "Pengunjung unik
  dihitung per hari".
- **Attribution** (the visitor key of a checkout) lives in `analytics_order_attribution`. It is
  deleted after 90 days, and `orders` gets no new column.

### Privacy policy paragraph (paste into admin → Konten → Kebijakan Privasi, before S4 goes live)

> **Statistik pengunjung.** Untuk memahami halaman dan produk mana yang diminati, situs ammari.id
> mencatat statistik kunjungan secara mandiri, tanpa layanan pihak ketiga seperti Google
> Analytics. Kami **tidak** memakai cookie atau kode pengenal yang disimpan di perangkatmu untuk ini, dan
> **tidak** menyimpan alamat IP. Yang kami catat: halaman yang dibuka, produk yang dilihat atau
> dimasukkan ke keranjang, situs asal kunjungan (misalnya Instagram atau Google), jenis perangkat
> dan browser, serta perkiraan kota dan negara dari jaringanmu. Untuk menghitung jumlah pengunjung,
> kami membuat kode acak dari alamat IP dan jenis browser yang dicampur dengan kunci rahasia yang
> diganti dan dihapus setiap hari. Jadi kunjunganmu tidak dapat dihubungkan dari satu hari ke hari
> berikutnya, dan kode itu tidak dapat dikembalikan menjadi alamat IP. Jika kamu berbelanja, kode
> tersebut dikaitkan sementara dengan pesananmu agar kami tahu dari mana pembeli datang. Data
> kunjungan rinci dihapus setelah 90 hari. Setelah itu yang tersisa hanya angka ringkasan harian
> yang tidak terkait dengan siapa pun. Jika browsermu mengirim sinyal *Global Privacy Control* atau
> *Do Not Track*, kunjunganmu tidak dicatat sama sekali. Agar kunjungan tim kami sendiri tidak ikut
> terhitung, perangkat staf Ammari menyimpan satu tanda "jangan dihitung" di browser. Tanda itu
> hanya berisi ya/tidak dan tidak berisi kode pengenal apa pun.

## 3. Collection

### 3.1 Beacon (`apps/web/src/components/analytics/beacon.tsx` + `lib/analytics/track.ts`)

- It is a client component in the root layout that renders `null`. It never calls `useSearchParams`
  and reads `window.location.search` inside the effect instead. Read the installed Next.js docs
  first.
- It fires on mount and on every `usePathname()` change, after paint, via `requestIdleCallback`
  with a `setTimeout` fallback. Delivery is `navigator.sendBeacon(url, Blob(json, text/plain))`, with
  a fallback to `fetch(..., { keepalive: true, credentials: "omit" })`.
- `track(event, productId?)` covers the other events:
  - `view_item`: the PDP client island.
  - `add_to_cart`: after `addToCartAction`/`buyNowAction` report success.
  - `begin_checkout`: when `/checkout` mounts with a non-empty cart.

  Cart and checkout are live in production (`STOREFRONT_CART_ENABLED` on), so all four steps have
  data from day one.
- Payload: `{ e: "pv"|"vi"|"atc"|"bc", p: pathname, r?: referrer, q?: utm subset, i?: productId }`.
  `r` is sent only on the first hit of a page load and only when the referrer is **not our own
  site**. A referrer on our own site, `/links` included, is internal navigation and is never sent.
  The query is stripped down to `utm_source`, `utm_medium`, `utm_campaign`, so voucher and order
  tokens never leave the page.
- Client-side skips: GPC/DNT, `navigator.webdriver`, `/preview*`, `/api*`, and the **staff opt-out
  flag** (owner answer 3):
  - `localStorage["ammari_analytics_optout"] === "1"` is a boolean with no ID.
  - It is set when the page is opened as `ammari.id/?ammari_optout=1`. The beacon sets the flag and
    removes the parameter with `history.replaceState`.
  - `?ammari_optout=0` clears it.
  - The admin button "Jangan hitung perangkat ini di statistik" (S5) opens that URL in a new tab.
- On/off comes from the server: the root layout reads runtime `ANALYTICS_ENABLED` + `DEPLOY_ENV`,
  the same pattern as `isIndexableDeployment`, and does not render the component when off.
- `/links` buttons (owner answer 5, S3): today `LINK_PAGE_UTM` in
  `packages/db/src/storefront/link-page.ts` is `{ utm_source: "linkinbio", utm_medium: "social" }`,
  and `resolveLinkPageHref` overwrites any `utm_source` on the link. S3 changes it to append
  `utm_medium=linkinbio` only. A `utm_source`/`utm_campaign` that the owner typed into a button's URL
  is kept unchanged. `packages/db/test/link-page.test.ts` is updated to match.
  - Because `r` is never sent for an internal referrer, a click from `/links` keeps the session's
    source either way.
- Budget: < 2 KB gzipped, enforced by a bundle-size test in S3.

### 3.2 Ingest route: `POST /api/a`

The checks run in order:
1. **Gate**: return 204 and write nothing unless `ANALYTICS_ENABLED=true`, and in production only
   when `DEPLOY_ENV=production` (dev has its own database). The Host must be the site host.
2. **Size**: refuse a `content-length` over 1024 with 413, and read the body with a hard 1 KB cap.
3. **Signals**: drop `Sec-GPC`/`DNT`, `Sec-Purpose`/`Purpose: prefetch` and `Next-Router-Prefetch`.
   Drop when the `Origin`/`Referer` is not our own origin.
4. **Bot**: drop an empty UA, a UA on the in-house bot list (`lib/analytics/bots.ts`), or
   `x-ammari-verified-bot: true` (§3.4; it may be missing, and the UA list then works alone).
5. **Staff**: the opt-out flag is enforced on the device; the server has nothing to check.
6. **Validate** with zod:
   - the event enum;
   - `p`: a pathname of at most 200 characters, excluding `/api`, `/preview` and `/_next`;
   - `i`: a uuid, required for `vi`/`atc`;
   - `r`: a URL, of which only the host is kept, and own hosts are dropped;
   - UTM values: at most 100 characters, trimmed and lowercased.

   Unknown keys get 400.
7. **Rate limit**: an in-memory token bucket per visitor key (60/min, burst 20). It never writes to
   the DB.
8. **Derive and respond**: return 204 at once, and insert in `after()` from `next/server`.

p95 < 50 ms: the response does no DB I/O except the salt, which is cached per day.

### 3.3 Dimensions (pure, unit-tested, in `apps/web/src/lib/analytics/`)

- **Source** (owner answer 5) is a **session** attribute taken from the session's **first page
  view** only. Later events in the session never change it. The rules for
  `classifySource({ utmSource, referrerHost, ua })` apply in order:
  1. `utm_source` through an alias map (`ig` → instagram, `fb` → facebook, `wa` → whatsapp,
     `tt` → tiktok, `google`, `shopee`, ...). An unknown value counts as `other`, and the raw value
     is kept.
  2. An external referrer host:
     - `google.*`;
     - `instagram.com`, `l.instagram.com`;
     - `tiktok.com`;
     - `facebook.com`, `l.facebook.com`, `lm.facebook.com`, `m.facebook.com`, `fb.com`;
     - `wa.me`, `whatsapp.com`, `l.wl.co`;
     - `shopee.*`;
     - any other host counts as `other`.
  3. In-app browser UA markers: `Instagram` → instagram; `musical_ly`, `BytedanceWebview` or
     `TikTok` → tiktok; `FBAN` or `FBAV` → facebook. WhatsApp has no marker.
  4. Otherwise the source is `direct`.

  Indonesian labels: Google, Instagram, TikTok, Facebook, WhatsApp, Shopee, Langsung, Lainnya.
- **Via link in bio** is a separate session flag, not a source. It is true when the session's first
  page view has path `/links` or `utm_medium=linkinbio`.
  - A visit landing on `/links` from Instagram is source Instagram with the flag set, shown as
    "Instagram (lewat link in bio)".
  - Clicking a `/links` button keeps the session's source, because an internal referrer is never sent.
- `utm_campaign` comes from the session's first page view.
- **UA**: `parseUserAgent(ua)` returns `device` (mobile/tablet/desktop) and `browser`
  (chrome/safari/samsung/firefox/edge/instagram/facebook/tiktok/other). It also reads
  `Sec-CH-UA-Mobile`. The raw UA is never stored.
- **Geo**: `cf-ipcountry` (ISO-2; `XX`/`T1` count as unknown), `cf-region`, `cf-ipcity`, each trimmed
  and capped at 80 characters. Empty or missing becomes `NULL` (the DB refuses `''`), shown as
  "Tidak diketahui".

### 3.4 Cloudflare (owner enables after S4; the code must work without it)

1. **Rules → Settings → Managed Transforms → "Add visitor location headers"**: ON. `cf-ipcountry`
   also needs **Network → IP Geolocation**, which is usually on already.
2. Optional: a Request Header Transform Rule on path `/api/a` that sets `x-ammari-verified-bot` to
   `to_string(cf.client.bot)`, if the zone's plan allows that field.
3. Caddy forwards headers unchanged and answers 404 only for `/api/internal/*`.

Without these, city, region and country are null ("Tidak diketahui") and bots are filtered by the
UA list alone. After the first 100 prod hits with no `cf-ipcountry`, the route logs one warning.
Documented in `deploy-prod/cloudflare/README.md` in S6.

## 4. Purchase attribution

- `placeOrderAction` (`apps/web/src/lib/checkout/actions.ts`): after `placeOrder` succeeds, the server
  computes the visitor key from the same request. No client value is trusted. It inserts
  `analytics_order_attribution` in `after()`, outside the order transaction, with
  `ON CONFLICT (order_id) DO NOTHING`. It is skipped on GPC/DNT, a bot, or analytics off. A failure
  only logs.
- **Purchase** = an attributed order with `paid_at` set and a payment status that is still paid-like.
  Status is set only by the webhook/poll path (`apply-status.ts`). It counts on the **day the order
  was placed** (owner answer 7), joined to the session in which it was placed. Because a payment can
  arrive a day later, the rollup recomputes the last 3 days.
- Revenue uses `orders.total_amount`. Attribution rows are deleted at 90 days.

## 5. Storage (migration `0083_visitor_analytics.sql`, expand-only; built in S1)

### 5.1 Tables

| Table | Columns | Keys / indexes |
| --- | --- | --- |
| `analytics_salts` | `day`, `salt bytea(32)`, `created_at` | PK `day` |
| `analytics_events` | `id bigint identity`, `occurred_at`, `day`, `visitor_key bytea(16)`, `event_type`, `path`, `product_id` (no FK), `referrer_host`, `utm_source/medium/campaign`, `source`, `device`, `browser`, `country`, `region`, `city` | PK `id`; `(day, visitor_key, occurred_at)`; BRIN `(occurred_at)` |
| `analytics_order_attribution` | `id bigint identity`, `order_id` (UNIQUE, FK orders CASCADE), `visitor_key`, `day`, `placed_at` | `(day)`, `(placed_at)` |
| `analytics_daily` | `day`, `visitors`, `sessions`, `page_views`, `funnel_view_item`, `funnel_add_to_cart`, `funnel_begin_checkout`, `funnel_purchase`, `purchases`, `purchase_revenue bigint`, `computed_at` | PK `day` |
| `analytics_daily_pages` | `day`, `path` (top 500 plus `(lainnya)`), `page_views`, `visitors` | PK `(day, path)` |
| `analytics_daily_products` | `day`, `product_id` (FK products CASCADE), `views`, `add_to_carts`, `purchases` (pieces) | PK `(day, product_id)` |
| `analytics_daily_sources` | `day`, `source`, `via_link_in_bio`, `campaign` (`''` = none), `sessions`, `visitors`, `purchases`, `revenue` | PK `(day, source, via_link_in_bio, campaign)` |
| `analytics_daily_devices` | `day`, `device`, `browser`, `sessions` | PK `(day, device, browser)` |
| `analytics_daily_locations` | `day`, `country`, `region`, `city` (`''` = unknown), `sessions` | PK `(day, country, region, city)` |

### 5.2 Migration rules

- Expand-only: new tables plus the permission row, granted to super_admin and owner with the 0012/0057
  pattern.
- The previous admin release never reads these tables. Its permission matrix comes from its own
  `PERMISSIONS`, and an unknown DB key only falls back to a raw label (`permissionLabel`).
- **Grants**: the default privileges set by `setupAppRole` give `ammari_app` DML on the new tables
  and their identity sequences. The test does the real ordering (app role set up at 0082, then 0083
  applied). Nothing goes in `PROTECTED_TABLES`.

### 5.3 Rollup (S4; `packages/commerce/src/analytics/rollup.ts`)

- `rollupDay(db, day)` is one transaction: delete that day's rollup rows, rebuild them with
  `INSERT ... SELECT` (sessions via `lag()`, the source and link-in-bio flag from each session's first
  page view), and stamp `computed_at`.
  - It is idempotent and re-runnable.
  - It refuses a day more than 88 days old, so it never wipes a rollup whose raw data is gone.
- `POST /api/internal/analytics/rollup` runs behind `authorizeCronRequest` + `withExclusiveRun`
  (new `CRON_JOBS` entry `analyticsRollup`). It covers today−3 to yesterday and deletes old salts.
- `deploy*/cron/cron.sh` (kept byte-identical in dev and prod) adds an hourly call, retried on the next
  tick, with an ALERT after 3 failures in a row.
- **Retention** (built in S1): `analytics_events` and `analytics_order_attribution` at 90 days in
  `RETENTION_RULES`.

## 6. Admin: "Pengunjung" (`/visitors`)

- Permission `analytics.view`, granted to **super_admin and owner only** (owner answer 2). No
  predefined role gets it. It is checked on the server in the page and every loader. The nav item
  goes in `apps/admin/src/lib/nav/config.ts` and is filtered by permission.
- `?range=today|7d|30d|custom&from=&to=` (custom ≤ 366 days; invalid falls back to 7 days). "7 hari"
  includes today.
- Days before today come from the rollups, and today comes from a live query on `analytics_events`.
- Sections (Indonesian copy; `CardList` at 390px, `TableContainer` at ≥ md):
  - KPIs:
    - **Pengunjung unik** ("dihitung per hari").
    - **Sesi**.
    - **Halaman dilihat**.
    - **Tingkat konversi** = sessions with a paid purchase ÷ all sessions (owner answer 4), in
      integer basis points, shown to 1 decimal.

    Each KPI has a delta against the previous period.
  - Daily line chart (pengunjung, halaman dilihat), a new `components/charts/daily-line.tsx`.
  - **Corong penjualan**: Lihat produk → Keranjang → Checkout → Bayar, with step % and overall %.
  - Tables:
    - **Halaman teratas**.
    - **Produk teratas** (dilihat → keranjang → bayar).
    - **Sumber pengunjung**: sesi, pembelian, omzet, konversi. A row with link-in-bio sessions shows
      as e.g. "Instagram (lewat link in bio)". Each row expands to show campaigns.
    - **Perangkat**.
    - **Kota**.
  - The **"Jangan hitung perangkat ini di statistik"** button (and "Hitung lagi") opens
    `ammari.id/?ammari_optout=1|0` in a new tab (§3.1).

## 7. Exclusions

| Excluded | How |
| --- | --- |
| Bots | UA list, `navigator.webdriver`, optional CF verified-bot header, JS-only beacon |
| Prefetch | Fires only on real route changes; the route drops prefetch headers |
| `/api`, `/preview`, `/_next` | Client skip + server validation |
| Staff devices | localStorage boolean opt-out (owner answer 3) |
| Dev/e2e | Separate databases; route off unless enabled |
| GPC/DNT | Client and server |
| Arbitrary data | 1 KB cap, strict schema, allowlisted query params |

## 8. Performance budget

- Storefront: no render-time work and no DB query. Lighthouse (mobile) on `/` and a PDP before and
  after S3; an LCP regression over 50 ms or any CLS blocks the change.
- Ingest: p95 < 50 ms (autocannon against a local prod build, S2).
- Admin page: < 300 ms server time for 30 days.

## 9. Testing

- **Unit (TDD)**: `classifySource` (rule order, first-page-view-only semantics, in-app UAs, utm
  aliases), the link-in-bio flag (`/links` landing, `utm_medium=linkinbio`, an internal referrer
  ignored), `parseUserAgent` fixtures, the bot list, the payload schema, query stripping, the visitor
  key, the token bucket, the range parser, conversion bps.
- **DB/integration**:
  - **Built in S1**: `migration-0083.test.ts` (expand-only snapshot of every pre-existing column and
    constraint, permission, idempotency, app-role grants via default privileges, CHECKs, cascading
    FKs) and the retention test for both tables.
  - **In S4**: rollup (idempotent re-run, 30-minute sessions, midnight split, source from the first
    page view, link-in-bio flag, purchase on the placing day, the 88-day guard, the lock).
- **Route tests (S2)**: 204 with no insert for GPC/DNT/bot/prefetch/disabled/foreign origin, 413, 400,
  the rate limit.
- **e2e**:
  - web: four events written; utm kept and voucher stripped; GPC and the opt-out flag write nothing;
    no third-party hosts; a `/links` click keeps the source.
  - admin: owner at 390px and 1280px; a role without `analytics.view` is refused.

## 10. Sessions

Each session ends with `/code-review` and stops for the owner to commit.

| # | Scope | Reviewers | Model |
| --- | --- | --- | --- |
| **S1** ✅ | Migration 0083 + schema, permission + admin label, migration test, retention rules + test, backup exclusion | database, typescript | Opus |
| **S2** ✅ | Pure lib (source, link-in-bio flag, UA, bots, schema, key, bucket) by TDD; `/api/a` + salt + `after()` insert; route tests; p95 | security, typescript, silent-failure-hunter | Opus |
| **S3** ✅ | Beacon + `track()`, staff opt-out flag handling, hooks in PDP/cart/checkout, `/links` `utm_medium=linkinbio`, layout gating, bundle size, Lighthouse, web e2e | react, typescript | Sonnet |
| **S4** ✅ | Purchase attribution in `placeOrderAction`; rollup + internal route + `CRON_JOBS` + `cron.sh`; rollup tests | database, silent-failure-hunter, security | Opus |
| **S5** ✅ | Admin `/visitors` + opt-out button; admin e2e at both viewports | react, typescript, database | Sonnet |
| **S6** ✅ | Docs: Cloudflare README, SPEC.md (tables, permission, retention), `ANALYTICS_ENABLED` in `web.env.example` | none | Sonnet |

Go-live (owner answer 10): paste the privacy paragraph, then set `ANALYTICS_ENABLED=true` on prod
**right after S4 deploys**. Admin's page (S5) shows the data collected from then on. Cloudflare
headers are enabled after S4 (§3.4).

## 11. Known limits and follow-ups

- Ad blockers and visitors without JS are not counted.
- A shared NAT IP with an identical UA merges into one visitor per day.
- A session that resumes after 30 minutes idle starts with an internal referrer and counts as
  "Langsung".
- WhatsApp without UTM shows as Langsung.
- Paying from another network or device loses the attribution for that order.
- **Follow-up (not planned into S1 to S6): a UTM link helper in admin** (owner answer 6). It would
  build `?utm_source=wa|ig|tiktok&utm_campaign=...` links for broadcasts, bios and ads.

## 12. Owner answers (2026-12-22)

1. Retention: raw events and attribution 90 days; rollups indefinitely.
2. "Pengunjung" is for super_admin and owner only.
3. Staff exclusion: yes, via the localStorage boolean opt-out set from the admin button "Jangan
   hitung perangkat ini di statistik". It is mentioned in the privacy paragraph.
4. Conversion rate = sessions with a paid purchase ÷ all sessions.
5. Source per session from its first page view:
   - order of rules: utm_source, then referrer host, then in-app UA markers (Instagram; TikTok:
     `musical_ly`/`BytedanceWebview`/`TikTok`; Facebook: `FBAN`/`FBAV`; WhatsApp has none), then
     Langsung;
   - it never changes later in the session;
   - "Link in bio" is a separate flag (landing on `/links` or `utm_medium=linkinbio`), not a source;
   - `/links` buttons append `utm_medium=linkinbio` only;
   - an own-site referrer is internal navigation.
6. The owner will use UTM links. The UTM link helper is a follow-up (§11).
7. A purchase counts on the day the order was placed.
8. Cloudflare location headers (and the bot rule, if the plan allows) come after S4; the code works
   without them.
9. Backups: skip `analytics_salts` data (built in S1). The owner installs the script on the VPS.
10. Collection starts right after S4 deploys.
11. `STOREFRONT_CART_ENABLED` is ON in production: the funnel's purchase step has data from day one.

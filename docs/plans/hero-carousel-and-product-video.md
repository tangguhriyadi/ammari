# Hero carousel and product video

Status: **implemented 2026-12-21 (one session); transcode timings not yet measured (§8).** Builds on `d09040b` (retina variants
for hero and feature images). Storefront rules (docs/design/storefront.md §2) apply throughout:
Indonesian copy, no gateway or shipping-origin city names, brand colours only.

Parts: **A** homepage hero carousel, **B** product page video, **C** the video upload and transcode
pipeline that A and B share, **D** a phone image for the homepage feature block (§13).

## 1. What exists today

- Hero = one row of `storefront_homepage_sections` (key `hero`), JSONB `draft_content` /
  `published_content` validated by `heroContentSchema` (apps/admin `lib/content/homepage-schemas.ts`):
  `eyebrow`, `headline`, `ctaLabel`, `ctaTarget` (`anchor` | `product`), `image` (`ContentImage`,
  optional separate mobile crop, retina `sizes`). Draft/publish is atomic across all 4 sections.
- The published Hero image also drives the site OG JPEG (`hero-og-image.ts`, reads `content.image`)
  and orphan cleanup (`content-image-diff.ts`, reads `content.image`).
- apps/web reads the JSONB defensively (`homepage-view.ts`) and renders one `<picture>` with the
  retina srcset helpers (`public-url.ts`: `buildContentImageSrcSet`, `buildCoverSizes`).
- Product photos: `product_images` (general when `fabric_color_id` is null, `sort_order` per group),
  uploaded through a server action (the bytes pass through admin, then sharp writes 400/800/1600
  WebP to the public media bucket). PDP gallery: `components/pdp/product-gallery.tsx` +
  `gallery-lightbox.tsx`; JSON-LD `ProductGroup` in `lib/seo/json-ld.ts`.
- Storage: public media bucket (`StorageClient.put/get/delete`, immutable cache headers) and a
  private bucket (`ammari-{dev,prod}-private`, write-once proofs, drivers memory / fs / S3).
- Background work: the `cron` container (curl) POSTs to `web:3000/api/internal/*` with
  `INTERNAL_CRON_SECRET`; Caddy 404s `/api/internal/*` on every public host.
- No carousel library in the repo, no video anywhere, no ffmpeg in any image.

## 2. Data model

### 2.1 Hero slides (JSONB, no new table)

`heroContentSchema` gains `slides: HeroSlide[]` (1 to 6). A slide:

| field | type | notes |
|---|---|---|
| `id` | uuid | stable React key / reorder identity |
| `isActive` | boolean | inactive slides are kept but never rendered |
| `media` | `{ kind: "image", image: ContentImage }` \| `{ kind: "video", videoId: uuid, altText }` | image = desktop + optional mobile crop (falls back to desktop); video = a `media_videos` row (§2.2), its poster is the still |
| `eyebrow` | string ≤ 60 | kept so the backfilled slide 1 loses nothing |
| `title` | string 1–120 | slide 1's is the page `<h1>`, others `<h2>`; CMS line breaks kept |
| `subtitle` | string ≤ 200 | |
| `ctaLabel` | string ≤ 40 | empty = no button |
| `ctaTarget` | `anchor` \| `product` \| `{ type: "path", path }` | `path` must be an internal path: starts with `/`, not `//`, no scheme, no backslash, ≤ 200 chars |
| `textTone` | `light` \| `dark` | light = white text (for dark media), dark = ink |
| `textPosition` | `left` \| `center` \| `right` | |

At least one slide must be active to save. Text and button are HTML over the media, never baked
into the image (the schema has no "text in image" option).

**Expand-only compatibility.** The legacy top-level fields stay in the JSON and are **mirrored from
the first active slide on every save** (`eyebrow`, `headline` = title, `ctaLabel`, `ctaTarget` with
`path` mapped to `anchor`, `image` = the slide's image or `null` for a video slide). So:

- the previous web release (rollback) still renders a correct single hero from the legacy fields;
- `hero-og-image.ts` keeps cutting the OG JPEG from `content.image` without a change;
- `content-image-diff.ts` is extended to collect keys from `slides[*].media.image` too (otherwise
  replacing slide 1 could delete a key still used by slide 3).

### 2.2 `media_videos` (new table, migration 0079)

One row per uploaded video, product or hero.

| column | notes |
|---|---|
| `id` uuid pk | |
| `owner_kind` text CHECK in (`product`,`hero`) | |
| `product_id` uuid FK products ON DELETE CASCADE, null for hero | CHECK: `product` ⇔ not null |
| `sort_order` int default 0 | product videos sit in the **general** photo group; the value is the video's "Posisi": how many general photos come before it (0 = first in the gallery, clamped to the end). Independent of photo `sort_order` values, so reordering photos never needs to renumber videos |
| `status` text CHECK in (`uploading`,`processing`,`ready`,`failed`) default `uploading` | |
| `failure_reason` text | Indonesian, shown in admin; CHECK: set ⇔ `failed` |
| `source_key` text not null unique | private bucket, `{prefix}video-sources/{id}/source.{ext}` |
| `source_content_type`, `source_bytes` bigint | declared at upload start, verified by HEAD |
| `storage_key` text | public prefix `{prefix}videos/{id}`; files `720.mp4`, `1080.mp4`, `720.webm`, `1080.webm` |
| `renditions` jsonb default `[]` | `[{ file, height, width, bytes, mime }]`, only files that exist |
| `poster_storage_key` text, `poster_width`, `poster_height` int, `poster_sizes` int[] | poster prefix with `{400,800,1600}.webp` + `1600.jpg`; a replaced poster gets a **new** key (immutable caching) |
| `poster_is_custom` boolean default false | |
| `duration_ms`, `width`, `height` int | after rotation |
| `attempts` int default 0, `processing_started_at` timestamptz | job lease (§3.3) |
| `ready_at`, `created_at`, `updated_at` timestamptz | `created_at` = VideoObject `uploadDate` |
| `created_by_staff_user_id` uuid FK staff_users | |

CHECK: `ready` ⇒ `storage_key`, `duration_ms`, `poster_storage_key` not null.
Indexes: `(product_id, sort_order)`; partial `(created_at) WHERE status IN ('uploading','processing')`
for the job picker.

Limit 0–3 videos per product: enforced in the insert itself — a transaction that locks the product
row (`SELECT … FOR UPDATE`) and inserts with `INSERT … SELECT … WHERE (count of non-failed videos) < 3`
(no check-then-write race). Hero videos are limited by the 6-slide cap.

### 2.3 Migration 0079 (expand-only)

1. `CREATE TABLE media_videos` with the constraints and indexes above.
2. Backfill the hero row: for `draft_content` and (when not null) `published_content` that have a
   non-empty `headline` and no `slides` key, add `slides = [one slide built from the legacy
   fields]` (`id` = `gen_random_uuid()`, `isActive` true, `media.kind` `image` when `image` is set;
   `textTone` `dark` and `textPosition` `left`, which is how the single hero looks today). The legacy
   keys are left untouched. A hero with no image stays slide-less: the save form then starts with
   one empty slide.
3. Nothing is dropped or renamed. The previous release ignores `slides` and `media_videos`.

Migration test (`packages/db/test/migration-0079.test.ts`): upgrade a database at 0078 holding a
published hero, check the backfilled slide, the legacy keys still present, published = draft
slide id stays independent, a hero without image/headline left alone, the table's CHECKs, and that a
second migrator run is a no-op.

## 3. Video pipeline (Part C)

### 3.1 Upload (direct to storage)

1. Admin calls `startVideoUploadAction({ owner, fileName, contentType, bytes })`. Server checks
   permission (`products.manage` for product, `content.manage` for hero), type (`video/mp4`,
   `video/quicktime`, `video/webm`, plus extension `mp4/mov/webm`), size (1 B – 300 MB), product
   limit (atomic insert, §2.2), then returns a **presigned PUT** URL for the **private** bucket
   (15 min expiry) that signs `Content-Type` and `Content-Length`, so the browser cannot send a
   larger or different file than it declared.
2. The browser PUTs the file straight to storage with `XMLHttpRequest` (`upload.onprogress` for the
   progress bar). The admin server never sees the bytes.
3. `completeVideoUploadAction({ videoId })`: HEAD the source; size must equal the declared size;
   conditional `UPDATE … SET status='processing' WHERE id=$1 AND status='uploading' RETURNING`.
   Then schedules an in-process queue kick with `after()` (response already sent; the job is not
   part of the request).
4. Duration (≤ 60 s) is unknown until ffprobe runs, so it is checked by the job: a longer video
   ends `failed` with "Durasi video maksimal 60 detik." The client also pre-checks duration from
   the file's metadata before uploading, so the common case never uploads at all.

Why the private bucket for the source: the media buckets are public as a whole, and an un-transcoded
upload (with its audio track, location metadata) must never be fetchable. Outputs go to the public
media bucket like images. The video-source client is a separate, narrow interface
(`createUploadUrl`, `head`, `downloadToFile`, `delete`) whose `delete` refuses any key outside
`…video-sources/`, so the proof objects' write-once rule is untouched.

Local dev / e2e (private driver `fs` / `memory`): presigning is impossible, so the source client
returns an admin URL, `PUT /api/video-uploads/{videoId}`, which streams the body to the fs driver
(staff session + permission + row in `uploading` + exact length required; refused unless
`NODE_ENV` is `development`/`test`).

### 3.2 Transcode (ffmpeg, background)

Per video, one at a time, under `nice -n 10`, `-threads 2`:

| output | codec | size cap (short edge, never upscaled) | target |
|---|---|---|---|
| `720.mp4` | H.264 main, CRF 26, `maxrate 1.6M`, `bufsize 3.2M`, `preset veryfast`, yuv420p | 720 | ~1–2 MB per 10 s |
| `1080.mp4` | H.264 high, CRF 24, `maxrate 3.5M`, `preset veryfast` | 1080 | |
| `720.webm` | VP9, CRF 36, `b:v 0`, `deadline good`, `cpu-used 5`, `row-mt 1` | 720 | |
| `1080.webm` | VP9, CRF 34, same speed settings | 1080 | |

All outputs: `-an` (no audio track), `-map_metadata -1`, `-movflags +faststart` (MP4). AV1 was
considered and rejected for now: SVT-AV1 at a usable preset on 2 vCPU is several times slower than
VP9 for a small size win, and Safari/iOS (most visitors) plays the H.264 file anyway. The
WebM step is skippable by config (`VIDEO_WEBM=off`) if the VPS turns out too slow.

Poster: one frame at `min(1 s, duration/3)` extracted as PNG, then sharp writes WebP 400/800/1600
plus a 1600 JPEG (JSON-LD `thumbnailUrl`, crawlers that skip WebP). A custom poster replaces it
through the same image pipeline (new key, old poster objects deleted after the DB update).

Sizes/timings: see §8, measured with `scripts/video-bench.sh` (not yet run, see §8).

### 3.3 Job design and state machine

```
uploading --complete(size ok)--> processing --transcode ok--> ready
    |                                 |--permanent error / attempts >= 3--> failed(reason)
    '--abandoned > 24 h--> failed     '--transient error--> processing (lease cleared, retried)
failed --admin "Coba lagi" (source still there)--> processing
```

- Pure transition function `nextVideoState(state, event)` (unit-tested) decides every move; the DB
  writes are conditional updates on the expected current status (`WHERE status = …`), never
  read-then-write.
- Claim: `UPDATE media_videos SET processing_started_at = now(), attempts = attempts + 1 WHERE id =
  (SELECT id … WHERE status='processing' AND (processing_started_at IS NULL OR
  processing_started_at < now() - interval '20 minutes') AND attempts < 3 ORDER BY created_at
  LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING …`. Finishing writes are fenced on the same
  `processing_started_at`, so a job that lost its lease cannot overwrite a newer run.
- One transcode at a time per server: the queue runner holds a Postgres advisory lock (its own key,
  not the web cron lock) and runs up to 8 minutes per call.
- Triggers: (a) `after()` in `completeVideoUploadAction` POSTs to the worker (`VIDEO_WORKER_URL`)
  and returns at once (fast path), (b) the cron container every 60 s → `POST
  video-worker:3000/api/internal/videos/process` (recovery after a restart/crash, retries). Same
  bearer secret (`INTERNAL_CRON_SECRET`) and proxy-header refusal as web's cron routes; Caddy 404s
  `/api/internal/*` on the admin host (added, §7). The route answers 503 unless `VIDEO_WORKER=on`,
  so the admin server itself never transcodes in a deploy. Locally (no `VIDEO_WORKER_URL`, not
  production) the job runs inside `next dev`.
- Permanent errors (Indonesian reason): not a video / unsupported container, longer than 60 s, no
  video stream, larger than 300 MB, source missing. Transient: storage/network errors, ffmpeg
  killed by a signal (OOM) — retried up to 3 attempts, then `failed` "Gagal memproses video. Coba
  lagi."
- Ready ⇒ the source object is deleted (best effort; the row is already ready).
- Deleting a video row deletes its public objects after commit (same "DB first, storage second"
  order as images); a product delete cascades the rows (objects then orphan, acceptable, same as
  product images today).

### 3.4 Where ffmpeg runs: a `video-worker` service on the admin image

Options considered:

1. ffmpeg inside the admin container. Simplest on paper, but prod's admin slots run with
   `mem_limit: 450m` and a 320 MB Node heap (deploy-prod/docker-compose.yml, sized in
   docs/plans/prod-deploy.md §1): a 1080p x264 + VP9 encode beside the Next server would hit that
   cgroup cap and could get the admin server itself OOM-killed. Rejected.
2. A separate worker with its own image: full isolation, but a second image to build in CI, push,
   pull, roll back and keep in sync with the admin code. More moving parts than needed.
3. **Chosen: the admin image run a second time as `video-worker`** (no new image, no new build):
   same env file, `VIDEO_WORKER=on`, its own `mem_limit: 768m` and a 256 MB heap, not routed by
   Caddy, not blue-green (it serves no traffic; a restart only re-queues the video in progress). It
   idles at about one Next server's RSS (~120-180 MB). Peak memory during a prod blue-green admin
   flip grows from the plan's ~2.25 GB budget to ~3.0 GB of caps, and only if a transcode overlaps a
   deploy; the caps are limits, not reservations.

Hardening (the worker parses untrusted media):

- **Own env file** `env/video-worker.env`, never `admin.env`: `DATABASE_URL` as its own Postgres
  role (`setup-video-worker-role.ts`: SELECT/UPDATE on `media_videos`, SELECT (id, slug) on
  `products`, nothing else, no default privileges, connection limit 6: the pool's 5 plus one), the public and private
  bucket variables, `INTERNAL_CRON_SECRET`, `WEB_INTERNAL_URL` + `REVALIDATE_SECRET` (storefront
  refresh when a video is ready), optional `VIDEO_WEBM`. No auth, payment, email, courier or
  TikTok secret. The admin middleware loads staff auth lazily and, in the worker
  (`VIDEO_WORKER=on`), answers only `/api/health` and the queue route (404 elsewhere), so the
  worker needs no auth configuration at all. R2 tokens stay the existing per-bucket ones.
- **Container:** the image's non-root user (`1001:1001`), `read_only: true`, `cap_drop: [ALL]`,
  `no-new-privileges`, `pids_limit: 128`, `mem_limit: 768m` kept. Writable: `/tmp` (64 MB tmpfs),
  Next's cache dir (16 MB tmpfs) and the job scratch dir `/scratch`, a named volume
  (`video_scratch`, seeded from the image's `nextjs`-owned `/scratch`). The scratch space is on
  disk rather than tmpfs on purpose: tmpfs pages count against the container's memory cap, and a
  300 MB source plus ffmpeg would not fit in 768 MB.

Inside the worker: one ffmpeg at a time (advisory lock), `nice -n 10`, `-threads 2`, 720/1080
only, ≤ 60 s input, a 10-minute hard timeout per encode. ffmpeg is a child process, so an ffmpeg
killed by the cgroup leaves the worker's Node process running and the job retries (3 attempts).

ffmpeg comes from **Debian bookworm's own package** (`apt-get install --no-install-recommends
ffmpeg`), the same distro the image is already based on, no third-party binary or image. Image
size impact is estimated at +250-350 MB (libavcodec and its codec libraries) and shared by both
services (same image); measure with `docker image ls` after the first CI build and record it here.

## 4. Storefront (Part A)

- **Server-rendered slide 1** (LCP): `<picture>` with `fetchpriority="high"`, `loading="eager"`,
  same art-direction + retina srcset/sizes helpers as today. A video slide 1 renders its poster as
  that LCP image and the `<video>` mounts after hydration.
- Other slides: rendered as empty boxes; their `<picture>`/`<video>` is mounted only when the slide
  is current or next (≈ 1 s before it shows), so nothing else downloads up front.
- Fixed aspect boxes: mobile 620 px tall, desktop 85vh (unchanged), so no layout shift.
- Autoplay every 5 s (was 6 s until 2026-12-22), dots at the bottom, prev/next arrows from `md`, swipe on touch, keyboard
  Left/Right when the carousel has focus. Pauses on hover, focus inside, touch, hidden tab; a pause
  button toggles; `prefers-reduced-motion` disables autoplay entirely (and video autoplay; the poster
  shows with a play control).
- Accessibility: `<section aria-roledescription="carousel" aria-label="Sorotan">`, each slide
  `role="group" aria-roledescription="slide" aria-label="Slide 1 dari 3"`, inactive slides
  `aria-hidden` + `inert`, live region `polite` only while paused (off while autoplaying), the
  pause button first in tab order.
- State machine (pure, unit-tested): `{ index, count, playing, pausedBy: Set<reason> }` with
  events `next`, `prev`, `goTo`, `tick`, `pause(reason)`, `resume(reason)`, `toggle`; autoplay runs
  only when `playing && pausedBy` is empty and count > 1.
- One active slide: no dots, arrows or autoplay; renders exactly like today's hero.
- Hero video: `<video muted playsinline loop autoplay preload="none" poster=…>` with `<source
  type="video/webm">` then `<source type="video/mp4">`, the 720 file below `md`, 1080 from `md`
  (`media` on source is not reliable, so the component picks by `matchMedia`). Save-Data or reduced
  motion: poster only, no play control (decided at implementation: a hero video is ambient, the
  poster carries the slide). The pause button stops the video as well as the slide timer.

## 5. PDP (Part B)

- `getStorefrontProduct` returns ready product videos (allowlisted fields only); the gallery merges
  them into the general group by `sort_order`.
- Gallery item gains `kind: "image" | "video"`. A video item in the main box shows its poster with a
  play button; tap/click plays muted inline, loop, `controls`. Never with sound unless the shopper
  unmutes through the native controls. If the video is the first item and in view, it autoplays
  muted, except with reduced motion or Save-Data (poster until tapped). Swiping and the thumbnail
  strip work as for photos (video thumbnails = poster + small play glyph). The full-screen viewer
  stays photos-only; tapping a video plays it instead of opening the viewer.
- JSON-LD: one `VideoObject` per ready video (`name`, `description`, `thumbnailUrl` (JPEG),
  `contentUrl` (1080 MP4), `uploadDate` (ISO), `duration` (ISO 8601 `PT#S`)), emitted next to the
  existing `ProductGroup` (`subjectOf` is avoided: separate objects are what Google's video
  guidelines read).

## 6. Admin

- **Konten > Beranda > Hero**: list of 1–6 slide cards, "Tambah slide", "Naik"/"Turun" to reorder
  (buttons, keyboard-accessible, same idiom as the photo "Geser"), "Hapus slide", per slide: media
  type (Gambar / Video), image field (existing `ContentImageField` with mobile crop), or video
  uploader with status, title, subtitle, eyebrow, button text + target (Jangkar / Produk / Halaman),
  text colour (Terang / Gelap), text position (Kiri / Tengah / Kanan), Aktif switch.
- **Produk > Foto**: a "Video" block under the general photos: upload (progress bar), list with
  status badge (Diproses / Siap / Gagal: reason), poster thumbnail, "Ganti poster", "Geser"
  left/right among general photos and videos, "Hapus", "Coba lagi" on failed. Status refreshes by
  polling every 5 s while any video is processing.

## 7. Deploy changes

- `apps/admin/Dockerfile`: `apt-get install --no-install-recommends ffmpeg` in the runner stage
  (build fails if libx264/libvpx-vp9 are missing).
- `deploy/docker-compose.yml`: new `video-worker` service (admin image at `ADMIN_IMAGE_TAG`), cron
  `depends_on` it. `deploy-prod/docker-compose.yml`: same service at `VIDEO_WORKER_IMAGE_TAG`;
  `deploy-prod/remote-deploy.sh` writes that tag (= the deployed SHA) and `up -d`s the worker after
  the admin/web flips (a rollback deploy does the same with the older SHA).
- `deploy*/cron/cron.sh` (kept identical): a background loop POSTs
  `http://video-worker:3000/api/internal/videos/process` every 60 s, logging only work or errors.
- `deploy*/env/admin.env` (on each server): `VIDEO_WORKER_URL=http://video-worker:3000` and
  `INTERNAL_CRON_SECRET` (same value as web/cron).
- `deploy*/env/video-worker.env` (new, on each server; templates `deploy*/env/video-worker.env.example`):
  `DATABASE_URL` (worker role), `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`,
  `S3_SECRET_ACCESS_KEY`, `S3_KEY_PREFIX`, `STORAGE_PUBLIC_BASE_URL`, `PRIVATE_S3_BUCKET`,
  `PRIVATE_S3_ACCESS_KEY_ID`, `PRIVATE_S3_SECRET_ACCESS_KEY`, `INTERNAL_CRON_SECRET`,
  `WEB_INTERNAL_URL`, `REVALIDATE_SECRET`, optional `VIDEO_WEBM`. Both `remote-deploy.sh` create it
  empty (and warn) when missing; prod's `upload-prod-env.sh` uploads `prod-video-worker.env`.
- The worker's database role, once per database (`src/ops/setup-video-worker-role.ts` through the
  migrator image, like the app role). Owner steps: docs/deploy.md "Video worker", docs/deploy-prod.md §3.5.
- Caddy (both): `/api/internal/*` and `/api/video-uploads/*` 404 on the admin host (and prod's
  `:8081` check block), plus the `X-Ammari-Proxy` marker the internal route refuses.
- R2 (owner, Cloudflare dashboard): CORS rule on `ammari-{dev,prod}-private` allowing `PUT` from
  the admin origin(s) with header `content-type` (and exposing `etag`); optional lifecycle rule
  deleting `video-sources/` objects older than 7 days (backstop for abandoned uploads). Nothing
  else changes on the media buckets: outputs use the same keys/prefix scheme and cache headers as
  images.

## 8. Measurements

`pnpm --filter @ammari/admin exec tsx scripts/video-bench.ts <sample>` (or, on a server, the bundled copy in the admin image, §12.5) runs the exact ffprobe/ffmpeg
arguments the job uses (`src/lib/videos/ffmpeg-args.ts`) and reports each output's size, MB per
10 s and wall time. **Not run in this session**: the machine
had no ffmpeg and pulling an ffmpeg image was not permitted. Run it on the VPS-like CPU (or in the
built admin image) with a real 10 s and a 60 s clip and paste the numbers here before enabling
video for the owner. Expectation from the encoder settings: 720p H.264 ≈ 1.2–1.6 Mbps (1.5–2 MB
per 10 s), VP9 720p ≈ 30–40% smaller.

## 9. Risks

| risk | mitigation |
|---|---|
| ffmpeg OOM / CPU starvation on the 2 vCPU box | separate `video-worker` with its own memory cap; one encode at a time, `nice`, `-threads 2`, 1080 cap, 60 s cap; WebM can be switched off |
| R2 CORS not configured | upload fails at once with "Gagal mengunggah video." and the row is reaped after 24 h; called out in §7 |
| Abandoned uploads | reaped to `failed` after 24 h; optional R2 lifecycle rule |
| Rollback | expand-only: old release ignores `slides` and `media_videos`; legacy hero fields stay mirrored |
| Public exposure of raw uploads | sources only ever in the private bucket |
| Untrusted file content | ffprobe validates container/streams/duration; the client-declared type is only a hint; outputs are re-encoded, metadata stripped |
| Hero LCP regression | slide 1 server-rendered exactly as today; others lazy |

## 10. Tests (scoped)

Unit: slide schema (+ internal path rules, legacy mirror), carousel state machine, srcset/sizes for
slides, VideoObject builder, upload validation, ffmpeg args, job transitions + queue runner with a
stubbed ffmpeg/storage, content-image-diff with slides. Migration test 0079. E2E: carousel at 390
and 1280 (autoplay advances then pauses on hover/focus, swipe / keyboard, reduced motion = no
autoplay), PDP video (poster, play, JSON-LD).

## 11. Review outcome (2026-12-21)

/code-review (typescript, react, security, database): no Critical. One High fixed (admin video list
kept stale rows after a refresh). Mediums fixed: ffmpeg/ffprobe read the local file only with the
demuxer forced from the validated extension; hero video cleanup is one locked transaction with the
reference check in the DELETE (save/publish take the same hero-row lock); retry respects the
3-video limit; a missing ffmpeg binary is retried, not "unreadable file"; WebM DURATION tag
fallback; sources above 4096 px refused; upload lands on its slide by id; a tap on one PDP video no
longer starts the next; the pause button stops the hero video. The worker hardening it asked for followed in its own change (§3.4). Still open: a per-owner cap
on unreferenced hero uploads.

## 12. Owner deploy runbook for this release (dev first, then prod)

Names only: never paste a value into a chat, an issue or this file. Each step says where it runs.
"Admin image" = `ghcr.io/tangguhriyadi/ammari-admin:<sha>` of the release commit.

### 12.1 Before anything

1. Back up the database.
   - **Prod** (VPS, as `deploy`): `cd /opt/ammari-prod/backup && ./pg-backup.sh`, then
     `cat /opt/ammari-prod/backup/last-backup-status.json` must show this run as successful.
   - **Dev** has no backup job (docs/deploy.md): take a snapshot of the dev database in the
     Sumopod dashboard, or skip consciously (dev data is disposable).
2. Pick a 32+ character alphanumeric password for the video worker's database role and store it in
   an owner-only file (`~/ammari-secrets/.video-worker-db-password` for prod, a similar file on the
   dev VPS). Pick the role name (`VIDEO_WORKER_DB_ROLE`, e.g. `ammari_video_worker`).

### 12.2 R2: CORS on the PRIVATE buckets (Cloudflare dashboard, once per bucket)

R2 > bucket > Settings > CORS policy > Add/Edit, paste exactly. Only the private buckets need it
(browsers PUT the original video there); the public media buckets are unchanged. `Content-Length` is
set by the browser itself and needs no entry.

`ammari-dev-private`:

```json
[
  {
    "AllowedOrigins": ["https://admin.ammari.my.id"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["content-type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

`ammari-prod-private`:

```json
[
  {
    "AllowedOrigins": ["https://admin.ammari.id"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["content-type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

Optional, both private buckets: R2 > Settings > Object lifecycle rules > prefix `video-sources/`
(with the env's key prefix in front, e.g. `dev/video-sources/` on the shared dev bucket), delete
after 7 days. A backstop for abandoned uploads; the job already deletes each original once ready.

### 12.3 Dev

1. Migration 0079 runs in the deploy pipeline (never by hand). Nothing to do but deploy.
2. Push `dev` (the owner commits and pushes; the dev workflow deploys). The first deploy creates an
   empty `env/video-worker.env` and warns; the worker stays unhealthy until step 4.
3. Video worker database role (dev VPS, as `deploy`, in `/opt/ammari`): run
   `src/ops/setup-video-worker-role.ts` through the migrator image exactly like
   `setup-app-role.ts` (docs/deploy.md "Video worker"), with `VIDEO_WORKER_DB_ROLE` and
   `VIDEO_WORKER_DB_PASSWORD` (read from the file in 12.1). It must end with `PASS`.
4. Env files (dev VPS, `./set-env-var.sh <file> <NAME> < <value file>`, never typed):
   - `env/video-worker.env` (new): `DATABASE_URL` (the worker role and its password, same host and
     database as admin's), `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`,
     `S3_SECRET_ACCESS_KEY`, `S3_KEY_PREFIX`, `STORAGE_PUBLIC_BASE_URL`, `PRIVATE_S3_BUCKET`,
     `PRIVATE_S3_ACCESS_KEY_ID`, `PRIVATE_S3_SECRET_ACCESS_KEY`, `INTERNAL_CRON_SECRET`,
     `WEB_INTERNAL_URL`, `REVALIDATE_SECRET`; optional `VIDEO_WEBM`.
   - `env/admin.env`: add `VIDEO_WORKER_URL` (`http://video-worker:3000`) and
     `INTERNAL_CRON_SECRET`.
   - Check every shared value with `./set-env-var.sh --same env/admin.env env/video-worker.env <NAME>`
     (`INTERNAL_CRON_SECRET`, `REVALIDATE_SECRET`, `S3_BUCKET`, `S3_KEY_PREFIX`, `PRIVATE_S3_BUCKET`),
     and `--same env/web.env env/video-worker.env INTERNAL_CRON_SECRET`, `--same env/cron.env
     env/video-worker.env INTERNAL_CRON_SECRET`: all `MATCH`.
5. `docker compose up -d --force-recreate video-worker admin cron`, then
   `docker compose ps video-worker` shows `healthy`.
6. Benchmark (12.5) once on dev, record the numbers in §8.
7. Smoke test (12.6) on `admin.ammari.my.id` / the dev storefront.

### 12.4 Prod

1. Backup (12.1) and the prod CORS rule (12.2) first.
2. On your Mac, create `~/ammari-secrets/prod-video-worker.env` with the names in 12.3 step 4
   (`deploy/set-env-var.sh`), add `VIDEO_WORKER_URL` and `INTERNAL_CRON_SECRET` to
   `prod-admin.env`, compare shared values with `deploy/set-env-var.sh --same` against
   `prod-admin.env`, `prod-web.env` and `prod-cron.env`, then `deploy-prod/upload-prod-env.sh`
   (it uploads `prod-video-worker.env` when present).
3. Fast-forward `main` from `dev` and run the "Deploy (prod)" workflow against `main`. The pipeline
   runs migration 0079, flips admin then web, then starts `video-worker` at the same SHA.
4. Worker database role on the prod VPS (`/opt/ammari-prod`, migrator image, as for the app role,
   docs/deploy-prod.md §3.5); then `docker compose up -d --no-deps video-worker` and
   `./recreate-active-slot.sh admin` so admin reads `VIDEO_WORKER_URL`.
5. Check: `docker compose ps video-worker` (healthy), `docker compose logs --tail 20 cron` (no
   `ERROR /api/internal/videos/process`), and the admin image size: `docker image ls
   ghcr.io/tangguhriyadi/ammari-admin` (record the growth in §3.4).
6. Smoke test (12.6) on `admin.ammari.id` / `ammari.id`.
7. Rollback: the same workflow with the previous `sha` and `skip_migrate` ticked. 0079 is
   expand-only; the older admin ignores `media_videos` and `slides`, and the older compose file
   has no `video-worker` (remove it with `docker compose rm -sf video-worker` if it lingers).

### 12.5 Video benchmark in the deployed image (VPS, either env)

The admin image has `node` and ffmpeg but not the TypeScript script, so bundle it on your Mac into
one dependency-free file (≈7 KB) and run it with the image's own node:

```bash
# Mac, repo root:
(cd apps/admin && pnpm dlx esbuild@0.25.12 scripts/video-bench.ts --bundle --platform=node --format=esm --outfile=/tmp/video-bench.mjs)
scp /tmp/video-bench.mjs <a real 10 s clip>.mp4 <a real 60 s clip>.mov deploy@<vps>:/tmp/bench/
# VPS: same CPU/memory limits as the worker, network off, files read-only.
docker run --rm --network none --cpus 2 --memory 768m -v /tmp/bench:/bench:ro \
  --entrypoint node ghcr.io/tangguhriyadi/ammari-admin:<sha> /bench/video-bench.mjs /bench/<clip>.mp4
```

It prints each rendition's MB, MB per 10 s and seconds, the poster time and the total. Paste them
into §8. If the 60 s clip takes more than about 5 minutes in total, set `VIDEO_WEBM=off` in
`env/video-worker.env` and recreate the worker. Delete `/tmp/bench` afterwards.

### 12.6 Smoke test (admin + storefront)

1. **Hero video:** Konten > Beranda > Hero > "Tambah slide" > Media "Video" > upload a 10-20 s
   MP4. The progress bar runs to 100%, then the badge shows "Diproses" and, within a few minutes and
   without reloading, "Siap" with a poster. Fill title and "Deskripsi video", Simpan, Terbitkan.
2. **Product video:** Produk > any published product > Foto > "Tambah video" > upload a short
   vertical clip (a .mov from an iPhone is a good test). Same "Diproses" to "Siap"; set "Posisi di
   galeri" to "Paling depan".
3. **Failure path:** upload a 70 s clip: refused in the browser ("Durasi video maksimal 60 detik.").
4. **Storefront, phone (or a 390 px window):** the hero autoplays every ~5 s, swipe changes slides,
   the pause button stops slides and the hero video; the product page shows the poster first, the
   video plays muted on tap, no sound.
5. **Storefront, desktop:** arrows and dots work, hover pauses; the feature block shows the desktop
   image (and on a phone, the "Foto versi HP" when one is set, §13).
6. **Structured data:** view the product page source: one `"@type":"VideoObject"` next to the
   `ProductGroup`; optionally Google's Rich Results Test on the URL.
7. **Logs:** `docker compose logs --tail 50 video-worker cron` show `[videos] ready` lines and no
   errors; `docker stats --no-stream video-worker` stays under its 768 MB cap while idle.

## 13. Part D: feature block phone image (art direction)

Problem: the feature block's box is full-bleed and 600 px tall at every width. With one wide
desktop image (prod today: 1560x599), `object-cover` on a 390 px phone cuts a ~390x600 slice from
the middle and scales it up about 2.6x, so it looks blurry.

- **Admin** (Konten > Beranda > Feature block): an optional "Foto versi HP" (portrait or square;
  the existing mobile-crop minimum, 750x1000 portrait / 1000x1000 square), uploaded through the same
  pipeline as the hero's mobile crop (EXIF rotation, metadata stripped, WebP 400/800/1600 plus
  2400/3200 when the original has the pixels, never upscaled). Stored in the shared `ContentImage`
  `mobile*` fields: no schema or migration change, and the previous release simply ignores them
  for this section. The form warns (does not block) when the main image's long edge is under
  2400 px.
- **Storefront:** one `<picture>`: below 768 px the phone image, from 768 px the desktop image as a
  `<source media="(min-width: 768px)">`. Each carries its own srcset with real pixel widths and its
  own cover `sizes` for the 600 px box (`lib/content/feature-block-picture.ts`). Lazy, fixed box,
  no layout shift. Without a phone image nothing changes: one `<img>` as before.
- **Tests:** unit (`feature-block-picture.test.ts`, with and without a phone image, including the
  1560x599 case; the section component; the admin warning), e2e `home.spec.ts` at 390 and 1280
  (which file loads, lazy, box stays 600 px).
- **Owner action after deploy:** upload a "Foto versi HP" for the current feature block (a portrait
  crop of the same photo, at least 750x1000; ideally 1500x2000 or more) and a wider desktop image
  (long edge ≥ 2400 px) when available.

## 14. Part E: homepage "Video" section (2026-12-22)

1-3 short clips (vertical expected, any aspect accepted) right after the product grid. Reuses Part C
end to end: `media_videos`, the presigned upload, the `video-worker` transcode, `video-sources.ts`
and `use-media-preferences.ts`.

- **Data.** A fifth homepage section row, key `video`, same draft/publish columns as the others.
  `homeVideoContentSchema` (admin `homepage-schemas.ts`): `title` (≤ 100, optional), `subtitle`
  (≤ 200, optional), `videos` 1-3 of `{ videoId, description (required, ≤ 200), linkedProductId |
  null }`, no duplicate video. Visibility is the row's `draft_is_visible` ("Tampilkan di beranda").
- **Migration 0080** (expand-only): widens `storefront_homepage_sections_key_check` with `video`,
  widens `media_videos_owner_kind_check` with `home_video`, and inserts the `video` row
  (`'{}'`, visible, never published; `ON CONFLICT DO NOTHING`). Test:
  `packages/db/test/migration-0080.test.ts`.
- **Rollback caveat (owner-accepted, 2026-12-22).** The previous admin release renders every
  section row on Konten > Beranda with `<Link href={HOMEPAGE_SECTION_ROUTES[key]}>`; for the
  unknown `video` row that is `undefined` and the overview page throws. Rolling back past this
  release therefore breaks only that admin overview page (section editors, publish from an
  editor's banner, and the storefront keep working). The previous web release ignores the row.
- **Admin** (Konten > Beranda > Video, `/content/video`): optional title/subtitle, 1-3 cards
  (upload through `VideoUploadButton` with owner `home_video`, status badge + poster, "Deskripsi
  video", "Produk terkait" picker of published products), Naik/Turun/Hapus, "Tambah video".
  Save validates linked products (published, active) and that every video is a non-failed
  `home_video`. **Publishing is refused** (the whole atomic publish) while the visible section's
  draft holds a video that is not `ready` (`homeVideoPublishBlocker`). Note: the hero does not
  have this rule; a hero slide whose video is not ready is simply not shown until it is.
  Unreferenced home videos older than an hour are deleted after a save/publish
  (`deleteUnreferencedSectionVideos("home_video")`, same row-lock + single DELETE as the hero's).
- **Storefront** (`components/homepage/home-video-section.tsx`): layout per
  docs/design/storefront.md §5 item 2a, all CSS (no measuring), fixed aspect boxes so CLS stays 0.
  Sources attach when the section is within 200 px of the viewport (`rootMargin`), each clip plays
  via `play()` while ≥ 30% visible and the tab is visible (no `autoplay` attribute: the observer
  decides, so an off-screen clip never starts), pauses otherwise. Reduced motion / Save-Data:
  poster only. `NotAllowedError` from `play()`: poster, silently. A not-ready video is left out; a
  section with none ready is not rendered. VideoObject per clip (name/description = description,
  thumbnail = poster JPEG, contentUrl = largest MP4, uploadDate = row `created_at`).
- **Tests.** Admin: `homepage-schemas.test.ts`, `homepage.test.ts` (save, publish refusal,
  cleanup). Web: `homepage-view.test.ts`, `homepage-resolve.test.ts`,
  `home-video-section.test.tsx`, `json-ld.test.ts`; e2e `home-video.spec.ts` at 390 and 1280.


### 14.1 Review outcome and "Ganti poster" fix (2026-12-22)

- `/code-review` (typescript, react, database, security): no Critical or High. Fixed: publish and
  discard now lock every section row `FOR UPDATE` (id order) before reading, so a draft save and
  its video cleanup committing mid-publish can no longer be overwritten with a stale draft that
  points at a just-deleted video (also closes the same pre-existing window for the hero); a poster
  cache refresh failing after the poster was replaced no longer reports failure; a linked clip
  keeps its description as `aria-describedby`; one-clip desktop focus order matches the visual
  order; `HOME_VIDEO_MAX_VIDEOS` lives once in `@ammari/db/storefront-settings`.
- "Ganti poster" crashed the admin page above ~1 MB in prod. Verified locally in a production
  build (`next build` + `next start` and the standalone `server.js`, Next 16.3.7) that
  `experimental.serverActions.bodySizeLimit: "12mb"` is the right place and is applied (a 3 MB
  Server Action body arrives in full; without it Next refuses with a logged "Body exceeded 1 MB
  limit"; a top-level `serverActions` key is rejected as unrecognised). So the limit was not the
  cause; most likely the full-resolution, never-downscaled photo pushed the admin container past
  its 450 MB cap (killed, so nothing logged), unverified. Posters now go the product-photo way
  (browser guard: JPG/PNG/WebP, 20 MB; downscale to 2400 px; one file to the action), the action
  always returns a typed result, and every failure shows inline on the card, for product, hero
  and homepage-section videos (`PosterReplaceButton`).

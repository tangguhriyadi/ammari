# Deploy runbook — production

Step-by-step, for the owner to run by hand, written for 2am-during-an-incident use. Background
and design rationale: `docs/plans/prod-deploy.md` (read that first if something here seems
surprising — it explains *why*, this file only tells you *what to run*). The dev equivalent is
`docs/deploy.md` — read that too if a prod command here looks unfamiliar; this file only spells
out what differs for prod (self-hosted DB, blue-green, zone-level Authenticated Origin Pulls,
`workflow_dispatch`-only deploys, nightly backups, email alerting).

No agent session has touched the real VPS, GitHub secrets, or Cloudflare settings. Every command
below is yours to run.

**Status as of 2026-10-17** (`docs/plans/prod-deploy.md` §4): the app is live, the first deploy
succeeded, the first `super_admin` is seeded, and the bucket policy is applied and verified. The
nightly backup timer and the three monitoring timers are **scripts that exist in this repo but
have not yet been installed on the VPS** (§4 step 17), and UptimeRobot has not yet been set up
(§4 step 18) — §6 and §8 of this file describe the install procedure, not a "this is already
running" claim. If you're reading this after those steps are done, ignore this paragraph.

---

## Cheat sheet

The handful of things you'll actually reach for at 2am.

```bash
# SSH in as `deploy` (routine ops, no sudo) and go to the stack's directory
ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121
cd /opt/ammari-prod

# What's running, what's active
docker compose ps
cat active-slot-admin active-slot-web          # which slot is live for each app

# Logs for one service
docker compose logs --tail 100 admin-blue      # or admin-green / web-blue / web-green / caddy / db / cron

# Disk / backup status
df -h /
cat backup/last-backup-status.json

# Run a backup right now (not on the nightly schedule)
cd /opt/ammari-prod/backup && ./pg-backup.sh

# Confirm alert email delivery works at all
cd /opt/ammari-prod/monitoring && ./send-test-alert.sh

# External health check (no SSH needed)
curl -I https://ammari.id/api/health
curl -I https://admin.ammari.id/api/health

# Rollback: GitHub → Actions → "Deploy (prod)" → Run workflow
#   branch: main   sha: <older commit sha>   skip_migrate: checked
#   NEVER to a SHA before S3 (migration 0024) once any goods receipt exists — see §2.1
```

For `sudo`-requiring tasks (installing/changing systemd timers, `ufw`, first-time setup), SSH in
as `ubuntu` instead — see §0 below. If SSH is completely unreachable, Sumopod's own web console
(provider dashboard) is the emergency fallback.

---

## 0. Facts this runbook assumes

| Fact | Value |
|---|---|
| Provider / region | Sumopod, Jakarta region |
| VPS IP | `43.173.52.121` |
| OS | Ubuntu 24.04, `x86_64` |
| Specs | 2 vCPU / 3.6 GiB RAM / 60 GB SSD |
| Timezone | `Asia/Jakarta` (confirmed on the box — all timers below schedule in this zone explicitly, so this doesn't matter for correctness, only for reading `date`/log output sanely) |
| SSH — `ubuntu` | Admin account, **has sudo**. Separate key from `deploy`'s (§4 step 3). Use for anything needing root: installing/changing systemd units, `ufw`, package installs. |
| SSH — `deploy` | Automation account, **no sudo**, in the `docker` group, owns `/opt/ammari-prod`. Key: `~/ammari-secrets/ammari_prod_deploy_key` on your Mac — the same key GitHub Actions uses (`DEPLOY_SSH_KEY` environment secret). Use for routine ops: `docker compose ps/logs`, running a backup by hand, `send-test-alert.sh`. |
| SSH hardening | Password authentication and root login are both disabled. Only the two keys above work. |
| Emergency access | Sumopod's own web console (provider dashboard) if SSH is unreachable for any reason. |
| Directory layout | `/opt/ammari-prod/` — `docker-compose.yml`, `remote-deploy.sh`, `active-slot-{admin,web}`, `deployed-sha-{admin,web}`, `deploy-history.log`, `.env` (per-slot image tags), `.caddy-config-hash` (hash of the last Caddyfile/cloudflare-snippet content `remote-deploy.sh` reloaded — see §1) all at the root; `env/` (real secrets, never in git), `caddy/` — mounted WHOLE into the caddy container as one directory, not individual file mounts (see §1.6) — holding `Caddyfile`, `certs/` (origin cert), `active-upstream.caddy` (generated, see §1); `cloudflare/` (AOP CA root + IP-range snippets, a separate directory mount); `backup/`, `monitoring/` as subdirectories. |
| Env files — source of truth | **Your Mac**, `~/ammari-secrets/prod-{admin,web,db,backup}.env`. The VPS's own `/opt/ammari-prod/env/*.env` are copies pushed there by `upload-prod-env.sh` — never edit them directly on the VPS (§3). |
| Cloudflare | `ammari.id` zone, SSL/TLS mode **Full (strict)**. **Zone-level** Authenticated Origin Pulls (not Global) — our own CA, leaf cert valid to **2036**. Separate Cloudflare **origin certificate** (Caddy's TLS identity, 15-year validity, valid to **~2041**) — two unrelated cert pairs, see `deploy-prod/cloudflare/README.md`. `www.ammari.id` 301-redirects to the apex. |
| Media bucket | `ammari-prod`, Cloudflare R2, endpoint `https://d99c5045ed359887e8fdd591cc492ee9.r2.cloudflarestorage.com`, region `auto`. Public via the Cloudflare custom domain `img.ammari.id`, not `r2.dev` (never enabled). No bucket policy (R2 has none); the whole bucket is public, and every write path is audited to only ever write under `products/*`/`content/*`/`healthcheck/*` (`docs/plans/storage-r2.md` Session 1). Credentials in `env/admin.env`'s `S3_*`. Migrated from Cloudeka, see `docs/plans/storage-r2.md`. |
| Backups bucket | `ammari-prod-backups`, Cloudflare R2, endpoint `https://d99c5045ed359887e8fdd591cc492ee9.r2.cloudflarestorage.com`, region `auto`, path-style addressing. **Private, no custom domain, never public.** Its own scoped API token — **separate** from the media bucket's key (`docs/plans/storage-r2.md` Session 2, superseding `docs/plans/prod-deploy.md` §9's old "same bucket, same key" scope-down). Credentials in `env/backup.env`'s `BACKUP_S3_*`, read only by `deploy-prod/backup/pg-backup.sh` and `deploy-prod/monitoring/backup-check.sh` — never `env/admin.env`. Object layout unchanged: `backups/daily/*` + `backups/weekly/*` inside this bucket. |
| Resend | Separate prod API key, named `ammari-prod`, sending access restricted to the `mail.ammari.id` domain. |
| Google OAuth | Same OAuth client ("Ammari") as dev, with `https://ammari.id/api/auth/callback/google` and `https://admin.ammari.id/api/auth/callback/google` added as redirect URIs; consent screen is "In production." |
| GHCR access token | Classic PAT, scope `read:packages` only, used for `docker login ghcr.io` as `deploy` on the VPS (one-time, persists in `deploy`'s own `~/.docker/config.json`). **1-year expiry** — see §9's renewals calendar. |
| GitHub environment | Named exactly **`production`** (case-sensitive, exact match — `.github/workflows/deploy-prod.yml`'s `deploy` job references it literally). Deployment branch rule restricts it to `main`. Holds `DEPLOY_SSH_HOST`/`DEPLOY_SSH_USER`/`DEPLOY_SSH_KEY`/`DEPLOY_SSH_KNOWN_HOSTS` as environment secrets. |
| Repo | `github.com/tangguhriyadi/ammari` |

---

## 1. Routine deploy

Prod deploys are deliberate: `.github/workflows/deploy-prod.yml` has **no push trigger at all** —
it only runs via `workflow_dispatch`, and only against `main`.

### 1.1 Fast-forward `main` from `dev`

On your Mac, in the repo:

```bash
git fetch origin
git checkout dev && git pull --ff-only origin dev
git checkout main
git merge --ff-only dev
git push origin main
```

`--ff-only` is deliberate — it refuses rather than creating a merge commit if `main` has somehow
diverged. If GitHub's branch protection rejects even a clean fast-forward push, use a PR instead:

```bash
gh pr create --base main --head dev
# merge it with "Rebase and merge" (not a merge commit) to keep linear history
```

### 1.2 Run the workflow

GitHub → **Actions → Deploy (prod) → Run workflow**:
- **Use workflow from:** `main` (the workflow itself refuses to run against anything else)
- **sha:** leave empty to deploy `main`'s current HEAD, or set a specific commit SHA
- **skip_migrate:** leave **unchecked** — this is rollback-only (§2)
- Click **Run workflow**.

### 1.3 What the job summary shows

At the end of the run, the GitHub Actions job summary reports:
- The deployed SHA
- Which of admin/web/migrator images were built this run vs. reused from GHCR (prod normally
  reuses dev's own already-pushed images — it only builds something GHCR is missing)
- Each app's active slot (blue/green) after the run
- Whether migrations ran

### 1.4 Verify after deploy

```bash
curl -I https://ammari.id/api/health
curl -I https://admin.ammari.id/api/health
```
Both must return `200`. If you want to see which container actually served that:

```bash
ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121 \
  'cat /opt/ammari-prod/active-slot-admin /opt/ammari-prod/active-slot-web'
```

A deploy is **blue-green and sequential**: admin's old/new slots briefly overlap, flip, and the
old one stops — fully — before web's flip starts. At most one app ever runs two slots at once;
there's no visible downtime for either app during a routine deploy.

### 1.5 Caddyfile/cloudflare-snippet-only changes (no admin/web image change)

`remote-deploy.sh` reloads Caddy as a side effect of a slot flip, but if this deploy's
`caddy/Caddyfile` or `cloudflare/*.caddy` content changed while neither app's image did (e.g. a
security-header tweak with no code change), there's no flip to trigger that reload from. The
script handles this itself: it hashes those files on every run and, if the hash differs from the
last run it recorded (`.caddy-config-hash`), validates and reloads (or recreates — see §1.6)
before touching either app — so the normal "Deploy (prod)" workflow is always enough, even for a
Caddyfile-only change. If you ever need to force it by hand instead:
```bash
ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121
cd /opt/ammari-prod
docker compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile
# If that doesn't actually take effect (§1.6), recreate instead:
docker compose up -d --force-recreate caddy
```

### 1.6 Why Caddy's config is mounted as a directory, not individual files

`deploy-prod/caddy/` (Caddyfile, certs/, the generated active-upstream snippet) is mounted into
the caddy container as ONE directory (`./caddy:/etc/caddy:ro` in `docker-compose.yml`), not as
separate single-file mounts. This isn't cosmetic — **Session 10 found this broken for real on
dev**: after a deploy, the host's `/opt/ammari/Caddyfile` had the new content and `caddy reload`
reported success, but the caddy *container's own* `/etc/caddy/Caddyfile` still had the old
content. A single-file bind mount binds to that file's specific **inode**, not its path; `rsync`
(no `--inplace`) replaces a file by writing a new one and renaming it over the old name — which
changes the inode at that path — and a container holding a single-file mount never re-resolves
to the new one, no matter how many times you `reload`. Only recreating the container (which
re-establishes the bind mount from scratch) fixed it. A directory mount doesn't have this
problem: the container always resolves a path by walking the mounted directory fresh, so it sees
whatever the host currently has there. Reproduced and confirmed on real Linux bind-mount
semantics (a Docker-in-Docker Linux container, not a macOS bind mount, which uses a different
mechanism — virtiofs/gRPC-FUSE — that may not even exhibit this the same way) during Session 10.

This is why `remote-deploy.sh`'s Caddyfile-reload step (§1.5) doesn't just trust `caddy reload`:
it first compares the *container's own* sha256 of these files against the host's. If they
already match, a plain reload is trusted. If they don't — which should never happen now that the
mount is directory-based, but costs nothing to keep checking — it recreates the `caddy`
container instead of reloading (confirmed locally: a reload against a genuinely stale mount
changes nothing; `docker compose up -d --force-recreate caddy` does). Either way it then
re-verifies the hash again, and finally curls the internal `:8080` listener to confirm a security
header is actually present on a live response — not just that the file on disk looks right.
Recreating Caddy is a brief restart (stop + start): measured locally at well under 2 seconds of
actual downtime for the `caddy` service itself (no slow init — it just needs to parse a small
Caddyfile), not the whole stack.

The blue/green flip's own `active-upstream.caddy` rewrite (`write_snippet()`, a
truncate-and-write into the SAME file via `cat > ... <<EOF`, never a rename) was never at risk of
this bug in the first place, single-file-mounted or not — confirmed with the same real
Linux-bind-mount test. It's also already inside the same directory mount as everything else.

**The very first deploy after this mount-layout change needs Caddy recreated once** — handled
automatically: `docker compose up -d caddy` (which `remote-deploy.sh` already runs on every
deploy) detects the service's volume definition itself changed and recreates the container on
its own, before this script's own verify-and-reload logic even runs. No separate manual step.

---

## 2. Rollback

App-layer rollback (bad admin/web release) — same workflow, older SHA, **`skip_migrate` ticked**:

```
GitHub → Actions → Deploy (prod) → Run workflow
  branch: main
  sha: <the older commit SHA to roll back to>
  skip_migrate: ✓ checked
```

This skips `build`/`retag` and redeploys whatever was already pushed under that SHA via the same
blue-green script — **the migrator never runs on a rollback**.

**Why `skip_migrate` matters:** dispatching an older `sha` *without* ticking it would still run
that older image's migrator against whatever schema is currently live. Drizzle's migrator
normally no-ops on already-applied migrations, so this is usually harmless — but it isn't the
guarantee a rollback is supposed to give. Ticking `skip_migrate` is what actually guarantees the
migrator never touches the database on rollback.

This is exactly why **every migration must stay backward-compatible with the previously-deployed
release** (`CLAUDE.md`'s database rule) — a rollback redeploys an older app image against
whatever schema the *newer* release already migrated to, and that older code must still work
against it.

For a DB-layer disaster (corruption, bad manual change — not a bad app release), see §6's "Real
disaster restore," not this section.

### 2.1 Rollback limits: goods receipts (suppliers-goods-receipt plan, S3 to S6)

**Never roll prod back to a release from before S3 (migration 0024, purchase documents and goods
receipts) once any goods receipt exists** — check first with
`select count(*) from goods_receipts;` (read-only). The schema stays compatible, but the old
code does not know about receipts: its `/purchases` list shows every ledger row a receipt wrote
as an ordinary purchase, with the old **Batalkan** (void) button. That button voids the ledger
row and takes the stock out, but leaves the receipt itself un-reversed, so the purchase document
keeps saying the goods were received while the stock and its value are gone. Nothing flags the
mismatch afterwards, and there is no clean way to repair it from the UI.

The safe alternative is to **roll forward with a fix**: revert or patch the bad change on `dev`,
let it deploy to dev, fast-forward `main`, and run a normal deploy (§1). If the bad release must
come down immediately, roll back only to a SHA that is S3 or later.

**Rolling back from S4 (migration 0025, production output receipts) to S3 is safe**, with two
things to know while the older release is live:

- Batches posted under S4 that are still waiting for their output cannot be received: S3 has no
  "Terima hasil". Their output stays out of stock until you roll forward again; nothing is lost.
- A batch **posted** while S3 is live goes back to the old behaviour (stock added at posting).
  After rolling forward, S4 counts those at-posting rows as received, so the batch page shows it
  fully received and nothing is counted twice. Only the production list's "Penerimaan hasil"
  column may still say "Belum diterima" for such a batch (the stored status was not backfilled);
  the batch's own page is correct.

**Rolling back from S5 (migration 0026, defect stock / rejects at receipt) to S4 is safe only
while no receipt line has a reject.** Check first with
`select count(*) from goods_receipt_items where qty_rejected <> 0;` (read-only). The schema
stays compatible, but S4 ignores `qty_rejected`: it treats rejected units as still outstanding,
so they could be received a second time, and its **Batalkan penerimaan** reverses the good units
but leaves that receipt's rejects in defect stock. If the count is not 0, roll forward with a fix
instead, or reverse those receipts on S5 first and then roll back.

**Rolling back from S6 (migration 0027, defect dispositions) to S5 is safe.** S5 already counts
returns to the supplier as re-opened outstanding (a replacement can still be received, also on a
re-opened document) and refuses to reverse a receipt whose defects were returned or released.
While S5 is live nobody can return, release or reverse a defect, the line tables' "Cacat" column
shows everything that ever arrived defective (not what is still held), and the variance panels
are gone. Nothing needs repairing after rolling forward again.

### 2.2 Never run `db:seed` from an older image after 0041 (roles-staff)

Once migration `0041_staff_invites` has run on prod, **never run `src/seed.ts` from an image built
before it** (§10's command with an older `<the-deployed-sha>`, or after a rollback past 0041). The
older seed re-syncs the `owner` role to its old default list, which silently removes
`staff.manage` from the owner again (and prunes any permission edits a super_admin made in
**Peran & Staf**). Rolling the app itself back is fine; only the seed is the problem. If you need
§10 after a rollback, run the seed from the current `main` image instead.

---

## 3. Changing an env value

Env files on the VPS are copies, not the source of truth — always edit on your Mac and
re-upload.

### 3.1 Edit, then upload

```bash
# On your Mac — edit whichever file needs the change (admin/web/db/backup):
$EDITOR ~/ammari-secrets/prod-admin.env

# Push all four files to the VPS (scp + chmod 600, overwrites what's there):
deploy-prod/upload-prod-env.sh
```

`upload-prod-env.sh` only prints file names and permissions — it never prints a value.

### 3.2 Recreate the ACTIVE slot container

**Redeploying the same SHA through the GitHub workflow does *not* restart anything** —
`remote-deploy.sh` checks `deployed-sha-<app>` and skips an app entirely if the target SHA
already matches. An env-file change needs an explicit, manual recreate of whichever slot is
currently active, **through `recreate-active-slot.sh`** (synced to the VPS by every deploy):

```bash
ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121
cd /opt/ammari-prod
./recreate-active-slot.sh admin
./recreate-active-slot.sh web      # also re-attaches the internal `web` alias and recreates cron
```

**Never a bare `docker compose up -d --force-recreate "web-$(cat active-slot-web)"`** (this
section said so until 2026-10-21): the floating internal `web` alias that admin's storefront
revalidation and the cron service use is attached by `remote-deploy.sh` with `docker network
connect`, and a recreated container comes back without it, so cron logs `no answer` every 5
minutes and admin's revalidation fails until the next deploy (reproduced on a local copy of the
prod compose layout). If that already happened, run `./recreate-active-slot.sh web` once.

Run only the one(s) whose env file actually changed. **This is a brief, single-slot restart, not
a blue-green flip** — there's a short gap (a few seconds, while the container restarts) during
which that one app is unavailable, unlike a routine deploy. Fine for a planned env change; don't
reach for it as a substitute for the real deploy workflow.

### 3.3 Adding a brand-new secret, without ever displaying it

```bash
# On your Mac, in the repo — a hidden prompt (read -s); the value never reaches the terminal,
# a command line or shell history:
deploy/set-env-var.sh ~/ammari-secrets/prod-admin.env NEW_KEY
# then upload + recreate as above
deploy-prod/upload-prod-env.sh
ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121 \
  'cd /opt/ammari-prod && ./recreate-active-slot.sh admin'
```

`deploy/set-env-var.sh FILE KEY < file` takes the value from a file instead (one line), and
`deploy/set-env-var.sh --check FILE KEY...` / `--same FILE_A FILE_B KEY` report set/empty/missing
or MATCH/MISMATCH without showing a value.

### 3.4 The internal cron service's secret (payment expiry sweep, retention)

Added in docs/plans/cart-checkout.md session 12. The `cron` service (pinned `curlimages/curl`,
`deploy-prod/cron/cron.sh`, `mem_limit: 32m`, no ports) POSTs `http://web:3000/api/internal/payments/sweep`
every 5 minutes, then `/api/internal/emails/dispatch` (order emails, session 13; see docs/deploy.md
"Internal cron service" for its log lines), and `/api/internal/retention` daily, through the floating `web` alias that
`remote-deploy.sh` keeps on the active slot. Caddy answers 404 for `/api/internal/*` on
`ammari.id`. `remote-deploy.sh` creates an empty `env/cron.env` when it is missing and recreates
`cron` after every web flip; with an empty secret the loop idles and the routes answer 503, so
**nothing changes in prod until the secret is set** (do it with the checkout launch, §14 of the
plan, or earlier: the sweep only acts on existing checkout orders, so it is a no-op with the flag
off).

```bash
# On your Mac, in the repo — one value, in two files, never displayed:
(umask 077 && openssl rand -hex 32 > ~/ammari-secrets/.cron-secret)
deploy/set-env-var.sh ~/ammari-secrets/prod-web.env INTERNAL_CRON_SECRET < ~/ammari-secrets/.cron-secret
deploy/set-env-var.sh ~/ammari-secrets/prod-cron.env INTERNAL_CRON_SECRET < ~/ammari-secrets/.cron-secret
deploy/set-env-var.sh --same ~/ammari-secrets/prod-web.env ~/ammari-secrets/prod-cron.env INTERNAL_CRON_SECRET
rm ~/ammari-secrets/.cron-secret
deploy-prod/upload-prod-env.sh           # uploads prod-cron.env too when it exists
ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121 \
  'cd /opt/ammari-prod && ./recreate-active-slot.sh web'   # web, its `web` alias, then cron
# ~30 s later: both lines answer 200
ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121 \
  'cd /opt/ammari-prod && docker compose logs --tail 20 cron'
```

`ERROR ... 503`: web lacks the secret or the payment provider is not configured (see the web
slot's logs); `401`: the two values differ. A rollback to a release older than session 12 makes
the cron calls answer 404 (logged as `ERROR` every 5 minutes, harmless) until the next deploy.

---

## 4. Secrets backup

`~/ammari-secrets` on your Mac is the **only** copy of every prod secret (env files, the AOP
CA/leaf, the backup encryption key). Losing this directory with no other copy means regenerating
every secret from scratch and re-deploying — and **permanently losing every existing encrypted
Postgres backup**, since `PG_BACKUP_ENCRYPTION_KEY` has no recovery path.

### 3.5 Video worker (`env/video-worker.env`)

The `video-worker` service (docs/plans/hero-carousel-and-product-video.md §3.4, §7, runbook §12)
runs the admin image at the deployed SHA (`remote-deploy.sh` sets `VIDEO_WORKER_IMAGE_TAG` and
starts it after the flips) with **its own** env file: `DATABASE_URL` (its own role, below), the
`S3_*`, `STORAGE_PUBLIC_BASE_URL` and `PRIVATE_S3_*` bucket variables, `INTERNAL_CRON_SECRET`,
`WEB_INTERNAL_URL`, `REVALIDATE_SECRET`, optionally `VIDEO_WEBM`. Never `admin.env`'s auth,
payment, email, courier or TikTok secrets (template `deploy-prod/env/video-worker.env.example`).
`prod-admin.env` additionally needs `VIDEO_WORKER_URL` and `INTERNAL_CRON_SECRET`.

1. Create the worker's database role once, on the VPS, through the migrator image exactly as for
   the app role, with `src/ops/setup-video-worker-role.ts`, `VIDEO_WORKER_DB_ROLE` and
   `VIDEO_WORKER_DB_PASSWORD` (password read from an owner-only file); it must end with `PASS`.
2. On your Mac, build `~/ammari-secrets/prod-video-worker.env` with `deploy/set-env-var.sh` for each
   name above, and compare the shared ones with `deploy/set-env-var.sh --same` against
   `prod-admin.env` (`INTERNAL_CRON_SECRET`, `REVALIDATE_SECRET`, `S3_BUCKET`, `PRIVATE_S3_BUCKET`).
3. `deploy-prod/upload-prod-env.sh` (uploads `prod-video-worker.env` when it exists), then on the
   VPS `docker compose up -d --no-deps video-worker` and `./recreate-active-slot.sh admin`.
4. Check `docker compose ps video-worker` (healthy) and `docker compose logs --tail 20 cron`.

### 4.1 Create the encrypted archive

```bash
cd ~
tar czf - ammari-secrets | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 \
  -out "ammari-secrets-backup-$(date +%Y%m%d).tar.gz.enc"
```
You'll be prompted for a passphrase (twice) — pick a strong one and store it in your password
manager, **separately** from the archive itself. Move the resulting `.tar.gz.enc` file off this
machine (a password manager's own file-attachment feature, encrypted cloud storage, or an
external drive) — never only on the Mac, never in this repo.

### 4.2 When to regenerate

Any time a file under `~/ammari-secrets` changes: after `make-prod-env.sh --force`, after
`upload-prod-env.sh` following a manual edit, after renewing the AOP leaf or origin certificate
(§9), after adding a brand-new secret (§3.3). Also periodically (e.g. quarterly) even with no
changes, just to confirm the backup medium itself is still readable.

### 4.3 Restore

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
  -in ammari-secrets-backup-YYYYMMDD.tar.gz.enc | tar xzf -
```
Prompts for the same passphrase, extracts `ammari-secrets/` into the current directory.

---

## 5. Backups

### 5.1 Schedule and layout

- **Nightly**, 02:15 Asia/Jakarta, via `pg-backup.timer` → `pg-backup.service` →
  `/opt/ammari-prod/backup/pg-backup.sh`.
- `pg_dump --format=custom` of the running `db` container (over its own unix socket — the
  Postgres password never leaves that container) → piped straight into
  `openssl enc -aes-256-cbc -pbkdf2` (never an unencrypted dump on disk) → uploaded to the
  dedicated `ammari-prod-backups` R2 bucket (§0's Backups bucket row), using its own scoped
  token, never the media bucket's credentials.
- Daily backups go to `backups/daily/<timestamp>.dump.enc`. On Sundays, the same dump is **also**
  uploaded to `backups/weekly/<timestamp>.dump.enc`.
- **Proof files** (payment proofs, notas) are copied by a second job, `proof-backup.sh`, at
  02:45 into the same bucket's `private-files/` prefix, incrementally and never pruned (§14.5).
- **Retention:** last 14 daily + last 8 weekly; older objects under those two prefixes are
  pruned on every run. The backups bucket holds nothing but these two prefixes, so there's no
  `products/*`/`content/*` to worry about pruning around, unlike the old shared-bucket layout.

### 5.2 Check the last backup

```bash
# As deploy:
cat /opt/ammari-prod/backup/last-backup-status.json
# {"timestamp": "...", "size_bytes": ..., "daily_key": "...", "weekly_key": ... }

# What actually happened on the last scheduled run:
journalctl -u pg-backup.service -n 100
systemctl list-timers pg-backup.timer --no-pager
```
(`backup-check.sh`, §6, does this same comparison automatically every morning and emails you if
either source is missing, stale, or the two disagree.)

### 5.3 Run one now

```bash
ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121
cd /opt/ammari-prod/backup
./pg-backup.sh
```
Safe to run any time — read-only against the real `db`, writes only to the bucket's `backups/`
prefix and the local status file.

### 5.4 Restore drill (routine, disposable DB)

```bash
# On your Mac, with Docker Desktop running:
deploy-prod/restore-drill-local.sh
```

Automates `docs/runbooks/restore-drill.md`'s "Drill: restore into a disposable local Postgres"
section: reads `PG_BACKUP_ENCRYPTION_KEY` and the backup-bucket `BACKUP_S3_*` credentials, both
from `~/ammari-secrets/prod-backup.env` (never printed; never `prod-admin.env`'s media-bucket
`S3_*` — see the Facts table's "Backups bucket" row), downloads the newest
`backups/daily/` object, decrypts it, restores it into a **throwaway** Postgres container
published on a random local port, prints row counts for `staff_auth_users`/`products`/
`product_variants`/`storefront_homepage_sections`/`info_pages`/`store_settings`, then removes the
container and every temp file — never touches the real `ammari` database (it never even reads a
prod `DATABASE_URL`). Pass `--object backups/daily/<key>` to restore a specific object instead of
the newest one. Run this periodically, and after any change to `pg-backup.sh`'s own dump/encrypt
format. See `docs/runbooks/restore-drill.md` for the manual step-by-step this automates, and
§11 below for the first-real-backup drill this is also used for (§4 step 20).

Waits for the disposable Postgres by polling a real query against `ammari_scratch` itself, not
`pg_isready` — the postgres/pgvector entrypoint's temporary init server can make `pg_isready`
report "ready" up to a second or so before the target database is actually guaranteed queryable
(confirmed with a real timing run during Session 9); racing `pg_restore` into that window is what
"database `ammari_scratch` does not exist" right after a successful decrypt actually means.

### 5.5 Real disaster restore (manual, owner only)

For an actual incident — data corruption, a bad manual change — **not** a normal deploy rollback
(that's §2) and never scripted into the deploy pipeline. Full procedure in
`docs/runbooks/restore-drill.md`'s "Real disaster restore" section: stop the app containers,
take a fresh backup of the current (possibly-corrupt) state first, download + decrypt the backup
you actually want, `pg_restore --clean --if-exists` into the real `db` container's volume,
confirm row counts, restart only the slots that were actually active.

---

## 6. Monitoring

Four checks: UptimeRobot (external, SaaS) plus three VPS-local scripts alerting by email via the
prod Resend key, de-duplicated to at most one alert per 12h per condition, plus exactly one
`RECOVERED:` email once a condition clears.

### 6.1 What each alert means

| Email subject | What it means | First commands to run |
|---|---|---|
| `VPS disk usage high (N% used)` | `/` is at or above 80% used. | `docker system df -v` (the email already includes a summary), then `docker image prune -a` to reclaim old image layers. **Never** `docker system prune --volumes` or anything volume-scoped — that risks the Postgres data volume. If it's genuine data growth, not Docker cruft, plan a disk upsize. |
| `Nightly backup check FAILED` | The local status file and/or the newest `backups/daily/` object is missing, stale (>26h), or the two disagree. | `journalctl -u pg-backup.service -n 100`, `docker compose exec db pg_isready`. A single missed night self-heals the next run; a **disagreement** (status file claims success, bucket doesn't show it) needs a human look. |
| `db container is not healthy` | `db` isn't running or isn't passing `pg_isready`. | Most serious of the four — the app is almost certainly down. `docker compose logs db`, `docker compose up -d db`. |
| `caddy container is not running` | The only container publishing 80/443 is down — site likely fully unreachable. | `docker compose logs caddy`, `docker compose up -d caddy`. Usually arrives with the two `/api/health` alerts below. |
| `active admin slot (admin-X) is not running` / `active web slot (web-X) is not running` | Whatever `active-slot-admin`/`active-slot-web` names isn't running. | Likely a crash outside a deploy. `docker compose logs admin-X`/`web-X`, `docker compose up -d admin-X`/`web-X`. |
| `admin /api/health failed through Caddy` / `web /api/health failed through Caddy` | A request through Caddy's internal `:8081`/`:8080` listener to `/api/health` didn't return 200. | Check that app's own container logs, or `caddy/active-upstream.caddy` points at a running container. If this fires **alone** (no container alert), the container is up but the app inside is unhealthy. |
| `RECOVERED: ...` | The named condition has cleared. | Nothing required. If one never arrives after a fix, re-run that check by hand (below) to confirm it now passes. |

### 6.2 `send-test-alert.sh`

Confirms the Resend email leg works at all — does **not** run any real check or touch dedup
state:

```bash
ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121
cd /opt/ammari-prod/monitoring
./send-test-alert.sh
```
Confirm the email arrives at both `ammariofc@gmail.com` and your own address. If it doesn't,
check `ALERT_EMAIL_TO`/`RESEND_API_KEY`/`EMAIL_FROM` in `env/{backup,admin}.env`.

### 6.3 Timer status and logs

```bash
systemctl list-timers 'disk-alert.timer' 'backup-check.timer' 'health-check.timer' 'pg-backup.timer' --no-pager

journalctl -u disk-alert.service -n 50
journalctl -u backup-check.service -n 50
journalctl -u health-check.service -n 50
```
Schedules: disk hourly, backup-check daily 09:00 Asia/Jakarta, health every 10 minutes.

To re-run any one check by hand (e.g. to confirm a `RECOVERED` after a manual fix):
```bash
cd /opt/ammari-prod/monitoring && ./disk-alert.sh    # or ./backup-check.sh / ./health-check.sh
```

### 6.4 Installing these for the first time (or after a script/unit change)

See §8 below — `backup/` and `monitoring/` are both excluded from the routine deploy sync, so
they only ever reach the VPS via a manual `scp` + install script.

### 6.5 UptimeRobot

Free tier, external to this repo entirely — set up directly in UptimeRobot's own dashboard:
- Monitor 1: HTTP(s), `https://ammari.id/api/health`, 5-minute interval.
- Monitor 2: HTTP(s), `https://admin.ammari.id/api/health`, 5-minute interval.
- Alert contact: your signup email, checked on both monitors.

This is a separate alert channel from the Resend-based emails in §6.1 — it's the one that still
works if the VPS itself is completely unreachable (the three local scripts can't alert about
their own host being down).

---

## 7. Troubleshooting

- **502 / 520 / 521 from Cloudflare.** Usually means Caddy (or an app behind it) isn't
  responding at all. `ssh` in as `deploy`, `docker compose ps` — is `caddy` running? Is the
  active admin/web slot running? `docker compose logs caddy`. A **520 specifically**, with no
  useful Caddy-side log line, often means the zone-level Authenticated Origin Pulls toggle and
  the actual cert state have drifted apart — see the next item.
- **AOP / TLS errors** (handshake failures reaching the site at all, or Cloudflare error 520
  with nothing in Caddy's own logs). Confirm the boundary is configured consistently:
  ```bash
  caddy validate --config /opt/ammari-prod/Caddyfile
  curl --resolve ammari.id:443:43.173.52.121 https://ammari.id/ -v
  ```
  The `curl` **must** fail with a TLS handshake error (`certificate_required`, curl exit 35/56) —
  never a normal HTTP response, never a 403. If it returns an actual page, the Zone-level AOP
  toggle is off while Caddy still expects a client cert, or `trust_pool` points at the wrong CA —
  stop and fix this before anything else; it means Cloudflare's reverse-proxy protections
  (including `cf-connecting-ip`-based rate limiting) can be bypassed by anyone hitting the VPS IP
  directly. Full background: `deploy-prod/cloudflare/README.md`.
- **A container reports "unhealthy" or won't start.**
  ```bash
  docker compose logs --tail 100 <service>
  docker inspect --format '{{json .State.Health}}' $(docker compose ps -q <service>) | python3 -m json.tool
  ```
- **Out of memory.** `docker stats --no-stream` to see current RSS per container. The
  blue-green flip is sequential by design specifically so at most one app ever runs two slots at
  once (peak ≈2.2 GiB against ~3.0 GiB usable) — if you see 4 app containers running
  simultaneously, something didn't stop an old slot; check `active-slot-admin`/`active-slot-web`
  against what `docker compose ps` actually shows running.
- **Disk full.**
  ```bash
  docker system df -v
  docker image prune -a      # safe — dangling/old tagged images only, per remote-deploy.sh's own retention
  ```
  **Never** `docker system prune --volumes` or `docker volume prune` — both can remove
  `caddy_data`/`caddy_config` or the Postgres data volume.
- **Migrator fails during a deploy.** The whole deploy aborts before any app container is
  touched — the old slot keeps serving. Check the GitHub Actions log for the migrator's own
  output (it prints the real Postgres error, not just "applying migrations..."), or run it by
  hand:
  ```bash
  docker run --rm --network ammari-prod_internal --env-file env/admin.env \
    ghcr.io/tangguhriyadi/ammari-migrator:<sha>
  ```
- **"Deploy (prod)" workflow isn't visible in the Actions tab.** The workflow file must exist on
  `main` — GitHub only lists `workflow_dispatch` workflows that exist on the branch you're trying
  to dispatch against (and generally on the default branch to show up in the dropdown at all).
  If you just merged the workflow into `dev`, you still need to fast-forward `main` (§1.1) before
  it appears.
- **Secrets are empty / the deploy job can't read `DEPLOY_SSH_*`.** The GitHub **environment**
  name must be **exactly** `production` (case-sensitive) — the `deploy` job's
  `environment: production` key only picks up that environment's secrets on an exact match. Also
  confirm the environment's deployment-branch rule allows `main` (it's the actual protection
  here, since required-reviewer rules aren't offered on a private repo).
- **An S3 upload (admin image upload, nightly backup, restore drill) takes 20s-2min instead of
  failing or finishing quickly.** Resolved by moving off Cloudeka entirely, see
  `docs/plans/storage-r2.md`. Kept below as history, not a current symptom: `s3-diagnose.mjs`
  remains a useful general tool, and a future provider swap might need the same diagnosis again.
  Confirmed against Cloudeka: a 7.6KB admin image upload PUT took
  113s, a 176KB backup upload took ~23s — not a network issue (IPv4 connects in ~5ms, TLS in
  ~30ms from both VPSes; the host has no AAAA record, so IPv6 isn't involved either; a plain
  `fetch()` from inside the admin container reached the same host in 1.5s). The AWS SDK for JS
  v3 (`@aws-sdk/client-s3`, pinned `3.1144.0`) and aws-cli v2 (pinned `2.27.49`) at these versions
  both default to computing/validating a flexible checksum (CRC32, streamed as an `aws-chunked`
  trailer) on every S3 request, which some S3-compatible providers mishandle — `WHEN_REQUIRED`
  checksum calculation/validation (`packages/storage/src/s3-client.ts`;
  `AWS_REQUEST_CHECKSUM_CALCULATION`/`AWS_RESPONSE_CHECKSUM_VALIDATION=when_required` for the
  aws-cli scripts) plus a 5s connect / 30s request timeout and `maxAttempts: 3` on the JS SDK
  client turns an indefinite hang into a bounded one, but **did not fully fix it on dev** — after
  deploying that fix, `[upload-timing]` still showed `s3=42056ms`/`s3=37795ms` for the same 7.6KB
  object (one ~30s timeout + a successful retry, not an actual failure). So there's a second,
  still-unconfirmed cause stacked on top of the checksum one — leading candidates: the SDK's
  `Expect: 100-continue` header (sent only for bodies ≥2MB by default — unlikely for a 7.6KB
  object, but check empirically, don't assume) and/or a stale/half-dead keep-alive socket being
  reused by the client's long-lived `https.Agent` (the working 1.5s `fetch()` test used a fresh
  connection, not a reused one).
  - **Diagnostic:** `packages/storage/scripts/s3-diagnose.mjs` — a permanent, committed ops tool
    (not a throwaway script; also the tool used to confirm R2's latency before the Cloudeka→R2
    migration, `docs/plans/storage-r2.md`, and useful again for any *future* provider swap). Reads
    `S3_*` from its environment, times 3 PUT+DELETE cycles of an 8KB object under
    `healthcheck/_diag/` for 4 client configs (A: current prod config; B: A + no
    Expect:100-continue; C: B + keepAlive disabled; D: a raw signed PUT via `fetch`, bypassing the
    AWS SDK's HTTP handler entirely, as a baseline), and reports min/avg/max ms plus whether
    `Expect: 100-continue` was ever sent and whether a `100 Continue` was ever received. Never
    prints credentials, and always deletes the objects it writes — it cleans up after itself even
    on a failed PUT (best-effort `DELETE` in a `finally`), so it never leaves diagnostic objects
    behind in the bucket. Plain Node, no `tsx` needed.

    The deployed admin container only has the Next standalone build (no monorepo source, no
    `pnpm`), so running the real `@ammari/storage` package's copy of this script means copying it
    in under its real package path first — not flattening it into `apps/admin/` — so it resolves
    `@aws-sdk/client-s3`/`@smithy/node-http-handler` via the image's hoisted root
    `node_modules/`, the same dependency the app's own uploads use, instead of a one-off copy.
    Creating that new `packages/storage/scripts/` directory under `/app` needs **root** — `/app`
    itself (as opposed to the specific subpaths the Dockerfile `COPY --chown`s) is owned by
    `root`, not the `nextjs` user `docker compose exec` runs as by default:
    ```bash
    # From your Mac, repo root — works against either VPS; swap deploy@<host> and the container
    # name for the one you're diagnosing (prod: deploy@<prod-vps-host>, container
    # "ammari-prod-admin-<active-slot>"; dev: deploy@<dev-vps-host>, container "ammari-admin-1").
    scp packages/storage/scripts/s3-diagnose.mjs deploy@<vps-host>:/tmp/s3-diagnose.mjs
    ssh deploy@<vps-host>
    docker compose exec --user root <admin-container> mkdir -p /app/packages/storage/scripts
    docker cp /tmp/s3-diagnose.mjs <admin-container>:/app/packages/storage/scripts/s3-diagnose.mjs
    docker compose exec --user root --workdir /app/packages/storage <admin-container> \
      node scripts/s3-diagnose.mjs
    ```
    This inherits the container's real `S3_*` env (from `env/admin.env`) by default — to point it
    at a *different* bucket/provider instead (e.g. benchmarking a candidate R2 bucket before
    cutover, without touching the container's own env file), override on the command line:
    ```bash
    docker compose exec --user root --workdir /app/packages/storage \
      -e S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com -e S3_REGION=auto \
      -e S3_BUCKET=ammari-diag -e S3_ACCESS_KEY_ID=... -e S3_SECRET_ACCESS_KEY=... \
      <admin-container> node scripts/s3-diagnose.mjs
    ```
    If it fails with `Cannot find module '@aws-sdk/client-s3'` or `'@smithy/node-http-handler'`,
    Next's standalone output-file-tracing didn't carry one of them into the image the way it does
    for every other non-`sharp` runtime dependency (see the admin `Dockerfile`'s own comment on
    `sharp` for why that one specific exception exists) — report that back rather than trying to
    work around it from inside the container.
  - If **B** comes back fast and **A** doesn't: the fix is adding `expectContinueHeader: false`
    to the `S3Client` constructor options in `packages/storage/src/s3-client.ts` (alongside the
    existing `requestChecksumCalculation`/`responseChecksumValidation`), with a unit test
    asserting it the same way the existing checksum-mode test does.
  - If **C** comes back fast and **B** doesn't: the fix is disabling `keepAlive` on the S3
    client's `httpsAgent`, which trades a small per-request TCP+TLS handshake cost for never
    reusing a connection Cloudeka may have silently dropped.
  - If **D** is fast but **A/B/C** all still stall: the problem is specific to the AWS SDK's own
    Node HTTP handler, not Cloudeka or the network — point more precisely at whichever of
    `@smithy/node-http-handler`'s request/socket/keep-alive machinery remains after B+C.
  - Keep the `[upload-timing]`/`[image-resize]` logs regardless of which variant turns out to be
    the fix — they're what originally surfaced the "checksum fix alone wasn't enough" finding and
    are the first thing to check if this resurfaces differently later.

---

## 8. Updating `backup/` or `monitoring/` scripts on the server

Both directories are **excluded from the routine deploy rsync** (`.github/workflows/
deploy-prod.yml`'s excludes) on purpose — so a normal app deploy can never silently overwrite a
check script, `last-backup-status.json`, or the alert-dedup state under `monitoring/state/`. They
only ever reach the VPS via a manual `scp`, run by you.

### 8.1 Copy the files over

From your Mac, as yourself (only needed once, and again any time a script/unit file under either
directory changes):

```bash
scp -i ~/ammari-secrets/ammari_prod_deploy_key -r deploy-prod/backup \
  deploy@43.173.52.121:/opt/ammari-prod/
scp -i ~/ammari-secrets/ammari_prod_deploy_key -r deploy-prod/monitoring \
  deploy@43.173.52.121:/opt/ammari-prod/
```

### 8.2 When an install script must be re-run (as `ubuntu`, with sudo)

If you only changed a `.sh` script's own body, systemd just runs whatever's on disk the next time
its timer fires — nothing else to do. If you changed a `.service`/`.timer` **unit file** (a new
schedule, a new check added), systemd needs to be told about it:

```bash
ssh ubuntu@43.173.52.121
cd /opt/ammari-prod/backup && sudo ./install-backup-timer.sh
cd /opt/ammari-prod/monitoring && sudo ./install-monitoring.sh
```
Each install script runs `systemctl daemon-reload` + `systemctl enable --now` on its own timers
and prints their next scheduled run. `install-monitoring.sh` also (re-)creates
`monitoring/state/`, owned by `deploy`.

After either install, switch back to (or SSH in as) `deploy` (no sudo) and confirm delivery still
works: `cd /opt/ammari-prod/monitoring && ./send-test-alert.sh` (§6.2).

### 8.3 One-time switch: backups move to their own R2 bucket (`docs/plans/storage-r2.md` Session 2)

`pg-backup.sh`/`backup-check.sh` now read `BACKUP_S3_*` from `env/backup.env` only — they no
longer load `env/admin.env` at all. Do this once, in order:

1. **On your Mac:** `$EDITOR ~/ammari-secrets/prod-backup.env` and add/fill:
   `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION`, `BACKUP_S3_BUCKET` (the non-secret values are
   already correct in `deploy-prod/env/backup.env.example` — copy them across if this file
   predates this change), and `BACKUP_S3_ACCESS_KEY_ID`/`BACKUP_S3_SECRET_ACCESS_KEY` from
   `~/ammari-secrets/r2-backups-access-key` / `r2-backups-secret-key` (paste the values with your
   editor — never `cat`/`echo` them to a terminal).
2. **Upload the env file:** `deploy-prod/upload-prod-env.sh` (pushes all four files; only
   `backup.env` actually changed).
3. **Copy the updated scripts:** §8.1 above (`scp` both `deploy-prod/backup` and
   `deploy-prod/monitoring`) — `pg-backup.sh` and `backup-check.sh` themselves changed in this
   session.
4. **Verify, in order, before trusting the nightly timer with it:**
   ```bash
   ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121
   cd /opt/ammari-prod/backup && ./pg-backup.sh          # one manual backup against the new bucket
   cat last-backup-status.json                            # confirm it succeeded
   cd /opt/ammari-prod/monitoring && ./backup-check.sh    # confirm it agrees (local file + bucket listing)
   exit
   # On your Mac:
   deploy-prod/restore-drill-local.sh                      # confirms a backup from the new bucket actually restores
   ```
   Only after all three pass does the nightly `pg-backup.timer`/daily `backup-check.timer` need
   no further action — they already run the scripts now on disk.
5. The old Cloudeka bucket's existing `backups/` objects are untouched by this switch (nothing
   deletes them) — leave them until `docs/plans/storage-r2.md`'s "Decommissioning Cloudeka" step,
   in case a restore drill against one of them is ever needed before that.

---

## 9. Renewals calendar

| What | Expires | Rotation procedure |
|---|---|---|
| GHCR access token (classic PAT, `read:packages`, used for `docker login ghcr.io` as `deploy`) | **~Oct 2027** (1-year token) | GitHub → Settings → Developer settings → Personal access tokens → generate a new one, same `read:packages` scope. On the VPS, as `deploy`: `echo "<new PAT>" \| docker login ghcr.io -u <github-username> --password-stdin`. |
| Cloudflare zone-level AOP leaf cert (`client.pem`/`client.key`, uploaded to Cloudflare) | **2036** | `deploy-prod/cloudflare/README.md` §3 — reissue a new leaf from the **same CA** (never regenerate the CA itself for a routine renewal), re-upload both halves to Cloudflare's Zone-level AOP slot, re-verify with the §4 `curl --resolve` check. **No Caddy config change needed** — `trust_pool` trusts the CA, not the specific leaf. Cloudflare's own dashboard also emails expiry reminders ahead of this date — don't rely on that being the *only* reminder. |
| Cloudflare origin certificate (`caddy/certs/origin.{pem,key}` — Caddy's TLS identity *to* Cloudflare) | **~2041** (15-year validity) | `ammari.id` zone → SSL/TLS → Origin Server → Create Certificate (same hostnames: `ammari.id`, `www.ammari.id`, `admin.ammari.id`) → replace `/opt/ammari-prod/caddy/certs/origin.{pem,key}` on the VPS (`chmod 600` the key) → `docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile`. |
| Resend API key (`ammari-prod`) | No expiry | Only rotate if leaked: Resend dashboard → create a new key, revoke the old one. Then §3: edit `RESEND_API_KEY` in both `~/ammari-secrets/prod-admin.env` and `prod-web.env`, `upload-prod-env.sh`, then `./recreate-active-slot.sh admin` and `./recreate-active-slot.sh web` on the VPS (§3.2). |
| Google OAuth client secret | No expiry | Only rotate if leaked: Google Cloud Console → Credentials → reset secret. Then §3: edit `GOOGLE_CLIENT_SECRET` in both prod env files, upload, then `./recreate-active-slot.sh admin` and `web` (§3.2). |

---

## 10. Bootstrap/seed of staff accounts

The first `super_admin` is already seeded (`docs/plans/prod-deploy.md` §4 step 15). This section
is for if you ever need to seed another one by hand — e.g. a fresh environment, or recovering
from losing every staff account.

Unlike dev (a direct connection to a managed database), the migrator container here needs to
join the compose network to resolve the `db` hostname inside `admin.env`'s `DATABASE_URL`:

```bash
ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121
cd /opt/ammari-prod
docker run --rm --network ammari-prod_internal --env-file env/admin.env \
  -e SEED_SUPER_ADMIN_EMAIL="you@example.com" -e SEED_SUPER_ADMIN_NAME="Your Name" \
  ghcr.io/tangguhriyadi/ammari-migrator:<the-deployed-sha> \
  node_modules/.bin/tsx src/seed.ts
```

**This inserts, it never updates** — `INSERT ... ON CONFLICT (email) DO NOTHING`, keyed on
`staff_users.email`. Re-running it for an email that's already seeded (even under a different
role env var) is a silent no-op: no new row, no update, and the script prints nothing to flag the
conflict.

**Use an image from 0041 (roles-staff) or later.** An older image's seed resets the owner role's
permissions (see §2.2).

**The owner's own personal account** (role `owner`, not `super_admin`) is deliberately **not**
seeded this way — create it later, once logged in as `super_admin`, through the admin UI's
`/roles-staff` page. That's also the right tool for correcting anyone's role/name after the fact
— re-running this seed script with different values for an existing email won't do it (see
above).

---

## 11. Go-live verification

`docs/plans/prod-deploy.md` §7's "Go-live checklist" and "Pre-submission content checklist" are
automated into one script, run by hand from your Mac — no agent session has touched the real
VPS/Cloudflare settings, and this script doesn't either, it only observes:

```bash
deploy-prod/go-live-check.sh
```

Prints one `PASS`/`FAIL`/`WARN`/`SKIP` line per check plus a summary, and exits non-zero if any
check `FAIL`ed. `WARN` means inconclusive (a network/connection error kept a check from
confirming anything either way), never treated as a pass. Never prints a secret value. Two
groups of checks:

- **External** (curl/nc, no SSH) — against the real `https://ammari.id`/`https://admin.ammari.id`
  and the public R2 endpoints, exactly as a visitor/bot/payment-gateway reviewer or a port scan
  would see them: both hosts return 200 and `/api/health` is ok; direct-to-origin TLS to
  `43.173.52.121` is rejected (Authenticated Origin Pulls); `www.ammari.id` 301s to the apex with
  path+query kept; `/robots.txt` allows indexing; `/api/test/*` 404s on both hosts;
  `/api/revalidate` 404s on the public web host; HSTS/`X-Content-Type-Options`/`Referrer-Policy`/
  frame-protection headers are present with no stray `X-Robots-Tag: noindex`; the prod backups
  bucket stays private: an anonymous GET of a nonexistent key, and an anonymous listing of the
  real `backups/daily/` prefix, must both come back non-2xx with no object-listing XML
  (`<Contents>`/`<Key>`) in the body (R2 may deny with 400/401/403, not Cloudeka's old 403, so the
  exact code doesn't matter, only "not 2xx, no listing leaked"); the media bucket's custom domain
  (`img.ammari.id`) must not list objects at its root, and a `HEAD` on a nonexistent key there
  returns 404; the PDP's CTA is WhatsApp (not "Tambah ke keranjang") if at least one product is
  published yet (**`SKIP`**, not `FAIL`, on a brand-new catalog with nothing published).

  `:8080`/`:8081`/`:5432` "closed from outside" is also checked via `nc`, but ONLY after a
  **control probe**: `nc -z` against a random, definitely-unused high port on `43.173.52.121`
  first. If even that "connects," this network intercepts/accepts outbound TCP regardless of
  destination port (a captive portal, transparent proxy, or similar — confirmed happening on a
  real run: `nc` reported 8080/8081/5432 all reachable while `ss -tlnp` on the VPS itself showed
  only 22/80/443 public) — in that case all three port checks report **`SKIP`** with that
  explanation instead of a false `FAIL`, and the SSH-side authoritative check below is what
  actually verifies port exposure that run.

- **SSH** (as `deploy`, no sudo, via `~/ammari-secrets/ammari_prod_deploy_key` — skipped, not
  failed, if that key isn't on this machine, or pass `--skip-ssh`): `db`/`caddy`/the active
  admin and web slot containers are running (and `db` passes its healthcheck); the internal
  `:8080`/`:8081` health endpoints respond through Caddy; **an authoritative listening/
  published-port audit** — `ss -tln` (no sudo needed; falls back to parsing `/proc/net/tcp{,6}`
  directly if `ss` isn't installed) must show nothing listening on a non-loopback address except
  22/80/443, and `docker ps` must show no container publishing a host port other than caddy's
  80/443 — this is the ground truth the external nc-based checks above can't always give you;
  `STOREFRONT_CART_ENABLED=false` and `DEPLOY_ENV=production` in `env/web.env` (prints these two
  `key=value` pairs — both are non-secret flags, never a credential); no `NODE_ENV` or
  `E2E_TEST_LOGIN` key exists in any of the four env files (prints only the key **name** if one
  is ever found, never a value); the four monitoring timers (§6) are active, with their next
  scheduled run; the last backup is under 26h old; disk and memory usage (printed as `INFO`, not
  a pass/fail — `disk-alert.timer` is what actually pages on high usage).

  Each of these checks is independent: if the SSH connection drops or the remote script's output
  is incomplete for any reason, every affected check reports its **own** `FAIL` with a specific
  reason ("no data from the VPS for env/web.env (remote output missing — truncated run?)", etc.)
  instead of one opaque "didn't complete" message hiding the rest. This matters because of a bug
  found on a real run (Session 9): the remote script is piped to `bash -s` over SSH's own stdin,
  and `docker compose exec` — even with `-T` — always attaches/forwards the caller's stdin to the
  hijacked exec connection (`-T` only disables the pseudo-TTY), which silently drained the rest
  of the not-yet-executed script text with no error the moment it ran. Fixed by redirecting that
  call's stdin from `/dev/null`; see the comment at the top of the remote script in
  `deploy-prod/go-live-check.sh` for the full explanation.

Run it any time after a deploy, and definitely as part of go-live (`docs/plans/prod-deploy.md`
§4 step 18 onward) and before submitting to the payment gateway. The security headers checked
here (HSTS/`X-Content-Type-Options`/`Referrer-Policy`/`X-Frame-Options`/`Permissions-Policy`) are
set in `deploy-prod/caddy/Caddyfile` (and `deploy/caddy/Caddyfile` for dev) — see §12.

## 12. Security headers

Set in Caddy, not in either app's `next.config.ts` (confirmed neither sets any of these — see
`deploy-prod/caddy/Caddyfile`'s own comment), on every public site block (never the internal-only
`:8080`/`:8081` health listeners, where they'd be meaningless):

| Header | Value | Differs per host? |
|---|---|---|
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | No |
| `X-Content-Type-Options` | `nosniff` | No |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | No |
| `X-Frame-Options` | `SAMEORIGIN` on `ammari.id` (nothing frames web today, but same-origin framing stays available for later), `DENY` on `admin.ammari.id` (admin is never framed, by itself or anyone else) | Yes |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=()` on both — no map-pin/checkout geolocation feature exists in code or `docs/plans/*.md` yet; flip `geolocation=()` to `geolocation=(self)` on web, and only web, if that ships later | No (for now) |
| `Server` | removed (`-Server` — Caddy sets `Server: Caddy` by default) | No |

No `Content-Security-Policy` yet — deliberately deferred; add it as its own follow-up once the
real set of script/style/image origins is known.

Each of these is defined as a reusable snippet (`web_security_headers`/`admin_security_headers`/
`www_security_headers`) imported **twice** in its site block: once for the normal response path,
and again inside a `handle_errors` block. This isn't redundant — confirmed empirically (local
`caddy run` against a deliberately-unreachable upstream, pinned `caddy:2.10.2`): a plain `header`
directive does **not** reliably survive a reverse_proxy failure (502) on its own — Caddy's
built-in error-response path re-adds `Server: Caddy` and drops the rest on that path specifically
— so without the second import inside `handle_errors`, an upstream outage would serve exactly the
one response a reviewer/scanner is most likely to see without any of these protections.

Reaching the server: see §1.5 for how a Caddyfile-only change (no admin/web image change) still
gets reloaded on the normal deploy workflow, and §1.6 for why that reload is actually trustworthy
(the single-file-bind-mount bug this headers change originally ran into on dev).

## 13. Release: suppliers and goods receipt

The first prod deploy of `docs/plans/suppliers-goods-receipt.md` (S1 to S7). Prod's last applied
migration before this release is `0021`, so **one deploy applies 0022 to 0027 together**. S7
adds no migration. Every one of the six is additive (new tables, nullable or defaulted columns,
widened CHECK/index predicates, new triggers on new tables), so the release that is live on prod
today keeps working against the migrated schema. That is what makes the rollback rules in §13.5
possible at all.

### 13.1 Migrations

| Migration | Session | What it does |
|---|---|---|
| `0022_glossy_pepper_potts` | S1 | New `suppliers` table (name `citext` unique, optional kinds, phone, address, bank details, notes, `is_active`). |
| `0023_faulty_loki` | S2 | `cost_components.default_supplier_id` and `production_batch_costs.supplier_id` + `supplier_name` snapshot (nullable, pair CHECK, indexed RESTRICT FKs). |
| `0024_watery_aaron_stack` | S3 | `purchases`, `purchase_items`, `goods_receipts`, `goods_receipt_items`; the trigger that freezes a purchase line once it has a receipt; `goods_receipt` / `goods_receipt_item` added to the ledger ref-type CHECKs; `supplier_id` on `accessory_movements` and `fabric_stock_movements` plus a unique index so one receipt line can post only once; the `inventory.receive` permission row and its grants (§13.2). |
| `0025_production_receipts` | S4 | `production_batches.receipt_status` (default `pending`) plus close columns and CHECKs; `stock_movements_type_ref_unique_idx` re-created with `goods_receipt_item` added; **backfill**: every already-posted batch is set to `received` (its stock was added at posting under the old rule). Idempotent. |
| `0026_defect_movements` | S5 | `defect_movements` (defect stock ledger) with its immutability trigger; `goods_receipt_items.qty_rejected` (default 0); the composite-FK targets on `purchase_items` and `production_batch_items`. |
| `0027_defect_dispositions` | S6 | Re-open columns (`reopened_at`, `reopened_by_staff_user_id`, `reopen_reason`) on `purchases` and `production_batches`; the `check_defect_reversal_matches` trigger; composite FKs tying a reject to its own source line. |

Prod has no products and no purchases yet, so the 0025 backfill and every FK validation run over
empty or near-empty tables.

### 13.2 Permissions

- **New:** `inventory.receive` (post a goods receipt, purchase or production output, including
  "Ditolak (cacat)"). Migration 0024 grants it to **`super_admin` and `owner`** only.
- **Reused, unchanged:** `inventory.view` (Supplier, Pembelian, Penerimaan, Stok cacat read),
  `inventory.manage` (supplier master, purchase documents, Tutup pesanan / Tutup batch,
  Batalkan penerimaan, Kembalikan, Pelepasan, Batalkan on a defect row), `production.manage`
  (batch pages, Terima hasil page), `finance.view_profit` (every value, proceeds and variance
  figure), `stock.view` (finished-goods defect section).
- Any **custom role** created on prod through the admin UI does not get `inventory.receive`
  automatically. If someone other than an owner/super_admin should receive goods, add it to
  their role after the deploy. To see which roles have it (read-only, same `psql` recipe as
  §13.5):
  `select r.key from role_permissions rp join roles r on r.id = rp.role_id join permissions p on p.id = rp.permission_id where p.key = 'inventory.receive';`

### 13.3 Pre-deploy checklist

1. The exact SHA you will deploy is on `dev`, has auto-deployed to dev, and the smoke test in
   §13.4 passed **on dev**.
2. You have decided R1 and R2 in `docs/plans/suppliers-goods-receipt.md` §10 (fix first, or
   ship knowingly). Neither blocks the first deliveries; both only matter once defects are
   returned across several purchases of the same item, or two people act in the same second.
3. Unit, e2e, typecheck, lint and build are green for that SHA (the S7 sweep; the
   `apps/web` homepage deploy-regression test included).
4. **Fresh backup:** run one now (§5.3) and confirm it landed (§5.2). Do not rely on last
   night's.
5. **Migration dry run against that backup**, on your Mac with Docker Desktop running, from a
   checkout of the SHA you will deploy (`git checkout <sha> && pnpm install`):
   ```bash
   deploy-prod/restore-drill-local.sh --migrate
   ```
   It restores the newest `backups/daily/` object into a throwaway Postgres (never the real
   `ammari` database, never prod), applies this checkout's migrations with the same
   `src/migrate.ts` the deploy pipeline's migrator runs, prints the newest applied migrations,
   and deletes everything. Pass `--object backups/daily/<key>` to use the backup from step 4 if
   it is not the newest. **Required:** `Migrations applied successfully.` followed by
   `==> Restore drill complete`. Any failure: do not deploy; the migrator's own error is printed
   above it.
6. Deploy normally (§1.1 to §1.4). Do not tick `skip_migrate`.

### 13.4 Post-deploy smoke test (admin, logged in as the owner)

Read-only first:

1. The menu shows **Supplier** under "Data Master" and **Penerimaan** under "Operasional".
2. `/suppliers`, `/purchases`, `/receipts`, `/stock/defects` and `/production` each open (no
   403, no error page). `/receipts` shows "Belum ada penerimaan".
3. On a posted batch from before this release (if any), "Penerimaan hasil" says "Diterima
   lengkap" and no "Terima hasil" button is offered (the 0025 backfill).

Then one write that moves no stock:

4. Create a supplier named `Tes rilis`. Create a purchase for it with one accessory line.
   Confirm it lists as "Dipesan". Open it, "Tutup pesanan" with reason `Tes rilis`: it becomes
   "Dibatalkan" (nothing arrived), and stock is unchanged. Deactivate the `Tes rilis` supplier.
   Both stay in the audit log, by design (nothing here is ever hard-deleted).

The first real receipt (the next delivery) is the stock-moving check: after "Terima barang",
the stock list rises by exactly the accepted quantity, `/receipts` shows the receipt, and the
fabric/accessory ledger row links back to the purchase.

### 13.5 Rollback, in one place

The general rule (§2): roll back with `skip_migrate` ticked; migrations are never reversed. The
schema is compatible with every older release, but older **code** does not understand receipts.
Before rolling back, run the read-only checks below on the VPS, inside the `db` container (it
already has the user and database in its own environment; `-c` with a `select` writes nothing):

```bash
ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121
cd /opt/ammari-prod
docker compose exec db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select count(*) from goods_receipts;"'
```

| Rolling back to | Safe when | Why |
|---|---|---|
| **The release live on prod before this one** (before S1), or any SHA before S3 (0024) | `select count(*) from goods_receipts;` is **0** | Old code lists receipt-written ledger rows as ordinary purchases with the old "Batalkan" button, which voids the stock but leaves the receipt un-reversed. Not repairable from the UI. A batch posted under the new release adds no stock under the old one either: its output stays out of stock until you roll forward and receive it. If the count is not 0, **roll forward with a fix instead**. |
| S3 (from S4 or later) | always | Batches posted under S4 that still await output cannot be received until you roll forward. A batch posted while S3 is live adds stock at posting, and S4 later counts it as received. |
| S4 (from S5 or later) | `select count(*) from goods_receipt_items where qty_rejected <> 0;` is **0** | S4 ignores rejects: they would read as still outstanding and could be received twice. Otherwise roll forward, or reverse those receipts first. |
| S5 (from S6 or later) | always | Returns, releases and their reversals become unavailable; the "Cacat" column shows everything that ever arrived defective. Nothing to repair afterwards. |
| S6 (from S7) | always | S7 has no migration. Only `/receipts` and the new ledger links disappear. |

Only SHAs that went through dev have images in GHCR; the realistic rollback target is the release
that was on prod before this one, which is the first row. Full detail: §2.1.

### 13.6 Catatan untuk Ibu (alur kerja harian baru)

Mulai rilis ini, **stok hanya bertambah saat barang benar-benar diterima**. Mencatat pesanan
atau memposting batch belum menambah stok.

- **Posting batch** (halaman Produksi): dilakukan saat kain dan aksesoris dipotong atau
  diserahkan ke penjahit. Kain dan aksesoris langsung berkurang dan HPP per pcs dikunci, tetapi
  stok barang jadi **belum** bertambah.
- **Terima hasil** (di halaman batch): saat jahitan datang, isi jumlah pcs yang diterima per
  ukuran dan warna. Hanya jumlah ini yang masuk stok dan langsung bisa dijual. Boleh dicicil
  beberapa kali.
- **Terima barang** (di halaman pesanan pembelian): saat kain atau aksesoris dari supplier
  datang, isi jumlah yang diterima. Tanggal otomatis hari ini, boleh diganti ke tanggal
  sebelumnya. Isi "Diterima oleh" kalau yang menerima orang lain.
- **Ditolak (cacat)**: di form yang sama, isi jumlah barang yang datang rusak atau cacat.
  Barang ini masuk **stok cacat**, tidak pernah ikut dijual atau dihitung. Jumlah diterima
  ditambah ditolak tidak boleh melebihi sisa pesanan.
- **Kembalikan** (Kembalikan ke supplier / Kembalikan ke penjahit): kalau barang cacat ditukar,
  catat pengembaliannya. Sisa pesanan terbuka lagi sebanyak itu, lalu barang penggantinya
  diterima lewat "Terima barang" atau "Terima hasil" seperti biasa.
- **Pelepasan**: kalau barang cacat tidak ditukar, lepaskan lewat **Lelang** (isi hasil
  penjualannya), **Hibah** (diberikan, Rp 0) atau **Dibuang/Dimusnahkan** (Rp 0). Catatan wajib
  diisi.
- **Tutup** (Tutup pesanan / Tutup batch): kalau sisanya memang tidak akan datang, tutup dengan
  alasan. Stok tidak berubah. Pesanan yang tidak pernah menerima apa pun tercatat "Dibatalkan".
- **Penerimaan** (menu baru): daftar semua penerimaan, bisa disaring per sumber, supplier,
  tanggal dan status.
- Saat **Hitung stok**, hitung hanya barang yang bisa dijual. Barang cacat jangan ikut dihitung,
  dan barang yang sudah datang tapi belum diterima di sistem harus di-"Terima hasil" dulu, bukan
  dikoreksi lewat hitung stok.
- Salah catat? Jangan dihapus. Pakai **Batalkan penerimaan** atau **Batalkan** di baris yang
  salah, lalu catat ulang.

---

## 14. Release: supplier payments with proof (private bucket, nightly proof backup)

The first prod deploy of `docs/plans/purchase-payments.md` (S1 to S5). Prod is on `d5c654b`, so
this deploy applies `0037_product_types` and `0038_supplier_payments` together. 0038 is additive
only (three new tables, triggers on those new tables, the `supplier_payments.manage` permission
and its grants to `super_admin` and `owner`); the live release never reads them, so rollback
stays safe (§14.7).

Proof files (payment proofs, supplier notas) never go into the media bucket, which is public as a
whole. They live in a **separate private bucket** and are only ever served through the admin's
`/api/private-files/<id>`, which checks the permission on every request. Without the bucket env
the app still boots and everything else works; only "Catat pembayaran" and "Lampirkan nota"
refuse with **"Penyimpanan bukti belum dikonfigurasi."**

Do §14.1 to §14.4 **before** the release reaches prod (dev first, docs/deploy.md "Private proof
storage"), then §14.5 and §14.6 after it. The secret rules are the ones in
`docs/launch/checkout-dev.md`: a secret goes from the dashboard into a file under
`~/ammari-secrets/` with `pbpaste` or a hidden prompt, and is never typed on a command line,
`echo`ed or `cat`ed.

### 14.1 Cloudflare: buckets (R2 dashboard → R2 Object Storage → Create bucket)

1. Create **`ammari-dev-private`** and **`ammari-prod-private`**. Location: automatic, Standard
   storage class.
2. On each, open **Settings → Public access** and leave it closed: **no Custom Domain**, and
   **R2.dev subdomain: Disabled** (never "Allow Access"). These buckets must never be public.
3. Optional hardening, prod only: **Settings → Bucket lock rules → Add rule**, whole bucket,
   retention **indefinite**. Then nobody, not even someone holding the token, can delete or
   overwrite a proof. It works with this design (keys are never reused); it also means a test
   object can never be removed, so add it after §14.6.

### 14.2 Cloudflare: tokens (R2 → Manage API tokens → Create Account API token)

Create three tokens. For each: **Specify bucket(s)** with exactly the one bucket named, TTL
forever. The dashboard shows the Access Key ID and Secret Access Key **once**.

| Token name | Permission | Bucket | Save as (`~/ammari-secrets/…`) |
|---|---|---|---|
| `ammari-dev-private` | Object Read & Write | `ammari-dev-private` | `r2-dev-private-access-key`, `r2-dev-private-secret-key` |
| `ammari-prod-private` | Object Read & Write | `ammari-prod-private` | `r2-prod-private-access-key`, `r2-prod-private-secret-key` |
| `ammari-prod-private-readonly` | **Object Read only** | `ammari-prod-private` | `r2-prod-private-readonly-access-key`, `r2-prod-private-readonly-secret-key` |

The read-only one is for the nightly proof backup on the VPS (A7): the backup host can read
proofs, never write or delete one. Never reuse the media tokens (`r2-prod-access-key`) or the
backups token here: the media token must never see proofs, and `make-prod-env.sh` refuses a
mix-up.

### 14.3 Save the six values (Mac)

For each value: press the dashboard's **Copy** button, then run the matching line (one at a
time, the clipboard holds one value):

```bash
(umask 077 && pbpaste > ~/ammari-secrets/r2-prod-private-access-key) && pbcopy < /dev/null
wc -c < ~/ammari-secrets/r2-prod-private-access-key     # prints only a length, never the value
```

Same for `r2-prod-private-secret-key`, `r2-prod-private-readonly-access-key`,
`r2-prod-private-readonly-secret-key`, `r2-dev-private-access-key`, `r2-dev-private-secret-key`.
Or with a hidden prompt instead of the clipboard:

```bash
printf 'Paste, then Enter: '; IFS= read -rs v; printf '\n'; (umask 077 && printf '%s' "$v" > ~/ammari-secrets/r2-prod-private-secret-key); unset v
```

Then regenerate the encrypted secrets archive (§4.1).

### 14.4 Prod env: admin and backup

```bash
# On your Mac, in the repo. Edits prod-admin.env and prod-backup.env IN PLACE (backups first),
# changes only storage variables, prints key NAMES only:
deploy-prod/make-prod-env.sh --storage-only
#   prod-admin.env:  PRIVATE_S3_BUCKET / PRIVATE_S3_ACCESS_KEY_ID / PRIVATE_S3_SECRET_ACCESS_KEY: changed
#   prod-backup.env: PROOF_BACKUP_SOURCE_BUCKET / _ACCESS_KEY_ID / _SECRET_ACCESS_KEY: changed
#   ...then a checklist that must end with every line OK.
deploy/set-env-var.sh --check ~/ammari-secrets/prod-admin.env PRIVATE_S3_BUCKET PRIVATE_S3_ACCESS_KEY_ID PRIVATE_S3_SECRET_ACCESS_KEY

deploy-prod/upload-prod-env.sh
ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121 \
  'cd /opt/ammari-prod && ./recreate-active-slot.sh admin'
```

The admin reads these only when a proof is stored or viewed, so the recreate is enough (no
deploy needed), and it is harmless before the release: the old image ignores them.
`S3_ENDPOINT`, `S3_REGION` and the empty `S3_KEY_PREFIX` are shared with the media bucket. A
running admin with the vars missing or wrong does not crash; it refuses the upload with
"Penyimpanan bukti belum dikonfigurasi." and logs the env var NAMES only.

### 14.5 Install the nightly proof backup (VPS)

`deploy-prod/backup/proof-backup.sh` copies, every night at 02:45 Asia/Jakarta, each object of
`ammari-prod-private` that is not backed up yet into `ammari-prod-backups` under
`private-files/<same key>`, using the read-only token for the source and the backups token for
the destination. It never deletes or overwrites anything, re-checks that every proof has a copy
of the same size, and only then writes `backup/last-proof-backup-status.json`.
`backup-check.sh` (09:00) alerts when that file is missing or older than 26 h, once
`PROOF_BACKUP_SOURCE_BUCKET` is set.

```bash
# On your Mac: copy both script directories (§8.1; both changed in this release)
scp -i ~/ammari-secrets/ammari_prod_deploy_key -r deploy-prod/backup deploy@43.173.52.121:/opt/ammari-prod/
scp -i ~/ammari-secrets/ammari_prod_deploy_key -r deploy-prod/monitoring deploy@43.173.52.121:/opt/ammari-prod/

# On the VPS as ubuntu (sudo): installs/refreshes pg-backup.timer AND proof-backup.timer
ssh ubuntu@43.173.52.121
cd /opt/ammari-prod/backup && sudo ./install-backup-timer.sh
exit

# On the VPS as deploy: a dry run, a real run, then the morning check by hand
ssh -i ~/ammari-secrets/ammari_prod_deploy_key deploy@43.173.52.121
cd /opt/ammari-prod/backup
./proof-backup.sh --dry-run      # "N object(s) in the private bucket, N not backed up yet", copies nothing
./proof-backup.sh                # "Proof backup complete: ..."
cat last-proof-backup-status.json
./proof-backup.sh                # again: "0 new this run" (idempotent)
cd ../monitoring && ./backup-check.sh   # "(no issues)"
```

`AccessDenied` on the listing means a token is wrong or scoped to the wrong bucket (§14.2).
Three failures are deliberate and repeat every night until someone looks (the status file goes
stale and `backup-check.sh` emails):

- **"fewer than the N of the last successful run"**: the private bucket shrank. Proofs are never
  deleted, so check `PROOF_BACKUP_SOURCE_BUCKET`/the token first, then whether objects were
  removed (restore them from `private-files/`). Only if the drop is understood and accepted, move
  `last-proof-backup-status.json` aside so the next run starts a new baseline.
- **"size differs: <key>"**: a copy in `private-files/` does not match its source. The job never
  overwrites a copy, so compare the two objects by hand and, once you know the source is right,
  delete that one backup object in the R2 dashboard; the next run copies it again.
- **"unexpected key"**: an object the admin would never write (odd characters). It is skipped;
  find out where it came from, then remove or rename it in the private bucket.
Before the first proof exists the private bucket is empty and the run reports 0 objects, which
is a success. Logs: `journalctl -u proof-backup.service -n 100`. To restore one proof, copy it
back from `s3://ammari-prod-backups/private-files/<key>` to the same `<key>` in
`ammari-prod-private` (the `private_files.storage_key` column holds it).

### 14.6 Manual verification checklist (on dev first, then prod after the deploy)

1. As the owner, open a purchase, **Catat pembayaran** with a photo as Bukti bayar: the toast
   says it was recorded and the status badge changes (DP or Lunas).
2. Click the proof in "Riwayat pembayaran": it opens inside the admin, and the browser's address
   (or the image's "open in new tab") is `https://admin…/api/private-files/<id>`, never an R2 or
   `img.` URL.
3. In a private window (logged out), open that same `/api/private-files/<id>` address: it must
   land on the admin login page (the proxy redirects; the route itself answers 401), never show
   the image.
4. R2 dashboard → the private bucket → **Objects**: the file is there under
   `payment_proof/<yyyy>/<mm>/`. **Settings → Public access**: Custom Domains empty, R2.dev
   subdomain **Disabled**. This is the one property no script can check.
5. Prod only: the next morning, `cat /opt/ammari-prod/backup/last-proof-backup-status.json`
   shows today's date and `source_objects` ≥ 1; `deploy-prod/go-live-check.sh` reports every
   "private storage" line and `proof-backup.timer` as PASS.
6. `/suppliers` shows the **Total utang** column and the **Ada utang** tab for the owner; a staff
   account whose role lacks `finance.view_profit` sees neither.

### 14.7 Rollback

Same rule as §2: roll back with `skip_migrate` ticked. 0038 is additive, so the previous release
(`d5c654b`) runs unchanged against it; payments recorded meanwhile stay in the database and
reappear on roll-forward. During the rollback window: the old code does not refuse editing a
purchase below what was already paid (it shows "Lebih bayar" after roll-forward, nothing breaks),
and changing the supplier of a purchase that has a payment fails with an error page (the
database refuses it). The env vars and the proof-backup timer can stay: the old image ignores
the vars, and the backup keeps copying whatever is in the bucket. Never delete the private bucket
or its objects as part of a rollback.

### 14.8 Catatan untuk Ibu: mencatat pembayaran dengan bukti

- **Kapan:** setiap kali uang keluar ke supplier atau penjahit (DP, cicilan, pelunasan), tunai
  maupun transfer.
- **Pembelian:** buka pesanan di **Pembelian**, tekan **Catat pembayaran**. Isi **Tanggal
  bayar** (otomatis hari ini, boleh tanggal sebelumnya, tidak boleh besok), **Jumlah** (otomatis
  terisi sisa tagihan, ubah kalau baru DP), **Metode** (Tunai / Transfer), lalu **Bukti bayar**:
  foto struk/bukti transfer atau PDF. Bukti **wajib**. **Catatan** boleh dikosongkan. Tekan
  **Simpan pembayaran**.
- **Produksi:** buka batch yang sudah diposting, tekan **Catat pembayaran**, pilih **Dibayar
  kepada** (penjahit atau penyedia jasa), sisanya sama.
- Foto dari iPhone otomatis jadi JPG saat dipilih. Kalau muncul "Foto HEIC belum didukung", buka
  fotonya, simpan ulang sebagai JPG, lalu unggah lagi. Ukuran maksimal 10 MB.
- Jumlah tidak bisa melebihi sisa tagihan. Status berubah sendiri: **Belum bayar → DP → Lunas**.
- **Salah catat?** Pembayaran tidak bisa diubah atau dihapus. Tekan **Batalkan** di baris itu,
  tulis **Alasan pembatalan**, lalu catat ulang yang benar. Baris lama tetap terlihat dicoret
  dengan tanda "Dibatalkan".
- **Nota dari supplier** (kalau ada): di pesanan pembelian, **Lampirkan nota**. Tidak wajib.
- **Utang ke supplier:** menu **Supplier** menampilkan **Total utang** tiap supplier (pembelian
  dan ongkos jahit/jasa produksi), tab **Ada utang** untuk melihat yang belum lunas saja. Buka
  suppliernya untuk melihat dokumen mana saja yang belum lunas. "Lebih bayar" artinya kita sudah
  membayar lebih dari tagihan (misalnya pesanan dibatalkan setelah DP); uang kembaliannya belum
  dicatat di sistem.

---

## Related docs

- `docs/plans/prod-deploy.md` — full design and the owner's step-by-step setup checklist (§4).
- `docs/deploy.md` — the dev equivalent of this runbook; useful for comparing what's the same.
- `docs/runbooks/restore-drill.md` — full restore procedure (routine drill + real disaster
  restore).
- `deploy-prod/cloudflare/README.md` — the zone-level Authenticated Origin Pulls design in full,
  including the two-cert-pairs distinction §0's Cloudflare row only summarizes.

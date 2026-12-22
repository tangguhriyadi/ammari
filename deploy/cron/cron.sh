#!/bin/sh
# The internal cron service (docs/plans/cart-checkout.md §6.3, §11, D13), run by the `cron`
# service in this directory's docker-compose.yml from the pinned curlimages/curl image (busybox sh,
# curl, nothing else). Kept byte-identical in deploy/cron/ (dev) and deploy-prod/cron/ (prod):
# each directory is synced to its own server.
#
# Every 5 minutes: POST /api/internal/payments/sweep (the payment expiry sweep), then POST
# /api/internal/emails/dispatch (order emails: retries and staff-made changes such as "Tandai
# dikirim"). Once when the container starts and then every 24 hours: POST /api/internal/retention.
# Once when the container starts and then every 3 hours: POST /api/internal/shipping/poll (courier
# tracking, Phase K: re-reads open shipments within the daily Biteship read budget and flags stale
# ones; docs/plans/cart-checkout.md decision 48).
# Every 15 minutes (the first call 30 s after start): POST /api/internal/accounting/posting (the
# accounting posting run, docs/plans/accounting.md §2 and Session 12: reads source records, writes
# journals only; the same run as admin's "Posting sekarang", under the same run lock).
# Every 5 minutes: POST /api/internal/tiktok/sync (TikTok Shop, docs/plans/tiktok-shop-integration.md
# §9: due connection events, token refresh, the webhook inbox and the order reconciliation poll; and the
# stock push's retry drain, docs/plans/tiktok-stock-sync.md S2). While TikTok is not configured (503) it is
# retried hourly, not every tick.
# Every hour (the first call about 30 s after start): POST /api/internal/analytics/rollup (visitor
# analytics, docs/plans/visitor-analytics.md §5.3: rebuilds the daily rollups of the last 3 days and
# yesterday, and deletes finished days' salts). A failed call is retried on the next 5-minute tick.
# Every 60 seconds, in a loop of its own: POST http://video-worker:3000/api/internal/videos/process
# (the video transcode queue, docs/plans/hero-carousel-and-product-video.md §3.3), straight at the
# video worker (the admin image run with VIDEO_WORKER=on). Logged only when it did something or failed.
# All straight at the web
# container over the internal Docker network (`web` is the dev service name and prod's floating
# alias for the active slot, deploy-prod/remote-deploy.sh point_web_alias), never through Caddy,
# which answers 404 for /api/internal/* on the public hosts.
#
# Authenticated with INTERNAL_CRON_SECRET from env/cron.env (the same value as in env/web.env).
# Without it the service idles and says so once; the web routes also refuse every call while
# their own copy is missing, so nothing runs until both are set. The secret goes to curl through
# a header file readable only by this container's user, never on a command line.
#
# Never two runs at once: this loop waits for each call to finish (curl --max-time) before
# sleeping, and the web routes take a Postgres advisory lock per job, so a second caller (a prod
# slot flip, a manual call) is skipped rather than racing the first.

set -u

TARGET="http://web:3000"
SWEEP_EVERY=300
RETENTION_EVERY=86400
# Accounting posting (docs/plans/accounting.md Session 12). The run re-checks every source; at
# today's volume it takes seconds. Its max time stays below SWEEP_EVERY so a slow run delays the next
# sweep by at most that long (the web route keeps running after curl gives up, holding the cron
# lock, so the sweep is then skipped once with `skipped: running` rather than racing it).
POSTING_EVERY=900
POSTING_MAX_TIME=240
# This many failed posting runs in a row (about 45 minutes) logs an ALERT line on every further one.
POSTING_ALERT_AFTER=3
# Below SWEEP_EVERY; the sweep itself stops starting new orders after 4 minutes.
SWEEP_MAX_TIME=280
# The email pass stops starting new orders after 150 seconds; each send times out after 10.
EMAILS_MAX_TIME=240
# This many failed email passes in a row logs an ALERT line on every further failure (emails not
# configured, or the email provider down for 15 minutes).
EMAILS_ALERT_AFTER=3
RETENTION_MAX_TIME=600
# A failed retention run is retried after an hour, not a day.
RETENTION_RETRY_AFTER=3600
# Courier tracking poll (decision 48). Not retried early when it answered: a used-up daily read
# budget (429) or Biteship being down (502) is not fixed by asking again sooner, and webhooks still
# arrive. No answer at all (web restarting during a deploy) is retried after POLL_RETRY_AFTER.
POLL_EVERY=10800
POLL_RETRY_AFTER=600
# The poll stops starting new reads after 150 seconds; a read takes at most about 20 (one retry).
POLL_MAX_TIME=240
# This many failed sweeps in a row (15 minutes) logs an ALERT line on every further failure.
SWEEP_ALERT_AFTER=3
# TikTok Shop sync (plan §9). The run stops starting TikTok calls after 150 seconds.
TIKTOK_SYNC_EVERY=300
TIKTOK_SYNC_MAX_TIME=240
# This many failed runs in a row (15 minutes) logs an ALERT line on every further one. A 503 (TikTok
# not configured in web.env, e.g. dev without a shop) is an ERROR line but no ALERT, retried hourly.
TIKTOK_SYNC_ALERT_AFTER=3
TIKTOK_SYNC_NOT_CONFIGURED_RETRY=3600

# Visitor analytics rollup (docs/plans/visitor-analytics.md §5.3). One call rebuilds four days from the
# raw events; at today's volume it takes seconds. A failure retries on the next tick, and this many
# failed calls in a row (15 minutes) logs an ALERT line on every further one.
ANALYTICS_ROLLUP_EVERY=3600
ANALYTICS_ROLLUP_MAX_TIME=240
ANALYTICS_ROLLUP_ALERT_AFTER=3

# Video transcode queue (plan §3.3). A run handles every waiting video, up to 8 minutes; the worker
# keeps running a job after curl gives up, under its own advisory lock, so the next call just skips.
VIDEO_TARGET="http://video-worker:3000"
VIDEO_EVERY=60
VIDEO_MAX_TIME=540
VIDEO_ALERT_AFTER=10

log() {
  echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') cron: $*"
}

# `docker stop` sends TERM; `sleep ... & wait` lets the trap run at once instead of after a sleep.
trap 'log "stopping"; exit 0' TERM INT
pause() {
  sleep "$1" &
  wait $!
}

# Whitespace or a CR from the env file would never match the web side (which trims): drop it.
INTERNAL_CRON_SECRET="$(printf '%s' "${INTERNAL_CRON_SECRET:-}" | tr -d ' \t\r\n')"
if [ -z "$INTERNAL_CRON_SECRET" ]; then
  log "INTERNAL_CRON_SECRET is not set in env/cron.env; idle (no sweep, no emails, no retention, no tracking poll, no accounting posting, no TikTok sync)"
  while :; do pause 3600; done
fi

umask 077
HEADER_FILE="$(mktemp)"
printf 'authorization: Bearer %s\n' "$INTERNAL_CRON_SECRET" > "$HEADER_FILE"
unset INTERNAL_CRON_SECRET

# call <path> <max seconds>: logs the HTTP status and the (small JSON) answer, never the secret.
# Returns 0 only for a 2xx answer; leaves the HTTP status in $status (empty or 000: no answer).
call() {
  body="$(curl -sS -X POST -H "@$HEADER_FILE" --max-time "$2" -w '\n%{http_code}' "$TARGET$1" 2>&1)"
  rc=$?
  status="$(printf '%s' "$body" | tail -n 1)"
  answer="$(printf '%s' "$body" | sed '$d' | tr '\n' ' ' | cut -c 1-500)"
  case "$status" in
    2??)
      log "$1 -> $status $answer"
      return 0
      ;;
    401) log "ERROR $1 -> 401: INTERNAL_CRON_SECRET differs between env/cron.env and env/web.env" ;;
    503) log "ERROR $1 -> 503 $answer (web.env lacks INTERNAL_CRON_SECRET, or the payment provider, email sending, courier tracking or TikTok Shop is not configured: see web's logs)" ;;
    429) log "ERROR $1 -> 429 $answer (the daily Biteship order read budget is used up, or TikTok Shop kept rate limiting: see web's logs)" ;;
    *) log "ERROR $1 -> ${status:-no answer} (curl exit $rc) $answer" ;;
  esac
  return 1
}

# The video queue loop (a background subshell, so a slow transcode never delays the sweep). Quiet on
# an idle answer; a failure every minute for 10 minutes logs an ALERT on each further one.
video_loop() {
  failures=0
  pause 45
  while :; do
    body="$(curl -sS -X POST -H "@$HEADER_FILE" --max-time "$VIDEO_MAX_TIME" -w '\n%{http_code}' "$VIDEO_TARGET/api/internal/videos/process" 2>&1)"
    code="$(printf '%s' "$body" | tail -n 1)"
    answer="$(printf '%s' "$body" | sed '$d' | tr '\n' ' ' | cut -c 1-500)"
    case "$code" in
      2??)
        failures=0
        case "$answer" in
          *'"processed":0,'*'"reaped":0'*|*'"skipped"'*) ;;
          *) log "/api/internal/videos/process -> $code $answer" ;;
        esac
        ;;
      *)
        failures=$((failures + 1))
        log "ERROR /api/internal/videos/process -> ${code:-no answer} $answer (is the video-worker service running, with INTERNAL_CRON_SECRET in env/video-worker.env?)"
        if [ "$failures" -ge "$VIDEO_ALERT_AFTER" ]; then
          log "ALERT: the video queue has failed $failures times in a row; uploaded videos stay in processing"
        fi
        ;;
    esac
    pause "$VIDEO_EVERY"
  done
}
video_loop &
VIDEO_LOOP_PID=$!
trap 'log "stopping"; kill "$VIDEO_LOOP_PID" 2>/dev/null; exit 0' TERM INT

# Let the web container finish starting after a deploy.
pause 30
last_retention=0
last_poll=0
last_posting=0
posting_failures=0
last_tiktok=0
tiktok_failures=0
last_analytics=0
analytics_failures=0
sweep_failures=0
email_failures=0
while :; do
  now="$(date +%s)"
  if [ $((now - last_retention)) -ge "$RETENTION_EVERY" ]; then
    if call /api/internal/retention "$RETENTION_MAX_TIME"; then
      last_retention="$now"
    else
      last_retention=$((now - RETENTION_EVERY + RETENTION_RETRY_AFTER))
    fi
  fi
  if call /api/internal/payments/sweep "$SWEEP_MAX_TIME"; then
    sweep_failures=0
  else
    sweep_failures=$((sweep_failures + 1))
    if [ "$sweep_failures" -ge "$SWEEP_ALERT_AFTER" ]; then
      log "ALERT: the payment expiry sweep has failed $sweep_failures times in a row; unpaid orders are not being expired"
    fi
  fi
  # Its failures (provider down, an email refused or given up, not configured) are ERROR lines from
  # call; the next run retries.
  if call /api/internal/emails/dispatch "$EMAILS_MAX_TIME"; then
    email_failures=0
  else
    email_failures=$((email_failures + 1))
    if [ "$email_failures" -ge "$EMAILS_ALERT_AFTER" ]; then
      log "ALERT: the order email pass has failed $email_failures times in a row; order emails are not going out"
    fi
  fi
  # Its failures are ERROR lines from call; the next run is the usual 3 hours later.
  now="$(date +%s)"
  if [ $((now - last_poll)) -ge "$POLL_EVERY" ]; then
    call /api/internal/shipping/poll "$POLL_MAX_TIME"
    case "$status" in
      [1-5][0-9][0-9]) [ "$status" = "000" ] && last_poll=$((now - POLL_EVERY + POLL_RETRY_AFTER)) || last_poll="$now" ;;
      *) last_poll=$((now - POLL_EVERY + POLL_RETRY_AFTER)) ;;
    esac
  fi
  # Accounting posting. A failed run (500: a key failed to post or the run failed; no answer: web
  # restarting) is retried on the next 5-minute tick, not 15 minutes later.
  now="$(date +%s)"
  if [ $((now - last_posting)) -ge "$POSTING_EVERY" ]; then
    if call /api/internal/accounting/posting "$POSTING_MAX_TIME"; then
      last_posting="$now"
      posting_failures=0
    else
      last_posting=$((now - POSTING_EVERY + SWEEP_EVERY))
      posting_failures=$((posting_failures + 1))
      if [ "$posting_failures" -ge "$POSTING_ALERT_AFTER" ]; then
        log "ALERT: the accounting posting run has failed $posting_failures times in a row; journals are not being posted (see web's logs and Akuntansi > Jurnal umum)"
      fi
    fi
  fi
  # TikTok Shop sync. Not configured (503): an ERROR line, then retried an hour later, no ALERT.
  now="$(date +%s)"
  if [ $((now - last_tiktok)) -ge "$TIKTOK_SYNC_EVERY" ]; then
    if call /api/internal/tiktok/sync "$TIKTOK_SYNC_MAX_TIME"; then
      last_tiktok="$now"
      tiktok_failures=0
    elif [ "$status" = "503" ]; then
      last_tiktok=$((now - TIKTOK_SYNC_EVERY + TIKTOK_SYNC_NOT_CONFIGURED_RETRY))
    else
      last_tiktok="$now"
      tiktok_failures=$((tiktok_failures + 1))
      if [ "$tiktok_failures" -ge "$TIKTOK_SYNC_ALERT_AFTER" ]; then
        log "ALERT: the TikTok Shop sync has failed $tiktok_failures times in a row; TikTok orders are not being read or stock is not being pushed to TikTok (see web's logs and Integrasi TikTok)"
      fi
    fi
  fi
  # Visitor analytics rollup. A failed run is retried on the next 5-minute tick, not an hour later.
  now="$(date +%s)"
  if [ $((now - last_analytics)) -ge "$ANALYTICS_ROLLUP_EVERY" ]; then
    if call /api/internal/analytics/rollup "$ANALYTICS_ROLLUP_MAX_TIME"; then
      analytics_failures=0
      case "$answer" in
        # Another cron job held the shared lock: nothing ran, so try again on the next tick.
        *'"skipped"'*) last_analytics=$((now - ANALYTICS_ROLLUP_EVERY + SWEEP_EVERY)) ;;
        *) last_analytics="$now" ;;
      esac
    else
      last_analytics=$((now - ANALYTICS_ROLLUP_EVERY + SWEEP_EVERY))
      analytics_failures=$((analytics_failures + 1))
      if [ "$analytics_failures" -ge "$ANALYTICS_ROLLUP_ALERT_AFTER" ]; then
        log "ALERT: the visitor analytics rollup has failed $analytics_failures times in a row; the Pengunjung page falls behind and yesterday's salt may linger (see web's logs)"
      fi
    fi
  fi
  pause "$SWEEP_EVERY"
done

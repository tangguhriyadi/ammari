# Plan: automatic journal for Midtrans payouts, from the "Payout Request" email

Status (2026-12-06): **approved; Sessions 1–5 built** (migrations 0071/0072/0073, verify/parse/ingest, the inbound
endpoint and the Email Worker, rule W12 v1 with its loader, the post-commit posting run and the close warnings, the
admin UI). **Review fixes (6 Dec 2026, migration 0074):** c4 is never re-checked once booked (§6.1); a remainder is
never offered or posted while a paid web order's W1 is unposted (§6.2); "Tolak" rejects the payout id, lifted only
by "Batalkan tolakan" (§8, D-28 note); "Batalkan pembukuan" writes the reversal in the same transaction (§6.5); the
90-day raw-email purge is in the daily retention job (§9.3). Session 6 (docs) to do. Policy is **D-28, DIPUTUSKAN (owner, 3 Dec
2026, all choices as written)** in
[accounting-decisions.md](accounting-decisions.md#28-pencairan-midtrans-dari-email-payout-request--diputuskan-3-desember-2026).
Until W2 ships, D-28 supersedes D-8's timing for the Midtrans fee: the fee is booked on the payout date
from the email (§6.3). Runbook R0 is done: Midtrans signs with `d=reporting.mp.midtrans.com` (§4.2),
and its signatures carry an `x=` expiry **only 2 hours** after `t=` (R0 addendum, 5–6 Dec 2026), handled in §4.3.
Ledger context: [accounting.md](accounting.md) §4.2 (W1, W2, W4, W5), §6.3 check 3a.

Goal: every Midtrans payout lands in the books **without anyone typing a journal**, driven by the
only automatic source that exists (Midtrans' "Payout Request" email). Anything the app cannot prove
is held for the owner. It is never guessed, and a payout that is already booked by hand is never
posted again.

New posting rule **W12 "Midtrans payout (email)"**. W5 (`order_settlements`) is retired as a posting
rule (§6.3).

---

## 1. Facts (verified with the owner, 3 Dec 2026)

**The source.** Owner's real email: 20 Nov 2026 04:12 (Jakarta), `From: noreply@midtrans.com`,
subject `Payout Request`, delivered to the owner's personal Gmail.

- Body: "Your payout **P784240377** has been processed successfully. The funds will be transferred to
  your registered bank account."
- Payout Summary table:

  | Label (verbatim) | Value |
  |---|---|
  | Gross payout amount | Rp 239.000,00 |
  | MDR | -Rp 4.440,00 |
  | Transaction fee | Rp 0,00 |
  | Refund | Rp 0,00 |
  | Transfer fee | Rp 0,00 |
  | Net (Rounded) Payout Amount | Rp 234.560,00 |

  Note in the email: decimals ≥ 0,5 round up, otherwise down.
- Destination Account: masked account number, account name, bank name (BCA), branch.
- "Download Payout Details" link, which expires after 7 days. Midtrans never attaches files.

**What does not exist.**

- Midtrans has **no public API for merchant payout history**; it is only on the dashboard.
- **Iris** is a different product (disbursement *from* the merchant) and does not help.
- So the email is the **only** automatic source.

**What is already booked.** P784240377 is already booked by hand in prod, split over three manual
journals:

| Journal | Lines | Meaning |
|---|---|---|
| JU-202611-0018 | Dr 1-1201 229.000 / Cr 1-1301 229.000 | web orders paid out |
| JU-202611-0019 | Dr 6-1203 4.440 / Cr 1-1201 4.440 | MDR |
| JU-202612-0001 | Dr 1-1201 10.000 / Cr 4-1101 10.000 | a Midtrans test transaction that was in the payout but was not an order |

Net to the bank: 229.000 − 4.440 + 10.000 = 234.560. This matches the email. **P784240377 must never
be posted again** (§5.4, §4.5 trigger, §10 test).

**Gross is not only app orders.** It can include tests and payment links. So gross is compared with
the open 1-1301 balance of paid web orders. Any remainder needs an owner decision and is never a
guess (§5.2, §6.2).

**DNS.** `ammari.id` is on Cloudflare. Resend sends from `mail.ammari.id`
([deploy-prod.md](../deploy-prod.md)). The apex has its own MX/SPF. Inbound mail for this feature uses
a **new subdomain `in.ammari.id`** with Cloudflare Email Routing, so no existing apex or `mail.` record
is touched.

---

## 2. Flow at a glance

```
Midtrans ──email──▶ owner's Gmail
                     │ Gmail filter: from:noreply@midtrans.com subject:"Payout Request"
                     ▼ auto-forward (original bytes kept, Midtrans DKIM still verifiable)
          payout@in.ammari.id  (Cloudflare Email Routing, MX on in.ammari.id only)
                     ▼
          Email Worker  infra/cloudflare/payout-email-worker
            · Midtrans payout candidate ─▶ HTTPS POST raw MIME + HMAC
            · anything else (Gmail's forwarding code, …) ─▶ forwarded to owner's Gmail
                     ▼
  admin.ammari.id  POST /api/inbound/midtrans-payout-email
            HMAC + timestamp ─▶ size cap ─▶ rate limit ─▶ DKIM verify (d=midtrans.com)
            ─▶ strict parse ─▶ store row (midtrans_payout_emails)
                     ▼
  posting runner (existing cron + "Posting sekarang"), rule W12
            checks pass ─▶ journal   ·   any check fails ─▶ posting issue ("Perlu dicek")
                     ▼
  Admin  Akuntansi › Payout Midtrans  (list, detail, "Bukukan setelah dicek",
         "Tandai sudah dicatat manual", "Batalkan pembukuan", "Unggah email (.eml)")
```

A second way in, using the same pipeline: **"Unggah email (.eml)"** on the admin page. The owner
downloads the original message from Gmail ("Download message") and uploads it. This is the backup
when forwarding breaks, and an easy way to load old payouts.

---

## 3. Ingest

### 3.1 Gmail → `payout@in.ammari.id`

- **Gmail filter:** `from:(noreply@midtrans.com) subject:("Payout Request")` → *Forward to*
  `payout@in.ammari.id`. Gmail's filter forward sends the **original message bytes** and adds its own
  `Received`/`ARC-*`/`X-Forwarded-*` headers. Midtrans' DKIM signature therefore still verifies
  (§4.2).
- **Forwarding verification:** before a filter can forward, Gmail sends a confirmation email (from
  `forwarding-noreply@google.com`, with a code and a link) to `payout@in.ammari.id`. The worker
  forwards every non-Midtrans email to the owner's Gmail (§3.2), so the code arrives in the owner's
  own inbox. Runbook step R4.
- **Gmail's normal "Forward" button breaks DKIM**: it builds a new message from the owner's address.
  Such a message is stored as `rejected` (`dkim_missing`). To resend an old email, use **"Forward as
  attachment"** (the endpoint accepts exactly one attached `message/rfc822` whose own DKIM passes,
  §4.2) or **"Unggah email (.eml)"**.

### 3.2 Cloudflare Email Routing + Email Worker

- **Zone:** `ammari.id`. Email Routing is enabled **for the subdomain `in.ammari.id` only**.
  Cloudflare adds MX and SPF TXT records on `in.ammari.id`. The apex and `mail.ammari.id` are
  untouched (runbook R1 checks this before and after).
- **Routing rule:** `payout@in.ammari.id` → *Send to a Worker* → `ammari-payout-email`. Catch-all:
  **Drop**.
- **Destination address:** the owner's Gmail is added as a verified Email Routing destination,
  because `message.forward()` can only send to verified addresses.
- **Code:** `infra/cloudflare/payout-email-worker/` (`src/index.ts`, `wrangler.toml`, `package.json`,
  its own `vitest` tests). It is a pnpm workspace package with no app imports, and the owner
  deploys it with `wrangler deploy`. It is not part of the app deploy pipeline. It holds no
  personal data:
  - The owner's Gmail address is the Worker secret `OWNER_FORWARD_TO`.
  - The HMAC key is the secret `PAYOUT_HMAC_KEY`.
  - The endpoint URL is a plain var in `wrangler.toml`: `https://admin.ammari.id/api/inbound/midtrans-payout-email`.
- **Behaviour of the `email(message, env, ctx)` handler:**
  1. `message.rawSize > 524 288` (512 KiB) → `message.setReject("Message too large")`. Gmail
     then bounces it to the owner, which makes the problem visible. The body is never read.
  2. **Candidate test, a routing decision only (not a security check):**
     - The header `From` address ends in `@midtrans.com`, **or**
     - the message has exactly one `message/rfc822` part (a forward as attachment). The worker does
       not parse deeper. The app decides.

     Candidates are POSTed (step 3). Everything else is forwarded unchanged to `OWNER_FORWARD_TO`,
     with an added `X-Ammari-Payout-Worker: forwarded`. As built, "ends in `@midtrans.com`" also accepts a
     subdomain (`@reporting.mp.midtrans.com`) on a label boundary; it is only a routing hint, and it keeps the
     loop guard (step 5) wide.
  3. **POST:**
     - Body: the raw bytes, `Content-Type: message/rfc822`, `Content-Length`.
     - `X-Ammari-Timestamp: <unix seconds>`.
     - `X-Ammari-Signature: v1=<hex HMAC-SHA256(key, timestamp + "." + hex SHA-256(body))>`.

     A 10 s timeout, **one** retry after 2 s on a network error, timeout or 5xx. Nothing is queued or
     deferred anywhere on the path (§4.3: the signature is valid for 2 hours).
  4. **Endpoint result** (Session 3, checked against Cloudflare's Email Workers docs, 6 Dec 2026:
     `setReject()` answers the sending server with a **permanent 5xx**; an error that propagates out of
     `email()` answers with a **temporary 4xx**, and the sender retries on its own schedule):
     - `2xx` → done. This includes "stored as rejected" and "duplicate", because both were
       received.
     - **Retryable** — `5xx` or network error/timeout after the retry, or `429`/`408`/`425`/`403`/`404`/`3xx`
       (rate limit; a WAF challenge, deploy or route window; no in-Worker retry) → the Worker **throws** (`TemporaryDeliveryError`), so Cloudflare answers 4xx and Gmail
       retries the forward later. A retry that arrives after the signature's `x=` is stored as
       `dkim_expired` (*Perlu dicek*, §4.3), never lost. If Gmail gives up, it bounces to the owner's
       inbox, and the fix is "Unggah email (.eml)". No fallback forward to Gmail is needed: the temporary
       failure is supported, and the original stays in the owner's Gmail anyway.
     - **Permanent** — `400`, `401`, `411`, `413` only → `message.setReject("Ammari payout
       ingest failed: <status>")`. Gmail returns a bounce to the owner's inbox. That bounce is the alert
       (a key or size problem to look at), and the fix is "Unggah email (.eml)".
     - A failed `forward()` (non-candidates) and a Worker with a missing secret/var also throw (temporary),
       so nothing is dropped while the configuration is fixed.
  5. **Loop guard:** a message whose `From` is `@midtrans.com` is **never** forwarded to Gmail. The
     Gmail filter would forward it straight back, forever. The same applies to a message that
     already carries `X-Ammari-Payout-Worker` (rejected instead).
  6. **Logs:** envelope sender domain, `rawSize`, candidate yes/no, endpoint status. Never the body,
     the subject, or any address local-part.

### 3.3 Admin endpoint `POST /api/inbound/midtrans-payout-email`

`apps/admin/src/app/api/inbound/midtrans-payout-email/route.ts`. The checks run in this order, and
each one fails closed:

1. **Feature switch:** `MIDTRANS_PAYOUT_EMAIL_HMAC_KEY` empty or missing → `503`. This follows the
   pattern of the cron secret in deploy-prod.md §3.4, so nothing happens in an environment that has
   no key. The key is the secret's text, trimmed, on both sides; shorter than 32 characters → `503`
   too (48 random bytes in base64 are 64).
2. **Size:** `Content-Length` is required (missing → `411`) and must be ≤ 524 288. The body is read
   with a hard cap that aborts at the limit, so a missing or lying `Content-Length` cannot get around
   it. Over the cap → `413` (verify's own oversize `RangeError` maps to `413` too). A body shorter or
   longer than its `Content-Length` → `400`.
3. **HMAC:**
   - `X-Ammari-Timestamp` must be within **±300 s** of server time, else `401`.
   - Recompute the signature over the bytes actually read and compare with
     `crypto.timingSafeEqual`, else `401`.
   - Nothing is stored for a `401`. Only a counter and a log line without the body.
4. **Verify with a deadline, then rate limit per verdict** (Session 3, carry-overs from the Session 2
   review):
   - Verification (§4, every DKIM key lookup included) has an overall limit of **6 s**, below the
     Worker's 10 s timeout. Past it → `503` (retryable), nothing stored. A temporary DNS failure
     (`MidtransPayoutTemporaryError`) is `503` too.
   - Identical bytes already stored are answered `duplicate` **before** any charge, so replaying one
     genuine email never spends the budget of the next.
   - The rate limit is charged **after** the verdict and before anything is stored, in separate
     rolling-hour buckets of `auth_ip_throttle` (its `ip` column holds the key):
     `inbound:midtrans_payout:authenticated` (any valid Midtrans signature, fresh or `dkim_expired`, even if
     From/Subject/Date then fail) at most **30**, `inbound:midtrans_payout:rejected` (no valid Midtrans
     signature: junk) at most **60**. Over → `429`, nothing stored. The charge is atomic (per-key advisory
     lock + `INSERT … SELECT … WHERE count < max RETURNING`) and writes only when admitted, so a flood
     past the limit neither keeps the window full nor adds rows. Spoofed junk sent to
     `payout@in.ammari.id` can never spend the budget of genuine Midtrans mail.
   - Invalid HMAC requests are only counted in `inbound:midtrans_payout:unauthorized` (log line) and
     never touch either email bucket.
5. **Idempotency:** `raw_sha256` = SHA-256 of the **message used** (§4.2: the top-level message, or
   the attached original). It goes through `INSERT … ON CONFLICT (raw_sha256) DO NOTHING RETURNING id`.
   A replay inside the window, or the same email arriving twice, returns `200 {status:"duplicate"}`
   and creates no new row.
6. **Verify (§4), parse (§5), store (§7)** in one transaction. Returns `200 {status}`, where status is
   `rejected | needs_review | pending | manual | duplicate`. The response carries no parsed values.
7. **After commit** (deferred to Session 4, where rule W12 is built; until then a `pending` row waits
   for the runner): the endpoint triggers a posting run scoped to the W12 source (the same
   `runPosting` entry the "Posting sekarang" button uses, limited to `midtrans_payout`). If the run
   fails, the row stays `pending` and the next cron run picks it up. Ingest never fails because of
   posting.

Built as `apps/admin/src/lib/inbound/midtrans-payout-email.ts` (handler, tested in the same folder) and a
thin `route.ts`. Answers are `{status}` or `{error: <generic code>}` with `Cache-Control: no-store`; logs
carry outcome, HTTP status, byte size, row id, payout id and codes only.

**Proxy:** `apps/admin/src/proxy.ts` must let `/api/inbound/midtrans-payout-email` through without a
staff session. The HMAC check in the route is the authorization, the same way `/api/test` works there.
The path is exact and is not a prefix. **Caddy:** admin is already Cloudflare-only with Authenticated
Origin Pulls, and the Worker's `fetch` goes through Cloudflare, so nothing changes. Whether Cloudflare's
WAF/Bot Fight challenges the Worker subrequest can only be seen live (no agent touches Cloudflare):
it is checked in R5. A challenge shows as a `403` (permanent bounce) in the Worker log; then add a WAF
skip rule for this exact path, method POST.

The upload path (`"Unggah email (.eml)"`) is a server action that requires `accounting.manage`, with
the same 512 KiB cap. It calls the same verify → parse → store function, with
`ingest_route = 'upload'` and `uploaded_by_staff_user_id`. It has no HMAC (the staff session is the
authorization) and the same idempotency.

---

## 4. Authenticity

### 4.1 Where: in the admin app, not in the Worker

DKIM is verified **in the admin app (Node, at receipt)**:

- **The app is the trust boundary.** A mis-routed Worker or a leaked HMAC key must not be enough to
  post a journal. Only a genuine Midtrans signature posts.
- **One check for both ways in**, the Worker and the `.eml` upload.
- The key lookup is a DNS TXT query from the VPS at receipt time. The result is **stored and never
  re-verified later**. Midtrans may rotate its DKIM keys, and an email verified on arrival stays
  verified.

Cloudflare's own SPF/DKIM verdicts describe the Gmail → Cloudflare hop (envelope sender gmail.com).
They are not evidence about Midtrans and are ignored.

Library: **`mailauth`** (Postal Systems, MIT; DKIM + ARC verification) and **`postal-mime`** (MIME
parsing). Session 2 confirms both (current version, maintenance, licence, per the `search-first`
skill) and pins exact versions.

### 4.2 Rules: all must pass, otherwise `rejected`

1. **Pick the message:**
   - If the top-level message passes rule 2 below, use it.
   - Else, if it has **exactly one** `message/rfc822` part and *that* part passes, use the inner
     message (the "Forward as attachment" case). The outer wrapper's authenticity does not matter;
     only Midtrans' signature does.
   - Else → `rejected`, with reason `dkim_missing` or `dkim_fail`.
2. **DKIM:**
   - At least one **valid** signature (result `pass`) whose `d=` is `midtrans.com` or a subdomain
     of it. The domain comparison is case-insensitive and on a label boundary: `d` equals
     `midtrans.com` or ends in `.midtrans.com`, so `evilmidtrans.com` does not count. This is DMARC
     relaxed alignment with `From: …@midtrans.com`. Midtrans' real signing domain is
     `reporting.mp.midtrans.com` (R0).
   - **Any other signing domain → `rejected`** (`dkim_wrong_domain`), even if its signature is
     valid. This covers the email provider's own domain and the Gmail/ARC `d=google.com` signature.
     Other signatures on the message are ignored; they neither help nor hurt.
   - Signatures with an `l=` body-length tag are ignored, because they allow appended content.
   - `rsa-sha1` is not accepted.
   - The signed header list (`h=`) must include `from`, `subject` and `date`, else
     `dkim_headers_unsigned`.
   - A Midtrans signature whose only problem is an `x=` expiry in the past is handled by §4.3
     (`authenticated_expired`, held for the owner), not rejected.
3. **From:** exactly one `From` address, equal to `noreply@midtrans.com` (case-insensitive). Display
   name ignored.
4. **Subject:** after unfolding and trimming, it equals `Payout Request`.
5. **Date:** parses, and lies between the books start (2026-10-01) and now + 1 day.

**Forwarding and ARC.** Gmail's forward keeps the Midtrans signature valid in practice, because
the body is not changed and the signed headers are not re-encoded. Gmail also adds an ARC set
(`d=google.com`). **ARC is not trusted** for posting: it vouches for SPF/DMARC results across hops,
but Ammari needs Midtrans' own signature. The ARC result is stored in `auth_details` for diagnosis
only.

**Confirmed on the real email (R0, 3 Dec 2026, Gmail "Show original" of the 20 Nov email).**

| Item | Value |
|---|---|
| SPF | pass |
| DMARC | pass |
| DKIM | pass, `d=reporting.mp.midtrans.com` |
| `From` | `noreply@midtrans.com` |
| `Sender` | `noreply=midtrans.com@reporting.mp.midtrans.com` |
| `Return-Path` | `bounce+…@reporting.mp.midtrans.com` |
| `Message-Id` | `…@reporting.mp.midtrans.com` |

The signing domain is a Midtrans subdomain, not a shared email-provider domain, so the rule above
holds as designed. Only `From` is matched (rule 3). `Sender` and `Return-Path` are not checked: SPF and
the envelope belong to the Gmail → Cloudflare hop after forwarding, and DKIM already proves the
origin. Test fixtures in Session 2 sign as `d=reporting.mp.midtrans.com`, with negative cases for
`d=midtrans.com.evil.test`, `d=evilmidtrans.com` and a valid foreign `d=`.

If Midtrans ever moves signing outside `midtrans.com`, every email lands in *Ditolak* with
`dkim_wrong_domain`, and the allowed domain is a reviewed code change (§12).

**What a forged email can and cannot do:**

- **Ordinary spoofing** (fake `From`) fails DKIM → `rejected`.
- **A genuine Midtrans payout email for another merchant**, forwarded to us, passes DKIM but fails
  the destination check (§6.1 c4) → held.
- **A replayed genuine Ammari email** → same payout id → duplicate, no second journal (§6.1 c5).

**Rejected rows** keep `status = 'rejected'` and `reject_reason`. Their parsed fields are not
computed, and they are **never** posted, approved or marked manual. They are listed under *Ditolak*.

### 4.3 Expired signatures (`x=`), added 5 Dec 2026

Midtrans signs with an `x=` (signature expiration) tag **2 hours after `t=`** (R0 addendum: `t=2026-11-19T21:12:01Z`,
`x=2026-11-19T23:12:01Z` on the 20 Nov email). Once `x=` has passed, mailauth
reports the otherwise valid signature as `neutral` with the reason `expired`. Any email that reaches us
after the window, or is uploaded or forwarded as an attachment later, would otherwise be `dkim_fail`.

- **Only an otherwise acceptable Midtrans signature qualifies:** `d=` is Midtrans (§4.2 rule 2), no
  `l=`, not `rsa-sha1`, and `h=` covers from/subject/date. Foreign or look-alike domains stay
  `dkim_wrong_domain`, and every other failure keeps its own code.
- **Re-verified, not trusted:** the message is verified again with mailauth's clock set to that
  signature's own `t=`. The same signature (matched by its `b=` hash) must `pass`: header hash, body
  hash and the key published in DNS **today**. Any other outcome is `dkim_fail`, including an `x=`
  before `t=` and a key Midtrans has since rotated away. A temporary DNS failure during
  re-verification is still no verdict (retryable, nothing stored).
- **Precedence:** a fresh `pass` always wins. A temporary failure on any Midtrans key beats an
  expired signature, so the caller retries. Then the top-level message comes before the attached
  original.
- **Verdict:** `authenticated_expired` (code `dkim_expired`). Rules 3 to 5 (From, Subject, Date) still
  apply and reject as before.
- **Storage (§7):** `dkim_expired = true`. The row is **never `pending`**:
  - `needs_review` with `review_reason = 'dkim_expired'` (*Perlu dicek*) when parsed;
  - `manual` when the payout id is covered (§5.4);
  - `needs_review` / `parse_failed` when the parse also failed.
- **auth_details** records `t=`, `x=` and the re-verification result on that signature's entry.
- **Only the owner can post it,** with "Bukukan setelah dicek" (§8). The W12 eligibility contract
  (§6.1) refuses it otherwise, and so does the database (0072).
- **What it proves:** a key Midtrans publishes **today** signed these bytes. It does not prove the
  signing time, because DNS keys are not dated. The review screen says "perlu dicek" for that reason.
- **A later fresh copy does not replace it:** the expired row is the live row for its payout id. A
  later email for the same payout with a fresh signature is stored as `duplicate`
  (`payout_duplicate`, or `payout_conflict` if the values differ). The owner still decides on the
  expired row. Session 5 may add a shortcut from such a duplicate; until then, use "Bukukan setelah
  dicek" on the expired row.
- **Why accept it at all:** the window only limits how long a receiver should trust a signature. The
  re-verification still proves Midtrans signed exactly these bytes. Replay is already handled by the
  payout id (duplicate, §7), and a person checks the row before anything posts.

---

## 5. Parsing (strict)

`packages/accounting/src/midtrans-payout/parse.ts`, a pure function from the authenticated message to
either `{ok: true, fields}` or `{ok: false, problems: string[]}`. It reads the **HTML part** (the
summary is a table), converts it to a text grid, and falls back to the `text/plain` part only if
there is no HTML part. TDD (`tdd-workflow`, payments scope).

### 5.1 Rules

- **Payout id:** taken from the sentence "Your payout (P\d+) has been processed successfully". It
  must match `^P\d{6,20}$`, and exactly one occurrence must be in the body.
- **Summary table:** exactly these six labels, each exactly once, matched case-insensitively after
  whitespace collapse:
  - `Gross payout amount`
  - `MDR`
  - `Transaction fee`
  - `Refund`
  - `Transfer fee`
  - `Net (Rounded) Payout Amount`

  **A missing label, a duplicated label, or any extra row in that table** is a problem. This is
  how a template change surfaces: *Perlu dicek*, nothing posted.
- **Amounts:** each value matches `^(-)?Rp\s?(\d{1,3}(\.\d{3})*),(\d{2})$`.
  - `.` is the thousands separator and `,` the decimal separator (Indonesian format).
  - The value is stored as an integer **in sen** (`bigint`, ×100). Never a float.
  - The minus sign is allowed **only on MDR, Transaction fee, Refund and Transfer fee** (deductions).
    MDR is shown negative. The parser stores **every deduction as a non-negative magnitude**, so
    `-Rp 4.440,00` → `444000` sen, and an unsigned `Rp 0,00` → `0`.
  - Gross and Net must be unsigned, and Net must be > 0.
- **Destination Account block:** account number, account name, bank name and branch labels must all be
  present, each exactly once. Account number, account name and bank name need a value.
  - **Live test, 6 Dec 2026 (P784240377):** the real email's "Branch Name" row is present with an
    **empty** value, and the account number is shown **in full**. Both are valid: an empty branch is
    stored as NULL (migration 0075 relaxes `parsed_check`); a missing Branch label is still
    `missing:branch`.
  - The account number is either masked (a mask character `*`, `x` or `•`, ending in 4 digits) or
    in full (6–30 digits, optionally grouped by spaces or dashes). Anything else is
    `bad_account_number`.
  - Only the **last 4 digits** are kept (check c4). The full or masked number is never stored,
    logged, returned, audited or rendered; the raw `.eml` keeps it only under §9.3 retention and
    the download permission.
  - Bank name is trimmed text. Account name and branch are trimmed and whitespace-collapsed.
  - **"Baca ulang email"** (detail page, `accounting.manage`, audited as `reparse_email`): re-parses a
    stored `needs_review` / `manual` row from its raw_mime (no re-verification, no DNS) after a parser
    fix, under the per-payout lock. A covered payout stays `manual`; a rejected payout id is refused;
    otherwise the row goes where ingest would put it (`pending`, or `needs_review` for an expired
    signature or a parse that still fails). The parse must yield the row's own payout id.
- **Date:** the `Date` header converted to Asia/Jakarta (`email_date` timestamptz, `entry date` =
  its Jakarta date).

### 5.2 Outcome

- **Parse problems** → `status = 'needs_review'`, `review_reason = 'parse_failed'`, with
  `parse_problems` listing the codes only (e.g. `extra_summary_row`, `missing:transfer_fee`,
  `bad_amount:mdr`). The listed codes never include the values. Nothing is posted. The owner can
  only mark it manual (§8), or it stays visible. A failed parse never asks the owner to type in the
  numbers.
- **Parsed** → `status = 'pending'` (or `manual` when the payout id is covered, §5.4). The posting
  checks then run in the W12 rule (§6).
- **Parsed, signature expired** (§4.3) → `status = 'needs_review'`, `review_reason = 'dkim_expired'`,
  `dkim_expired = true`, parsed fields kept, `parse_problems` null. Never `pending`.

### 5.3 Rounding arithmetic (exact)

All values are in sen:

`expected_net_sen = gross − mdr − transaction_fee − refund − transfer_fee`

`round_half_up_to_rupiah(x)` = `floor((x + 50) / 100) × 100` for `x ≥ 0`. The rule in the email is
"≥ 0,5 up, otherwise down". A negative x cannot happen once Net > 0 is required.

### 5.4 Covered payout ids

- **New table** `midtrans_payout_coverage(payout_id pk, note, marked_by_staff_user_id null,
  marked_at)`, plus `midtrans_payout_coverage_journals(payout_id fk, journal_entry_id fk, pk(both))`.
- A row in `midtrans_payout_coverage` means **"booked by hand; W12 never posts it"**. It can exist
  **before** any email arrives.
- An email whose payout id is covered is stored with `status = 'manual'` straight away.
- **Seed (migration, idempotent):**
  - Insert `('P784240377', 'Dicatat manual (JU-202611-0018, JU-202611-0019, JU-202612-0001)')`
    `ON CONFLICT DO NOTHING`.
  - Link each of the three journals **only if** a journal with that `entry_no` exists, is
    `kind = 'manual'`, and has exactly the lines listed in §1 (account codes and amounts).
  - On dev/local, `JU-202611-0018` may be an unrelated journal. Then no link is made, and the
    coverage row alone still blocks posting.
  - This is a closed, deploy-wide fact the code relies on, so it ships in a migration and not in
    `seed.ts` (CLAUDE.md, database rules).

---

## 6. Posting: rule W12 (`packages/accounting/src/rules/midtrans-payout.ts`)

- **Key:** `(midtrans_payout, <payout_id>, paid_out)`.
- **Rule version:** 1.
- **Journal kind:** `system`.
- **Loader:** `loadMidtransPayoutSnapshots` reads `midtrans_payout_emails` rows in `pending`,
  `approved` and `voided`, plus the live context values for each row (open 1-1301 balance,
  coverage, payout settings).
- The rule stays a pure function, like every other rule. It is added to `defaultPostingSources` only
  once Session 4 passes.

### 6.1 Checks before posting (re-evaluated on every run while `pending`)

| # | Check | Fails as posting issue |
|---|---|---|
| c1 | `round_half_up(expected_net_sen) == net_sen` (§5.3) | `midtrans_payout_amounts_mismatch` |
| c2 | Gross, Net and Refund are whole rupiah (sen % 100 = 0) | `midtrans_payout_fractional_amount` |
| c3 | Fee line (below) agrees with the email: `fee_rp × 100` differs from `mdr + transaction_fee + transfer_fee` (sen) by **< 100 sen**. The difference is the email's own rounding. | `midtrans_payout_amounts_mismatch` |
| c4 | **Destination matches Bank Ammari:** bank name, account name and last 4 digits each equal the values in `midtrans_payout_settings`. The comparison is case- and whitespace-insensitive. The full account number is never in code or settings. | `midtrans_payout_destination_mismatch` (or `midtrans_payout_settings_missing` while no settings row exists) |
| c5 | **Not covered, not already posted:** no `midtrans_payout_coverage` row, and no other email row for the same payout id with an active journal | `midtrans_payout_covered` (row turns `manual`), `midtrans_payout_duplicate` |
| c6 | **Gross ≤ open 1-1301 of paid web orders** (§6.2) | `midtrans_payout_gross_exceeds_open` (details: gross, open, remainder) |
| c7 | Refund = 0 | `midtrans_payout_refund_present` (§6.4) |
| c8 | Mappings resolve: `cash.midtrans_payout`, system keys `receivable.midtrans`, `expense.payment_gateway` | the existing `unmapped_payment_method` / `missing_system_account` |

- **Any failure** → posting issue → *Perlu dicek* on the existing review page
  (`/accounting/journal`, "Perlu dicek" block, `listOpenPostingIssues`), and on the new Payout
  Midtrans page (§8). Nothing is posted.
- **c6 re-evaluates each run.** A false hold caused by W1 journals not yet posted clears on its own
  at the next run.
- **c1 to c5 and c7 are static** for a given email.
- **c4 and c6 are checked only while the payout has no active W12 journal** (c4 also not for a covered payout, which
  c5 holds anyway). Saving new destination settings re-runs W12 for held rows only: a booked payout is never flagged
  or re-checked by a settings change (review fix, 6 Dec 2026).

**Eligibility (before c1 to c8), added 5 Dec 2026.** The loader and the rule call
`midtransPayoutPostingEligibility` (`packages/accounting/src/midtrans-payout/eligibility.ts`) on every
row first. The checks never widen it.

- Only `pending` and `approved` rows with parsed fields can post. `voided` rows are only reversed
  (§6.5).
- A row with `dkim_expired = true` (§4.3) is eligible **only** when `approved` with a recorded
  reviewer, meaning the owner's "Bukukan setelah dicek". It never posts on its own.
- The database backs this up: 0072's CHECK refuses `dkim_expired` rows in `pending` or `rejected`.
- Session 4 tests that an expired row is never posted, even with a forced `pending` snapshot.

### 6.2 "Open 1-1301 of paid web orders"

The ledger balance of the `receivable.midtrans` account, in the main books only:

- **Included:** all **active** journals dated **on or before the email's Jakarta date**.
- **Excluded:** this payout's own journal.
- The balance is computed by the loader in SQL (sum of debit − credit on `journal_lines` joined to
  active `journal_entries`).

**Limit.** The balance reflects W1 (paid orders), W4 gateway refunds, earlier W12 payouts and manual
journals on 1-1301. It cannot see *which* transactions Midtrans grouped into this payout.

- **gross > open** proves money that is not an app order is in the payout. The excess is the
  **remainder** that the owner decides on.
- **gross ≤ open** does *not* prove that every rupiah was an order. A test payment could ride along
  while a real order waits for the next payout.
- The excess then simply shows up later: 1-1301 stays short and the aging warning (§9) points at it.

This is the accepted residual risk without per-transaction data.

**A remainder never includes an unposted order (review fix, 6 Dec 2026).** If a web payment is paid but its W1
journal is not posted yet (W1 held by an issue, or the run has not reached it), the open balance is short by that
order, and `gross − open` would put the order's money into the remainder account. When W1 then posts, the order is
counted twice (once as the remainder, once as its own sale) and 1-1301 stays open by that amount. So:

- The loader counts paid web payments (W1's paid states) dated from the books start through the email's Jakarta date
  with no active W1 journal.
- While any exist, a payout that needs a remainder (pending with gross above open, or approved with a remainder) is
  **held** with `midtrans_payout_orders_unposted` (count and amount shown). It is not approvable, and "Bukukan
  setelah dicek" offers no remainder. The hold clears on its own once W1 posts.
- An approved remainder must still equal `gross − refund − open` when the journal is written; any other value
  (W1 posted since the approval, or a W4 refund changed 1-1301) is held as `midtrans_payout_remainder_stale`, and the
  owner approves again with the new figure. A remainder larger than the excess is never posted.

Holding was chosen over only blocking the approval: an approval given before the order showed up would otherwise
still post with the old remainder.

### 6.3 Journal

- **Date:** `email_date` in Asia/Jakarta. If that month is closed, the runner posts into the first
  open month (D-23), as for every other rule.
- **Description:** `Pencairan Midtrans <payout_id>`.

| Side | Account | Amount (whole rupiah) |
|---|---|---|
| Dr | `cash.midtrans_payout` (default 1-1201 Bank Ammari) | `net` |
| Dr | `expense.payment_gateway` 6-1203 Biaya payment gateway | `fee_rp = gross − refund − net` (= MDR + transaction fee + transfer fee, including the email's rounding), only if > 0 |
| Cr | `receivable.midtrans` 1-1301 Piutang Midtrans | `gross − refund − remainder` |
| Cr | remainder account (owner-chosen, approved rows only, §8) | `remainder` |

- The journal balances by construction (`net + fee = gross − refund`).
- A `fee_rp < 0` (net above gross minus refund) fails c3 before this point.
- The bank line carries `cashAccountCode` like W5's draft does.
- **P784240377 under this rule** would be: Dr 1-1201 234.560 / Dr 6-1203 4.440 / Cr 1-1301 229.000 /
  Cr 4-1101 10.000 (remainder chosen by the owner). Line for line, that is what the three manual
  journals already did. It is covered, so it is not posted.

**Who owns which part, now and after the fee work.** This rule decides that nothing is counted
twice (D-28):

| Part | Now (W2 not built) | After fee work A ships (W2 live from switch date C) | W5 / `order_settlements` |
|---|---|---|---|
| Money into the bank | **W12** | **W12** | **Never journals.** W5 is retired as a posting rule. When fee work B fills `order_settlements`, it feeds only the Rekonsiliasi check 3a. `midtransSettlementRule` is never added to `defaultPostingSources`, and its code is deleted in Session 4. |
| MDR + transaction fee | **W12**, from the email, on the payout date | **W2** (estimate at the payment date, replaced by B's actual, D-8). **W12 rule version 2** books no MDR or transaction-fee line: Dr Bank `net` / Dr 6-1203 `transfer_fee` / Cr 1-1301 `net + transfer_fee` (+ remainder). The email MDR is compared with Σ W2 only through 1-1301: any difference stays on 1-1301 and shows in check 3a. | never |
| Transfer fee (per payout, not per order) | W12 | W12 | never |

**Switch rule (W12 v1 → v2), avoiding a payout that mixes pre-W2 and post-W2 orders:**

- The fee-work feature may switch W2 on only through a **"Mulai MDR per pesanan"** action. That
  action is **refused unless the open 1-1301 balance of paid web orders is 0 at that moment**, which
  means right after a payout drained it.
- It records **C = that timestamp** in a setting.
- W2 posts only payments with `paid_at ≥ C`. W12 uses v1 for emails dated < C and v2 for emails
  dated ≥ C.
- Because 1-1301 was 0 at C, every later payout contains only post-C payments plus non-order
  remainders.
- W2 must **not** backfill payments paid before C. That amends fee work A's "backfilled for orders
  already paid" for the ledger. A may still write estimate rows for display.
- This rule lives in D-28 and in the W2 row of accounting.md §4.2 once fee work A is planned.

### 6.4 Refund in a payout (D-9)

A refund in the payout means Midtrans returned money to a buyer out of this payout.

- **W4 already booked the refund.** It debits 2-1202 and credits 1-1301 for a gateway refund, or
  1-1201 Bank Ammari for a hand-recorded one (D-9).
- So W12 **never** adds its own refund debit. The refund only **reduces the Cr 1-1301**
  (`gross − refund`), which is what is left of the receivable after the money went back.
- **c7 holds every payout with a refund > 0** for the owner/accountant.
- **If the app recorded the refund as hand-made** (Cr Bank Ammari, D-9) but it went through
  Midtrans: before approving, the accountant makes D-9's correction journal (Dr 1-1201 / Cr 1-1301,
  the refund amount). Then "Bukukan setelah dicek" posts as above.
- The detail page shows the refund records of web orders in the 30 days before the email, with
  their W4 credit account, so the choice is visible.

### 6.5 Void

- **"Batalkan pembukuan"** (requires `accounting.manage`, a written reason of 3 to 500 characters)
  sets `status = 'voided'`, `voided_by/at/reason`.
- The rule outcome becomes `none`, and the reversing journal is written **in the same transaction as the void**
  (review fix, 6 Dec 2026), through the runner's own plan-and-write for that one key, in the runner's lock order
  (payout → posting key → month). It goes into the first open month if its month is closed (D-23). The page reports
  success only once the reversal exists; if it cannot be written, the void rolls back. Only the runner's guard (a
  journal from a newer rule version, or dated before the books start) can leave it unreversed, and the page then
  says "menunggu posting".
- The reason is in the row and in `audit_log`.
- A voided row can afterwards be marked manual (§8) **or** re-approved, which posts again as a new
  journal. It never goes back to `pending`.

---

## 7. Data model (migration 0071, expand-only; 0072 adds `dkim_expired`)

Everything is new. No existing table or column changes, so it is backward-compatible for rollback.
0072 (§4.3) adds the column below with a default and widens two CHECKs on the new table. No
deployed release writes these tables yet.

**`midtrans_payout_emails`**, one row per **received authenticated-or-rejected message**:

| Column | Type | Notes |
|---|---|---|
| `id` | uuid pk | |
| `received_at` | timestamptz not null default now() | |
| `ingest_route` | text | `email_worker` \| `upload` (CHECK) |
| `uploaded_by_staff_user_id` | uuid null fk staff_users | required iff `upload` (CHECK) |
| `raw_sha256` | text not null **unique** | hex, `^[0-9a-f]{64}$` |
| `raw_mime` | bytea null | ≤ 524 288 bytes (CHECK `octet_length`); nulled by retention (§9.3) |
| `raw_purged_at` | timestamptz null | |
| `message_id` | text null | ≤ 998 characters |
| `email_date` | timestamptz null | set when authenticated |
| `dkim_domain`, `dkim_selector` | text null | of the passing signature |
| `dkim_expired` | boolean not null default false | 0072: that signature was past `x=` and accepted by re-verifying as of `t=` (§4.3). CHECK: never with `pending`/`rejected`; required by `review_reason = 'dkim_expired'` (which also requires parsed fields) |
| `auth_details` | jsonb not null default '{}' | allowlisted keys only: dkim results per signature (domain, selector, result; for an expired Midtrans signature also `t=`, `x=` and the re-verification result, §4.3), arc result, `wrapped` (forward-as-attachment) bool |
| `status` | text not null | `rejected` \| `needs_review` \| `pending` \| `approved` \| `manual` \| `voided` \| `duplicate` (CHECK) |
| `reject_reason` | text null | required iff `rejected`/`duplicate` |
| `review_reason` | text null | `parse_failed` (with `parse_problems`) \| `dkim_expired` (0072). A `needs_review` row always has one |
| `parse_problems` | text[] null | codes only; set iff `review_reason = 'parse_failed'` |
| `payout_id` | text null | `^P[0-9]{6,20}$` |
| `gross_sen`, `mdr_sen`, `transaction_fee_sen`, `refund_sen`, `transfer_fee_sen`, `net_sen` | bigint null | all ≥ 0; all set or all null (CHECK); `net_sen > 0` |
| `dest_bank_name`, `dest_account_name`, `dest_branch` | text null | |
| `dest_account_last4` | text null | `^[0-9]{4}$` |
| `reviewed_by_staff_user_id`, `reviewed_at`, `review_note` | | set by "Bukukan setelah dicek"; note required (3 to 500 characters) |
| `remainder_account_code` | text null fk accounts(code) | with `remainder_amount bigint > 0`; both or neither (CHECK); only when `approved` |
| `voided_by_staff_user_id`, `voided_at`, `void_reason` | | all or none (CHECK) |

Indexes and constraints:

- **Partial unique** on `payout_id` `WHERE status IN ('needs_review','pending','approved','manual','voided')`.
  This allows one live row per payout. A later email with the same payout id is stored as
  `duplicate`. When its parsed numbers differ from the live row, `reject_reason` is
  `payout_conflict` and the live row gets the posting issue `midtrans_payout_conflict` (held,
  `pending` → not posted, until the owner decides).
- Index on `(status, received_at desc)` for the list.

**`midtrans_payout_settings`** has a single row (`id boolean pk default true CHECK (id)`):

- `bank_name`, `account_name`, `account_last4` (`^[0-9]{4}$`).
- `updated_by`, `updated_at`.
- Edited on the page in §8. The owner types the values. The migration does not seed them, because
  they are personal data and differ per environment.

**`midtrans_payout_coverage`** and **`midtrans_payout_coverage_journals`**: §5.4.

**`midtrans_payout_rejections`** (migration 0074, expand-only): `payout_id pk` (`^P[0-9]{6,20}$`), `reason` (3 to
500 characters), `rejected_by_staff_user_id null` (null only for rows the migration backfilled from earlier
rejections; their actor is in `audit_log`), `rejected_at`. One row = the owner rejected that payout id (§8 "Tolak").
0074 backfills it for every payout with an `owner_rejected` copy and no live row.
`journal_entry_id` → `journal_entries(id)` `ON DELETE RESTRICT`. A CHECK through a trigger allows
only `kind = 'manual'` journals that are not reversed at link time.

**Guard trigger on `journal_entries`** (`BEFORE INSERT`):

- It applies to `source_type = 'midtrans_payout'` and `kind = 'system'`.
- It raises if a `midtrans_payout_coverage` row exists for `source_id`.
- This is the database-level "never posted again" for P784240377 and any other covered payout. It
  holds even if a loader bug skips c5.

**Concurrency:**

- Ingest uses `INSERT … ON CONFLICT DO NOTHING RETURNING`.
- These all take `pg_advisory_xact_lock(hashtext('midtrans_payout:' || payout_id))` before reading
  the row and journal state, and write with conditional `UPDATE … WHERE status = <expected>
  RETURNING`:
  - "Bukukan setelah dicek"
  - "Tandai sudah dicatat manual"
  - "Batalkan pembukuan"
  - the runner's write for one W12 key
- So there is no check-then-write. Marking manual is **refused while the key has an active journal**
  ("Batalkan pembukuan dulu").

**Permissions:** the existing `accounting.manage` (actions, upload, settings) and `accounting.view`
(list, detail). No new permission rows.

**Rollback safety:** the previous release never reads these tables. The rule is behind
`defaultPostingSources`, and the endpoint answers 503 without its key.

---

## 8. Admin UI: Akuntansi › Payout Midtrans

**Route:** `/accounting/midtrans-payouts` (list) and `/accounting/midtrans-payouts/[id]` (detail).
Every page, action and the download route checks permissions on the server (`requirePermission`).

**List.** Tabs with counts:

| Tab | Rows |
|---|---|
| **Dibukukan** | an active W12 journal exists |
| **Perlu dicek** | `needs_review`; `pending` or `approved` with an open posting issue |
| **Ditolak** | `rejected`, `duplicate` |
| **Sudah dicatat manual** | `manual`, plus coverage rows with no email yet ("email belum masuk") |

- **Columns:** tanggal email, payout id, bruto, MDR+biaya, bersih, status/alasan (Indonesian text
  per issue code), jurnal (link).
- Two layouts, `CardList` for phones and `TableContainer` for desktop
  (`packages/ui/src/components/Table.tsx`). The e2e test asserts both (390 and 1280).
- **Header:** "Email terakhir diterima: <tanggal>", plus the buttons "Unggah email (.eml)" and
  "Pengaturan rekening tujuan".

**Detail.**

- **Parsed numbers:** the six lines in rupiah, with decimals when not ,00.
- **Recomputed net** and the result of each check c1 to c7, in plain Indonesian.
- **Destination** (bank, name, branch, `••••1234`) compared with the settings.
- **Open 1-1301** on the email date.
- **Journal link,** or the coverage journals' links for a manual row.
- **"Unduh email asli (.eml)":** `accounting.manage` only, `Content-Disposition: attachment`,
  `Cache-Control: no-store`. The raw email is bukti for the journal. The "Download Payout Details"
  link inside it is never fetched by the server and never rendered as a link.
- Audit history: who did what, and when.

**Actions** (all require `accounting.manage`):

- **"Bukukan setelah dicek"** is available for `pending` with only these issues, and for `voided`:
  - c4: confirming means "the money went to this account", for example after the owner changed
    banks. The settings should be updated too.
  - c6: requires picking a **remainder account** and shows `remainder = gross − open`. The picker
    lists active, non-header **revenue**, **other income** and **equity** accounts. A test paid
    with the owner's own money is the owner's call, for example 3-1001; the payment link in §1 went
    to 4-1101.
  - c7: after the D-9 check in §6.4.
  - `midtrans_payout_conflict`.
  - `needs_review` with `review_reason = 'dkim_expired'` (§4.3): the owner checks the email by hand,
    for example against the Midtrans dashboard. The detail page says: "Tanda tangan email dari
    Midtrans sudah kedaluwarsa saat diterima. Isi email terbukti asli per waktu pengiriman, tetapi
    perlu dicek sebelum dibukukan." All checks c1 to c8 still run after approval.

  A note is always required. The action sets `approved` and the next run posts.

  It is **never** available for c1/c2/c3 (arithmetic: the parse is wrong), c5 (covered or
  duplicate), `needs_review` from a parse failure (even when also `dkim_expired`), or `rejected`.
- **"Tandai sudah dicatat manual":**
  - Pick 1 to 10 manual journals by JU number. They must be active, `kind = 'manual'`, and in any
    month.
  - A warning, not a block, appears if none of them touches 1-1301 or 1-1201.
  - Note required.
  - Writes coverage plus links, and sets `manual`.
  - Refused while an active W12 journal exists.
  - Also available for `needs_review` rows (parse failed or `dkim_expired`).
  - Also available with no email at all: **"Tandai payout manual"** with a typed payout id. The
    same action is on a manual journal's detail page: "Tandai menutup payout Midtrans".
- **"Batalkan pembukuan"**: §6.5.
- **"Tolak"** (owner decision 6 Dec 2026, D-28 note): available for `pending` and `needs_review` rows with no active
  journal, reason required. The rejection applies to the **payout id**, not to one copy:
  - the row becomes `duplicate` with `reject_reason = 'owner_rejected'`, and the payout id is written to
    `midtrans_payout_rejections` (migration 0074);
  - every later copy with that payout id (a re-forward, an upload, different bytes) is stored as `duplicate` /
    `owner_rejected` under the per-payout lock, and never posts;
  - W12's eligibility refuses a rejected payout id, and 0074's version of the `journal_entries` guard refuses a W12
    journal for it in the database;
  - a row with no payout id (its parse found none) becomes `rejected` / `owner_rejected`, also when its signature
    had expired (0074 widens the `dkim_expired` CHECK for exactly that).
- **"Batalkan tolakan"** (requires `accounting.manage`, reason required, audited as `unreject`): on a rejected copy
  while its payout id is still rejected. Deletes the rejection; that copy goes back to what ingest would have stored
  (`manual` if covered, `needs_review` for a parse failure or an expired signature, else `pending`, which the next
  run posts), unless the payout already has a live row or the copy's raw email was purged (§9.3): then only the
  rejection is lifted and the owner uploads the email again.
- **"Bukukan setelah dicek"** is refused when a check fails that the page did not show as waived when it was
  opened (review fix, 6 Dec 2026): the owner never approves a failure they did not see.
- **"Pengaturan rekening tujuan"**: bank name, account name, last 4 digits. Changes are recorded in
  `audit_log` (old/new value, who, when). Saving re-runs W12 so held c4 rows re-evaluate.

**Navigation:** an entry under Akuntansi. The overview "Perlu tindakan" list counts W12 issues
through the existing posting-issue count (no separate widget).

---

## 9. Security, privacy, operations

### 9.1 Secrets

- **One HMAC key**, 48 random bytes in base64: `MIDTRANS_PAYOUT_EMAIL_HMAC_KEY` in the admin env,
  and `PAYOUT_HMAC_KEY` as a Worker secret.
- Set **only through the owner's existing flow:**
  - `deploy/set-env-var.sh ~/ammari-secrets/prod-admin.env MIDTRANS_PAYOUT_EMAIL_HMAC_KEY < keyfile`
    (deploy-prod.md §3.3, then upload + recreate admin).
  - `wrangler secret put PAYOUT_HMAC_KEY < keyfile`.
  - Then delete `keyfile`.
- Never in the repo, a command line or a log. `deploy/set-env-var.sh --check` confirms it is set.
- **Rotation:** set the new value on both sides within the same few minutes. Mail that arrives in
  between bounces and is re-sent by upload.
- Dev has no key, so the endpoint returns 503 there. Tests use a fixed test key.

### 9.2 Logging

- **Never logged** (app or Worker): raw bodies, subjects, account names, account digits, amounts.
- **App log lines:** row id, payout id, status, reject/issue code, byte size, HMAC fail count.
- `auth_details` is allowlisted (§7). `parse_problems` are codes only.

### 9.3 Retention

- **Raw MIME of an email linked to a posted journal or coverage** (`approved`, posted `pending`,
  `manual`, `voided`): kept **10 years**. It is the bukti for the journal (UU KUP Pasal 28 ayat 11),
  so it is never purged by the job.
- **`rejected` with no Midtrans-domain DKIM signature at all** (`dkim_missing`, `dkim_wrong_domain`;
  Session 3): the raw MIME is **never stored**. A `d=…midtrans.com` signature that is present but fails
  (a rotated key, a body changed in forwarding) keeps its bytes under the 90-day rule below. The row keeps `raw_sha256` (idempotency), the reason code and the allowlisted
  `auth_details`, and is written as already purged (`raw_mime` null, `raw_purged_at` = receipt). Such bytes
  are anyone's junk, and the owner's Gmail still holds any genuine original.
- **Other `rejected` (a valid Midtrans signature, then From/Subject/Date failed) and `duplicate`** (owner-rejected
  copies included): the raw MIME is nulled after **90 days** (built 6 Dec 2026, `purgeMidtransPayoutRawEmails` in
  `packages/commerce/src/maintenance/retention.ts`, batched like the other steps; a copy of a payout id that is
  still rejected is kept until "Batalkan tolakan", which may restore it) by the existing daily
  retention job (`apps/web/src/app/api/internal/retention`, a new step: `UPDATE … SET raw_mime =
  null, raw_purged_at = now() WHERE status IN ('rejected','duplicate') AND received_at < now() -
  interval '90 days' AND raw_mime IS NOT NULL`). The rows and codes stay.
- **`needs_review` from a parse failure:** kept until resolved, then follows the rule above for its
  final status.

### 9.4 Other

- **Idempotency:** `raw_sha256` unique (ingest), `payout_id` partial unique (one live payout), the
  posting key (one active journal), and the coverage trigger.
- **Rate limit:** §3.3.4. **Size:** 512 KiB in the Worker, the endpoint and the upload.
- **Customer sessions:** the endpoint is on the admin host only, and the storefront has no route to
  it.

### 9.5 Close warnings (`periodWarnings`, warn, never block)

- **"Payout Midtrans belum masuk":** at the close of month M, the 1-1301 balance at month end is
  greater than the sum of W1 debits dated in the last **7 days** of M. In words, money paid more
  than a week before month end has not been paid out according to the books.
  - The warning shows the amount and links to Payout Midtrans and the Rekonsiliasi page.
  - It also covers "Gmail stopped forwarding", a payout that sits held, and a test transaction
    hiding in an earlier payout (§6.2).
- **"Ada payout Midtrans perlu dicek":** an open W12 issue dated in M. This is already covered by
  the existing open-issue close override. The text names it.

---

## 10. Owner runbook (one step at a time, for the owner; no agent touches Cloudflare, Gmail or the VPS)

Do the steps in order. Do not start a step until the previous one shows its expected result.

**R0. Confirm the DKIM domain. ✅ DONE (3 Dec 2026).**

The owner checked "Show original" on the 20 Nov email: SPF pass, DMARC pass, DKIM pass with
`d=reporting.mp.midtrans.com`, `From: noreply@midtrans.com`. The full results are in §4.2.

Still to do before Session 2's local check: in Gmail, ⋮ → **Download message** on the same email.
Save the `.eml` to `~/ammari-secrets/midtrans-payout-P784240377.eml`. It is never committed: it holds
the account name.

**R0 addendum (5 Dec 2026): the local check on that file.**

- The first run gave `dkim: fail` / `verify: rejected (dkim_fail)`, although Gmail showed DKIM pass on
  20 Nov.
- `--diagnose` (codes and DKIM tags only, no personal data) found:
  - **File:** CRLF line endings only.
  - **Signature 1:** `d=reporting.mp.midtrans.com`, `s=pic`, `c=relaxed/relaxed`. Key found. mailauth
    `neutral`, reason `"expired"`. So Midtrans signs with an `x=` expiry, and the 20 Nov signature has
    passed it.
  - **Signature 2:** `d=mailgun.org`, mailauth `"no key"`. It is ignored, because the key is not
    looked up for non-Midtrans domains.
- **Consequence:** §4.3. An expired but otherwise valid Midtrans signature is re-verified as of its
  `t=` and held as *Perlu dicek* (`dkim_expired`). It is never rejected and never auto-posted.
- **Window confirmed (6 Dec 2026): 2 hours.** The 20 Nov email carries `t=2026-11-19T21:12:01Z`,
  `x=2026-11-19T23:12:01Z`. Gmail's filter forward normally reaches the endpoint within seconds, so a live
  email arrives fresh. Design consequences (Session 3):
  - Gmail → Worker → endpoint never queues or delays (one 2 s in-Worker retry at most); the endpoint
    verifies and stores within the request or answers an error.
  - A retryable failure makes the Worker fail the delivery **temporarily** (§3.2 step 4), so Gmail retries;
    anything that arrives after `x=` (a late retry, an upload, a forward-as-attachment) is stored as
    `dkim_expired` (*Perlu dicek*), never lost and never auto-posted.

**R1. Email Routing on `in.ammari.id`.**

1. Cloudflare dashboard → `ammari.id` → **DNS** → screenshot or list the existing MX and TXT
   records for `ammari.id` and `mail.ammari.id`.
2. **Email** → **Email Routing** → **Settings** → **Add subdomain** `in.ammari.id`. Accept the MX and
   SPF records it adds **for `in.ammari.id` only**.
3. Back in **DNS**: the apex and `mail.` records are exactly as in step 1. If anything there changed,
   stop and undo.
4. **Destination addresses** → add the owner's Gmail, then click the link in Cloudflare's
   verification email.

**R2. Deploy the Worker.**

1. In the repo: `cd infra/cloudflare/payout-email-worker && pnpm install && pnpm test`.
2. `npx wrangler login` (browser).
3. Generate the key into a file, never displayed:
   `umask 077; openssl rand -base64 48 > ~/ammari-secrets/payout-hmac.key`.
4. `npx wrangler secret put PAYOUT_HMAC_KEY < ~/ammari-secrets/payout-hmac.key`.
5. `npx wrangler secret put OWNER_FORWARD_TO` (type the Gmail address at the hidden prompt).
6. `npx wrangler deploy`.
7. Email Routing → **Routing rules** → custom address `payout@in.ammari.id` → action **Send to a
   Worker** → `ammari-payout-email`. Catch-all → **Drop**.

**R3. Set the key in the admin app (prod).**

1. Run each command and confirm it reports the key as set:

   ```
   deploy/set-env-var.sh ~/ammari-secrets/prod-admin.env MIDTRANS_PAYOUT_EMAIL_HMAC_KEY < ~/ammari-secrets/payout-hmac.key
   deploy/set-env-var.sh --check ~/ammari-secrets/prod-admin.env MIDTRANS_PAYOUT_EMAIL_HMAC_KEY
   deploy-prod/upload-prod-env.sh
   ssh … 'cd /opt/ammari-prod && ./recreate-active-slot.sh admin'
   ```

2. `rm ~/ammari-secrets/payout-hmac.key`.
3. In admin, **Akuntansi › Payout Midtrans › Pengaturan rekening tujuan**: enter BCA, the account
   name as it appears in the email, and the last 4 digits.

**R4. Gmail forwarding + filter.**

1. Gmail → Settings → **Forwarding and POP/IMAP** → **Add a forwarding address** →
   `payout@in.ammari.id`.
2. Gmail sends a confirmation email there. The Worker forwards it back to your inbox (it is not
   from Midtrans). Open it and click the link, or enter the code. If it does not arrive within 10
   minutes, check Email Routing → **Activity log** and stop.
3. Gmail search: `from:(noreply@midtrans.com) subject:("Payout Request")` → **Create filter** →
   **Forward it to** `payout@in.ammari.id`. Leave "Also apply to matching conversations" **unticked**,
   so old emails are not bulk-forwarded.
4. Keep forwarding set to "keep Gmail's copy in the Inbox".

**R5. Test with the already-booked 20 Nov email (it must end as "Sudah dicatat manual", never
posted).**

1. In Gmail, open the 20 Nov email → ⋮ → **Forward as attachment** → to `payout@in.ammari.id` → send.
2. Within a minute, **Akuntansi › Payout Midtrans › Sudah dicatat manual** shows P784240377, with
   the three journals linked (JU-202611-0018, JU-202611-0019, JU-202612-0001). Its detail page shows
   the six numbers matching the email and every check result.
3. **Jurnal umum,** filtered by source "Payout Midtrans": **no** journal. The ledger balances of
   1-1201, 1-1301 and 6-1203 are unchanged from before the test.
4. Send it again: the result is "duplikat" (no new row in the list, endpoint `duplicate`).
5. Optional: upload the `.eml` from R0 via **Unggah email (.eml)**. It is a duplicate too.
6. **Expected with an old email (§4.3):** its Midtrans signature is past `x=`, so the row carries
   `dkim_expired`. P784240377 is covered, so it still ends in **Sudah dicatat manual**, never posted.
   Any other old, uncovered payout email forwarded or uploaded later ends in **Perlu dicek**
   ("tanda tangan kedaluwarsa"). Only "Bukukan setelah dicek" or "Tandai sudah dicatat manual"
   moves it on.
7. If it shows under **Ditolak** with `dkim_*`, or under **Perlu dicek** with any reason other than
   `dkim_expired`, stop and send the agent the reason code only.

**R6. Live.** The next real payout email posts on its own. Check it on the list the next morning for
the first two weeks. After that, rely on the close warnings (§9.5).

---

## 11. Sessions

Each session has scoped tests only (the named files, no full e2e run), `/code-review` with the
listed reviewers, one session per conversation, and the owner commits.

| # | Model | Scope | Tests (scoped) | Reviewers |
|---|---|---|---|---|
| 1 | **Opus** | Migration: the 4 tables, CHECKs, partial uniques, coverage-link trigger, `journal_entries` guard trigger, seed of P784240377 (links only on exact match). Drizzle schema in `packages/db/src/schema/midtrans-payouts.ts`. `db:generate`, then **read the SQL**. | `packages/db/test/midtrans-payouts.test.ts` against `ammari_e2e`/scratch DB: uniques, CHECKs, trigger blocks a covered insert, seed idempotent, seed links nothing on mismatched JU rows. | database-reviewer, typescript-reviewer |
| 2 | **Opus** | `packages/accounting/src/midtrans-payout/`: `verify.ts` (server-only, mailauth, the §4.2 rules, wrapped-message pick), `parse.ts` (§5, TDD), `ingest.ts` (verify → parse → coverage → store, one transaction). Fixtures: **synthetic** emails modelled on the real layout (fake name/digits), signed with a test DKIM key served by a stubbed resolver. The real `.eml` is never in the repo. Owner-run local check against R0's file: a script that prints only `dkim pass/fail`, `parse ok/problems`, and the payout id. | `pnpm --filter @ammari/accounting test -- midtrans-payout` (parse: every label missing/extra/duplicated, negative on gross, unmasked number, `Rp 1.234,50`; verify: `d=reporting.mp.midtrans.com` passes, foreign or look-alike `d=` → `dkim_wrong_domain`, l= tag, sha1, unsigned date, wrapped vs inline forward; ingest: duplicate, conflict, covered → manual) | typescript-reviewer, security-reviewer, silent-failure-hunter |
| 3 ✅ | **Opus** | Endpoint route + proxy exemption + throttle key + Worker (`infra/cloudflare/payout-email-worker`, its own vitest with a fake `ForwardableEmailMessage`). | `pnpm --filter @ammari/admin test -- inbound/midtrans-payout-email` (503 without key, 401 bad/old signature, 413, 429, duplicate replay, body never logged), `pnpm --filter payout-email-worker test` (candidate routing, loop guard, setReject on failure, size cap) | security-reviewer, typescript-reviewer, silent-failure-hunter |
| 4 ✅ | **Opus** | Rule W12 v1 + loader (open 1-1301 SQL) + `defaultPostingSources` + issue codes + close warnings; the loader and rule call `midtransPayoutPostingEligibility` first (§6.1 Eligibility: `dkim_expired` posts only when approved by the owner); delete `midtransSettlementRule`; accounting.md §4.2 W5/W12 rows and §6.3 check 3a text. | `packages/accounting/test/midtrans-payout-rule.test.ts` (c1 to c8, rounding edges, remainder, refund hold, void → reversal, closed month → first open month), `apps/admin/src/lib/accounting/midtrans-payout.test.ts` (DB: covered never posts even with a forced snapshot; a `dkim_expired` row never posts unless approved; P784240377 replay posts nothing; ledger balances unchanged) | database-reviewer, typescript-reviewer |
| 5 | **Sonnet** | Admin UI: list (CardList + TableContainer), detail, the four actions, upload, settings, journal-detail "Tandai menutup payout Midtrans", nav entry, Indonesian issue texts. | One e2e spec `apps/admin/e2e/midtrans-payouts.spec.ts` at **390 and 1280** (tabs, detail, approve with remainder, mark manual, permission denied for view-only). Action unit tests for permission + refusal paths. | react-reviewer, typescript-reviewer, security-reviewer |
| 6 | **Sonnet** | Docs: runbook into `docs/deploy-prod.md` (new §), `docs/deploy.md` env var line, `.env.example` key (empty), this plan's status. | none (docs) | — |

---

## 12. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| **Midtrans changes the email template** | Parse fails | Strict parser → *Perlu dicek* with codes and nothing posted. The owner marks it manual or uploads after a parser fix. Never a guess. |
| **Midtrans changes its DKIM domain or signing ESP** | Every email lands in *Ditolak* (`dkim_*`) | It shows in the list, and the 1-1301 aging warning catches it at close. A fix is a code change to the allowed domain list, after the owner confirms with *Show original*. |
| **Gmail stops forwarding** (filter deleted, forwarding disabled, account security change) | Nothing arrives, silently | "Email terakhir diterima" on the page, and the close warning **"Payout Midtrans belum masuk"** from 1-1301 aging (§9.5). The fix is "Unggah email (.eml)". |
| **Endpoint or VPS down when mail arrives** | Worker gets an error | The Worker fails the delivery temporarily (4xx) and Gmail retries; a retry after the 2-hour `x=` lands as `dkim_expired` (*Perlu dicek*). If Gmail gives up, it bounces to the owner's inbox (visible), and the owner re-sends by upload. |
| **Test or payment-link money hidden inside gross ≤ open** | 1-1301 understated until a later payout | Accepted (§6.2). The aging warning surfaces the gap, and the accountant corrects it by manual journal. |
| **Payout mixes orders before and after W2's switch** | MDR double or missing | The switch is allowed only at an open 1-1301 of 0 (§6.3). |
| **Hand journal and W12 both book the same payout** | Double bank inflow | Coverage + DB trigger. Marking manual is refused while W12 is active. The P784240377 seed. Remaining case: the owner books a *new* payout by hand **and** the email posts. Process rule from go-live (R6): Midtrans payouts are never booked by hand. If one is, mark it with "Tandai menutup payout Midtrans" before the email arrives; afterwards, "Batalkan pembukuan" on one of the two. |
| **HMAC key leak** | An attacker can submit emails | It still needs a valid Midtrans DKIM signature and a destination match, so the worst case is noise in *Ditolak*. Rotate the key (§9.1). |
| **Cloudflare WAF challenges the Worker's POST** | Every ingest fails, and bounces | Checked in Session 3 and R5. A path-scoped skip rule if needed. |
| **Wrong destination settings** | Every payout held on c4 | Visible on the detail page. Fix the settings and every row re-evaluates. |

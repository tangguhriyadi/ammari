import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// Next.js 16 renamed `middleware.ts` to `proxy.ts` and defaults it to the Node.js runtime, which
// is what makes a real, database-backed session check (not just an optimistic cookie decode)
// possible here — see node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md.
//
// This is a COARSE gate only: "is there any valid staff session at all". It intentionally does
// NOT check permissions — that's requirePermission()'s job in every page/action/route handler.
// Per Next's own data-security guide, Server Functions aren't separate routes in this matcher
// chain, so this can never be the only authorization boundary.
// "/robots.txt" (app/robots.ts, disallow-all) must be readable by a crawler with no session, or
// it would get the /login redirect instead of the rule.
const PUBLIC_PATHS = ["/login", "/robots.txt"];

/** The only paths the `video-worker` service (this image with VIDEO_WORKER=on, its own minimal env
 * with no auth secrets) answers: the container health check and the queue route. Everything else
 * is not found there, so the worker never serves the admin UI or a sign-in. */
const VIDEO_WORKER_PATHS = ["/api/health", "/api/internal/videos/process"];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (process.env.VIDEO_WORKER?.trim() === "on" && !VIDEO_WORKER_PATHS.includes(pathname)) {
    return new NextResponse("not found", { status: 404 });
  }
  // "/api/test" is the e2e-only sign-in backdoor (app/api/test/login/route.ts) — proxy merely
  // lets the request reach the handler; the real fail-closed gate (NODE_ENV, an explicit opt-in
  // flag, an @e2e.ammari.test email suffix, and a localhost-only check) lives there, not here.
  // "/api/health" (docs/deploy.md) must stay reachable with no session — Docker Compose's own
  // healthcheck and the deploy script's post-restart poll both call it unauthenticated.
  // "/logos" (public/logos/*, e.g. the Google sign-in "G") must stay reachable with no session
  // too — the matcher below only exempts `_next/static`/`_next/image`/favicon.ico, so without
  // this an `<img src="/logos/...">` on the unauthenticated /login page itself would 307-redirect
  // to /login, rendering as a broken image (confirmed by curling it directly). Static brand
  // assets only — never a path an authorization decision should hang on.
  if (
    PUBLIC_PATHS.includes(pathname) ||
    pathname.startsWith("/api/auth") ||
    pathname.startsWith("/api/test") ||
    pathname === "/api/health" ||
    // The Cloudflare Email Worker's Midtrans payout ingest (docs/plans/midtrans-payout-email.md §3.3). Exact
    // path, never a prefix: the route's HMAC + timestamp check is its authorization, not a staff session.
    pathname === "/api/inbound/midtrans-payout-email" ||
    // The video worker's queue route (docs/plans/hero-carousel-and-product-video.md §3.3). Exact
    // path: the cron bearer secret + proxy-header refusal in the route is its authorization.
    pathname === "/api/internal/videos/process" ||
    pathname.startsWith("/logos/")
  ) {
    return NextResponse.next();
  }

  // Loaded here, not at module top: the video worker has no staff auth config at all
  // (BETTER_AUTH_URL / STAFF_BETTER_AUTH_SECRET are not in env/video-worker.env), and every path it
  // answers returned above.
  const { staffAuth } = await import("@/lib/auth/staff");
  const session = await staffAuth.api.getSession({ headers: request.headers });
  if (!session) {
    const response = NextResponse.redirect(new URL("/login", request.url));
    // A response built here does not reliably carry next.config.ts headers(); set it explicitly.
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    return response;
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

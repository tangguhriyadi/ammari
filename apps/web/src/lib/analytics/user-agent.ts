import type { AnalyticsBrowser, AnalyticsDevice } from "@ammari/db/schema";

// Device and browser (docs/plans/visitor-analytics.md §3.3). These two values are the only parts of a
// User-Agent ever stored; the raw string is not. Pure, small, no dependency. iPadOS 13+ in its default
// "desktop site" mode sends a Mac UA and counts as desktop: no header can tell them apart.

export interface ParsedUserAgent {
  device: AnalyticsDevice;
  browser: AnalyticsBrowser;
}

function deviceOf(ua: string, chUaMobile: string | null): AnalyticsDevice {
  if (/iPad|Tablet|PlayBook|Silk|Kindle/i.test(ua)) return "tablet";
  if (/Mobi|iPhone|iPod|Windows Phone|Opera Mini/i.test(ua)) return "mobile";
  // Android without "Mobile" is a tablet (Google's own UA convention).
  if (/Android/i.test(ua)) return "tablet";
  if (chUaMobile === "?1") return "mobile";
  return "desktop";
}

function browserOf(ua: string): AnalyticsBrowser {
  // In-app browsers first: they embed a Chrome/Safari engine token too.
  if (/\bInstagram\b/.test(ua)) return "instagram";
  if (/FBAN|FBAV|FB_IAB/.test(ua)) return "facebook";
  if (/musical_ly|BytedanceWebview|\bTikTok\b/.test(ua)) return "tiktok";
  if (/SamsungBrowser\//.test(ua)) return "samsung";
  if (/\bOPR\/|Opera|OPiOS|YaBrowser|UCBrowser|MiuiBrowser|HeyTapBrowser|Line\//.test(ua)) return "other";
  if (/Edg\/|EdgA\/|EdgiOS\//.test(ua)) return "edge";
  if (/Firefox\/|FxiOS\//.test(ua)) return "firefox";
  if (/CriOS\/|Chrome\//.test(ua)) return "chrome";
  if (/Safari\//.test(ua) && /iPhone|iPad|iPod|Macintosh/.test(ua)) return "safari";
  return "other";
}

/** `chUaMobile` is the `Sec-CH-UA-Mobile` request header ("?1" / "?0"), sent by Chromium. */
export function parseUserAgent(ua: string, chUaMobile: string | null = null): ParsedUserAgent {
  return { device: deviceOf(ua, chUaMobile), browser: browserOf(ua) };
}

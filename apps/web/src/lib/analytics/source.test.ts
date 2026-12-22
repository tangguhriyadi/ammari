import { describe, expect, test } from "vitest";
import { classifySource, isLinkInBioEntry } from "./source";

// docs/plans/visitor-analytics.md §3.3, owner answer 5: utm_source first, then the external referrer
// host, then in-app browser markers in the UA, then "direct" (Langsung). "Link in bio" is never a
// source; it is the separate entry flag.

const CHROME_ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-A155F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const INSTAGRAM_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 351.0.0.20.98 (iPhone14,7; iOS 17_5; id_ID; id; scale=3.00; 1170x2532; 640166123)";
const TIKTOK_ANDROID = "Mozilla/5.0 (Linux; Android 13; Infinix X6833B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36 trill_340302 JsSdk/1.0 NetType/WIFI Channel/googleplay AppName/musical_ly app_version/34.3.2 ByteLocale/id ByteFullLocale/id Region/ID BytedanceWebview/d8a21c6";
const TIKTOK_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 TikTok 34.5.0";
const FACEBOOK_ANDROID = "Mozilla/5.0 (Linux; Android 12; RMX3263) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/445.0.0.34.118;]";
const FACEBOOK_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/440.0.0.33.116;FBBV/541009452]";

describe("classifySource", () => {
  test("utm_source wins over the referrer and the UA, through the alias map", () => {
    expect(classifySource({ utmSource: "ig", referrerHost: "www.google.com", ua: TIKTOK_ANDROID })).toBe("instagram");
    expect(classifySource({ utmSource: "instagram", referrerHost: null, ua: CHROME_ANDROID })).toBe("instagram");
    expect(classifySource({ utmSource: "wa", referrerHost: null, ua: CHROME_ANDROID })).toBe("whatsapp");
    expect(classifySource({ utmSource: "whatsapp", referrerHost: null, ua: CHROME_ANDROID })).toBe("whatsapp");
    expect(classifySource({ utmSource: "fb", referrerHost: null, ua: CHROME_ANDROID })).toBe("facebook");
    expect(classifySource({ utmSource: "tt", referrerHost: null, ua: CHROME_ANDROID })).toBe("tiktok");
    expect(classifySource({ utmSource: "tiktok", referrerHost: null, ua: CHROME_ANDROID })).toBe("tiktok");
    expect(classifySource({ utmSource: "google", referrerHost: null, ua: CHROME_ANDROID })).toBe("google");
    expect(classifySource({ utmSource: "shopee", referrerHost: null, ua: CHROME_ANDROID })).toBe("shopee");
  });

  test("an unknown utm_source is 'other', never direct", () => {
    expect(classifySource({ utmSource: "newsletter", referrerHost: null, ua: CHROME_ANDROID })).toBe("other");
  });

  test("a link-in-bio utm_source (the old /links links) is ignored, so the real source shows", () => {
    expect(classifySource({ utmSource: "linkinbio", referrerHost: "l.instagram.com", ua: CHROME_ANDROID })).toBe("instagram");
    expect(classifySource({ utmSource: "linkinbio", referrerHost: null, ua: INSTAGRAM_IOS })).toBe("instagram");
    expect(classifySource({ utmSource: "linkinbio", referrerHost: null, ua: CHROME_ANDROID })).toBe("direct");
  });

  test("referrer hosts", () => {
    const cases: [string, string][] = [
      ["www.google.com", "google"],
      ["www.google.co.id", "google"],
      ["google.com", "google"],
      ["instagram.com", "instagram"],
      ["l.instagram.com", "instagram"],
      ["www.instagram.com", "instagram"],
      ["www.tiktok.com", "tiktok"],
      ["vt.tiktok.com", "tiktok"],
      ["l.facebook.com", "facebook"],
      ["lm.facebook.com", "facebook"],
      ["m.facebook.com", "facebook"],
      ["fb.com", "facebook"],
      ["wa.me", "whatsapp"],
      ["web.whatsapp.com", "whatsapp"],
      ["l.wl.co", "whatsapp"],
      ["shopee.co.id", "shopee"],
      ["shopee.com.my", "shopee"],
      ["www.bing.com", "other"],
      ["notgoogle.com", "other"],
      ["google.evil.example", "other"],
      ["instagram.com.evil.example", "other"],
    ];
    for (const [host, source] of cases) expect(classifySource({ utmSource: null, referrerHost: host, ua: CHROME_ANDROID }), host).toBe(source);
  });

  test("Android app referrers (android-app://<package>) map to their platform", () => {
    expect(classifySource({ utmSource: null, referrerHost: "com.instagram.android", ua: CHROME_ANDROID })).toBe("instagram");
    expect(classifySource({ utmSource: null, referrerHost: "com.whatsapp", ua: CHROME_ANDROID })).toBe("whatsapp");
    expect(classifySource({ utmSource: null, referrerHost: "com.google.android.googlequicksearchbox", ua: CHROME_ANDROID })).toBe("google");
    expect(classifySource({ utmSource: null, referrerHost: "com.zhiliaoapp.musically", ua: CHROME_ANDROID })).toBe("tiktok");
    expect(classifySource({ utmSource: null, referrerHost: "com.facebook.katana", ua: CHROME_ANDROID })).toBe("facebook");
  });

  test("the referrer wins over the UA marker", () => {
    expect(classifySource({ utmSource: null, referrerHost: "www.google.com", ua: INSTAGRAM_IOS })).toBe("google");
  });

  test("in-app browser markers when there is no referrer", () => {
    expect(classifySource({ utmSource: null, referrerHost: null, ua: INSTAGRAM_IOS })).toBe("instagram");
    expect(classifySource({ utmSource: null, referrerHost: null, ua: TIKTOK_ANDROID })).toBe("tiktok");
    expect(classifySource({ utmSource: null, referrerHost: null, ua: TIKTOK_IOS })).toBe("tiktok");
    expect(classifySource({ utmSource: null, referrerHost: null, ua: FACEBOOK_ANDROID })).toBe("facebook");
    expect(classifySource({ utmSource: null, referrerHost: null, ua: FACEBOOK_IOS })).toBe("facebook");
  });

  test("nothing at all is direct (Langsung); WhatsApp has no UA marker", () => {
    expect(classifySource({ utmSource: null, referrerHost: null, ua: CHROME_ANDROID })).toBe("direct");
    expect(classifySource({ utmSource: null, referrerHost: null, ua: "" })).toBe("direct");
  });
});

describe("isLinkInBioEntry", () => {
  test("entry on /links, or utm_medium=linkinbio", () => {
    expect(isLinkInBioEntry({ path: "/links", utmMedium: null })).toBe(true);
    expect(isLinkInBioEntry({ path: "/products/gamis-a", utmMedium: "linkinbio" })).toBe(true);
    expect(isLinkInBioEntry({ path: "/products/gamis-a", utmMedium: "social" })).toBe(false);
    expect(isLinkInBioEntry({ path: "/linkshop", utmMedium: null })).toBe(false);
    expect(isLinkInBioEntry({ path: "/", utmMedium: null })).toBe(false);
  });
});

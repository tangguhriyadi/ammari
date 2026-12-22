import { describe, expect, test } from "vitest";
import { isBotUserAgent } from "./bots";
import { parseUserAgent } from "./user-agent";

// docs/plans/visitor-analytics.md §3.3: device and browser are the only parts of a User-Agent kept.

const UAS = {
  chromeAndroid: "Mozilla/5.0 (Linux; Android 14; SM-A155F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  samsungInternet: "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  safariIphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  chromeIphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  safariIpad: "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  androidTablet: "Mozilla/5.0 (Linux; Android 13; SM-X205) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  chromeWindows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  edgeWindows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70",
  firefoxMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:133.0) Gecko/20100101 Firefox/133.0",
  safariMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  operaAndroid: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 OPR/86.0.0.0",
  instagramIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 351.0.0.20.98 (iPhone14,7; iOS 17_5; id_ID; id; scale=3.00; 1170x2532; 640166123)",
  tiktokAndroid: "Mozilla/5.0 (Linux; Android 13; Infinix X6833B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36 trill_340302 AppName/musical_ly BytedanceWebview/d8a21c6",
  facebookAndroid: "Mozilla/5.0 (Linux; Android 12; RMX3263) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/445.0.0.34.118;]",
};

describe("parseUserAgent", () => {
  test("device and browser for the common Indonesian-market agents", () => {
    expect(parseUserAgent(UAS.chromeAndroid)).toEqual({ device: "mobile", browser: "chrome" });
    expect(parseUserAgent(UAS.samsungInternet)).toEqual({ device: "mobile", browser: "samsung" });
    expect(parseUserAgent(UAS.safariIphone)).toEqual({ device: "mobile", browser: "safari" });
    expect(parseUserAgent(UAS.chromeIphone)).toEqual({ device: "mobile", browser: "chrome" });
    expect(parseUserAgent(UAS.safariIpad)).toEqual({ device: "tablet", browser: "safari" });
    expect(parseUserAgent(UAS.androidTablet)).toEqual({ device: "tablet", browser: "chrome" });
    expect(parseUserAgent(UAS.chromeWindows)).toEqual({ device: "desktop", browser: "chrome" });
    expect(parseUserAgent(UAS.edgeWindows)).toEqual({ device: "desktop", browser: "edge" });
    expect(parseUserAgent(UAS.firefoxMac)).toEqual({ device: "desktop", browser: "firefox" });
    expect(parseUserAgent(UAS.safariMac)).toEqual({ device: "desktop", browser: "safari" });
    expect(parseUserAgent(UAS.operaAndroid)).toEqual({ device: "mobile", browser: "other" });
  });

  test("in-app browsers are named by their app, not by the engine underneath", () => {
    expect(parseUserAgent(UAS.instagramIos)).toEqual({ device: "mobile", browser: "instagram" });
    expect(parseUserAgent(UAS.tiktokAndroid)).toEqual({ device: "mobile", browser: "tiktok" });
    expect(parseUserAgent(UAS.facebookAndroid)).toEqual({ device: "mobile", browser: "facebook" });
  });

  test("Sec-CH-UA-Mobile ?1 makes a desktop-looking agent mobile; ?0 never overrides a phone", () => {
    expect(parseUserAgent(UAS.chromeWindows, "?1")).toEqual({ device: "mobile", browser: "chrome" });
    expect(parseUserAgent(UAS.chromeAndroid, "?0")).toEqual({ device: "mobile", browser: "chrome" });
  });

  test("an unknown agent is a desktop 'other'", () => {
    expect(parseUserAgent("curl-like/1.0")).toEqual({ device: "desktop", browser: "other" });
  });
});

describe("isBotUserAgent", () => {
  test("crawlers, previewers, headless browsers and HTTP libraries are bots", () => {
    const bots = [
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
      "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
      "WhatsApp/2.23.20.0 A",
      "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)",
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
      "python-requests/2.32.3",
      "curl/8.7.1",
      "Go-http-client/2.0",
      "UptimeRobot/2.0",
      "Mozilla/5.0 (compatible; Lighthouse) Chrome-Lighthouse",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 PTST/240101.000000",
    ];
    for (const ua of bots) expect(isBotUserAgent(ua), ua).toBe(true);
  });

  test("real browsers and in-app browsers are not bots; an empty agent is", () => {
    for (const ua of Object.values(UAS)) expect(isBotUserAgent(ua), ua).toBe(false);
    expect(isBotUserAgent("")).toBe(true);
    expect(isBotUserAgent("   ")).toBe(true);
  });
});

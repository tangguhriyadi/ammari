// Bot User-Agents (docs/plans/visitor-analytics.md §3.2 step 4, §7). In-house, no dependency. Most
// crawlers never run the beacon's JavaScript anyway; this catches the ones that do (Googlebot's
// renderer, headless browsers, Lighthouse, link previewers) and plain HTTP clients hitting the
// route directly. Deliberately NOT a bare /bot/i: phone brands like "CUBOT" would match.

const BOT_UA = new RegExp(
  [
    "[a-z]bot\\/", // Googlebot/2.1, bingbot/2.0, AhrefsBot/7.0, GPTBot/1.2, ClaudeBot/1.0, UptimeRobot/2.0
    "\\bbot\\b",
    "crawler",
    "spider",
    "slurp",
    "facebookexternalhit",
    "facebookcatalog",
    "^whatsapp\\/", // WhatsApp's link preview fetcher (the app itself opens links in the browser)
    "telegrambot",
    "twitterbot",
    "discordbot",
    "linkedinbot",
    "pinterest\\/",
    "headless",
    "lighthouse",
    "pagespeed",
    "\\bptst\\/", // WebPageTest
    "google-inspectiontool",
    "mediapartners-google",
    "adsbot",
    "apis-google",
    "feedfetcher",
    "bytespider",
    "petalbot",
    "yandex",
    "baiduspider",
    "semrush",
    "mj12",
    "dotbot",
    "ccbot",
    "anthropic",
    "perplexity",
    "phantomjs",
    "selenium",
    "puppeteer",
    "playwright",
    "scrapy",
    "python",
    "^curl\\/",
    "^wget",
    "go-http-client",
    "okhttp",
    "^java\\/",
    "axios\\/",
    "node-fetch",
    "undici",
    "httpclient",
    "uptime",
    "pingdom",
    "statuscake",
    "monitor",
  ].join("|"),
  "i",
);

export function isBotUserAgent(ua: string): boolean {
  const value = ua.trim();
  return value === "" || BOT_UA.test(value);
}

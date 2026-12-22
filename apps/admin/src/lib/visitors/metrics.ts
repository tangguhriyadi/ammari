import { ANALYTICS_OTHER_PAGES_PATH, type AnalyticsBrowser, type AnalyticsDevice, type AnalyticsSource } from "@ammari/db/schema";

// "Pengunjung" figures (docs/plans/visitor-analytics.md §6). Pure: the loaders return rollup rows,
// this module sums them over a range and derives the numbers on screen. Percentages are integer basis
// points, never floats; money is whole rupiah.

export interface DailyRow {
  day: string;
  visitors: number;
  sessions: number;
  pageViews: number;
  funnelViewItem: number;
  funnelAddToCart: number;
  funnelBeginCheckout: number;
  funnelPurchase: number;
  purchases: number;
  purchaseRevenue: number;
}

export interface Totals {
  /** The sum of the daily uniques: "Pengunjung unik dihitung per hari". */
  visitors: number;
  sessions: number;
  pageViews: number;
  funnelViewItem: number;
  funnelAddToCart: number;
  funnelBeginCheckout: number;
  funnelPurchase: number;
  purchases: number;
  purchaseRevenue: number;
}

export const EMPTY_TOTALS: Totals = {
  visitors: 0,
  sessions: 0,
  pageViews: 0,
  funnelViewItem: 0,
  funnelAddToCart: 0,
  funnelBeginCheckout: 0,
  funnelPurchase: 0,
  purchases: 0,
  purchaseRevenue: 0,
};

export function sumDaily(rows: readonly DailyRow[]): Totals {
  const totals = { ...EMPTY_TOTALS };
  for (const row of rows) {
    totals.visitors += row.visitors;
    totals.sessions += row.sessions;
    totals.pageViews += row.pageViews;
    totals.funnelViewItem += row.funnelViewItem;
    totals.funnelAddToCart += row.funnelAddToCart;
    totals.funnelBeginCheckout += row.funnelBeginCheckout;
    totals.funnelPurchase += row.funnelPurchase;
    totals.purchases += row.purchases;
    totals.purchaseRevenue += row.purchaseRevenue;
  }
  return totals;
}

/** `part / whole` in basis points, rounded down so a tile never shows more than happened; null for
 * an empty whole (there is no rate of nothing). */
export function ratioBps(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.floor((part * 10_000) / whole);
}

/** Tingkat konversi (owner answer 4): sessions with a paid purchase / all sessions. */
export function conversionBps(totals: Pick<Totals, "funnelPurchase" | "sessions">): number | null {
  return ratioBps(totals.funnelPurchase, totals.sessions);
}

export interface DailyPoint {
  day: string;
  visitors: number;
  pageViews: number;
}

/** One point per day of the range; a day with no rollup row (not computed yet, or before collection
 * began) is zero. */
export function fillDaily(days: readonly string[], rows: readonly DailyRow[]): DailyPoint[] {
  const byDay = new Map(rows.map((row) => [row.day, row]));
  return days.map((day) => ({ day, visitors: byDay.get(day)?.visitors ?? 0, pageViews: byDay.get(day)?.pageViews ?? 0 }));
}

export interface FunnelStep {
  key: "view_item" | "add_to_cart" | "begin_checkout" | "purchase";
  label: string;
  count: number;
  /** Of the step before it; null for the first step. */
  stepBps: number | null;
  /** Of the first step. */
  overallBps: number | null;
}

/** Corong penjualan: Lihat produk, Keranjang, Checkout, Bayar (sessions reaching each step). */
export function funnelSteps(totals: Totals): FunnelStep[] {
  const counts = [
    { key: "view_item", label: "Lihat produk", count: totals.funnelViewItem },
    { key: "add_to_cart", label: "Keranjang", count: totals.funnelAddToCart },
    { key: "begin_checkout", label: "Checkout", count: totals.funnelBeginCheckout },
    { key: "purchase", label: "Bayar", count: totals.funnelPurchase },
  ] as const;
  const first = counts[0].count;
  return counts.map((step, index) => ({
    ...step,
    stepBps: index === 0 ? null : ratioBps(step.count, counts[index - 1]?.count ?? 0),
    overallBps: ratioBps(step.count, first),
  }));
}

// ---------- Labels ----------

export const SOURCE_LABELS: Record<AnalyticsSource, string> = {
  google: "Google",
  instagram: "Instagram",
  tiktok: "TikTok",
  facebook: "Facebook",
  whatsapp: "WhatsApp",
  shopee: "Shopee",
  direct: "Langsung",
  other: "Lainnya",
};

export const DEVICE_LABELS: Record<AnalyticsDevice, string> = { mobile: "Ponsel", tablet: "Tablet", desktop: "Komputer" };

export const BROWSER_LABELS: Record<AnalyticsBrowser, string> = {
  chrome: "Chrome",
  safari: "Safari",
  samsung: "Samsung Internet",
  firefox: "Firefox",
  edge: "Edge",
  instagram: "Browser Instagram",
  facebook: "Browser Facebook",
  tiktok: "Browser TikTok",
  other: "Lainnya",
};

/** "Instagram (lewat link in bio)": the session landed on /links or carried utm_medium=linkinbio. */
export function sourceLabel(source: AnalyticsSource, viaLinkInBio: boolean): string {
  const label = SOURCE_LABELS[source] ?? SOURCE_LABELS.other;
  return viaLinkInBio ? `${label} (lewat link in bio)` : label;
}

export function pageLabel(path: string): string {
  return path === ANALYTICS_OTHER_PAGES_PATH ? "Halaman lain" : path;
}

const regionNames = new Intl.DisplayNames(["id-ID"], { type: "region" });

/** "Bandung, Jawa Barat", "Indonesia" when there is no city, "Tidak diketahui" when nothing is known. */
export function locationLabel(location: { country: string; region: string; city: string }): string {
  const { country, region, city } = location;
  if (!country && !region && !city) return "Tidak diketahui";
  const parts = [city, region].filter(Boolean);
  if (parts.length > 0) return parts.join(", ");
  try {
    return (country && regionNames.of(country)) || country;
  } catch {
    return country;
  }
}

// ---------- Breakdowns ----------

export interface SourceRow {
  source: AnalyticsSource;
  viaLinkInBio: boolean;
  /** '' = no campaign. */
  campaign: string;
  sessions: number;
  visitors: number;
  purchases: number;
  revenue: number;
}

export interface SourceGroup {
  key: string;
  label: string;
  sessions: number;
  purchases: number;
  revenue: number;
  conversionBps: number | null;
  /** Campaigns with their own name, largest first. */
  campaigns: { campaign: string; sessions: number; purchases: number; revenue: number; conversionBps: number | null }[];
}

/** Sessions per source (with the link-in-bio flag as its own row), each with its campaigns. */
export function groupSources(rows: readonly SourceRow[]): SourceGroup[] {
  const groups = new Map<string, SourceGroup>();
  for (const row of rows) {
    const key = `${row.source}:${row.viaLinkInBio ? "bio" : "direct"}`;
    const group = groups.get(key) ?? { key, label: sourceLabel(row.source, row.viaLinkInBio), sessions: 0, purchases: 0, revenue: 0, conversionBps: null, campaigns: [] };
    group.sessions += row.sessions;
    group.purchases += row.purchases;
    group.revenue += row.revenue;
    if (row.campaign !== "") {
      const existing = group.campaigns.find((campaign) => campaign.campaign === row.campaign);
      if (existing) {
        existing.sessions += row.sessions;
        existing.purchases += row.purchases;
        existing.revenue += row.revenue;
      } else {
        group.campaigns.push({ campaign: row.campaign, sessions: row.sessions, purchases: row.purchases, revenue: row.revenue, conversionBps: null });
      }
    }
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => ({
      ...group,
      conversionBps: ratioBps(group.purchases, group.sessions),
      campaigns: group.campaigns
        .map((campaign) => ({ ...campaign, conversionBps: ratioBps(campaign.purchases, campaign.sessions) }))
        .sort((a, b) => b.sessions - a.sessions || a.campaign.localeCompare(b.campaign)),
    }))
    .sort((a, b) => b.sessions - a.sessions || a.label.localeCompare(b.label));
}

export interface ShareRow {
  key: string;
  label: string;
  sessions: number;
  shareBps: number;
}

/** Counts per key as rows with their share of the total, largest first. */
export function shareRows(entries: readonly { key: string; label: string; sessions: number }[]): ShareRow[] {
  const merged = new Map<string, { key: string; label: string; sessions: number }>();
  for (const entry of entries) {
    const existing = merged.get(entry.key);
    if (existing) existing.sessions += entry.sessions;
    else merged.set(entry.key, { ...entry });
  }
  const total = [...merged.values()].reduce((sum, entry) => sum + entry.sessions, 0);
  return [...merged.values()]
    .sort((a, b) => b.sessions - a.sessions || a.label.localeCompare(b.label))
    .map((entry) => ({ ...entry, shareBps: ratioBps(entry.sessions, total) ?? 0 }));
}

/** The first `limit` rows, the rest (and any existing "__rest" row) summed into one "Lainnya" row. */
export function topWithRest(rows: readonly ShareRow[], limit: number): ShareRow[] {
  const named = rows.filter((row) => row.key !== "__rest");
  const head = named.slice(0, limit);
  const tail = [...named.slice(limit), ...rows.filter((row) => row.key === "__rest")];
  if (tail.length === 0) return head;
  return [...head, { key: "__rest", label: "Lainnya", sessions: tail.reduce((sum, row) => sum + row.sessions, 0), shareBps: tail.reduce((sum, row) => sum + row.shareBps, 0) }];
}

import { describe, expect, test } from "vitest";
import { conversionBps, fillDaily, funnelSteps, groupSources, locationLabel, pageLabel, ratioBps, shareRows, sourceLabel, sumDaily, topWithRest, type DailyRow, type SourceRow } from "./metrics";

const day = (overrides: Partial<DailyRow> & { day: string }): DailyRow => ({
  visitors: 0,
  sessions: 0,
  pageViews: 0,
  funnelViewItem: 0,
  funnelAddToCart: 0,
  funnelBeginCheckout: 0,
  funnelPurchase: 0,
  purchases: 0,
  purchaseRevenue: 0,
  ...overrides,
});

describe("ratioBps and conversionBps", () => {
  test("round down, and an empty whole has no rate", () => {
    expect(ratioBps(1, 3)).toBe(3333);
    expect(ratioBps(0, 5)).toBe(0);
    expect(ratioBps(5, 0)).toBeNull();
  });

  test("conversion is sessions with a paid purchase over all sessions", () => {
    expect(conversionBps({ funnelPurchase: 3, sessions: 200 })).toBe(150);
    expect(conversionBps({ funnelPurchase: 0, sessions: 0 })).toBeNull();
  });
});

test("sumDaily adds the daily uniques (unique per day, summed over the range)", () => {
  const totals = sumDaily([day({ day: "2026-12-20", visitors: 10, sessions: 12, pageViews: 40, purchases: 1, purchaseRevenue: 300_000 }), day({ day: "2026-12-21", visitors: 7, sessions: 8, pageViews: 20 })]);
  expect(totals).toMatchObject({ visitors: 17, sessions: 20, pageViews: 60, purchases: 1, purchaseRevenue: 300_000 });
});

test("fillDaily gives a missing day zeros", () => {
  expect(fillDaily(["2026-12-20", "2026-12-21"], [day({ day: "2026-12-21", visitors: 4, pageViews: 9 })])).toEqual([
    { day: "2026-12-20", visitors: 0, pageViews: 0 },
    { day: "2026-12-21", visitors: 4, pageViews: 9 },
  ]);
});

describe("funnelSteps", () => {
  test("each step is a share of the step before and of the first", () => {
    const steps = funnelSteps({ ...sumDaily([]), funnelViewItem: 200, funnelAddToCart: 50, funnelBeginCheckout: 20, funnelPurchase: 5 });
    expect(steps.map((step) => [step.label, step.count, step.stepBps, step.overallBps])).toEqual([
      ["Lihat produk", 200, null, 10_000],
      ["Keranjang", 50, 2500, 2500],
      ["Checkout", 20, 4000, 1000],
      ["Bayar", 5, 2500, 250],
    ]);
  });

  test("an empty funnel has no rates", () => {
    expect(funnelSteps(sumDaily([])).map((step) => [step.stepBps, step.overallBps])).toEqual([[null, null], [null, null], [null, null], [null, null]]);
  });
});

describe("labels", () => {
  test("link-in-bio is a flag on the source, not a source", () => {
    expect(sourceLabel("instagram", true)).toBe("Instagram (lewat link in bio)");
    expect(sourceLabel("instagram", false)).toBe("Instagram");
    expect(sourceLabel("direct", false)).toBe("Langsung");
  });

  test("locations: city and region, then country, then unknown", () => {
    expect(locationLabel({ country: "ID", region: "Jawa Barat", city: "Bandung" })).toBe("Bandung, Jawa Barat");
    expect(locationLabel({ country: "ID", region: "", city: "" })).toBe("Indonesia");
    expect(locationLabel({ country: "", region: "", city: "" })).toBe("Tidak diketahui");
  });

  test("the rollup's catch-all page is shown in words", () => {
    expect(pageLabel("(lainnya)")).toBe("Halaman lain");
    expect(pageLabel("/products")).toBe("/products");
  });
});

describe("groupSources", () => {
  const row = (overrides: Partial<SourceRow>): SourceRow => ({ source: "instagram", viaLinkInBio: false, campaign: "", sessions: 0, visitors: 0, purchases: 0, revenue: 0, ...overrides });

  test("merges days, keeps the link-in-bio flag as its own row and nests campaigns", () => {
    const groups = groupSources([
      row({ sessions: 10, purchases: 1, revenue: 250_000 }),
      row({ sessions: 5, campaign: "lebaran", purchases: 1, revenue: 100_000 }),
      row({ sessions: 3, campaign: "lebaran" }),
      row({ viaLinkInBio: true, sessions: 30, purchases: 3, revenue: 900_000 }),
      row({ source: "direct", sessions: 4 }),
    ]);
    expect(groups.map((group) => [group.label, group.sessions, group.purchases, group.revenue, group.conversionBps])).toEqual([
      ["Instagram (lewat link in bio)", 30, 3, 900_000, 1000],
      ["Instagram", 18, 2, 350_000, 1111],
      ["Langsung", 4, 0, 0, 0],
    ]);
    expect(groups[1]?.campaigns).toEqual([{ campaign: "lebaran", sessions: 8, purchases: 1, revenue: 100_000, conversionBps: 1250 }]);
  });
});

describe("shareRows and topWithRest", () => {
  test("merge a key across days, sort and give each its share", () => {
    const rows = shareRows([
      { key: "mobile", label: "Ponsel", sessions: 6 },
      { key: "desktop", label: "Komputer", sessions: 3 },
      { key: "mobile", label: "Ponsel", sessions: 1 },
    ]);
    expect(rows).toEqual([
      { key: "mobile", label: "Ponsel", sessions: 7, shareBps: 7000 },
      { key: "desktop", label: "Komputer", sessions: 3, shareBps: 3000 },
    ]);
  });

  test("the tail beyond the limit becomes one Lainnya row", () => {
    const rows = shareRows(Array.from({ length: 5 }, (_, index) => ({ key: `k${index}`, label: `K${index}`, sessions: 5 - index })));
    const top = topWithRest(rows, 2);
    expect(top.map((row) => [row.label, row.sessions])).toEqual([["K0", 5], ["K1", 4], ["Lainnya", 6]]);
    expect(topWithRest(rows, 5)).toHaveLength(5);
  });
});

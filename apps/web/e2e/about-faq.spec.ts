import { expect, test, type Page } from "@playwright/test";
import { setExtraPage } from "./helpers/extra-pages-db";

// /about ("Tentang Ammari") and /faq: published pages render (accordion works, FAQPage JSON-LD matches
// what is visible), and while a page is unpublished it is a 404 and absent from the footer,
// sitemap.xml and llms.txt. At 390px and 1280px.

const ABOUT_BODY = "<h2>Kisah kami</h2><p>Ammari lahir dari kebutuhan akan gamis syar'i yang nyaman.</p><p>Paragraf kedua.</p>";
const FAQ_ITEMS = [
  { id: "f1", question: "Apakah bisa tukar ukuran?", answer: "Bisa, dalam 3 hari setelah barang diterima.\nBaca syaratnya di https://ammari.id/returns-exchange." },
  { id: "f2", question: "Berapa lama pengiriman?", answer: "Estimasi 2–5 hari kerja." },
  { id: "f3", question: "Apakah gamis ini menerawang?", answer: "Tidak, bahannya dipilih agar tidak tembus pandang." },
];
const FAQ_BODY = JSON.stringify(FAQ_ITEMS);
const VIEWPORTS = [{ width: 390, height: 844 }, { width: 1280, height: 900 }];

const normalize = (text: string) => text.replace(/\s+/g, " ").trim();

async function footerLinks(page: Page) {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Tautan bantuan" });
  return { about: nav.getByRole("link", { name: "Tentang Ammari" }), faq: nav.getByRole("link", { name: "FAQ", exact: true }) };
}

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  await setExtraPage("about", "remove");
  await setExtraPage("faq", "remove");
});

test.describe("never published", () => {
  test.beforeAll(async () => {
    await setExtraPage("about", "remove");
    await setExtraPage("faq", { body: null }); // a saved draft is still not published
  });

  for (const viewport of VIEWPORTS) {
    test(`404, and left out of footer, sitemap and llms.txt (${viewport.width}px)`, async ({ page, request }) => {
      await page.setViewportSize(viewport);
      for (const path of ["/about", "/faq"]) {
        const response = await page.goto(path);
        expect(response?.status()).toBe(404);
        await expect(page.getByText("sedang disiapkan")).toHaveCount(0);
      }

      const links = await footerLinks(page);
      await expect(links.about).toHaveCount(0);
      await expect(links.faq).toHaveCount(0);

      const sitemap = await (await request.get("/sitemap.xml")).text();
      expect(sitemap).not.toMatch(/\/about<|\/faq</);

      const llms = await (await request.get("/llms.txt")).text();
      expect(llms).not.toContain("## Tentang Ammari");
      expect(llms).not.toContain("## FAQ");
    });
  }
});

test.describe("published", () => {
  test.beforeAll(async () => {
    await setExtraPage("about", { body: ABOUT_BODY });
    await setExtraPage("faq", { body: FAQ_BODY });
  });

  for (const viewport of VIEWPORTS) {
    test(`/about renders with AboutPage JSON-LD and a canonical (${viewport.width}px)`, async ({ page }) => {
      await page.setViewportSize(viewport);
      const response = await page.goto("/about");
      expect(response?.status()).toBe(200);
      await expect(page).toHaveTitle("Tentang Ammari | Ammari");
      await expect(page.getByRole("heading", { level: 1, name: "Tentang Ammari" })).toBeVisible();
      await expect(page.getByRole("heading", { level: 2, name: "Kisah kami" })).toBeVisible();
      await expect(page.getByText("Ammari lahir dari kebutuhan akan gamis syar'i yang nyaman.")).toBeVisible();
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/about$/);

      const jsonLd = await page.locator('script[type="application/ld+json"]').allTextContents();
      const about = jsonLd.map((text) => JSON.parse(text)).find((data) => data["@type"] === "AboutPage");
      expect(about).toBeTruthy();
      expect(about.url).toMatch(/\/about$/);
      expect(about.about).toEqual({ "@id": expect.stringMatching(/\/#organization$/) });
      expect(about.description).toContain("Ammari lahir dari kebutuhan");
    });

    test(`/faq accordion opens and closes, and FAQPage JSON-LD matches the visible items (${viewport.width}px)`, async ({ page }) => {
      await page.setViewportSize(viewport);
      const response = await page.goto("/faq");
      expect(response?.status()).toBe(200);
      await expect(page).toHaveTitle("FAQ | Ammari");
      await expect(page.getByRole("heading", { level: 1, name: "FAQ" })).toBeVisible();
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/faq$/);

      const items = page.getByTestId("faq-item");
      await expect(items).toHaveCount(FAQ_ITEMS.length);

      // Every answer is in the HTML even while closed (what crawlers read).
      const html = await page.content();
      for (const item of FAQ_ITEMS) expect(html).toContain(item.answer.split("\n")[0]!);
      for (const index of [0, 1, 2]) await expect(items.nth(index)).not.toHaveAttribute("open", "");

      // Opening one reveals its answer and leaves the others closed; the link is real.
      const first = items.nth(0);
      await first.locator("summary").click();
      await expect(first).toHaveAttribute("open", "");
      await expect(first.getByText("Bisa, dalam 3 hari setelah barang diterima.")).toBeVisible();
      await expect(first.getByRole("link", { name: "https://ammari.id/returns-exchange" })).toHaveAttribute("href", "https://ammari.id/returns-exchange");
      await expect(items.nth(1)).not.toHaveAttribute("open", "");
      await expect(items.nth(1).getByText("Estimasi 2–5 hari kerja.")).not.toBeVisible();

      // Keyboard: Enter on a focused summary toggles it.
      await items.nth(1).locator("summary").focus();
      await page.keyboard.press("Enter");
      await expect(items.nth(1)).toHaveAttribute("open", "");
      await first.locator("summary").click();
      await expect(first).not.toHaveAttribute("open", "");

      // JSON-LD lists exactly the visible questions and answers, in order.
      const jsonLd = (await page.locator('script[type="application/ld+json"]').allTextContents()).map((text) => JSON.parse(text));
      const faq = jsonLd.find((data) => data["@type"] === "FAQPage");
      expect(faq).toBeTruthy();
      expect(faq.mainEntity).toHaveLength(FAQ_ITEMS.length);
      for (const [index, entity] of faq.mainEntity.entries()) {
        const visibleQuestion = normalize(await items.nth(index).locator("summary").innerText()).replace(/\s*\+$/, "");
        const visibleAnswer = normalize(await items.nth(index).locator("p").textContent() ?? "");
        expect(entity["@type"]).toBe("Question");
        expect(normalize(entity.name)).toBe(visibleQuestion);
        expect(normalize(entity.acceptedAnswer.text)).toBe(visibleAnswer);
        expect(entity.name).toBe(FAQ_ITEMS[index]!.question);
        expect(entity.acceptedAnswer.text).toBe(FAQ_ITEMS[index]!.answer);
      }
    });

    test(`footer, sitemap and llms.txt include both once published (${viewport.width}px)`, async ({ page, request }) => {
      await page.setViewportSize(viewport);
      const links = await footerLinks(page);
      await expect(links.about).toHaveAttribute("href", "/about");
      await expect(links.faq).toHaveAttribute("href", "/faq");
      await links.faq.click();
      await expect(page).toHaveURL(/\/faq$/);

      const sitemap = await (await request.get("/sitemap.xml")).text();
      expect(sitemap).toMatch(/<loc>[^<]*\/about<\/loc>/);
      expect(sitemap).toMatch(/<loc>[^<]*\/faq<\/loc>/);

      const llms = await (await request.get("/llms.txt")).text();
      expect(llms).toContain("\n## Tentang Ammari\n");
      expect(llms).toContain("/about)");
      expect(llms).toContain("Ammari lahir dari kebutuhan akan gamis syar'i yang nyaman.");
      expect(llms).toContain("\n## FAQ\n");
      for (const item of FAQ_ITEMS) {
        expect(llms).toContain(`### ${item.question}`);
        expect(llms).toContain(item.answer.split("\n")[0]!);
      }
    });
  }

  test("each page is dropped independently when unpublished again", async ({ page, request }) => {
    await setExtraPage("about", { body: null });
    expect((await page.goto("/about"))?.status()).toBe(404);
    expect((await page.goto("/faq"))?.status()).toBe(200);
    const links = await footerLinks(page);
    await expect(links.about).toHaveCount(0);
    await expect(links.faq).toBeVisible();
    const sitemap = await (await request.get("/sitemap.xml")).text();
    expect(sitemap).not.toMatch(/\/about<\/loc>/);
    expect(sitemap).toMatch(/\/faq<\/loc>/);
    await setExtraPage("about", { body: ABOUT_BODY });
  });
});

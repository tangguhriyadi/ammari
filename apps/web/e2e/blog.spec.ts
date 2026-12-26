import { expect, test, type Page } from "@playwright/test";
import { clearBlog, revalidateBlogCaches, seedBlogPost, updateBlogPost } from "./helpers/blog-db";
import { E2E_PRODUCT_NAME, E2E_PRODUCT_SLUG, E2E_UNPUBLISHED_PRODUCT_NAME, E2E_UNPUBLISHED_PRODUCT_SLUG } from "./storefront-fixtures";

// docs/plans/blog.md S4: /blog, /blog/[slug], the admin's preview, the Blog nav, and proof that an
// admin save refreshes the running storefront (the same /api/revalidate call revalidateBlog makes).
// Every test runs at 390px and 1280px. The blog tables are emptied before and after.

const VIEWPORTS = [
  { name: "390", width: 390, height: 844 },
  { name: "1280", width: 1280, height: 900 },
] as const;
const BASE = "http://localhost:3100";
const DAY_MINUTES = 24 * 60;

async function recordLayoutShifts(page: Page) {
  await page.addInitScript(() => {
    const shifts: number[] = [];
    (window as unknown as { __shifts: number[] }).__shifts = shifts;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) if (!entry.hadRecentInput) shifts.push(entry.value);
    }).observe({ type: "layout-shift", buffered: true });
  });
}
const shifts = (page: Page) => page.evaluate(() => (window as unknown as { __shifts: number[] }).__shifts);

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  await clearBlog();
  await revalidateBlogCaches(BASE, []);
});
test.afterAll(async () => {
  await clearBlog();
  await revalidateBlogCaches(BASE, []);
});

for (const viewport of VIEWPORTS) {
  test.describe(`${viewport.name}px`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    async function blogLinks(page: Page) {
      await page.goto("/");
      const header = page.getByRole("banner");
      const desktopNav = header.getByRole("navigation", { name: "Navigasi utama" });
      const footerBlog = page.getByRole("navigation", { name: "Tautan bantuan" }).getByRole("link", { name: "Blog" });
      let mobileBlog = 0;
      if (viewport.width < 1024) {
        await page.getByRole("button", { name: "Buka menu" }).click();
        mobileBlog = await page.getByRole("navigation", { name: "Navigasi utama" }).getByRole("link", { name: "Blog" }).count();
      }
      return { desktopNav, footerBlog, mobileBlog };
    }

    test("no live post: /blog is 404 and Blog is linked nowhere", async ({ page }) => {
      await clearBlog();
      await revalidateBlogCaches(BASE, []);
      expect((await page.goto("/blog"))?.status()).toBe(404);
      const links = await blogLinks(page);
      await expect(links.footerBlog).toHaveCount(0);
      expect(links.mobileBlog).toBe(0);
      if (viewport.width >= 1024) await expect(links.desktopNav).toHaveCount(0);
    });

    test("seeded posts: listing, post page, 404s, redirect, nav, preview", async ({ page, request }) => {
      await clearBlog();
      // 14 published (newest = "Artikel 1"), one scheduled-in-the-past (shows), plus the unseen ones.
      for (let n = 1; n <= 14; n += 1) {
        await seedBlogPost({ slug: `artikel-${n}`, title: `Artikel ${n}`, publishedInMinutes: -n * 60 - 10 });
      }
      await seedBlogPost({ slug: "baru-lewat", title: "Terjadwal Lewat", publishedInMinutes: -1 });
      await seedBlogPost({ slug: "draf-rahasia", title: "Draf Rahasia", publishedInMinutes: null });
      await seedBlogPost({ slug: "terjadwal-besok", title: "Terjadwal Besok", publishedInMinutes: DAY_MINUTES });
      await seedBlogPost({ slug: "sudah-dihapus", title: "Sudah Dihapus", publishedInMinutes: -30, deleted: true });
      await seedBlogPost({ slug: "nama-lama", title: "Nama Berubah", publishedInMinutes: -45 });
      await updateBlogPost("nama-lama", { slug: "nama-baru" });
      await seedBlogPost({
        slug: "lengkap",
        title: "Artikel Lengkap",
        publishedInMinutes: -2,
        mobileCover: true,
        productSlugs: [E2E_UNPUBLISHED_PRODUCT_SLUG, E2E_PRODUCT_SLUG],
        bodyHtml: `<h2>Bagian</h2><h3>Sub</h3><p>Teks <a href="https://example.com/luar">luar</a> dan <a href="/products/${E2E_PRODUCT_SLUG}">dalam</a>.</p>`,
      });
      await revalidateBlogCaches(BASE, []);

      // --- listing: 17 live posts => hero + 12 cards, then page 2 with 4 cards
      await recordLayoutShifts(page);
      const response = await page.goto("/blog");
      expect(response?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1, name: "Catatan Ammari" })).toBeVisible();
      await expect(page).toHaveTitle("Catatan Ammari | Ammari");
      await expect(page.getByTestId("blog-hero-card").getByRole("heading", { name: "Terjadwal Lewat" })).toBeVisible();
      await expect(page.getByTestId("blog-card")).toHaveCount(12);
      const body = await page.locator("body").innerText();
      for (const hidden of ["Draf Rahasia", "Terjadwal Besok", "Sudah Dihapus"]) expect(body).not.toContain(hidden);
      expect(body).toContain("Terjadwal Lewat");
      const xs = await page.getByTestId("blog-card").evaluateAll((cards) => new Set(cards.map((card) => Math.round(card.getBoundingClientRect().left))).size);
      expect(xs).toBe(viewport.width === 390 ? 1 : 3);
      const hero = page.getByTestId("blog-cover-hero").locator("img");
      await expect(hero).toHaveAttribute("fetchpriority", "high");
      await expect(page.getByTestId("blog-cover-card").first().locator("img")).toHaveAttribute("loading", "lazy");
      await page.waitForLoadState("load");
      expect(await shifts(page)).toEqual([]);

      await page.getByRole("link", { name: "Muat lebih banyak" }).click();
      await expect(page).toHaveURL(/\/blog\?page=2$/);
      await expect(page.getByTestId("blog-card")).toHaveCount(4);
      await expect(page.getByTestId("blog-hero-card")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Muat lebih banyak" })).toHaveCount(0);
      expect((await page.goto("/blog?page=3"))?.status()).toBe(404);
      expect((await page.goto("/blog?page=99"))?.status()).toBe(404);
      expect((await page.goto("/blog?page=abc"))?.status()).toBe(404);

      // --- nav now present
      const links = await blogLinks(page);
      await expect(links.footerBlog).toHaveAttribute("href", "/blog");
      if (viewport.width < 1024) expect(links.mobileBlog).toBe(1);
      else {
        await expect(links.desktopNav).toHaveText(/Koleksi\s*·\s*Blog/);
        await expect(links.desktopNav.getByRole("link", { name: "Blog" })).toBeVisible();
      }

      // --- a post
      const post = await (async () => {
        await recordLayoutShifts(page);
        return page.goto("/blog/lengkap");
      })();
      expect(post?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1, name: "Artikel Lengkap" })).toBeVisible();
      await expect(page).toHaveTitle("Artikel Lengkap | Ammari");
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/blog\/lengkap$/);
      await expect(page.locator("time").first()).toHaveText(/^\d{1,2} (Januari|Februari|Maret|April|Mei|Juni|Juli|Agustus|September|Oktober|November|Desember) \d{4}$/);
      await expect(page.getByTestId("blog-cover-post").locator("img")).toHaveAttribute("fetchpriority", "high");
      await expect(page.getByTestId("blog-post-body").getByRole("heading", { level: 3, name: "Sub" })).toBeVisible();
      const external = page.getByRole("link", { name: "luar", exact: true });
      await expect(external).toHaveAttribute("rel", "noopener");
      await expect(external).toHaveAttribute("target", "_blank");
      const internal = page.getByTestId("blog-post-body").getByRole("link", { name: "dalam" });
      await expect(internal).not.toHaveAttribute("target", /.+/);
      // products: only the published one, hidden product skipped
      const products = page.getByTestId("blog-products");
      await expect(products.getByText(E2E_PRODUCT_NAME)).toBeVisible();
      await expect(products.getByText(E2E_UNPUBLISHED_PRODUCT_NAME)).toHaveCount(0);
      // Baca juga: 3 others, never itself
      const related = page.getByTestId("blog-related");
      await expect(related.getByTestId("blog-card")).toHaveCount(3);
      await expect(related.getByText("Artikel Lengkap")).toHaveCount(0);
      await page.waitForLoadState("load");
      expect(await shifts(page)).toEqual([]);

      // --- 404 parity: draft, scheduled, deleted, never existed, malformed
      for (const slug of ["draf-rahasia", "terjadwal-besok", "sudah-dihapus", "tidak-ada", "Bukan_Slug"]) {
        expect((await request.get(`/blog/${slug}`)).status(), slug).toBe(404);
      }
      // --- old slug: 308 to the current one
      const redirect = await request.get("/blog/nama-lama", { maxRedirects: 0 });
      expect(redirect.status()).toBe(308);
      expect(redirect.headers().location).toMatch(/\/blog\/nama-baru$/);
      expect((await page.goto("/blog/nama-lama"))?.url()).toMatch(/\/blog\/nama-baru$/);

      // --- preview: draft shows with a banner under a valid token, 404 otherwise
      const draftId = await (async () => {
        const postgres = (await import("postgres")).default;
        const url = new URL(process.env.DATABASE_URL!);
        url.pathname = "/ammari_e2e";
        const sql = postgres(url.toString(), { max: 1, onnotice: () => {} });
        try {
          const [row] = await sql`select id from blog_posts where slug = 'draf-rahasia'`;
          return row!.id as string;
        } finally {
          await sql.end();
        }
      })();
      const mint = async (id: string, ttlSeconds?: number) =>
        ((await (await request.post("/api/test/preview-token", { data: { blogPostId: id, ...(ttlSeconds ? { ttlSeconds } : {}) } })).json()) as { token: string }).token;
      const token = await mint(draftId);
      const preview = await page.goto(`/preview/blog/${draftId}?token=${token}`);
      expect(preview?.status()).toBe(200);
      expect(preview?.headers()["x-robots-tag"]).toContain("noindex");
      expect(preview?.headers()["cache-control"]).toContain("no-cache");
      await expect(page.getByTestId("blog-preview-banner")).toContainText("belum tampil di toko");
      await expect(page.getByRole("heading", { level: 1, name: "Draf Rahasia" })).toBeVisible();
      expect((await request.get(`/preview/blog/${draftId}`)).status()).toBe(404);
      expect((await request.get(`/preview/blog/${draftId}?token=${await mint(draftId, -10)}`)).status()).toBe(404);
      expect((await request.get(`/preview/blog/${draftId}?token=${await mint("00000000-0000-4000-8000-000000000000")}`)).status()).toBe(404);
      expect((await request.get(`/preview/blog/not-a-uuid?token=${token}`)).status()).toBe(404);
    });

    test("an admin save refreshes the running storefront at once; a scheduled post appears by itself", async ({ page, request }) => {
      await clearBlog();
      await seedBlogPost({ slug: "segar", title: "Judul Lama", publishedInMinutes: -10 });
      await revalidateBlogCaches(BASE, ["segar"]);
      await page.goto("/blog/segar");
      await expect(page.getByRole("heading", { level: 1, name: "Judul Lama" })).toBeVisible();

      // Edited in the database only: the cached copy is still served (the cache is really in use) ...
      await updateBlogPost("segar", { title: "Judul Baru" });
      await page.goto("/blog/segar");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Judul Lama");
      // ... and the admin's revalidation call shows the change on the very next request, no waiting for the 1 h TTL.
      await revalidateBlogCaches(BASE, ["segar"]);
      await page.goto("/blog/segar");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Judul Baru");
      await page.goto("/blog");
      await expect(page.getByRole("heading", { name: "Judul Baru" })).toBeVisible();

      // A newly published post shows in the listing and the nav after the same call.
      await seedBlogPost({ slug: "kedua", title: "Artikel Kedua", publishedInMinutes: -5 });
      await revalidateBlogCaches(BASE, ["kedua"]);
      await page.goto("/blog");
      await expect(page.getByText("Artikel Kedua").first()).toBeVisible();

      // Unpublish: 404 straight after the call, and with none left the nav goes too.
      await updateBlogPost("segar", { status: "draft" });
      await updateBlogPost("kedua", { status: "draft" });
      await revalidateBlogCaches(BASE, ["segar", "kedua"]);
      expect((await request.get("/blog/segar")).status()).toBe(404);
      expect((await request.get("/blog")).status()).toBe(404);
      await page.goto("/");
      await expect(page.getByRole("navigation", { name: "Tautan bantuan" }).getByRole("link", { name: "Blog" })).toHaveCount(0);

      // Scheduled 4 s ahead: not there now, there after its time with NO revalidation at all.
      await clearBlog();
      await revalidateBlogCaches(BASE, []);
      const soon = await seedBlogPost({ slug: "segera", title: "Segera Tayang", publishedInMinutes: 0 });
      void soon;
      const postgres = (await import("postgres")).default;
      const url = new URL(process.env.DATABASE_URL!);
      url.pathname = "/ammari_e2e";
      const sql = postgres(url.toString(), { max: 1, onnotice: () => {} });
      try {
        await sql`update blog_posts set published_at = now() + interval '4 seconds' where slug = 'segera'`;
      } finally {
        await sql.end();
      }
      await revalidateBlogCaches(BASE, ["segera"]);
      expect((await request.get("/blog/segera")).status()).toBe(404);
      await expect.poll(async () => (await request.get("/blog/segera")).status(), { timeout: 15_000 }).toBe(200);
      expect((await request.get("/blog")).status()).toBe(200);
    });

    test("SEO and GEO: meta tags, JSON-LD, sitemap, llms.txt and RSS carry live posts only", async ({ page, request }) => {
      await clearBlog();
      await revalidateBlogCaches(BASE, []);
      expect((await request.get("/blog/rss.xml")).status(), "no live post: no feed").toBe(404);

      const seoId = await seedBlogPost({
        slug: "panduan-gamis",
        title: "Panduan Gamis Syar'i",
        publishedInMinutes: -10,
        seoTitle: "Panduan Gamis Syar'i | Ammari",
        seoDescription: "Deskripsi SEO khusus.",
        withOgImage: true,
      });
      const plainId = await seedBlogPost({ slug: "tanpa-og", title: "Tanpa OG & <Tag>", publishedInMinutes: -60, excerpt: "Ringkasan tanpa OG." });
      await seedBlogPost({ slug: "draf-seo", title: "Draf SEO", publishedInMinutes: null });
      await seedBlogPost({ slug: "jadwal-seo", title: "Jadwal SEO", publishedInMinutes: DAY_MINUTES });
      await seedBlogPost({ slug: "hapus-seo", title: "Hapus SEO", publishedInMinutes: -30, deleted: true });
      await revalidateBlogCaches(BASE, []);

      const meta = (name: string) => page.locator(`meta[name="${name}"], meta[property="${name}"]`).first();
      const jsonLd = async () =>
        (await page.locator('script[type="application/ld+json"]').allTextContents()).map((text) => JSON.parse(text) as Record<string, unknown>);
      const rssLink = page.locator('link[rel="alternate"][type="application/rss+xml"]');

      // --- a post with its own OG JPEG and a SEO title typed with its own " | Ammari"
      await page.goto("/blog/panduan-gamis");
      await expect(page).toHaveTitle("Panduan Gamis Syar'i | Ammari");
      await expect(meta("description")).toHaveAttribute("content", "Deskripsi SEO khusus.");
      await expect(meta("og:title")).toHaveAttribute("content", "Panduan Gamis Syar'i");
      await expect(meta("og:type")).toHaveAttribute("content", "article");
      await expect(meta("article:published_time")).toHaveAttribute("content", /^\d{4}-\d\d-\d\dT/);
      await expect(meta("article:modified_time")).toHaveAttribute("content", /^\d{4}-\d\d-\d\dT/);
      const ogImage = new RegExp(`/content/blog/${seoId}/[0-9a-f-]{36}/og\\.jpg$`);
      await expect(meta("og:image")).toHaveAttribute("content", ogImage);
      await expect(meta("og:image:width")).toHaveAttribute("content", "1200");
      await expect(meta("og:image:height")).toHaveAttribute("content", "630");
      await expect(meta("twitter:image")).toHaveAttribute("content", ogImage);
      await expect(meta("twitter:card")).toHaveAttribute("content", "summary_large_image");
      await expect(rssLink).toHaveAttribute("href", /\/blog\/rss\.xml$/);
      const ogUrl = await meta("og:image").getAttribute("content");

      const graph = await jsonLd();
      const posting = graph.find((item) => item["@type"] === "BlogPosting")!;
      expect(posting).toMatchObject({
        headline: "Panduan Gamis Syar'i",
        description: "Deskripsi SEO khusus.",
        image: [ogUrl],
        author: { "@type": "Organization", name: "Ammari" },
        publisher: { "@type": "Organization", name: "Ammari", logo: { "@type": "ImageObject", url: expect.stringMatching(/\/logos\/ammari-mark-512\.png$/) } },
        mainEntityOfPage: { "@type": "WebPage", "@id": expect.stringMatching(/\/blog\/panduan-gamis$/) },
      });
      expect(new Date(posting.datePublished as string).getTime()).toBeLessThan(Date.now());
      expect(new Date(posting.dateModified as string).getTime()).toBeGreaterThanOrEqual(new Date(posting.datePublished as string).getTime());
      const crumbs = graph.find((item) => item["@type"] === "BreadcrumbList") as { itemListElement: { name: string; position: number }[] };
      expect(crumbs.itemListElement.map((entry) => entry.name)).toEqual(["Beranda", "Catatan Ammari", "Panduan Gamis Syar'i"]);

      // --- a post without the JPEG falls back to its 1600 cover; the title gets the suffix once
      await page.goto("/blog/tanpa-og");
      await expect(page).toHaveTitle("Tanpa OG & <Tag> | Ammari");
      await expect(meta("description")).toHaveAttribute("content", "Ringkasan tanpa OG.");
      await expect(meta("og:image")).toHaveAttribute("content", new RegExp(`/content/blog/${plainId}/[0-9a-f-]{36}/1600\\.webp$`));
      const plainPosting = (await jsonLd()).find((item) => item["@type"] === "BlogPosting")!;
      expect((plainPosting.image as string[])[0]).toMatch(/1600\.webp$/);

      // --- the listing: the owner's description, the newest post's image, Blog + breadcrumb data
      await page.goto("/blog");
      await expect(meta("description")).toHaveAttribute("content", "Tips memilih gamis syar'i dan abaya yang nyaman: panduan bahan, ukuran, busui dan wudhu friendly dari Ammari.");
      await expect(meta("og:image")).toHaveAttribute("content", ogImage);
      await expect(meta("twitter:image")).toHaveAttribute("content", ogImage);
      await expect(meta("og:type")).toHaveAttribute("content", "website");
      await expect(rssLink).toHaveAttribute("href", /\/blog\/rss\.xml$/);
      const listing = await jsonLd();
      const blog = listing.find((item) => item["@type"] === "Blog") as { blogPost: { headline: string }[] };
      expect(blog.blogPost.map((post) => post.headline)).toEqual(["Panduan Gamis Syar'i", "Tanpa OG & <Tag>"]);
      expect((listing.find((item) => item["@type"] === "BreadcrumbList") as { itemListElement: unknown[] }).itemListElement).toHaveLength(2);

      // --- sitemap.xml
      const sitemap = await (await request.get("/sitemap.xml")).text();
      for (const slug of ["panduan-gamis", "tanpa-og"]) expect(sitemap).toMatch(new RegExp(`<loc>[^<]*/blog/${slug}</loc>\\s*<lastmod>\\d{4}-`));
      expect(sitemap).toMatch(/<loc>[^<]*\/blog<\/loc>\s*<lastmod>/);
      for (const slug of ["draf-seo", "jadwal-seo", "hapus-seo"]) expect(sitemap).not.toContain(slug);

      // --- llms.txt
      const llms = await (await request.get("/llms.txt")).text();
      expect(llms).toContain("## Blog");
      expect(llms).toMatch(/- \[Panduan Gamis Syar'i\]\([^)]*\/blog\/panduan-gamis\): Ringkasan Panduan Gamis Syar'i/);
      expect(llms).toContain("/blog/tanpa-og): Ringkasan tanpa OG.");
      for (const hidden of ["Draf SEO", "Jadwal SEO", "Hapus SEO"]) expect(llms).not.toContain(hidden);

      // --- RSS: right type, well-formed (escaped title), live posts only, newest first
      const rss = await request.get("/blog/rss.xml");
      expect(rss.status()).toBe(200);
      expect(rss.headers()["content-type"]).toContain("application/rss+xml");
      const xml = await rss.text();
      await page.goto("/");
      const parsed = await page.evaluate((text) => {
        const doc = new DOMParser().parseFromString(text, "application/xml");
        return {
          error: doc.querySelector("parsererror") !== null,
          titles: [...doc.querySelectorAll("item > title")].map((node) => node.textContent),
          links: [...doc.querySelectorAll("item > link")].map((node) => node.textContent ?? ""),
          self: doc.querySelector("channel > link")?.textContent,
        };
      }, xml);
      expect(parsed.error).toBe(false);
      expect(parsed.titles).toEqual(["Panduan Gamis Syar'i", "Tanpa OG & <Tag>"]);
      expect(parsed.links.every((link) => /\/blog\/(panduan-gamis|tanpa-og)$/.test(link))).toBe(true);
      expect(xml).toContain("<pubDate>");
      for (const hidden of ["Draf SEO", "Jadwal SEO", "Hapus SEO"]) expect(xml).not.toContain(hidden);
    });

    test("a cover or body image from another deploy's key prefix is not rendered", async ({ page }) => {
      await clearBlog();
      const foreign = `dev/content/blog/0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a0b/5d2c8e4a-7b6f-4e1a-8c3d-9f0a1b2c3d4e`;
      await seedBlogPost({
        slug: "asing",
        title: "Foto Asing",
        publishedInMinutes: -5,
        foreignCover: true,
        bodyHtml: `<p>Teks</p><figure><img data-key="${foreign}" alt="Asing" width="800" height="600" /><figcaption>Hilang</figcaption></figure>`,
      });
      await revalidateBlogCaches(BASE, []);
      await page.goto("/blog/asing");
      await expect(page.getByRole("heading", { level: 1, name: "Foto Asing" })).toBeVisible();
      await expect(page.locator("img[src*='dev/']")).toHaveCount(0);
      await expect(page.getByTestId("blog-post-body").locator("img")).toHaveCount(0);
      await expect(page.getByText("Hilang")).toHaveCount(0);
    });

    test("body photos: lazy, with width and height, several per figure, long alt and caption", async ({ page }) => {
      await clearBlog();
      const postId = "0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a0b";
      const key = (n: number) => `api/test/fixtures/content/blog/${postId}/5d2c8e4a-7b6f-4e1a-8c3d-9f0a1b2c3d4${n}`;
      const alt = "Gamis hitam ".repeat(60).trim();
      const caption = "Keterangan sangat panjang ".repeat(40).trim();
      await seedBlogPost({
        slug: "foto",
        title: "Artikel Foto",
        publishedInMinutes: -5,
        bodyHtml: `<figure><img data-key="${key(1)}" alt="${alt}" width="800" height="1200" data-sizes="400,800,1600" /><img data-key="${key(2)}" alt="Kedua" width="600" height="900" /><figcaption>${caption}</figcaption></figure>`,
      });
      await revalidateBlogCaches(BASE, []);
      await recordLayoutShifts(page);
      await page.goto("/blog/foto");
      const images = page.getByTestId("blog-post-body").locator("img");
      await expect(images).toHaveCount(2);
      for (const index of [0, 1]) {
        await expect(images.nth(index)).toHaveAttribute("loading", "lazy");
        await expect(images.nth(index)).toHaveAttribute("width", /^\d+$/);
        await expect(images.nth(index)).toHaveAttribute("height", /^\d+$/);
      }
      await expect(images.first()).toHaveAttribute("alt", alt);
      await expect(page.getByText(caption)).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await images.last().scrollIntoViewIfNeeded();
      await page.waitForLoadState("load");
      expect(await shifts(page)).toEqual([]);
    });
  });
}

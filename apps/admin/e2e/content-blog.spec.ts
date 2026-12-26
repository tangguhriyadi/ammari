import sharp from "sharp";
import { expect, test } from "./fixtures";
import { loginAs } from "./helpers/login";
import { blogPostState, blogRedirectTarget, createPublishedProduct, E2E_BLOG_PREFIX } from "./helpers/blog-seed";
import { storefrontRevalidateCalls } from "./helpers/storefront-stub";
import { E2E_ORDERS_EMAIL, E2E_SUPER_ADMIN_EMAIL } from "./global-setup";

// Konten > Blog (docs/plans/blog.md §5): the never-saved editor, the list at both layouts, the
// write flow (save, products, SEO preview, cover upload, body h3/link/photo, publish, schedule,
// Ubah slug, Jadikan draf, delete) and RBAC. Storage is the in-memory driver (playwright.config).

/** Puts the caret at the end of the editor's last block: a click at the right edge of its line
 * (key presses like End behave differently per platform). */
async function caretToEnd(editor: import("@playwright/test").Locator): Promise<void> {
  const last = editor.locator(":scope > *").last();
  const box = (await last.boundingBox())!;
  await last.click({ position: { x: box.width - 2, y: box.height / 2 } });
  // ProseMirror settles a mouse selection asynchronously after mouseup; a keystroke in the same
  // instant (only a test is that fast) lands at the old caret, the document start.
  await editor.page().waitForTimeout(150);
}
const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };

async function jpegFixture(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 105, g: 90, b: 90 } } })
    .jpeg()
    .toBuffer();
}

function unique(label: string): string {
  return `${E2E_BLOG_PREFIX} ${label} ${Date.now()}`;
}

function postIdFromUrl(url: string): string {
  const id = /\/content\/blog\/([0-9a-f-]{36})$/.exec(new URL(url).pathname)?.[1];
  if (!id) throw new Error(`not a blog editor URL: ${url}`);
  return id;
}

/** Clicks a write button and waits for the saved revision to load (the form remounts with it). */
async function clickAndWaitForRevision(page: import("@playwright/test").Page, name: string): Promise<void> {
  const form = page.getByTestId("blog-post-form");
  const before = Number(await form.getAttribute("data-revision"));
  await page.getByRole("button", { name, exact: true }).click();
  await expect(form).toHaveAttribute("data-revision", String(before + 1));
}

/** Creates a draft through the UI and returns its id. */
async function createDraft(page: import("@playwright/test").Page, title: string): Promise<string> {
  await page.goto("/content/blog/new");
  await page.locator("#blog-title").fill(title);
  await page.getByTestId("blog-body-editor").locator('[contenteditable="true"]').fill(`Isi artikel ${title}`);
  await page.getByRole("button", { name: "Simpan draf" }).click();
  await expect(page).toHaveURL(/\/content\/blog\/[0-9a-f-]{36}$/);
  return postIdFromUrl(page.url());
}

test.describe("Konten > Blog", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, E2E_SUPER_ADMIN_EMAIL);
  });

  test("never-saved editor: text fields only, slug follows the title, the first save opens the saved editor (390 and 1280)", async ({ page }) => {
    for (const viewport of [MOBILE, DESKTOP]) {
      await page.setViewportSize(viewport);
      await page.goto("/content/blog/new");
      await expect(page.getByRole("heading", { name: "Tulis Artikel" })).toBeVisible();
      await expect(page.getByTestId("blog-cover-section").getByText("Simpan draf dulu untuk menambahkan foto.")).toBeVisible();
      await expect(page.getByTestId("blog-products-section").getByText("Simpan draf dulu untuk menambahkan produk.")).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Tambah produk" })).toHaveCount(0);
      await expect(page.getByTestId("blog-publish-section")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Hapus artikel" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Foto", exact: true })).toBeDisabled();
      await expect(page.getByTestId("rich-text-images-disabled")).toHaveText("Simpan draf dulu untuk menambahkan foto.");
      await expect(page.getByText("This page couldn't load")).toHaveCount(0);

      const title = `${unique("Tips Memilih Gamis Syar'i")} ${viewport.width}`;
      await page.locator("#blog-title").fill(title);
      const expectedSlug = title.toLowerCase().replace(/'/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      await expect(page.locator("#blog-slug")).toHaveValue(expectedSlug);

      await page.getByRole("button", { name: "Simpan draf" }).click();
      await expect(page).toHaveURL(/\/content\/blog\/[0-9a-f-]{36}$/);
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
      await expect(page.getByTestId("blog-status-badge")).toHaveText("Draf");
      await expect(page.getByRole("combobox", { name: "Tambah produk" })).toBeVisible();
      await expect(page.getByTestId("blog-publish-section")).toBeVisible();
      await expect(page.getByRole("button", { name: "Foto", exact: true })).toBeEnabled();
      await expect(page.getByTestId("blog-cover-field").getByRole("button", { name: "Unggah gambar" })).toBeVisible();
    }
  });

  test("list shows each post with its status, as cards at 390 and a table at 1280", async ({ page }) => {
    const title = unique("Daftar");
    await page.setViewportSize(DESKTOP);
    await createDraft(page, title);

    await page.setViewportSize(MOBILE);
    await page.goto("/content/blog");
    const card = page.getByTestId("blog-post-card").filter({ hasText: title });
    await expect(card).toBeVisible();
    await expect(card.getByTestId("blog-status-badge")).toHaveText("Draf");
    await expect(page.getByTestId("blog-post-row").filter({ hasText: title })).toBeHidden();

    await page.setViewportSize(DESKTOP);
    await page.goto("/content/blog");
    const row = page.getByTestId("blog-post-row").filter({ hasText: title });
    await expect(row).toBeVisible();
    await expect(row.getByTestId("blog-status-badge")).toHaveText("Draf");
    await expect(page.getByTestId("blog-post-card").filter({ hasText: title })).toBeHidden();

    await page.goto("/content/blog?status=published");
    await expect(page.getByTestId("blog-post-row").filter({ hasText: title })).toHaveCount(0);
    await page.goto("/content/blog?status=draft");
    await expect(page.getByTestId("blog-post-row").filter({ hasText: title })).toBeVisible();
  });

  test("write flow: products, SEO preview, body tools, cover upload, publish refusals, publish, Ubah slug, schedule, Jadikan draf, delete", async ({
    page,
    request,
  }) => {
    await page.setViewportSize(DESKTOP);
    const product = await createPublishedProduct("Tautan");
    const title = unique("Alur");
    const postId = await createDraft(page, title);

    // Products and SEO.
    const picker = page.getByRole("combobox", { name: "Tambah produk" });
    await picker.click();
    await picker.fill(product.name);
    await picker.press("Enter");
    await expect(page.getByTestId("blog-linked-product").filter({ hasText: product.name })).toBeVisible();
    await page.getByText("SEO (opsional)").click();
    await page.locator("#blog-seo-title").fill("Panduan gamis untuk busui");
    await expect(page.getByTestId("google-preview")).toContainText("Panduan gamis untuk busui | Ammari");
    // A SEO title typed with its own suffix never shows it twice.
    await page.locator("#blog-seo-title").fill("Panduan gamis untuk busui | Ammari");
    await expect(page.getByTestId("google-preview")).toContainText("Panduan gamis untuk busui | Ammari");
    await expect(page.getByTestId("google-preview")).not.toContainText("| Ammari | Ammari");
    await page.locator("#blog-seo-title").fill("Panduan gamis untuk busui");
    // Body: an h3 before any h2 and the origin city both warn (never block).
    const body = page.getByTestId("blog-body-editor").locator('[contenteditable="true"]');
    // Caret at the end of the existing paragraph, then a new line. page.keyboard, not
    // locator.press, which focuses the contenteditable again.
    await caretToEnd(body);
    await page.keyboard.press("Enter");
    await page.keyboard.type("Kain dari Bandung");
    await expect(body.locator(":scope > *").last()).toHaveText("Kain dari Bandung");
    await page.getByRole("button", { name: "Subjudul (H3)" }).click();
    const lint = page.getByTestId("blog-lint-warnings");
    await expect(lint).toContainText("Bandung");
    await expect(lint).toContainText("H3");
    await caretToEnd(body);
    await page.keyboard.press("Enter");
    await page.keyboard.type("Lihat ");

    // A link: a bad address is refused in the dialog, a site path is inserted.
    await page.getByRole("button", { name: "Tautan", exact: true }).click();
    const linkDialog = page.getByRole("dialog", { name: "Tambah tautan" });
    await linkDialog.getByLabel("Alamat tautan").fill("javascript:alert(1)");
    await linkDialog.getByRole("button", { name: "Simpan tautan" }).click();
    await expect(linkDialog).toContainText("Link harus diawali https://");
    await linkDialog.getByLabel("Alamat tautan").fill("/blog/panduan-ukuran");
    // Enter confirms the link, and only the link: the post form behind it is not submitted.
    const revisionBefore = await page.getByTestId("blog-post-form").getAttribute("data-revision");
    await linkDialog.getByLabel("Alamat tautan").press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId("blog-post-form")).toHaveAttribute("data-revision", revisionBefore!);
    await expect(page.getByRole("button", { name: "Simpan draf" })).toBeEnabled();
    await expect(body.locator('a[href="/blog/panduan-ukuran"]')).toBeVisible();

    // A body photo: alt is required, the caption optional.
    await page.getByRole("button", { name: "Foto", exact: true }).click();
    const imageDialog = page.getByRole("dialog", { name: "Tambah foto" });
    await imageDialog.getByTestId("blog-image-file").setInputFiles({ name: "isi.jpg", mimeType: "image/jpeg", buffer: await jpegFixture(900, 600) });
    await imageDialog.getByRole("button", { name: "Sisipkan foto" }).click();
    await expect(imageDialog.getByTestId("blog-image-error")).toHaveText("Teks alternatif wajib diisi.");
    await imageDialog.getByLabel("Teks alternatif (alt)").fill("Detail resleting depan");
    await imageDialog.getByLabel("Keterangan (opsional)").fill("Resleting depan, busui friendly");
    await imageDialog.getByRole("button", { name: "Sisipkan foto" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const bodyImage = page.getByTestId("blog-body-image");
    await expect(bodyImage.locator("img")).toHaveAttribute("alt", "Detail resleting depan");
    await expect(bodyImage.locator("img")).toHaveAttribute("src", /^data:image\/webp/);
    await expect(bodyImage).toContainText("Resleting depan, busui friendly");
    // Waits for the save itself: a reload before it lands would load the old revision, and the
    // next write would rightly be refused as stale.
    await clickAndWaitForRevision(page, "Simpan draf");
    await expect(page.getByTestId("blog-linked-product").filter({ hasText: product.name })).toBeVisible();

    const saved = (await blogPostState(postId))!;
    expect(saved.bodyHtml).toContain("<h3>Kain dari Bandung</h3>");
    expect(saved.bodyHtml).toContain('<a href="/blog/panduan-ukuran">/blog/panduan-ukuran</a>');
    expect(saved.bodyHtml).toMatch(
      new RegExp(`<figure><img data-key="(?:[a-z0-9_-]+/)*content/blog/${postId}/[0-9a-f-]{36}" alt="Detail resleting depan" width="900" height="600"[^>]*/><figcaption>Resleting depan, busui friendly</figcaption></figure>`),
    );
    expect(saved.bodyHtml).not.toContain("src=");
    // After the reload the photo still shows (preview URL built on the server from the key).
    await expect(page.getByTestId("blog-body-image").locator("img")).toHaveAttribute("src", /^data:image\/webp/);

    // Publishing is refused without an excerpt, then without a cover.
    await page.getByRole("button", { name: "Terbitkan" }).click();
    await expect(page.getByTestId("blog-form-error")).toHaveText("Ringkasan wajib diisi sebelum artikel terbit.");
    await page.locator("#blog-excerpt").fill("Ringkasan untuk daftar artikel.");
    await page.getByRole("button", { name: "Terbitkan" }).click();
    await expect(page.getByTestId("blog-form-error")).toHaveText("Foto sampul wajib diisi sebelum artikel terbit.");

    // The cover, through the content image pipeline: alt required, saved with the post.
    const coverField = page.getByTestId("blog-cover-field");
    await coverField.getByTestId("content-image-input-desktop").setInputFiles({ name: "sampul.jpg", mimeType: "image/jpeg", buffer: await jpegFixture(1600, 900) });
    await expect(coverField.getByRole("button", { name: "Ganti gambar" })).toBeVisible();
    await coverField.getByLabel("Teks alternatif").fill("Gamis hitam di taman");
    // Waits for the save itself: a reload before it lands would load the old revision, and the
    // next write would rightly be refused as stale.
    await clickAndWaitForRevision(page, "Simpan draf");
    await expect(page.getByTestId("blog-form-error")).toHaveCount(0);
    const withCover = (await blogPostState(postId))!;
    expect(withCover.coverStorageKey).toMatch(new RegExp(`content/blog/${postId}/[0-9a-f-]{36}$`));
    expect(withCover.coverAltText).toBe("Gamis hitam di taman");
    expect(withCover.ogImageKey).toBe(`${withCover.coverStorageKey}/og.jpg`);
    await expect(page.getByTestId("blog-cover-field").locator("img")).toHaveAttribute("src", /^data:image\/webp/);

    const callsBefore = (await storefrontRevalidateCalls(request)).length;
    await page.getByRole("button", { name: "Terbitkan" }).click();
    await expect(page.getByTestId("blog-status-badge")).toHaveText("Terbit");
    await expect(page.locator("#blog-slug")).toHaveAttribute("readonly", "");
    const slug = (await blogPostState(postId))!.slug;
    const publishCall = (await storefrontRevalidateCalls(request)).slice(callsBefore).find((call) => call.tags.includes(`storefront:blog:post:${slug}`));
    expect(publishCall).toMatchObject({ secretMatched: true, tags: expect.arrayContaining(["storefront:blog"]) });

    // Ubah slug leaves a redirect from the old URL.
    await page.getByRole("button", { name: "Ubah slug" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Slug baru").fill(`${slug}-baru`);
    await dialog.getByRole("button", { name: "Ubah slug" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator("#blog-slug")).toHaveValue(`${slug}-baru`);
    expect(await blogRedirectTarget(slug)).toBe(`${slug}-baru`);
    // The storefront drops both the old and the new URL's cached post.
    const renameCall = (await storefrontRevalidateCalls(request)).find((call) => call.tags.includes(`storefront:blog:post:${slug}-baru`));
    expect(renameCall?.tags).toEqual(expect.arrayContaining(["storefront:blog", `storefront:blog:post:${slug}`]));

    // Reschedule into the future: "Terjadwal".
    await page.locator("#blog-publish-at").fill("2099-01-01T08:00");
    await expect(page.getByTestId("blog-publish-at-hint")).toContainText("Akan tampil otomatis pada");
    await page.getByRole("button", { name: "Simpan perubahan" }).click();
    await expect(page.getByTestId("blog-status-badge")).toContainText("Terjadwal");

    await page.getByRole("button", { name: "Jadikan draf" }).click();
    await expect(page.getByTestId("blog-status-badge")).toHaveText("Draf");
    expect((await blogPostState(postId))!.status).toBe("draft");

    await page.getByRole("button", { name: "Hapus artikel" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Hapus" }).click();
    await expect(page).toHaveURL(/\/content\/blog$/);
    await expect(page.getByTestId("blog-post-row").filter({ hasText: title })).toHaveCount(0);
    expect((await blogPostState(postId))!.deleted).toBe(true);

    // Every step is in the activity log under its label.
    await page.goto(`/activity-log?q=${encodeURIComponent(title)}`);
    for (const label of ["Artikel blog dibuat", "Artikel blog diterbitkan", "Slug artikel blog diubah", "Artikel blog dijadikan draf", "Artikel blog dihapus"]) {
      await expect(page.getByText(label).filter({ visible: true }).first()).toBeVisible();
    }
  });

  test("a stale tab is refused instead of overwriting the newer save", async ({ page, context }) => {
    await page.setViewportSize(DESKTOP);
    const title = unique("Dua Tab");
    const postId = await createDraft(page, title);
    const other = await context.newPage();
    await other.goto(`/content/blog/${postId}`);

    await page.locator("#blog-excerpt").fill("Dari tab pertama");
    // Waits for the first tab's save to land before the second tab saves.
    await clickAndWaitForRevision(page, "Simpan draf");
    await expect(page.locator("#blog-excerpt")).toHaveValue("Dari tab pertama");

    await other.locator("#blog-excerpt").fill("Dari tab kedua");
    await other.getByRole("button", { name: "Simpan draf" }).click();
    await expect(other.getByTestId("blog-form-error")).toHaveText("Artikel ini baru diubah di tab/perangkat lain. Muat ulang halaman.");
    await other.close();
  });
});

test("a role without content.manage has no Blog nav item and is refused at /content/blog", async ({ page }) => {
  await loginAs(page, E2E_ORDERS_EMAIL);
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "Navigasi utama" }).getByRole("link", { name: "Blog" })).toHaveCount(0);
  for (const path of ["/content/blog", "/content/blog/new"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Akses ditolak" })).toBeVisible();
  }
});

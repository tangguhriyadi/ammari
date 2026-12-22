import { expect, test } from "./fixtures";
import sharp from "sharp";
import { loginAs } from "./helpers/login";
import { addVariants, createProductDraft, openProductStep } from "./helpers/product";
import { insertReadyProductVideo } from "./helpers/video-seed";
import { E2E_SUPER_ADMIN_EMAIL } from "./global-setup";

// "Ganti poster" on a product video (bug: an image over 1 MB took the whole page to "This page
// couldn't load"). A 3 MB photo goes through the real path (browser guard, downscale, Server
// Action, image pipeline) and replaces the poster; a 25 MB one is refused inline with no request
// sent, and the page stays. At 390px and 1280px (one product, one login).

/** A JPEG of random noise (barely compressible), so it really is ~3 MB on disk. */
async function noisyJpeg(width: number, height: number): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let index = 0; index < raw.length; index += 1) raw[index] = Math.floor(Math.random() * 256);
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
}

test("a 3 MB poster replaces the old one; a 25 MB one shows the inline message and never leaves the page", async ({ page }) => {
  test.setTimeout(120_000);
  await loginAs(page, E2E_SUPER_ADMIN_EMAIL);
  const unique = Date.now();
  const fabricName = `E2E Bahan Poster ${unique}`;
  await page.goto("/fabrics/new");
  await page.getByLabel("Nama bahan").fill(fabricName);
  await page.getByLabel("Nama warna").fill("Sage");
  await page.getByRole("button", { name: "Simpan" }).click();
  await expect(page).toHaveURL(/\/fabrics\/[0-9a-f-]+$/);
  const { productId } = await createProductDraft(page, { name: `Contoh Gamis Poster E2E ${unique}`, fabricName });
  await addVariants(page, /Sage/, ["M"]);
  await insertReadyProductVideo(productId);

  const tooLarge = Buffer.alloc(25 * 1024 * 1024, 0xff);

  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    await page.setViewportSize(viewport);
    await openProductStep(page, productId, "foto");
    // A new image each round (random pixels): the e2e memory storage serves posters as data URLs, so
    // the same bytes twice would give the same src.
    const threeMb = await noisyJpeg(1800, 1800);
    expect(threeMb.length).toBeGreaterThan(2.5 * 1024 * 1024);
    const row = page.getByTestId("product-video-row");
    await expect(row).toHaveCount(1);
    const poster = row.getByRole("img", { name: "Poster video 1" });
    const before = await poster.getAttribute("src");

    // 25 MB: refused in the browser, no Server Action request, the page stays.
    const actionRequests: string[] = [];
    const onRequest = (request: { method(): string; headers(): Record<string, string>; url(): string }) => {
      if (request.method() === "POST" && request.headers()["next-action"]) actionRequests.push(request.url());
    };
    page.on("request", onRequest);
    await row.getByTestId("poster-file-input").setInputFiles({ name: "besar.jpg", mimeType: "image/jpeg", buffer: tooLarge });
    await expect(row.getByTestId("poster-error")).toHaveText("Ukuran gambar maksimal 20 MB.");
    expect(actionRequests).toEqual([]);
    await expect(page.getByTestId("product-step-content")).toBeVisible();

    // Wrong type: same, inline.
    await row.getByTestId("poster-file-input").setInputFiles({ name: "poster.gif", mimeType: "image/gif", buffer: Buffer.from("GIF89a") });
    await expect(row.getByTestId("poster-error")).toHaveText("Format gambar harus JPG, PNG, atau WebP.");
    expect(actionRequests).toEqual([]);
    page.off("request", onRequest);

    // 3 MB: replaced, error cleared, new poster shown.
    await row.getByTestId("poster-file-input").setInputFiles({ name: "poster.jpg", mimeType: "image/jpeg", buffer: threeMb });
    await expect(poster).not.toHaveAttribute("src", before ?? "", { timeout: 20_000 });
    await expect(row.getByTestId("poster-error")).toHaveCount(0);
    await expect(page.getByTestId("product-step-content")).toBeVisible();
  }
});

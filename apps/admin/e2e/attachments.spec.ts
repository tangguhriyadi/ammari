import { expect, test, type Locator, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { addAttachmentFiles } from "./helpers/attachments";
import { loginAs } from "./helpers/login";
import { choosePaidFrom } from "./helpers/paid-from";
import { E2E_ATTACHMENTS_EMAILS, E2E_EXPENSES_CS_EMAIL } from "./global-setup";

// docs/plans/books-from-october.md session S8: multi-attachments with descriptions on "Biaya" and
// "Iklan". Every flow runs at 390px AND 1280px (CLAUDE.md): the lists render a CardList on phones
// and a TableContainer on desktop, so each pass asserts the paperclip count in its own layout and
// that the other layout is hidden. Files go to the in-memory private storage.

const LAYOUTS = [
  { name: "390", viewport: { width: 390, height: 844 }, row: "expense-card", hiddenRow: "expense-row" },
  { name: "1280", viewport: { width: 1280, height: 800 }, row: "expense-row", hiddenRow: "expense-card" },
] as const;

/** A different colour per call: identical bytes would raise the duplicate warning. */
async function photo(seed: number) {
  const buffer = await sharp({ create: { width: 600, height: 800, channels: 3, background: { r: seed % 256, g: (seed >> 8) % 256, b: (seed >> 16) % 256 } } })
    .jpeg()
    .toBuffer();
  return { mimeType: "image/jpeg", buffer };
}

async function pdf(title: string) {
  const document = await PDFDocument.create();
  document.addPage([200, 200]).drawText(title.slice(0, 30), { x: 10, y: 100, size: 8 });
  return { mimeType: "application/pdf", buffer: Buffer.from(await document.save()) };
}

async function openDialog(page: Page, button: string): Promise<Locator> {
  await page.getByRole("button", { name: button }).click();
  const dialog = page.getByRole("dialog", { name: button });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function fillPackaging(dialog: Locator, note: string) {
  await dialog.getByLabel("Kategori").selectOption("packaging");
  await dialog.getByLabel("Jumlah").fill("90.000");
  await dialog.getByLabel("Metode").selectOption("cash");
  await dialog.getByLabel("Catatan").fill(note);
  await choosePaidFrom(dialog);
}

async function expectNoHorizontalScroll(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}

async function addOnDetail(page: Page, file: { name: string; mimeType: string; buffer: Buffer }, description: string) {
  const dialog = await openDialog(page, "Tambah lampiran");
  await addAttachmentFiles(dialog, [{ ...file, description }]);
  await dialog.getByRole("button", { name: "Simpan lampiran" }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
}

for (const layout of LAYOUTS) {
  test.describe(`Lampiran at ${layout.name}px`, () => {
    test.use({ viewport: layout.viewport });

    test.beforeEach(async ({ page }) => {
      await loginAs(page, E2E_ATTACHMENTS_EMAILS[layout.name]);
    });

    test("create with 3 files, add a 4th, edit a description, void one with a reason", async ({ page }) => {
      test.setTimeout(180_000);
      const seed = Date.now() % 1_000_000;
      const marker = `E2E-lampiran-${layout.name}-${Date.now()}`;
      const rows = page.getByTestId(layout.row);
      await page.goto(`/expenses?q=${marker}`);

      const dialog = await openDialog(page, "Catat biaya");
      await fillPackaging(dialog, marker);
      // No file yet.
      await dialog.getByRole("button", { name: "Simpan biaya" }).click();
      await expect(dialog.getByText("Lampiran wajib diisi, minimal 1 file.")).toBeVisible();

      // Three files at once; one is removed before saving and picked again.
      await addAttachmentFiles(dialog, [
        { name: "struk.jpg", ...(await photo(seed)), description: "Struk toko plastik" },
        { name: "nota.pdf", ...(await pdf(marker)), description: "Nota pemasok" },
        { name: "salah.jpg", ...(await photo(seed + 1)), description: "File salah pilih" },
      ]);
      await dialog.getByRole("button", { name: "Hapus lampiran 3" }).click();
      await expect(dialog.getByTestId("attachment-draft")).toHaveCount(2);
      await addAttachmentFiles(dialog, [{ name: "transfer.jpg", ...(await photo(seed + 2)), description: "x" }], 2);
      // Every file needs a description of at least 3 characters.
      await dialog.getByRole("button", { name: "Simpan biaya" }).click();
      await expect(dialog.getByText("Keterangan lampiran 3 sampai 200 karakter.")).toHaveCount(1);
      await dialog.getByLabel("Keterangan lampiran 3").fill("Screenshot transfer");
      await expect(dialog.getByText("Keterangan lampiran 3 sampai 200 karakter.")).toHaveCount(0);
      await expect(dialog.getByTestId("attachment-draft").nth(2)).toContainText("19/200 karakter");
      await expectNoHorizontalScroll(page);
      await dialog.getByRole("button", { name: "Simpan biaya" }).click();
      await expect(dialog).toBeHidden({ timeout: 30_000 });

      // The list's paperclip count, in this viewport's layout only.
      const row = rows.filter({ hasText: marker });
      await expect(row.getByTestId("attachment-count")).toContainText("3 lampiran");
      await expect(page.getByTestId(layout.hiddenRow).first()).toBeHidden();
      await expectNoHorizontalScroll(page);
      const expenseNo = (await row.textContent())?.match(/BYA-\d{6}-\d{3}/)?.[0];
      expect(expenseNo).toBeTruthy();

      await row.getByRole("link", { name: /3 lampiran/ }).click();
      await expect(page.getByRole("heading", { level: 1, name: expenseNo! })).toBeVisible();
      const attachments = page.getByTestId("attachment");
      await expect(page.getByRole("heading", { name: "Lampiran (3)" })).toBeVisible();
      for (const description of ["Struk toko plastik", "Nota pemasok", "Screenshot transfer"]) {
        await expect(attachments.filter({ hasText: description })).toHaveCount(1);
      }
      await expect(attachments.first()).toContainText("struk.jpg");
      await expect(attachments.first()).toContainText(`oleh E2E Lampiran ${layout.name}`);
      const open = attachments.first().getByRole("link", { name: /Buka lampiran 1/ });
      await expect(open).toHaveAttribute("target", "_blank");
      const firstHref = (await open.getAttribute("href"))!;
      expect((await page.request.get(firstHref)).headers()["content-disposition"]).toBe(`inline; filename="${expenseNo}-lampiran-1.jpg"`);

      // Add a 4th. The same bytes as the first file raise the (advisory) duplicate warning.
      const addDialog = await openDialog(page, "Tambah lampiran");
      await addAttachmentFiles(addDialog, [{ name: "struk-lagi.jpg", ...(await photo(seed)), description: "Foto struk kedua" }]);
      await expect(addDialog.getByTestId("duplicate-proof-warning")).toContainText(expenseNo!);
      await addDialog.getByRole("button", { name: "Simpan lampiran" }).click();
      await expect(addDialog).toBeHidden({ timeout: 15_000 });
      await expect(page.getByRole("heading", { name: "Lampiran (4)" })).toBeVisible();
      await expect(attachments.nth(3)).toContainText("4. Foto struk kedua");

      // Edit a description.
      await page.getByRole("button", { name: "Ubah keterangan lampiran 4" }).click();
      const editDialog = page.getByRole("dialog", { name: "Keterangan lampiran 4" });
      await editDialog.getByLabel("Keterangan").fill("ab");
      await editDialog.getByRole("button", { name: "Simpan" }).click();
      await expect(editDialog.getByText("Keterangan lampiran 3 sampai 200 karakter.")).toBeVisible();
      await editDialog.getByLabel("Keterangan").fill("Foto struk, sisi belakang");
      await editDialog.getByRole("button", { name: "Simpan" }).click();
      await expect(editDialog).toBeHidden({ timeout: 15_000 });
      await expect(attachments.nth(3)).toContainText("4. Foto struk, sisi belakang");

      // Void one in the in-page sheet: the reason is required, 3-500 characters.
      let nativeDialogs = 0;
      page.on("dialog", (nativeDialog) => {
        nativeDialogs += 1;
        void nativeDialog.dismiss();
      });
      await page.getByRole("button", { name: "Hapus lampiran 2" }).click();
      const sheet = page.getByRole("dialog", { name: "Hapus lampiran 2?" });
      await sheet.getByRole("button", { name: "Hapus lampiran" }).click();
      await expect(sheet.getByText("Alasan wajib diisi.")).toBeVisible();
      await sheet.getByRole("textbox", { name: /^Alasan/ }).fill("ab");
      await sheet.getByRole("button", { name: "Hapus lampiran" }).click();
      await expect(sheet.getByText("Alasan 3 sampai 500 karakter.")).toBeVisible();
      await sheet.getByRole("textbox", { name: /^Alasan/ }).fill("Nota salah bulan");
      await sheet.getByRole("button", { name: "Hapus lampiran" }).click();
      await expect(sheet).toBeHidden({ timeout: 15_000 });
      expect(nativeDialogs).toBe(0);
      await expect(page.getByRole("heading", { name: "Lampiran (3)" })).toBeVisible();
      await expect(attachments).toHaveCount(3);

      // Voided: collapsed, then visible with its reason, who and when; its file still opens.
      const voided = page.getByTestId("voided-attachments");
      await expect(voided.locator("summary")).toHaveText("Riwayat lampiran (1)");
      const voidedItem = page.getByTestId("voided-attachment");
      await expect(voidedItem).toBeHidden();
      await voided.locator("summary").click();
      await expect(voidedItem).toContainText("2. Nota pemasok");
      await expect(voidedItem).toContainText(/Dihapus atau diganti .+ oleh E2E Lampiran \d+: Nota salah bulan/);
      const voidedHref = (await voidedItem.getByRole("link", { name: /Buka lampiran 2/ }).getAttribute("href"))!;
      expect((await page.request.get(voidedHref)).status()).toBe(200);
      await expectNoHorizontalScroll(page);

      await page.goto(`/expenses?q=${marker}`);
      await expect(rows.filter({ hasText: marker }).getByTestId("attachment-count")).toContainText("3 lampiran");

      // Without the keys, neither the detail view nor the file opens.
      await page.context().clearCookies();
      await loginAs(page, E2E_EXPENSES_CS_EMAIL);
      await page.goto(`/expenses?q=${marker}`);
      await expect(page.getByRole("heading", { name: "Akses ditolak" })).toBeVisible();
      expect((await page.request.get(firstHref)).status()).toBe(403);
    });

    test("an ad: the last attachment cannot be voided; a replacement makes it possible", async ({ page }) => {
      test.setTimeout(180_000);
      const seed = (Date.now() % 1_000_000) + 500;
      const marker = `E2E-lampiran-iklan-${layout.name}-${Date.now()}`;
      await page.goto(`/ads?q=${marker}`);
      const dialog = await openDialog(page, "Catat iklan");
      await dialog.getByLabel("Kategori").selectOption("ads_shopee");
      await dialog.getByLabel("Jumlah").fill("50.000");
      await dialog.getByLabel("Kampanye").fill(marker);
      await addAttachmentFiles(dialog, [{ name: "tagihan.jpg", ...(await photo(seed)), description: "Tagihan iklan" }]);
      await dialog.getByRole("button", { name: "Simpan iklan" }).click();
      await expect(dialog).toBeHidden({ timeout: 30_000 });

      const row = page.getByTestId(layout.row).filter({ hasText: marker });
      await expect(row.getByTestId("attachment-count")).toContainText("1 lampiran");
      await expect(page.getByTestId(layout.hiddenRow).first()).toBeHidden();
      await row.getByRole("link", { name: /1 lampiran/ }).click();
      await expect(page).toHaveURL(/\/ads\/[0-9a-f-]{36}$/);
      const detailPath = new URL(page.url()).pathname;
      await expect(page.getByText("Lampiran terakhir tidak bisa dihapus. Pakai Ganti file, atau tambahkan lampiran lain dulu.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Hapus lampiran 1" })).toHaveCount(0);

      // With a replacement the first may be voided, and then the replacement is the last one.
      await addOnDetail(page, { name: "pengganti.jpg", ...(await photo(seed + 1)) }, "Tagihan pengganti");
      await expect(page.getByRole("button", { name: "Hapus lampiran 2" })).toBeVisible();
      await page.getByRole("button", { name: "Hapus lampiran 1" }).click();
      const sheet = page.getByRole("dialog", { name: "Hapus lampiran 1?" });
      await sheet.getByRole("textbox", { name: /^Alasan/ }).fill("Tagihan salah akun");
      await sheet.getByRole("button", { name: "Hapus lampiran" }).click();
      await expect(sheet).toBeHidden({ timeout: 15_000 });
      await expect(page.getByRole("heading", { name: "Lampiran (1)" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Hapus lampiran 2" })).toHaveCount(0);
      await expect(page.getByText("Lampiran terakhir tidak bisa dihapus.", { exact: false })).toBeVisible();

      // An ad opened under Biaya goes to its own menu.
      await page.goto(detailPath.replace("/ads/", "/expenses/"));
      await expect(page).toHaveURL(new RegExp(`${detailPath}$`));
    });

    test("a file the server refuses stays with its error and 'Coba lagi'; the expense is saved once", async ({ page }) => {
      test.setTimeout(180_000);
      const seed = (Date.now() % 1_000_000) + 900;
      const marker = `E2E-lampiran-gagal-${layout.name}-${Date.now()}`;
      await page.goto(`/expenses?q=${marker}`);
      const dialog = await openDialog(page, "Catat biaya");
      await fillPackaging(dialog, marker);
      await addAttachmentFiles(dialog, [
        { name: "struk.jpg", ...(await photo(seed)), description: "Struk toko" },
        // A JPEG header and nothing else: the browser cannot downscale it and the server refuses it.
        { name: "rusak.jpg", mimeType: "image/jpeg", buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]), description: "Foto rusak" },
        { name: "transfer.jpg", ...(await photo(seed + 1)), description: "Screenshot transfer" },
      ]);
      await dialog.getByRole("button", { name: "Simpan biaya" }).click();

      const saved = dialog.getByTestId("expense-saved");
      await expect(saved).toContainText("ada lampiran yang belum tersimpan", { timeout: 30_000 });
      const drafts = dialog.getByTestId("attachment-draft");
      await expect(drafts.nth(0)).toContainText("Tersimpan");
      await expect(drafts.nth(1)).toContainText("Foto tidak bisa dibaca");
      await expect(drafts.nth(2)).toContainText("Tersimpan");
      await expect(dialog.getByRole("button", { name: "Simpan biaya" })).toHaveCount(0);
      await expectNoHorizontalScroll(page);

      // Retrying the same bytes fails again; nothing is recorded twice.
      await dialog.getByRole("button", { name: "Coba lagi lampiran 2" }).click();
      await expect(drafts.nth(1)).toContainText("Gagal diunggah", { timeout: 15_000 });
      await dialog.getByRole("button", { name: "Tutup" }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByRole("status").filter({ hasText: /Biaya BYA-\d{6}-\d{3} dicatat\./ })).toHaveCount(1);
      const rows = page.getByTestId(layout.row).filter({ hasText: marker });
      await expect(rows).toHaveCount(1);
      await expect(rows.getByTestId("attachment-count")).toContainText("2 lampiran");
    });
  });
}

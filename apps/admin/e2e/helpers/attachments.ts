import { expect, type Locator, type Page } from "@playwright/test";

export interface PickedFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** Picks files in a form's attachment uploader (books-from-october.md §7.2) and gives each its
 * required description ("Bukti <file name>" unless given). `from` is how many rows are already
 * there. */
export async function addAttachmentFiles(dialog: Locator, files: (PickedFile & { description?: string })[], from = 0): Promise<void> {
  await dialog.locator('input[type="file"]').setInputFiles(files.map(({ name, mimeType, buffer }) => ({ name, mimeType, buffer })));
  const rows = dialog.getByTestId("attachment-draft");
  await expect(rows).toHaveCount(from + files.length);
  for (const [index, file] of files.entries()) {
    const row = rows.nth(from + index);
    await expect(row).toContainText(file.name);
    await row.getByLabel(`Keterangan lampiran ${from + index + 1}`).fill(file.description ?? `Bukti ${file.name}`.slice(0, 200));
  }
}

/** "Tambah lampiran" on a record's detail view (or a PO's nota section): one file and its
 * description. */
export async function addOnDetail(page: Page, file: PickedFile, description: string): Promise<void> {
  await page.getByRole("button", { name: "Tambah lampiran" }).click();
  const dialog = page.getByRole("dialog", { name: "Tambah lampiran" });
  await addAttachmentFiles(dialog, [{ ...file, description }]);
  await dialog.getByRole("button", { name: "Simpan lampiran" }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
}

/** "Ubah keterangan" of attachment `number`. */
export async function describeOnDetail(page: Page, number: number, description: string): Promise<void> {
  await page.getByRole("button", { name: `Ubah keterangan lampiran ${number}` }).click();
  const dialog = page.getByRole("dialog", { name: `Keterangan lampiran ${number}` });
  await dialog.getByLabel("Keterangan").fill(description);
  await dialog.getByRole("button", { name: "Simpan" }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(page.getByTestId("attachment").filter({ hasText: `${number}. ${description}` })).toHaveCount(1);
}

/** "Hapus" attachment `number` in the in-page sheet: the reason is required (D-29: a void, the file kept). */
export async function voidOnDetail(page: Page, number: number, reason: string): Promise<void> {
  await page.getByRole("button", { name: `Hapus lampiran ${number}` }).click();
  const sheet = page.getByRole("dialog", { name: `Hapus lampiran ${number}?` });
  await sheet.getByRole("button", { name: "Hapus lampiran" }).click();
  await expect(sheet.getByText("Alasan wajib diisi.")).toBeVisible();
  await sheet.getByRole("textbox", { name: /^Alasan/ }).fill(reason);
  await sheet.getByRole("button", { name: "Hapus lampiran" }).click();
  await expect(sheet).toBeHidden({ timeout: 15_000 });
}

/** "Ganti file" of attachment `number` (D-29): a new file, its description (starting from the old one). */
export async function replaceOnDetail(page: Page, number: number, file: PickedFile, description: string): Promise<void> {
  await page.getByRole("button", { name: `Ganti file lampiran ${number}` }).click();
  const dialog = page.getByRole("dialog", { name: `Ganti file lampiran ${number}` });
  await dialog.locator('input[type="file"]').setInputFiles({ name: file.name, mimeType: file.mimeType, buffer: file.buffer });
  const row = dialog.getByTestId("attachment-draft");
  await expect(row).toContainText(file.name);
  await row.getByLabel("Keterangan lampiran 1").fill(description);
  await dialog.getByRole("button", { name: "Simpan file baru" }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
}

export const LAST_ATTACHMENT_REFUSED = "Lampiran terakhir tidak bisa dihapus. Pakai Ganti file, atau tambahkan lampiran lain dulu.";

export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}

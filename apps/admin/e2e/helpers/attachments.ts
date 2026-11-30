import { expect, type Locator } from "@playwright/test";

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

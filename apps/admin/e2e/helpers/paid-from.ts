import type { Locator } from "@playwright/test";

/** Chooses "Dibayar dari" in a record dialog (books-from-october.md §7.1): required, with no
 * preselection, on every expense and supplier payment. */
export async function choosePaidFrom(dialog: Locator, source: "Bank Ammari" | "Kas" | "Dana pribadi pemilik (setoran modal)" = "Dana pribadi pemilik (setoran modal)"): Promise<void> {
  await dialog.getByRole("radio", { name: source, exact: true }).check();
}

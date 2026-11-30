import { expect, test, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";
import * as XLSX from "xlsx";
import { loginAs } from "./helpers/login";
import { choosePaidFrom } from "./helpers/paid-from";
import { E2E_EXPENSES_CS_EMAIL, E2E_EXPENSES_EMAIL, E2E_EXPENSE_SUMMARY_MONTH, E2E_ITEM_CATEGORY } from "./global-setup";

// docs/plans/growth.md session S2, on the "Biaya" menu since the menu split
// (docs/plans/expense-master-data.md session S5): operating expenses only, recorded with "Catat
// biaya". The whole flow runs at 390px AND 1280px (CLAUDE.md's rule): the list renders a CardList
// on phones and a TableContainer on tablet/desktop, so each pass asserts its own layout's rows and
// that the other layout's are hidden. Proofs go to the in-memory private storage
// (PRIVATE_STORAGE_DRIVER=memory); nothing leaves the machine. Every pass searches by its own
// marker, so rows from other runs never match. Iklan's own flow is ads.spec.ts.

interface Layout {
  label: string;
  row: string;
  hiddenRow: string;
  viewport: { width: number; height: number };
}

const MOBILE: Layout = { label: "mobile", row: '[data-testid="expense-card"]', hiddenRow: '[data-testid="expense-row"]', viewport: { width: 390, height: 844 } };
const DESKTOP: Layout = { label: "desktop", row: '[data-testid="expense-row"]', hiddenRow: '[data-testid="expense-card"]', viewport: { width: 1280, height: 800 } };

function jakartaDate(offsetDays: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(Date.now() + offsetDays * 86_400_000),
  );
}

async function receiptPhoto(seed: number): Promise<Buffer> {
  return sharp({ create: { width: 900, height: 1200, channels: 3, background: { r: 190, g: 200 - (seed % 50), b: 180 } } })
    .jpeg()
    .toBuffer();
}

async function openRecordDialog(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Catat biaya" }).click();
  const dialog = page.getByRole("dialog", { name: "Catat biaya" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function search(page: Page, marker: string, extra = ""): Promise<void> {
  await page.goto(`/expenses?q=${encodeURIComponent(marker)}${extra}`);
  await expect(page.getByRole("heading", { level: 1, name: "Biaya" })).toBeVisible();
}

async function runExpenseFlow(page: Page, layout: Layout): Promise<void> {
  // 0. Scoping: the seeded month on Biaya lists only its operating rows (Gaji 400.000 and Sewa
  // 200.000; the voided Sewa and every ad and endorse stay out), and both pickers offer only
  // operating categories. Iklan has no "Kanal" filter here.
  await page.goto(`/expenses?month=${E2E_EXPENSE_SUMMARY_MONTH}`);
  await expect(page.getByRole("heading", { level: 1, name: "Biaya" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Bagian Biaya" }).getByRole("link", { name: "Biaya operasional" })).toHaveAttribute("aria-current", "true");
  await expect(page.locator(layout.row)).toHaveCount(2);
  await expect(page.locator(layout.row).filter({ hasText: "Gaji" })).toContainText("Rp 400.000");
  await expect(page.locator(layout.row).filter({ hasText: "Sewa" })).toContainText("Rp 200.000");
  await expect(page.locator(layout.row).filter({ hasText: /Iklan|Endorse/ })).toHaveCount(0);
  await expect(page.locator(layout.hiddenRow).first()).toBeHidden();
  await expect(page.getByTestId("expense-total")).toContainText("Rp 600.000");
  const filterOptions = page.locator("#expense-filter-category option");
  await expect(filterOptions.filter({ hasText: "Gaji" })).toHaveCount(1);
  await expect(filterOptions.filter({ hasText: /Iklan|Endorse/ })).toHaveCount(0);
  await expect(page.getByLabel("Kanal")).toHaveCount(0);

  const marker = `E2E-${layout.label}-${Date.now()}`;
  await search(page, marker);
  await expect(page.getByText("Belum ada biaya", { exact: true })).toBeVisible();

  // 1. Category and proof are required; only operating categories are offered.
  let dialog = await openRecordDialog(page);
  await expect(dialog.getByLabel("Tanggal bayar")).toHaveValue(jakartaDate(0));
  const categoryOptions = dialog.getByLabel("Kategori").locator("option");
  await expect(categoryOptions.filter({ hasText: "Gaji" })).toHaveCount(1);
  await expect(categoryOptions.filter({ hasText: "Lainnya" })).toHaveCount(1);
  await expect(categoryOptions.filter({ hasText: /Iklan|Endorse/ })).toHaveCount(0);
  await choosePaidFrom(dialog);
  await dialog.getByRole("button", { name: "Simpan biaya" }).click();
  await expect(dialog.getByText("Pilih kategori.")).toBeVisible();
  await expect(dialog.getByText("Bukti bayar wajib diunggah.")).toBeVisible();

  // 2. Packaging: an operating cost, no channel and no campaign.
  await dialog.getByLabel("Kategori").selectOption("packaging");
  await expect(dialog.getByLabel("Kanal")).toHaveCount(0);
  await expect(dialog.getByLabel("Kampanye")).toHaveCount(0);
  await dialog.getByLabel("Jumlah").fill("750.000");
  await dialog.getByLabel("Metode").selectOption("cash");
  await dialog.getByLabel("Catatan").fill(`Kardus ${marker}`);
  await dialog.locator('input[type="file"]').setInputFiles({ name: `kardus-${marker}.jpg`, mimeType: "image/jpeg", buffer: await receiptPhoto(1) });
  await expect(dialog.getByTestId("private-file-selected")).toContainText(`kardus-${marker}.jpg`);
  await choosePaidFrom(dialog);
  await dialog.getByRole("button", { name: "Simpan biaya" }).click();
  await expect(page.getByRole("status")).toContainText(/Biaya BYA-\d{6}-\d{3} dicatat\./, { timeout: 15_000 });
  await expect(dialog).toBeHidden();

  const row = page.locator(layout.row).filter({ hasText: marker });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Packaging");
  await expect(row).toContainText("Rp 750.000");
  await expect(row).toContainText("Tunai");
  await expect(page.locator(layout.hiddenRow).filter({ hasText: marker }).first()).toBeHidden();
  await expect(page.getByTestId("expense-total")).toContainText("Rp 750.000");
  const expenseNo = (await row.textContent())?.match(/BYA-\d{6}-\d{3}/)?.[0];
  expect(expenseNo).toBeTruthy();

  // 3. Lainnya needs a note; with one it saves.
  dialog = await openRecordDialog(page);
  await dialog.getByLabel("Kategori").selectOption("other");
  await dialog.getByLabel("Jumlah").fill("120.000");
  await dialog.getByLabel("Metode").selectOption("cash");
  await dialog.locator('input[type="file"]').setInputFiles({ name: `servis-${marker}.jpg`, mimeType: "image/jpeg", buffer: await receiptPhoto(2) });
  await choosePaidFrom(dialog);
  await dialog.getByRole("button", { name: "Simpan biaya" }).click();
  await expect(dialog.getByText("Untuk kategori Lainnya, tulis di catatan biaya apa ini.")).toBeVisible();
  await dialog.getByLabel("Catatan").fill(`Servis mesin jahit ${marker}`);
  await choosePaidFrom(dialog);
  await dialog.getByRole("button", { name: "Simpan biaya" }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(page.locator(layout.row).filter({ hasText: marker })).toHaveCount(2);
  await expect(page.getByTestId("expense-total")).toContainText("Rp 870.000");

  // 4. Neither operating expense shows on Iklan.
  await page.goto(`/ads?q=${encodeURIComponent(marker)}`);
  await expect(page.getByRole("heading", { level: 1, name: "Iklan" })).toBeVisible();
  await expect(page.getByText("Belum ada biaya iklan", { exact: true })).toBeVisible();
  await expect(page.locator(layout.row).filter({ hasText: marker })).toHaveCount(0);

  // 5. The proof opens through the permission-checked route only.
  await search(page, marker);
  const packagingRow = page.locator(layout.row).filter({ hasText: expenseNo! });
  await packagingRow.getByRole("button", { name: /Lihat bukti/ }).click();
  const viewer = page.getByRole("dialog", { name: `Bukti ${expenseNo}` });
  const image = viewer.getByRole("img", { name: `Bukti ${expenseNo}` });
  await expect(image).toBeVisible();
  const proofSrc = await image.getAttribute("src");
  expect(proofSrc).toMatch(/^\/api\/private-files\/[0-9a-f-]{36}$/);
  const proofResponse = await page.request.get(proofSrc!);
  expect(proofResponse.status()).toBe(200);
  expect(proofResponse.headers()["content-type"]).toBe("image/jpeg");
  // The proof is the expense's attachment #1 (record_attachments, books-from-october.md §6.1).
  expect(proofResponse.headers()["content-disposition"]).toBe(`inline; filename="${expenseNo}-lampiran-1.jpg"`);
  await viewer.getByRole("button", { name: "Tutup" }).click();

  // 6. Void with a reason: gone from the default list and the total, struck under "Tampilkan yang dibatalkan".
  await packagingRow.getByRole("button", { name: `Batalkan biaya ${expenseNo}` }).click();
  const voidDialog = page.getByRole("dialog", { name: `Batalkan biaya ${expenseNo}?` });
  await voidDialog.getByRole("button", { name: "Batalkan biaya" }).click();
  await expect(voidDialog.getByText("Alasan pembatalan wajib diisi.")).toBeVisible();
  await voidDialog.getByLabel("Alasan pembatalan").fill("Salah nominal");
  await voidDialog.getByRole("button", { name: "Batalkan biaya" }).click();
  await expect(page.getByRole("status")).toContainText(`Biaya ${expenseNo} dibatalkan`, { timeout: 15_000 });
  await expect(page.locator(layout.row).filter({ hasText: expenseNo! })).toHaveCount(0);
  await expect(page.getByTestId("expense-total")).toContainText("Rp 120.000");

  await search(page, marker, "&voided=1");
  const voidedRow = page.locator(layout.row).filter({ hasText: expenseNo! });
  await expect(voidedRow).toBeVisible();
  await expect(voidedRow).toContainText("Dibatalkan");
  await expect(voidedRow).toContainText("Salah nominal");
  await expect(voidedRow.getByRole("button", { name: `Batalkan biaya ${expenseNo}` })).toHaveCount(0);
  await expect(page.getByTestId("expense-total")).toContainText("Rp 120.000");

  // 7. CS (no ads_expenses.manage, no finance.view_profit): both menus and the proof are refused.
  await page.context().clearCookies();
  await loginAs(page, E2E_EXPENSES_CS_EMAIL);
  for (const path of ["/expenses", "/ads"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Akses ditolak" })).toBeVisible();
  }
  expect((await page.request.get(proofSrc!)).status()).toBe(403);
}

/** docs/plans/expense-master-data.md session S4: category first, then one of its active items;
 * the item's default amount fills Jumlah, the amount stays editable, and the item shows in the
 * list and the Excel file. Uses the seeded "Langganan" (global-setup E2E_ITEMS). */
async function runItemFlow(page: Page, layout: Layout): Promise<void> {
  const marker = `E2E-item-${layout.label}-${Date.now()}`;
  await search(page, marker);

  const dialog = await openRecordDialog(page);
  // A category without items shows no item field.
  await dialog.getByLabel("Kategori").selectOption("salary");
  await expect(dialog.getByLabel("Item biaya")).toHaveCount(0);

  // Langganan has items: the field appears, only active items are offered, and it is required.
  await dialog.getByLabel("Kategori").selectOption(E2E_ITEM_CATEGORY.code);
  const item = dialog.getByLabel("Item biaya");
  await expect(item).toBeVisible();
  await expect(item.locator("option")).toHaveText(["Pilih item", "Biteship Grow", "Claude"]);
  await expect(dialog.getByRole("link", { name: "Data Master Kategori Biaya (tab baru)" })).toHaveAttribute("href", `/expense-categories/${E2E_ITEM_CATEGORY.code}`);
  await expect(dialog.getByLabel("Jumlah")).toHaveValue("");
  await dialog.locator('input[type="file"]').setInputFiles({ name: `langganan-${marker}.jpg`, mimeType: "image/jpeg", buffer: await receiptPhoto(3) });
  await expect(dialog.getByTestId("private-file-selected")).toContainText(`langganan-${marker}.jpg`);
  await choosePaidFrom(dialog);
  await dialog.getByRole("button", { name: "Simpan biaya" }).click();
  await expect(dialog.getByText("Pilih item biaya.")).toBeVisible();

  // Biteship Grow's default fills an empty Jumlah; Claude (no default) clears an untouched one.
  await item.selectOption({ label: "Biteship Grow" });
  await expect(dialog.getByText("Pilih item biaya.")).toHaveCount(0);
  await expect(dialog.getByLabel("Jumlah")).toHaveValue("149.000");
  await item.selectOption({ label: "Claude" });
  await expect(dialog.getByLabel("Jumlah")).toHaveValue("");
  // Changing the category resets the item.
  await item.selectOption({ label: "Biteship Grow" });
  await dialog.getByLabel("Kategori").selectOption("packaging");
  await expect(dialog.getByLabel("Item biaya")).toHaveCount(0);
  await dialog.getByLabel("Kategori").selectOption(E2E_ITEM_CATEGORY.code);
  await expect(item).toHaveValue("");
  await item.selectOption({ label: "Biteship Grow" });
  await expect(dialog.getByLabel("Jumlah")).toHaveValue("149.000");

  // The amount stays editable, and a typed amount is never overwritten by a default.
  await dialog.getByLabel("Jumlah").fill("150.000");
  await item.selectOption({ label: "Claude" });
  await item.selectOption({ label: "Biteship Grow" });
  await expect(dialog.getByLabel("Jumlah")).toHaveValue("150.000");
  await dialog.getByLabel("Catatan").fill(`Paket bulanan ${marker}`);
  await choosePaidFrom(dialog);
  await dialog.getByRole("button", { name: "Simpan biaya" }).click();
  await expect(page.getByRole("status")).toContainText(/Biaya BYA-\d{6}-\d{3} dicatat\./, { timeout: 15_000 });
  await expect(dialog).toBeHidden();

  const row = page.locator(layout.row).filter({ hasText: marker });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Langganan · Biteship Grow");
  await expect(row).toContainText("Rp 150.000");
  await expect(page.locator(layout.hiddenRow).filter({ hasText: marker }).first()).toBeHidden();
  // Cari matches the item name too.
  await search(page, "biteship grow");
  await expect(page.locator(layout.row).filter({ hasText: marker })).toBeVisible();
  // An older expense without an item reads as before (the seeded Gaji of this month).
  await search(page, "BYA-E2E-GAJI");
  const gaji = page.locator(layout.row).filter({ hasText: "BYA-E2E-GAJI" });
  await expect(gaji).toContainText("Gaji");
  await expect(gaji).not.toContainText("Gaji ·");

  // The monthly Excel file has the Item column, with this expense's item.
  const response = await page.request.get("/expenses/report?format=xlsx");
  expect(response.status()).toBe(200);
  const workbook = XLSX.read(await response.body(), { type: "buffer" });
  const rows = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets.Biaya!, { header: 1 });
  expect(rows[0]).toEqual(["Tanggal bayar", "No. biaya", "Kategori", "Item", "Kanal", "Kampanye", "Jumlah (Rp)", "Metode", "Catatan", "Dicatat oleh"]);
  const exported = rows.find((cells) => cells[8] === `Paket bulanan ${marker}`);
  expect(exported?.slice(2, 4)).toEqual(["Langganan", "Biteship Grow"]);
  expect(exported?.[6]).toBe(150_000);
}

test.describe("Biaya: item biaya", () => {
  for (const layout of [MOBILE, DESKTOP]) {
    test(`Langganan with Biteship Grow: default amount, edit, list and Excel at ${layout.label === "mobile" ? "390px" : "1280px"}`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(layout.viewport);
      await loginAs(page, E2E_EXPENSES_EMAIL);
      await runItemFlow(page, layout);
    });
  }
});

test.describe("Biaya: biaya operasional", () => {
  for (const layout of [MOBILE, DESKTOP]) {
    test(`operating rows only, record with proof, Lainnya note, not on Iklan, proof viewer, void, CS refused at ${layout.label === "mobile" ? "390px" : "1280px"}`, async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize(layout.viewport);
      await loginAs(page, E2E_EXPENSES_EMAIL);
      await runExpenseFlow(page, layout);
    });
  }
});

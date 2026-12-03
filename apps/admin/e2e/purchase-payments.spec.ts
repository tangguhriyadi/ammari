import { expect, test, type Locator, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import {
  LAST_ATTACHMENT_REFUSED,
  addAttachmentFiles,
  addOnDetail,
  describeOnDetail,
  expectNoHorizontalScroll,
  voidOnDetail,
} from "./helpers/attachments";
import { loginAs } from "./helpers/login";
import { choosePaidFrom } from "./helpers/paid-from";
import { createPurchase, createSupplier } from "./helpers/purchase";
import { E2E_PAYMENTS_NO_FINANCE_EMAIL, E2E_SUPPLIER_PAYMENTS_EMAIL } from "./global-setup";

// docs/plans/purchase-payments.md session S3: supplier payments on a purchase document. The whole
// flow runs at 390px AND 1280px (CLAUDE.md's rule): the payment history and /purchases render two
// independent layouts (CardList for phones, TableContainer for desktop), so each pass asserts its
// own layout's rows and that the other layout's are hidden. Proofs go to the in-memory private
// storage (PRIVATE_STORAGE_DRIVER=memory in playwright.config.ts); nothing leaves the machine.

interface Layout {
  label: string;
  /** This layout's row for the /purchases list and for the payment history. */
  listRow: "li" | "tr";
  hiddenListRow: "li" | "tr";
  paymentRow: string;
  hiddenPaymentRow: string;
}

const MOBILE: Layout = {
  label: "mobile",
  listRow: "li",
  hiddenListRow: "tr",
  paymentRow: '[data-testid="payment-card"]',
  hiddenPaymentRow: '[data-testid="payment-row"]',
};
const DESKTOP: Layout = {
  label: "desktop",
  listRow: "tr",
  hiddenListRow: "li",
  paymentRow: '[data-testid="payment-row"]',
  hiddenPaymentRow: '[data-testid="payment-card"]',
};

function jakartaDate(offsetDays: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(Date.now() + offsetDays * 86_400_000),
  );
}

async function receiptPhoto(seed: number): Promise<Buffer> {
  return sharp({ create: { width: 900, height: 1200, channels: 3, background: { r: 200, g: 190 - (seed % 50), b: 180 } } })
    .jpeg()
    .toBuffer();
}

async function receiptPdf(): Promise<Buffer> {
  const document = await PDFDocument.create();
  document.addPage([300, 400]).drawText("Bukti transfer", { x: 40, y: 340 });
  return Buffer.from(await document.save());
}

// An ISO-BMFF "ftypheic" header: what an iPhone HEIC opened from the Files app looks like.
const HEIC_BYTES = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(16)]);

async function createFabric(page: Page, name: string): Promise<void> {
  await page.goto("/fabrics/new");
  await page.getByLabel("Nama bahan").fill(name);
  await page.getByLabel("Nama warna").fill("Hitam");
  await page.getByRole("button", { name: "Simpan" }).click();
  await expect(page).toHaveURL(/\/fabrics\/[0-9a-f-]+$/);
}

async function openRecordDialog(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Catat pembayaran" }).click();
  const dialog = page.getByRole("dialog", { name: "Catat pembayaran" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function expectSummary(page: Page, status: string, paid: string, remaining: string): Promise<void> {
  const summary = page.getByTestId("payment-summary");
  await expect(summary.getByTestId("payment-status-badge")).toHaveText(status);
  await expect(summary.getByTestId("payment-paid")).toHaveText(paid);
  await expect(summary.getByTestId("payment-remaining")).toHaveText(remaining);
}

async function expectListRow(page: Page, layout: Layout, supplierName: string, filter: string | null, present: boolean): Promise<void> {
  await page.goto(`/purchases?q=${encodeURIComponent(supplierName)}`);
  if (filter) {
    await page.getByRole("navigation", { name: "Filter status pembayaran" }).getByRole("link", { name: filter, exact: true }).click();
    await expect(page).toHaveURL(/payment=/);
  }
  const row = page.locator(layout.listRow).filter({ hasText: supplierName });
  if (present) {
    await expect(row).toBeVisible();
    await expect(page.locator(layout.hiddenListRow).filter({ hasText: supplierName }).first()).toBeHidden();
  } else {
    await expect(row).toHaveCount(0);
  }
}

async function runPaymentFlow(page: Page, layout: Layout): Promise<void> {
  const marker = `${layout.label}-${Date.now()}`;
  const supplierName = `E2E Pemasok Bayar ${marker}`;
  const otherSupplierName = `E2E Pemasok Lain ${marker}`;
  const fabricName = `E2E Katun Bayar ${marker}`;
  await createSupplier(page, supplierName);
  await createSupplier(page, otherSupplierName);
  await createFabric(page, fabricName);
  await createPurchase(page, supplierName, [{ type: "Kain", itemName: fabricName, qty: "10", amount: "1.000.000" }]);
  const purchaseUrl = page.url();

  // 1. A new purchase is "Belum bayar" for its full order total.
  await expectSummary(page, "Belum bayar", "Rp 0", "Rp 1.000.000");
  await expect(page.getByTestId("payment-tagihan")).toHaveText("Rp 1.000.000");
  await expect(page.getByText("Belum ada pembayaran.")).toBeVisible();

  // 2. The proof is required.
  let dialog = await openRecordDialog(page);
  await expect(dialog.getByLabel("Jumlah")).toHaveValue("1.000.000");
  await expect(dialog.getByLabel("Tanggal bayar")).toHaveValue(jakartaDate(0));
  await choosePaidFrom(dialog);
  await dialog.getByRole("button", { name: "Simpan pembayaran" }).click();
  await expect(dialog.getByText("Lampiran wajib diisi, minimal 1 file.")).toBeVisible();

  // 3. A HEIC photo gets the "convert to JPG" message (A5).
  await dialog.locator('input[type="file"]').setInputFiles({ name: "IMG_0001.HEIC", mimeType: "image/heic", buffer: HEIC_BYTES });
  await expect(dialog.getByText("Foto HEIC belum didukung. Ubah ke JPG lalu unggah ulang.")).toBeVisible();
  await expect(dialog.getByTestId("attachment-draft")).toHaveCount(0);

  // 4. A future date is refused.
  await addAttachmentFiles(dialog, [{ name: `struk-${marker}.jpg`, mimeType: "image/jpeg", buffer: await receiptPhoto(1), description: "Struk DP" }]);
  await dialog.getByLabel("Tanggal bayar").fill(jakartaDate(1));
  await choosePaidFrom(dialog);
  await dialog.getByRole("button", { name: "Simpan pembayaran" }).click();
  await expect(dialog.getByText("Tanggal bayar tidak boleh di masa depan.")).toBeVisible();

  // 5. An amount above the remaining balance is refused by the server with the exact message.
  await dialog.getByLabel("Tanggal bayar").fill(jakartaDate(0));
  await dialog.getByLabel("Jumlah").fill("1.000.001");
  await choosePaidFrom(dialog);
  await dialog.getByRole("button", { name: "Simpan pembayaran" }).click();
  await expect(dialog.getByText("Jumlah melebihi sisa tagihan (Rp 1.000.000).")).toBeVisible({ timeout: 15_000 });

  // 6. DP: Rp 300.000 cash, with a note.
  await dialog.getByLabel("Jumlah").fill("300.000");
  await dialog.getByLabel("Metode").selectOption({ label: "Tunai" });
  await dialog.getByLabel("Catatan", { exact: true }).fill("DP 30%");
  await choosePaidFrom(dialog);
  await dialog.getByRole("button", { name: "Simpan pembayaran" }).click();
  await expect(page.getByRole("status")).toContainText("dicatat", { timeout: 15_000 });
  await expect(dialog).toBeHidden();
  await expectSummary(page, "DP", "Rp 300.000", "Rp 700.000");
  const payments = page.locator(layout.paymentRow);
  await expect(payments).toHaveCount(1);
  await expect(payments.first()).toContainText("Rp 300.000");
  await expect(payments.first()).toContainText("Tunai");
  await expect(payments.first()).toContainText("DP 30%");
  await expect(payments.first()).toContainText("E2E Supplier Payments");
  await expect(page.locator(layout.hiddenPaymentRow).first()).toBeHidden();
  const dpNo = (await payments.first().textContent())?.match(/BYR-\d{6}-\d{3}/)?.[0];
  expect(dpNo).toBeTruthy();

  // Its attachment count, in this layout, opens the payment's page; the file goes through the
  // permission-checked route.
  await expect(payments.first().getByTestId("attachment-count")).toContainText("1 lampiran");
  await payments.first().getByRole("link", { name: /1 lampiran/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: dpNo! })).toBeVisible();
  await expect(page).toHaveURL(/\/purchases\/payments\/[0-9a-f-]{36}$/);
  const attachments = page.getByTestId("attachment");
  await expect(attachments).toHaveCount(1);
  await expect(attachments.first()).toContainText("1. Struk DP");
  await expect(page.getByText(LAST_ATTACHMENT_REFUSED)).toBeVisible();
  await expect(page.getByRole("button", { name: "Hapus lampiran 1" })).toHaveCount(0);
  const proofSrc = await attachments.first().getByRole("link", { name: /Buka lampiran 1/ }).getAttribute("href");
  expect(proofSrc).toMatch(/^\/api\/private-files\/[0-9a-f-]{36}$/);
  const proofResponse = await page.request.get(proofSrc!);
  expect(proofResponse.status()).toBe(200);
  expect(proofResponse.headers()["content-type"]).toBe("image/jpeg");
  expect(proofResponse.headers()["content-disposition"]).toBe(`inline; filename="${dpNo}-lampiran-1.jpg"`);
  // Add a second, describe it, then void the first.
  await addOnDetail(page, { name: "kuitansi.pdf", mimeType: "application/pdf", buffer: await receiptPdf() }, "Kuitansi pemasok");
  await describeOnDetail(page, 2, "Kuitansi pemasok, DP");
  await voidOnDetail(page, 1, "Foto buram");
  await expect(page.getByRole("heading", { name: "Lampiran (1)" })).toBeVisible();
  await expect(page.getByTestId("voided-attachments").locator("summary")).toHaveText("Riwayat lampiran (1)");
  await expectNoHorizontalScroll(page);
  // A purchase payment opened under Produksi goes to its own menu.
  const paymentPath = new URL(page.url()).pathname;
  await page.goto(paymentPath.replace("/purchases/", "/production/"));
  await expect(page).toHaveURL(new RegExp(`${paymentPath}$`));

  // 7. The list shows DP, and the payment filter follows it.
  await expectListRow(page, layout, supplierName, null, true);
  await expect(page.locator(layout.listRow).filter({ hasText: supplierName })).toContainText("DP");
  await expectListRow(page, layout, supplierName, "DP", true);
  await expectListRow(page, layout, supplierName, "Lunas", false);
  await expectListRow(page, layout, supplierName, "Belum bayar", false);

  // 8. Pelunasan with a PDF proof: Lunas, and "Catat pembayaran" is gone.
  await page.goto(purchaseUrl);
  dialog = await openRecordDialog(page);
  await expect(dialog.getByLabel("Jumlah")).toHaveValue("700.000");
  // Three files: this payment settles the bill, so "Catat pembayaran" goes away with the first
  // save while the dialog is still sending the others.
  await addAttachmentFiles(dialog, [
    { name: "transfer.pdf", mimeType: "application/pdf", buffer: await receiptPdf(), description: "Bukti transfer pelunasan" },
    { name: `mutasi-${marker}.jpg`, mimeType: "image/jpeg", buffer: await receiptPhoto(3), description: "Mutasi rekening" },
    { name: `nota-lunas-${marker}.jpg`, mimeType: "image/jpeg", buffer: await receiptPhoto(4), description: "Nota lunas" },
  ]);
  await choosePaidFrom(dialog);
  await dialog.getByRole("button", { name: "Simpan pembayaran" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Pesanan lunas" })).toBeVisible({ timeout: 30_000 });
  await expect(dialog).toBeHidden();
  await expectSummary(page, "Lunas", "Rp 1.000.000", "Rp 0");
  await expect(page.getByRole("button", { name: "Catat pembayaran" })).toHaveCount(0);
  await expect(payments).toHaveCount(2);
  await expect(payments.nth(1).getByTestId("attachment-count")).toContainText("3 lampiran");
  await expectListRow(page, layout, supplierName, "Lunas", true);

  // 9. Void the pelunasan with a reason: struck "Dibatalkan" row, status back to DP.
  await page.goto(purchaseUrl);
  const pelunasanNo = (await payments.nth(1).textContent())?.match(/BYR-\d{6}-\d{3}/)?.[0];
  await payments.nth(1).getByRole("button", { name: `Batalkan pembayaran ${pelunasanNo}` }).click();
  const voidDialog = page.getByRole("dialog", { name: `Batalkan pembayaran ${pelunasanNo}?` });
  await voidDialog.getByRole("button", { name: "Batalkan pembayaran" }).click();
  await expect(voidDialog.getByText("Alasan pembatalan wajib diisi.")).toBeVisible();
  await voidDialog.getByLabel("Alasan pembatalan").fill("Salah nominal");
  await voidDialog.getByRole("button", { name: "Batalkan pembayaran" }).click();
  await expect(page.getByRole("status")).toContainText(`Pembayaran ${pelunasanNo} dibatalkan`, { timeout: 15_000 });
  await expectSummary(page, "DP", "Rp 300.000", "Rp 700.000");
  await expect(payments.nth(1)).toContainText("Dibatalkan");
  await expect(payments.nth(1)).toContainText("Salah nominal");
  await expect(payments.nth(1).getByRole("button", { name: /Batalkan pembayaran/ })).toHaveCount(0);

  // 10. The supplier can't be changed once a payment exists.
  await page.goto(`${purchaseUrl}/edit`);
  await page.locator("#purchase-supplier").selectOption({ label: otherSupplierName });
  await page.getByRole("button", { name: "Simpan", exact: true }).click();
  await expect(page.getByText("Pemasok tidak bisa diganti karena sudah ada pembayaran.")).toBeVisible({ timeout: 15_000 });

  // 11. The supplier's notas, 0-10, each with a description; the last one may be voided (Q-15).
  await page.goto(purchaseUrl);
  await expect(page.getByRole("heading", { name: "Nota pemasok (0)" })).toBeVisible();
  await expect(page.getByText("Belum ada nota. Nota tidak wajib.")).toBeVisible();
  await page.getByRole("button", { name: "Tambah lampiran" }).click();
  const notaDialog = page.getByRole("dialog", { name: "Tambah lampiran" });
  await addAttachmentFiles(notaDialog, [{ name: `nota-${marker}.jpg`, mimeType: "image/jpeg", buffer: await receiptPhoto(7), description: "ab" }]);
  await notaDialog.getByRole("button", { name: "Simpan lampiran" }).click();
  await expect(notaDialog.getByText("Keterangan lampiran 3 sampai 200 karakter.")).toBeVisible();
  await notaDialog.getByLabel("Keterangan lampiran 1").fill("Nota pemasok asli");
  await notaDialog.getByRole("button", { name: "Simpan lampiran" }).click();
  await expect(notaDialog).toBeHidden({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Nota pemasok (1)" })).toBeVisible();
  const nota = page.getByTestId("attachment");
  await expect(nota).toContainText("1. Nota pemasok asli");
  await expect(nota).toContainText(`nota-${marker}.jpg`);
  await describeOnDetail(page, 1, "Nota pemasok, sudah dicek");
  await expect(page.getByText(LAST_ATTACHMENT_REFUSED)).toHaveCount(0);
  await voidOnDetail(page, 1, "Nota milik pesanan lain");
  await expect(page.getByRole("heading", { name: "Nota pemasok (0)" })).toBeVisible();
  await expect(page.getByText("Belum ada nota. Nota tidak wajib.")).toBeVisible();
  await expect(page.getByTestId("voided-attachments").locator("summary")).toHaveText("Riwayat lampiran (1)");
  await expectNoHorizontalScroll(page);

  // 12. Staff without finance.view_profit: the badge only, never an amount, a proof, or a button.
  await page.context().clearCookies();
  await loginAs(page, E2E_PAYMENTS_NO_FINANCE_EMAIL);
  await page.goto(purchaseUrl);
  await expect(page.getByTestId("payment-status-badge")).toHaveText("DP");
  await expect(page.getByTestId("payment-summary")).toHaveCount(0);
  await expect(page.getByText("Riwayat pembayaran")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Catat pembayaran" })).toHaveCount(0);
  await expect(page.getByText("Nota pemasok")).toHaveCount(0);
  await page.goto(paymentPath);
  await expect(page.getByRole("heading", { name: "Akses ditolak" })).toBeVisible();
  await page.goto(purchaseUrl);
  await expect(page.getByText("Rp 300.000")).toHaveCount(0);
  expect((await page.request.get(proofSrc!)).status()).toBe(403);

  await page.goto(`/purchases?q=${encodeURIComponent(supplierName)}`);
  const row = page.locator(layout.listRow).filter({ hasText: supplierName });
  await expect(row).toBeVisible();
  await expect(row.getByTestId("payment-status-badge")).toHaveText("DP");
  await expect(row).not.toContainText("Rp");
  await expect(page.getByRole("columnheader", { name: "Sisa" })).toHaveCount(0);
  await expectListRow(page, layout, supplierName, "DP", true);
}

test.describe("Pembelian: pembayaran ke pemasok", () => {
  for (const layout of [MOBILE, DESKTOP]) {
    test(`DP then pelunasan, refusals, void, supplier lock, nota, no-finance view at ${layout.label === "mobile" ? "390px" : "1280px"}`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize(layout === MOBILE ? { width: 390, height: 844 } : { width: 1280, height: 800 });
      await loginAs(page, E2E_SUPPLIER_PAYMENTS_EMAIL);
      await runPaymentFlow(page, layout);
    });
  }
});

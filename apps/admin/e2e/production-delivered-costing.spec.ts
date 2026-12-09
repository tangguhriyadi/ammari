import { expect, test, type Page } from "@playwright/test";
import { loginAs } from "./helpers/login";
import { openCreated } from "./helpers/open-created";
import { addVariants, createProductDraft } from "./helpers/product";
import { postBatch } from "./helpers/production";
import { createSupplier, purchaseAndReceiveAll } from "./helpers/purchase";
import { E2E_DELIVERED_COSTING_EMAIL } from "./global-setup";

// D30 (docs/plans/suppliers-goods-receipt.md §4.4, accounting-decisions.md Keputusan 30): the tailor
// delivers more of one size and fewer of another than planned. The receipt shows that as info (never
// an error), the batch page shows planned vs delivered and the fee owed on delivered pcs, "Tutup
// batch" previews the final HPP and the adjustment before confirming, and "Batalkan penutupan"
// reverses it. Runs at 390px and 1280px.
//
// M 4 + L 2 planned. 6 yards at Rp100.000, jahit Rp40.000/pcs: provisional HPP Rp140.000. M brings
// 4 good + 1 defective (5, one more than planned), L nothing: 5 pcs delivered, so the final HPP is
// (600.000 + 5 × 40.000) / 5 = Rp160.000, and the 4 M in stock + 1 defect are revalued by +20.000 each.

async function runFlow(page: Page, label: string): Promise<void> {
  const marker = `${label}-${Date.now()}`;
  const fabricName = `E2E Bahan Datang ${marker}`;
  const productName = `E2E Cyra Datang ${marker}`;
  const tailor = `E2E Penjahit Datang ${marker}`;
  const sewing = `E2E Jahit Datang ${marker}`;

  await page.goto("/fabrics/new");
  await page.getByLabel("Nama bahan").fill(fabricName);
  await page.getByLabel("Nama warna").fill("Hitam");
  await page.getByRole("button", { name: "Simpan" }).click();
  await expect(page).toHaveURL(/\/fabrics\/[0-9a-f-]+$/);
  await createProductDraft(page, { name: productName, fabricName, active: false });
  await addVariants(page, /Hitam/, ["M", "L"]);
  await purchaseAndReceiveAll(page, [{ type: "Kain", itemName: fabricName, qty: "6", amount: "600.000" }]);
  await createSupplier(page, tailor);
  await page.goto("/production/cost-components/new");
  await page.locator("#component-name").fill(sewing);
  await page.locator("#component-price").fill("40.000");
  await page.locator("#component-supplier").selectOption({ label: tailor });
  await page.getByRole("button", { name: "Simpan" }).click();
  await expect(page).toHaveURL(/\/production\/cost-components$/);

  await page.goto("/production/new");
  await page.locator("#batch-fabric").selectOption({ label: fabricName });
  await page.locator("#batch-fabric-yards").fill("6");
  await page.getByLabel("M", { exact: true }).fill("4");
  await page.getByLabel("L", { exact: true }).fill("2");
  await page.getByRole("button", { name: "+ Tambah biaya" }).click();
  await page.locator("#extra-cost-component-0").selectOption({ label: sewing });
  await page.getByRole("button", { name: "Simpan draf" }).click();
  await openCreated(page, "/production");
  await postBatch(page);
  const batchUrl = page.url();

  // Receive: M 4 good + 1 defective (one more than planned), L nothing yet. Info, never an error.
  await page.getByRole("link", { name: "Terima hasil" }).click();
  await expect(page).toHaveURL(/\/receive$/);
  const lineM = page.getByTestId("receive-line").filter({ hasText: `${productName} · Hitam · M` });
  const lineL = page.getByTestId("receive-line").filter({ hasText: `${productName} · Hitam · L` });
  await lineM.getByLabel(`${productName} · Hitam · M`).fill("4");
  await lineM.getByLabel("Ditolak (cacat)").fill("1");
  await expect(lineM.getByTestId("receive-plan-info")).toHaveText("Setelah penerimaan ini: lebih 1 pcs dari rencana.");
  await lineL.getByLabel(`${productName} · Hitam · L`).fill("0");
  await expect(lineL.getByTestId("receive-plan-info")).toHaveText("Setelah penerimaan ini: kurang 2 pcs.");
  await expect(page.getByText(/melebihi/)).toHaveCount(0);
  await page.getByRole("button", { name: "Simpan penerimaan" }).click();
  await expect(page).toHaveURL(batchUrl, { timeout: 15_000 });

  // Planned vs delivered per SKU: one product panel (open, single product), sizes M and L as columns.
  const output = page.getByRole("region", { name: "Hasil produksi" });
  const planInfo = output.getByTestId("output-plan-info");
  await expect(planInfo.filter({ hasText: /^M:/ })).toHaveText("M: lebih 1 pcs dari rencana");
  await expect(planInfo.filter({ hasText: /^L:/ })).toHaveText("L: kurang 2 pcs");
  await expect(output.locator('[data-testid="output-cell"][data-metric="Datang"][data-size="M"]')).toHaveText("5");
  await expect(output.locator('[data-testid="output-cell"][data-metric="Datang"][data-size="L"]')).toHaveText("0");
  // Still open for the rest: the receive link stays.
  await expect(page.getByRole("link", { name: "Terima hasil" })).toBeVisible();

  // Costs: the posted HPP is provisional; the tailor is owed 5 delivered pcs × 40.000.
  await expect(page.getByText("HPP sementara/pcs")).toBeVisible();
  await expect(page.getByTestId("batch-fee-owed")).toContainText("5 pcs datang × Rp 40.000");
  await expect(page.getByTestId("batch-fee-owed")).toContainText("Rp 200.000");

  // Close: the dialog shows the final HPP and the adjustment before confirming; the note is optional.
  await page.getByRole("button", { name: "Tutup batch" }).click();
  const dialog = page.getByRole("dialog", { name: "Tutup batch ini?" });
  const preview = dialog.getByTestId("close-preview");
  await expect(preview).toContainText("5 pcs datang");
  await expect(preview.getByTestId("close-preview-hpp")).toContainText("Rp 160.000/pcs");
  await expect(preview.getByTestId("close-preview-hpp")).toContainText("sementara Rp 140.000/pcs");
  await expect(preview).toContainText("Stok barang jadi+Rp 80.000");
  await expect(preview).toContainText("Stok barang cacat+Rp 20.000");
  await dialog.getByRole("button", { name: "Tutup batch" }).click();
  await expect(page.getByRole("status")).toContainText("HPP akhir ditetapkan");
  await expect(output.getByText("Ditutup", { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId("batch-final-hpp")).toContainText("Rp 160.000/pcs");
  await expect(page.getByRole("link", { name: "Terima hasil" })).toHaveCount(0);
  await expect(page.getByText("Nilai belum terserap", { exact: true })).toHaveCount(0);

  // Reopen: the adjustment is reversed and the batch takes receipts again.
  await page.getByRole("button", { name: "Batalkan penutupan" }).click();
  const reopen = page.getByRole("dialog", { name: "Batalkan penutupan batch?" });
  await reopen.getByLabel("Alasan").fill("L masih dijahit");
  await reopen.getByRole("button", { name: "Batalkan penutupan" }).click();
  await expect(page.getByRole("status")).toContainText("Penutupan batch dibatalkan");
  await expect(output.getByText("Diterima sebagian", { exact: true })).toBeVisible();
  await expect(page.getByTestId("batch-final-hpp")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Terima hasil" })).toBeVisible();

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test.describe("Produksi: HPP dari jumlah yang datang (D30)", () => {
  for (const viewport of [
    { label: "mobile", width: 390, height: 844 },
    { label: "desktop", width: 1280, height: 800 },
  ]) {
    test(`terima lebih dan kurang dari rencana, tutup batch dengan HPP akhir, lalu buka kembali at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(300_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await loginAs(page, E2E_DELIVERED_COSTING_EMAIL);
      await runFlow(page, viewport.label);
    });
  }
});

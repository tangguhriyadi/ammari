import { expect, test, type Page } from "@playwright/test";
import { generateSku } from "@ammari/db/catalog";
import { loginAs } from "./helpers/login";
import { openCreated } from "./helpers/open-created";
import { purchaseAndReceiveAll } from "./helpers/purchase";
import { postBatch } from "./helpers/production";
import { addVariants, createProductDraft } from "./helpers/product";
import { E2E_DEFECT_SALE_EMAIL } from "./global-setup";

// D31 (accounting-decisions.md Keputusan 31): defective finished goods are sold only by staff, through a
// manual order. "Jual sebagai barang cacat" on a /stock/defects row opens a new manual order with a
// "Stok cacat" line for that SKU; staff type the price and the condition note and record the payment; the
// order page shows the line as sold as is, with no "Retur". /stock/defects renders two layouts (CardList
// for phones, TableContainer for desktop), so the flow runs at 390px AND at 1280px (CLAUDE.md).

const LAYOUTS = [
  { label: "mobile", width: 390, height: 844, rowTag: "li", hiddenRowTag: "tr" },
  { label: "desktop", width: 1280, height: 800, rowTag: "tr", hiddenRowTag: "li" },
] as const;

async function createFabric(page: Page, name: string): Promise<void> {
  await page.goto("/fabrics/new");
  await page.getByLabel("Nama bahan").fill(name);
  await page.getByLabel("Nama warna").fill("Sage");
  await page.getByRole("button", { name: "Simpan" }).click();
  await expect(page).toHaveURL(/\/fabrics\/[0-9a-f-]+$/);
}

test("Jual sebagai barang cacat → manual order → payment, at 390px and 1280px", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await loginAs(page, E2E_DEFECT_SALE_EMAIL);
  const unique = Date.now();

  // A batch of 4 pcs received as 1 good + 3 defective.
  const fabricName = `E2E Bahan Jual Cacat ${unique}`;
  await createFabric(page, fabricName);
  const productName = `Gamis Jual Cacat E2E ${unique}`;
  const { code } = await createProductDraft(page, { name: productName, fabricName, active: false });
  await addVariants(page, /Sage/, ["M"]);
  const sku = generateSku({ code, closure: "front_zip", color: "Sage", size: "M" });
  await expect(page.locator(`:text-is("${sku}"):visible`)).toBeVisible();
  await purchaseAndReceiveAll(page, [{ type: "Kain", itemName: fabricName, qty: "2", amount: "200.000" }]);
  await page.goto("/production/new");
  await page.locator("#batch-fabric").selectOption({ label: fabricName });
  await page.locator("#batch-fabric-yards").fill("2");
  await page.getByLabel("M", { exact: true }).fill("4");
  await page.getByRole("button", { name: "Simpan draf" }).click();
  await openCreated(page, "/production");
  await postBatch(page);
  const batchUrl = page.url();
  const variantLabel = `${productName} · Sage · M`;
  await page.getByRole("link", { name: "Terima hasil" }).click();
  const line = page.getByTestId("receive-line").filter({ hasText: variantLabel });
  await line.getByLabel(variantLabel).fill("1");
  await line.getByLabel("Ditolak (cacat)").fill("3");
  await page.getByRole("button", { name: "Simpan penerimaan" }).click();
  await expect(page).toHaveURL(batchUrl, { timeout: 15_000 });

  // Lelang is no longer offered for a new release.
  await page.getByRole("button", { name: new RegExp(`^Pelepasan barang cacat: ${productName}`) }).click();
  await expect(page.getByRole("radio", { name: /Hibah/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: /Lelang/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  let held = 3;
  for (const layout of LAYOUTS) {
    await page.setViewportSize({ width: layout.width, height: layout.height });
    await page.goto("/stock/defects");
    const row = page.locator(layout.rowTag).filter({ hasText: sku });
    await expect(row).toBeVisible();
    await expect(row).toContainText(`${held} pcs`);
    await expect(page.locator(layout.hiddenRowTag).filter({ hasText: sku }).first()).toBeHidden();
    await row.getByRole("link", { name: /^Jual sebagai barang cacat/ }).click();
    await expect(page).toHaveURL(new RegExp(`/orders/new\\?defectSku=${sku}$`));

    // The form starts with a "Stok cacat" line for the SKU: price and condition note are typed by staff.
    const defectLine = page.getByTestId("defect-line");
    await expect(defectLine).toHaveCount(1);
    await expect(defectLine.getByLabel("SKU")).toHaveValue(sku);
    await expect(defectLine.getByLabel("Harga satuan")).toHaveValue("");
    await expect(defectLine.getByText(`Stok cacat: ${held} pcs`)).toBeVisible();
    await page.locator("#order-channel").selectOption({ label: "Offline" });
    await page.locator("#order-payment-method").selectOption("cash");
    await page.getByRole("button", { name: "Simpan pesanan" }).click();
    await expect(page.locator("p[role=alert]")).toContainText("Harga satuan barang cacat 1 wajib diisi.");
    await defectLine.getByLabel("Harga satuan").fill("120.000");
    await page.getByRole("button", { name: "Simpan pesanan" }).click();
    await expect(page.locator("p[role=alert]")).toContainText("Catatan kondisi wajib diisi");
    await defectLine.getByLabel("Catatan kondisi").fill(`jahitan lengan lepas (${layout.label})`);
    await page.getByRole("button", { name: "Simpan pesanan" }).click();
    await openCreated(page, "/orders");

    // The order page: the defect line with its condition, sold as is, no Retur; the payment recorded.
    const item = page.getByTestId("order-item-defect-note");
    await expect(item).toContainText(`Kondisi: jahitan lengan lepas (${layout.label})`);
    await expect(item).toContainText("Dijual apa adanya — tidak bisa ditukar atau dikembalikan");
    await expect(page.getByText("Stok cacat", { exact: true })).toBeVisible();
    await expect(page.getByTestId("order-item-unit-price")).toHaveText("Rp 120.000");
    await expect(page.getByTestId("manual-payment-method")).toHaveText("Tunai");
    await page.getByRole("button", { name: "Dikirim" }).click();
    await expect(page.getByRole("button", { name: "Selesai" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Retur" })).toHaveCount(0);
    held -= 1;
  }

  // The batch's defect history lists both sales with their order numbers.
  await page.goto(batchUrl);
  await expect(page.getByTestId("defect-row-order")).toHaveCount(2);
  await expect(page.getByTestId("defect-row-order").first()).toContainText(/Terjual lewat pesanan ORD-\d{6}-\d{4}/);
});

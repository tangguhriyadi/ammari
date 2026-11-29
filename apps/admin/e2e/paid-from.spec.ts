import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import sharp from "sharp";
import { loginAs } from "./helpers/login";
import { choosePaidFrom } from "./helpers/paid-from";
import { createPurchase, createSupplier } from "./helpers/purchase";
import {
  E2E_PAID_FROM,
  E2E_PAID_FROM_CLOSED_EXPENSE_NO,
  E2E_PAID_FROM_CLOSED_PAYOUT_LAST4,
  E2E_PAID_FROM_EMAILS,
} from "./global-setup";

// "Dibayar dari" (docs/plans/books-from-october.md §7.1, session S3), the whole flow at 390px
// (CardList) and 1280px (TableContainer), CLAUDE.md: every list touched asserts its own layout's
// rows and that the other layout's are hidden.

const LAYOUTS = [
  { name: "390", width: 390, height: 844, desktop: false },
  { name: "1280", width: 1280, height: 800, desktop: true },
] as const;
type Layout = (typeof LAYOUTS)[number];

const OWNER_LABEL = "Dana pribadi pemilik (setoran modal)";
const BANK_HINT = "Rekening Bank Ammari baru dibuka 9 Oktober 2026.";
const WARNING = "Metode dan sumber dana jarang dipakai bersama. Periksa lagi.";

function testIds(layout: Layout, kind: "expense" | "payment" | "legacy") {
  const shown = layout.desktop ? `${kind}-row` : `${kind}-card`;
  const hidden = layout.desktop ? `${kind}-card` : `${kind}-row`;
  return { shown, hidden };
}

async function photo(): Promise<Buffer> {
  return sharp({ create: { width: 600, height: 800, channels: 3, background: { r: 190, g: 180, b: 170 } } }).jpeg().toBuffer();
}

async function expectNoHorizontalScroll(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}

/** 8 Oct 2026: Bank Ammari is disabled, with the reason, and a Bank choice made before the date
 * change no longer counts. Leaves the date as it was. */
async function expectBankRefusedBeforeOpening(dialog: Locator) {
  const date = dialog.getByLabel("Tanggal bayar");
  const today = await date.inputValue();
  const bank = dialog.getByRole("radio", { name: "Bank Ammari", exact: true });
  await bank.check();
  await date.fill("2026-10-08");
  await expect(bank).toBeDisabled();
  await expect(bank).not.toBeChecked();
  await expect(dialog.getByText(BANK_HINT)).toBeVisible();
  await expect(dialog.getByText("Pembelian dan biaya Oktober dan November biasanya dibayar dari dana pribadi pemilik.")).toBeVisible();
  await date.fill("2026-10-09");
  await expect(bank).toBeEnabled();
  await date.fill(today);
}

/** "Ubah" on one record: pick another source and save. */
async function changePaidFrom(page: Page, scope: Locator, documentNo: string, source: string, verb: "Ubah" | "Pilih" = "Ubah") {
  await scope.getByRole("button", { name: `${verb} Dibayar dari ${documentNo}` }).click();
  const dialog = page.getByRole("dialog", { name: `Dibayar dari ${documentNo}` });
  await dialog.getByRole("radio", { name: source, exact: true }).check();
  await dialog.getByRole("button", { name: "Simpan" }).click();
  await expect(page.getByRole("status")).toContainText(`Dibayar dari ${documentNo} tersimpan.`, { timeout: 15_000 });
  await expect(dialog).toBeHidden();
}

for (const layout of LAYOUTS) {
  test.describe(`Dibayar dari at ${layout.name}px`, () => {
    test.use({ viewport: { width: layout.width, height: layout.height } });

    test.beforeEach(async ({ page }) => {
      await loginAs(page, E2E_PAID_FROM_EMAILS[layout.name]);
    });

    test("expenses: required, each source, Bank refused on 8 Oct, list, filter, Ubah, closed month", async ({ page }) => {
      test.setTimeout(180_000);
      const ids = testIds(layout, "expense");
      const rows = page.getByTestId(ids.shown);
      const marker = `E2E-dari-${layout.name}-${Date.now()}`;
      await page.goto(`/expenses?q=${marker}`);

      const cases = [
        { source: "Bank Ammari", method: "transfer", shown: "Bank Ammari", amount: "11.000" },
        // Kas with Transfer is unusual: it warns and still saves (Q-10).
        { source: "Kas", method: "transfer", shown: "Kas", amount: "12.000" },
        { source: OWNER_LABEL, method: "cash", shown: "Dana pribadi pemilik", amount: "13.000" },
      ];
      for (const [index, entry] of cases.entries()) {
        await page.getByRole("button", { name: "Catat biaya" }).click();
        const dialog = page.getByRole("dialog", { name: "Catat biaya" });
        await dialog.getByLabel("Kategori").selectOption("packaging");
        await dialog.getByLabel("Jumlah").fill(entry.amount);
        await dialog.getByLabel("Metode").selectOption(entry.method);
        await dialog.getByLabel("Catatan").fill(`${marker} ${index}`);
        await dialog.locator('input[type="file"]').setInputFiles({ name: `bukti-${index}.jpg`, mimeType: "image/jpeg", buffer: await photo() });
        await expect(dialog.getByTestId("private-file-selected")).toContainText(`bukti-${index}.jpg`);
        if (index === 0) {
          // No preselection, and saving without a choice is refused.
          await expect(dialog.getByRole("radio", { checked: true })).toHaveCount(0);
          await dialog.getByRole("button", { name: "Simpan biaya" }).click();
          await expect(dialog.getByText("Pilih sumber dana di Dibayar dari.")).toBeVisible();
          await expectBankRefusedBeforeOpening(dialog);
        }
        await choosePaidFrom(dialog, entry.source as "Kas");
        if (entry.source === "Kas") await expect(dialog.getByTestId("paid-from-warning")).toHaveText(WARNING);
        else await expect(dialog.getByTestId("paid-from-warning")).toHaveCount(0);
        await dialog.getByRole("button", { name: "Simpan biaya" }).click();
        await expect(dialog).toBeHidden({ timeout: 15_000 });
        await expect(rows).toHaveCount(index + 1);
      }

      for (const [index, entry] of cases.entries()) {
        await expect(rows.filter({ hasText: `${marker} ${index}` }).getByTestId("paid-from")).toContainText(entry.shown);
      }
      await expect(page.getByTestId(ids.hidden).first()).toBeHidden();
      if (layout.desktop) await expect(page.getByRole("columnheader", { name: "Dibayar dari" })).toBeVisible();
      else await expect(rows.first().getByTestId("paid-from")).toContainText("Dibayar dari:");
      await expectNoHorizontalScroll(page);

      // The filter.
      await page.getByLabel("Dibayar dari", { exact: true }).selectOption("cash");
      await page.getByRole("button", { name: "Terapkan" }).click();
      await expect(page).toHaveURL(/paidFrom=cash/);
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText(`${marker} 1`);

      // Ubah: Kas becomes Dana pribadi pemilik.
      await page.goto(`/expenses?q=${marker}`);
      const kasRow = rows.filter({ hasText: `${marker} 1` });
      const expenseNo = (await kasRow.textContent())?.match(/BYA-\d{6}-\d{3}/)?.[0];
      expect(expenseNo).toBeTruthy();
      await changePaidFrom(page, kasRow, expenseNo!, OWNER_LABEL);
      await expect(kasRow.getByTestId("paid-from")).toContainText("Dana pribadi pemilik");

      // A closed month: the backfilled default shows as unchecked and cannot be changed.
      await page.goto(`/expenses?month=2025-03&q=${E2E_PAID_FROM_CLOSED_EXPENSE_NO}&paidFrom=unreviewed`);
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText("Default, belum diperiksa");
      await expect(rows.first()).toContainText("Bulan sudah ditutup");
      await expect(rows.first().getByRole("button", { name: /Dibayar dari/ })).toHaveCount(0);

      // An ad paid from a marketplace balance has no "Dibayar dari"; another method does.
      await page.goto("/ads");
      await page.getByRole("button", { name: "Catat iklan" }).click();
      const adDialog = page.getByRole("dialog", { name: "Catat iklan" });
      await adDialog.getByLabel("Kategori").selectOption("ads_shopee");
      await expect(adDialog.getByLabel("Metode")).toHaveValue("platform_balance");
      await expect(adDialog.getByRole("radio")).toHaveCount(0);
      await adDialog.getByLabel("Metode").selectOption("transfer");
      await expect(adDialog.getByRole("radio")).toHaveCount(3);
    });

    test("PO payments: each source, Bank refused on 8 Oct, list, Ubah", async ({ page }) => {
      test.setTimeout(180_000);
      const ids = testIds(layout, "payment");
      const marker = `${layout.name}-${Date.now()}`;
      // Sorts after the other specs' "E2E ..." suppliers: /suppliers is paginated by name, and a spec
      // that looks for its own supplier on page 1 must not be pushed off it.
      const supplierName = `ZZ E2E Pemasok Dari ${marker}`;
      const fabricName = `E2E Katun Dari ${marker}`;
      await createSupplier(page, supplierName);
      await page.goto("/fabrics/new");
      await page.getByLabel("Nama bahan").fill(fabricName);
      await page.getByLabel("Nama warna").fill("Hitam");
      await page.getByRole("button", { name: "Simpan" }).click();
      await expect(page).toHaveURL(/\/fabrics\/[0-9a-f-]+$/);
      await createPurchase(page, supplierName, [{ type: "Kain", itemName: fabricName, qty: "10", amount: "900.000" }]);

      const rows = page.getByTestId(ids.shown);
      const sources = ["Bank Ammari", "Kas", OWNER_LABEL] as const;
      for (const [index, source] of sources.entries()) {
        await page.getByRole("button", { name: "Catat pembayaran" }).click();
        const dialog = page.getByRole("dialog", { name: "Catat pembayaran" });
        await dialog.getByLabel("Jumlah").fill("100.000");
        await dialog.locator('input[type="file"]').setInputFiles({ name: `bayar-${index}.jpg`, mimeType: "image/jpeg", buffer: await photo() });
        await expect(dialog.getByTestId("private-file-selected")).toContainText(`bayar-${index}.jpg`);
        if (index === 0) {
          await dialog.getByRole("button", { name: "Simpan pembayaran" }).click();
          await expect(dialog.getByText("Pilih sumber dana di Dibayar dari.")).toBeVisible();
          await expectBankRefusedBeforeOpening(dialog);
        }
        await choosePaidFrom(dialog, source);
        await dialog.getByRole("button", { name: "Simpan pembayaran" }).click();
        await expect(dialog).toBeHidden({ timeout: 15_000 });
        await expect(rows).toHaveCount(index + 1);
      }
      for (const [index, shown] of ["Bank Ammari", "Kas", "Dana pribadi pemilik"].entries()) {
        await expect(rows.nth(index).getByTestId("paid-from")).toContainText(shown);
      }
      await expect(page.getByTestId(ids.hidden).first()).toBeHidden();
      if (layout.desktop) await expect(page.getByRole("columnheader", { name: "Dibayar dari" })).toBeVisible();
      await expectNoHorizontalScroll(page);

      const paymentNo = (await rows.nth(0).textContent())?.match(/BYR-\d{6}-\d{3}/)?.[0];
      expect(paymentNo).toBeTruthy();
      await changePaidFrom(page, rows.nth(0), paymentNo!, "Kas");
      await expect(rows.nth(0).getByTestId("paid-from")).toContainText("Kas");
    });

    test("legacy purchase: list column or card line, detail with Bank disabled for 8 Oct, then changed", async ({ page }) => {
      const ids = testIds(layout, "legacy");
      const name = E2E_PAID_FROM[layout.name].legacyFabric;
      await page.goto(`/purchases/legacy?q=${encodeURIComponent(name)}`);
      const row = page.getByTestId(ids.shown);
      await expect(row).toHaveCount(1);
      await expect(row).toContainText("Dana pribadi pemilik");
      await expect(row).toContainText("Default, belum diperiksa");
      await expect(page.getByTestId(ids.hidden)).toBeHidden();
      await expectNoHorizontalScroll(page);

      await row.getByRole("link").first().click();
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      const value = page.getByTestId("paid-from");
      await value.getByRole("button", { name: `Ubah Dibayar dari ${name}` }).click();
      const dialog = page.getByRole("dialog", { name: `Dibayar dari ${name}` });
      await expect(dialog.getByRole("radio", { name: "Bank Ammari", exact: true })).toBeDisabled();
      await expect(dialog.getByText(BANK_HINT)).toBeVisible();
      await dialog.getByRole("button", { name: "Batal" }).click();
      // Closing returns focus to the button that opened the dialog.
      await expect(value.getByRole("button", { name: `Ubah Dibayar dari ${name}` })).toBeFocused();
      await changePaidFrom(page, value, name, "Kas");
      await expect(value).toContainText("Kas");
      await expect(value).not.toContainText("belum diperiksa");
    });

    test("manual order: Bank Ammari refused on 8 Oct, paid to the owner's personal account (prive)", async ({ page }) => {
      const orderNo = E2E_PAID_FROM[layout.name].orderNo;
      await page.goto(`/orders?q=${orderNo}`);
      await page.getByRole("link", { name: orderNo }).filter({ visible: true }).first().click();
      const section = page.getByTestId("manual-payment-section");
      await section.getByRole("button", { name: "Isi cara bayar" }).click();
      await section.getByLabel("Cara bayar").selectOption("transfer");
      await section.getByLabel("Tanggal bayar").fill("2026-10-08");
      const destination = section.getByLabel("Uang masuk ke");
      await expect(destination.locator('option[value="1-1201"]')).toBeDisabled();
      await expect(section.getByText(BANK_HINT)).toBeVisible();
      // Transfer had preselected Bank Ammari: saving it for 8 Oct is refused.
      await section.getByRole("button", { name: "Simpan cara bayar" }).click();
      await expect(section.getByRole("alert")).toContainText("Rekening Bank Ammari baru dibuka 9 Oktober 2026.");
      await destination.selectOption({ label: "Rekening pribadi pemilik (prive)" });
      await section.getByRole("button", { name: "Simpan cara bayar" }).click();
      await expect(section.getByTestId("manual-payment-account")).toHaveText("Rekening pribadi pemilik (prive)", { timeout: 15_000 });
    });

    test("TikTok payout to the owner's account: set and removed; a closed month has no button; mapping keys", async ({ page }) => {
      test.setTimeout(90_000);
      await page.goto("/settings/integrations/tiktok/finance");
      const section = page.getByTestId("tiktok-payouts");
      const rows = layout.desktop ? section.locator("table tbody tr").filter({ visible: true }) : section.locator("ul.md\\:hidden > li").filter({ visible: true });
      const row = rows.filter({ hasText: E2E_PAID_FROM[layout.name].payoutLast4 });
      await expect(row).toHaveCount(1);
      await row.getByRole("button", { name: /^Dicairkan ke rekening pribadi pemilik: pencairan/ }).click();
      let dialog = page.getByRole("dialog", { name: "Dicairkan ke rekening pribadi pemilik?" });
      await dialog.getByRole("button", { name: "Tandai ke rekening pribadi" }).click();
      await expect(dialog).toBeHidden({ timeout: 15_000 });
      const cancel = row.getByRole("button", { name: /^Batalkan tanda rekening pribadi/ });
      await expect(cancel).toBeVisible({ timeout: 15_000 });
      await expect(row.getByTestId("payout-destination")).toContainText("Dicairkan ke rekening pribadi pemilik");

      await cancel.click();
      dialog = page.getByRole("dialog", { name: "Batalkan tanda rekening pribadi?" });
      await dialog.getByRole("button", { name: "Batalkan tanda" }).click();
      await expect(dialog).toBeHidden({ timeout: 15_000 });
      await expect(row.getByRole("button", { name: /^Dicairkan ke rekening pribadi pemilik: pencairan/ })).toBeVisible({ timeout: 15_000 });

      const closed = rows.filter({ hasText: E2E_PAID_FROM_CLOSED_PAYOUT_LAST4 });
      await expect(closed).toContainText("Bulan sudah ditutup");
      await expect(closed.getByRole("button")).toHaveCount(0);
      await expectNoHorizontalScroll(page);

      // The four mapping keys of migration 0067 are in the mapping editor, with only allowed targets.
      await page.goto("/accounting/mappings");
      const funding = page.getByRole("region", { name: "Dibayar dari dan prive" });
      await expect(funding.getByTestId("mapping-row")).toHaveCount(4);
      const options = (key: string) => funding.locator(`[data-mapping-key="${key}"] option`);
      await expect(options("paid_from.bank").filter({ hasText: "3-1001" })).toHaveCount(0);
      await expect(options("paid_from.owner_personal").filter({ hasText: "3-1001" })).toHaveCount(1);
      await expect(options("received_into.owner_personal").filter({ hasText: "1-1201" })).toHaveCount(0);
      await expectNoHorizontalScroll(page);
    });
  });
}

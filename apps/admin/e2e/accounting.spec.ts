import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { loginAs } from "./helpers/login";
import {
  E2E_ACCOUNTING_BATCH_NO,
  E2E_ACCOUNTING_CS_EMAIL,
  E2E_ACCOUNTING_EMAIL,
  E2E_ACCOUNTING_EXPENSE_NO,
  E2E_ACCOUNTING_ORDER_NO,
  E2E_ACCOUNTING_PAYMENT_NO,
  E2E_ACCOUNTING_PURCHASE_NO,
  E2E_ACCOUNTING_SUPPLIER,
  E2E_ACCOUNTING_VIEW_ONLY_EMAIL,
} from "./global-setup";
import { pickAccount } from "./helpers/combobox";

// docs/plans/accounting.md Session 2: Jurnal umum and Buku besar. The owner runs "Posting sekarang"
// over the seeded December 2026 Gaji expense and supplier payment (global-setup.ts), then reads
// both pages at 390px AND 1280px (CLAUDE.md's rule): each page renders a CardList on phones and a
// table on tablet/desktop, so every assertion goes through THIS viewport's rows and also checks the
// other layout's rows are hidden, not missing. The second "Posting sekarang" proves the run is
// idempotent from the UI: nothing new, nothing reversed.

interface Layout {
  label: string;
  journalRow: string;
  hiddenJournalRow: string;
  ledgerRow: string;
  hiddenLedgerRow: string;
  viewport: { width: number; height: number };
}

const MOBILE: Layout = {
  label: "mobile",
  journalRow: '[data-testid="journal-entry-card"]',
  hiddenJournalRow: '[data-testid="journal-entry-row"]',
  ledgerRow: '[data-testid="ledger-line-card"]',
  hiddenLedgerRow: '[data-testid="ledger-line-row"]',
  viewport: { width: 390, height: 844 },
};
const DESKTOP: Layout = {
  label: "desktop",
  journalRow: '[data-testid="journal-entry-row"]',
  hiddenJournalRow: '[data-testid="journal-entry-card"]',
  ledgerRow: '[data-testid="ledger-line-row"]',
  hiddenLedgerRow: '[data-testid="ledger-line-card"]',
  viewport: { width: 1280, height: 800 },
};

const DECEMBER = "from=2026-12-01&to=2026-12-31";

/** Clicks "Posting sekarang" and waits for its toast. The toast region (role="status") can still
 * hold an earlier toast, so callers match the text they expect inside it. */
async function runPosting(page: Page): Promise<void> {
  const toasts = page.getByRole("status").filter({ hasText: "Posting selesai" });
  const before = await page.getByRole("status").getByText("Posting selesai").count();
  await page.getByRole("button", { name: "Posting sekarang" }).click();
  await expect(toasts.getByText("Posting selesai")).toHaveCount(before + 1, { timeout: 15_000 });
}

/** The seeded expense and payment are found through the page's own filters, never by list position:
 * the journal lists newest first, a page at a time, and every row the database clock stamps (sales,
 * stock, audit-dated postings) lands on the day the suite runs, which can push a seeded row off
 * page 1 when that day is one of theirs. */
async function checkJournal(page: Page, layout: Layout): Promise<void> {
  // The expense on its own day (3 Dec), expenses only.
  await page.goto("/accounting/journal?from=2026-12-03&to=2026-12-03&source=business_expense");
  await expect(page.getByRole("heading", { name: "Jurnal Umum" })).toBeVisible();
  // Session 12: the last run is named in the description (the e2e stack has no cron, so the manual
  // run is the last one) and the page warns that the automatic posting has not run, at this width.
  await expect(page.getByText(/Posting terakhir .* WIB \(manual\)\./)).toBeVisible();
  const cronWarning = page.getByTestId("posting-status-warning");
  await expect(cronWarning).toBeVisible();
  await expect(cronWarning).toContainText("Posting otomatis belum");

  const expense = page.locator(layout.journalRow).filter({ hasText: E2E_ACCOUNTING_EXPENSE_NO });
  await expect(expense).toHaveCount(1);
  await expect(expense).toBeVisible();
  await expect(expense).toContainText(`Biaya ${E2E_ACCOUNTING_EXPENSE_NO}: Gaji`);
  await expect(expense).toContainText("6-2101 Gaji");
  await expect(expense).toContainText("1-1201 Bank Ammari");
  await expect(expense).toContainText("Rp 1.234.000");
  await expect(expense).toContainText("3 Des 2026");
  await expect(expense).toContainText("Otomatis");
  // Present in the DOM (the other layout exists) but hidden at this width.
  const hiddenExpense = page.locator(layout.hiddenJournalRow).filter({ hasText: E2E_ACCOUNTING_EXPENSE_NO });
  await expect(hiddenExpense).toHaveCount(1);
  await expect(hiddenExpense).toBeHidden();

  // The whole of December, then the filter form's Sumber keeps only supplier payments.
  await page.goto(`/accounting/journal?${DECEMBER}`);
  const form = page.getByRole("form", { name: "Filter jurnal" });
  await form.getByLabel("Sumber").selectOption("supplier_payment");
  await form.getByRole("button", { name: "Terapkan" }).click();
  await expect(page).toHaveURL(/source=supplier_payment/);
  await expect(page.locator(layout.journalRow).filter({ hasText: E2E_ACCOUNTING_EXPENSE_NO })).toHaveCount(0);

  const payment = page.locator(layout.journalRow).filter({ hasText: E2E_ACCOUNTING_PAYMENT_NO });
  await expect(payment).toHaveCount(1);
  await expect(payment).toBeVisible();
  await expect(payment).toContainText(`Pembayaran pembelian ${E2E_ACCOUNTING_PURCHASE_NO} ke ${E2E_ACCOUNTING_SUPPLIER}`);
  // Session 7 chain: nothing of the purchase has arrived yet, so the payment is a DP (D-13).
  await expect(payment).toContainText("1-1601 Uang muka pembelian");
  await expect(payment).toContainText("1-1101 Kas tunai");
  await expect(payment).toContainText("Rp 500.000");
  // The source document links to its purchase.
  await expect(payment.getByRole("link", { name: E2E_ACCOUNTING_PAYMENT_NO })).toHaveAttribute("href", /^\/purchases\//);
}

/** Rekonsiliasi (Sessions 7, 8 and 9): five inventory accounts and the seeded batch's WIP reconcile;
 * the seeded manual order is listed under Penjualan (1-1505, 2-1201) and the typed Biteship balance
 * shows in check 3b;
 * the seeded DP reconciles (app: lebih bayar 500.000 on a purchase with
 * no lines; ledger: an advance of 500.000), on this viewport's rows, the other layout hidden. */
async function checkReconciliation(page: Page, layout: Layout): Promise<void> {
  await page.goto("/accounting/reconciliation?date=2026-12-31");
  await expect(page.getByRole("heading", { name: "Rekonsiliasi", exact: true })).toBeVisible();
  await expect(page.getByTestId("reconciliation-books-note")).toContainText("Dihitung sejak 1 Okt 2026, awal pembukuan");
  const materials = page.getByTestId("reconciliation-inventory");
  await expect(materials).toHaveCount(5);
  for (const code of ["1-1501", "1-1502", "1-1503", "1-1504", "1-1506"]) await expect(materials.filter({ hasText: code })).toBeVisible();

  // Session 8: the seeded batch is in process (fabric 200.000 + jahit 300.000), and R1 carries it.
  const shownWip = layout.label === "mobile" ? "reconciliation-wip-card" : "reconciliation-wip-row";
  const hiddenWip = layout.label === "mobile" ? "reconciliation-wip-row" : "reconciliation-wip-card";
  const wip = page.getByTestId(shownWip).filter({ hasText: E2E_ACCOUNTING_BATCH_NO });
  await expect(wip).toHaveCount(1);
  await expect(wip).toBeVisible();
  await expect(wip).toContainText("Rp 500.000");
  // App side and journals agree: the difference is exactly zero.
  await expect(wip).toContainText("Rp 0");
  await expect(wip).not.toContainText("dari sebelum pembukuan");
  await expect(wip.getByText("Cocok", { exact: true })).toBeVisible();
  await expect(wip.getByRole("link", { name: E2E_ACCOUNTING_BATCH_NO })).toHaveAttribute("href", /^\/production\//);
  const otherWip = page.getByTestId(hiddenWip).filter({ hasText: E2E_ACCOUNTING_BATCH_NO });
  await expect(otherWip).toHaveCount(1);
  await expect(otherWip).toBeHidden();

  const shown = layout.label === "mobile" ? "reconciliation-payable-card" : "reconciliation-payable-row";
  const hidden = layout.label === "mobile" ? "reconciliation-payable-row" : "reconciliation-payable-card";
  const row = page.getByTestId(shown).filter({ hasText: E2E_ACCOUNTING_PURCHASE_NO });
  await expect(row).toHaveCount(1);
  await expect(row).toBeVisible();
  await expect(row).toContainText(E2E_ACCOUNTING_SUPPLIER);
  await expect(row).toContainText("-Rp 500.000");
  await expect(row).toContainText("uang muka Rp 500.000");
  // Exactly "Cocok" (status ok), not "Cocok, ada selisih yang dijelaskan" nor "Tidak cocok".
  await expect(row.getByText("Cocok", { exact: true })).toBeVisible();
  await expect(row.getByRole("link", { name: E2E_ACCOUNTING_PURCHASE_NO })).toHaveAttribute("href", /^\/purchases\//);
  const other = page.getByTestId(hidden).filter({ hasText: E2E_ACCOUNTING_PURCHASE_NO });
  await expect(other).toHaveCount(1);
  await expect(other).toBeHidden();

  // Session 9: the seeded WhatsApp order, paid and packed on 6 Dec, not shipped. S1 keeps its HPP in
  // 1-1505 and S6 its money in 2-1201; each check lists it per order, records and journals equal.
  const shownSale = layout.label === "mobile" ? "reconciliation-sales-card" : "reconciliation-sales-row";
  const hiddenSale = layout.label === "mobile" ? "reconciliation-sales-row" : "reconciliation-sales-card";
  for (const [kind, amount] of [
    ["sold_not_shipped", "Rp 100.000"],
    ["deposit", "Rp 285.000"],
  ] as const) {
    const section = page.getByTestId(`reconciliation-sales-${kind}`);
    const saleRow = section.getByTestId(shownSale).filter({ hasText: E2E_ACCOUNTING_ORDER_NO });
    await expect(saleRow).toHaveCount(1);
    await expect(saleRow).toBeVisible();
    await expect(saleRow).toContainText(amount);
    await expect(saleRow.getByText("Cocok", { exact: true })).toBeVisible();
    await expect(saleRow.getByRole("link", { name: E2E_ACCOUNTING_ORDER_NO })).toHaveAttribute("href", /^\/orders\//);
    const otherSale = section.getByTestId(hiddenSale).filter({ hasText: E2E_ACCOUNTING_ORDER_NO });
    await expect(otherSale).toHaveCount(1);
    await expect(otherSale).toBeHidden();
  }
  // Not shipped and no courier booked: nothing on the buyer's titipan for it.
  await expect(page.getByTestId("reconciliation-sales-buyer_shipping").getByText(E2E_ACCOUNTING_ORDER_NO)).toHaveCount(0);

  // Check 3b: the dashboard balance typed in the filter (never stored) against 1-1603.
  const form = page.getByRole("form", { name: "Filter rekonsiliasi" });
  await form.getByLabel("Saldo dashboard Biteship (opsional)").fill("1.000.000");
  await form.getByRole("button", { name: "Tampilkan" }).click();
  await expect(page).toHaveURL(/biteship=1\.000\.000/);
  await expect(page.getByTestId("reconciliation-biteship")).toBeVisible();
  await expect(page.getByTestId("reconciliation-biteship")).toContainText("Rp 1.000.000");
}

async function checkLedger(page: Page, layout: Layout): Promise<void> {
  await page.goto("/accounting/ledger");
  await expect(page.getByText("Pilih akun dan periode, lalu tekan Tampilkan.")).toBeVisible();

  const form = page.getByRole("form", { name: "Filter buku besar" });
  await pickAccount(form, "Akun", "1-1601");
  await form.getByLabel("Dari tanggal").fill("2026-12-01");
  await form.getByLabel("Sampai tanggal").fill("2026-12-31");
  await form.getByLabel("Supplier").selectOption({ label: E2E_ACCOUNTING_SUPPLIER });
  await form.getByRole("button", { name: "Tampilkan" }).click();
  await expect(page).toHaveURL(/account=1-1601/);

  await expect(page.getByRole("heading", { name: "Buku Besar 1-1601 Uang muka pembelian" })).toBeVisible();
  await expect(page.getByText("Saldo normal: Debit")).toBeVisible();
  await expect(page.getByTestId("ledger-opening")).toHaveText("Rp 0");
  await expect(page.getByTestId("ledger-debit-total")).toHaveText("Rp 500.000");
  await expect(page.getByTestId("ledger-credit-total")).toHaveText("Rp 0");
  // Paid before anything arrived: an advance to the supplier (Session 7 document chain, D-13).
  await expect(page.getByTestId("ledger-closing")).toHaveText("Rp 500.000");

  const rows = page.locator(layout.ledgerRow);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(E2E_ACCOUNTING_PAYMENT_NO);
  await expect(rows.first()).toContainText("Rp 500.000");
  const hiddenRows = page.locator(layout.hiddenLedgerRow);
  await expect(hiddenRows).toHaveCount(1);
  await expect(hiddenRows.first()).toBeHidden();
}

test("Jurnal umum and Buku besar after Posting sekarang, at 390px and 1280px", async ({ page }) => {
  await loginAs(page, E2E_ACCOUNTING_EMAIL);

  await page.setViewportSize(MOBILE.viewport);
  await page.goto(`/accounting/journal?${DECEMBER}`);
  await runPosting(page);
  // Idempotent: a second run posts nothing new and reverses nothing. (The anchor keeps a first
  // toast's "10 jurnal baru, 0 jurnal dibalik" from matching.)
  await runPosting(page);
  await expect(page.getByRole("status").getByText(/^Posting selesai: 0 jurnal baru, 0 jurnal dibalik/).last()).toBeVisible();

  for (const layout of [MOBILE, DESKTOP]) {
    await test.step(layout.label, async () => {
      await page.setViewportSize(layout.viewport);
      await checkJournal(page, layout);
      await checkLedger(page, layout);
      await checkReconciliation(page, layout);
    });
  }
});

test("staff without accounting.view get Akses ditolak and no Akuntansi menu", async ({ page }) => {
  await loginAs(page, E2E_ACCOUNTING_CS_EMAIL);
  await page.goto("/accounting/journal");
  await expect(page.getByRole("heading", { name: "Akses ditolak" })).toBeVisible();
  await page.goto("/accounting/ledger");
  await expect(page.getByRole("heading", { name: "Akses ditolak" })).toBeVisible();
  await page.goto("/orders");
  await expect(page.getByRole("link", { name: "Jurnal Umum" })).toHaveCount(0);
});

test("a view-only role reads the journal but gets no Posting sekarang button", async ({ page }) => {
  await loginAs(page, E2E_ACCOUNTING_VIEW_ONLY_EMAIL);
  await page.goto(`/accounting/journal?${DECEMBER}`);
  await expect(page.getByRole("heading", { name: "Jurnal Umum" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Posting sekarang" })).toHaveCount(0);
});

import type { Locator, Page } from "@playwright/test";
import sharp from "sharp";
import { expect, test } from "./fixtures";
import { LAST_ATTACHMENT_REFUSED, addAttachmentFiles, addOnDetail, describeOnDetail, expectNoHorizontalScroll, replaceOnDetail, voidOnDetail } from "./helpers/attachments";
import { loginAs } from "./helpers/login";
import { E2E_ACCOUNTING_CS_EMAIL, E2E_ACCOUNTING_JOURNALS_EMAIL, E2E_ACCOUNTING_VIEW_ONLY_EMAIL } from "./global-setup";
import { pickAccount } from "./helpers/combobox";

// docs/plans/accounting.md Session 4: a manual journal is created from the "Top-up Saldo Biteship"
// template and then reversed, once at 390px and once at 1280px; Neraca saldo for November 2026 is read
// at both widths (CardList on phones, table on tablet/desktop: every assertion goes through THIS
// viewport's rows and checks the other layout's are hidden, not missing); Tutup buku lists the months
// from October 2026, the books start (books-from-october.md S5: no trial month, October and November
// close as soon as they are reviewed, in order). Dated in November 2026: since 0068 every journal is
// official and none may be dated after the current month (the suite runs on the real clock).

interface Layout {
  label: string;
  journalRow: string;
  hiddenJournalRow: string;
  balanceRow: string;
  hiddenBalanceRow: string;
  periodRow: string;
  viewport: { width: number; height: number };
  amount: string;
  tag: string;
}

const MOBILE: Layout = {
  label: "mobile",
  journalRow: '[data-testid="journal-entry-card"]',
  hiddenJournalRow: '[data-testid="journal-entry-row"]',
  balanceRow: '[data-testid="trial-balance-card"]',
  hiddenBalanceRow: '[data-testid="trial-balance-row"]',
  periodRow: '[data-testid="period-card"]',
  viewport: { width: 390, height: 844 },
  amount: "777.000",
  tag: "E2E ponsel",
};
const DESKTOP: Layout = {
  label: "desktop",
  journalRow: '[data-testid="journal-entry-row"]',
  hiddenJournalRow: '[data-testid="journal-entry-card"]',
  balanceRow: '[data-testid="trial-balance-row"]',
  hiddenBalanceRow: '[data-testid="trial-balance-card"]',
  periodRow: '[data-testid="period-row"]',
  viewport: { width: 1280, height: 800 },
  amount: "333.000",
  tag: "E2E desktop",
};

const NOVEMBER_MANUAL = "/accounting/journal?from=2026-11-01&to=2026-11-30&kind=manual";

/** A different colour per call: identical bytes would raise the duplicate warning. */
async function photo(seed: number, name: string) {
  const buffer = await sharp({ create: { width: 600, height: 800, channels: 3, background: { r: seed % 256, g: (seed >> 8) % 256, b: 90 } } })
    .jpeg()
    .toBuffer();
  return { name, mimeType: "image/jpeg", buffer };
}

function entryFor(page: Page, layout: Layout, tag: string): Locator {
  return page.locator(layout.journalRow).filter({ hasText: `Top-up Saldo Biteship ${tag}` });
}

async function createAndReverse(page: Page, layout: Layout): Promise<void> {
  await page.goto("/accounting/journal/new");
  await expect(page.getByRole("heading", { name: "Catat Jurnal Manual" })).toBeVisible();
  const form = page.getByRole("form", { name: "Jurnal manual" });
  await form.getByRole("button", { name: "Top-up Saldo Biteship" }).click();
  await expect(form.getByText("Satu jurnal per top-up, dari mutasi bank atau bukti transfer (Keputusan 10).", { exact: false })).toBeVisible();
  await expect(form.getByRole("combobox", { name: "Akun baris 1", exact: true })).toHaveValue(/^1-1603\b/);
  // books-from-october.md §5 step 6: the credit line waits for "Dibayar dari" (never a silent default).
  await expect(form.getByRole("combobox", { name: "Akun baris 2", exact: true })).toHaveValue("");
  const paidFrom = form.getByRole("group", { name: "Dibayar dari" });
  // Bank Ammari was opened on 9 Oct 2026 (Q-12): not selectable for 8 Oct.
  await form.getByLabel("Tanggal").fill("2026-10-08");
  await expect(paidFrom.getByRole("radio", { name: "Bank Ammari" })).toBeDisabled();
  await expect(paidFrom.getByText("Rekening Bank Ammari baru dibuka 9 Oktober 2026.")).toBeVisible();
  await paidFrom.getByRole("radio", { name: "Dana pribadi pemilik (setoran modal)" }).check();
  await expect(form.getByRole("combobox", { name: "Akun baris 2", exact: true })).toHaveValue(/^3-1001\b/);
  await paidFrom.getByRole("radio", { name: "Kas" }).check();
  await expect(form.getByRole("combobox", { name: "Akun baris 2", exact: true })).toHaveValue(/^1-1101\b/);
  await form.getByLabel("Tanggal").fill("2026-11-14");
  await paidFrom.getByRole("radio", { name: "Bank Ammari" }).check();
  await expect(form.getByRole("combobox", { name: "Akun baris 2", exact: true })).toHaveValue(/^1-1201\b/);
  await form.getByLabel("Keterangan").fill(`Top-up Saldo Biteship ${layout.tag}`);
  await form.getByLabel("Debit baris 1").fill(layout.amount);
  await expect(form.getByTestId("journal-totals")).toContainText("Belum seimbang");
  await form.getByLabel("Kredit baris 2").fill(layout.amount);
  await expect(form.getByTestId("journal-totals")).toContainText("Seimbang");
  // A new manual journal needs at least one attachment (books-from-october.md §6.3).
  await form.getByRole("button", { name: "Simpan jurnal" }).click();
  await expect(form.getByText("Lampiran wajib diisi, minimal 1 file.")).toBeVisible();
  await expect(page).toHaveURL(/\/accounting\/journal\/new$/);
  const seed = Date.now() % 60_000;
  await addAttachmentFiles(form, [
    { ...(await photo(seed, "mutasi.jpg")), description: "Mutasi rekening" },
    { ...(await photo(seed + 1, "dashboard.jpg")), description: "Dashboard Biteship" },
  ]);
  await expectNoHorizontalScroll(page);
  await form.getByRole("button", { name: "Simpan jurnal" }).click();
  await expect(page).toHaveURL(/\/accounting\/journal$/, { timeout: 30_000 });

  await page.goto(NOVEMBER_MANUAL);
  const entry = entryFor(page, layout, layout.tag);
  await expect(entry).toHaveCount(1);
  await expect(entry).toBeVisible();
  await expect(entry).toContainText("Manual");
  await expect(entry).not.toContainText("Uji coba");
  await expect(entry).toContainText("1-1603 Saldo Biteship (uang muka ongkir)");
  await expect(entry).toContainText("1-1201 Bank Ammari");
  await expect(entry).toContainText(`Rp ${layout.amount}`);
  await expect(entry).toContainText("14 Nov 2026");
  const hidden = page.locator(layout.hiddenJournalRow).filter({ hasText: `Top-up Saldo Biteship ${layout.tag}` });
  await expect(hidden).toHaveCount(1);
  await expect(hidden).toBeHidden();

  // The period totals sit above the list in this layout only.
  const totals = page.getByTestId(layout === MOBILE ? "journal-totals-card" : "journal-totals-row");
  await expect(totals).toBeVisible();
  await expect(totals).toContainText("Total periode ini");
  await expect(totals).toContainText("Total debit");
  await expect(totals).toContainText("Total kredit");
  await expect(totals.getByText("Seimbang", { exact: true })).toBeVisible();
  await expect(page.getByTestId(layout === MOBILE ? "journal-totals-row" : "journal-totals-card")).toBeHidden();
  await expectNoHorizontalScroll(page);
  // Filtered to one account only its lines are summed, so there is no balance verdict.
  await page.goto(`${NOVEMBER_MANUAL}&account=1-1603`);
  await expect(totals).toContainText("akun 1-1603");
  await expect(totals).not.toContainText(/seimbang/i);
  await page.goto(NOVEMBER_MANUAL);

  // Its attachment count, in this layout, opens the journal's page.
  await expect(entry.getByTestId("attachment-count")).toContainText("2 lampiran");
  await entry.getByRole("link", { name: /2 lampiran/ }).click();
  await expect(page).toHaveURL(/\/accounting\/journal\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Lampiran (2)" })).toBeVisible();
  await expect(page.locator(layout.journalRow)).toBeVisible();
  await expect(page.locator(layout.hiddenJournalRow)).toBeHidden();
  await addOnDetail(page, await photo(seed + 2, "invoice.jpg"), "Invoice top-up");
  await describeOnDetail(page, 3, "Invoice top-up Biteship");
  await voidOnDetail(page, 2, "Tangkapan layar salah akun");
  await voidOnDetail(page, 1, "Mutasi bulan lain");
  await expect(page.getByRole("heading", { name: "Lampiran (1)" })).toBeVisible();
  await expect(page.getByText(LAST_ATTACHMENT_REFUSED)).toBeVisible();
  await expect(page.getByRole("button", { name: "Hapus lampiran 3" })).toHaveCount(0);
  const attachmentHref = await page.getByTestId("attachment").getByRole("link", { name: /Buka lampiran 3/ }).getAttribute("href");
  expect((await page.request.get(attachmentHref!)).status()).toBe(200);
  await expectNoHorizontalScroll(page);
  await page.goto(NOVEMBER_MANUAL);
  await expect(entry.getByTestId("attachment-count")).toContainText("1 lampiran");

  await entry.getByRole("button", { name: "Balik" }).click();
  const dialog = page.getByRole("dialog", { name: /Balik jurnal JU-202611-/ });
  await dialog.getByRole("button", { name: "Balik jurnal" }).click();
  await expect(dialog.getByText("Alasan pembalikan wajib diisi.")).toBeVisible();
  await dialog.getByLabel("Alasan").fill("Salah nominal");
  await dialog.getByRole("button", { name: "Balik jurnal" }).click();
  await expect(page.getByRole("status").getByText(/dibalik dengan JU-202611-/).last()).toBeVisible();

  await expect(entry).toContainText(/Dibalik oleh JU-202611-\d{4}/);
  await expect(entry.getByRole("button", { name: "Balik" })).toHaveCount(0);
  // The reversal itself: the same lines with sides swapped, linked back.
  await page.goto("/accounting/journal?from=2026-11-01&to=2026-11-30&kind=reversal");
  const reversal = page.locator(layout.journalRow).filter({ hasText: `Salah nominal` }).filter({ hasText: `Rp ${layout.amount}` });
  await expect(reversal).toHaveCount(1);
  await expect(reversal).toContainText(/Membalik JU-202611-\d{4}/);
  await expect(reversal).toContainText("Pembalik");
}

async function checkTrialBalance(page: Page, layout: Layout): Promise<void> {
  await page.goto("/accounting/trial-balance?from=2026-11-01&to=2026-11-30");
  await expect(page.getByRole("heading", { name: "Neraca Saldo" })).toBeVisible();
  await expect(page.getByText(/uji coba/i)).toHaveCount(0);
  // Both top-ups and both reversals: 777.000 + 333.000 each way on Saldo Biteship.
  const biteship = page.locator(layout.balanceRow).filter({ hasText: "1-1603" });
  await expect(biteship).toHaveCount(1);
  await expect(biteship).toBeVisible();
  await expect(biteship).toContainText("Saldo Biteship (uang muka ongkir)");
  await expect(biteship).toContainText(layout === MOBILE ? "Rp 1.110.000" : "1.110.000");
  if (layout !== MOBILE) await expect(biteship).not.toContainText("Rp");
  const hidden = page.locator(layout.hiddenBalanceRow).filter({ hasText: "1-1603" });
  await expect(hidden).toHaveCount(1);
  await expect(hidden).toBeHidden();
  const total = page.getByTestId(layout === MOBILE ? "trial-balance-total-card" : "trial-balance-total-row");
  await expect(total).toBeVisible();
  if (layout === MOBILE) await expect(total).toContainText("Seimbang");
  else await expect(page.getByText("Seimbang", { exact: true }).filter({ visible: true })).toHaveCount(1);
}

test("manual journal create and reverse at 390px and 1280px, then Neraca saldo at both widths", async ({ page }) => {
  await loginAs(page, E2E_ACCOUNTING_JOURNALS_EMAIL);
  for (const layout of [MOBILE, DESKTOP]) {
    await test.step(`${layout.label}: create and reverse`, async () => {
      await page.setViewportSize(layout.viewport);
      await createAndReverse(page, layout);
    });
  }
  for (const layout of [MOBILE, DESKTOP]) {
    await test.step(`${layout.label}: Neraca saldo`, async () => {
      await page.setViewportSize(layout.viewport);
      await checkTrialBalance(page, layout);
    });
  }
  await test.step("Excel and PDF downloads", async () => {
    for (const [label, extension] of [
      ["Unduh Excel", "xlsx"],
      ["Unduh PDF", "pdf"],
    ] as const) {
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: label }).click();
      expect((await download).suggestedFilename()).toBe(`neraca-saldo-2026-11-01-2026-11-30.${extension}`);
    }
  });
});

/** D-29: "Ubah" reverses the manual journal and posts the corrected one (attachments carried over); the list
 * then shows only the latest version with "diubah", and the history toggle shows the superseded pair. Then
 * "Ganti file" on the new journal: the old file goes to "Riwayat lampiran". */
async function editAndReplace(page: Page, layout: Layout): Promise<void> {
  const tag = `E2E ubah ${layout.label}`;
  const seed = (Date.now() + (layout === MOBILE ? 0 : 5000)) % 60_000;
  await page.goto("/accounting/journal/new");
  const form = page.getByRole("form", { name: "Jurnal manual" });
  await form.getByLabel("Tanggal").fill("2026-11-16");
  await form.getByLabel("Keterangan").fill(`Top-up Saldo Biteship ${tag}`);
  await pickAccount(form, "Akun baris 1", "1-1603");
  await form.getByLabel("Debit baris 1").fill("120.000");
  await pickAccount(form, "Akun baris 2", "1-1201");
  await form.getByLabel("Kredit baris 2").fill("120.000");
  await addAttachmentFiles(form, [{ ...(await photo(seed, "mutasi-ubah.jpg")), description: "Mutasi rekening" }]);
  await form.getByRole("button", { name: "Simpan jurnal" }).click();
  await expect(page).toHaveURL(/\/accounting\/journal$/, { timeout: 30_000 });

  await page.goto(NOVEMBER_MANUAL);
  const original = entryFor(page, layout, tag);
  await expect(original).toHaveCount(1);
  await expect(original).toBeVisible();
  const originalNo = (await original.getByText(/^JU-202611-\d{4}$/).first().textContent())!.trim();
  await original.getByRole("link", { name: `Ubah ${originalNo}` }).click();
  await expect(page).toHaveURL(/\/accounting\/journal\/[0-9a-f-]{36}\/edit$/);
  await expect(page.getByRole("heading", { name: `Ubah ${originalNo}` })).toBeVisible();
  const editForm = page.getByRole("form", { name: "Jurnal manual" });
  // Prefilled, and the attachment carries over without a re-upload.
  await expect(editForm.getByLabel("Keterangan").first()).toHaveValue(`Top-up Saldo Biteship ${tag}`);
  await expect(editForm.getByLabel("Debit baris 1")).toHaveValue("120000");
  await expect(editForm.getByTestId("carried-attachments")).toContainText("Mutasi rekening");
  await expect(editForm.locator('input[type="file"]')).toHaveCount(0);
  await editForm.getByLabel("Keterangan").first().fill(`Top-up Saldo Biteship ${tag} (benar)`);
  await editForm.getByLabel("Debit baris 1").fill("150.000");
  await editForm.getByLabel("Kredit baris 2").fill("150.000");
  await editForm.getByLabel("Catatan perubahan (opsional)").fill("Salah nominal");
  await expectNoHorizontalScroll(page);
  await editForm.getByRole("button", { name: "Simpan perubahan" }).click();
  await expect(page).toHaveURL(/\/accounting\/journal\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const latest = page.locator(layout.journalRow).first();
  await expect(latest).toContainText(`Menggantikan ${originalNo}`);
  await expect(latest).toContainText("Rp 150.000");
  await expect(page.getByRole("heading", { name: "Lampiran (1)" })).toBeVisible();
  await expect(page.getByTestId("attachment")).toContainText("Mutasi rekening");
  await expect(page.getByRole("heading", { name: "Riwayat perubahan" })).toBeVisible();

  // "Ganti file": the only attachment can be replaced (never deleted); the old file stays in the history.
  await expect(page.getByRole("button", { name: "Hapus lampiran 1" })).toHaveCount(0);
  await replaceOnDetail(page, 1, await photo(seed + 1, "mutasi-benar.jpg"), "Mutasi rekening benar");
  await expect(page.getByRole("heading", { name: "Lampiran (1)" })).toBeVisible();
  await expect(page.getByTestId("attachment")).toContainText("Mutasi rekening benar");
  const history = page.getByTestId("voided-attachments");
  await expect(history.locator("summary")).toHaveText("Riwayat lampiran (1)");
  await history.locator("summary").click();
  await expect(history).toContainText("Diganti dengan file baru");
  await expectNoHorizontalScroll(page);

  // The list: only the latest version, marked "diubah"; the toggle shows the superseded original.
  await page.goto(NOVEMBER_MANUAL);
  await expect(entryFor(page, layout, `${tag} (benar)`)).toHaveCount(1);
  await expect(entryFor(page, layout, `${tag} (benar)`)).toBeVisible();
  await expect(entryFor(page, layout, `${tag} (benar)`).getByTestId("edited-marker")).toBeVisible();
  await expect(page.locator(layout.journalRow).filter({ hasText: originalNo }).filter({ hasNotText: "(benar)" })).toHaveCount(0);
  const hidden = page.locator(layout.hiddenJournalRow).filter({ hasText: `${tag} (benar)` });
  await expect(hidden).toHaveCount(1);
  await expect(hidden).toBeHidden();
  await page.getByLabel("Tampilkan riwayat perubahan").check();
  await page.getByRole("button", { name: "Terapkan" }).click();
  await expect(page).toHaveURL(/history=1/);
  const superseded = page.locator(layout.journalRow).filter({ hasText: originalNo }).filter({ hasText: /Diganti oleh JU-202611-\d{4}/ });
  await expect(superseded).toHaveCount(1);
  await expect(superseded).toBeVisible();
  await expect(superseded.getByRole("link", { name: /^Ubah/ })).toHaveCount(0);
}

test("Ubah jurnal manual (reverse and repost) and Ganti file, at 390px and 1280px", async ({ page }) => {
  await loginAs(page, E2E_ACCOUNTING_JOURNALS_EMAIL);
  for (const layout of [MOBILE, DESKTOP]) {
    await test.step(layout.label, async () => {
      await page.setViewportSize(layout.viewport);
      await editAndReplace(page, layout);
    });
  }
});

test("an unbalanced manual journal is refused with a message, nothing is saved", async ({ page }) => {
  await loginAs(page, E2E_ACCOUNTING_JOURNALS_EMAIL);
  await page.setViewportSize(DESKTOP.viewport);
  await page.goto("/accounting/journal/new");
  const form = page.getByRole("form", { name: "Jurnal manual" });
  await form.getByLabel("Tanggal").fill("2026-11-15");
  await form.getByLabel("Keterangan").fill("Jurnal tidak seimbang E2E");
  await pickAccount(form, "Akun baris 1", "1-1603");
  await form.getByLabel("Debit baris 1").fill("100.000");
  await pickAccount(form, "Akun baris 2", "1-1201");
  await form.getByLabel("Kredit baris 2").fill("90.000");
  await addAttachmentFiles(form, [await photo(7, "tidak-seimbang.jpg")]);
  await form.getByRole("button", { name: "Simpan jurnal" }).click();
  await expect(form.getByRole("alert").filter({ hasText: "Total debit dan total kredit harus sama." }).first()).toBeVisible();
  await page.goto(NOVEMBER_MANUAL);
  await expect(page.getByText("Jurnal tidak seimbang E2E")).toHaveCount(0);
});

test("Tutup buku: months from October 2026, no trial month, October and November without a target date, closed in order; at 390px and 1280px", async ({ page }) => {
  await loginAs(page, E2E_ACCOUNTING_JOURNALS_EMAIL);
  for (const layout of [MOBILE, DESKTOP]) {
    await test.step(layout.label, async () => {
      await page.setViewportSize(layout.viewport);
      await page.goto("/accounting/periods");
      await expect(page.getByRole("heading", { name: "Tutup Buku" })).toBeVisible();
      await expect(page.getByText(/uji coba/i)).toHaveCount(0);
      const rows = page.locator(layout.periodRow);
      // The books' first month comes first; nothing before it is listed.
      await expect(rows.first()).toContainText("Oktober 2026");
      await expect(page.locator(layout.periodRow).filter({ hasText: "September 2026" })).toHaveCount(0);
      // By position: November's refusal text names "Oktober 2026" too, so a text filter would match both.
      const october = rows.nth(0);
      await expect(october).toBeVisible();
      await expect(october).toContainText("Oktober 2026");
      // A4: no "by the 10th" target for the two months that had already passed.
      await expect(october).toContainText(layout === MOBILE ? "Tutup segera setelah diperiksa" : "Segera setelah diperiksa");
      await expect(october).not.toContainText("Lewat target");
      // global-setup seeds a supplier advance paid before 1 Oct (E2E Kas Toko Kain): October waits for the
      // 1 Oct contribution (books-from-october.md §5 step 4, S6) instead of offering "Tutup bulan".
      await expect(october).toContainText("Barang sebelum 1 Oktober belum dibukukan.");
      await expect(october.getByRole("button", { name: "Tutup bulan" })).toHaveCount(0);
      const november = rows.nth(1);
      await expect(november).toContainText("November 2026");
      await expect(november).toContainText(layout === MOBILE ? "Tutup segera setelah diperiksa" : "Segera setelah diperiksa");
      // November waits for October (or, until it ends, for itself).
      await expect(november).toContainText(/Tutup Oktober 2026 dulu\. Bulan ditutup berurutan\.|Bulan ini belum berakhir, jadi belum bisa ditutup\./);
      const hidden = page.locator(layout === MOBILE ? DESKTOP.periodRow : MOBILE.periodRow);
      await expect(hidden).toHaveCount(await rows.count());
      await expect(hidden.nth(0)).toContainText("Oktober 2026");
      await expect(hidden.nth(0)).toBeHidden();
    });
  }
});

test("Saldo awal: the 30 Sep 2026 statement is zero; the 1 Oct contribution proposal lists what existed before; at 390px and 1280px", async ({ page }) => {
  await loginAs(page, E2E_ACCOUNTING_JOURNALS_EMAIL);
  for (const layout of [MOBILE, DESKTOP]) {
    await test.step(layout.label, async () => {
      await page.setViewportSize(layout.viewport);
      await page.goto("/accounting/opening-balance");
      await expect(page.getByRole("heading", { name: "Saldo Awal", exact: true })).toBeVisible();
      await expect(page.getByText("Pembukuan resmi mulai 1 Oktober 2026. Saldo awal per 30 September 2026 nol;", { exact: false })).toBeVisible();
      await expect(page.getByText(/uji coba|2027/)).toHaveCount(0);
      // Read-only statement: every balance zero.
      await expect(page.getByRole("heading", { name: "Saldo awal 30 September 2026" })).toBeVisible();
      const statement = page.getByTestId("opening-zero-statement");
      await expect(statement).toBeVisible();
      for (const label of ["Aset", "Kewajiban", "Ekuitas"]) await expect(statement.getByText(label, { exact: true })).toBeVisible();
      await expect(statement.getByText("Rp 0")).toHaveCount(3);
      // The contribution: global-setup's only pre-October asset is a supplier advance paid on
      // 2026-02-01's purchase before anything arrived (E2E Kas Toko Kain); its pre-October paid web
      // order is customer money held, a liability, so it is listed as not included (every credit is 3-1001).
      const form = page.getByRole("form", { name: "Setoran modal barang" });
      await expect(form.getByRole("heading", { name: "Setoran modal barang 1 Oktober 2026" })).toBeVisible();
      const items = form.getByTestId("contribution-item");
      await expect(items).toHaveCount(1);
      await expect(items.first()).toBeVisible();
      await expect(items.first()).toContainText("1-1601 Uang muka pembelian");
      await expect(items.first()).toContainText("Usulan: Rp 1.400.000");
      await expect(items.first().getByRole("link", { name: "Pesanan pembelian" })).toHaveAttribute("href", "/purchases");
      await expect(form.getByTestId("contribution-not-included")).toContainText("2-1201 Uang muka pelanggan");
      await expect(form.getByTestId("contribution-summary")).toContainText("Total setoran: Rp 1.400.000, dikreditkan ke 3-1001 Modal pemilik");
      // No 3-9001 plug, no closing template hint, no TikTok hint, never a bank account.
      await expect(page.getByText(/3-9001|Ekuitas saldo awal|Tutup ekuitas/)).toHaveCount(0);
      const account = form.getByRole("combobox", { name: "Akun baris 1", exact: true });
      await account.click();
      await expect(form.getByRole("option", { name: /1-1101 Kas tunai/ })).toHaveCount(1);
      await expect(form.getByRole("option", { name: /1-1201/ })).toHaveCount(0);
      await account.press("Escape");
      // Posting needs every item checked, a note and at least one attachment (S7). A refused submit
      // goes through the real action and writes nothing.
      const post = form.getByRole("button", { name: "Bukukan setoran modal barang" });
      await expect(post).toBeDisabled();
      await items.first().getByRole("checkbox").check();
      await expect(post).toBeEnabled();
      await post.click();
      await expect(form.getByText("Catatan wajib diisi, 3 sampai 500 karakter", { exact: false })).toBeVisible();
      await form.getByLabel("Catatan (wajib)").fill("Hitung stok 30 September oleh pemilik");
      await post.click();
      await expect(form.getByText("Lampiran wajib diisi, minimal 1 file.")).toBeVisible();
      await expect(page.getByTestId("active-opening")).toHaveCount(0);
    });
  }
});

test("Tutup buku: the October and November review panel, warnings with links, at 390px and 1280px", async ({ page }) => {
  await loginAs(page, E2E_ACCOUNTING_JOURNALS_EMAIL);
  for (const layout of [MOBILE, DESKTOP]) {
    await test.step(layout.label, async () => {
      await page.setViewportSize(layout.viewport);
      await page.goto("/accounting/periods");
      await expect(page.getByRole("heading", { name: "Pemeriksaan Oktober dan November 2026" })).toBeVisible();
      const reviews = page.getByTestId("month-review");
      await expect(reviews).toHaveCount(2);
      const october = reviews.nth(0);
      await expect(october).toBeVisible();
      await expect(october.getByRole("heading", { name: "Oktober 2026" })).toBeVisible();
      for (const key of ["issues", "gaps", "contribution", "back_entry_expenses", "unpaid_documents", "manual_payments", "legacy_without_proof", "paid_from_unreviewed", "tiktok_payouts"]) {
        await expect(october.locator(`[data-key="${key}"]`)).toBeVisible();
      }
      // The seeded pre-October advance: the contribution is October's one blocker; everything else warns.
      await expect(october.locator('[data-key="contribution"]')).toHaveAttribute("data-level", "blocker");
      await expect(october.locator('[data-key="contribution"]')).toContainText("Menahan tutup buku");
      await expect(october.locator('[data-key="contribution"]').getByRole("link", { name: /Buka Saldo awal/ })).toHaveAttribute("href", "/accounting/opening-balance");
      await expect(page.locator('[data-testid="month-review-item"][data-level="blocker"]')).toHaveCount(1);
      await expect(october.locator('[data-key="back_entry_expenses"]')).toContainText("Biaya sebelum 27 Oktober 2026 belum dicatat aplikasi saat itu");
      await expect(october.locator('[data-key="issues"]').getByRole("link", { name: /Buka Perlu dicek/ })).toHaveAttribute("href", "/accounting/journal?issueMonth=2026-10-01#posting-issues-heading");
      await expect(october.locator('[data-key="paid_from_unreviewed"]').getByRole("link", { name: /^Biaya/ })).toHaveAttribute("href", "/expenses?from=2026-10-01&to=2026-10-31&paidFrom=unreviewed");
      await expect(october.locator('[data-key="legacy_without_proof"]').getByRole("link", { name: /Pembelian lama/ })).toHaveAttribute("href", "/purchases/legacy");
      const november = reviews.nth(1);
      await expect(november.getByRole("heading", { name: "November 2026" })).toBeVisible();
      await expect(november.locator('[data-key="contribution"]')).toHaveCount(0);
      await expect(november.locator('[data-level="blocker"]')).toHaveCount(0);

      // The issues link lands on Perlu dicek for that month.
      await october.locator('[data-key="issues"]').getByRole("link", { name: /Buka Perlu dicek/ }).click();
      await expect(page).toHaveURL(/issueMonth=2026-10-01/);
      await expect(page.getByRole("link", { name: "Tampilkan semua bulan" })).toBeVisible();
    });
  }
});

test("a view-only role sees no manual journal or close buttons; staff without accounting.view are refused", async ({ page }) => {
  await loginAs(page, E2E_ACCOUNTING_VIEW_ONLY_EMAIL);
  await page.goto(NOVEMBER_MANUAL);
  await expect(page.getByRole("heading", { name: "Jurnal Umum" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Catat jurnal manual" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Balik" })).toHaveCount(0);
  // A journal's own page opens read-only: no add, describe or void without accounting.manage.
  const journalLink = page.getByTestId("attachment-count").filter({ visible: true }).first();
  await journalLink.click();
  await expect(page.getByRole("heading", { name: /^Lampiran \(\d+\)$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Tambah lampiran|Ubah keterangan|Hapus lampiran|Ganti file|Balik/ })).toHaveCount(0);
  await page.goto("/accounting/journal/new");
  await expect(page.getByRole("heading", { name: "Akses ditolak" })).toBeVisible();
  await page.goto("/accounting/periods");
  await expect(page.getByRole("button", { name: "Tutup bulan" })).toHaveCount(0);

  await loginAs(page, E2E_ACCOUNTING_CS_EMAIL);
  for (const path of ["/accounting/trial-balance", "/accounting/periods", "/accounting/opening-balance"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Akses ditolak" })).toBeVisible();
  }
  const response = await page.request.get("/accounting/trial-balance/export?format=pdf");
  expect(response.status()).toBe(403);
});

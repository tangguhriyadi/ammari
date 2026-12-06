import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { expectNoHorizontalScroll } from "./helpers/attachments";
import { loginAs } from "./helpers/login";
import { seedMidtransPayouts, type PayoutSeed } from "./helpers/midtrans-payout-seed";
import { E2E_MIDTRANS_PAYOUT_EMAIL, E2E_MIDTRANS_PAYOUT_VIEW_ONLY_EMAIL } from "./global-setup";

// docs/plans/midtrans-payout-email.md §8, Session 5: Akuntansi › Payout Midtrans at 390px and 1280px: the tabs,
// a payout's page, "Bukukan setelah dicek" with a remainder account, "Tandai sudah dicatat manual", "Unggah email
// (.eml)" (a synthetic unsigned email, so no DKIM key is ever looked up: it lands in Ditolak), and a view-only
// staff who sees everything and can change nothing. Every assertion on the list goes through THIS viewport's rows
// and checks the other layout's are hidden, not missing.

interface Layout {
  label: "mobile" | "desktop";
  row: string;
  hiddenRow: string;
  viewport: { width: number; height: number };
}

const LAYOUTS: Layout[] = [
  { label: "mobile", row: '[data-testid="payout-card"]', hiddenRow: '[data-testid="payout-row"]', viewport: { width: 390, height: 844 } },
  { label: "desktop", row: '[data-testid="payout-row"]', hiddenRow: '[data-testid="payout-card"]', viewport: { width: 1280, height: 800 } },
];

let seeds: PayoutSeed[];

test.beforeAll(async () => {
  seeds = await seedMidtransPayouts(E2E_MIDTRANS_PAYOUT_EMAIL, [
    { tag: "ponsel", approvePayoutId: "P900000001", expiredPayoutId: "P900000002", fundedOn: "2026-10-02", emailOn: "2026-10-03", journalSeq: 9001 },
    { tag: "desktop", approvePayoutId: "P900000011", expiredPayoutId: "P900000012", fundedOn: "2026-10-05", emailOn: "2026-10-06", journalSeq: 9011 },
  ]);
});

/** An unsigned look-alike of a payout email: no DKIM signature, so it is rejected without any DNS lookup. */
function unsignedEml(label: string): { name: string; mimeType: string; buffer: Buffer } {
  const text = [
    "From: Midtrans <noreply@midtrans.com>",
    "To: owner@example.test",
    "Subject: Payout Request",
    "Date: Fri, 20 Nov 2026 04:12:00 +0700",
    `Message-ID: <e2e-${label}-${Date.now()}@example.test>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Your payout P900000099 has been processed successfully.",
    "",
  ].join("\r\n");
  return { name: `payout-${label}.eml`, mimeType: "message/rfc822", buffer: Buffer.from(text) };
}

async function expectInList(page: Page, layout: Layout, tab: string, payoutId: string) {
  await page.goto(`/accounting/midtrans-payouts?tab=${tab}`);
  const row = page.locator(layout.row).filter({ hasText: payoutId });
  await expect(row).toHaveCount(1);
  await expect(row).toBeVisible();
  const hidden = page.locator(layout.hiddenRow).filter({ hasText: payoutId });
  await expect(hidden).toHaveCount(1);
  await expect(hidden).toBeHidden();
  await expectNoHorizontalScroll(page);
  return row;
}

async function runLayout(page: Page, layout: Layout, seed: PayoutSeed) {
  await page.setViewportSize(layout.viewport);

  // The tabs, with this viewport's rows.
  const waiting = await expectInList(page, layout, "review", seed.approvePayoutId);
  await expect(waiting).toContainText("Rp 150.000");
  await expect(waiting).toContainText("Rp 147.000");
  await expect(page.getByText("Email terakhir diterima:", { exact: false })).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Filter payout" });
  for (const name of ["Dibukukan", "Perlu dicek", "Ditolak", "Sudah dicatat manual"]) {
    await expect(tabs.getByRole("link", { name: new RegExp(`^${name} \\(\\d+\\)$`) })).toBeVisible();
  }

  // The detail page: numbers, checks, destination with only its last 4 digits.
  await waiting.getByRole("link", { name: seed.approvePayoutId }).click();
  await expect(page.getByRole("heading", { name: seed.approvePayoutId })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("region", { name: "Angka di email" })).toContainText("-Rp 3.000");
  await expect(page.getByTestId("payout-check-c6")).toContainText("Gagal");
  await expect(page.getByTestId("payout-check-c4")).toContainText("Lolos");
  await expect(page.getByRole("region", { name: "Rekening tujuan" })).toContainText("••••5678");
  await expectNoHorizontalScroll(page);

  // "Bukukan setelah dicek" with the remainder account.
  await page.getByRole("button", { name: "Bukukan setelah dicek" }).click();
  const approve = page.getByRole("dialog", { name: `Bukukan payout ${seed.approvePayoutId}?` });
  await expect(approve).toContainText("Rp 50.000");
  await approve.getByLabel("Catatan pemeriksaan").fill("Transaksi uji, cocok dengan mutasi");
  await approve.getByRole("button", { name: "Bukukan", exact: true }).click();
  await expect(approve.getByText("Pilih akun untuk selisih yang bukan pesanan aplikasi.")).toBeVisible();
  await approve.getByLabel("Akun untuk selisih").selectOption("4-1101");
  await approve.getByRole("button", { name: "Bukukan", exact: true }).click();
  await expect(approve).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Batalkan pembukuan" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Jurnal" })).toContainText("Otomatis, aktif");
  const booked = await expectInList(page, layout, "booked", seed.approvePayoutId);
  await expect(booked).toContainText(/JU-202610-\d{4}/);

  // Its journal in Jurnal umum leads back here through "Ubah di sumber".
  await booked.getByRole("link", { name: /JU-202610-/ }).click();
  const source = page.getByRole("link", { name: /Ubah di sumber/ }).filter({ visible: true }).first();
  await expect(source).toHaveCSS("text-decoration-line", "underline");
  await source.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: seed.approvePayoutId })).toBeVisible({ timeout: 30_000 });

  // The expired signature's warning, then "Tandai sudah dicatat manual".
  await page.goto(`/accounting/midtrans-payouts/${seed.expiredEmailId}`);
  await expect(page.getByText("Tanda tangan Midtrans sudah kedaluwarsa (berlaku 2 jam).", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Tandai sudah dicatat manual" }).click();
  const mark = page.getByRole("dialog", { name: "Tandai sudah dicatat manual" });
  await mark.getByRole("checkbox", { name: new RegExp(seed.manualJournalNo) }).check();
  await mark.getByLabel("Catatan").fill("Sudah dicatat lewat jurnal manual");
  await mark.getByRole("button", { name: "Tandai manual" }).click();
  await expect(mark).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole("region", { name: "Jurnal" })).toContainText(seed.manualJournalNo);
  await expect(page.getByRole("button", { name: "Tandai sudah dicatat manual" })).toHaveCount(0);
  const manual = await expectInList(page, layout, "manual", seed.expiredPayoutId);
  await expect(manual).toContainText("Sudah dicatat manual");
  await page.goto(`/accounting/journal/${seed.manualJournalId}`);
  await expect(page.getByRole("region", { name: "Payout Midtrans" }).getByRole("listitem")).toContainText(`Menutup payout ${seed.expiredPayoutId}`);
  await expect(page.getByRole("button", { name: "Tandai menutup payout Midtrans" })).toBeVisible();

  // "Unggah email (.eml)".
  const file = unsignedEml(layout.label);
  for (const expected of ["Email ditolak.", "Duplikat: email ini sudah pernah diterima."]) {
    await page.goto("/accounting/midtrans-payouts?tab=rejected");
    await page.getByRole("button", { name: "Unggah email (.eml)" }).click();
    const upload = page.getByRole("dialog", { name: "Unggah email (.eml)" });
    await upload.getByLabel("File email").setInputFiles(file);
    await upload.getByRole("button", { name: "Unggah", exact: true }).click();
    await expect(page.getByRole("status").getByText(expected, { exact: false }).last()).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/accounting\/midtrans-payouts\/[0-9a-f-]{36}$/);
  }
  await expect(page.getByText("Isi email tidak disimpan karena tidak punya tanda tangan Midtrans.")).toBeVisible();
  await expectNoHorizontalScroll(page);
}

test("payout tabs, detail, approve with a remainder, mark manual and upload at 390px and 1280px", async ({ page }) => {
  test.setTimeout(240_000);
  await loginAs(page, E2E_MIDTRANS_PAYOUT_EMAIL);
  for (const [index, layout] of LAYOUTS.entries()) {
    await test.step(layout.label, () => runLayout(page, layout, seeds[index]!));
  }
});

test("a view-only staff reads the payouts and can change nothing", async ({ page }) => {
  // `next dev` compiles each route on its first hit.
  test.setTimeout(120_000);
  await loginAs(page, E2E_MIDTRANS_PAYOUT_VIEW_ONLY_EMAIL);
  for (const [index, layout] of LAYOUTS.entries()) {
    const seed = seeds[index]!;
    await page.setViewportSize(layout.viewport);
    await page.goto("/accounting/midtrans-payouts?tab=review");
    await expect(page.getByRole("heading", { name: "Payout Midtrans" })).toBeVisible();
    for (const name of ["Unggah email (.eml)", "Tandai payout manual", "Pengaturan rekening tujuan"]) {
      await expect(page.getByRole("button", { name })).toHaveCount(0);
    }
    await page.goto(`/accounting/midtrans-payouts/${seed.approveEmailId}`);
    await expect(page.getByRole("heading", { name: seed.approvePayoutId })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("payout-actions")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Unduh email asli (.eml)" })).toHaveCount(0);
    expect((await page.request.get(`/accounting/midtrans-payouts/${seed.approveEmailId}/eml`)).status()).toBe(403);
  }
  await page.goto("/accounting/midtrans-payouts/settings");
  await expect(page.getByText("Akses ditolak", { exact: false }).first()).toBeVisible();
});

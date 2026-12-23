import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { startStorefrontStub } from "./helpers/storefront-stub";

// Fixed, e2e-only addresses — the sign-in backdoor (app/api/test/login/route.ts) refuses any
// email outside this suffix, so these fixtures can never double as real staff credentials.
export const E2E_SUPER_ADMIN_EMAIL = "super-admin@e2e.ammari.test";
export const E2E_OWNER_EMAIL = "owner@e2e.ammari.test";
// A non-system role with products.manage but NOT finance.view_profit — owner and super_admin
// both hold finance.view_profit by default (docs/SPEC.md §9), so neither can exercise the Batas
// HPP gating test; this fixture exists specifically for that.
export const E2E_PRODUCTS_NO_FINANCE_EMAIL = "products-no-finance@e2e.ammari.test";
const E2E_LIMITED_ROLE_KEY = "e2e_products_no_finance";
// A dedicated role/email for the production+stock e2e flow — owner and super_admin are already
// used right up to the 5-per-5-minutes OTP send throttle across the rest of this suite (see the
// per-test comments explaining that budget), so a 6th login on either tips it over. A fresh
// email starts with its own clean throttle window regardless of how loaded the other two are.
export const E2E_PRODUCTION_STOCK_EMAIL = "production-stock@e2e.ammari.test";
const E2E_PRODUCTION_STOCK_ROLE_KEY = "e2e_production_stock";
// A dedicated role/email for the orders e2e flow (manual entry + stock decrement/restore) — same
// "fresh email, clean OTP throttle" reasoning as E2E_PRODUCTION_STOCK_EMAIL above. Needs
// products.manage/production.manage/stock.* too, since the flow seeds its own finished-goods
// stock via a real production batch before placing an order against it.
export const E2E_ORDERS_EMAIL = "orders@e2e.ammari.test";
const E2E_ORDERS_ROLE_KEY = "e2e_orders";
// A dedicated role/email for the packing e2e flow (print cards + mark shipped + cancel-voids-
// card) — same "fresh email, clean OTP throttle" reasoning as every other dedicated fixture
// above; also needs packing.print_cards on top of everything E2E_ORDERS_EMAIL already has,
// since this flow seeds its own finished-goods stock via a real production batch too.
export const E2E_PACKING_EMAIL = "packing@e2e.ammari.test";
const E2E_PACKING_ROLE_KEY = "e2e_packing";
// A second email on the SAME `e2e_packing` role, dedicated to packing-print.spec.ts — that spec
// logs in up to 4 times in one run (2 layouts × chromium + webkit), which on top of
// packing.spec.ts's own login against E2E_PACKING_EMAIL tips over the 5-per-5-minutes OTP send
// throttle if both specs share one email. Same role, no new permissions to maintain.
export const E2E_PACKING_PRINT_EMAIL = "packing-print@e2e.ammari.test";
// A THIRD email, same role again, used only by packing-print.spec.ts's WebKit runs — WebKit's
// `retries: 2` (playwright.config.ts, absorbing a known flaky `next dev` HMR/Fast-Refresh race;
// see docs/plans/packing-cards.md) means each of its 2 tests can log in up to 3 times, which on
// top of Chromium's own 2 logins against E2E_PACKING_PRINT_EMAIL in the SAME full-suite run would
// otherwise tip over the shared throttle. Separate email, separate budget.
export const E2E_PACKING_PRINT_WEBKIT_EMAIL = "packing-print-webkit@e2e.ammari.test";
// A FOURTH email, same role again, for packing-stickers.spec.ts (docs/plans/thermal-stickers.md)
// — same "fresh email, clean OTP throttle" reasoning as every dedicated fixture above; this spec
// logs in at both a mobile and a desktop viewport in the same run.
export const E2E_PACKING_STICKERS_EMAIL = "packing-stickers@e2e.ammari.test";
// A dedicated email for product-highlights.spec.ts (docs/plans/product-highlights.md) — same
// "fresh email, clean OTP throttle" reasoning as every dedicated fixture above; this spec logs
// in once but runs its edit/reorder flow at both a mobile and a desktop viewport in the same
// run. Owner role (products.manage), same as products.spec.ts's own E2E_OWNER_EMAIL.
export const E2E_PRODUCT_HIGHLIGHTS_EMAIL = "product-highlights@e2e.ammari.test";
// A dedicated email for storefront-section.spec.ts (docs/plans/storefront-cms.md) — same "fresh
// email, clean OTP throttle" reasoning as every dedicated fixture above; this spec logs in once
// but runs a full create-fabric/product/photo/size-chart/publish flow at both a mobile and a
// desktop viewport in the same run, plus visits /content/size-charts. Owner role (products.manage
// AND content.manage — owner gets every permission except OWNER_EXCLUDED_PERMISSION_KEYS, and
// content.manage isn't in that list), same as E2E_PRODUCT_HIGHLIGHTS_EMAIL.
export const E2E_STOREFRONT_EMAIL = "storefront@e2e.ammari.test";
// A dedicated email for variant-photos.spec.ts (active-by-default variants, "Belum ada foto"
// reminders, default photo alt text, the publish-needs-a-photo guard) — same "fresh email, clean
// OTP throttle" reasoning as every dedicated fixture above. Owner role: the flow spans
// products.manage, production.manage and content.manage.
export const E2E_VARIANT_PHOTOS_EMAIL = "variant-photos@e2e.ammari.test";
// A dedicated email/role for suppliers.spec.ts (docs/plans/suppliers-goods-receipt.md, session
// 1) — same "fresh email, clean OTP throttle" reasoning as every dedicated fixture above (the
// sign-in backdoor sends a real OTP, so each loginAs spends one of the 5-per-5-minutes budget).
// The role holds EXACTLY inventory.view + inventory.manage, which doubles as a regression guard:
// the whole supplier master must work on those two keys alone, with no new permission (D10/§7).
export const E2E_SUPPLIERS_EMAIL = "suppliers@e2e.ammari.test";
// A dedicated email for fresh-after-save.spec.ts (lists and detail pages show a save without a
// reload) — same "fresh email, clean OTP throttle" reasoning as every fixture above. Owner role:
// the flow spans products, fabrics, accessories and suppliers.
export const E2E_FRESH_AFTER_SAVE_EMAIL = "fresh-after-save@e2e.ammari.test";
const E2E_SUPPLIERS_ROLE_KEY = "e2e_suppliers";
// Dedicated emails for purchase-payments.spec.ts (docs/plans/purchase-payments.md session S3),
// same "fresh email, clean OTP throttle" reasoning as every fixture above. The owner role holds
// supplier_payments.manage (granted by migration 0038) plus everything the flow needs to build its
// own fabric and purchase. The second email sits on the existing `e2e_suppliers` role
// (inventory.view + inventory.manage, NO finance.view_profit): it must see the payment badge but
// never an amount, a proof, or "Catat pembayaran" (A8).
export const E2E_SUPPLIER_PAYMENTS_EMAIL = "supplier-payments@e2e.ammari.test";
export const E2E_PAYMENTS_NO_FINANCE_EMAIL = "payments-no-finance@e2e.ammari.test";
// Dedicated emails for production-payments.spec.ts (session S4), same "fresh email, clean OTP
// throttle" reasoning. The owner role builds its own fabric, product, suppliers and batch and
// holds supplier_payments.manage. The second email sits on a role with EXACTLY production.manage
// (no finance.view_profit): it must see the batch's payment badge but never an amount, a proof,
// or "Catat pembayaran" (A8).
export const E2E_PRODUCTION_PAYMENTS_EMAIL = "production-payments@e2e.ammari.test";
// fabric-colour-stock.spec.ts (docs/plans/fabric-colour-stock.md S2+), same "fresh email, clean OTP
// throttle" reasoning. Owner role: builds its own fabric (products.manage), purchase
// (inventory.manage + finance.view_profit) and DP payment (supplier_payments.manage).
export const E2E_FABRIC_COLOUR_EMAIL = "fabric-colour@e2e.ammari.test";
// production-scoped-costs.spec.ts (cost lines "Berlaku untuk" one product, migration 0047), same
// "fresh email, clean OTP throttle" reasoning. Owner role: builds its own fabric, products,
// purchase, supplier, cost component and batch, posts it and reads its supplier bill.
export const E2E_SCOPED_COSTS_EMAIL = "scoped-costs@e2e.ammari.test";
// Dedicated email for production-delivered-costing.spec.ts (D30, docs/plans/suppliers-goods-receipt.md
// §4.4), same "fresh email, clean OTP throttle" reasoning. Owner role: receives above and below plan,
// closes the batch (final HPP) and reopens it.
export const E2E_DELIVERED_COSTING_EMAIL = "delivered-costing@e2e.ammari.test";
// Dedicated email for defect-sale.spec.ts (D31, accounting Keputusan 31): "Jual sebagai barang cacat" →
// manual order → payment. Owner role (stock, production, orders and finance).
export const E2E_DEFECT_SALE_EMAIL = "defect-sale@e2e.ammari.test";
// Dedicated emails for expenses.spec.ts (docs/plans/growth.md session S2; the "Biaya" menu since
// expense-master-data.md S5), same "fresh email, clean OTP throttle" reasoning. The first sits on
// the predefined Keuangan role (`finance`: ads_expenses.manage + finance.view_profit, as shipped
// by migration 0041); the second on the predefined CS role, which must get "Akses ditolak" on
// /expenses and /ads and a 403 on a proof.
export const E2E_EXPENSES_EMAIL = "expenses@e2e.ammari.test";
export const E2E_EXPENSES_CS_EMAIL = "expenses-cs@e2e.ammari.test";
// ads.spec.ts and ads-expenses-redirects.spec.ts (docs/plans/expense-master-data.md session S5):
// the "Iklan" menu and the old /ads-expenses URLs, each on the predefined Keuangan role. Fresh
// emails, clean OTP throttle.
export const E2E_ADS_EMAIL = "ads@e2e.ammari.test";
// attachments.spec.ts (docs/plans/books-from-october.md S8): multi-attachments on Biaya and Iklan,
// one fresh Keuangan email per viewport, clean OTP throttle.
export const E2E_ATTACHMENTS_EMAILS = { "390": "attachments-390@e2e.ammari.test", "1280": "attachments-1280@e2e.ammari.test" } as const;
export const E2E_EXPENSE_REDIRECTS_EMAIL = "expense-redirects@e2e.ammari.test";
// expense-categories.spec.ts (docs/plans/expense-master-data.md session S3): "Kategori Biaya" on
// the predefined Keuangan role (ads_expenses.manage + finance.view_profit, owner answer D5), and a
// CS staff who must get "Akses ditolak" and no nav entry. Fresh emails, clean OTP throttle.
export const E2E_EXPENSE_CATEGORIES_EMAIL = "expense-categories@e2e.ammari.test";
export const E2E_EXPENSE_CATEGORIES_CS_EMAIL = "expense-categories-cs@e2e.ammari.test";
// expenses.spec.ts (docs/plans/growth.md session S3): Biaya "Laba rugi" (the old Ringkasan), the
// Laba bersih tile and the "Gaji/Sewa belum dicatat" item. An owner, a Keuangan (`finance`) staff,
// and a role with overview.view + orders.view + ads_expenses.manage but NOT finance.view_profit,
// which must never receive a Laba bersih, an expense or the item (and is refused /expenses, /ads).
export const E2E_EXPENSE_SUMMARY_OWNER_EMAIL = "expense-summary-owner@e2e.ammari.test";
export const E2E_EXPENSE_SUMMARY_FINANCE_EMAIL = "expense-summary-finance@e2e.ammari.test";
export const E2E_EXPENSE_SUMMARY_NO_FINANCE_EMAIL = "expense-summary-no-finance@e2e.ammari.test";
const E2E_EXPENSE_SUMMARY_NO_FINANCE_ROLE_KEY = "e2e_expense_summary_no_finance";
// A fixed past month no other spec dates anything in (the import uses January 2026, the fee day
// 10 March 2026), read through "Pilih bulan". All on 12 Feb 2026 10:00 WIB, counted: Shopee
// Rp 1.000.000 (HPP 400.000, fees 30.000 + 20.000), TikTok Shop Rp 500.000 (HPP 200.000, no fee
// rows: "belum lengkap"), a web checkout order Rp 300.000 (HPP 100.000, subsidy 20.000 of a
// 35.000 quote), WhatsApp Rp 200.000 (HPP 80.000). Omzet 2.000.000, laba setelah biaya platform
// 1.170.000. Expenses (non-voided): Iklan Shopee 100.000, Iklan TikTok 100.000, Iklan Meta Situs
// 50.000, Iklan Meta tanpa kanal 30.000, Endorse/KOL 150.000, Gaji 400.000, Sewa 200.000; plus a
// voided Sewa 999.000. Total biaya 1.030.000, Laba bersih 1.170.000 - 20.000 - 1.030.000 = 120.000.
export const E2E_EXPENSE_SUMMARY_MONTH = "2026-02";
// expenses-production.spec.ts (docs/plans/expense-master-data.md session S6): Biaya "Pengeluaran
// produksi" and "Arus kas keluar" in the same February 2026. An owner (production.manage: the
// batch number links) and a Keuangan staff (inventory.view but not production.manage: the batch
// number is plain text). Seeded straight into supplier_payments: PO-E2E-KAS (fabric Rp 1.000.000
// + accessories Rp 400.000, ordered) paid DP 300.000 on the 3rd, a voided 100.000 on the 4th and
// pelunasan 1.100.000 on the 20th (Lunas); BTC-E2E-KAS (posted, receipt closed, two service lines
// for one tailor: Ongkos jahit 200.000 + Finishing 50.000) paid 250.000 on the 10th (Lunas).
// Pengeluaran produksi 1.650.000; with Biaya operasional 600.000 and Iklan & endorse 430.000 the
// month's Total uang keluar is 2.680.000, while Laba bersih stays 120.000. Everything is fully
// paid, so no "belum dibayar" list or Overview block anywhere picks it up.
export const E2E_PRODUCTION_OUTFLOW_OWNER_EMAIL = "production-outflow-owner@e2e.ammari.test";
export const E2E_PRODUCTION_OUTFLOW_FINANCE_EMAIL = "production-outflow-finance@e2e.ammari.test";
export const E2E_PRODUCTION_OUTFLOW_PO_NO = "PO-E2E-KAS";
export const E2E_PRODUCTION_OUTFLOW_BATCH_NO = "BTC-E2E-KAS";
export const E2E_PRODUCTION_OUTFLOW_PAYMENT_NOS = { dp: "BYR-E2E-KAS-1", voided: "BYR-E2E-KAS-2", lunas: "BYR-E2E-KAS-3", batch: "BYR-E2E-KAS-4" } as const;
// "Biaya bulanan belum dicatat" (owner answer A6): the reminder is switched on for Gaji and Sewa
// (/settings "Pengingat biaya bulanan", off by default), and a Gaji is dated the 5th of this
// Jakarta month, inside the 6th-to-5th window, so from the 6th the item names only Sewa. Its own
// number, outside the BYA-YYYYMM- sequence nextDocumentNumber continues. overview.spec.ts's
// settings test changes the categories and puts these two back.
export const E2E_MONTHLY_BILL_CATEGORIES = ["salary", "rent"] as const;
export const E2E_MONTHLY_BILLS_EXPENSE_NO = "BYA-E2E-GAJI";
// expenses.spec.ts (docs/plans/expense-master-data.md session S4): an owner-made operating
// category "Langganan" with items, as the owner would set it up in Data Master. Biteship Grow
// carries a default amount, Claude has none, VPS Lama is deactivated (never offered). The
// system categories keep no items, so the other expense specs record exactly as before.
export const E2E_ITEM_CATEGORY = { code: "langganan", name: "Langganan" } as const;
export const E2E_ITEMS = [
  { name: "Biteship Grow", defaultAmount: 149_000, isActive: true, sortOrder: 10 },
  { name: "Claude", defaultAmount: null, isActive: true, sortOrder: 20 },
  { name: "VPS Lama", defaultAmount: 90_000, isActive: false, sortOrder: 30 },
] as const;
// customers.spec.ts (docs/plans/growth.md sessions S4 and S5): Pelanggan & Voucher. An owner (voids
// and extends vouchers), a CS staff on the predefined customer_service role (records a promo
// withdrawal, never voids or extends), and a role with overview.view + orders.view but NOT
// customers.view (refused the pages, no voucher card on Ringkasan). Each layout (390px, 1280px)
// gets its own customers, named by E2E_CUSTOMER_NAME, so the two passes never share a voucher:
// an account holder with promo consent, a counted WhatsApp order in June 2025 (a month no other
// spec dates anything in) carrying a contact snapshot and address that must never show on the
// customer page, and four vouchers from claimed cards (orders ORD-E2E-CUST-<L>-1..4): 1 active,
// expiring in 5 days ("Segera berakhir"); 2 active, 60 days left (voided by the owner); 3 active
// past its date, shown Kedaluwarsa (extended by the owner); 4 used on ORD-E2E-CUST-<L>-U. Plus an
// unpaid guest checkout customer (expired, cancelled), hidden from the list by default (A13).
export const E2E_CUSTOMERS_OWNER_EMAIL = "customers-owner@e2e.ammari.test";
export const E2E_CUSTOMERS_CS_EMAIL = "customers-cs@e2e.ammari.test";
export const E2E_CUSTOMERS_NO_ACCESS_EMAIL = "customers-no-access@e2e.ammari.test";
const E2E_CUSTOMERS_NO_ACCESS_ROLE_KEY = "e2e_customers_no_access";
export const E2E_CUSTOMER_LAYOUTS = ["M", "D"] as const;
export function E2E_CUSTOMER_NAME(layout: (typeof E2E_CUSTOMER_LAYOUTS)[number]): string {
  return `E2E Pelanggan ${layout === "M" ? "Ponsel" : "Desktop"}`;
}
export function E2E_GUEST_NAME(layout: (typeof E2E_CUSTOMER_LAYOUTS)[number]): string {
  return `E2E Tamu ${layout === "M" ? "Ponsel" : "Desktop"}`;
}
export function E2E_CUSTOMER_EMAIL(layout: (typeof E2E_CUSTOMER_LAYOUTS)[number]): string {
  return `pelanggan-${layout.toLowerCase()}@e2e.ammari.test`;
}
export const E2E_CUSTOMER_PHONE: Record<(typeof E2E_CUSTOMER_LAYOUTS)[number], string> = { M: "+6281299004567", D: "+6281299007654" };
// accounting.spec.ts (docs/plans/accounting.md Session 2): Jurnal umum and Buku besar. An owner
// (accounting.view + accounting.manage, granted by migration 0049) runs "Posting sekarang" over a
// Gaji expense and a supplier payment dated in December 2026, an ordinary month of the books that start on
// 1 Oct 2026 (books-from-october.md S5; was the trial month, D-22, the
// first month the engine posts); a CS staff (no accounting.* key) gets "Akses ditolak". Fresh
// emails, clean OTP throttle.
export const E2E_ACCOUNTING_EMAIL = "accounting@e2e.ammari.test";
export const E2E_ACCOUNTING_CS_EMAIL = "accounting-cs@e2e.ammari.test";
// A role with accounting.view only: reads the books, never runs posting (no button).
export const E2E_ACCOUNTING_VIEW_ONLY_EMAIL = "accounting-view-only@e2e.ammari.test";
const E2E_ACCOUNTING_VIEW_ONLY_ROLE_KEY = "e2e_accounting_view_only";
export const E2E_ACCOUNTING_EXPENSE_NO = "BYA-E2E-AKUN";
export const E2E_ACCOUNTING_PAYMENT_NO = "BYR-E2E-AKUN";
export const E2E_ACCOUNTING_PURCHASE_NO = "PO-E2E-AKUN";
export const E2E_ACCOUNTING_SUPPLIER = "E2E Akun Toko Kain";
/** A production batch posted on 5 Dec 2026 and still in production (Session 8: R1 and the
 * Rekonsiliasi "Barang dalam proses per batch" list): fabric 200.000 + a 300.000 service line. */
export const E2E_ACCOUNTING_BATCH_NO = "BTC-E2E-AKUN";
/** Session 9: a WhatsApp order paid by transfer on 6 Dec 2026 (Session 6's payment record) and packed
 * the same day, not shipped yet: S1 and S6 post, so the Rekonsiliasi "Penjualan" section lists it on
 * 1-1505 (HPP 100.000) and 2-1201 (285.000), both "Cocok". */
export const E2E_ACCOUNTING_ORDER_NO = "ORD-E2E-AKUN-JUAL";
// accounting-master.spec.ts (docs/plans/accounting.md Session 3): Data Master Akun, Pemetaan akun,
// Pengaturan pajak. An owner of its own (fresh OTP throttle), the existing view-only role, and one
// unmapped expense category the spec maps (D-25). The spec touches only this category and an
// account it creates itself, never the default mappings accounting.spec.ts posts with.
export const E2E_ACCOUNTING_MASTER_EMAIL = "accounting-master@e2e.ammari.test";
// midtrans-payouts.spec.ts (docs/plans/midtrans-payout-email.md §8): an owner, and a staff on the accounting
// view-only role. The spec seeds its own payout rows (helpers/midtrans-payout-seed.ts), so no other spec's
// posting run ever meets them.
export const E2E_MIDTRANS_PAYOUT_EMAIL = "midtrans-payout@e2e.ammari.test";
export const E2E_MIDTRANS_PAYOUT_VIEW_ONLY_EMAIL = "midtrans-payout-view-only@e2e.ammari.test";
export const E2E_ACCOUNTING_MASTER_CATEGORY = { code: "e2e_akun_langganan", name: "E2E Akun Langganan" } as const;
// accounting-journals.spec.ts (docs/plans/accounting.md Session 4): manual journals (create and
// reverse), Neraca saldo, Tutup buku and Saldo awal. An owner of its own (fresh OTP throttle). It
// posts only to 1-1603 Saldo Biteship and 1-1201 Bank utama, dated in November 2026 (books from 1 Oct 2026, S5),
// so it never changes what accounting.spec.ts asserts (its own expense and payment journals).
export const E2E_ACCOUNTING_JOURNALS_EMAIL = "accounting-journals@e2e.ammari.test";
export const E2E_PRODUCTION_PAYMENTS_NO_FINANCE_EMAIL = "production-payments-no-finance@e2e.ammari.test";
const E2E_PRODUCTION_NO_FINANCE_ROLE_KEY = "e2e_production_no_finance";
// A dedicated email/role for purchases-receipt.spec.ts (docs/plans/suppliers-goods-receipt.md
// session S3) — same "fresh email, clean OTP throttle" reasoning as every fixture above. Needs
// products.manage only to create its own fabric fixture; finance.view_profit so the line totals
// are visible; inventory.receive to post receipts.
export const E2E_PURCHASES_EMAIL = "purchases@e2e.ammari.test";
const E2E_PURCHASES_ROLE_KEY = "e2e_purchases";
// A second email on the SAME `e2e_purchases` role, for receipts.spec.ts (session S7: the
// all-receipts list /receipts) — its own OTP throttle, no new permissions to maintain. The role
// has no production.manage, which receipts.spec.ts relies on to assert inventory.view alone
// opens the page.
export const E2E_RECEIPTS_EMAIL = "receipts@e2e.ammari.test";
// A dedicated email/role for defects.spec.ts (docs/plans/suppliers-goods-receipt.md session S5:
// rejects at receipt + defect visibility) — same "fresh email, clean OTP throttle" reasoning as
// every fixture above. Builds its own product, batch and purchase, so it needs everything the
// production+stock fixture has.
export const E2E_DEFECTS_EMAIL = "defects@e2e.ammari.test";
const E2E_DEFECTS_ROLE_KEY = "e2e_defects";
// A second email on the SAME `e2e_defects` role, for defect-dispositions.spec.ts (session S6:
// returns, re-open, releases, variance) — its own OTP throttle, no new permissions to maintain.
export const E2E_DISPOSITIONS_EMAIL = "dispositions@e2e.ammari.test";
// Dedicated emails for login-otp.spec.ts — it drives the REAL `/login` OTP form (not the
// instant-sign-in backdoor every other spec uses), which legitimately sends real OTPs and is the
// one spec that actually exercises the per-email 60s resend cooldown. TWO emails, not one: the
// same "wrong email -> Ganti email -> correct email" flow runs once at a mobile viewport and
// once at desktop in the same suite run, each sending to the "correct" email — sharing one email
// between them would have the desktop run's send land inside the mobile run's own 60s cooldown
// window and get silently suppressed. Owner role — this spec only needs to reach the dashboard
// after signing in, nothing permission-specific.
export const E2E_LOGIN_OTP_EMAIL = "login-otp@e2e.ammari.test";
export const E2E_LOGIN_OTP_MOBILE_EMAIL = "login-otp-mobile@e2e.ammari.test";
// Separate again from the two above: the resend-countdown check and the expired-code check each
// send their own OTP too, and all of these specs can run within 60s of each other in one suite
// run — sharing an email risks one test's send landing inside another's cooldown window.
export const E2E_LOGIN_OTP_RESEND_EMAIL = "login-otp-resend@e2e.ammari.test";
export const E2E_LOGIN_OTP_EXPIRY_EMAIL = "login-otp-expiry@e2e.ammari.test";

// A dedicated email for stock-reservations.spec.ts (docs/plans/cart-checkout.md session 4: the
// read-only "Dipesan" figure), on the existing `e2e_orders` role (stock.view + stock.adjust for the
// count page, orders.view for the order link). Its own OTP throttle, no new permissions.
export const E2E_STOCK_RESERVATIONS_EMAIL = "stock-reservations@e2e.ammari.test";
// The product that spec reads: one SKU held by an unpaid web checkout order, one SKU without a
// hold. Nothing in the admin UI creates a hold (only web checkout does), so it is seeded here.
export const E2E_RESERVATION_PRODUCT_NAME = "E2E Gamis Dipesan";
export const E2E_RESERVATION_HELD_SKU = "E2E-DIPESAN-M";
export const E2E_RESERVATION_FREE_SKU = "E2E-DIPESAN-L";
export const E2E_RESERVATION_ORDER_NO = "ORD-E2E-DIPESAN-0001";
// sku-list.spec.ts (docs/plans/marketplace-import.md §11.1, Daftar SKU): reads the reservation
// product above, on the existing `e2e_orders` role (stock.view). Its own OTP throttle.
export const E2E_SKU_LIST_EMAIL = "sku-list@e2e.ammari.test";

// checkout-orders.spec.ts (docs/plans/cart-checkout.md session 16): web checkout orders in every
// state staff act on, one set per viewport (each test changes its own orders). Only web checkout
// creates them, so they are seeded here; the staffer is on the existing `e2e_packing` role
// (orders.view, orders.manage, packing.print_cards, finance.view_profit).
export const E2E_CHECKOUT_ORDERS_EMAIL = "checkout-orders@e2e.ammari.test";
export const E2E_CHECKOUT_PRODUCT_NAME = "E2E Gamis Web";
export const E2E_CHECKOUT_SKU = "E2E-WEB-M";
export const E2E_CHECKOUT_LAYOUTS = ["390", "1280"] as const;
/** The seeded orders' numbers per viewport: unpaid, paid (Siap Kirim), paid while stock was short,
 * paid and flagged as an anomaly, paid for the resi flow (`ship`), shipped without a resi
 * (`noresi`, as the 2026-10-21 sandbox run left one), and two paid orders for courier booking
 * (Phase K2, courier-booking.spec.ts) with the fake provider: `book` at a normal fake area, `lost` at
 * the area whose booking answer is lost once. These are placed while logged in, so none takes a
 * thank-you card. `first` and `repeat` are guest orders for one email per viewport: `first` is that
 * email's first website purchase (takes a card, SPEC §4.1), `repeat` the next one (no card). */
export function e2eCheckoutOrderNo(kind: "pending" | "paid" | "short" | "flagged" | "ship" | "noresi" | "book" | "lost" | "first" | "repeat", layout: (typeof E2E_CHECKOUT_LAYOUTS)[number]): string {
  return `ORD-E2E-WEB-${kind.toUpperCase()}-${layout}`;
}

// The fake shipment provider's areas (packages/commerce/src/shipping/fake.ts): a normal booking, and
// one whose booking answer is lost once (the attempt stays "belum pasti" until "Cek ulang").
const E2E_BOOKING_AREA = "E2EMURAH40111";
const E2E_LOST_ANSWER_AREA = "E2EGANGGUAN40333";

// product-discount.spec.ts (docs/plans/product-discount.md session 2): a dedicated owner email (same
// "fresh email, clean OTP throttle" reasoning as every fixture above) and a product priced at
// Rp350.000 with one variant, so the plan's 350.000 -> 279.000 = "20,2" example works as written
// and the manual-order picker has a SKU to prefill.
export const E2E_PRODUCT_DISCOUNT_EMAIL = "product-discount@e2e.ammari.test";
// product-types.spec.ts (docs/plans/product-types.md): a dedicated owner email, same "fresh email,
// clean OTP throttle" reasoning. Owner holds products.manage, which is all the type master needs.
export const E2E_PRODUCT_TYPES_EMAIL = "product-types@e2e.ammari.test";
// product-stepper.spec.ts (docs/plans/product-stepper.md): a dedicated owner email, same reasoning.
export const E2E_PRODUCT_STEPPER_EMAIL = "product-stepper@e2e.ammari.test";
export const E2E_DISCOUNT_PRODUCT_NAME = "E2E Gamis Diskon";
export const E2E_DISCOUNT_SKU = "E2E-DISKON-M";
/** A web checkout order placed while that product's discount was active (session 4): one line,
 * 2 x Rp279.000 charged, normal Rp350.000 (`order_items.list_unit_price`). The order detail shows
 * the normal price struck next to the paid one. */
export const E2E_DISCOUNT_ORDER_NO = "ORD-E2E-WEB-DISKON";

// A product published before migration 0031 made "Berat kirim" a publish rule (like prod's first
// published product): live, active, no weight. product-shipping-weight.spec.ts reads it; nothing
// in the admin UI can create this state any more, so it is seeded here.
export const E2E_UNWEIGHED_PUBLISHED_PRODUCT_NAME = "E2E Gamis Tanpa Berat";
/** A published, active product the product-edit spec deactivates (one row per viewport: the spec mutates it). */
export const E2E_DEACTIVATE_PUBLISHED_PRODUCT_NAMES = { "390px": "E2E Gamis Nonaktifkan 390", "1280px": "E2E Gamis Nonaktifkan 1280" } as const;

// overview.spec.ts (docs/plans/dashboard-overview.md sessions 2 to 5): Ringkasan and the "Target
// penjualan" settings. Four dedicated emails, same "fresh email, clean OTP throttle" reasoning as
// every fixture above: an owner for the page, an owner for the settings form (it changes the one
// sales_goal row, so it runs last in that spec), a staff role with overview.view and the modules
// behind "Perlu tindakan" but NOT finance.view_profit (or settings.manage): it must see counts and
// action lists but never a rupiah or the target; and a role with settings.manage but not
// finance.view_profit, which must not see "Target penjualan" on /settings at all.
export const E2E_OVERVIEW_EMAIL = "overview@e2e.ammari.test";
export const E2E_OVERVIEW_SETTINGS_EMAIL = "overview-settings@e2e.ammari.test";
export const E2E_OVERVIEW_NO_FINANCE_EMAIL = "overview-no-finance@e2e.ammari.test";
const E2E_OVERVIEW_NO_FINANCE_ROLE_KEY = "e2e_overview_no_finance";
export const E2E_SETTINGS_NO_FINANCE_EMAIL = "settings-no-finance@e2e.ammari.test";
const E2E_SETTINGS_NO_FINANCE_ROLE_KEY = "e2e_settings_no_finance";
// Manual WhatsApp orders dated yesterday and the day before (Jakarta), so "Kemarin" (the default
// period) has fixed numbers no other spec touches (every other spec's orders are dated today):
// yesterday 2 counted orders, omzet Rp 500.000 (300.000 + 250.000 - 50.000 voucher, ongkir out),
// HPP Rp 120.000 (one line has unit_cost 0: "HPP belum lengkap untuk 1 item"), one cancelled
// order; the day before 1 order, omzet Rp 250.000, HPP Rp 100.000. Plus one Siap Kirim order 5 days
// ago (Rp 300.000), the oldest to_ship order in the database, so "Perlu tindakan" lists it first as
// late (D10).
// Marketplace import (docs/plans/marketplace-import.md, session 5): an owner-role email for the
// save path (its own OTP throttle: 2 layouts), and a role with exactly orders.import + orders.view
// (no finance.view_profit) for the lock, refusal and no-money checks. One product with two SKUs and
// 20 pcs each; the spec's uploads only ever use these SKUs and order dates in January 2026, as
// Selesai, so no other spec's figures (Ringkasan periods, the oldest Siap Kirim order, Packing)
// move.
export const E2E_IMPORT_EMAIL = "import@e2e.ammari.test";
export const E2E_IMPORT_NO_FINANCE_EMAIL = "import-no-finance@e2e.ammari.test";
// nav-rbac.spec.ts (docs/plans/roles-staff.md, owner answer 6): a staffer on the PREDEFINED
// Packing/Gudang role from migration 0041 (no overview.view), who must land on /packing, not a 403.
export const E2E_LANDING_PACKING_EMAIL = "landing-packing@e2e.ammari.test";
// roles-staff.spec.ts (docs/plans/roles-staff.md S3/S4): their own super_admin and owner, so the
// shared super-admin@/owner@ fixtures' OTP throttle budget is untouched (3 and 2 logins here),
// a Packing/Gudang staffer for the 403 checks, and an Admin Konten for the product-list fix
// (owner answer 5). Invitees are created by the spec itself, one fresh email per test.
export const E2E_ROLES_STAFF_ADMIN_EMAIL = "roles-staff-admin@e2e.ammari.test";
export const E2E_ROLES_STAFF_OWNER_EMAIL = "roles-staff-owner@e2e.ammari.test";
export const E2E_ROLES_STAFF_PACKING_EMAIL = "roles-staff-packing@e2e.ammari.test";
export const E2E_CONTENT_ADMIN_EMAIL = "content-admin@e2e.ammari.test";
// activity-log.spec.ts (docs/plans/activity-log.md): its own super_admin (audit_log.view) and owner
// (no audit_log.view), same "fresh email, clean OTP throttle" reasoning as every fixture above, and
// three audit rows it reads back: a supplier rename by the super_admin, a buyer's card claim whose
// payload carries a token hash (must render redacted), and an entity/action the catalog does not
// know (must render as its raw key).
// tiktok-integration.spec.ts (docs/plans/tiktok-shop-integration.md T2): a super_admin (holds
// integrations.manage and audit_log.view, so it can read its own changes back in Log Aktivitas), and a
// role with settings.manage but not integrations.manage (403 on the page and the callback).
export const E2E_TIKTOK_ADMIN_EMAIL = "tiktok-admin@e2e.ammari.test";
export const E2E_TIKTOK_NO_ACCESS_EMAIL = "tiktok-no-access@e2e.ammari.test";
const E2E_TIKTOK_NO_ACCESS_ROLE_KEY = "e2e_tiktok_settings_only";
// integrations.spec.ts: one role per Integrasi tab, each seeing only its own.
export const E2E_INTEGRATIONS_ONLY_EMAIL = "integrations-only@e2e.ammari.test";
export const E2E_INTEGRATIONS_IMPORT_EMAIL = "integrations-import@e2e.ammari.test";
const E2E_INTEGRATIONS_ONLY_ROLE_KEY = "e2e_integrations_only";
const E2E_INTEGRATIONS_IMPORT_ROLE_KEY = "e2e_integrations_import_only";
// tiktok-sku-mappings.spec.ts (docs/plans/tiktok-shop-integration.md T4): one stored TikTok order
// (snapshot + projection, as the sync would leave it) whose only line has a TikTok SKU with no
// mapping, and the Ammari variant the spec maps it to (E2E_RESERVATION_FREE_SKU, seeded below).
export const E2E_TIKTOK_ORDER_ID = "579000000000000001";
export const E2E_TIKTOK_SKU_ID = "1729000000000000901";
export const E2E_TIKTOK_SELLER_SKU = "E2E-TT-TIDAK-DIKENAL";
// tiktok-apply.spec.ts (docs/plans/tiktok-shop-integration.md T5): two TikTok orders the sync has
// applied (admin order + projection linked, as applyTikTokOrder leaves them): one paid minutes ago,
// still in the buyer's cancel window (not packable, flagged tiktok_on_hold), one paid hours ago
// (packable). Both carry a buyer message. Lines use E2E_RESERVATION_FREE_SKU without a sale
// movement, so the seeded stock other specs count is untouched.
export const E2E_TIKTOK_WAITING_ORDER_ID = "579000000000000101";
export const E2E_TIKTOK_WAITING_ORDER_NO = "ORD-E2E-TIKTOK-TUNGGU";
export const E2E_TIKTOK_READY_ORDER_ID = "579000000000000102";
export const E2E_TIKTOK_READY_ORDER_NO = "ORD-E2E-TIKTOK-SIAP";
export const E2E_TIKTOK_BUYER_MESSAGE = "Tolong bungkus rapi, untuk hadiah";
// tiktok-returns.spec.ts (docs/plans/tiktok-shop-integration.md T6): on its own product
// (E2E_TIKTOK_RETURN_SKU, 5 made, one sale per order below), so no other spec's stock moves:
//   - two shipped TikTok orders whose parcel is on its way back (pending + in transit, one per
//     viewport, each pressed "Retur diterima" once);
//   - one delivered TikTok order with two open requests waiting for the seller: a return due in 3 h
//     (urgent) and a cancellation due in 30 h, so the list order (soonest first) is visible;
//   - one request the rules could not classify (a replacement) on that order.
export const E2E_TIKTOK_RETURN_SKU = "E2E-RETUR-TT-L";
export const E2E_TIKTOK_RETURN_390_ORDER_NO = "ORD-E2E-TT-RETUR-390";
export const E2E_TIKTOK_RETURN_1280_ORDER_NO = "ORD-E2E-TT-RETUR-1280";
export const E2E_TIKTOK_REQUEST_ORDER_NO = "ORD-E2E-TT-MINTA";
export const E2E_TIKTOK_REQUEST_ORDER_ID = "579000000000000201";
// tiktok-finance.spec.ts (docs/plans/tiktok-shop-integration.md T7): one TikTok order applied to admin
// whose fees the sync held (a fee type not in the fee table), one statement whose two transactions
// add up to its settlement, and the payout that paid it. Read only, so both viewports share them.
export const E2E_TIKTOK_FEE_ORDER_ID = "579000000000000301";
export const E2E_TIKTOK_FEE_ORDER_NO = "ORD-E2E-TT-BIAYA";
export const E2E_TIKTOK_UNMAPPED_FEE_TYPE = "fee.e2e_new_fee_amount";
export const E2E_TIKTOK_STATEMENT_ID = "7300000000000000301";
export const E2E_TIKTOK_ADJUSTMENT_TYPE = "GMV_PAYMENT_FOR_ADS";
// accounting-tiktok.spec.ts (docs/plans/tiktok-shop-integration.md T8): Rekonsiliasi "TikTok Shop" on
// fixed December 2026 dates (so the page's date is stable whatever today is): one
// TikTok order with its settled ORDER transaction, the statement and the payout that paid it. The order
// has no stock movement, so the posting run books no M1 for it: (a) shows it as not matching. Pemetaan
// Akun reads T7's adjustment type above (unmapped, ads: 6-1101 suggested). Read only.
export const E2E_TIKTOK_REKON_ORDER_ID = "579000000000000401";
export const E2E_TIKTOK_REKON_ORDER_NO = "ORD-E2E-TT-REKON";
export const E2E_TIKTOK_REKON_STATEMENT_ID = "7300000000000000401";
export const E2E_TIKTOK_REKON_PAYOUT_ID = "7400000000000000401";
// tiktok-backfill.spec.ts (docs/plans/tiktok-shop-integration.md T9): a backfill already read
// (`fetched`), so the preview page has one hand-typed order to enrich (typed with a space, corrected
// on apply), one TikTok order to create, and one hand-typed TikTok order TikTok never returned. Read
// only: the spec never presses "Terapkan riwayat".
export const E2E_TIKTOK_BF_ENRICH_ID = "579000000000000501";
export const E2E_TIKTOK_BF_ENRICH_TYPED = "579000000 000000501";
export const E2E_TIKTOK_BF_ENRICH_ORDER_NO = "ORD-E2E-TT-RIWAYAT";
export const E2E_TIKTOK_BF_CREATE_ID = "579000000000000502";
export const E2E_TIKTOK_BF_LONELY_NUMBER = "579000000000000599";
export const E2E_TIKTOK_BF_LONELY_ORDER_NO = "ORD-E2E-TT-SALAH-KETIK";
// tiktok-stock-sync.spec.ts (docs/plans/tiktok-stock-sync.md S1): listings a read pass would have stored,
// under a disconnected connection row for the fake shop (the spec's connect reuses that row in place, as a
// reconnect), on their own variant (7 pieces, nothing else moves it): one that would change (TikTok 2 → 7),
// one held (product status not updatable), one unmapped (never touched). S2: the held one also carries a
// push TikTok refused (12052393, a promotion lock), for the health block's "SKU yang gagal dikirim".
export const E2E_TIKTOK_STOCK_SKU = "E2E-STOK-TT-M";
export const E2E_TIKTOK_STOCK_CHANGE_SKU_ID = "1729000000000000951";
export const E2E_TIKTOK_STOCK_HELD_SKU_ID = "1729000000000000952";
export const E2E_TIKTOK_STOCK_UNMAPPED_SKU_ID = "1729000000000000953";
export const E2E_TIKTOK_STOCK_UNMAPPED_SELLER_SKU = "E2E-TT-STOK-LAIN";
export const E2E_ACTIVITY_LOG_ADMIN_EMAIL = "activity-log-admin@e2e.ammari.test";
export const E2E_ACTIVITY_LOG_OWNER_EMAIL = "activity-log-owner@e2e.ammari.test";
export const E2E_ACTIVITY_LOG_SUPPLIER_NAME = "E2E Log Supplier Baru";
export const E2E_ACTIVITY_LOG_TOKEN_HASH = "e2e-log-token-hash-must-not-render";
export const E2E_ACTIVITY_LOG_UNKNOWN_ACTION = "e2e_unknown_action";
const E2E_IMPORT_NO_FINANCE_ROLE_KEY = "e2e_import_no_finance";
export const E2E_IMPORT_PRODUCT_NAME = "E2E Gamis Impor";
export const E2E_IMPORT_SKU_M = "E2E-IMPOR-M";
export const E2E_IMPORT_SKU_L = "E2E-IMPOR-L";

export const E2E_OVERVIEW_SKU = "E2E-RINGKASAN-M";
// "Laba setelah biaya platform" (docs/plans/marketplace-import.md §9, session 6): a fixed past day
// no other spec dates anything on, read as a custom range. Counted: a Shopee order with fee rows
// (Rp 250.000, HPP Rp 100.000, fees Rp 4.500 + Rp 3.000), a Shopee order without fee rows (Rp 200.000,
// HPP Rp 80.000: "belum lengkap"), a WhatsApp order (Rp 300.000, HPP Rp 120.000: no platform fee,
// never "belum lengkap"). Not counted: a cancelled Shopee order with a fee row. So omzet Rp 750.000,
// laba kotor Rp 450.000, biaya platform Rp 7.500, laba setelah biaya platform Rp 442.500.
export const E2E_OVERVIEW_FEE_DATE = "2026-03-10";
export const E2E_OVERVIEW_LATE_ORDER_NO = "ORD-E2E-RINGKASAN-LATE";

// Enough rows to force a second page at the real PAGE_SIZE (20) — see apps/admin's
// lib/products/queries.ts. A distinct name prefix keeps this from colliding with anything a
// test itself creates.
export const E2E_PAGINATION_PRODUCT_PREFIX = "E2E Pagination Produk";
const E2E_PAGINATION_PRODUCT_COUNT = 21;

function assertSafeTarget(): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to seed e2e staff fixtures: NODE_ENV is production.");
  }
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) throw new Error("DATABASE_URL is not set");
  const url = new URL(rawUrl);
  const isLocalHost = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  const dbName = url.pathname.replace(/^\//, "");
  // Exact name, not just "is local" — e2e fixtures must land in their own database
  // (ammari_e2e), never the owner's real local `ammari` dev database (see CLAUDE.md's "Local
  // environment safety" rule and docs/SPEC.md).
  if (!isLocalHost || dbName !== "ammari_e2e") {
    throw new Error(
      `Refusing to seed e2e staff fixtures: derived target is "${url.hostname}${url.pathname}". ` +
        `e2e only ever runs against host localhost/127.0.0.1, database "ammari_e2e". Check DATABASE_URL.`,
    );
  }
}

// paid-from.spec.ts (docs/plans/books-from-october.md S3, "Dibayar dari"): one owner per viewport
// (each its own OTP throttle) and, per viewport, records only this spec changes: a legacy purchase
// dated 8 Oct 2026 (before Bank Ammari opened) with 0067's backfill default, a paid manual order
// with no payment record, and a TikTok payout in an open month. Plus, shared and read only, an
// expense and a payout in a CLOSED month (March 2025: no other spec uses it, nothing posts there).
export const E2E_PAID_FROM_EMAILS = { "390": "paid-from-390@e2e.ammari.test", "1280": "paid-from-1280@e2e.ammari.test" } as const;
export const E2E_PAID_FROM_CLOSED_EXPENSE_NO = "BYA-202503-901";
export const E2E_PAID_FROM_CLOSED_PAYOUT_LAST4 = "7000";
export const E2E_PAID_FROM = {
  "390": { legacyFabric: "E2E Katun Lama Dibayar 390", orderNo: "ORD-E2E-PRIVE-390", payoutLast4: "7390" },
  "1280": { legacyFabric: "E2E Katun Lama Dibayar 1280", orderNo: "ORD-E2E-PRIVE-1280", payoutLast4: "7128" },
} as const;

// legacy-purchase-attachments.spec.ts (books-from-october.md S9): one legacy purchase per viewport,
// seeded with no attachment. Dated after 1 Oct 2026, so it adds nothing to Saldo awal's proposal.
export const E2E_LEGACY_ATTACHMENTS = {
  "390": { fabric: "ZZ E2E Katun Lama Lampiran 390", email: "legacy-attachments-390@e2e.ammari.test" },
  "1280": { fabric: "ZZ E2E Katun Lama Lampiran 1280", email: "legacy-attachments-1280@e2e.ammari.test" },
} as const;
export const E2E_LEGACY_ATTACHMENTS_NO_FINANCE_EMAIL = "legacy-attachments-no-finance@e2e.ammari.test";

// visitors.spec.ts (docs/plans/visitor-analytics.md S5): "Pengunjung". Rollup rows are seeded for
// yesterday and the day before (Jakarta), so the default "7 hari" range has fixed numbers; nothing
// else writes analytics rows and ammari_e2e is truncated on every run. The owner holds analytics.view
// (migration 0083); the other role has overview.view only and must be refused.
// One owner per layout: each test logs in once, and a second email keeps the OTP throttle budget apart.
export const E2E_VISITORS_EMAILS = { "390": "visitors-390@e2e.ammari.test", "1280": "visitors-1280@e2e.ammari.test" } as const;
export const E2E_VISITORS_FORBIDDEN_EMAIL = "visitors-forbidden@e2e.ammari.test";
const E2E_VISITORS_FORBIDDEN_ROLE_KEY = "e2e_visitors_forbidden";
export const E2E_VISITORS_PRODUCT_NAME = "E2E Gamis Ringkasan";

export default async function globalSetup(): Promise<() => Promise<void>> {
  // Loaded here, and @ammari/db imported dynamically below (not statically at module top) —
  // @ammari/db/client.ts reads DATABASE_URL at import time, so a static import would evaluate
  // (and throw) before this line ever ran, since ESM import declarations are hoisted ahead of
  // any other top-level code in this module.
  if (existsSync(".env")) process.loadEnvFile(".env");

  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to seed e2e staff fixtures: NODE_ENV is production.");
  }
  const baseUrl = process.env.DATABASE_URL;
  if (!baseUrl) throw new Error("DATABASE_URL is not set");

  // Repoints process.env.DATABASE_URL at ammari_e2e using ONLY plain URL math — no import of
  // anything in @ammari/db yet. This has to happen BEFORE the very first import of
  // @ammari/db/test-e2e-db below: that module transitively imports ../src/client.ts, which
  // reads DATABASE_URL at module EVALUATION time (a top-level `const`) and gets cached by
  // Node's module system — if that first evaluation saw the real dev database's URL, every
  // later `@ammari/db` import in this same process (including the one further down, used to
  // seed the staff fixtures) would keep returning that same wrongly-pointed, already-cached
  // `db` singleton, silently writing e2e fixtures into the owner's real database. (This exact
  // bug shipped once already — see the cleanup note in this session's final report.)
  const e2eUrl = new URL(baseUrl);
  e2eUrl.pathname = "/ammari_e2e";
  const isLocalHost = e2eUrl.hostname === "localhost" || e2eUrl.hostname === "127.0.0.1";
  if (!isLocalHost) {
    throw new Error(`Refusing to seed e2e staff fixtures against non-local host "${e2eUrl.hostname}".`);
  }
  process.env.DATABASE_URL = e2eUrl.toString();

  // Creates (if needed), migrates, and baseline-seeds ammari_e2e. `baseUrl` is passed explicitly
  // (not read from process.env, which is already repointed above) so it can still connect to
  // the original database to issue CREATE DATABASE.
  const { ensureE2eDatabase } = await import("@ammari/db/test-e2e-db");
  await ensureE2eDatabase(baseUrl);
  assertSafeTarget();

  const { and, eq, inArray, notInArray } = await import("drizzle-orm");
  const { db } = await import("@ammari/db");
  const {
    roles,
    permissions,
    rolePermissions,
    staffUsers,
    authEmailThrottle,
    staffAuthRateLimits,
    fabrics,
    fabricColors,
    products,
    productVariants,
    stockMovements,
    orders,
    orderItems,
    orderManualPayments,
    orderChannelFees,
    payments,
    stockReservations,
    auditLog,
    suppliers,
    privateFiles,
    businessExpenses,
    expenseCategories,
    expenseItems,
    salesGoal,
    purchases,
    purchaseItems,
    accessories,
    costComponents,
    productionBatches,
    productionBatchCosts,
    fabricStockMovements,
    supplierPayments,
    customers,
    customerAuthUsers,
    thankYouCards,
    vouchers,
    tiktokOrderSnapshots,
    tiktokOrders,
    tiktokReturns,
    tiktokFinanceSnapshots,
    tiktokStatements,
    tiktokStatementTransactions,
    tiktokPayouts,
    tiktokOrderFees,
    tiktokBackfills,
    tiktokSkuMappings,
    tiktokShopConnections,
    tiktokListingSkus,
    TIKTOK_BACKFILL_FLOOR,
    legacyPurchaseFunding,
    fiscalPeriods,
    analyticsDaily,
    analyticsDailyDevices,
    analyticsDailyLocations,
    analyticsDailyPages,
    analyticsDailyProducts,
    analyticsDailySources,
  } = await import("@ammari/db/schema");
  const { OWNER_ROLE_KEY, SUPER_ADMIN_ROLE_KEY } = await import("@ammari/db/rbac");

  async function ensureStaffFixture(email: string, name: string, roleKey: string): Promise<void> {
    const [role] = await db.select({ id: roles.id }).from(roles).where(eq(roles.key, roleKey)).limit(1);
    if (!role) {
      throw new Error(`role "${roleKey}" is not seeded — run "pnpm --filter @ammari/db db:seed" first`);
    }
    // onConflictDoNothing, not check-then-write (CLAUDE.md) — idempotent across repeated runs.
    await db
      .insert(staffUsers)
      .values({ name, email, roleId: role.id })
      .onConflictDoNothing({ target: staffUsers.email });
  }

  /** Non-system role holding exactly `permissionKeys` — same insert-then-prune pattern as
   * packages/db/src/seed.ts's upsertSystemRole, so it stays race-safe across repeated runs. */
  async function ensureLimitedRole(roleKey: string, permissionKeys: readonly string[]): Promise<string> {
    const [role] = await db
      .insert(roles)
      .values({ key: roleKey, name: roleKey, isSystem: false })
      .onConflictDoUpdate({ target: roles.key, set: { name: roleKey } })
      .returning();
    if (!role) throw new Error(`failed to upsert role "${roleKey}"`);

    const permissionRows = await db.select({ id: permissions.id }).from(permissions).where(inArray(permissions.key, permissionKeys));
    const desiredIds = permissionRows.map((row) => row.id);
    if (desiredIds.length > 0) {
      await db
        .insert(rolePermissions)
        .values(desiredIds.map((permissionId) => ({ roleId: role.id, permissionId })))
        .onConflictDoNothing({ target: [rolePermissions.roleId, rolePermissions.permissionId] });
    }
    // Prune anything beyond the desired set (e.g. a previous run of this fixture with different
    // permissions) — insert-then-prune, not delete-then-insert, so this stays race-safe.
    await db
      .delete(rolePermissions)
      .where(
        desiredIds.length > 0
          ? and(eq(rolePermissions.roleId, role.id), notInArray(rolePermissions.permissionId, desiredIds))
          : eq(rolePermissions.roleId, role.id),
      );
    return role.id;
  }

  await ensureStaffFixture(E2E_SUPER_ADMIN_EMAIL, "E2E Super Admin", SUPER_ADMIN_ROLE_KEY);
  await ensureStaffFixture(E2E_OWNER_EMAIL, "E2E Owner", OWNER_ROLE_KEY);

  await ensureLimitedRole(E2E_LIMITED_ROLE_KEY, ["products.manage"]);
  await ensureStaffFixture(E2E_PRODUCTS_NO_FINANCE_EMAIL, "E2E Products (no finance)", E2E_LIMITED_ROLE_KEY);

  await ensureLimitedRole(E2E_PRODUCTION_STOCK_ROLE_KEY, [
    "products.manage",
    "production.manage",
    "stock.view",
    "stock.adjust",
    "finance.view_profit",
    "inventory.view",
    "inventory.manage",
    // Since purchase documents (docs/plans/suppliers-goods-receipt.md S3) raw-material stock only
    // arrives through a goods receipt, which needs its own key (D10).
    "inventory.receive",
  ]);
  await ensureStaffFixture(E2E_PRODUCTION_STOCK_EMAIL, "E2E Production & Stock", E2E_PRODUCTION_STOCK_ROLE_KEY);

  await ensureLimitedRole(E2E_ORDERS_ROLE_KEY, [
    "products.manage",
    "production.manage",
    "stock.view",
    "stock.adjust",
    "finance.view_profit",
    "inventory.view",
    "inventory.manage",
    // Since purchase documents (docs/plans/suppliers-goods-receipt.md S3) raw-material stock only
    // arrives through a goods receipt, which needs its own key (D10).
    "inventory.receive",
    "orders.view",
    "orders.manage",
  ]);
  await ensureStaffFixture(E2E_ORDERS_EMAIL, "E2E Orders", E2E_ORDERS_ROLE_KEY);
  await ensureStaffFixture(E2E_STOCK_RESERVATIONS_EMAIL, "E2E Stock Reservations", E2E_ORDERS_ROLE_KEY);
  await ensureStaffFixture(E2E_SKU_LIST_EMAIL, "E2E SKU List", E2E_ORDERS_ROLE_KEY);

  await ensureLimitedRole(E2E_PACKING_ROLE_KEY, [
    "products.manage",
    "production.manage",
    "stock.view",
    "stock.adjust",
    "finance.view_profit",
    "inventory.view",
    "inventory.manage",
    // Since purchase documents (docs/plans/suppliers-goods-receipt.md S3) raw-material stock only
    // arrives through a goods receipt, which needs its own key (D10).
    "inventory.receive",
    "orders.view",
    "orders.manage",
    "packing.print_cards",
  ]);
  await ensureStaffFixture(E2E_PACKING_EMAIL, "E2E Packing", E2E_PACKING_ROLE_KEY);
  await ensureStaffFixture(E2E_CHECKOUT_ORDERS_EMAIL, "E2E Checkout Orders", E2E_PACKING_ROLE_KEY);
  await ensureStaffFixture(E2E_PACKING_PRINT_EMAIL, "E2E Packing Print", E2E_PACKING_ROLE_KEY);
  await ensureStaffFixture(E2E_PACKING_PRINT_WEBKIT_EMAIL, "E2E Packing Print WebKit", E2E_PACKING_ROLE_KEY);
  await ensureStaffFixture(E2E_PACKING_STICKERS_EMAIL, "E2E Packing Stickers", E2E_PACKING_ROLE_KEY);
  await ensureStaffFixture(E2E_PRODUCT_HIGHLIGHTS_EMAIL, "E2E Product Highlights", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_STOREFRONT_EMAIL, "E2E Storefront", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_VARIANT_PHOTOS_EMAIL, "E2E Variant Photos", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_FRESH_AFTER_SAVE_EMAIL, "E2E Fresh After Save", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_PRODUCT_DISCOUNT_EMAIL, "E2E Product Discount", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_PRODUCT_TYPES_EMAIL, "E2E Product Types", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_PRODUCT_STEPPER_EMAIL, "E2E Product Stepper", OWNER_ROLE_KEY);

  await ensureLimitedRole(E2E_SUPPLIERS_ROLE_KEY, ["inventory.view", "inventory.manage"]);
  await ensureStaffFixture(E2E_SUPPLIERS_EMAIL, "E2E Suppliers", E2E_SUPPLIERS_ROLE_KEY);
  await ensureStaffFixture(E2E_PAYMENTS_NO_FINANCE_EMAIL, "E2E Payments (no finance)", E2E_SUPPLIERS_ROLE_KEY);
  await ensureStaffFixture(E2E_SUPPLIER_PAYMENTS_EMAIL, "E2E Supplier Payments", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_PRODUCTION_PAYMENTS_EMAIL, "E2E Production Payments", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_FABRIC_COLOUR_EMAIL, "E2E Fabric Colour", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_SCOPED_COSTS_EMAIL, "E2E Scoped Costs", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_DELIVERED_COSTING_EMAIL, "E2E Delivered Costing", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_DEFECT_SALE_EMAIL, "E2E Defect Sale", OWNER_ROLE_KEY);
  await ensureLimitedRole(E2E_PRODUCTION_NO_FINANCE_ROLE_KEY, ["production.manage"]);
  await ensureStaffFixture(E2E_PRODUCTION_PAYMENTS_NO_FINANCE_EMAIL, "E2E Production Payments (no finance)", E2E_PRODUCTION_NO_FINANCE_ROLE_KEY);
  await ensureStaffFixture(E2E_EXPENSES_EMAIL, "E2E Keuangan", "finance");
  await ensureStaffFixture(E2E_EXPENSES_CS_EMAIL, "E2E CS", "customer_service");
  await ensureStaffFixture(E2E_EXPENSE_CATEGORIES_EMAIL, "E2E Kategori Biaya", "finance");
  await ensureStaffFixture(E2E_EXPENSE_CATEGORIES_CS_EMAIL, "E2E CS Kategori Biaya", "customer_service");
  await ensureStaffFixture(E2E_ADS_EMAIL, "E2E Iklan", "finance");
  await ensureStaffFixture(E2E_ATTACHMENTS_EMAILS["390"], "E2E Lampiran 390", "finance");
  await ensureStaffFixture(E2E_ATTACHMENTS_EMAILS["1280"], "E2E Lampiran 1280", "finance");
  await ensureStaffFixture(E2E_EXPENSE_REDIRECTS_EMAIL, "E2E Pengalihan Biaya", "finance");

  await ensureLimitedRole(E2E_PURCHASES_ROLE_KEY, [
    "products.manage",
    "finance.view_profit",
    "inventory.view",
    "inventory.manage",
    "inventory.receive",
  ]);
  await ensureStaffFixture(E2E_PURCHASES_EMAIL, "E2E Purchases", E2E_PURCHASES_ROLE_KEY);
  await ensureStaffFixture(E2E_RECEIPTS_EMAIL, "E2E Receipts", E2E_PURCHASES_ROLE_KEY);

  await ensureLimitedRole(E2E_DEFECTS_ROLE_KEY, [
    "products.manage",
    "production.manage",
    "stock.view",
    "stock.adjust",
    "finance.view_profit",
    "inventory.view",
    "inventory.manage",
    "inventory.receive",
  ]);
  await ensureStaffFixture(E2E_DEFECTS_EMAIL, "E2E Defects", E2E_DEFECTS_ROLE_KEY);
  await ensureStaffFixture(E2E_DISPOSITIONS_EMAIL, "E2E Dispositions", E2E_DEFECTS_ROLE_KEY);

  await ensureStaffFixture(E2E_LOGIN_OTP_EMAIL, "E2E Login OTP", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_LOGIN_OTP_MOBILE_EMAIL, "E2E Login OTP Mobile", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_LOGIN_OTP_RESEND_EMAIL, "E2E Login OTP Resend", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_LOGIN_OTP_EXPIRY_EMAIL, "E2E Login OTP Expiry", OWNER_ROLE_KEY);

  await ensureStaffFixture(E2E_IMPORT_EMAIL, "E2E Import", OWNER_ROLE_KEY);
  await ensureLimitedRole(E2E_IMPORT_NO_FINANCE_ROLE_KEY, ["orders.import", "orders.view"]);
  await ensureStaffFixture(E2E_IMPORT_NO_FINANCE_EMAIL, "E2E Import (no finance)", E2E_IMPORT_NO_FINANCE_ROLE_KEY);
  await ensureStaffFixture(E2E_LANDING_PACKING_EMAIL, "E2E Landing (Packing/Gudang)", "packing_warehouse");
  await ensureStaffFixture(E2E_ROLES_STAFF_ADMIN_EMAIL, "E2E Peran Super Admin", SUPER_ADMIN_ROLE_KEY);
  await ensureStaffFixture(E2E_ROLES_STAFF_OWNER_EMAIL, "E2E Peran Owner", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_ROLES_STAFF_PACKING_EMAIL, "E2E Peran Packing", "packing_warehouse");
  await ensureStaffFixture(E2E_CONTENT_ADMIN_EMAIL, "E2E Admin Konten", "content_admin");
  await ensureStaffFixture(E2E_ACTIVITY_LOG_ADMIN_EMAIL, "E2E Log Super Admin", SUPER_ADMIN_ROLE_KEY);
  await ensureStaffFixture(E2E_ACTIVITY_LOG_OWNER_EMAIL, "E2E Log Owner", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_TIKTOK_ADMIN_EMAIL, "E2E TikTok Super Admin", SUPER_ADMIN_ROLE_KEY);
  await ensureLimitedRole(E2E_TIKTOK_NO_ACCESS_ROLE_KEY, ["settings.manage", "finance.view_profit"]);
  await ensureStaffFixture(E2E_TIKTOK_NO_ACCESS_EMAIL, "E2E TikTok Tanpa Akses", E2E_TIKTOK_NO_ACCESS_ROLE_KEY);
  await ensureLimitedRole(E2E_INTEGRATIONS_ONLY_ROLE_KEY, ["integrations.manage"]);
  await ensureStaffFixture(E2E_INTEGRATIONS_ONLY_EMAIL, "E2E Integrasi TikTok", E2E_INTEGRATIONS_ONLY_ROLE_KEY);
  await ensureLimitedRole(E2E_INTEGRATIONS_IMPORT_ROLE_KEY, ["orders.import"]);
  await ensureStaffFixture(E2E_INTEGRATIONS_IMPORT_EMAIL, "E2E Integrasi Shopee", E2E_INTEGRATIONS_IMPORT_ROLE_KEY);
  {
    // ammari_e2e is TRUNCATEd above on every run, so these rows are always fresh and inside the
    // page's default last-7-days range.
    const [logAdmin] = await db.select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.email, E2E_ACTIVITY_LOG_ADMIN_EMAIL)).limit(1);
    if (!logAdmin) throw new Error("activity log admin fixture missing");
    const [supplier] = await db
      .insert(suppliers)
      .values({ name: E2E_ACTIVITY_LOG_SUPPLIER_NAME })
      .onConflictDoUpdate({ target: suppliers.name, set: { name: E2E_ACTIVITY_LOG_SUPPLIER_NAME } })
      .returning();
    if (!supplier) throw new Error("failed to upsert the activity log supplier fixture");
    const cardId = crypto.randomUUID();
    await db.insert(auditLog).values([
      {
        actorStaffUserId: logAdmin.id,
        action: "update",
        entityType: "supplier",
        entityId: supplier.id,
        before: { id: supplier.id, name: "E2E Log Supplier Lama", isActive: true, notes: null },
        after: { id: supplier.id, name: E2E_ACTIVITY_LOG_SUPPLIER_NAME, isActive: true, notes: null },
      },
      {
        actorStaffUserId: null,
        action: "claim",
        entityType: "thank_you_card",
        entityId: cardId,
        before: { id: cardId, status: "active", tokenHash: E2E_ACTIVITY_LOG_TOKEN_HASH, stickerCode: "E2E-LOG-1" },
        after: { id: cardId, status: "claimed", tokenHash: E2E_ACTIVITY_LOG_TOKEN_HASH, stickerCode: "E2E-LOG-1" },
      },
      { actorStaffUserId: null, action: E2E_ACTIVITY_LOG_UNKNOWN_ACTION, entityType: "e2e_widget", entityId: "widget-1" },
    ]);
  }

  {
    // A TikTok order with an unmapped SKU (T4). ammari_e2e is truncated on every run.
    const payload = {
      id: E2E_TIKTOK_ORDER_ID,
      status: "AWAITING_SHIPMENT",
      update_time: 1764200200,
      payment: { currency: "IDR", sub_total: "259000", total_amount: "259000" },
      line_items: [{ id: "e2e-li-1", sku_id: E2E_TIKTOK_SKU_ID, product_id: "1729000000000000900", seller_sku: E2E_TIKTOK_SELLER_SKU, product_name: "Gamis E2E TikTok", sku_name: "Hitam, L", original_price: "259000" }],
    };
    const [snapshot] = await db
      .insert(tiktokOrderSnapshots)
      .values({ tiktokOrderId: E2E_TIKTOK_ORDER_ID, updateTime: new Date(1764200200 * 1000), contentSha256: "0".repeat(64), payload, source: "poll" })
      .returning({ id: tiktokOrderSnapshots.id });
    if (!snapshot) throw new Error("failed to insert the TikTok snapshot fixture");
    await db.insert(tiktokOrders).values({ tiktokOrderId: E2E_TIKTOK_ORDER_ID, status: "AWAITING_SHIPMENT", latestUpdateTime: new Date(1764200200 * 1000), latestSnapshotId: snapshot.id, paidTime: new Date(1764200100 * 1000) });
  }

  await ensureStaffFixture(E2E_OVERVIEW_EMAIL, "E2E Overview", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_OVERVIEW_SETTINGS_EMAIL, "E2E Overview Settings", OWNER_ROLE_KEY);
  await ensureLimitedRole(E2E_OVERVIEW_NO_FINANCE_ROLE_KEY, ["overview.view", "orders.view", "stock.view", "inventory.view", "production.manage"]);
  await ensureStaffFixture(E2E_OVERVIEW_NO_FINANCE_EMAIL, "E2E Overview (no finance)", E2E_OVERVIEW_NO_FINANCE_ROLE_KEY);
  await ensureLimitedRole(E2E_SETTINGS_NO_FINANCE_ROLE_KEY, ["overview.view", "settings.manage"]);
  await ensureStaffFixture(E2E_SETTINGS_NO_FINANCE_EMAIL, "E2E Settings (no finance)", E2E_SETTINGS_NO_FINANCE_ROLE_KEY);

  const [paginationFabric] = await db
    .insert(fabrics)
    .values({ name: "E2E Pagination Fabric" })
    .onConflictDoNothing()
    .returning({ id: fabrics.id });
  const paginationFabricId =
    paginationFabric?.id ??
    (await db.select({ id: fabrics.id }).from(fabrics).where(eq(fabrics.name, "E2E Pagination Fabric")).limit(1))[0]?.id;
  if (!paginationFabricId) throw new Error("failed to seed the e2e pagination fixture fabric");

  for (let i = 0; i < E2E_PAGINATION_PRODUCT_COUNT; i += 1) {
    const suffix = String(i).padStart(2, "0");
    await db
      .insert(products)
      .values({
        name: `${E2E_PAGINATION_PRODUCT_PREFIX} ${suffix}`,
        code: `E2EPAGINATION${suffix}`,
        slug: `e2e-pagination-produk-${suffix}`,
        fabricId: paginationFabricId,
        closure: "front_zip",
        sizeMode: "sized",
        basePrice: 100_000,
      })
      .onConflictDoNothing({ target: products.slug });
  }
  await db
    .insert(products)
    .values({
      name: E2E_UNWEIGHED_PUBLISHED_PRODUCT_NAME,
      code: "E2ETANPABERAT",
      slug: "e2e-gamis-tanpa-berat",
      fabricId: paginationFabricId,
      closure: "front_zip",
      sizeMode: "sized",
      basePrice: 269_000,
      isPublishedOnStorefront: true,
    })
    .onConflictDoNothing({ target: products.slug });

  for (const [viewport, name] of Object.entries(E2E_DEACTIVATE_PUBLISHED_PRODUCT_NAMES)) {
    await db
      .insert(products)
      .values({
        name,
        code: `E2ENONAKTIFKAN${viewport.replace("px", "")}`,
        slug: `e2e-gamis-nonaktifkan-${viewport.replace("px", "")}`,
        fabricId: paginationFabricId,
        closure: "front_zip",
        sizeMode: "sized",
        basePrice: 269_000,
        shippingWeightGrams: 600,
        isPublishedOnStorefront: true,
      })
      .onConflictDoNothing({ target: products.slug });
  }

  // ammari_e2e is truncated at the start of every run (ensureE2eDatabase), so these are plain
  // inserts. Shaped like what web checkout writes (orders_checkout_fields_check): 5 physical pcs,
  // 2 held for 75 minutes, plus an expired hold that must not count.
  await db.transaction(async (tx) => {
    const [fabric] = await tx.insert(fabrics).values({ name: "E2E Dipesan Fabric" }).returning({ id: fabrics.id });
    if (!fabric) throw new Error("failed to seed the e2e reservation fabric");
    const [color] = await tx.insert(fabricColors).values({ fabricId: fabric.id, name: "Mocca" }).returning({ id: fabricColors.id });
    if (!color) throw new Error("failed to seed the e2e reservation colour");
    const [product] = await tx
      .insert(products)
      .values({
        name: E2E_RESERVATION_PRODUCT_NAME,
        code: "E2EDIPESAN",
        slug: "e2e-gamis-dipesan",
        fabricId: fabric.id,
        closure: "front_zip",
        sizeMode: "sized",
        basePrice: 259_000,
      })
      .returning({ id: products.id, closure: products.closure });
    if (!product) throw new Error("failed to seed the e2e reservation product");
    const variantBase = { productId: product.id, fabricId: fabric.id, fabricColorId: color.id, closure: product.closure };
    await tx.insert(productVariants).values([
      { ...variantBase, sku: E2E_RESERVATION_HELD_SKU, size: "M" },
      { ...variantBase, sku: E2E_RESERVATION_FREE_SKU, size: "L" },
    ]);
    await tx.insert(stockMovements).values([
      { sku: E2E_RESERVATION_HELD_SKU, qty: 5, valueAmount: 500_000, type: "production", refType: "manual" },
      { sku: E2E_RESERVATION_FREE_SKU, qty: 3, valueAmount: 300_000, type: "production", refType: "manual" },
    ]);

    // T5: two applied TikTok orders (see E2E_TIKTOK_WAITING_ORDER_ID).
    for (const fixture of [
      { tiktokOrderId: E2E_TIKTOK_WAITING_ORDER_ID, orderNo: E2E_TIKTOK_WAITING_ORDER_NO, paidAgoMs: 5 * 60_000, flags: ["tiktok_on_hold" as const] },
      { tiktokOrderId: E2E_TIKTOK_READY_ORDER_ID, orderNo: E2E_TIKTOK_READY_ORDER_NO, paidAgoMs: 3 * 60 * 60_000, flags: [] },
    ]) {
      const paidTime = new Date(Date.now() - fixture.paidAgoMs);
      const updateTime = new Date(Math.floor(Date.now() / 1000) * 1000);
      const [order] = await tx
        .insert(orders)
        .values({
          channelId: "tiktok",
          orderNo: fixture.orderNo,
          channelOrderNo: fixture.tiktokOrderId,
          status: "to_ship",
          orderDate: paidTime,
          subtotalAmount: 259_000,
          shippingAmount: 0,
          discountAmount: 0,
          totalAmount: 259_000,
          needsAttention: fixture.flags,
          channelStatus: "AWAITING_SHIPMENT",
          channelSyncedAt: updateTime,
        })
        .returning({ id: orders.id });
      if (!order) throw new Error("failed to seed a TikTok order");
      await tx.insert(orderItems).values({ orderId: order.id, sku: E2E_RESERVATION_FREE_SKU, qty: 1, unitPrice: 259_000, unitCost: 100_000 });
      const payload = {
        id: fixture.tiktokOrderId,
        status: "AWAITING_SHIPMENT",
        update_time: Math.floor(updateTime.getTime() / 1000),
        payment: { currency: "IDR", sub_total: "259000", seller_discount: "0", total_amount: "259000" },
        line_items: [{ id: `${fixture.tiktokOrderId}-li`, sku_id: `${fixture.tiktokOrderId}-sku`, seller_sku: E2E_RESERVATION_FREE_SKU, product_name: "Gamis E2E TikTok", original_price: "259000" }],
      };
      const [snapshot] = await tx
        .insert(tiktokOrderSnapshots)
        .values({ tiktokOrderId: fixture.tiktokOrderId, updateTime, contentSha256: "1".repeat(64), payload, source: "poll" })
        .returning({ id: tiktokOrderSnapshots.id });
      if (!snapshot) throw new Error("failed to seed a TikTok snapshot");
      await tx.insert(tiktokOrders).values({
        tiktokOrderId: fixture.tiktokOrderId,
        orderId: order.id,
        status: "AWAITING_SHIPMENT",
        latestUpdateTime: updateTime,
        latestSnapshotId: snapshot.id,
        paidTime,
        isOnHoldOrder: false,
        applyState: "applied",
        appliedUpdateTime: updateTime,
        buyerMessage: E2E_TIKTOK_BUYER_MESSAGE,
      });
    }

    // T9: a fetched backfill (see E2E_TIKTOK_BF_ENRICH_ID). Its range is synthetic (inside December
    // 2026, whatever today is) since the floor CHECK refuses anything before 1 Dec 2026.
    {
      const [tiktokAdmin] = await tx.select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.email, E2E_TIKTOK_ADMIN_EMAIL)).limit(1);
      if (!tiktokAdmin) throw new Error("TikTok admin fixture missing");
      const from = TIKTOK_BACKFILL_FLOOR;
      const until = new Date(from.getTime() + 10 * 86_400_000);
      const [backfill] = await tx
        .insert(tiktokBackfills)
        .values({
          fromTime: from,
          untilTime: until,
          state: "fetched",
          ordersDoneUntil: until,
          returnsDoneUntil: until,
          cancellationsDoneUntil: until,
          statementsDoneUntil: until,
          paymentsDoneUntil: until,
          requestedByStaffUserId: tiktokAdmin.id,
          requestedAt: until,
          fetchedAt: until,
        })
        .returning({ id: tiktokBackfills.id });
      if (!backfill) throw new Error("failed to seed the TikTok backfill");
      const shippedAt = new Date(from.getTime() + 2 * 86_400_000);
      const [typed] = await tx
        .insert(orders)
        .values({ channelId: "tiktok", orderNo: E2E_TIKTOK_BF_ENRICH_ORDER_NO, channelOrderNo: E2E_TIKTOK_BF_ENRICH_TYPED, status: "shipped", orderDate: from, subtotalAmount: 259_000, shippingAmount: 0, discountAmount: 0, totalAmount: 259_000, createdByStaffUserId: tiktokAdmin.id })
        .returning({ id: orders.id });
      await tx.insert(orderItems).values({ orderId: typed!.id, sku: E2E_RESERVATION_FREE_SKU, qty: 1, unitPrice: 259_000, unitCost: 100_000 });
      await tx
        .insert(orders)
        .values({ channelId: "tiktok", orderNo: E2E_TIKTOK_BF_LONELY_ORDER_NO, channelOrderNo: E2E_TIKTOK_BF_LONELY_NUMBER, status: "shipped", orderDate: shippedAt, subtotalAmount: 259_000, shippingAmount: 0, discountAmount: 0, totalAmount: 259_000, createdByStaffUserId: tiktokAdmin.id });
      for (const fixture of [
        { id: E2E_TIKTOK_BF_ENRICH_ID, status: "COMPLETED" },
        { id: E2E_TIKTOK_BF_CREATE_ID, status: "IN_TRANSIT" },
      ]) {
        const updateTime = new Date(shippedAt.getTime() + 3600_000);
        const seconds = (date: Date) => Math.floor(date.getTime() / 1000);
        const payload = {
          id: fixture.id,
          status: fixture.status,
          create_time: seconds(from),
          paid_time: seconds(from),
          update_time: seconds(updateTime),
          collection_time: seconds(shippedAt),
          payment: { currency: "IDR", sub_total: "259000", seller_discount: "0", total_amount: "259000" },
          line_items: [{ id: `${fixture.id}-li`, sku_id: `${fixture.id}-sku`, seller_sku: E2E_RESERVATION_FREE_SKU, product_name: "Gamis E2E TikTok", original_price: "259000" }],
        };
        await tx.insert(tiktokSkuMappings).values({ tiktokSkuId: `${fixture.id}-sku`, variantSku: E2E_RESERVATION_FREE_SKU, sellerSku: E2E_RESERVATION_FREE_SKU, source: "auto_seller_sku" });
        const [snapshot] = await tx
          .insert(tiktokOrderSnapshots)
          .values({ tiktokOrderId: fixture.id, updateTime, contentSha256: "5".repeat(64), payload, source: "backfill" })
          .returning({ id: tiktokOrderSnapshots.id });
        await tx.insert(tiktokOrders).values({ tiktokOrderId: fixture.id, status: fixture.status, latestUpdateTime: updateTime, latestSnapshotId: snapshot!.id, paidTime: from, collectionTime: shippedAt, backfillId: backfill.id });
      }
    }

    // Stock sync S1 (see E2E_TIKTOK_STOCK_SKU). Shop id and cipher are the fake's (commerce/tiktok/fake.ts).
    {
      const [stockFabric] = await tx.insert(fabrics).values({ name: "E2E Stok TikTok Fabric" }).returning({ id: fabrics.id });
      const [stockColor] = await tx.insert(fabricColors).values({ fabricId: stockFabric!.id, name: "Hitam" }).returning({ id: fabricColors.id });
      const [stockProduct] = await tx
        .insert(products)
        .values({ name: "E2E Gamis Stok TikTok", code: "E2ESTOKTT", slug: "e2e-gamis-stok-tiktok", fabricId: stockFabric!.id, closure: "front_zip", sizeMode: "sized", basePrice: 259_000 })
        .returning({ id: products.id, closure: products.closure });
      await tx.insert(productVariants).values({ productId: stockProduct!.id, fabricId: stockFabric!.id, fabricColorId: stockColor!.id, closure: stockProduct!.closure, sku: E2E_TIKTOK_STOCK_SKU, size: "M" });
      await tx.insert(stockMovements).values({ sku: E2E_TIKTOK_STOCK_SKU, qty: 7, valueAmount: 700_000, type: "production", refType: "manual" });
      const [connection] = await tx
        .insert(tiktokShopConnections)
        .values({ shopId: "7000000000000000001", shopCipher: "ROW_e2e_cipher", shopName: "Ammari E2E", region: "ID", status: "disconnected", tokenKeyVersion: 1, connectedAt: new Date() })
        .returning({ id: tiktokShopConnections.id });
      await tx.insert(tiktokSkuMappings).values([
        { tiktokSkuId: E2E_TIKTOK_STOCK_CHANGE_SKU_ID, tiktokProductId: "1729000000000000950", sellerSku: E2E_TIKTOK_STOCK_SKU, variantSku: E2E_TIKTOK_STOCK_SKU, source: "auto_seller_sku" },
        { tiktokSkuId: E2E_TIKTOK_STOCK_HELD_SKU_ID, tiktokProductId: "1729000000000000960", sellerSku: E2E_TIKTOK_STOCK_SKU, variantSku: E2E_TIKTOK_STOCK_SKU, source: "auto_seller_sku" },
      ]);
      const readAt = new Date();
      const listing = { connectionId: connection!.id, readAt, warehouseId: "7000000000000000777" };
      await tx.insert(tiktokListingSkus).values([
        { ...listing, tiktokSkuId: E2E_TIKTOK_STOCK_CHANGE_SKU_ID, tiktokProductId: "1729000000000000950", productStatus: "ACTIVATE", productTitle: "Gamis Stok TikTok", skuLabel: "Hitam · M", sellerSku: E2E_TIKTOK_STOCK_SKU, variantSku: E2E_TIKTOK_STOCK_SKU, tiktokQuantity: 2 },
        { ...listing, tiktokSkuId: E2E_TIKTOK_STOCK_HELD_SKU_ID, tiktokProductId: "1729000000000000960", productStatus: "PLATFORM_DEACTIVATED", productTitle: "Gamis Stok Lama", skuLabel: "Hitam · M", sellerSku: E2E_TIKTOK_STOCK_SKU, variantSku: E2E_TIKTOK_STOCK_SKU, tiktokQuantity: 1, holdReason: "status_not_updatable", lastPushErrorCode: "12052393", lastPushErrorAt: readAt },
        { ...listing, tiktokSkuId: E2E_TIKTOK_STOCK_UNMAPPED_SKU_ID, tiktokProductId: "1729000000000000970", productStatus: "ACTIVATE", productTitle: "Gamis Lain", skuLabel: null, sellerSku: E2E_TIKTOK_STOCK_UNMAPPED_SELLER_SKU, variantSku: null, tiktokQuantity: 5, holdReason: "unmapped" },
      ]);
    }

    // T6: TikTok cancellations and returns (see E2E_TIKTOK_RETURN_SKU).
    {
      const [returnFabric] = await tx.insert(fabrics).values({ name: "E2E Retur TikTok Fabric" }).returning({ id: fabrics.id });
      const [returnColor] = await tx.insert(fabricColors).values({ fabricId: returnFabric!.id, name: "Hitam" }).returning({ id: fabricColors.id });
      const [returnProduct] = await tx
        .insert(products)
        .values({ name: "E2E Gamis Retur TikTok", code: "E2ERETURTT", slug: "e2e-gamis-retur-tiktok", fabricId: returnFabric!.id, closure: "front_zip", sizeMode: "sized", basePrice: 259_000 })
        .returning({ id: products.id, closure: products.closure });
      await tx.insert(productVariants).values({ productId: returnProduct!.id, fabricId: returnFabric!.id, fabricColorId: returnColor!.id, closure: returnProduct!.closure, sku: E2E_TIKTOK_RETURN_SKU, size: "L" });
      await tx.insert(stockMovements).values({ sku: E2E_TIKTOK_RETURN_SKU, qty: 5, valueAmount: 500_000, type: "production", refType: "manual" });

      const shippedAt = new Date(Date.now() - 3 * 86_400_000);
      const seedOrder = async (fixture: { tiktokOrderId: string; orderNo: string; channelStatus: string; flags: ("marketplace_return_pending" | "marketplace_return_in_transit" | "tiktok_return_response_due" | "marketplace_review")[]; returnedAt: Date | null }) => {
        const [order] = await tx
          .insert(orders)
          .values({
            channelId: "tiktok",
            orderNo: fixture.orderNo,
            channelOrderNo: fixture.tiktokOrderId,
            status: "shipped",
            orderDate: shippedAt,
            shippedAt,
            marketplaceShippedAt: shippedAt,
            marketplaceReturnedAt: fixture.returnedAt,
            subtotalAmount: 259_000,
            shippingAmount: 0,
            discountAmount: 0,
            totalAmount: 259_000,
            needsAttention: fixture.flags,
            channelStatus: fixture.channelStatus,
            channelSyncedAt: new Date(),
          })
          .returning({ id: orders.id });
        const [item] = await tx.insert(orderItems).values({ orderId: order!.id, sku: E2E_TIKTOK_RETURN_SKU, qty: 1, unitPrice: 259_000, unitCost: 100_000 }).returning({ id: orderItems.id });
        await tx.insert(stockMovements).values({ sku: E2E_TIKTOK_RETURN_SKU, qty: -1, valueAmount: -100_000, type: "sale", refType: "order_item", refId: item!.id });
        const updateTime = new Date(Math.floor(Date.now() / 1000) * 1000);
        const payload = { id: fixture.tiktokOrderId, status: fixture.channelStatus, update_time: Math.floor(updateTime.getTime() / 1000), line_items: [{ id: `${fixture.tiktokOrderId}-li`, sku_id: `${fixture.tiktokOrderId}-sku` }] };
        const [snapshot] = await tx.insert(tiktokOrderSnapshots).values({ tiktokOrderId: fixture.tiktokOrderId, updateTime, contentSha256: "2".repeat(64), payload, source: "poll" }).returning({ id: tiktokOrderSnapshots.id });
        await tx.insert(tiktokOrders).values({ tiktokOrderId: fixture.tiktokOrderId, orderId: order!.id, status: fixture.channelStatus, latestUpdateTime: updateTime, latestSnapshotId: snapshot!.id, applyState: "applied", appliedUpdateTime: updateTime });
        return order!.id;
      };
      await seedOrder({ tiktokOrderId: "579000000000000211", orderNo: E2E_TIKTOK_RETURN_390_ORDER_NO, channelStatus: "CANCELLED", flags: ["marketplace_return_pending", "marketplace_return_in_transit"], returnedAt: new Date(Date.now() - 2 * 86_400_000) });
      await seedOrder({ tiktokOrderId: "579000000000000212", orderNo: E2E_TIKTOK_RETURN_1280_ORDER_NO, channelStatus: "CANCELLED", flags: ["marketplace_return_pending", "marketplace_return_in_transit"], returnedAt: new Date(Date.now() - 86_400_000) });
      const requestOrderId = await seedOrder({ tiktokOrderId: E2E_TIKTOK_REQUEST_ORDER_ID, orderNo: E2E_TIKTOK_REQUEST_ORDER_NO, channelStatus: "DELIVERED", flags: ["marketplace_return_pending", "tiktok_return_response_due", "marketplace_review"], returnedAt: null });
      const requestRows = [
        { kind: "return" as const, requestId: "4035000000000000201", status: "RETURN_OR_REFUND_REQUEST_PENDING", requestType: "RETURN_AND_REFUND", dueMs: 3 * 3_600_000, state: "open" as const, reviewReason: null },
        { kind: "cancellation" as const, requestId: "4036000000000000201", status: "CANCELLATION_REQUEST_PENDING", requestType: "BUYER_CANCEL", dueMs: 30 * 3_600_000, state: "open" as const, reviewReason: null },
        { kind: "return" as const, requestId: "4035000000000000202", status: "RETURN_OR_REFUND_REQUEST_PENDING", requestType: "REPLACEMENT", dueMs: null, state: "review" as const, reviewReason: "replacement" as const },
      ];
      for (const [index, row] of requestRows.entries()) {
        const updateTime = new Date(Math.floor(Date.now() / 1000) * 1000 - (index + 1) * 1000);
        const [snapshot] = await tx
          .insert(tiktokOrderSnapshots)
          .values({ tiktokOrderId: E2E_TIKTOK_REQUEST_ORDER_ID, updateTime, contentSha256: String(index + 3).repeat(64), payload: { order_id: E2E_TIKTOK_REQUEST_ORDER_ID }, source: "poll", kind: row.kind })
          .returning({ id: tiktokOrderSnapshots.id });
        await tx.insert(tiktokReturns).values({
          kind: row.kind,
          requestId: row.requestId,
          tiktokOrderId: E2E_TIKTOK_REQUEST_ORDER_ID,
          status: row.status,
          requestType: row.requestType,
          createTime: updateTime,
          latestUpdateTime: updateTime,
          latestSnapshotId: snapshot!.id,
          responseDueAt: row.dueMs === null ? null : new Date(Date.now() + row.dueMs),
          orderId: requestOrderId,
          state: row.state,
          reviewReason: row.reviewReason,
          appliedUpdateTime: updateTime,
        });
      }
    }

    // T7: Keuangan TikTok (see E2E_TIKTOK_FEE_ORDER_ID).
    {
      const tx = db;
      const shippedAt = new Date(Date.now() - 4 * 86_400_000);
      const [order] = await tx
        .insert(orders)
        .values({ channelId: "tiktok", orderNo: E2E_TIKTOK_FEE_ORDER_NO, channelOrderNo: E2E_TIKTOK_FEE_ORDER_ID, status: "shipped", orderDate: shippedAt, shippedAt, marketplaceShippedAt: shippedAt, subtotalAmount: 249_000, shippingAmount: 0, discountAmount: 0, totalAmount: 249_000, channelStatus: "IN_TRANSIT", channelSyncedAt: new Date() })
        .returning({ id: orders.id });
      const [orderSnapshot] = await tx
        .insert(tiktokOrderSnapshots)
        .values({ tiktokOrderId: E2E_TIKTOK_FEE_ORDER_ID, updateTime: shippedAt, contentSha256: "7".repeat(64), payload: { id: E2E_TIKTOK_FEE_ORDER_ID }, source: "poll" })
        .returning({ id: tiktokOrderSnapshots.id });
      await tx.insert(tiktokOrders).values({ tiktokOrderId: E2E_TIKTOK_FEE_ORDER_ID, orderId: order!.id, status: "IN_TRANSIT", latestUpdateTime: shippedAt, latestSnapshotId: orderSnapshot!.id, applyState: "applied", appliedUpdateTime: shippedAt });
      await tx.insert(tiktokOrderFees).values({ tiktokOrderId: E2E_TIKTOK_FEE_ORDER_ID, orderId: order!.id, state: "held", heldReason: "fee_type_unmapped", source: "actual", unmappedTypes: [E2E_TIKTOK_UNMAPPED_FEE_TYPE] });

      const statementSha = "8".repeat(64);
      const snap = async (kind: "statement" | "statement_transaction" | "payment", externalId: string, sha: string) =>
        (await tx.insert(tiktokFinanceSnapshots).values({ kind, externalId, contentSha256: sha, payload: { id: externalId } }).returning({ id: tiktokFinanceSnapshots.id }))[0]!.id;
      const fetchedAt = new Date();
      await tx.insert(tiktokStatements).values({
        statementId: E2E_TIKTOK_STATEMENT_ID,
        statementTime: new Date(Date.now() - 2 * 86_400_000),
        currency: "IDR",
        settlementAmount: 205_000,
        paymentStatus: "PAID",
        paymentId: "7400000000000000301",
        transactionsCompleteSha256: statementSha,
        latestSnapshotId: await snap("statement", E2E_TIKTOK_STATEMENT_ID, statementSha),
        fetchedAt,
      });
      await tx.insert(tiktokStatementTransactions).values([
        { transactionId: "7500000000000000301", statementId: E2E_TIKTOK_STATEMENT_ID, type: "ORDER", kind: "order", tiktokOrderId: E2E_TIKTOK_FEE_ORDER_ID, settlementAmount: 225_000, feeTaxAmount: -24_000, feesState: "complete", contentSha256: "9".repeat(64), latestSnapshotId: await snap("statement_transaction", "7500000000000000301", "9".repeat(64)), fetchedAt },
        { transactionId: "7500000000000000302", statementId: E2E_TIKTOK_STATEMENT_ID, type: E2E_TIKTOK_ADJUSTMENT_TYPE, kind: "adjustment", settlementAmount: -20_000, adjustmentAmount: -20_000, contentSha256: "a".repeat(64), latestSnapshotId: await snap("statement_transaction", "7500000000000000302", "a".repeat(64)), fetchedAt },
      ]);
      await tx.insert(tiktokPayouts).values({ paymentId: "7400000000000000301", amount: 205_000, currency: "IDR", status: "PAID", paidTime: new Date(Date.now() - 86_400_000), bankAccountLast4: "4321", contentSha256: "b".repeat(64), latestSnapshotId: await snap("payment", "7400000000000000301", "b".repeat(64)), fetchedAt });

      // T8: Rekonsiliasi TikTok Shop (see E2E_TIKTOK_REKON_ORDER_ID).
      const rekonShipped = new Date("2026-12-04T23:30:00Z");
      await tx.insert(orders).values({
        channelId: "tiktok",
        orderNo: E2E_TIKTOK_REKON_ORDER_NO,
        channelOrderNo: E2E_TIKTOK_REKON_ORDER_ID,
        status: "completed",
        orderDate: new Date("2026-12-04T02:00:00Z"),
        shippedAt: rekonShipped,
        completedAt: new Date("2026-12-09T02:00:00Z"),
        marketplaceShippedAt: rekonShipped,
        subtotalAmount: 270_000,
        shippingAmount: 0,
        discountAmount: 20_000,
        totalAmount: 250_000,
        channelStatus: "COMPLETED",
        channelSyncedAt: new Date(),
      });
      await tx.insert(tiktokStatements).values({
        statementId: E2E_TIKTOK_REKON_STATEMENT_ID,
        statementTime: new Date("2026-12-12T03:00:00Z"),
        currency: "IDR",
        settlementAmount: 220_400,
        paymentStatus: "PAID",
        paymentId: E2E_TIKTOK_REKON_PAYOUT_ID,
        transactionsCompleteSha256: "c".repeat(64),
        latestSnapshotId: await snap("statement", E2E_TIKTOK_REKON_STATEMENT_ID, "c".repeat(64)),
        fetchedAt,
      });
      await tx.insert(tiktokStatementTransactions).values({
        transactionId: "7500000000000000401",
        statementId: E2E_TIKTOK_REKON_STATEMENT_ID,
        type: "ORDER",
        kind: "order",
        tiktokOrderId: E2E_TIKTOK_REKON_ORDER_ID,
        settlementAmount: 220_400,
        feeTaxAmount: -29_600,
        feesState: "complete",
        contentSha256: "d".repeat(64),
        latestSnapshotId: await snap("statement_transaction", "7500000000000000401", "d".repeat(64)),
        fetchedAt,
      });
      await tx.insert(tiktokPayouts).values({ paymentId: E2E_TIKTOK_REKON_PAYOUT_ID, amount: 220_400, currency: "IDR", status: "PAID", createTime: new Date("2026-12-14T03:00:00Z"), paidTime: new Date("2026-12-14T17:10:00Z"), bankAccountLast4: "5555", contentSha256: "e".repeat(64), latestSnapshotId: await snap("payment", E2E_TIKTOK_REKON_PAYOUT_ID, "e".repeat(64)), fetchedAt });
    }

    const now = Date.now();
    const checkoutOrder = (orderNo: string) => ({
      channelId: "web" as const,
      orderNo,
      status: "awaiting_payment" as const,
      paymentStatus: "pending" as const,
      paymentExpiresAt: new Date(now + 60 * 60_000),
      checkoutAttemptId: crypto.randomUUID(),
      termsAcceptedAt: new Date(now),
      promoOptIn: false,
      placedWithSession: false,
      orderDate: new Date(now),
      subtotalAmount: 518_000,
      discountAmount: 0,
      totalAmount: 518_000,
      // The locked quote every checkout order carries (migration 0031): fully subsidized.
      shippingAmount: 0,
      shippingCostAmount: 12_000,
      shippingSubsidyAmount: 12_000,
      shippingCourierCode: "jne",
      shippingServiceCode: "reg",
      shippingCourierLabel: "JNE Reguler",
      shippingWeightGrams: 1_900,
      shippingDestinationId: "e2e-destination",
      shippingQuotedAt: new Date(now),
    });
    for (const hold of [
      { orderNo: E2E_RESERVATION_ORDER_NO, expiresAt: new Date(now + 75 * 60_000) },
      { orderNo: "ORD-E2E-DIPESAN-EXPIRED", expiresAt: new Date(now - 60_000) },
    ]) {
      const [order] = await tx.insert(orders).values(checkoutOrder(hold.orderNo)).returning({ id: orders.id });
      if (!order) throw new Error("failed to seed the e2e reservation order");
      const [item] = await tx
        .insert(orderItems)
        .values({ orderId: order.id, sku: E2E_RESERVATION_HELD_SKU, qty: 2, unitPrice: 259_000, unitCost: 0 })
        .returning({ id: orderItems.id });
      if (!item) throw new Error("failed to seed the e2e reservation order item");
      await tx
        .insert(stockReservations)
        .values({ orderId: order.id, orderItemId: item.id, sku: E2E_RESERVATION_HELD_SKU, qty: 2, expiresAt: hold.expiresAt });
    }
  });

  // Ringkasan's backdated orders (see E2E_OVERVIEW_SKU above). 10:00 WIB is 03:00 UTC.
  await db.transaction(async (tx) => {
    const [fabric] = await tx.insert(fabrics).values({ name: "E2E Ringkasan Fabric" }).returning({ id: fabrics.id });
    if (!fabric) throw new Error("failed to seed the e2e overview fabric");
    const [color] = await tx.insert(fabricColors).values({ fabricId: fabric.id, name: "Navy" }).returning({ id: fabricColors.id });
    if (!color) throw new Error("failed to seed the e2e overview colour");
    const [product] = await tx
      .insert(products)
      .values({ name: "E2E Gamis Ringkasan", code: "E2ERINGKASAN", slug: "e2e-gamis-ringkasan", fabricId: fabric.id, closure: "front_zip", sizeMode: "sized", basePrice: 300_000 })
      .returning({ id: products.id, closure: products.closure });
    if (!product) throw new Error("failed to seed the e2e overview product");
    await tx.insert(productVariants).values({ productId: product.id, fabricId: fabric.id, fabricColorId: color.id, closure: product.closure, sku: E2E_OVERVIEW_SKU, size: "M" });

    const jakartaToday = new Date(Date.now() + 7 * 60 * 60_000);
    const daysAgoAt10Wib = (days: number) =>
      new Date(Date.UTC(jakartaToday.getUTCFullYear(), jakartaToday.getUTCMonth(), jakartaToday.getUTCDate() - days, 3, 0));
    const seeds = [
      { orderNo: "ORD-E2E-RINGKASAN-1", daysAgo: 1, status: "completed" as const, unitPrice: 300_000, unitCost: 120_000, shipping: 15_000, discount: 0 },
      { orderNo: "ORD-E2E-RINGKASAN-2", daysAgo: 1, status: "shipped" as const, unitPrice: 250_000, unitCost: 0, shipping: 0, discount: 50_000 },
      { orderNo: "ORD-E2E-RINGKASAN-3", daysAgo: 1, status: "cancelled" as const, unitPrice: 259_000, unitCost: 0, shipping: 0, discount: 0 },
      { orderNo: "ORD-E2E-RINGKASAN-4", daysAgo: 2, status: "completed" as const, unitPrice: 250_000, unitCost: 100_000, shipping: 10_000, discount: 0 },
      { orderNo: E2E_OVERVIEW_LATE_ORDER_NO, daysAgo: 5, status: "to_ship" as const, unitPrice: 300_000, unitCost: 120_000, shipping: 0, discount: 0 },
    ];
    for (const seed of seeds) {
      const [order] = await tx
        .insert(orders)
        .values({
          channelId: "whatsapp",
          orderNo: seed.orderNo,
          status: seed.status,
          orderDate: daysAgoAt10Wib(seed.daysAgo),
          subtotalAmount: seed.unitPrice,
          shippingAmount: seed.shipping,
          discountAmount: seed.discount,
          totalAmount: seed.unitPrice + seed.shipping - seed.discount,
        })
        .returning({ id: orders.id });
      if (!order) throw new Error(`failed to seed ${seed.orderNo}`);
      await tx.insert(orderItems).values({ orderId: order.id, sku: E2E_OVERVIEW_SKU, qty: 1, unitPrice: seed.unitPrice, unitCost: seed.unitCost });
    }

    // The platform fee day (see E2E_OVERVIEW_FEE_DATE above), 10:00 WIB.
    const feeDay = new Date(`${E2E_OVERVIEW_FEE_DATE}T03:00:00Z`);
    const feeSeeds = [
      { orderNo: "ORD-E2E-FEE-1", channelId: "shopee" as const, channelOrderNo: "E2EFEE0001", status: "completed" as const, unitPrice: 250_000, unitCost: 100_000, fees: [4_500, 3_000] },
      { orderNo: "ORD-E2E-FEE-2", channelId: "shopee" as const, channelOrderNo: "E2EFEE0002", status: "completed" as const, unitPrice: 200_000, unitCost: 80_000, fees: [] },
      { orderNo: "ORD-E2E-FEE-3", channelId: "whatsapp" as const, channelOrderNo: null, status: "completed" as const, unitPrice: 300_000, unitCost: 120_000, fees: [] },
      { orderNo: "ORD-E2E-FEE-4", channelId: "shopee" as const, channelOrderNo: "E2EFEE0004", status: "cancelled" as const, unitPrice: 999_000, unitCost: 1, fees: [50_000] },
    ];
    for (const seed of feeSeeds) {
      const [order] = await tx
        .insert(orders)
        .values({
          channelId: seed.channelId,
          orderNo: seed.orderNo,
          channelOrderNo: seed.channelOrderNo,
          status: seed.status,
          orderDate: feeDay,
          subtotalAmount: seed.unitPrice,
          shippingAmount: 0,
          discountAmount: 0,
          totalAmount: seed.unitPrice,
        })
        .returning({ id: orders.id });
      if (!order) throw new Error(`failed to seed ${seed.orderNo}`);
      await tx.insert(orderItems).values({ orderId: order.id, sku: E2E_OVERVIEW_SKU, qty: 1, unitPrice: seed.unitPrice, unitCost: seed.unitCost });
      const components = ["admin_fee", "service_fee"] as const;
      if (seed.fees.length > 0) await tx.insert(orderChannelFees).values(seed.fees.map((amount, index) => ({ orderId: order.id, component: components[index]!, amount })));
    }
  });

  // Biaya "Laba rugi" and Iklan "ROAS" (see E2E_EXPENSE_SUMMARY_MONTH above).
  await ensureStaffFixture(E2E_EXPENSE_SUMMARY_OWNER_EMAIL, "E2E Ringkasan Biaya (owner)", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_EXPENSE_SUMMARY_FINANCE_EMAIL, "E2E Ringkasan Biaya (Keuangan)", "finance");
  await ensureLimitedRole(E2E_EXPENSE_SUMMARY_NO_FINANCE_ROLE_KEY, ["overview.view", "orders.view", "ads_expenses.manage"]);
  await ensureStaffFixture(E2E_EXPENSE_SUMMARY_NO_FINANCE_EMAIL, "E2E Ringkasan Biaya (tanpa keuangan)", E2E_EXPENSE_SUMMARY_NO_FINANCE_ROLE_KEY);
  await db.transaction(async (tx) => {
    const [recorder] = await tx.select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.email, E2E_EXPENSE_SUMMARY_FINANCE_EMAIL));
    if (!recorder) throw new Error("failed to find the e2e expense summary staff");
    const orderDay = new Date(`${E2E_EXPENSE_SUMMARY_MONTH}-12T03:00:00Z`);
    const checkout = {
      paymentStatus: "paid" as const,
      paidAt: orderDay,
      paymentExpiresAt: orderDay,
      checkoutAttemptId: randomUUID(),
      termsAcceptedAt: orderDay,
      promoOptIn: false,
      placedWithSession: false,
      shippingCostAmount: 35_000,
      shippingSubsidyAmount: 20_000,
      shippingCourierCode: "jne",
      shippingServiceCode: "reg",
      shippingCourierLabel: "JNE Reguler",
      shippingWeightGrams: 900,
      shippingDestinationId: "IDNP6IDNC148IDND843IDZ12250",
      shippingQuotedAt: orderDay,
    };
    const orderSeeds = [
      { orderNo: "ORD-E2E-BIAYA-1", channelId: "shopee" as const, channelOrderNo: "E2EBIAYA0001", unitPrice: 1_000_000, unitCost: 400_000, shipping: 0, fees: [30_000, 20_000], extra: {} },
      { orderNo: "ORD-E2E-BIAYA-2", channelId: "tiktok" as const, channelOrderNo: "E2EBIAYA0002", unitPrice: 500_000, unitCost: 200_000, shipping: 0, fees: [], extra: {} },
      { orderNo: "ORD-E2E-BIAYA-3", channelId: "web" as const, channelOrderNo: null, unitPrice: 300_000, unitCost: 100_000, shipping: 15_000, fees: [], extra: checkout },
      { orderNo: "ORD-E2E-BIAYA-4", channelId: "whatsapp" as const, channelOrderNo: null, unitPrice: 200_000, unitCost: 80_000, shipping: 0, fees: [], extra: {} },
    ];
    for (const seed of orderSeeds) {
      const [order] = await tx
        .insert(orders)
        .values({
          channelId: seed.channelId,
          orderNo: seed.orderNo,
          channelOrderNo: seed.channelOrderNo,
          status: "completed",
          orderDate: orderDay,
          subtotalAmount: seed.unitPrice,
          shippingAmount: seed.shipping,
          discountAmount: 0,
          totalAmount: seed.unitPrice + seed.shipping,
          ...seed.extra,
        })
        .returning({ id: orders.id });
      if (!order) throw new Error(`failed to seed ${seed.orderNo}`);
      await tx.insert(orderItems).values({ orderId: order.id, sku: E2E_OVERVIEW_SKU, qty: 1, unitPrice: seed.unitPrice, unitCost: seed.unitCost });
      const components = ["admin_fee", "service_fee"] as const;
      if (seed.fees.length > 0) await tx.insert(orderChannelFees).values(seed.fees.map((amount, index) => ({ orderId: order.id, component: components[index]!, amount })));
    }

    await tx.update(salesGoal).set({ monthlyBillCategories: [...E2E_MONTHLY_BILL_CATEGORIES] }).where(eq(salesGoal.id, 1));
    await tx.insert(expenseCategories).values({ ...E2E_ITEM_CATEGORY, kind: "operating", sortOrder: 160 }).onConflictDoNothing();
    await tx
      .insert(expenseItems)
      .values(E2E_ITEMS.map((item) => ({ ...item, categoryCode: E2E_ITEM_CATEGORY.code })))
      .onConflictDoNothing();
    const thisMonth = new Date(Date.now() + 7 * 60 * 60_000).toISOString().slice(0, 7);
    type ExpenseSeed = { date: string; category: "ads_shopee" | "ads_tiktok" | "ads_meta" | "endorsement" | "salary" | "rent"; channelId: "shopee" | "tiktok" | "web" | null; amount: number; expenseNo?: string; voided?: boolean };
    const feb = (day: string) => `${E2E_EXPENSE_SUMMARY_MONTH}-${day}`;
    const expenseSeeds: ExpenseSeed[] = [
      { date: `${thisMonth}-05`, category: "salary", channelId: null, amount: 3_000_000, expenseNo: E2E_MONTHLY_BILLS_EXPENSE_NO },
      { date: feb("03"), category: "ads_shopee", channelId: "shopee", amount: 100_000 },
      { date: feb("03"), category: "ads_tiktok", channelId: "tiktok", amount: 100_000 },
      { date: feb("04"), category: "ads_meta", channelId: "web", amount: 50_000 },
      { date: feb("04"), category: "ads_meta", channelId: null, amount: 30_000 },
      { date: feb("05"), category: "endorsement", channelId: null, amount: 150_000 },
      { date: feb("01"), category: "salary", channelId: null, amount: 400_000 },
      { date: feb("02"), category: "rent", channelId: null, amount: 200_000 },
      { date: feb("02"), category: "rent", channelId: null, amount: 999_000, voided: true },
    ];
    for (const [index, seed] of expenseSeeds.entries()) {
      const fileId = randomUUID();
      const sha = fileId.replaceAll("-", "").padEnd(64, "0");
      await tx.insert(privateFiles).values({
        id: fileId,
        purpose: "expense_proof",
        storageKey: `e2e/expense_proof/2026/02/${fileId}.jpg`,
        contentType: "image/jpeg",
        byteSize: 1,
        sha256: sha,
        originalFilename: "bukti.jpg",
        originalContentType: "image/jpeg",
        originalByteSize: 1,
        originalSha256: sha,
        uploadedByStaffUserId: recorder.id,
      });
      await tx.insert(businessExpenses).values({
        expenseNo: seed.expenseNo ?? `BYA-202602-${String(901 + index)}`,
        expenseDate: seed.date,
        category: seed.category,
        amount: seed.amount,
        method: "transfer",
        channelId: seed.channelId,
        proofFileId: fileId,
        recordedByStaffUserId: recorder.id,
        ...(seed.voided ? { voidedAt: orderDay, voidedByStaffUserId: recorder.id, voidReason: "Salah nominal" } : {}),
      });
    }
  });

  // Biaya "Pengeluaran produksi" (see E2E_PRODUCTION_OUTFLOW_OWNER_EMAIL above).
  await ensureStaffFixture(E2E_PRODUCTION_OUTFLOW_OWNER_EMAIL, "E2E Pengeluaran Produksi (owner)", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_PRODUCTION_OUTFLOW_FINANCE_EMAIL, "E2E Pengeluaran Produksi (Keuangan)", "finance");
  await db.transaction(async (tx) => {
    const [owner] = await tx.select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.email, E2E_PRODUCTION_OUTFLOW_OWNER_EMAIL));
    if (!owner) throw new Error("failed to find the e2e production outflow owner");
    const [vendor] = await tx.insert(suppliers).values({ name: "E2E Kas Toko Kain" }).returning({ id: suppliers.id, name: suppliers.name });
    const [tailor] = await tx.insert(suppliers).values({ name: "E2E Kas Penjahit" }).returning({ id: suppliers.id, name: suppliers.name });
    const [fabric] = await tx.insert(fabrics).values({ name: "E2E Kas Katun" }).returning({ id: fabrics.id });
    const [accessory] = await tx.insert(accessories).values({ name: "E2E Kas Kancing" }).returning({ id: accessories.id });
    if (!vendor || !tailor || !fabric || !accessory) throw new Error("failed to seed the e2e production outflow masters");

    const [purchase] = await tx
      .insert(purchases)
      .values({ purchaseNo: E2E_PRODUCTION_OUTFLOW_PO_NO, supplierId: vendor.id, orderedAt: "2026-02-01", createdByStaffUserId: owner.id })
      .returning({ id: purchases.id });
    if (!purchase) throw new Error("failed to seed the e2e production outflow purchase");
    await tx.insert(purchaseItems).values([
      { purchaseId: purchase.id, itemType: "fabric", fabricId: fabric.id, qtyOrdered: 10, totalAmount: 1_000_000 },
      { purchaseId: purchase.id, itemType: "accessory", accessoryId: accessory.id, qtyOrdered: 100, totalAmount: 400_000 },
    ]);

    const components = await tx
      .insert(costComponents)
      .values([
        { name: "E2E Kas Ongkos jahit", unit: "pcs", costType: "fixed" },
        { name: "E2E Kas Finishing", unit: "pcs", costType: "fixed" },
      ])
      .returning({ id: costComponents.id, name: costComponents.name });
    const [batch] = await tx
      .insert(productionBatches)
      .values({ fabricId: fabric.id, batchNo: E2E_PRODUCTION_OUTFLOW_BATCH_NO, producedAt: "2026-02-05" })
      .returning({ id: productionBatches.id });
    if (!batch || components.length !== 2) throw new Error("failed to seed the e2e production outflow batch");
    // Lines go in while the batch is a draft (posted lines are frozen), then it is posted and its
    // receipt closed, as postBatch and "Tutup penerimaan" would leave it.
    await tx.insert(productionBatchCosts).values(
      components.map((component, index) => ({
        productionBatchId: batch.id,
        costComponentId: component.id,
        componentName: component.name.replace("E2E Kas ", ""),
        componentUnit: "pcs" as const,
        costType: "fixed" as const,
        quantity: 1,
        unitPrice: index === 0 ? 200_000 : 50_000,
        supplierId: tailor.id,
        supplierName: tailor.name,
      })),
    );
    const postedAt = new Date("2026-02-05T03:00:00Z");
    await tx
      .update(productionBatches)
      .set({ status: "posted", postedAt, postedByStaffUserId: owner.id, receiptStatus: "closed", closedAt: postedAt, closedByStaffUserId: owner.id, closeReason: "E2E" })
      .where(eq(productionBatches.id, batch.id));

    const paymentSeeds = [
      { paymentNo: E2E_PRODUCTION_OUTFLOW_PAYMENT_NOS.dp, paidAt: "2026-02-03", amount: 300_000, purchase: true, voided: false },
      { paymentNo: E2E_PRODUCTION_OUTFLOW_PAYMENT_NOS.voided, paidAt: "2026-02-04", amount: 100_000, purchase: true, voided: true },
      { paymentNo: E2E_PRODUCTION_OUTFLOW_PAYMENT_NOS.lunas, paidAt: "2026-02-20", amount: 1_100_000, purchase: true, voided: false },
      { paymentNo: E2E_PRODUCTION_OUTFLOW_PAYMENT_NOS.batch, paidAt: "2026-02-10", amount: 250_000, purchase: false, voided: false },
    ];
    for (const [index, seed] of paymentSeeds.entries()) {
      const fileId = randomUUID();
      const sha = fileId.replaceAll("-", "").padEnd(64, "1");
      await tx.insert(privateFiles).values({
        id: fileId,
        purpose: "payment_proof",
        storageKey: `e2e/payment_proof/2026/02/${fileId}.jpg`,
        contentType: "image/jpeg",
        byteSize: 1,
        sha256: sha,
        originalFilename: `bukti-${index}.jpg`,
        originalContentType: "image/jpeg",
        originalByteSize: 1,
        originalSha256: sha,
        uploadedByStaffUserId: owner.id,
      });
      await tx.insert(supplierPayments).values({
        paymentNo: seed.paymentNo,
        ...(seed.purchase
          ? { targetType: "purchase" as const, purchaseId: purchase.id, supplierId: vendor.id, supplierName: vendor.name }
          : { targetType: "production_batch" as const, productionBatchId: batch.id, supplierId: tailor.id, supplierName: tailor.name }),
        paidAt: seed.paidAt,
        amount: seed.amount,
        method: "transfer",
        proofFileId: fileId,
        recordedByStaffUserId: owner.id,
        ...(seed.voided ? { voidedAt: postedAt, voidedByStaffUserId: owner.id, voidReason: "Salah nominal" } : {}),
      });
    }
  });

  // Jurnal umum and Buku besar (see E2E_ACCOUNTING_EMAIL above). Seeded straight into the source
  // tables, as "Catat biaya" and "Catat pembayaran" would leave them; nothing is posted here, the
  // spec's own "Posting sekarang" does that.
  await ensureStaffFixture(E2E_ACCOUNTING_EMAIL, "E2E Akuntansi (owner)", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_ACCOUNTING_CS_EMAIL, "E2E Akuntansi (CS)", "customer_service");
  await ensureLimitedRole(E2E_ACCOUNTING_VIEW_ONLY_ROLE_KEY, ["accounting.view"]);
  await ensureStaffFixture(E2E_ACCOUNTING_VIEW_ONLY_EMAIL, "E2E Akuntansi (lihat saja)", E2E_ACCOUNTING_VIEW_ONLY_ROLE_KEY);
  await db.transaction(async (tx) => {
    const [owner] = await tx.select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.email, E2E_ACCOUNTING_EMAIL));
    if (!owner) throw new Error("failed to find the e2e accounting owner");
    const [vendor] = await tx.insert(suppliers).values({ name: E2E_ACCOUNTING_SUPPLIER }).returning({ id: suppliers.id, name: suppliers.name });
    if (!vendor) throw new Error("failed to seed the e2e accounting supplier");
    const [purchase] = await tx
      .insert(purchases)
      .values({ purchaseNo: E2E_ACCOUNTING_PURCHASE_NO, supplierId: vendor.id, orderedAt: "2026-12-01", createdByStaffUserId: owner.id })
      .returning({ id: purchases.id });
    if (!purchase) throw new Error("failed to seed the e2e accounting purchase");
    const proofs = (["expense_proof", "payment_proof"] as const).map((purpose) => {
      const fileId = randomUUID();
      const sha = fileId.replaceAll("-", "").padEnd(64, "2");
      return {
        id: fileId,
        purpose,
        storageKey: `e2e/${purpose}/2026/12/${fileId}.jpg`,
        contentType: "image/jpeg" as const,
        byteSize: 1,
        sha256: sha,
        originalFilename: "bukti.jpg",
        originalContentType: "image/jpeg",
        originalByteSize: 1,
        originalSha256: sha,
        uploadedByStaffUserId: owner.id,
      };
    });
    await tx.insert(privateFiles).values(proofs);
    await tx.insert(businessExpenses).values({
      expenseNo: E2E_ACCOUNTING_EXPENSE_NO,
      expenseDate: "2026-12-03",
      category: "salary",
      amount: 1_234_000,
      method: "transfer",
      // From 1 Dec 2026 "Dibayar dari" is never defaulted (A6): without it E1 v2 raises
      // paid_from_missing and the expense never posts (S4).
      paidFrom: "bank",
      paidFromSetAt: new Date("2026-12-03T03:00:00Z"),
      paidFromSetByStaffUserId: owner.id,
      proofFileId: proofs[0]!.id,
      recordedByStaffUserId: owner.id,
    });
    // Session 8: a batch posted in December 2026 and not received yet, as postBatch leaves it (the
    // cost line goes in while it is a draft; posted lines are frozen).
    const [batchFabric] = await tx.insert(fabrics).values({ name: "E2E Akun Kain Produksi" }).returning({ id: fabrics.id });
    const [sewing] = await tx.insert(costComponents).values({ name: "E2E Akun Ongkos jahit", unit: "pcs", costType: "fixed" }).returning({ id: costComponents.id });
    if (!batchFabric || !sewing) throw new Error("failed to seed the e2e accounting batch master data");
    const [batch] = await tx
      .insert(productionBatches)
      .values({ fabricId: batchFabric.id, batchNo: E2E_ACCOUNTING_BATCH_NO, producedAt: "2026-12-05", fabricYards: 2, fabricCostAmount: 200_000 })
      .returning({ id: productionBatches.id });
    if (!batch) throw new Error("failed to seed the e2e accounting batch");
    await tx.insert(productionBatchCosts).values({
      productionBatchId: batch.id,
      costComponentId: sewing.id,
      componentName: "Ongkos jahit",
      componentUnit: "pcs",
      costType: "fixed",
      quantity: 1,
      unitPrice: 300_000,
    });
    await tx.insert(fabricStockMovements).values({
      fabricId: batchFabric.id,
      qty: -2,
      valueAmount: -200_000,
      type: "production",
      refType: "production_batch",
      refId: batch.id,
      createdByStaffUserId: owner.id,
    });
    await tx
      .update(productionBatches)
      .set({ status: "posted", postedAt: new Date("2026-12-05T03:00:00Z"), postedByStaffUserId: owner.id })
      .where(eq(productionBatches.id, batch.id));
    // Session 9 (see E2E_ACCOUNTING_ORDER_NO above), as createOrderWithManualPayment leaves it, with
    // December timestamps.
    const [saleFabric] = await tx.insert(fabrics).values({ name: "E2E Akun Kain Jual" }).returning({ id: fabrics.id });
    if (!saleFabric) throw new Error("failed to seed the e2e accounting sale fabric");
    const [saleColor] = await tx.insert(fabricColors).values({ fabricId: saleFabric.id, name: "Mocca" }).returning({ id: fabricColors.id });
    const [saleProduct] = await tx
      .insert(products)
      .values({ name: "E2E Akun Gamis Jual", code: "E2EAKUNJUAL", slug: "e2e-akun-gamis-jual", fabricId: saleFabric.id, closure: "front_zip", sizeMode: "sized", basePrice: 270_000 })
      .returning({ id: products.id, closure: products.closure });
    if (!saleColor || !saleProduct) throw new Error("failed to seed the e2e accounting sale product");
    const saleSku = "E2EAKUNJUAL-M";
    await tx.insert(productVariants).values({ productId: saleProduct.id, fabricId: saleFabric.id, fabricColorId: saleColor.id, closure: saleProduct.closure, sku: saleSku, size: "M" });
    const soldAt = new Date("2026-12-06T03:00:00Z");
    await tx.insert(stockMovements).values({ sku: saleSku, qty: 5, valueAmount: 500_000, type: "production", refType: "manual", createdAt: new Date("2026-11-20T03:00:00Z") });
    const [saleOrder] = await tx
      .insert(orders)
      .values({
        channelId: "whatsapp",
        orderNo: E2E_ACCOUNTING_ORDER_NO,
        status: "to_ship",
        orderDate: soldAt,
        subtotalAmount: 270_000,
        shippingAmount: 15_000,
        discountAmount: 0,
        totalAmount: 285_000,
        createdByStaffUserId: owner.id,
        createdAt: soldAt,
      })
      .returning({ id: orders.id });
    if (!saleOrder) throw new Error("failed to seed the e2e accounting order");
    const [saleItem] = await tx.insert(orderItems).values({ orderId: saleOrder.id, sku: saleSku, qty: 1, unitPrice: 270_000, unitCost: 100_000 }).returning({ id: orderItems.id });
    if (!saleItem) throw new Error("failed to seed the e2e accounting order item");
    await tx.insert(stockMovements).values({ sku: saleSku, qty: -1, valueAmount: -100_000, type: "sale", refType: "order_item", refId: saleItem.id, createdByStaffUserId: owner.id, createdAt: soldAt });
    await tx.insert(orderManualPayments).values({ orderId: saleOrder.id, method: "transfer", cashAccountCode: "1-1201", paidOn: "2026-12-06", recordedByStaffUserId: owner.id });
    await tx.insert(supplierPayments).values({
      paymentNo: E2E_ACCOUNTING_PAYMENT_NO,
      targetType: "purchase",
      purchaseId: purchase.id,
      supplierId: vendor.id,
      supplierName: vendor.name,
      paidAt: "2026-12-04",
      amount: 500_000,
      method: "cash",
      paidFrom: "cash",
      paidFromSetAt: new Date("2026-12-04T03:00:00Z"),
      paidFromSetByStaffUserId: owner.id,
      proofFileId: proofs[1]!.id,
      recordedByStaffUserId: owner.id,
    });
  });

  // Akuntansi › Payout Midtrans (see E2E_MIDTRANS_PAYOUT_EMAIL above).
  await ensureStaffFixture(E2E_MIDTRANS_PAYOUT_EMAIL, "E2E Payout Midtrans (owner)", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_MIDTRANS_PAYOUT_VIEW_ONLY_EMAIL, "E2E Payout Midtrans (lihat saja)", E2E_ACCOUNTING_VIEW_ONLY_ROLE_KEY);

  // Data Master Akun / Pemetaan akun / Pengaturan pajak (see E2E_ACCOUNTING_MASTER_EMAIL above).
  await ensureStaffFixture(E2E_ACCOUNTING_MASTER_EMAIL, "E2E Akuntansi master (owner)", OWNER_ROLE_KEY);
  await db.insert(expenseCategories).values({ ...E2E_ACCOUNTING_MASTER_CATEGORY, kind: "operating", sortOrder: 170 }).onConflictDoNothing();

  // Jurnal manual / Neraca saldo / Tutup buku / Saldo awal (see E2E_ACCOUNTING_JOURNALS_EMAIL above).
  await ensureStaffFixture(E2E_ACCOUNTING_JOURNALS_EMAIL, "E2E Akuntansi jurnal (owner)", OWNER_ROLE_KEY);

  // Pelanggan & Voucher (see E2E_CUSTOMERS_OWNER_EMAIL above).
  await ensureStaffFixture(E2E_CUSTOMERS_OWNER_EMAIL, "E2E Pelanggan (owner)", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_CUSTOMERS_CS_EMAIL, "E2E Pelanggan (CS)", "customer_service");
  await ensureLimitedRole(E2E_CUSTOMERS_NO_ACCESS_ROLE_KEY, ["overview.view", "orders.view"]);
  await ensureStaffFixture(E2E_CUSTOMERS_NO_ACCESS_EMAIL, "E2E Pelanggan (tanpa akses)", E2E_CUSTOMERS_NO_ACCESS_ROLE_KEY);
  await db.transaction(async (tx) => {
    const [printer] = await tx.select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.email, E2E_CUSTOMERS_OWNER_EMAIL));
    if (!printer) throw new Error("failed to find the e2e customers owner");
    const now = Date.now();
    const day = 86_400_000;
    const orderDay = new Date("2025-06-10T03:00:00Z");
    for (const layout of E2E_CUSTOMER_LAYOUTS) {
      const [customer] = await tx
        .insert(customers)
        .values({ name: E2E_CUSTOMER_NAME(layout), email: E2E_CUSTOMER_EMAIL(layout), phone: E2E_CUSTOMER_PHONE[layout], emailVerifiedAt: orderDay, pdpConsentAt: orderDay, promoConsentAt: orderDay })
        .returning({ id: customers.id });
      if (!customer) throw new Error(`failed to seed the e2e customer ${layout}`);
      await tx.insert(customerAuthUsers).values({ customerId: customer.id, name: E2E_CUSTOMER_NAME(layout), email: E2E_CUSTOMER_EMAIL(layout), emailVerified: true });
      const order = async (orderNo: string, extra: Partial<typeof orders.$inferInsert> = {}) => {
        const [row] = await tx
          .insert(orders)
          .values({ channelId: "whatsapp", orderNo, status: "completed", customerId: customer.id, orderDate: orderDay, subtotalAmount: 300_000, shippingAmount: 0, discountAmount: 0, totalAmount: 300_000, ...extra })
          .returning({ id: orders.id });
        if (!row) throw new Error(`failed to seed ${orderNo}`);
        return row.id;
      };
      await order(`ORD-E2E-CUST-${layout}-0`, { contactEmail: `rahasia-${layout.toLowerCase()}@e2e.ammari.test`, shippingAddress: "Jl. Rahasia No. 9, Bandung" });
      const usedOrderId = await order(`ORD-E2E-CUST-${layout}-U`, { subtotalAmount: 250_000, discountAmount: 20_000, totalAmount: 230_000 });
      const voucherSeeds: { issuedAt: Date; expiresAt: Date; used?: boolean }[] = [
        { issuedAt: new Date(now - 10 * day), expiresAt: new Date(now + 5 * day) },
        { issuedAt: new Date(now - 10 * day), expiresAt: new Date(now + 60 * day) },
        { issuedAt: new Date(now - 100 * day), expiresAt: new Date(now - 3 * day) },
        { issuedAt: new Date(now - 40 * day), expiresAt: new Date(now + 50 * day), used: true },
      ];
      for (const [index, seed] of voucherSeeds.entries()) {
        const cardOrderId = await order(`ORD-E2E-CUST-${layout}-${index + 1}`);
        const [card] = await tx
          .insert(thankYouCards)
          .values({ orderId: cardOrderId, tokenHash: `e2e-customer-card-${layout}-${index}-${randomUUID()}`, status: "claimed", claimDeadline: new Date(now + 20 * day), printedByStaffUserId: printer.id, claimedByCustomerId: customer.id, claimedAt: seed.issuedAt })
          .returning({ id: thankYouCards.id });
        if (!card) throw new Error("failed to seed an e2e customer card");
        await tx.insert(vouchers).values({
          cardId: card.id,
          customerId: customer.id,
          issuedAt: seed.issuedAt,
          expiresAt: seed.expiresAt,
          ...(seed.used ? { status: "used", usedOrderId, usedAt: new Date(now - day) } : {}),
        });
      }

      const [guest] = await tx.insert(customers).values({ name: E2E_GUEST_NAME(layout), email: `tamu-${layout.toLowerCase()}@e2e.ammari.test` }).returning({ id: customers.id });
      if (!guest) throw new Error(`failed to seed the e2e guest ${layout}`);
      await order(`ORD-E2E-CUST-${layout}-G`, {
        channelId: "web",
        customerId: guest.id,
        status: "cancelled",
        cancelReason: "payment_expired",
        cancelledAt: orderDay,
        paymentStatus: "expired",
        paymentExpiresAt: orderDay,
        checkoutAttemptId: randomUUID(),
        termsAcceptedAt: orderDay,
        promoOptIn: false,
        placedWithSession: false,
        shippingAmount: 15_000,
        totalAmount: 315_000,
        shippingCostAmount: 35_000,
        shippingSubsidyAmount: 20_000,
        shippingCourierCode: "jne",
        shippingServiceCode: "reg",
        shippingCourierLabel: "JNE Reguler",
        shippingWeightGrams: 900,
        shippingDestinationId: "IDNP6IDNC148IDND843IDZ12250",
        shippingQuotedAt: orderDay,
      });
    }
  });

  // The marketplace import product (see E2E_IMPORT_EMAIL above).
  await db.transaction(async (tx) => {
    const [fabric] = await tx.insert(fabrics).values({ name: "E2E Impor Fabric" }).returning({ id: fabrics.id });
    if (!fabric) throw new Error("failed to seed the e2e import fabric");
    const [color] = await tx.insert(fabricColors).values({ fabricId: fabric.id, name: "Sage" }).returning({ id: fabricColors.id });
    if (!color) throw new Error("failed to seed the e2e import colour");
    const [product] = await tx
      .insert(products)
      .values({ name: E2E_IMPORT_PRODUCT_NAME, code: "E2EIMPOR", slug: "e2e-gamis-impor", fabricId: fabric.id, closure: "front_zip", sizeMode: "sized", basePrice: 249_000 })
      .returning({ id: products.id, closure: products.closure });
    if (!product) throw new Error("failed to seed the e2e import product");
    const variantBase = { productId: product.id, fabricId: fabric.id, fabricColorId: color.id, closure: product.closure };
    await tx.insert(productVariants).values([
      { ...variantBase, sku: E2E_IMPORT_SKU_M, size: "M" },
      { ...variantBase, sku: E2E_IMPORT_SKU_L, size: "L" },
    ]);
    await tx.insert(stockMovements).values([
      { sku: E2E_IMPORT_SKU_M, qty: 20, valueAmount: 2_000_000, type: "production", refType: "manual" },
      { sku: E2E_IMPORT_SKU_L, qty: 20, valueAmount: 2_000_000, type: "production", refType: "manual" },
    ]);
  });

  // The discount product for product-discount.spec.ts (see E2E_PRODUCT_DISCOUNT_EMAIL above).
  await db.transaction(async (tx) => {
    const [fabric] = await tx.insert(fabrics).values({ name: "E2E Diskon Fabric" }).returning({ id: fabrics.id });
    if (!fabric) throw new Error("failed to seed the e2e discount fabric");
    const [color] = await tx.insert(fabricColors).values({ fabricId: fabric.id, name: "Dusty" }).returning({ id: fabricColors.id });
    if (!color) throw new Error("failed to seed the e2e discount colour");
    const [product] = await tx
      .insert(products)
      .values({ name: E2E_DISCOUNT_PRODUCT_NAME, code: "E2EDISKON", slug: "e2e-gamis-diskon", fabricId: fabric.id, closure: "front_zip", sizeMode: "sized", basePrice: 350_000 })
      .returning({ id: products.id, closure: products.closure });
    if (!product) throw new Error("failed to seed the e2e discount product");
    await tx.insert(productVariants).values({ productId: product.id, fabricId: fabric.id, fabricColorId: color.id, closure: product.closure, sku: E2E_DISCOUNT_SKU, size: "M" });

    // An unpaid checkout order with a discounted line (see E2E_DISCOUNT_ORDER_NO above). Nothing
    // is held or sold for it: the detail page is all the spec reads.
    const placedAt = new Date();
    const [order] = await tx
      .insert(orders)
      .values({
        channelId: "web",
        orderNo: E2E_DISCOUNT_ORDER_NO,
        status: "awaiting_payment",
        paymentStatus: "pending",
        checkoutAttemptId: crypto.randomUUID(),
        termsAcceptedAt: placedAt,
        promoOptIn: false,
        placedWithSession: false,
        orderDate: placedAt,
        subtotalAmount: 558_000,
        shippingAmount: 15_000,
        discountAmount: 20_000,
        totalAmount: 553_000,
        contactEmail: "pembeli-diskon@e2e.ammari.test",
        contactPhone: "+6281234567890",
        recipientName: "Siti Aminah",
        shippingAddress: "Siti Aminah, +6281298765432, Jl. Mawar 1, Coblong, Kota Bandung, Jawa Barat 40132",
        shippingAddressSnapshot: {
          version: 2,
          recipientName: "Siti Aminah",
          phone: "+6281298765432",
          addressLine: "Jl. Mawar 1, RT 01/RW 02, Kel. Sukamaju",
          notes: null,
          shippingAreaId: null,
          providerAreaId: "e2e-destination",
          province: "Jawa Barat",
          city: "Kota Bandung",
          district: "Coblong",
          subdistrict: null,
          postalCode: "40132",
        },
        paymentExpiresAt: new Date(placedAt.getTime() + 60 * 60_000),
        shippingCostAmount: 35_000,
        shippingSubsidyAmount: 20_000,
        shippingCourierCode: "jne",
        shippingServiceCode: "reg",
        shippingCourierLabel: "JNE Reguler",
        shippingWeightGrams: 1_500,
        shippingDestinationId: "e2e-destination",
        shippingQuotedAt: placedAt,
      })
      .returning({ id: orders.id });
    if (!order) throw new Error("failed to seed the e2e discount order");
    await tx.insert(orderItems).values({ orderId: order.id, sku: E2E_DISCOUNT_SKU, qty: 2, unitPrice: 279_000, listUnitPrice: 350_000, unitCost: 0 });
    await tx.insert(payments).values({
      orderId: order.id,
      provider: "midtrans",
      providerOrderId: `E2E-${E2E_DISCOUNT_ORDER_NO}-1`,
      attempt: 1,
      grossAmount: 553_000,
      status: "pending",
      expiresAt: new Date(placedAt.getTime() + 60 * 60_000),
    });
  });

  // Web checkout orders for checkout-orders.spec.ts (see E2E_CHECKOUT_ORDERS_EMAIL above).
  await db.transaction(async (tx) => {
    const [fabric] = await tx.insert(fabrics).values({ name: "E2E Web Fabric" }).returning({ id: fabrics.id });
    if (!fabric) throw new Error("failed to seed the e2e web fabric");
    const [color] = await tx.insert(fabricColors).values({ fabricId: fabric.id, name: "Sage" }).returning({ id: fabricColors.id });
    if (!color) throw new Error("failed to seed the e2e web colour");
    const [product] = await tx
      .insert(products)
      .values({ name: E2E_CHECKOUT_PRODUCT_NAME, code: "E2EWEB", slug: "e2e-gamis-web", fabricId: fabric.id, closure: "front_zip", sizeMode: "sized", basePrice: 259_000 })
      .returning({ id: products.id, closure: products.closure });
    if (!product) throw new Error("failed to seed the e2e web product");
    await tx.insert(productVariants).values({ productId: product.id, fabricId: fabric.id, fabricColorId: color.id, closure: product.closure, sku: E2E_CHECKOUT_SKU, size: "M" });
    await tx.insert(stockMovements).values({ sku: E2E_CHECKOUT_SKU, qty: 20, valueAmount: 2_000_000, type: "production", refType: "manual" });

    const now = Date.now();
    // Rp35.000 courier cost: Rp20.000 subsidy, Rp15.000 paid by the buyer.
    const total = 259_000 + 15_000;
    const base = (orderNo: string) => ({
      channelId: "web" as const,
      orderNo,
      checkoutAttemptId: crypto.randomUUID(),
      termsAcceptedAt: new Date(now),
      promoOptIn: true,
      // Logged in: these never take a thank-you card, whatever their order (card-eligibility.ts).
      placedWithSession: true,
      orderDate: new Date(now),
      subtotalAmount: 259_000,
      discountAmount: 0,
      totalAmount: total,
      contactEmail: "pembeli-web@e2e.ammari.test",
      contactPhone: "+6281234567890",
      recipientName: "Siti Aminah",
      shippingAddress: "Siti Aminah, +6281298765432, Jl. Mawar 1, Coblong, Kota Bandung, Jawa Barat 40132",
      shippingAddressSnapshot: {
        version: 2,
        recipientName: "Siti Aminah",
        phone: "+6281298765432",
        addressLine: "Jl. Mawar 1, RT 01/RW 02, Kel. Sukamaju",
        notes: null,
        shippingAreaId: null,
        providerAreaId: "e2e-destination",
        province: "Jawa Barat",
        city: "Kota Bandung",
        district: "Coblong",
        subdistrict: null,
        postalCode: "40132",
      },
      paymentExpiresAt: new Date(now + 60 * 60_000),
      shippingAmount: 15_000,
      shippingCostAmount: 35_000,
      shippingSubsidyAmount: 20_000,
      shippingCourierCode: "jne",
      shippingServiceCode: "reg",
      shippingCourierLabel: "JNE Reguler",
      shippingWeightGrams: 900,
      shippingDestinationId: "e2e-destination",
      shippingQuotedAt: new Date(now),
    });

    for (const layout of E2E_CHECKOUT_LAYOUTS) {
      const seeds = [
        { kind: "pending" as const, status: "awaiting_payment" as const, paid: false, sold: false, flags: [] as ("stock_short_at_payment" | "payment_anomaly")[] },
        { kind: "paid" as const, status: "to_ship" as const, paid: true, sold: true, flags: [] as ("stock_short_at_payment" | "payment_anomaly")[] },
        { kind: "short" as const, status: "awaiting_payment" as const, paid: true, sold: false, flags: ["stock_short_at_payment" as const] },
        { kind: "flagged" as const, status: "to_ship" as const, paid: true, sold: true, flags: ["payment_anomaly" as const] },
        { kind: "ship" as const, status: "to_ship" as const, paid: true, sold: true, flags: [] as ("stock_short_at_payment" | "payment_anomaly")[] },
        { kind: "noresi" as const, status: "shipped" as const, paid: true, sold: true, flags: [] as ("stock_short_at_payment" | "payment_anomaly")[] },
        { kind: "book" as const, status: "to_ship" as const, paid: true, sold: true, flags: [] as ("stock_short_at_payment" | "payment_anomaly")[], destination: E2E_BOOKING_AREA },
        { kind: "lost" as const, status: "to_ship" as const, paid: true, sold: true, flags: [] as ("stock_short_at_payment" | "payment_anomaly")[], destination: E2E_LOST_ANSWER_AREA },
        // A guest's first website purchase and their next one (paid an hour later).
        { kind: "first" as const, status: "to_ship" as const, paid: true, sold: true, flags: [] as ("stock_short_at_payment" | "payment_anomaly")[], guest: { paidAgoMs: 2 * 60 * 60_000 } },
        { kind: "repeat" as const, status: "to_ship" as const, paid: true, sold: true, flags: [] as ("stock_short_at_payment" | "payment_anomaly")[], guest: { paidAgoMs: 60 * 60_000 } },
      ];
      for (const seed of seeds) {
        const orderNo = e2eCheckoutOrderNo(seed.kind, layout);
        const [order] = await tx
          .insert(orders)
          .values({
            ...base(orderNo),
            status: seed.status,
            paymentStatus: seed.paid ? "paid" : "pending",
            paidAt: seed.paid ? new Date(now) : null,
            needsAttention: seed.flags,
            ...("guest" in seed && seed.guest ? { placedWithSession: false, contactEmail: `pertama-${layout}@e2e.ammari.test`, paidAt: new Date(now - seed.guest.paidAgoMs) } : {}),
            ...("destination" in seed ? { shippingDestinationId: seed.destination } : {}),
            ...(seed.status === "shipped" ? { shippedAt: new Date(now), courier: "J&T Reguler", trackingNumber: null } : {}),
          })
          .returning({ id: orders.id });
        if (!order) throw new Error(`failed to seed ${orderNo}`);
        const [item] = await tx
          .insert(orderItems)
          .values({ orderId: order.id, sku: E2E_CHECKOUT_SKU, qty: 1, unitPrice: 259_000, unitCost: seed.sold ? 100_000 : 0 })
          .returning({ id: orderItems.id });
        if (!item) throw new Error(`failed to seed ${orderNo}'s line`);
        if (seed.sold) {
          await tx.insert(stockMovements).values({ sku: E2E_CHECKOUT_SKU, qty: -1, valueAmount: -100_000, type: "sale", refType: "order_item", refId: item.id });
        }
        await tx.insert(stockReservations).values({
          orderId: order.id,
          orderItemId: item.id,
          sku: E2E_CHECKOUT_SKU,
          qty: 1,
          expiresAt: new Date(now + 75 * 60_000),
          ...(seed.sold ? { status: "consumed" as const, consumedAt: new Date(now) } : seed.paid ? { status: "released" as const, releasedAt: new Date(now) } : {}),
        });
        await tx.insert(payments).values({
          orderId: order.id,
          provider: "midtrans",
          providerOrderId: `E2E-${orderNo}-1`,
          attempt: 1,
          grossAmount: total,
          status: seed.paid ? "paid" : "pending",
          paymentType: seed.paid ? "qris" : null,
          paidAt: seed.paid ? new Date(now) : null,
          snapToken: "e2e-snap-token",
          redirectUrl: "http://localhost:3000/api/test/payments/e2e",
          expiresAt: new Date(now + 60 * 60_000),
          lastStatus: seed.paid ? { transaction_status: "settlement", payment_type: "qris" } : null,
        });
      }
    }
  });

  await ensureStaffFixture(E2E_LEGACY_ATTACHMENTS_NO_FINANCE_EMAIL, "E2E Pembelian Lama (no finance)", E2E_SUPPLIERS_ROLE_KEY);
  for (const layout of ["390", "1280"] as const) {
    const seed = E2E_LEGACY_ATTACHMENTS[layout];
    await ensureStaffFixture(seed.email, `E2E Pembelian Lama ${layout}`, OWNER_ROLE_KEY);
    const [fabric] = await db.insert(fabrics).values({ name: seed.fabric }).returning({ id: fabrics.id });
    await db
      .insert(fabricStockMovements)
      .values({ fabricId: fabric!.id, qty: 5, valueAmount: 250_000, type: "purchase", refType: "manual", purchasedAt: "2026-10-12", supplier: "Toko Lama" });
  }

  // "Dibayar dari" (see E2E_PAID_FROM above).
  await ensureStaffFixture(E2E_PAID_FROM_EMAILS["390"], "E2E Dibayar Dari 390", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_PAID_FROM_EMAILS["1280"], "E2E Dibayar Dari 1280", OWNER_ROLE_KEY);
  await db.transaction(async (tx) => {
    const [owner] = await tx.select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.email, E2E_PAID_FROM_EMAILS["390"]));
    if (!owner) throw new Error("failed to find the e2e paid-from owner");
    const [fabric] = await tx.insert(fabrics).values({ name: "E2E Katun Prive" }).returning({ id: fabrics.id });
    const [color] = await tx.insert(fabricColors).values({ fabricId: fabric!.id, name: "Hitam" }).returning({ id: fabricColors.id });
    const [product] = await tx
      .insert(products)
      .values({ name: "E2E Gamis Prive", code: "E2EPRIVE", slug: "e2e-gamis-prive", fabricId: fabric!.id, closure: "front_zip", sizeMode: "sized", basePrice: 259_000 })
      .returning({ id: products.id });
    await tx.insert(productVariants).values({ productId: product!.id, fabricId: fabric!.id, fabricColorId: color!.id, closure: "front_zip", sku: "E2E-PRIVE-M", size: "M" });
    await tx.insert(stockMovements).values({ sku: "E2E-PRIVE-M", qty: 10, valueAmount: 1_000_000, type: "production", refType: "manual" });

    const snapshotId = async (externalId: string) =>
      (await tx.insert(tiktokFinanceSnapshots).values({ kind: "payment", externalId, contentSha256: "7".repeat(64), payload: { id: externalId } }).returning({ id: tiktokFinanceSnapshots.id }))[0]!.id;
    const payoutFixture = async (paymentId: string, last4: string, paidTime: Date) => {
      await tx.insert(tiktokPayouts).values({ paymentId, amount: 150_000, currency: "IDR", status: "PAID", paidTime, bankAccountLast4: last4, contentSha256: "7".repeat(64), latestSnapshotId: await snapshotId(paymentId), fetchedAt: new Date() });
    };

    for (const layout of ["390", "1280"] as const) {
      const seed = E2E_PAID_FROM[layout];
      const [legacyFabricRow] = await tx.insert(fabrics).values({ name: seed.legacyFabric }).returning({ id: fabrics.id });
      const [movement] = await tx
        .insert(fabricStockMovements)
        .values({ fabricId: legacyFabricRow!.id, qty: 10, valueAmount: 500_000, type: "purchase", refType: "manual", purchasedAt: "2026-10-08", supplier: "Toko Lama" })
        .returning({ id: fabricStockMovements.id });
      await tx.insert(legacyPurchaseFunding).values({ fabricStockMovementId: movement!.id, paidFrom: "owner_personal" });

      const [order] = await tx
        .insert(orders)
        .values({ channelId: "whatsapp", orderNo: seed.orderNo, status: "completed", orderDate: new Date("2025-04-10T03:00:00Z"), subtotalAmount: 259_000, shippingAmount: 0, discountAmount: 0, totalAmount: 259_000 })
        .returning({ id: orders.id });
      const [item] = await tx.insert(orderItems).values({ orderId: order!.id, sku: "E2E-PRIVE-M", qty: 1, unitPrice: 259_000, unitCost: 100_000 }).returning({ id: orderItems.id });
      await tx.insert(stockMovements).values({ sku: "E2E-PRIVE-M", qty: -1, valueAmount: -100_000, type: "sale", refType: "order_item", refId: item!.id });

      await payoutFixture(`74000000000000${seed.payoutLast4}`, seed.payoutLast4, new Date("2025-05-12T03:00:00Z"));
    }

    await payoutFixture(`74000000000000${E2E_PAID_FROM_CLOSED_PAYOUT_LAST4}`, E2E_PAID_FROM_CLOSED_PAYOUT_LAST4, new Date("2025-03-12T03:00:00Z"));
    const fileId = randomUUID();
    const sha = fileId.replaceAll("-", "").padEnd(64, "0");
    await tx.insert(privateFiles).values({ id: fileId, purpose: "expense_proof", storageKey: `e2e/expense_proof/2025/03/${fileId}.jpg`, contentType: "image/jpeg", byteSize: 1, sha256: sha, originalFilename: "bukti.jpg", originalContentType: "image/jpeg", originalByteSize: 1, originalSha256: sha, uploadedByStaffUserId: owner.id });
    await tx.insert(businessExpenses).values({ expenseNo: E2E_PAID_FROM_CLOSED_EXPENSE_NO, expenseDate: "2025-03-15", category: "salary", amount: 111_000, method: "transfer", paidFrom: "owner_personal", paidFromSetAt: new Date(), proofFileId: fileId, recordedByStaffUserId: owner.id });
    await tx.insert(fiscalPeriods).values({ month: "2025-03-01", status: "closed", closedAt: new Date(), closedByStaffUserId: owner.id });
  });

  // Clears rate-limit state left over from a previous run (repeated runs within the same
  // 5-minute window would otherwise throttle out the fixture logins below). Test-only infra
  // against a local DB — never touches anything in a real environment.
  await db
    .delete(authEmailThrottle)
    .where(
      inArray(authEmailThrottle.email, [
        E2E_SUPER_ADMIN_EMAIL,
        E2E_OWNER_EMAIL,
        E2E_PRODUCTS_NO_FINANCE_EMAIL,
        E2E_PRODUCTION_STOCK_EMAIL,
        E2E_ORDERS_EMAIL,
        E2E_STOCK_RESERVATIONS_EMAIL,
        E2E_CHECKOUT_ORDERS_EMAIL,
        E2E_PACKING_EMAIL,
        E2E_PACKING_PRINT_EMAIL,
        E2E_PACKING_PRINT_WEBKIT_EMAIL,
        E2E_PURCHASES_EMAIL,
        E2E_RECEIPTS_EMAIL,
        E2E_DEFECTS_EMAIL,
        E2E_DISPOSITIONS_EMAIL,
        E2E_DEFECT_SALE_EMAIL,
        E2E_VARIANT_PHOTOS_EMAIL,
        E2E_FRESH_AFTER_SAVE_EMAIL,
        E2E_PRODUCT_DISCOUNT_EMAIL,
        E2E_PRODUCT_TYPES_EMAIL,
        E2E_EXPENSE_CATEGORIES_EMAIL,
        E2E_EXPENSE_CATEGORIES_CS_EMAIL,
        E2E_ADS_EMAIL,
        E2E_ATTACHMENTS_EMAILS["390"],
        E2E_ATTACHMENTS_EMAILS["1280"],
        E2E_EXPENSE_REDIRECTS_EMAIL,
        E2E_IMPORT_EMAIL,
        E2E_IMPORT_NO_FINANCE_EMAIL,
        E2E_LANDING_PACKING_EMAIL,
        E2E_ROLES_STAFF_ADMIN_EMAIL,
        E2E_ROLES_STAFF_OWNER_EMAIL,
        E2E_ROLES_STAFF_PACKING_EMAIL,
        E2E_CONTENT_ADMIN_EMAIL,
        E2E_ACTIVITY_LOG_ADMIN_EMAIL,
        E2E_ACTIVITY_LOG_OWNER_EMAIL,
        E2E_CUSTOMERS_OWNER_EMAIL,
        E2E_CUSTOMERS_CS_EMAIL,
        E2E_CUSTOMERS_NO_ACCESS_EMAIL,
        E2E_PAID_FROM_EMAILS["390"],
        E2E_PAID_FROM_EMAILS["1280"],
        E2E_VISITORS_EMAILS["390"],
        E2E_VISITORS_EMAILS["1280"],
        E2E_VISITORS_FORBIDDEN_EMAIL,
      ]),
    );
  await db.delete(staffAuthRateLimits);

  // "Pengunjung" (see E2E_VISITORS_EMAIL above). 7 days = yesterday + the day before: visitors 150,
  // sessions 180, page views 600, funnel 80/40/20/8, conversion 8/180 = 4,4%; Instagram via link in
  // bio 80 sessions, 6 purchases, Rp 1.800.000 (7,5%); mobile 150 of 180 sessions.
  await ensureStaffFixture(E2E_VISITORS_EMAILS["390"], "E2E Pengunjung 390", OWNER_ROLE_KEY);
  await ensureStaffFixture(E2E_VISITORS_EMAILS["1280"], "E2E Pengunjung 1280", OWNER_ROLE_KEY);
  await ensureLimitedRole(E2E_VISITORS_FORBIDDEN_ROLE_KEY, ["overview.view"]);
  await ensureStaffFixture(E2E_VISITORS_FORBIDDEN_EMAIL, "E2E Pengunjung (tanpa akses)", E2E_VISITORS_FORBIDDEN_ROLE_KEY);
  {
    const [visitedProduct] = await db.select({ id: products.id }).from(products).where(eq(products.name, E2E_VISITORS_PRODUCT_NAME)).limit(1);
    if (!visitedProduct) throw new Error("failed to find the e2e visitors product");
    const jakartaNow = new Date(Date.now() + 7 * 60 * 60_000);
    const day = (back: number) => new Date(Date.UTC(jakartaNow.getUTCFullYear(), jakartaNow.getUTCMonth(), jakartaNow.getUTCDate() - back)).toISOString().slice(0, 10);
    const yesterday = day(1);
    const dayBefore = day(2);
    await db.insert(analyticsDaily).values([
      { day: yesterday, visitors: 100, sessions: 120, pageViews: 400, funnelViewItem: 60, funnelAddToCart: 30, funnelBeginCheckout: 15, funnelPurchase: 6, purchases: 6, purchaseRevenue: 1_800_000 },
      { day: dayBefore, visitors: 50, sessions: 60, pageViews: 200, funnelViewItem: 20, funnelAddToCart: 10, funnelBeginCheckout: 5, funnelPurchase: 2, purchases: 2, purchaseRevenue: 600_000 },
    ]);
    await db.insert(analyticsDailyPages).values([
      { day: yesterday, path: "/", pageViews: 200, visitors: 90 },
      { day: yesterday, path: "/products", pageViews: 150, visitors: 60 },
      { day: yesterday, path: "(lainnya)", pageViews: 50, visitors: 20 },
      { day: dayBefore, path: "/", pageViews: 100, visitors: 40 },
      { day: dayBefore, path: "/products", pageViews: 100, visitors: 30 },
    ]);
    await db.insert(analyticsDailyProducts).values([
      { day: yesterday, productId: visitedProduct.id, views: 40, addToCarts: 20, purchases: 5 },
      { day: dayBefore, productId: visitedProduct.id, views: 10, addToCarts: 5, purchases: 1 },
    ]);
    await db.insert(analyticsDailySources).values([
      { day: yesterday, source: "instagram", viaLinkInBio: true, campaign: "lebaran", sessions: 50, visitors: 45, purchases: 4, revenue: 1_200_000 },
      { day: yesterday, source: "instagram", viaLinkInBio: false, campaign: "", sessions: 20, visitors: 18, purchases: 0, revenue: 0 },
      { day: yesterday, source: "google", viaLinkInBio: false, campaign: "", sessions: 30, visitors: 28, purchases: 2, revenue: 600_000 },
      { day: yesterday, source: "direct", viaLinkInBio: false, campaign: "", sessions: 20, visitors: 18, purchases: 0, revenue: 0 },
      { day: dayBefore, source: "instagram", viaLinkInBio: true, campaign: "lebaran", sessions: 30, visitors: 25, purchases: 2, revenue: 600_000 },
      { day: dayBefore, source: "direct", viaLinkInBio: false, campaign: "", sessions: 30, visitors: 25, purchases: 0, revenue: 0 },
    ]);
    await db.insert(analyticsDailyDevices).values([
      { day: yesterday, device: "mobile", browser: "chrome", sessions: 80 },
      { day: yesterday, device: "mobile", browser: "safari", sessions: 20 },
      { day: yesterday, device: "desktop", browser: "chrome", sessions: 20 },
      { day: dayBefore, device: "mobile", browser: "chrome", sessions: 50 },
      { day: dayBefore, device: "desktop", browser: "chrome", sessions: 10 },
    ]);
    await db.insert(analyticsDailyLocations).values([
      { day: yesterday, country: "ID", region: "Jawa Barat", city: "Bandung", sessions: 60 },
      { day: yesterday, country: "ID", region: "DKI Jakarta", city: "Jakarta", sessions: 30 },
      { day: yesterday, country: "", region: "", city: "", sessions: 30 },
      { day: dayBefore, country: "ID", region: "Jawa Barat", city: "Bandung", sessions: 40 },
      { day: dayBefore, country: "", region: "", city: "", sessions: 20 },
    ]);
  }

  // Last, so a failed seed above never leaves the port held. Playwright calls the returned
  // function as the global teardown.
  return startStorefrontStub(process.env.REVALIDATE_SECRET);
}

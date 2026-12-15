import { PageHeader, Breadcrumb } from "@ammari/ui";
import { requirePermission } from "@/lib/auth/require-permission";
import { listChannels, listOrderableVariants } from "@/lib/orders/queries";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { loadManualPaymentOptions } from "@/lib/orders/manual-payment";
import { getTikTokConnectionView } from "@ammari/commerce/tiktok";
import { defaultDb } from "@/lib/db";
import { listSellableDefectSkus } from "@/lib/defects/queries";
import { OrderForm, type TikTokEntryNotice } from "../_components/order-form";

/** `?defectSku=SKU` ("Jual sebagai barang cacat" on a defect row, D31): the form starts with a "Stok cacat"
 * line for that SKU. Ignored when the SKU has no defect pcs on hand. */
export default async function NewOrderPage({ searchParams }: { searchParams: Promise<{ defectSku?: string }> }) {
  await requirePermission("orders.manage");
  const { defectSku } = await searchParams;

  const [channels, variants, paymentOptions, tiktok, defectSkus] = await Promise.all([
    listChannels(),
    listOrderableVariants(),
    loadManualPaymentOptions(),
    getTikTokConnectionView(defaultDb),
    listSellableDefectSkus(),
  ]);
  const initialDefectSku = defectSku && defectSkus.some((row) => row.sku === defectSku) ? defectSku : null;
  // Q16 (docs/plans/tiktok-shop-integration.md): a TikTok order typed by hand while the shop is
  // connected gets a warning, never a block. No token column is read.
  const tiktokNotice: TikTokEntryNotice = tiktok?.status === "active" ? (tiktok.ordersApplyEnabled ? "applying" : "connected") : null;

  return (
    <>
      <Breadcrumb items={[...rootCrumbs("/orders"), { label: "Catat pesanan" }]} />
      <PageHeader title="Catat pesanan" description="Pesanan manual dari WhatsApp, Instagram, atau offline." />
      <OrderForm
        channels={channels}
        variants={variants}
        paymentOptions={paymentOptions}
        tiktokNotice={tiktokNotice}
        defectSkus={defectSkus}
        initialDefectSku={initialDefectSku}
      />
    </>
  );
}

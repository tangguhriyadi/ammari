"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { requirePermission } from "@/lib/auth/require-permission";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { parseRupiah } from "@/lib/products/money";
import { decimalQuantityString, optionalDecimalQuantityString } from "@/lib/production/decimal-quantity";
import { runAction, type ActionResult } from "@/lib/action-result";
import * as productionQueries from "@/lib/production/queries";
import { listFabricColorBalances } from "@/lib/inventory/fabric-stock";
import { isUuid } from "@/lib/purchases/queries";
import { toFabricUsageStock, type FabricUsageStock } from "@/lib/production/fabric-usage-stock";
import { saveAccessoryOverride } from "@/lib/production/accessory-needs";
import { closeBatchShort, postGoodsReceiptForBatch } from "@/lib/receipts/production";
import { reopenClosedBatch } from "@/lib/production/closing";
import { revalidateAdmin } from "@/lib/admin-revalidate";
import { revalidateStorefrontForSkus, skusForBatchLines } from "@/lib/storefront-stock";

// Posting consumes fabric and accessories; receiving or closing a batch moves SKU stock and
// writes a goods receipt. Every one of those shows outside /production too.
const BATCH_STOCK_SECTIONS = ["/production", "/stock", "/receipts", "/fabrics", "/accessories"] as const;

const lineSchema = z.object({
  sku: z.string().trim().min(1),
  qty: z.coerce.number().int("Jumlah harus bilangan bulat.").positive("Jumlah harus lebih dari 0."),
});

// A blank price is valid HERE (resolves to 0) — a freshly-added extra-cost line with no default
// price yet should save as 0, not block the whole draft; posting itself doesn't require any
// particular cost line to be non-zero.
const draftCostAmount = z.string().transform((value, ctx) => {
  if (value.trim() === "") return 0;
  const parsed = parseRupiah(value);
  if (parsed === null) {
    ctx.addIssue({ code: "custom", message: "Format harga tidak valid." });
    return z.NEVER;
  }
  return parsed;
});

// No `quantity` field — never submitted by the client for either cost_type. See
// lib/production/queries.ts's ExtraCostLineInput/syncExtraCostLines doc comments: a 'variable'
// line's quantity is always the batch's current total pcs, computed server-side; a 'fixed'
// line's is always exactly 1. The form only ever collects a price (labeled "Harga per pcs" or
// "Nominal" depending on the line's cost_type).
const extraCostLineSchema = z.object({
  id: z.string().uuid().optional(),
  costComponentId: z.string().uuid("Pilih komponen biaya."),
  unitPrice: draftCostAmount,
  // Who is paid for this line (plan D9). Omitted = new line takes the component's default /
  // existing line keeps its own; null = none; an id = that supplier (must be active when newly
  // chosen). See ExtraCostLineInput.supplierId in lib/production/queries.ts.
  supplierId: z.string().uuid("Supplier tidak valid.").nullable().optional(),
  // "Berlaku untuk" (migration 0047): null = Semua produk, an id = that product only (must have
  // SKUs in this save's lines, checked by the query layer). Same omitted/null/id contract as
  // supplierId. See ExtraCostLineInput.productId.
  productId: z.string().uuid("Produk tidak valid.").nullable().optional(),
});

// One source bucket of the batch's fabric usage (docs/plans/fabric-colour-stock.md D6): a colour
// of the batch's fabric, or null for "Tanpa warna". Ownership, duplicates and the sum are checked
// by the query layer.
const fabricUsageSchema = z.object({
  fabricColorId: z.string().uuid("Warna tidak valid.").nullable(),
  yards: decimalQuantityString,
});

const draftFieldsSchema = z.object({
  producedAt: z.string().date("Tanggal tidak valid."),
  fabricYards: optionalDecimalQuantityString,
  notes: z.string().trim().optional(),
  // A duplicate SKU here would hit production_batch_items_batch_sku_key (23505) at insert time
  // regardless — correctness isn't at risk — but rejecting it here gives a friendly, field-
  // scoped message instead of a raw constraint error reaching the UI.
  lines: z
    .array(lineSchema)
    .refine(
      (lines) => new Set(lines.map((line) => line.sku)).size === lines.length,
      "Satu SKU tidak boleh muncul dua kali dalam satu batch.",
    ),
  // Omitted entirely by a form rendered for a session without finance.view_profit — see
  // lib/production/queries.ts's CreateDraftInput/UpdateDraftInput doc comments. There is no
  // `costs`/fabric-cost field at all anymore — fabric cost is computed only at posting (see
  // postBatch); the draft form shows a read-only, non-binding estimate instead (see
  // fabric-usage.ts (estimateFabricUsageCost)).
  extraCosts: z.array(extraCostLineSchema).optional(),
  // The whole set of usage rows (replaces the draft's). Omitted = none; the form always sends it.
  // When non-empty, fabric_yards is their sum and `fabricYards` above is ignored.
  fabricUsages: z.array(fabricUsageSchema).max(50, "Terlalu banyak baris pemakaian kain.").default([]),
});

const createDraftSchema = draftFieldsSchema.extend({
  fabricId: z.string().uuid("Pilih bahan."),
});

export async function createDraftAction(
  input: z.input<typeof createDraftSchema>,
): Promise<ActionResult<{ id: string }>> {
  const session = await requirePermission("production.manage");
  const parsed = createDraftSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  // A session without finance.view_profit must never have its submitted extra costs (there
  // shouldn't be any — the form doesn't render those fields) applied; stripped server-side too,
  // in case a direct action call ever tries to sneak them in. `undefined`, not `?? []` — see
  // CreateDraftInput/UpdateDraftInput's own doc comments in queries.ts: coercing an omitted
  // field to `[]` would make syncExtraCostLines treat "field omitted" as "the full set is now
  // empty", silently deleting every existing extra-cost line on an update.
  const canViewProfit = session.permissionKeys.includes("finance.view_profit");
  const extraCosts = canViewProfit ? parsed.data.extraCosts : undefined;
  return runAction(async () => {
    const batch = await productionQueries.createDraft(
      {
        fabricId: parsed.data.fabricId,
        producedAt: parsed.data.producedAt,
        fabricYards: parsed.data.fabricYards,
        notes: parsed.data.notes || null,
        lines: parsed.data.lines,
        fabricUsages: parsed.data.fabricUsages,
        extraCosts,
      },
      session.staffUser.id,
    );
    revalidateAdmin("/production");
    return { id: batch.id };
  });
}

export async function updateDraftAction(
  id: string,
  input: z.input<typeof draftFieldsSchema>,
): Promise<ActionResult<{ id: string }>> {
  const session = await requirePermission("production.manage");
  const parsed = draftFieldsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  const canViewProfit = session.permissionKeys.includes("finance.view_profit");
  // See the identical comment in createDraftAction above.
  const extraCosts = canViewProfit ? parsed.data.extraCosts : undefined;
  return runAction(async () => {
    const batch = await productionQueries.updateDraft(
      id,
      {
        producedAt: parsed.data.producedAt,
        fabricYards: parsed.data.fabricYards,
        notes: parsed.data.notes || null,
        lines: parsed.data.lines,
        fabricUsages: parsed.data.fabricUsages,
        extraCosts,
      },
      session.staffUser.id,
    );
    revalidateAdmin("/production");
    return { id: batch.id };
  });
}

const idSchema = z.object({ id: z.string().uuid() });

export async function deleteDraftAction(input: z.input<typeof idSchema>): Promise<ActionResult> {
  const session = await requirePermission("production.manage");
  const parsed = idSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  const result = await runAction(async () => {
    await productionQueries.deleteDraft(parsed.data.id, session.staffUser.id);
    revalidateAdmin("/production");
    return undefined;
  });
  // Redirect from the server, not router.push() on the client: this delete is started from the
  // deleted record's own page, and the revalidation above re-renders the CURRENT page in the action
  // response, which would now hit notFound() and flash a 404 before a client-side push landed.
  if (result.ok) redirect("/production");
  return result;
}

/** Posting needs BOTH production.manage AND finance.view_profit (docs/SPEC.md-adjacent plan
 * decision) — a production.manage-only user can create/edit drafts but never posts one. */
export async function postBatchAction(
  input: z.input<typeof idSchema>,
): Promise<ActionResult<{ id: string; unitCostAmount: number; totalPcs: number }>> {
  const session = await requireAllPermissions(["production.manage", "finance.view_profit"]);
  const parsed = idSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    const posted = await productionQueries.postBatch(parsed.data.id, session.staffUser.id);
    revalidateAdmin(...BATCH_STOCK_SECTIONS);
    return posted;
  });
}

export async function suggestEligibleSkusAction(fabricId: string) {
  await requirePermission("production.manage");
  return productionQueries.listEligibleSkusForFabric(fabricId);
}

/** The "no active variants" messaging's link target (ExtraCostLines) — only called when
 * `suggestEligibleSkusAction` already came back empty for this fabric, to tell the admin WHY:
 * no product uses this fabric at all, or a product does but has zero active variants right now. */
export async function listProductsUsingFabricAction(fabricId: string) {
  await requirePermission("production.manage");
  return productionQueries.listProductsUsingFabric(fabricId);
}

/** The fabric's stock per colour bucket for the draft form's "Pemakaian kain" rows (create mode
 * re-fetches it when the fabric changes). Quantities are fine for production.manage (the draft
 * page already shows accessory stock); the value, from which a moving average is derived, only
 * with finance.view_profit. The estimate it feeds is never authoritative: postBatch values the
 * consumption from each bucket's balance AT POSTING. */
export async function getFabricUsageStockAction(fabricId: string): Promise<FabricUsageStock[]> {
  const session = await requirePermission("production.manage");
  if (!isUuid(fabricId)) return [];
  const canViewProfit = session.permissionKeys.includes("finance.view_profit");
  return toFabricUsageStock(await listFabricColorBalances(fabricId), canViewProfit);
}

const setAccessoryOverrideSchema = z.object({
  batchId: z.string().uuid(),
  accessoryId: z.string().uuid(),
  // Quantities, not cost — production.manage alone is enough (no finance.view_profit needed),
  // same reasoning getAccessoryNeedsForBatch itself is safe for any production.manage session.
  overrideQty: z.number().int().min(0).nullable(),
});

export async function setAccessoryOverrideAction(input: z.input<typeof setAccessoryOverrideSchema>): Promise<ActionResult> {
  const session = await requirePermission("production.manage");
  const parsed = setAccessoryOverrideSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    await saveAccessoryOverride(parsed.data.batchId, parsed.data.accessoryId, parsed.data.overrideQty, session.staffUser.id);
    revalidateAdmin("/production");
    return undefined;
  });
}

// ---------- Output receipts (docs/plans/suppliers-goods-receipt.md S4) ----------
// Permissions (D10): inventory.receive posts a receipt; inventory.manage short-closes a batch.
// Reversing a receipt goes through the shared reverseReceiptAction (purchases/actions.ts,
// inventory.manage), which dispatches on the receipt's source. Every action re-checks on the
// server.

/** An empty or "0" quantity means "none of this SKU in this delivery" and is dropped; anything
 * else must be a whole, positive number of pcs. */
function wholePcsSchema(message: string) {
  return z.string().transform((value, ctx) => {
    const trimmed = value.trim();
    if (trimmed === "" || /^0+$/.test(trimmed)) return 0;
    if (!/^\d{1,9}$/.test(trimmed)) {
      ctx.addIssue({ code: "custom", message });
      return z.NEVER;
    }
    return Number(trimmed);
  });
}

const batchReceiptQtySchema = wholePcsSchema("Jumlah diterima harus bilangan bulat.");
/** "Ditolak (cacat)" (S5): pcs that arrived defective go to defect stock, never to sellable stock.
 * Optional so an older client that never sends it still reads as "nothing rejected". */
const batchRejectedQtySchema = wholePcsSchema("Jumlah ditolak harus bilangan bulat.").optional();

const receiveBatchSchema = z.object({
  batchId: z.string().uuid("Batch tidak ditemukan."),
  receivedAt: z.string().date("Tanggal tidak valid."),
  receivedByName: z.string().trim().max(200, "Nama penerima terlalu panjang.").optional(),
  note: z.string().trim().max(1000, "Catatan terlalu panjang.").optional(),
  lines: z
    .array(
      z.object({
        productionBatchItemId: z.string().uuid("SKU ini bukan bagian dari batch."),
        qtyAccepted: batchReceiptQtySchema,
        qtyRejected: batchRejectedQtySchema,
      }),
    )
    .max(500, "Terlalu banyak baris dalam satu penerimaan."),
});

export async function receiveBatchAction(input: z.input<typeof receiveBatchSchema>): Promise<ActionResult<{ receiptNo: string; storefrontOk: boolean }>> {
  const session = await requirePermission("inventory.receive");
  const parsed = receiveBatchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    const { receipt } = await postGoodsReceiptForBatch(
      {
        batchId: parsed.data.batchId,
        receivedAt: parsed.data.receivedAt,
        receivedByName: parsed.data.receivedByName || null,
        note: parsed.data.note || null,
        lines: parsed.data.lines,
      },
      session.staffUser.id,
    );
    revalidateAdmin(...BATCH_STOCK_SECTIONS);
    const lineIds = parsed.data.lines.map((line) => line.productionBatchItemId);
    const storefront = await revalidateStorefrontForSkus(() => skusForBatchLines(lineIds));
    return { receiptNo: receipt.receiptNo, storefrontOk: storefront.ok };
  });
}

// The reason is required for a 'planned' batch (closeBatchShort checks it) and optional for one costed
// on delivered pcs (D30), where closing is the batch's normal finish.
const closeBatchSchema = z.object({
  batchId: z.string().uuid("Batch tidak ditemukan."),
  reason: z.string().trim().max(1000, "Alasan terlalu panjang.").default(""),
});

export async function closeBatchAction(input: z.input<typeof closeBatchSchema>): Promise<ActionResult> {
  const session = await requirePermission("inventory.manage");
  const parsed = closeBatchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    await closeBatchShort(parsed.data.batchId, parsed.data.reason, session.staffUser.id);
    revalidateAdmin(...BATCH_STOCK_SECTIONS);
    return undefined;
  });
}

const reopenBatchSchema = z.object({
  batchId: z.string().uuid("Batch tidak ditemukan."),
  reason: z.string().trim().min(1, "Alasan wajib diisi.").max(1000, "Alasan terlalu panjang."),
});

/** "Batalkan penutupan" (D30, inventory.manage): reverse the final-HPP close of a batch costed on
 * delivered pcs so it can take receipts again. */
export async function reopenBatchAction(input: z.input<typeof reopenBatchSchema>): Promise<ActionResult> {
  const session = await requirePermission("inventory.manage");
  const parsed = reopenBatchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    await reopenClosedBatch(parsed.data.batchId, parsed.data.reason, session.staffUser.id);
    revalidateAdmin(...BATCH_STOCK_SECTIONS);
    return undefined;
  });
}

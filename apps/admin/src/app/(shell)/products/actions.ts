"use server";

import { z } from "zod";
import { PRODUCT_CLOSURES, SIZE_MODES, SIZES } from "@ammari/db/schema";
import { PRODUCT_HIGHLIGHT_KEYS } from "@ammari/db/highlights";
import { generateProductCode, generateSlug } from "@ammari/db/catalog";
import { MAX_STOREFRONT_DESCRIPTION_HTML_LENGTH } from "@ammari/content-sanitize";
import { requireAnyPermission, requirePermission } from "@/lib/auth/require-permission";
import { moneyString, optionalMoneyString } from "@/lib/products/money-schema";
import { shippingWeightString } from "@/lib/products/shipping-weight";
import { runAction, type ActionResult } from "@/lib/products/action-result";
import * as productQueries from "@/lib/products/queries";
import * as discountQueries from "@/lib/products/discount-queries";
import { DISCOUNT_DATETIME_FORMAT_MESSAGE, DISCOUNT_PRICE_FORMAT_MESSAGE, jakartaLocalToUtc } from "@/lib/products/discount";
import { parseRupiah } from "@/lib/products/money";
import * as imageQueries from "@/lib/products/image-queries";
import * as storefrontQueries from "@/lib/products/storefront";
import * as recipeQueries from "@/lib/inventory/recipes";
import { isProductTypeCode } from "@/lib/product-types/codes";
import { revalidateProductSlug } from "@/lib/revalidate";
import { friendlyConstraintError } from "@/lib/products/constraint-errors";
import { revalidateAdmin } from "@/lib/admin-revalidate";

// ---------- Storefront revalidation (docs/plans/storefront-cms.md session 6) ----------
//
// Every save below that could change what a product's storefront page shows (base fields,
// storefront fields, photos/alt text) revalidates that product's slug afterward. NEVER gates on
// `is_published_on_storefront`: that would miss the unpublish transition (published -> hidden
// must ALSO clear the live page), so it's simplest and safest to just always call this — an
// internal-network POST is cheap, and revalidating a slug that was never published is a harmless
// no-op. `revalidateProductSlug` itself never throws (see lib/revalidate.ts) — a failure here can
// only ever show up as `revalidationOk: false` in the action's own returned data, never as a
// failed save. `revalidateProductAction` below is the SAME logic exposed as its own action, for
// the UI's "Coba lagi" retry button and for the photo-staging batch upload flow (one call after
// all files finish, not one per file).
async function revalidateByProductId(productId: string): Promise<boolean> {
  const slug = await productQueries.getProductSlug(productId);
  if (!slug) return true; // product no longer exists — nothing to revalidate
  const result = await revalidateProductSlug(slug);
  return result.ok;
}

export async function revalidateProductAction(productId: string): Promise<ActionResult<{ revalidationOk: boolean }>> {
  // Reachable after either a `products.manage`-gated save (base fields, photos) or a
  // `content.manage`-gated one (the Storefront section) — this action itself doesn't change
  // anything, it only re-triggers a cache invalidation, so either permission is enough.
  await requireAnyPermission(["products.manage", "content.manage"]);
  return runAction(async () => ({ revalidationOk: await revalidateByProductId(productId) }));
}

// ---------- Products ----------

// Admin pages that render product or variant data: the product pages themselves, stock (per-SKU
// rows), production (SKU picker), orders (item picker), and content (homepage product grid).
const PRODUCT_SECTIONS = ["/products", "/stock", "/production", "/orders", "/content"] as const;

// A FIXED set, not free text (owner requirement) — `z.enum` rejects any key outside
// PRODUCT_HIGHLIGHT_KEYS outright, never trusting the client's checkboxes alone. `.max(5)` and
// the no-duplicate `.refine` are both ALSO enforced at the DB level (products_highlights_max_check/
// products_highlights_no_duplicates_check, migration 0018) — kept here too so a bad request
// gets a clean validation error instead of a raw constraint-violation bubbling up. The final
// `.transform` re-sorts into PRODUCT_HIGHLIGHT_KEYS' own canonical order — display order is
// never whatever order the client happened to send, only ever this one.
const highlightsSchema = z
  .array(z.enum(PRODUCT_HIGHLIGHT_KEYS))
  .max(5, "Maksimal 5 keunggulan.")
  .refine((keys) => new Set(keys).size === keys.length, "Keunggulan tidak boleh duplikat.")
  .transform((keys) => PRODUCT_HIGHLIGHT_KEYS.filter((key) => keys.includes(key)));

// URL-safe: lowercase letters/digits, hyphen-separated, no leading/trailing/double hyphens —
// exactly the shape catalog/codes.ts's generateSlug() always produces, so an admin typing their
// own slug (rather than accepting the auto-suggestion) can't save something that would break
// `/products/[slug]` (apps/web) or collide oddly with a URL-encoded character.
const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const productSlugSchema = z
  .string()
  .trim()
  .min(1, "Slug wajib diisi.")
  .toLowerCase()
  .refine((slug) => SLUG_PATTERN.test(slug), "Slug hanya boleh huruf kecil, angka, dan tanda hubung (mis. gamis-basic).");

const createProductSchema = z.object({
  name: z.string().trim().min(1, "Nama produk wajib diisi."),
  code: z.string().trim().min(1, "Kode produk wajib diisi.").toUpperCase(),
  slug: productSlugSchema,
  fabricId: z.string().uuid("Pilih bahan."),
  closure: z.enum(PRODUCT_CLOSURES),
  sizeMode: z.enum(SIZE_MODES),
  basePrice: moneyString,
  description: z.string().trim().optional(),
  isActive: z.boolean(),
  highlights: highlightsSchema,
  // "Berat kirim (gram)": "" is not filled in yet (null); left out (a form from before this field
  // existed) keeps the stored value. Required only to publish (lib/products/storefront.ts), never
  // to save.
  shippingWeightGrams: shippingWeightString.optional(),
  // "Jenis produk" (docs/plans/product-types.md): required. Whether the type exists and is
  // active is checked against the locked row in productQueries, not here.
  productTypeCode: z
    .string({ error: "Pilih jenis produk." })
    .trim()
    .toUpperCase()
    .refine(isProductTypeCode, "Pilih jenis produk."),
});

const updateProductSchema = createProductSchema.omit({ code: true, sizeMode: true });

export async function createProductAction(
  input: z.input<typeof createProductSchema>,
): Promise<ActionResult<{ id: string }>> {
  const session = await requirePermission("products.manage");
  const parsed = createProductSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    const product = await productQueries.createProduct(
      {
        name: parsed.data.name,
        code: parsed.data.code,
        slug: parsed.data.slug,
        fabricId: parsed.data.fabricId,
        closure: parsed.data.closure,
        sizeMode: parsed.data.sizeMode,
        basePrice: parsed.data.basePrice,
        description: parsed.data.description || null,
        isActive: parsed.data.isActive,
        highlights: parsed.data.highlights,
        shippingWeightGrams: parsed.data.shippingWeightGrams,
        productTypeCode: parsed.data.productTypeCode,
      },
      session.staffUser.id,
    );
    revalidateAdmin(...PRODUCT_SECTIONS);
    return { id: product.id };
  });
}

export async function updateProductAction(
  id: string,
  input: z.input<typeof updateProductSchema>,
): Promise<ActionResult<{ id: string; revalidationOk: boolean }>> {
  const session = await requirePermission("products.manage");
  const parsed = updateProductSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    const product = await productQueries.updateProduct(
      id,
      {
        name: parsed.data.name,
        slug: parsed.data.slug,
        fabricId: parsed.data.fabricId,
        closure: parsed.data.closure,
        basePrice: parsed.data.basePrice,
        description: parsed.data.description || null,
        isActive: parsed.data.isActive,
        highlights: parsed.data.highlights,
        shippingWeightGrams: parsed.data.shippingWeightGrams,
        productTypeCode: parsed.data.productTypeCode,
      },
      session.staffUser.id,
    );
    revalidateAdmin(...PRODUCT_SECTIONS);
    const revalidationOk = (await revalidateProductSlug(product.slug)).ok;
    return { id: product.id, revalidationOk };
  }).catch((error: unknown) => {
    // Next redacts a thrown error's message and shows the crash page; a DB constraint failure
    // is returned as a form error instead. Anything else still throws.
    const message = friendlyConstraintError(error);
    if (message === null) throw error;
    return { ok: false as const, error: message };
  });
}

// ---------- Discount (docs/plans/product-discount.md, session 2) ----------
//
// Same permission as editing the base price (products.manage). Only the Rp sale price is
// accepted: the "Diskon (%)" field is display only and never sent. Datetimes arrive as the
// datetime-local value ("2026-11-01T00:00"), meant in WIB. The business rules (below the base
// price, at least 1%, window order, end not passed) are checked again in
// discountQueries.updateProductDiscount against the locked row, not here.

const discountPriceString = z.string().transform((value, ctx) => {
  if (value.trim() === "") return null;
  const parsed = parseRupiah(value);
  if (parsed === null) {
    ctx.addIssue({ code: "custom", message: DISCOUNT_PRICE_FORMAT_MESSAGE });
    return z.NEVER;
  }
  return parsed;
});

const jakartaDateTimeString = z.string().transform((value, ctx) => {
  if (value.trim() === "") return null;
  const parsed = jakartaLocalToUtc(value);
  if (parsed === null) {
    ctx.addIssue({ code: "custom", message: DISCOUNT_DATETIME_FORMAT_MESSAGE });
    return z.NEVER;
  }
  return parsed;
});

const updateProductDiscountSchema = z.object({
  discountPrice: discountPriceString,
  discountEnabled: z.boolean(),
  discountStartsAt: jakartaDateTimeString,
  discountEndsAt: jakartaDateTimeString,
});

const DISCOUNT_FIELD_BY_INPUT_KEY: Record<string, string> = {
  discountPrice: "discountPriceAmount",
  discountStartsAt: "discountStartsAt",
  discountEndsAt: "discountEndsAt",
};

export async function updateProductDiscountAction(
  productId: string,
  input: z.input<typeof updateProductDiscountSchema>,
): Promise<ActionResult<{ revalidationOk: boolean }>> {
  const session = await requirePermission("products.manage");
  const parsedId = z.string().uuid().safeParse(productId);
  if (!parsedId.success) return { ok: false, error: "Produk tidak ditemukan." };
  const parsed = updateProductDiscountSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? DISCOUNT_FIELD_BY_INPUT_KEY[issue.path[0]] : undefined;
    const error = issue?.message ?? "Input tidak valid.";
    return { ok: false, error, fieldErrors: field ? { [field]: error } : undefined };
  }
  return runAction(async () => {
    const product = await discountQueries.updateProductDiscount(
      parsedId.data,
      {
        discountPriceAmount: parsed.data.discountPrice,
        discountEnabled: parsed.data.discountEnabled,
        discountStartsAt: parsed.data.discountStartsAt,
        discountEndsAt: parsed.data.discountEndsAt,
      },
      session.staffUser.id,
    );
    revalidateAdmin(...PRODUCT_SECTIONS);
    return { revalidationOk: (await revalidateProductSlug(product.slug)).ok };
  });
}

/** "Hapus diskon": clears the sale price and dates and switches the discount off, audit logged
 * like any other discount save. */
export async function clearProductDiscountAction(productId: string): Promise<ActionResult<{ revalidationOk: boolean }>> {
  const session = await requirePermission("products.manage");
  const parsedId = z.string().uuid().safeParse(productId);
  if (!parsedId.success) return { ok: false, error: "Produk tidak ditemukan." };
  return runAction(async () => {
    const product = await discountQueries.updateProductDiscount(parsedId.data, discountQueries.CLEARED_DISCOUNT, session.staffUser.id);
    revalidateAdmin(...PRODUCT_SECTIONS);
    return { revalidationOk: (await revalidateProductSlug(product.slug)).ok };
  });
}

/** Pure client-side convenience — not a security boundary. Lets the create form pre-fill a
 * suggested slug/code as the user types a name; the real uniqueness guarantee is still the DB
 * unique constraint, enforced by createProductAction above. Exported so both the client form and
 * tests use the exact same derivation. */
export async function suggestProductIdentifiersAction(name: string): Promise<{ code: string; slug: string }> {
  return { code: generateProductCode(name), slug: generateSlug(name) };
}

// ---------- Storefront section (content.manage, NOT products.manage) ----------
//
// docs/plans/storefront-cms.md's "Admin UX"/"Security" sections — publish status, the
// storefront description, the all-size fit note, and size chart assignment are gated by
// `content.manage` specifically, separate from every other product-form field above (gated by
// `products.manage`). A staff user with one permission but not the other can use exactly one of
// these two actions, never both.

const updateProductStorefrontSchema = z.object({
  isPublishedOnStorefront: z.boolean(),
  // Raw TipTap HTML — NOT sanitized here. `storefrontQueries.updateProductStorefront` does that,
  // server-side, unconditionally, every time (see @ammari/content-sanitize's own doc comment on
  // why that boundary belongs to the one function that actually writes the column, not to this
  // schema). `.max()` here is just a fast, friendly pre-check against the sanitizer's own
  // internal cap, so an oversized paste fails with a clean message instead of the sanitizer's
  // own thrown error.
  storefrontDescriptionHtml: z
    .string()
    .max(MAX_STOREFRONT_DESCRIPTION_HTML_LENGTH, "Deskripsi terlalu panjang.")
    .optional(),
  allsizeFitNote: z.string().trim().max(300, "Catatan terlalu panjang.").optional(),
  sizeChartId: z.string().uuid("Size chart tidak valid.").nullable().optional(),
});

export async function updateProductStorefrontAction(
  productId: string,
  input: z.input<typeof updateProductStorefrontSchema>,
): Promise<ActionResult<{ id: string; revalidationOk: boolean }>> {
  const session = await requirePermission("content.manage");
  const parsed = updateProductStorefrontSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    const product = await storefrontQueries.updateProductStorefront(
      productId,
      {
        isPublishedOnStorefront: parsed.data.isPublishedOnStorefront,
        storefrontDescriptionHtml: parsed.data.storefrontDescriptionHtml ?? null,
        allsizeFitNote: parsed.data.allsizeFitNote || null,
        sizeChartId: parsed.data.sizeChartId ?? null,
      },
      session.staffUser.id,
    );
    revalidateAdmin("/products", "/content");
    const revalidationOk = (await revalidateProductSlug(product.slug)).ok;
    return { id: product.id, revalidationOk };
  });
}

// ---------- Variants ----------

const addVariantsSchema = z.object({
  productId: z.string().uuid(),
  // One or more colors, each with its own sizes — all created in a single atomic call (see
  // productQueries.addVariants' doc comment).
  selections: z
    .array(
      z.object({
        fabricColorId: z.string().uuid("Pilih warna."),
        sizes: z.array(z.enum(SIZES)).min(1, "Pilih minimal satu ukuran."),
      }),
    )
    .min(1, "Pilih minimal satu warna."),
});

export async function addVariantsAction(
  input: z.input<typeof addVariantsSchema>,
): Promise<ActionResult<{ skus: string[] }>> {
  const session = await requirePermission("products.manage");
  const parsed = addVariantsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    const { created } = await productQueries.addVariants(
      { productId: parsed.data.productId, selections: parsed.data.selections },
      session.staffUser.id,
    );
    revalidateAdmin(...PRODUCT_SECTIONS);
    return { skus: created.map((variant) => variant.sku) };
  });
}

const bulkUpdateVariantsSchema = z.object({
  productId: z.string().uuid(),
  // Every dirty row of one color-group table, saved together — see
  // productQueries.updateVariantsBulk's doc comment for the atomicity/audit-log guarantee.
  updates: z
    .array(
      z.object({
        sku: z.string().trim().min(1),
        priceOverrideAmount: optionalMoneyString.optional(),
        minStockQty: z.coerce
          .number()
          .int("Stok minimum harus bilangan bulat.")
          .nonnegative("Stok minimum tidak boleh negatif."),
      }),
    )
    .min(1),
});

export async function bulkUpdateVariantsAction(
  input: z.input<typeof bulkUpdateVariantsSchema>,
): Promise<ActionResult<{ updated: string[] }>> {
  const session = await requirePermission("products.manage");
  const parsed = bulkUpdateVariantsSchema.safeParse(input);
  if (!parsed.success) {
    // Mapped to `${sku}:${field}` keys (not just the first issue) so the UI can show each
    // invalid row's error next to ITS OWN field, not just one generic message for the whole
    // group — zod's array-schema issues carry a `path` of ["updates", rowIndex, fieldName] (the
    // "updates" segment is the object key the array sits under, NOT part of the row address),
    // and the sku for a given row index comes from the ORIGINAL (unparsed) input since parsing
    // failed.
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const [, index, field] = issue.path;
      if (typeof index !== "number" || typeof field !== "string") continue;
      const sku = input.updates[index]?.sku;
      if (!sku) continue;
      fieldErrors[`${sku}:${field}`] = issue.message;
    }
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Input tidak valid.",
      fieldErrors: Object.keys(fieldErrors).length > 0 ? fieldErrors : undefined,
    };
  }
  return runAction(async () => {
    const updated = await productQueries.updateVariantsBulk(
      {
        productId: parsed.data.productId,
        updates: parsed.data.updates.map((update) => ({
          sku: update.sku,
          priceOverrideAmount: update.priceOverrideAmount ?? null,
          minStockQty: update.minStockQty,
        })),
      },
      session.staffUser.id,
    );
    revalidateAdmin(...PRODUCT_SECTIONS);
    return { updated: updated.map((variant) => variant.sku) };
  });
}

const setVariantActiveSchema = z.object({
  sku: z.string().trim().min(1),
  isActive: z.boolean(),
});

export async function setVariantActiveAction(input: z.input<typeof setVariantActiveSchema>): Promise<ActionResult> {
  const session = await requirePermission("products.manage");
  const parsed = setVariantActiveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    await productQueries.setVariantActive(parsed.data.sku, parsed.data.isActive, session.staffUser.id);
    revalidateAdmin(...PRODUCT_SECTIONS);
    return undefined;
  });
}

// ---------- Photos ----------
//
// One file per call, by design — the client (product-photos-section.tsx) downscales each file
// in the browser (max 2400px long edge) and uploads sequentially, so a multi-file "pilih 3 foto"
// submit is 3 separate calls with their own progress/error, not one big multipart body. The
// server still independently re-validates size/type (see image-processing.ts) regardless of
// what the browser already did.

const uploadProductImageSchema = z.object({
  productId: z.string().uuid(),
  fabricColorId: z.string().uuid().nullable(),
  altText: z.string().trim().optional(),
});

export async function uploadProductImageAction(
  formData: FormData,
): Promise<ActionResult<{ id: string }>> {
  const session = await requirePermission("products.manage");

  const file = formData.get("file");
  if (!(file instanceof File)) return { ok: false, error: "File tidak ditemukan." };

  const parsed = uploadProductImageSchema.safeParse({
    productId: formData.get("productId"),
    fabricColorId: formData.get("fabricColorId") || null,
    altText: formData.get("altText") || undefined,
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };

  return runAction(async () => {
    // Note: Next.js has already fully received/parsed the multipart body before this server
    // action even starts running, so this only measures reading the already-in-memory File into
    // a Buffer — a near-zero number is expected and confirms the real network transfer time
    // (the thing a phone-on-mobile-data complaint is actually about) happens before this log,
    // outside what server-side code can time.
    const receiveStarted = performance.now();
    const fileBuffer = Buffer.from(await file.arrayBuffer());
    console.log(`[upload-timing] product image receive/parse=${(performance.now() - receiveStarted).toFixed(0)}ms bytes=${fileBuffer.length}`);
    const image = await imageQueries.uploadProductImage(
      {
        productId: parsed.data.productId,
        fabricColorId: parsed.data.fabricColorId,
        altText: parsed.data.altText,
        fileBuffer,
      },
      session.staffUser.id,
    );
    revalidateAdmin("/products", "/content");
    return { id: image.id };
  });
}

const deleteProductImageSchema = z.object({ imageId: z.string().uuid() });

export async function deleteProductImageAction(
  input: z.input<typeof deleteProductImageSchema>,
): Promise<ActionResult<{ revalidationOk: boolean }>> {
  const session = await requirePermission("products.manage");
  const parsed = deleteProductImageSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    const { productId } = await imageQueries.deleteProductImage(parsed.data.imageId, session.staffUser.id);
    revalidateAdmin("/products", "/content");
    return { revalidationOk: await revalidateByProductId(productId) };
  });
}

const reorderProductImagesSchema = z.object({
  productId: z.string().uuid(),
  fabricColorId: z.string().uuid().nullable(),
  orderedImageIds: z.array(z.string().uuid()).min(1),
});

export async function reorderProductImagesAction(
  input: z.input<typeof reorderProductImagesSchema>,
): Promise<ActionResult<{ revalidationOk: boolean }>> {
  const session = await requirePermission("products.manage");
  const parsed = reorderProductImagesSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    await imageQueries.reorderProductImages(
      { productId: parsed.data.productId, fabricColorId: parsed.data.fabricColorId, orderedImageIds: parsed.data.orderedImageIds },
      session.staffUser.id,
    );
    revalidateAdmin("/products", "/content");
    return { revalidationOk: await revalidateByProductId(parsed.data.productId) };
  });
}

const setProductThumbnailSchema = z.object({ productId: z.string().uuid(), imageId: z.string().uuid() });

export async function setProductThumbnailAction(
  input: z.input<typeof setProductThumbnailSchema>,
): Promise<ActionResult<{ revalidationOk: boolean }>> {
  const session = await requirePermission("products.manage");
  const parsed = setProductThumbnailSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    await imageQueries.setProductThumbnail(parsed.data.productId, parsed.data.imageId, session.staffUser.id);
    revalidateAdmin("/products", "/content");
    return { revalidationOk: await revalidateByProductId(parsed.data.productId) };
  });
}

const updateImageAltTextSchema = z.object({ imageId: z.string().uuid(), altText: z.string().trim().optional() });

export async function updateImageAltTextAction(
  input: z.input<typeof updateImageAltTextSchema>,
): Promise<ActionResult<{ revalidationOk: boolean }>> {
  const session = await requirePermission("products.manage");
  const parsed = updateImageAltTextSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    const { productId } = await imageQueries.updateImageAltText(parsed.data.imageId, parsed.data.altText || null, session.staffUser.id);
    revalidateAdmin("/products", "/content");
    return { revalidationOk: await revalidateByProductId(productId) };
  });
}

// ---------- Accessory recipe (BOM) ----------

const recipeLineSchema = z
  .object({
    accessoryId: z.string().uuid().optional(),
    sizeGroup: z.string().trim().optional(),
    qtyPerPcs: z.coerce.number().int("Jumlah per pcs harus bilangan bulat.").positive("Jumlah per pcs harus lebih dari 0."),
  })
  .refine((line) => Boolean(line.accessoryId) !== Boolean(line.sizeGroup), {
    message: "Pilih satu aksesoris ATAU satu grup ukuran untuk setiap baris.",
  });

const saveRecipeSchema = z.object({
  productId: z.string().uuid(),
  lines: z.array(recipeLineSchema),
});

export async function saveRecipeAction(input: z.input<typeof saveRecipeSchema>): Promise<ActionResult> {
  const session = await requirePermission("products.manage");
  const parsed = saveRecipeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input tidak valid." };
  return runAction(async () => {
    await recipeQueries.saveRecipeForProduct(
      parsed.data.productId,
      parsed.data.lines.map((line) => ({ accessoryId: line.accessoryId ?? null, sizeGroup: line.sizeGroup ?? null, qtyPerPcs: line.qtyPerPcs })),
      session.staffUser.id,
    );
    revalidateAdmin("/products", "/production");
    return undefined;
  });
}

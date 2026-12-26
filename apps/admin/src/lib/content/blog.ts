import "server-only";
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { blogPostProducts, blogPosts, blogSlugRedirects, products } from "@ammari/db/schema";
import { parseBlogCoverImage, type BlogCoverImage, type BlogPostStatus } from "@ammari/db/blog-rules";
import { ContentTooLargeError, sanitizeBlogPostHtml } from "@ammari/content-sanitize";
import { ActionError, FieldError, isPostgresErrorCode, mapUniqueViolation } from "@/lib/errors";
import { defaultDb, writeAuditLog, type Database, type Tx } from "@/lib/db";
import { jakartaLocalToUtc } from "@/lib/products/discount";
import { blogBodyImageKeys, blogDisplayStatus, hasBlogBodyText, isBlogImageKeyOfPost, type BlogDisplayStatus, type BlogPostFields } from "./blog-schemas";
import { cleanupOrphanedContentImages, uploadBlogImage, type ContentImageVariant, type UploadedContentImage } from "./content-image-queries";
import { generateHeroOgImage } from "./hero-og-image";
import { getStorageClient, getStorageKeyPrefix } from "@/lib/storage";
import { buildImageObjectKey } from "@/lib/products/image-keys";

// ---------- Blog "Catatan Ammari": admin reads and writes (docs/plans/blog.md §5) ----------
//
// One version per post: saving a published post is live (owner answer 1). Every write is a
// conditional `UPDATE ... SET revision = revision + 1 WHERE id = $1 AND deleted_at IS NULL AND
// revision = $2 RETURNING` inside a transaction (plan §5.4). Zero rows means another tab or
// device changed the post first, and the write is refused. Slug uniqueness comes from the
// partial unique index (mapped to a field error after the fact, never pre-checked), and linked
// products are replaced with delete-then-insert in the same transaction: the (post_id,
// sort_order) unique index is not deferrable, so an in-place reorder would collide mid-statement.
//
// Images (S3): the cover and every inline body image live under `content/blog/<postId>/`. A save
// refuses a key from anywhere else, then deletes, AFTER the transaction commits, the images the
// post stopped using (old cover, removed body images), the same "database first, storage second"
// order as the homepage. Soft delete keeps every image. An image uploaded but never saved stays
// an orphan in the bucket, the accepted trade-off of upload-then-reference (content-image-field).
//
// The storefront reads (`@ammari/db/blog`) are separate and untouched by this module.

export const BLOG_CONFLICT_MESSAGE = "Artikel ini baru diubah di tab/perangkat lain. Muat ulang halaman.";
const NOT_FOUND_MESSAGE = "Artikel tidak ditemukan atau sudah dihapus.";
const SLUG_TAKEN = { field: "slug", message: "Slug sudah dipakai artikel lain." };

// ---------- Reads ----------

export interface BlogPostListRow {
  id: string;
  title: string;
  slug: string;
  status: BlogPostStatus;
  displayStatus: BlogDisplayStatus;
  publishedAt: Date | null;
  updatedAt: Date;
}

const DISPLAY_ORDER: Record<BlogDisplayStatus, number> = { draft: 0, scheduled: 1, published: 2 };

/** Every non-deleted post: drafts (last edited first), then scheduled (soonest first), then
 * published (newest first). Small enough to sort in memory; filtering by status is the page's. */
export async function listBlogPosts(now: Date = new Date(), db: Database = defaultDb): Promise<BlogPostListRow[]> {
  const rows = await db
    .select({
      id: blogPosts.id,
      title: blogPosts.title,
      slug: blogPosts.slug,
      status: blogPosts.status,
      publishedAt: blogPosts.publishedAt,
      updatedAt: blogPosts.updatedAt,
    })
    .from(blogPosts)
    .where(isNull(blogPosts.deletedAt));
  return rows
    .map((row) => ({ ...row, displayStatus: blogDisplayStatus(row.status, row.publishedAt, now) }))
    .sort((a, b) => {
      const group = DISPLAY_ORDER[a.displayStatus] - DISPLAY_ORDER[b.displayStatus];
      if (group !== 0) return group;
      if (a.displayStatus === "draft") return b.updatedAt.getTime() - a.updatedAt.getTime();
      const at = a.publishedAt?.getTime() ?? 0;
      const bt = b.publishedAt?.getTime() ?? 0;
      return a.displayStatus === "scheduled" ? at - bt : bt - at;
    });
}

export interface BlogLinkedProduct {
  id: string;
  name: string;
  /** Active and published on the storefront: only then does "Produk di artikel ini" show it. */
  isAvailable: boolean;
}

export interface BlogPostForEdit {
  id: string;
  revision: number;
  title: string;
  slug: string;
  excerpt: string;
  bodyHtml: string;
  seoTitle: string | null;
  seoDescription: string | null;
  status: BlogPostStatus;
  publishedAt: Date | null;
  coverImage: BlogCoverImage | null;
  products: BlogLinkedProduct[];
  /** Once a post has been published (even if later moved back to draft), its slug changes only
   * through "Ubah slug", which leaves a redirect from the old URL. */
  slugLocked: boolean;
}

export async function getBlogPostForEdit(id: string, db: Database = defaultDb): Promise<BlogPostForEdit | null> {
  const [row] = await db
    .select({
      id: blogPosts.id,
      revision: blogPosts.revision,
      title: blogPosts.title,
      slug: blogPosts.slug,
      excerpt: blogPosts.excerpt,
      bodyHtml: blogPosts.bodyHtml,
      seoTitle: blogPosts.seoTitle,
      seoDescription: blogPosts.seoDescription,
      status: blogPosts.status,
      publishedAt: blogPosts.publishedAt,
      coverImage: blogPosts.coverImage,
    })
    .from(blogPosts)
    .where(and(eq(blogPosts.id, id), isNull(blogPosts.deletedAt)))
    .limit(1);
  if (!row) return null;
  const linked = await db
    .select({ id: products.id, name: products.name, isActive: products.isActive, isPublished: products.isPublishedOnStorefront })
    .from(blogPostProducts)
    .innerJoin(products, eq(products.id, blogPostProducts.productId))
    .where(eq(blogPostProducts.postId, id))
    .orderBy(asc(blogPostProducts.sortOrder));
  return {
    ...row,
    coverImage: parseBlogCoverImage(row.coverImage),
    products: linked.map((product) => ({ id: product.id, name: product.name, isAvailable: product.isActive && product.isPublished })),
    slugLocked: row.publishedAt !== null,
  };
}

export interface BlogProductOption {
  id: string;
  name: string;
}

/** The picker's choices: active products published on the storefront, by name. */
export async function listBlogProductOptions(db: Database = defaultDb): Promise<BlogProductOption[]> {
  return db
    .select({ id: products.id, name: products.name })
    .from(products)
    .where(and(eq(products.isActive, true), eq(products.isPublishedOnStorefront, true)))
    .orderBy(asc(products.name));
}

// ---------- Writes ----------

export interface BlogPostWriteResult {
  id: string;
  revision: number;
  slug: string;
  /** The slug before this write, when it changed (the storefront must drop the old URL too). */
  previousSlug: string | null;
  /** Published before or after this write: only then can the storefront show anything to refresh. */
  affectsStorefront: boolean;
}

const POST_COLUMNS = {
  id: blogPosts.id,
  revision: blogPosts.revision,
  title: blogPosts.title,
  slug: blogPosts.slug,
  excerpt: blogPosts.excerpt,
  bodyHtml: blogPosts.bodyHtml,
  seoTitle: blogPosts.seoTitle,
  seoDescription: blogPosts.seoDescription,
  status: blogPosts.status,
  publishedAt: blogPosts.publishedAt,
  coverImage: blogPosts.coverImage,
  ogImageKey: blogPosts.ogImageKey,
};

type PostRow = {
  id: string;
  revision: number;
  title: string;
  slug: string;
  excerpt: string;
  bodyHtml: string;
  seoTitle: string | null;
  seoDescription: string | null;
  status: BlogPostStatus;
  publishedAt: Date | null;
  coverImage: unknown;
  ogImageKey: string | null;
};

function sanitizeBody(html: string): string {
  try {
    return sanitizeBlogPostHtml(html);
  } catch (error) {
    if (error instanceof ContentTooLargeError) throw new FieldError("bodyHtml", "Isi artikel terlalu panjang.");
    throw error;
  }
}

/** The body as a length and hash, so the audit log records that it changed without storing a
 * whole article in every row. */
function bodyFingerprint(html: string): { length: number; sha256: string } {
  return { length: html.length, sha256: createHash("sha256").update(html).digest("hex") };
}

function auditSnapshot(row: PostRow, productIds: readonly string[]) {
  return {
    title: row.title,
    slug: row.slug,
    excerpt: row.excerpt,
    body: bodyFingerprint(row.bodyHtml),
    seoTitle: row.seoTitle,
    seoDescription: row.seoDescription,
    status: row.status,
    publishedAt: row.publishedAt,
    cover: coverSummary(row.coverImage),
    productIds,
  };
}

function coverSummary(value: unknown): { storageKey: string; altText: string; mobileStorageKey: string | null } | null {
  const cover = parseBlogCoverImage(value);
  return cover ? { storageKey: cover.storageKey, altText: cover.altText, mobileStorageKey: cover.mobileStorageKey } : null;
}

/** Every storage key a post references: cover (both crops) and body images. */
function referencedImageKeys(coverImage: unknown, bodyHtml: string): string[] {
  const cover = parseBlogCoverImage(coverImage);
  return [...(cover ? [cover.storageKey, ...(cover.mobileStorageKey ? [cover.mobileStorageKey] : [])] : []), ...blogBodyImageKeys(bodyHtml)];
}

/** One of this post's own uploads in THIS deploy: the folder rule, under this deploy's own key
 * prefix (a dev body naming a `prod/...` object is refused). */
function isOwnImageKey(key: string, postId: string): boolean {
  return key.startsWith(`${getStorageKeyPrefix()}content/blog/`) && isBlogImageKeyOfPost(key, postId);
}

/** Images must be this post's own uploads (see the module comment). Checked before any write. */
function assertOwnImages(postId: string, bodyHtml: string, cover: BlogPostFields["coverImage"]): void {
  if (cover && (!isOwnImageKey(cover.storageKey, postId) || (cover.mobileStorageKey !== null && !isOwnImageKey(cover.mobileStorageKey, postId)))) {
    throw new FieldError("coverImage", "Foto sampul tidak valid. Unggah ulang fotonya.");
  }
  if (blogBodyImageKeys(bodyHtml).some((key) => !isOwnImageKey(key, postId))) {
    throw new FieldError("bodyHtml", "Ada foto di isi artikel yang bukan milik artikel ini (mungkin hasil salin dari artikel lain). Hapus lalu unggah ulang lewat tombol Foto.");
  }
}

/** A key new to the post (not in the stored version) must exist in storage: an undo in the editor
 * can bring back an image a previous save already deleted, and a hand-made key would render as a
 * broken image. Checked by its smallest variant. Keys already stored are trusted. */
async function assertImagesStored(cover: BlogCoverImage | null, bodyHtml: string, storedKeys: ReadonlySet<string>): Promise<void> {
  const coverKeys = referencedImageKeys(cover, "");
  const fresh = [...new Set([...coverKeys, ...blogBodyImageKeys(bodyHtml)])].filter((key) => !storedKeys.has(key));
  if (fresh.length === 0) return;
  const storage = getStorageClient();
  const missing = (await Promise.all(fresh.map(async (key) => ((await storage.get(buildImageObjectKey(key, 400))) === null ? key : null)))).filter(
    (key): key is string => key !== null,
  );
  if (missing.length === 0) return;
  if (missing.some((key) => coverKeys.includes(key))) throw new FieldError("coverImage", "Foto sampul sudah tidak tersimpan. Unggah ulang fotonya.");
  throw new FieldError("bodyHtml", "Ada foto di isi artikel yang sudah tidak tersimpan (mungkin dihapus lalu dikembalikan dengan Undo). Hapus foto itu lalu unggah ulang.");
}

/** The cover as stored: parseBlogCoverImage's normalized shape, or null. */
function storedCover(cover: NonNullable<BlogPostFields["coverImage"]>): BlogCoverImage {
  const parsed = parseBlogCoverImage(cover);
  if (!parsed) throw new FieldError("coverImage", "Foto sampul tidak valid. Unggah ulang fotonya.");
  return parsed;
}

async function currentPost(tx: Tx | Database, id: string, expectedRevision: number): Promise<PostRow> {
  const [before] = await tx
    .select(POST_COLUMNS)
    .from(blogPosts)
    .where(and(eq(blogPosts.id, id), isNull(blogPosts.deletedAt)))
    .limit(1);
  if (!before) throw new ActionError(NOT_FOUND_MESSAGE);
  if (before.revision !== expectedRevision) throw new ActionError(BLOG_CONFLICT_MESSAGE);
  return before;
}

/** The revision guard every UPDATE carries. */
function revisionGuard(id: string, expectedRevision: number) {
  return and(eq(blogPosts.id, id), isNull(blogPosts.deletedAt), eq(blogPosts.revision, expectedRevision));
}

const nextRevision = sql`${blogPosts.revision} + 1`;

async function linkedProductIds(tx: Tx, postId: string): Promise<string[]> {
  const rows = await tx
    .select({ productId: blogPostProducts.productId })
    .from(blogPostProducts)
    .where(eq(blogPostProducts.postId, postId))
    .orderBy(asc(blogPostProducts.sortOrder));
  return rows.map((row) => row.productId);
}

/** A newly linked product must be active and published on the storefront. One that was already
 * linked may stay even if it has since been hidden (the editor flags it; the storefront skips it). */
async function assertLinkableProducts(tx: Tx, productIds: readonly string[], alreadyLinked: readonly string[]): Promise<void> {
  if (productIds.length === 0) return;
  const rows = await tx
    .select({ id: products.id, isActive: products.isActive, isPublished: products.isPublishedOnStorefront })
    .from(products)
    .where(inArray(products.id, [...productIds]));
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const productId of productIds) {
    const product = byId.get(productId);
    if (!product) throw new FieldError("productIds", "Produk yang dipilih tidak ditemukan.");
    if (!alreadyLinked.includes(productId) && !(product.isActive && product.isPublished)) {
      throw new FieldError("productIds", "Produk yang dipilih tidak tayang di toko online.");
    }
  }
}

/** Delete-then-insert, inside the caller's transaction (see this module's doc comment). */
async function replaceLinkedProducts(tx: Tx, postId: string, productIds: readonly string[]): Promise<void> {
  await tx.delete(blogPostProducts).where(eq(blogPostProducts.postId, postId));
  if (productIds.length === 0) return;
  await tx.insert(blogPostProducts).values(productIds.map((productId, sortOrder) => ({ postId, productId, sortOrder })));
}

/** What a published post must have (plan §5.3). The DB CHECK is only a backstop: it accepts an
 * emptied editor's "<p></p>", which this refuses. */
function assertPublishable(post: { excerpt: string; bodyHtml: string; coverImage: unknown }): void {
  if (post.excerpt.trim() === "") throw new FieldError("excerpt", "Ringkasan wajib diisi sebelum artikel terbit.");
  if (!hasBlogBodyText(post.bodyHtml)) throw new FieldError("bodyHtml", "Isi artikel masih kosong. Tulis dulu sebelum artikel terbit.");
  if (parseBlogCoverImage(post.coverImage) === null) throw new FieldError("coverImage", "Foto sampul wajib diisi sebelum artikel terbit.");
}

function parsePublishAt(value: string): Date | null {
  if (value.trim() === "") return null;
  const date = jakartaLocalToUtc(value);
  if (!date) throw new FieldError("publishedAt", "Tanggal terbit tidak valid.");
  return date;
}

const RETRY_MESSAGE = "Artikel sedang diubah bersamaan dari tempat lain. Coba lagi.";

/** Runs `write` in a transaction and maps a slug unique violation to a field error. The violation
 * aborts the transaction, so it can only be caught outside it. Two rare races become a "try
 * again" instead of a 500: a linked product hard-deleted between the check and the insert
 * (23503), and two published posts swapping slugs at the same moment (deadlock, 40P01). */
async function inTransaction<T>(db: Database, write: (tx: Tx) => Promise<T>, slugField = SLUG_TAKEN): Promise<T> {
  try {
    return await db.transaction(write);
  } catch (error) {
    if (isPostgresErrorCode(error, "23503") || isPostgresErrorCode(error, "40P01")) throw new ActionError(RETRY_MESSAGE);
    mapUniqueViolation(error, { blog_posts_slug_live_key: slugField });
  }
}

/** A slug taken by a new or never-published post drops any old redirect row from it: the live
 * post wins anyway, but the row would come back to life if this post were later deleted. */
async function dropRedirectFrom(tx: Tx, slug: string): Promise<void> {
  await tx.delete(blogSlugRedirects).where(eq(blogSlugRedirects.fromSlug, slug));
}

/** The first "Simpan draf" of a never-saved post: creates the row as a draft. */
export async function createBlogPost(fields: BlogPostFields, actorStaffUserId: string | null, db: Database = defaultDb): Promise<BlogPostWriteResult> {
  const bodyHtml = sanitizeBody(fields.bodyHtml);
  // Images are keyed by post id, so a post that does not exist yet cannot have any (the editor
  // disables them until the first save).
  if (fields.coverImage) throw new FieldError("coverImage", "Simpan draf dulu untuk menambahkan foto.");
  if (blogBodyImageKeys(bodyHtml).length > 0) throw new FieldError("bodyHtml", "Simpan draf dulu untuk menambahkan foto.");
  return inTransaction(db, async (tx) => {
    await assertLinkableProducts(tx, fields.productIds, []);
    const [created] = await tx
      .insert(blogPosts)
      .values({
        title: fields.title,
        slug: fields.slug,
        excerpt: fields.excerpt,
        bodyHtml,
        seoTitle: fields.seoTitle,
        seoDescription: fields.seoDescription,
        createdByStaffUserId: actorStaffUserId,
        updatedByStaffUserId: actorStaffUserId,
      })
      .returning(POST_COLUMNS);
    if (!created) throw new Error("failed to insert blog post");
    await dropRedirectFrom(tx, created.slug);
    await replaceLinkedProducts(tx, created.id, fields.productIds);
    await writeAuditLog(tx, {
      actorStaffUserId,
      action: "create",
      entityType: "blog_post",
      entityId: created.id,
      after: auditSnapshot(created, fields.productIds),
    });
    return { id: created.id, revision: created.revision, slug: created.slug, previousSlug: null, affectsStorefront: false };
  });
}

/** "Simpan" (`publish: false`) or "Terbitkan" (`publish: true`), saving the editor's fields in the
 * same transaction either way, so publishing never needs a separate save first.
 *
 * - Saving a published post is live and must stay publishable.
 * - The slug can change here only while the post has never been published; afterwards it is
 *   locked to changeBlogPostSlug, which leaves a redirect.
 * - `publishAt` (WIB datetime-local, "" = unchanged/now) applies to a publish, and to a save of an
 *   already-published post (rescheduling). A draft save ignores it, so typing a date never locks
 *   a never-published slug. A future date publishes as scheduled. */
export async function saveBlogPost(
  id: string,
  expectedRevision: number,
  fields: BlogPostFields,
  options: { publish: boolean; publishAt: string },
  actorStaffUserId: string | null,
  db: Database = defaultDb,
): Promise<BlogPostWriteResult> {
  const bodyHtml = sanitizeBody(fields.bodyHtml);
  assertOwnImages(id, bodyHtml, fields.coverImage);
  // Storage work happens BEFORE the transaction, from an unlocked read of the same revision, so no
  // pooled connection is held during S3 calls and the resize. The transaction re-checks the
  // revision, so this read can never be applied to a different version of the post.
  const current = await currentPost(db, id, expectedRevision);
  // `coverImage` absent = unchanged (a caller that does not edit the cover).
  const currentCover = parseBlogCoverImage(current.coverImage);
  const coverImage = fields.coverImage === undefined ? currentCover : fields.coverImage === null ? null : storedCover(fields.coverImage);
  await assertImagesStored(coverImage, bodyHtml, new Set(referencedImageKeys(current.coverImage, current.bodyHtml)));
  // The 1200x630 JPEG for link previews, cut from the cover (hero-og-image.ts), regenerated when
  // the cover image changes or an earlier attempt failed. Never throws: null falls back to the
  // site's OG image. A save refused later leaves at most an unused og.jpg next to its cover.
  let ogImageKey = current.ogImageKey;
  if (!coverImage) ogImageKey = null;
  else if (coverImage.storageKey !== currentCover?.storageKey || ogImageKey === null) ogImageKey = await generateHeroOgImage(coverImage.storageKey);

  const written = await inTransaction(db, async (tx) => {
    const before = await currentPost(tx, id, expectedRevision);
    // Only where the date is used (a publish, or rescheduling a published post), so a stray value
    // in the field never blocks a plain draft save.
    const requestedPublishAt = options.publish || before.status === "published" ? parsePublishAt(options.publishAt) : null;
    const slugLocked = before.publishedAt !== null;
    if (slugLocked && fields.slug !== before.slug) {
      throw new FieldError("slug", "Slug terkunci karena artikel pernah terbit. Pakai tombol \"Ubah slug\".");
    }
    const productIdsBefore = await linkedProductIds(tx, id);
    await assertLinkableProducts(tx, fields.productIds, productIdsBefore);

    const status: BlogPostStatus = options.publish ? "published" : before.status;
    let publishedAt = before.publishedAt;
    if (options.publish) publishedAt = requestedPublishAt ?? before.publishedAt ?? new Date();
    else if (before.status === "published" && requestedPublishAt) publishedAt = requestedPublishAt;
    if (status === "published") assertPublishable({ excerpt: fields.excerpt, bodyHtml, coverImage });
    const coverChanged = JSON.stringify(coverImage) !== JSON.stringify(parseBlogCoverImage(before.coverImage));

    const contentChanged =
      coverChanged ||
      fields.title !== before.title ||
      fields.excerpt !== before.excerpt ||
      bodyHtml !== before.bodyHtml ||
      fields.seoTitle !== before.seoTitle ||
      fields.seoDescription !== before.seoDescription;

    const [after] = await tx
      .update(blogPosts)
      .set({
        title: fields.title,
        slug: fields.slug,
        excerpt: fields.excerpt,
        bodyHtml,
        seoTitle: fields.seoTitle,
        seoDescription: fields.seoDescription,
        coverImage,
        ogImageKey,
        status,
        publishedAt,
        revision: nextRevision,
        updatedByStaffUserId: actorStaffUserId,
        ...(contentChanged ? { contentUpdatedAt: new Date() } : {}),
      })
      .where(revisionGuard(id, expectedRevision))
      .returning(POST_COLUMNS);
    // The real guard: the SELECT above takes no lock, so a writer that committed in between
    // leaves this UPDATE matching 0 rows (Postgres re-checks the WHERE after the row lock).
    if (!after) throw new ActionError(BLOG_CONFLICT_MESSAGE);
    if (after.slug !== before.slug) await dropRedirectFrom(tx, after.slug);

    await replaceLinkedProducts(tx, id, fields.productIds);
    await writeAuditLog(tx, {
      actorStaffUserId,
      action: options.publish ? "publish" : "update",
      entityType: "blog_post",
      entityId: id,
      before: auditSnapshot(before, productIdsBefore),
      after: auditSnapshot(after, fields.productIds),
    });
    const keptKeys = new Set(referencedImageKeys(after.coverImage, after.bodyHtml));
    const orphanedKeys = referencedImageKeys(before.coverImage, before.bodyHtml).filter((key) => !keptKeys.has(key) && isOwnImageKey(key, id));
    const result: BlogPostWriteResult = {
      id,
      revision: after.revision,
      slug: after.slug,
      previousSlug: after.slug !== before.slug ? before.slug : null,
      affectsStorefront: before.status === "published" || after.status === "published",
    };
    return { result, orphanedKeys };
  });
  // Committed: now the images the post no longer uses can go (never throws, see
  // cleanupOrphanedContentImages). This also removes an old cover's OG JPEG.
  await cleanupOrphanedContentImages(written.orphanedKeys);
  return written.result;
}

/** "Foto" in the editor (cover or inline): the post must exist and not be deleted, since the
 * image is keyed under its id (plan §8). Uploads to storage only: the image becomes part of the
 * post with the next save. */
export async function uploadBlogPostImage(
  input: { postId: string; kind: "cover" | "inline"; variant: ContentImageVariant; fileBuffer: Buffer },
  db: Database = defaultDb,
): Promise<UploadedContentImage> {
  const [post] = await db
    .select({ id: blogPosts.id })
    .from(blogPosts)
    .where(and(eq(blogPosts.id, input.postId), isNull(blogPosts.deletedAt)))
    .limit(1);
  if (!post) throw new ActionError(NOT_FOUND_MESSAGE);
  if (input.kind === "inline" && input.variant !== "desktop") throw new ActionError("Foto di isi artikel tidak punya versi HP.");
  return uploadBlogImage(input);
}

/** "Jadikan draf": hidden from the storefront at once. `published_at` is kept, so the slug stays
 * locked and a later re-publish keeps the original date unless a new one is given. */
export async function unpublishBlogPost(id: string, expectedRevision: number, actorStaffUserId: string | null, db: Database = defaultDb): Promise<BlogPostWriteResult> {
  return inTransaction(db, async (tx) => {
    const before = await currentPost(tx, id, expectedRevision);
    if (before.status !== "published") throw new ActionError("Artikel ini sudah berstatus draf.");
    const [after] = await tx
      .update(blogPosts)
      .set({ status: "draft", revision: nextRevision, updatedByStaffUserId: actorStaffUserId })
      .where(revisionGuard(id, expectedRevision))
      .returning(POST_COLUMNS);
    if (!after) throw new ActionError(BLOG_CONFLICT_MESSAGE);
    await writeAuditLog(tx, {
      actorStaffUserId,
      action: "unpublish",
      entityType: "blog_post",
      entityId: id,
      before: { status: before.status },
      after: { status: after.status },
    });
    return { id, revision: after.revision, slug: after.slug, previousSlug: null, affectsStorefront: true };
  });
}

/** "Ubah slug" (plan §3.3): the slug update, then the redirect bookkeeping, in one transaction.
 * A redirect row for the NEW slug is deleted first (a live slug always wins, and a rename back
 * A -> B -> A must not leave a redirect from a slug to itself). The old slug gets a redirect only
 * if the post was ever published: a never-live URL has nobody to redirect. */
export async function changeBlogPostSlug(
  id: string,
  expectedRevision: number,
  newSlug: string,
  actorStaffUserId: string | null,
  db: Database = defaultDb,
): Promise<BlogPostWriteResult> {
  const slugField = { field: "newSlug", message: SLUG_TAKEN.message };
  return inTransaction(
    db,
    async (tx) => {
      const before = await currentPost(tx, id, expectedRevision);
      if (newSlug === before.slug) throw new FieldError("newSlug", "Slug baru sama dengan slug sekarang.");
      const [after] = await tx
        .update(blogPosts)
        .set({ slug: newSlug, revision: nextRevision, updatedByStaffUserId: actorStaffUserId })
        .where(revisionGuard(id, expectedRevision))
        .returning(POST_COLUMNS);
      if (!after) throw new ActionError(BLOG_CONFLICT_MESSAGE);

      await tx.delete(blogSlugRedirects).where(eq(blogSlugRedirects.fromSlug, newSlug));
      if (before.publishedAt !== null) {
        await tx
          .insert(blogSlugRedirects)
          .values({ fromSlug: before.slug, postId: id })
          .onConflictDoUpdate({ target: blogSlugRedirects.fromSlug, set: { postId: id } });
      }
      await writeAuditLog(tx, {
        actorStaffUserId,
        action: "change_slug",
        entityType: "blog_post",
        entityId: id,
        before: { slug: before.slug },
        after: { slug: after.slug },
      });
      return { id, revision: after.revision, slug: after.slug, previousSlug: before.slug, affectsStorefront: before.status === "published" };
    },
    slugField,
  );
}

/** Soft delete: gone from the admin list and the storefront, row and images kept, slug freed for
 * a new post (owner answer 5). */
export async function deleteBlogPost(id: string, expectedRevision: number, actorStaffUserId: string | null, db: Database = defaultDb): Promise<BlogPostWriteResult> {
  return inTransaction(db, async (tx) => {
    const before = await currentPost(tx, id, expectedRevision);
    const [after] = await tx
      .update(blogPosts)
      .set({ deletedAt: new Date(), revision: nextRevision, updatedByStaffUserId: actorStaffUserId })
      .where(revisionGuard(id, expectedRevision))
      .returning(POST_COLUMNS);
    if (!after) throw new ActionError(BLOG_CONFLICT_MESSAGE);
    await writeAuditLog(tx, {
      actorStaffUserId,
      action: "delete",
      entityType: "blog_post",
      entityId: id,
      before: { title: before.title, slug: before.slug, status: before.status },
    });
    return { id, revision: after.revision, slug: after.slug, previousSlug: null, affectsStorefront: before.status === "published" };
  });
}

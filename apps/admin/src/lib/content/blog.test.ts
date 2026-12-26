import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import sharp from "sharp";
import { InMemoryStorageClient } from "@ammari/storage";
import { __setStorageClientForTests, getStorageKeyPrefix } from "@/lib/storage";
import { buildImageObjectKey } from "@/lib/products/image-keys";
import { withRollback, type TestTx } from "@ammari/db/test-utils";
import { insertProductVariant } from "@ammari/db/test-fixtures";
import { auditLog, blogImageDeletions, blogPostProducts, blogPosts, blogSlugRedirects, products } from "@ammari/db/schema";
import { getBlogSlugRedirect, getPublishedBlogPost } from "@ammari/db/blog";
import {
  BLOG_CONFLICT_MESSAGE,
  changeBlogPostSlug,
  createBlogPost,
  deleteBlogPost,
  getBlogPostForEdit,
  listBlogPosts,
  listBlogProductOptions,
  regenerateBlogOgImages,
  saveBlogPost,
  sweepBlogImageDeletions,
  BLOG_IMAGE_DELETE_GRACE_MS,
  unpublishBlogPost,
  uploadBlogPostImage,
} from "./blog";
import type { BlogPostFields } from "./blog-schemas";

// docs/plans/blog.md §5.3-§5.4 against ammari_test, each test rolled back. Every write path is
// checked for its revision guard, as the S1 review asked.

const ACTOR = null;
const COVER = { storageKey: "content/blog/a/b", altText: "Gamis hitam", width: 1600, height: 900, mobileStorageKey: null, mobileWidth: null, mobileHeight: null };
const DAY = 24 * 60 * 60 * 1000;

function fields(overrides: Partial<BlogPostFields> = {}): BlogPostFields {
  return {
    title: "Tips memilih gamis",
    slug: "tips-memilih-gamis",
    excerpt: "Ringkasan artikel",
    bodyHtml: "<p>Isi artikel</p>",
    seoTitle: null,
    seoDescription: null,
    productIds: [],
    ...overrides,
  };
}

/** S3 builds the cover upload; until then a test sets the cover directly. */
async function setCover(tx: TestTx, id: string) {
  await tx.update(blogPosts).set({ coverImage: COVER }).where(eq(blogPosts.id, id));
}

async function publishableProduct(tx: TestTx): Promise<string> {
  const { product } = await insertProductVariant(tx);
  await tx.update(products).set({ isPublishedOnStorefront: true }).where(eq(products.id, product.id));
  return product.id;
}

async function rejection(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the write to be refused");
}

async function auditActions(tx: TestTx, id: string): Promise<string[]> {
  const rows = await tx.select({ action: auditLog.action }).from(auditLog).where(and(eq(auditLog.entityType, "blog_post"), eq(auditLog.entityId, id))).orderBy(auditLog.createdAt);
  return rows.map((row) => row.action);
}

/** A published post (cover set), for the tests that start from one. */
async function publishedPost(tx: TestTx, overrides: Partial<BlogPostFields> = {}, publishAt = "") {
  const created = await createBlogPost(fields(overrides), ACTOR, tx);
  await setCover(tx, created.id);
  return saveBlogPost(created.id, created.revision, fields(overrides), { publish: true, publishAt }, ACTOR, tx);
}

describe("createBlogPost", () => {
  test("creates a draft at revision 1, sanitizes the body and writes an audit row", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields({ bodyHtml: '<p onclick="x">Halo<script>alert(1)</script></p>' }), ACTOR, tx);
      expect(created).toMatchObject({ revision: 1, slug: "tips-memilih-gamis", affectsStorefront: false });
      const post = await getBlogPostForEdit(created.id, tx);
      expect(post).toMatchObject({ status: "draft", publishedAt: null, bodyHtml: "<p>Halo</p>", slugLocked: false, products: [] });
      expect(await auditActions(tx, created.id)).toEqual(["create"]);
      const [row] = await tx.select({ after: auditLog.after }).from(auditLog).where(eq(auditLog.entityId, created.id));
      // The body is fingerprinted, never stored whole in the log.
      expect((row!.after as { body: unknown }).body).toEqual({ length: "<p>Halo</p>".length, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    });
  });

  test("a duplicate live slug is a friendly field error, and a soft-deleted post's slug can be reused", async () => {
    await withRollback(async (tx) => {
      const first = await createBlogPost(fields(), ACTOR, tx);
      const error = await rejection(() => createBlogPost(fields(), ACTOR, tx));
      expect(error).toMatchObject({ field: "slug", message: "Slug sudah dipakai artikel lain." });
      await deleteBlogPost(first.id, first.revision, ACTOR, tx);
      const second = await createBlogPost(fields(), ACTOR, tx);
      expect(second.id).not.toBe(first.id);
    });
  });

  test("an oversized body is a field error", async () => {
    await withRollback(async (tx) => {
      const error = await rejection(() => createBlogPost(fields({ bodyHtml: "x".repeat(200_001) }), ACTOR, tx));
      expect(error).toMatchObject({ field: "bodyHtml" });
    });
  });
});

describe("revision guard on every write path", () => {
  test("save, publish, unpublish, slug change and delete all refuse a stale revision and change nothing", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields(), ACTOR, tx);
      await setCover(tx, created.id);
      const saved = await saveBlogPost(created.id, created.revision, fields({ title: "Judul baru" }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect(saved.revision).toBe(2);
      const stale = created.revision;

      const attempts: [string, () => Promise<unknown>][] = [
        ["save", () => saveBlogPost(created.id, stale, fields({ title: "Tab lama" }), { publish: false, publishAt: "" }, ACTOR, tx)],
        ["publish", () => saveBlogPost(created.id, stale, fields(), { publish: true, publishAt: "" }, ACTOR, tx)],
        ["change slug", () => changeBlogPostSlug(created.id, stale, "slug-dari-tab-lama", ACTOR, tx)],
        ["delete", () => deleteBlogPost(created.id, stale, ACTOR, tx)],
      ];
      for (const [name, attempt] of attempts) {
        expect((await rejection(attempt)).message, name).toBe(BLOG_CONFLICT_MESSAGE);
      }

      const published = await saveBlogPost(created.id, saved.revision, fields({ title: "Judul baru" }), { publish: true, publishAt: "" }, ACTOR, tx);
      expect(published.revision).toBe(3);
      expect((await rejection(() => unpublishBlogPost(created.id, saved.revision, ACTOR, tx))).message).toBe(BLOG_CONFLICT_MESSAGE);

      const post = await getBlogPostForEdit(created.id, tx);
      expect(post).toMatchObject({ revision: 3, title: "Judul baru", slug: "tips-memilih-gamis", status: "published" });
      expect(await auditActions(tx, created.id)).toEqual(["create", "update", "publish"]);
    });
  });

  test("a deleted or unknown post is refused, not silently written", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields(), ACTOR, tx);
      const deleted = await deleteBlogPost(created.id, created.revision, ACTOR, tx);
      const error = await rejection(() => saveBlogPost(created.id, deleted.revision, fields(), { publish: false, publishAt: "" }, ACTOR, tx));
      expect(error.message).toMatch(/tidak ditemukan/);
      expect((await rejection(() => deleteBlogPost("0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a0b", 1, ACTOR, tx))).message).toMatch(/tidak ditemukan/);
    });
  });
});

describe("publishing", () => {
  test("needs an excerpt, real body text and a cover", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields(), ACTOR, tx);
      const noCover = await rejection(() => saveBlogPost(created.id, 1, fields(), { publish: true, publishAt: "" }, ACTOR, tx));
      expect(noCover).toMatchObject({ field: "coverImage" });
      await setCover(tx, created.id);
      for (const bodyHtml of ["<p></p>", "<p>&nbsp;</p>", "<h2> </h2><p><br></p>"]) {
        const empty = await rejection(() => saveBlogPost(created.id, 1, fields({ bodyHtml }), { publish: true, publishAt: "" }, ACTOR, tx));
        expect(empty, bodyHtml).toMatchObject({ field: "bodyHtml" });
      }
      const noExcerpt = await rejection(() => saveBlogPost(created.id, 1, fields({ excerpt: "" }), { publish: true, publishAt: "" }, ACTOR, tx));
      expect(noExcerpt).toMatchObject({ field: "excerpt" });

      const published = await saveBlogPost(created.id, 1, fields(), { publish: true, publishAt: "" }, ACTOR, tx);
      expect(published.affectsStorefront).toBe(true);
      expect((await getPublishedBlogPost("tips-memilih-gamis", tx))?.title).toBe("Tips memilih gamis");
    });
  });

  test("saving a published post is live, and refuses to empty it", async () => {
    await withRollback(async (tx) => {
      const published = await publishedPost(tx);
      const error = await rejection(() => saveBlogPost(published.id, published.revision, fields({ bodyHtml: "<p></p>" }), { publish: false, publishAt: "" }, ACTOR, tx));
      expect(error).toMatchObject({ field: "bodyHtml" });
      const saved = await saveBlogPost(published.id, published.revision, fields({ title: "Judul langsung tayang" }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect(saved.affectsStorefront).toBe(true);
      expect((await getPublishedBlogPost("tips-memilih-gamis", tx))?.title).toBe("Judul langsung tayang");
    });
  });

  test("a future WIB date publishes as scheduled; a save can reschedule; a bad date is a field error", async () => {
    await withRollback(async (tx) => {
      const published = await publishedPost(tx, {}, "2099-01-01T08:00");
      const post = await getBlogPostForEdit(published.id, tx);
      expect(post?.publishedAt?.toISOString()).toBe("2099-01-01T01:00:00.000Z");
      const [row] = await listBlogPosts(new Date(), tx);
      expect(row?.displayStatus).toBe("scheduled");

      await saveBlogPost(published.id, published.revision, fields(), { publish: false, publishAt: "2099-02-01T00:00" }, ACTOR, tx);
      expect((await getBlogPostForEdit(published.id, tx))?.publishedAt?.toISOString()).toBe("2099-01-31T17:00:00.000Z");

      const bad = await rejection(() => saveBlogPost(published.id, published.revision + 1, fields(), { publish: false, publishAt: "2099-02-30T00:00" }, ACTOR, tx));
      expect(bad).toMatchObject({ field: "publishedAt" });
    });
  });

  test("a draft save ignores the date (even a malformed one), so typing one never locks a never-published slug", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields(), ACTOR, tx);
      const saved = await saveBlogPost(created.id, created.revision, fields(), { publish: false, publishAt: "2099-01-01T08:00" }, ACTOR, tx);
      await saveBlogPost(created.id, saved.revision, fields(), { publish: false, publishAt: "bukan tanggal" }, ACTOR, tx);
      expect(await getBlogPostForEdit(created.id, tx)).toMatchObject({ publishedAt: null, slugLocked: false });
    });
  });

  test("content_updated_at moves only when visible content changes", async () => {
    await withRollback(async (tx) => {
      const published = await publishedPost(tx);
      const read = async () => (await tx.select({ at: blogPosts.contentUpdatedAt }).from(blogPosts).where(eq(blogPosts.id, published.id)))[0]!.at;
      const first = await read();
      const productId = await publishableProduct(tx);
      const linked = await saveBlogPost(published.id, published.revision, fields({ productIds: [productId] }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect((await read()).getTime()).toBe(first.getTime());
      await new Promise((resolve) => setTimeout(resolve, 5));
      await saveBlogPost(published.id, linked.revision, fields({ productIds: [productId], excerpt: "Ringkasan baru" }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect((await read()).getTime()).toBeGreaterThan(first.getTime());
    });
  });
});

describe("unpublishBlogPost", () => {
  test("hides the post, keeps its date (slug stays locked), and refuses a draft", async () => {
    await withRollback(async (tx) => {
      const published = await publishedPost(tx);
      const draft = await unpublishBlogPost(published.id, published.revision, ACTOR, tx);
      expect(draft.affectsStorefront).toBe(true);
      expect(await getPublishedBlogPost("tips-memilih-gamis", tx)).toBeNull();
      expect(await getBlogPostForEdit(published.id, tx)).toMatchObject({ status: "draft", slugLocked: true });
      expect((await rejection(() => unpublishBlogPost(published.id, draft.revision, ACTOR, tx))).message).toMatch(/sudah berstatus draf/);
      expect(await auditActions(tx, published.id)).toEqual(["create", "publish", "unpublish"]);
    });
  });
});

describe("slugs", () => {
  test("a new or never-published post taking a slug drops an old redirect row from it", async () => {
    await withRollback(async (tx) => {
      const published = await publishedPost(tx);
      await changeBlogPostSlug(published.id, published.revision, "pindah", ACTOR, tx);
      expect(await getBlogSlugRedirect("tips-memilih-gamis", tx)).toMatchObject({ slug: "pindah" });
      const created = await createBlogPost(fields({ title: "Baru" }), ACTOR, tx);
      expect(await tx.select().from(blogSlugRedirects).where(eq(blogSlugRedirects.fromSlug, "tips-memilih-gamis"))).toEqual([]);

      await changeBlogPostSlug(published.id, published.revision + 1, "pindah-lagi", ACTOR, tx);
      expect(await getBlogSlugRedirect("pindah", tx)).toMatchObject({ slug: "pindah-lagi" });
      await saveBlogPost(created.id, created.revision, fields({ title: "Baru", slug: "pindah" }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect(await tx.select().from(blogSlugRedirects).where(eq(blogSlugRedirects.fromSlug, "pindah"))).toEqual([]);
    });
  });

  test("a never-published post's slug changes with a normal save", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields(), ACTOR, tx);
      const saved = await saveBlogPost(created.id, created.revision, fields({ slug: "slug-lain" }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect(saved).toMatchObject({ slug: "slug-lain", previousSlug: "tips-memilih-gamis", affectsStorefront: false });
      expect(await tx.select().from(blogSlugRedirects)).toEqual([]);
    });
  });

  test("once published, a save cannot change the slug", async () => {
    await withRollback(async (tx) => {
      const published = await publishedPost(tx);
      const error = await rejection(() => saveBlogPost(published.id, published.revision, fields({ slug: "slug-lain" }), { publish: false, publishAt: "" }, ACTOR, tx));
      expect(error).toMatchObject({ field: "slug" });
    });
  });

  test("Ubah slug writes a redirect from the old slug; A -> B -> A leaves no self-redirect", async () => {
    await withRollback(async (tx) => {
      const published = await publishedPost(tx);
      const renamed = await changeBlogPostSlug(published.id, published.revision, "slug-baru", ACTOR, tx);
      expect(renamed).toMatchObject({ slug: "slug-baru", previousSlug: "tips-memilih-gamis", affectsStorefront: true });
      expect(await getBlogSlugRedirect("tips-memilih-gamis", tx)).toMatchObject({ slug: "slug-baru" });

      const back = await changeBlogPostSlug(published.id, renamed.revision, "tips-memilih-gamis", ACTOR, tx);
      const redirects = await tx.select({ fromSlug: blogSlugRedirects.fromSlug }).from(blogSlugRedirects).where(eq(blogSlugRedirects.postId, published.id));
      expect(redirects.map((row) => row.fromSlug)).toEqual(["slug-baru"]);
      expect(await getBlogSlugRedirect("slug-baru", tx)).toMatchObject({ slug: "tips-memilih-gamis" });
      expect(back.revision).toBe(renamed.revision + 1);
      expect(await auditActions(tx, published.id)).toEqual(["create", "publish", "change_slug", "change_slug"]);
    });
  });

  test("Ubah slug: same slug, a taken slug, and a live slug winning over another post's old redirect", async () => {
    await withRollback(async (tx) => {
      const first = await publishedPost(tx);
      const other = await createBlogPost(fields({ slug: "artikel-lain", title: "Lain" }), ACTOR, tx);
      expect(await rejection(() => changeBlogPostSlug(first.id, first.revision, "tips-memilih-gamis", ACTOR, tx))).toMatchObject({ field: "newSlug" });
      expect(await rejection(() => changeBlogPostSlug(first.id, first.revision, "artikel-lain", ACTOR, tx))).toMatchObject({
        field: "newSlug",
        message: "Slug sudah dipakai artikel lain.",
      });
      // "first" is renamed away; "other" then takes the freed slug. The old redirect must go.
      const renamed = await changeBlogPostSlug(first.id, first.revision, "nama-baru", ACTOR, tx);
      await changeBlogPostSlug(other.id, other.revision, "tips-memilih-gamis", ACTOR, tx);
      expect(await tx.select().from(blogSlugRedirects).where(eq(blogSlugRedirects.fromSlug, "tips-memilih-gamis"))).toEqual([]);
      expect(renamed.slug).toBe("nama-baru");
    });
  });
});

describe("linked products", () => {
  test("replaced as a set in order (reorder works), capped by the DB at 4", async () => {
    await withRollback(async (tx) => {
      const [a, b, c] = [await publishableProduct(tx), await publishableProduct(tx), await publishableProduct(tx)];
      const created = await createBlogPost(fields({ productIds: [a, b] }), ACTOR, tx);
      const reordered = await saveBlogPost(created.id, created.revision, fields({ productIds: [b, a, c] }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect((await getBlogPostForEdit(created.id, tx))?.products.map((product) => product.id)).toEqual([b, a, c]);
      await saveBlogPost(created.id, reordered.revision, fields({ productIds: [c] }), { publish: false, publishAt: "" }, ACTOR, tx);
      const links = await tx.select().from(blogPostProducts).where(eq(blogPostProducts.postId, created.id));
      expect(links).toEqual([{ postId: created.id, productId: c, sortOrder: 0 }]);
    });
  });

  test("a refused write rolls the product links back with everything else", async () => {
    await withRollback(async (tx) => {
      const [a, b] = [await publishableProduct(tx), await publishableProduct(tx)];
      const created = await createBlogPost(fields({ productIds: [a] }), ACTOR, tx);
      // No cover: the publish is refused after the links would have been replaced.
      const error = await rejection(() => saveBlogPost(created.id, created.revision, fields({ productIds: [b, a], title: "Judul lain" }), { publish: true, publishAt: "" }, ACTOR, tx));
      expect(error).toMatchObject({ field: "coverImage" });
      expect(await getBlogPostForEdit(created.id, tx)).toMatchObject({ revision: 1, title: "Tips memilih gamis", products: [{ id: a }] });
    });
  });

  test("a new link must be a published product; an existing one stays when it is later hidden, and is flagged", async () => {
    await withRollback(async (tx) => {
      const { product: hidden } = await insertProductVariant(tx);
      const error = await rejection(() => createBlogPost(fields({ productIds: [hidden.id] }), ACTOR, tx));
      expect(error).toMatchObject({ field: "productIds" });
      const unknown = await rejection(() => createBlogPost(fields({ productIds: ["0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a0b"] }), ACTOR, tx));
      expect(unknown).toMatchObject({ field: "productIds" });

      const shown = await publishableProduct(tx);
      const created = await createBlogPost(fields({ productIds: [shown] }), ACTOR, tx);
      await tx.update(products).set({ isPublishedOnStorefront: false }).where(eq(products.id, shown));
      const saved = await saveBlogPost(created.id, created.revision, fields({ productIds: [shown], excerpt: "Lagi" }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect(saved.revision).toBe(2);
      expect((await getBlogPostForEdit(created.id, tx))?.products).toEqual([{ id: shown, name: expect.any(String), isAvailable: false }]);
      expect((await listBlogProductOptions(tx)).some((option) => option.id === shown)).toBe(false);
    });
  });
});

describe("deleteBlogPost and listBlogPosts", () => {
  test("soft delete hides the post from the admin and the storefront; the list orders drafts, scheduled, published", async () => {
    await withRollback(async (tx) => {
      const now = Date.now();
      const old = await publishedPost(tx, { slug: "lama", title: "Lama" });
      await tx.update(blogPosts).set({ publishedAt: new Date(now - 2 * DAY) }).where(eq(blogPosts.id, old.id));
      await publishedPost(tx, { slug: "baru", title: "Baru" });
      await publishedPost(tx, { slug: "nanti", title: "Nanti" }, "2099-01-01T00:00");
      await createBlogPost(fields({ slug: "draf", title: "Draf" }), ACTOR, tx);
      const gone = await publishedPost(tx, { slug: "dihapus", title: "Dihapus" });

      const deleted = await deleteBlogPost(gone.id, gone.revision, ACTOR, tx);
      expect(deleted.affectsStorefront).toBe(true);
      expect(await getBlogPostForEdit(gone.id, tx)).toBeNull();
      expect(await getPublishedBlogPost("dihapus", tx)).toBeNull();

      // Read a moment after the writes: "Baru" was published at the transaction's now().
      const list = await listBlogPosts(new Date(Date.now() + 1000), tx);
      expect(list.map((row) => [row.title, row.displayStatus])).toEqual([
        ["Draf", "draft"],
        ["Nanti", "scheduled"],
        ["Baru", "published"],
        ["Lama", "published"],
      ]);
      expect(await auditActions(tx, gone.id)).toEqual(["create", "publish", "delete"]);
    });
  });
});

// ---------- S3: cover, inline images, OG JPEG, orphan cleanup ----------

const IMAGE_A = "1c7a6b3f-5d2e-4b9f-8a3c-2d4e6f8a0b1c";
const IMAGE_B = "2d8b7c4a-6e3f-4c0a-9b4d-3e5f7a9b1c2d";
const IMAGE_C = "3e9c8d5b-7f4a-4d1b-8c5e-4f6a8b0c2d3e";

/** As the upload builds it, under this deploy's key prefix (S3_KEY_PREFIX). */
function imageKey(postId: string, imageId: string): string {
  return `${getStorageKeyPrefix()}content/blog/${postId}/${imageId}`;
}

function coverOf(storageKey: string, overrides: Record<string, unknown> = {}) {
  return { storageKey, altText: "Gamis hitam", width: 1600, height: 900, mobileStorageKey: null, mobileWidth: null, mobileHeight: null, ...overrides };
}

function bodyWithImage(key: string): string {
  return `<p>Isi artikel</p><figure><img data-key="${key}" alt="Foto" width="800" height="600" /><figcaption>Keterangan</figcaption></figure>`;
}

async function jpeg(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 105, g: 90, b: 90 } } }).jpeg().toBuffer();
}

describe("blog images", () => {
  let storage: InMemoryStorageClient;

  beforeEach(() => {
    storage = new InMemoryStorageClient();
    __setStorageClientForTests(storage);
  });
  afterEach(() => {
    __setStorageClientForTests(undefined);
    vi.restoreAllMocks();
  });

  /** Stands in for an upload: the 1600px WebP the OG generator reads, the 800px preview and the
   * 400px variant the "still stored" check reads. */
  async function storeImage(key: string): Promise<void> {
    const webp = await sharp(await jpeg(1600, 900)).webp().toBuffer();
    await storage.put(buildImageObjectKey(key, 400), webp, "image/webp");
    await storage.put(buildImageObjectKey(key, 1600), webp, "image/webp");
    await storage.put(buildImageObjectKey(key, 800), webp, "image/webp");
  }

  function hasObjectsUnder(key: string): boolean {
    return [...storage.objects.keys()].some((objectKey) => objectKey.startsWith(`${key}/`));
  }

  test("the cover is saved with the revision guard, publishes, and gets a 1200x630 OG JPEG", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields(), ACTOR, tx);
      const key = imageKey(created.id, IMAGE_A);
      await storeImage(key);
      const published = await saveBlogPost(created.id, created.revision, fields({ coverImage: coverOf(key, { altText: "  Gamis hitam  ", sizes: [400, 800, 1600] }) }), { publish: true, publishAt: "" }, ACTOR, tx);
      const [row] = await tx.select({ coverImage: blogPosts.coverImage, ogImageKey: blogPosts.ogImageKey, status: blogPosts.status }).from(blogPosts).where(eq(blogPosts.id, created.id));
      expect(row).toMatchObject({ status: "published", ogImageKey: `${key}/og.jpg`, coverImage: { storageKey: key, altText: "Gamis hitam", sizes: [400, 800, 1600] } });
      const og = await sharp(storage.objects.get(`${key}/og.jpg`)!.body).metadata();
      expect([og.format, og.width, og.height]).toEqual(["jpeg", 1200, 630]);
      expect(published.revision).toBe(created.revision + 1);
      const [audit] = await tx.select({ after: auditLog.after }).from(auditLog).where(and(eq(auditLog.entityId, created.id), eq(auditLog.action, "publish")));
      expect(audit?.after).toMatchObject({ cover: { storageKey: key, altText: "Gamis hitam" } });
    });
  });

  test("a save without coverImage keeps the cover; null removes it, and a published post cannot lose it", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields(), ACTOR, tx);
      const key = imageKey(created.id, IMAGE_A);
      await storeImage(key);
      const withCover = await saveBlogPost(created.id, created.revision, fields({ coverImage: coverOf(key) }), { publish: false, publishAt: "" }, ACTOR, tx);
      const kept = await saveBlogPost(created.id, withCover.revision, fields({ title: "Judul baru" }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect((await getBlogPostForEdit(created.id, tx))?.coverImage?.storageKey).toBe(key);
      const published = await saveBlogPost(created.id, kept.revision, fields(), { publish: true, publishAt: "" }, ACTOR, tx);
      const refused = await rejection(() => saveBlogPost(created.id, published.revision, fields({ coverImage: null }), { publish: false, publishAt: "" }, ACTOR, tx));
      expect(refused).toMatchObject({ field: "coverImage", message: "Foto sampul wajib diisi sebelum artikel terbit." });
      await unpublishBlogPost(created.id, published.revision, ACTOR, tx);
      await saveBlogPost(created.id, published.revision + 1, fields({ coverImage: null }), { publish: false, publishAt: "" }, ACTOR, tx);
      const [row] = await tx.select({ coverImage: blogPosts.coverImage, ogImageKey: blogPosts.ogImageKey }).from(blogPosts).where(eq(blogPosts.id, created.id));
      expect(row).toEqual({ coverImage: null, ogImageKey: null });
    });
  });

  test("replacing the cover and removing a body image delete exactly those objects (with the old OG), after the save", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields(), ACTOR, tx);
      const [coverA, coverB, inline, inlineKept] = [IMAGE_A, IMAGE_B, IMAGE_C, "4fad9e6c-8a5b-4e2c-9d6f-5a7b9c1d3e4f"].map((id) => imageKey(created.id, id));
      for (const key of [coverA!, coverB!, inline!, inlineKept!]) await storeImage(key);
      const first = await saveBlogPost(
        created.id,
        created.revision,
        fields({ coverImage: coverOf(coverA!), bodyHtml: bodyWithImage(inline!) + bodyWithImage(inlineKept!) }),
        { publish: false, publishAt: "" },
        ACTOR,
        tx,
      );
      expect(storage.objects.has(`${coverA}/og.jpg`)).toBe(true);
      await saveBlogPost(created.id, first.revision, fields({ coverImage: coverOf(coverB!), bodyHtml: bodyWithImage(inlineKept!) }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect(hasObjectsUnder(coverA!)).toBe(false);
      expect(hasObjectsUnder(inline!)).toBe(false);
      expect(hasObjectsUnder(coverB!)).toBe(true);
      expect(hasObjectsUnder(inlineKept!)).toBe(true);
      expect(storage.objects.has(`${coverB}/og.jpg`)).toBe(true);
    });
  });

  /** A published post holding one cover and one body photo, both stored. */
  async function livePostWithPhotos(tx: TestTx) {
    const created = await createBlogPost(fields(), ACTOR, tx);
    const cover = imageKey(created.id, IMAGE_A);
    const photo = imageKey(created.id, IMAGE_B);
    await storeImage(cover);
    await storeImage(photo);
    const live = await saveBlogPost(created.id, created.revision, fields({ coverImage: coverOf(cover), bodyHtml: bodyWithImage(photo) }), { publish: true, publishAt: "" }, ACTOR, tx);
    return { id: created.id, revision: live.revision, cover, photo };
  }

  async function queued(tx: TestTx): Promise<{ key: string; deleteAfter: Date }[]> {
    const rows = await tx.select({ key: blogImageDeletions.storageKey, deleteAfter: blogImageDeletions.deleteAfter }).from(blogImageDeletions);
    return rows;
  }

  test("a live post's removed photo and replaced cover stay in storage for the grace period, queued, not deleted at once", async () => {
    await withRollback(async (tx) => {
      const { id, revision, cover, photo } = await livePostWithPhotos(tx);
      const newCover = imageKey(id, IMAGE_C);
      await storeImage(newCover);
      const before = Date.now();
      await saveBlogPost(id, revision, fields({ coverImage: coverOf(newCover), bodyHtml: "<p>Isi tanpa foto</p>" }), { publish: false, publishAt: "" }, ACTOR, tx);

      // The storefront may still be serving the old page for up to an hour: the objects are all there.
      expect(hasObjectsUnder(cover)).toBe(true);
      expect(hasObjectsUnder(photo)).toBe(true);
      expect(storage.objects.has(`${cover}/og.jpg`)).toBe(true);
      const rows = await queued(tx);
      expect(rows.map((row) => row.key).sort()).toEqual([cover, photo].sort());
      for (const row of rows) {
        expect(row.deleteAfter.getTime()).toBeGreaterThanOrEqual(before + BLOG_IMAGE_DELETE_GRACE_MS);
        expect(row.deleteAfter.getTime()).toBeLessThanOrEqual(Date.now() + BLOG_IMAGE_DELETE_GRACE_MS);
      }
      // The new cover is not queued.
      expect(hasObjectsUnder(newCover)).toBe(true);
    });
  });

  test("the sweep deletes a queued image (and an old cover's OG) only once it is due", async () => {
    await withRollback(async (tx) => {
      const { id, revision, cover, photo } = await livePostWithPhotos(tx);
      const next = imageKey(id, IMAGE_C);
      await storeImage(next);
      await saveBlogPost(id, revision, fields({ coverImage: coverOf(next), bodyHtml: "<p>Isi tanpa foto</p>" }), { publish: false, publishAt: "" }, ACTOR, tx);

      const early = new Date(Date.now() + BLOG_IMAGE_DELETE_GRACE_MS - 60_000);
      expect(await sweepBlogImageDeletions(tx, early)).toBe(0);
      expect(hasObjectsUnder(cover)).toBe(true);
      expect(await queued(tx)).toHaveLength(2);

      const due = new Date(Date.now() + BLOG_IMAGE_DELETE_GRACE_MS + 60_000);
      expect(await sweepBlogImageDeletions(tx, due)).toBe(2);
      expect(hasObjectsUnder(cover)).toBe(false);
      expect(hasObjectsUnder(photo)).toBe(false);
      expect(storage.objects.has(`${cover}/og.jpg`)).toBe(false);
      expect(hasObjectsUnder(next)).toBe(true);
      expect(await queued(tx)).toEqual([]);
      // Nothing left: a second sweep is a no-op.
      expect(await sweepBlogImageDeletions(tx, due)).toBe(0);
    });
  });

  test("a photo brought back by Undo leaves the queue, and a later sweep keeps its objects", async () => {
    await withRollback(async (tx) => {
      const { id, revision, photo } = await livePostWithPhotos(tx);
      const removed = await saveBlogPost(id, revision, fields({ bodyHtml: "<p>Isi tanpa foto</p>" }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect((await queued(tx)).map((row) => row.key)).toEqual([photo]);
      // Undo: the photo is still in storage (grace period), so the save is accepted and de-queues it.
      await saveBlogPost(id, removed.revision, fields({ bodyHtml: bodyWithImage(photo) }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect(await queued(tx)).toEqual([]);
      await sweepBlogImageDeletions(tx, new Date(Date.now() + 10 * BLOG_IMAGE_DELETE_GRACE_MS));
      expect(hasObjectsUnder(photo)).toBe(true);
    });
  });

  test("the sweep never deletes a key a post still references, even if a stale queue row names it", async () => {
    await withRollback(async (tx) => {
      const { photo } = await livePostWithPhotos(tx);
      await tx.insert(blogImageDeletions).values({ storageKey: photo, deleteAfter: new Date(Date.now() - 1000) });
      expect(await sweepBlogImageDeletions(tx)).toBe(1);
      expect(hasObjectsUnder(photo)).toBe(true);
      expect(await queued(tx)).toEqual([]);
    });
  });

  test("a draft's removed photo is still deleted right away (it was never public)", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields(), ACTOR, tx);
      const photo = imageKey(created.id, IMAGE_A);
      await storeImage(photo);
      const saved = await saveBlogPost(created.id, created.revision, fields({ bodyHtml: bodyWithImage(photo) }), { publish: false, publishAt: "" }, ACTOR, tx);
      await saveBlogPost(created.id, saved.revision, fields({ bodyHtml: "<p>Isi</p>" }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect(hasObjectsUnder(photo)).toBe(false);
      expect(await queued(tx)).toEqual([]);
    });
  });

  test("a sweep that fails is logged and never throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = {
      update: () => {
        throw new Error("db down");
      },
    } as unknown as Parameters<typeof sweepBlogImageDeletions>[0];
    expect(await sweepBlogImageDeletions(broken)).toBe(0);
    expect(error).toHaveBeenCalled();
  });

  test("a refused save deletes nothing", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields(), ACTOR, tx);
      const key = imageKey(created.id, IMAGE_A);
      await storeImage(key);
      const saved = await saveBlogPost(created.id, created.revision, fields({ bodyHtml: bodyWithImage(key) }), { publish: false, publishAt: "" }, ACTOR, tx);
      await rejection(() => saveBlogPost(created.id, saved.revision - 1, fields({ bodyHtml: "<p>tanpa foto</p>" }), { publish: false, publishAt: "" }, ACTOR, tx));
      await rejection(() => saveBlogPost(created.id, saved.revision, fields({ bodyHtml: "<p>tanpa foto</p>", excerpt: "" }), { publish: true, publishAt: "" }, ACTOR, tx));
      expect(hasObjectsUnder(key)).toBe(true);
    });
  });

  test("a cover or body image of another post is refused before anything is written", async () => {
    await withRollback(async (tx) => {
      const mine = await createBlogPost(fields(), ACTOR, tx);
      const other = await createBlogPost(fields({ slug: "artikel-lain" }), ACTOR, tx);
      const foreign = imageKey(other.id, IMAGE_A);
      expect(await rejection(() => saveBlogPost(mine.id, mine.revision, fields({ coverImage: coverOf(foreign) }), { publish: false, publishAt: "" }, ACTOR, tx))).toMatchObject({
        field: "coverImage",
      });
      expect(
        await rejection(() => saveBlogPost(mine.id, mine.revision, fields({ coverImage: coverOf(imageKey(mine.id, IMAGE_A), { mobileStorageKey: foreign, mobileWidth: 750, mobileHeight: 1000 }) }), { publish: false, publishAt: "" }, ACTOR, tx)),
      ).toMatchObject({ field: "coverImage" });
      expect(await rejection(() => saveBlogPost(mine.id, mine.revision, fields({ bodyHtml: bodyWithImage(foreign) }), { publish: false, publishAt: "" }, ACTOR, tx))).toMatchObject({
        field: "bodyHtml",
      });
      expect((await getBlogPostForEdit(mine.id, tx))?.revision).toBe(mine.revision);
    });
  });

  test("a never-saved post cannot carry images", async () => {
    await withRollback(async (tx) => {
      const id = "0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a0b";
      expect(await rejection(() => createBlogPost(fields({ coverImage: coverOf(imageKey(id, IMAGE_A)) }), ACTOR, tx))).toMatchObject({ field: "coverImage" });
      expect(await rejection(() => createBlogPost(fields({ bodyHtml: bodyWithImage(imageKey(id, IMAGE_A)) }), ACTOR, tx))).toMatchObject({ field: "bodyHtml" });
    });
  });

  test("an OG failure never fails the save, and the next save retries it", async () => {
    await withRollback(async (tx) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const created = await createBlogPost(fields(), ACTOR, tx);
      const key = imageKey(created.id, IMAGE_A);
      // Only the small variant exists: the image passes the "stored" check, but the OG JPEG
      // (cut from the 1600px variant) cannot be generated.
      await storage.put(buildImageObjectKey(key, 400), Buffer.from("x"), "image/webp");
      const first = await saveBlogPost(created.id, created.revision, fields({ coverImage: coverOf(key) }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect((await tx.select({ og: blogPosts.ogImageKey }).from(blogPosts).where(eq(blogPosts.id, created.id)))[0]?.og).toBeNull();
      await storeImage(key);
      await saveBlogPost(created.id, first.revision, fields({ coverImage: coverOf(key) }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect((await tx.select({ og: blogPosts.ogImageKey }).from(blogPosts).where(eq(blogPosts.id, created.id)))[0]?.og).toBe(`${key}/og.jpg`);
    });
  });

  test("regenerateBlogOgImages fills a missing og key, skips deleted and cover-less posts, and counts a failed one", async () => {
    await withRollback(async (tx) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const published = await createBlogPost(fields({ slug: "satu-artikel", title: "Satu" }), ACTOR, tx);
      const failing = await createBlogPost(fields({ slug: "dua-artikel", title: "Dua" }), ACTOR, tx);
      const noCover = await createBlogPost(fields({ slug: "tiga-artikel", title: "Tiga" }), ACTOR, tx);
      const deleted = await createBlogPost(fields({ slug: "empat-artikel", title: "Empat" }), ACTOR, tx);
      const keyA = imageKey(published.id, IMAGE_A);
      const keyB = imageKey(failing.id, IMAGE_B);
      const keyC = imageKey(deleted.id, IMAGE_C);
      await storeImage(keyA);
      await storeImage(keyC);
      // An old post: a cover, published, but saved before the JPEG existed (og key null).
      await tx.update(blogPosts).set({ coverImage: coverOf(keyA), status: "published", publishedAt: new Date() }).where(eq(blogPosts.id, published.id));
      await tx.update(blogPosts).set({ coverImage: coverOf(keyB) }).where(eq(blogPosts.id, failing.id));
      await tx.update(blogPosts).set({ coverImage: coverOf(keyC), deletedAt: new Date() }).where(eq(blogPosts.id, deleted.id));

      const result = await regenerateBlogOgImages(tx);
      expect(result).toEqual({ checked: 2, regenerated: 1, failed: 1, changedPublishedSlugs: ["satu-artikel"] });
      const og = async (id: string) => (await tx.select({ og: blogPosts.ogImageKey, revision: blogPosts.revision }).from(blogPosts).where(eq(blogPosts.id, id)))[0];
      expect((await og(published.id))?.og).toBe(`${keyA}/og.jpg`);
      expect((await og(published.id))?.revision).toBe(published.revision);
      expect((await og(failing.id))?.og).toBeNull();
      expect((await og(noCover.id))?.og).toBeNull();
      expect((await og(deleted.id))?.og).toBeNull();
      expect(storage.objects.has(`${keyC}/og.jpg`)).toBe(false);

      // Repeating it is harmless: nothing changed, so nothing to revalidate.
      expect((await regenerateBlogOgImages(tx)).changedPublishedSlugs).toEqual([]);
    });
  });

  test("uploadBlogPostImage stores under the post's folder, and refuses a missing or deleted post, a too-small inline photo, or an inline phone crop", async () => {
    await withRollback(async (tx) => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      const created = await createBlogPost(fields(), ACTOR, tx);
      const [ok, small] = [await jpeg(800, 600), await jpeg(500, 400)];
      const inline = await uploadBlogPostImage({ postId: created.id, kind: "inline", variant: "desktop", fileBuffer: ok }, tx);
      expect(inline.storageKey).toMatch(new RegExp(`^(?:[a-z0-9_-]+/)*content/blog/${created.id}/[0-9a-f-]{36}$`));
      expect(hasObjectsUnder(inline.storageKey)).toBe(true);
      expect(await rejection(() => uploadBlogPostImage({ postId: created.id, kind: "inline", variant: "desktop", fileBuffer: small }, tx))).toMatchObject({
        message: expect.stringContaining("minimal 600x300"),
      });
      // The cover keeps the homepage minimum.
      await rejection(() => uploadBlogPostImage({ postId: created.id, kind: "cover", variant: "desktop", fileBuffer: ok }, tx));
      await rejection(() => uploadBlogPostImage({ postId: created.id, kind: "inline", variant: "mobile", fileBuffer: ok }, tx));
      await deleteBlogPost(created.id, created.revision, ACTOR, tx);
      expect(await rejection(() => uploadBlogPostImage({ postId: created.id, kind: "inline", variant: "desktop", fileBuffer: ok }, tx))).toMatchObject({
        message: "Artikel tidak ditemukan atau sudah dihapus.",
      });
    });
  });

  test("an image key not in storage (undo after a save deleted it, or made up) is refused; one already saved is not re-checked", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields(), ACTOR, tx);
      const [stored, gone] = [imageKey(created.id, IMAGE_A), imageKey(created.id, IMAGE_B)];
      await storeImage(stored);
      const saved = await saveBlogPost(created.id, created.revision, fields({ coverImage: coverOf(stored), bodyHtml: bodyWithImage(stored) }), { publish: false, publishAt: "" }, ACTOR, tx);
      expect(await rejection(() => saveBlogPost(created.id, saved.revision, fields({ bodyHtml: bodyWithImage(stored) + bodyWithImage(gone) }), { publish: false, publishAt: "" }, ACTOR, tx))).toMatchObject({
        field: "bodyHtml",
      });
      expect(await rejection(() => saveBlogPost(created.id, saved.revision, fields({ coverImage: coverOf(gone) }), { publish: false, publishAt: "" }, ACTOR, tx))).toMatchObject({
        field: "coverImage",
      });
      // The stored image vanishing from storage later does not block saving the post.
      storage.objects.clear();
      await saveBlogPost(created.id, saved.revision, fields({ title: "Judul lain", coverImage: coverOf(stored), bodyHtml: bodyWithImage(stored) }), { publish: false, publishAt: "" }, ACTOR, tx);
    });
  });

  test("a key under another deploy's prefix is refused, even in this post's folder", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields(), ACTOR, tx);
      const foreignDeploy = `otherenv/content/blog/${created.id}/${IMAGE_A}`;
      expect(await rejection(() => saveBlogPost(created.id, created.revision, fields({ bodyHtml: bodyWithImage(foreignDeploy) }), { publish: false, publishAt: "" }, ACTOR, tx))).toMatchObject({
        field: "bodyHtml",
      });
    });
  });

  test("a soft delete keeps every image", async () => {
    await withRollback(async (tx) => {
      const created = await createBlogPost(fields(), ACTOR, tx);
      const [cover, inline] = [imageKey(created.id, IMAGE_A), imageKey(created.id, IMAGE_B)];
      await storeImage(cover);
      await storeImage(inline);
      const saved = await saveBlogPost(created.id, created.revision, fields({ coverImage: coverOf(cover), bodyHtml: bodyWithImage(inline) }), { publish: false, publishAt: "" }, ACTOR, tx);
      await deleteBlogPost(created.id, saved.revision, ACTOR, tx);
      expect(hasObjectsUnder(cover) && hasObjectsUnder(inline)).toBe(true);
    });
  });
});

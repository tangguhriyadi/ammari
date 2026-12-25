import { describe, expect, test } from "vitest";
import { blogPostProducts, blogPosts, blogSlugRedirects } from "../src/schema";
import { getBlogSlugRedirect, getPublishedBlogPost, getPublishedBlogPostIndex, liveBlogPost, liveBlogPosts } from "../src/storefront/blog";
import { insertProductVariant } from "./fixtures";
import { withRollback, type TestTx } from "./helpers";

// The blog's storefront reads (docs/plans/blog.md §6.2): published + not deleted, scheduled
// included (the caller filters by time), explicit columns only, linked products in sort order.

const COVER = {
  storageKey: "content/blog/a/b",
  altText: "Gamis hitam",
  width: 1600,
  height: 900,
  mobileStorageKey: null,
  mobileWidth: null,
  mobileHeight: null,
  sizes: [400, 800, 1600],
};

const DAY = 24 * 60 * 60 * 1000;

async function insertPost(tx: TestTx, values: Partial<typeof blogPosts.$inferInsert> & { slug: string }) {
  const [row] = await tx
    .insert(blogPosts)
    .values({
      title: `Judul ${values.slug}`,
      status: "published",
      publishedAt: new Date(Date.now() - DAY),
      coverImage: COVER,
      excerpt: "Ringkasan artikel",
      bodyHtml: "<p>Isi artikel</p>",
      ...values,
    })
    .returning();
  if (!row) throw new Error("failed to insert blog post fixture");
  return row;
}

describe("getPublishedBlogPostIndex", () => {
  test("lists published, non-deleted posts newest first, scheduled included, drafts and deleted excluded", async () => {
    await withRollback(async (tx) => {
      const now = Date.now();
      await insertPost(tx, { slug: "lama", publishedAt: new Date(now - 3 * DAY) });
      await insertPost(tx, { slug: "baru", publishedAt: new Date(now - DAY) });
      await insertPost(tx, { slug: "terjadwal", publishedAt: new Date(now + DAY) });
      await insertPost(tx, { slug: "draf", status: "draft", publishedAt: null });
      await insertPost(tx, { slug: "dihapus", deletedAt: new Date() });

      const index = await getPublishedBlogPostIndex(tx);
      expect(index.map((post) => post.slug)).toEqual(["terjadwal", "baru", "lama"]);
      expect(index[1]).toEqual({
        id: expect.any(String),
        slug: "baru",
        title: "Judul baru",
        excerpt: "Ringkasan artikel",
        coverImage: COVER,
        publishedAt: expect.any(Date),
        contentUpdatedAt: expect.any(Date),
      });
      // The summary never carries the body or any internal column.
      expect(Object.keys(index[0]!).sort()).toEqual(["contentUpdatedAt", "coverImage", "excerpt", "id", "publishedAt", "slug", "title"]);

      expect(liveBlogPosts(index, new Date(now)).map((post) => post.slug)).toEqual(["baru", "lama"]);
      expect(liveBlogPosts(index, new Date(now + 2 * DAY)).map((post) => post.slug)).toEqual(["terjadwal", "baru", "lama"]);
    });
  });

  test("a malformed stored cover reads as null instead of throwing", async () => {
    await withRollback(async (tx) => {
      await insertPost(tx, { slug: "sampul-rusak", coverImage: { storageKey: "x" } });
      const [post] = await getPublishedBlogPostIndex(tx);
      expect(post?.coverImage).toBeNull();
    });
  });
});

describe("getPublishedBlogPost", () => {
  test("returns the body, SEO fields and linked product ids in sort order", async () => {
    await withRollback(async (tx) => {
      const { product: first } = await insertProductVariant(tx);
      const { product: second } = await insertProductVariant(tx);
      const post = await insertPost(tx, { slug: "dengan-produk", seoTitle: "Judul SEO", seoDescription: "Deskripsi SEO", ogImageKey: "og/x.jpg" });
      await tx.insert(blogPostProducts).values([
        { postId: post.id, productId: second.id, sortOrder: 0 },
        { postId: post.id, productId: first.id, sortOrder: 1 },
      ]);

      const found = await getPublishedBlogPost("dengan-produk", tx);
      expect(found).toMatchObject({
        id: post.id,
        slug: "dengan-produk",
        bodyHtml: "<p>Isi artikel</p>",
        seoTitle: "Judul SEO",
        seoDescription: "Deskripsi SEO",
        ogImageKey: "og/x.jpg",
        productIds: [second.id, first.id],
      });
    });
  });

  test("is null for a draft, a deleted post or an unknown slug; a scheduled post is returned for the caller to filter", async () => {
    await withRollback(async (tx) => {
      await insertPost(tx, { slug: "draf", status: "draft", publishedAt: null });
      await insertPost(tx, { slug: "dihapus", deletedAt: new Date() });
      await insertPost(tx, { slug: "terjadwal", publishedAt: new Date(Date.now() + DAY) });

      expect(await getPublishedBlogPost("draf", tx)).toBeNull();
      expect(await getPublishedBlogPost("dihapus", tx)).toBeNull();
      expect(await getPublishedBlogPost("tidak-ada", tx)).toBeNull();
      const scheduled = await getPublishedBlogPost("terjadwal", tx);
      expect(scheduled?.slug).toBe("terjadwal");
      expect(liveBlogPost(scheduled, new Date())).toBeNull();
      expect(liveBlogPost(scheduled, new Date(Date.now() + 2 * DAY))?.slug).toBe("terjadwal");
    });
  });

  test("a reused slug resolves to the live post, never the soft-deleted one", async () => {
    await withRollback(async (tx) => {
      await insertPost(tx, { slug: "panduan", deletedAt: new Date(), title: "Versi lama" });
      await insertPost(tx, { slug: "panduan", title: "Versi baru" });
      expect((await getPublishedBlogPost("panduan", tx))?.title).toBe("Versi baru");
    });
  });
});

describe("getBlogSlugRedirect", () => {
  test("resolves an old slug to the post's current slug while that post is published and not deleted", async () => {
    await withRollback(async (tx) => {
      const post = await insertPost(tx, { slug: "slug-baru" });
      await tx.insert(blogSlugRedirects).values([
        { fromSlug: "slug-lama", postId: post.id },
        { fromSlug: "slug-lebih-lama", postId: post.id },
      ]);
      expect(await getBlogSlugRedirect("slug-lama", tx)).toEqual({ slug: "slug-baru", publishedAt: post.publishedAt });
      expect(await getBlogSlugRedirect("slug-lebih-lama", tx)).toEqual({ slug: "slug-baru", publishedAt: post.publishedAt });
      expect(await getBlogSlugRedirect("tidak-ada", tx)).toBeNull();
    });
  });

  test("a leftover redirect from a post's own current slug is ignored (no redirect loop)", async () => {
    await withRollback(async (tx) => {
      const post = await insertPost(tx, { slug: "kembali-lagi" });
      await tx.insert(blogSlugRedirects).values({ fromSlug: "kembali-lagi", postId: post.id });
      expect(await getBlogSlugRedirect("kembali-lagi", tx)).toBeNull();
    });
  });

  test("is null when the target is a draft or deleted", async () => {
    await withRollback(async (tx) => {
      const draft = await insertPost(tx, { slug: "jadi-draf", status: "draft", publishedAt: null });
      const deleted = await insertPost(tx, { slug: "terhapus", deletedAt: new Date() });
      await tx.insert(blogSlugRedirects).values([
        { fromSlug: "ke-draf", postId: draft.id },
        { fromSlug: "ke-terhapus", postId: deleted.id },
      ]);
      expect(await getBlogSlugRedirect("ke-draf", tx)).toBeNull();
      expect(await getBlogSlugRedirect("ke-terhapus", tx)).toBeNull();
    });
  });
});

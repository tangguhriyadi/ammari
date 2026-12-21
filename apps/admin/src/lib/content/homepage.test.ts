import sharp from "sharp";
import { eq, inArray, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { withRollback, type TestDatabase } from "@ammari/db/test-utils";
import { insertProductVariant } from "@ammari/db/test-fixtures";
import { auditLog, HOMEPAGE_SECTION_KEYS, mediaVideos, productVariants, products, storefrontHomepageSections } from "@ammari/db/schema";
import type { HeroSlide } from "./homepage-schemas";
import { InMemoryStorageClient } from "@ammari/storage";
import { __setStorageClientForTests } from "@/lib/storage";
import { __setVideoSourceStorageForTests } from "@/lib/videos/runtime";
import { ActionError } from "@/lib/errors";
import { uploadContentImage } from "./content-image-queries";
import {
  discardHomepageDraft,
  getHomepageSection,
  homepageHasUnpublishedChanges,
  listPublishableProducts,
  publishHomepageSections,
  saveFeatureBlockDraft,
  saveHeroDraft,
  saveHomeVideoDraft,
  saveProductGridDraft,
  saveWhyAmmariDraft,
  sectionHasUnpublishedChanges,
  setHomepageSectionDraftVisibility,
  type HomepageSectionRow,
} from "./homepage";

const ACTOR_ID = null;

async function publishProduct(tx: TestDatabase, productId: string): Promise<void> {
  await tx.update(products).set({ isPublishedOnStorefront: true }).where(eq(products.id, productId));
}

describe("sectionHasUnpublishedChanges / homepageHasUnpublishedChanges (pure, no DB)", () => {
  function row(overrides: Partial<HomepageSectionRow> = {}): HomepageSectionRow {
    return {
      id: "row-1",
      key: "hero",
      draftIsVisible: true,
      draftContent: {},
      draftUpdatedAt: new Date(),
      publishedIsVisible: null,
      publishedContent: null,
      publishedAt: null,
      ...overrides,
    };
  }

  test("a never-published row with the seeded empty draft reports no changes", () => {
    expect(sectionHasUnpublishedChanges(row())).toBe(false);
  });

  test("a never-published row with real draft content reports changes", () => {
    expect(sectionHasUnpublishedChanges(row({ draftContent: { eyebrow: "Baru" } }))).toBe(true);
  });

  test("identical draft/published content and visibility reports no changes", () => {
    expect(
      sectionHasUnpublishedChanges(
        row({ draftContent: { eyebrow: "Sama" }, publishedContent: { eyebrow: "Sama" }, publishedIsVisible: true }),
      ),
    ).toBe(false);
  });

  test("a visibility-only difference still reports changes", () => {
    expect(
      sectionHasUnpublishedChanges(
        row({ draftIsVisible: false, draftContent: { eyebrow: "Sama" }, publishedContent: { eyebrow: "Sama" }, publishedIsVisible: true }),
      ),
    ).toBe(true);
  });

  test("homepageHasUnpublishedChanges is true if ANY row differs", () => {
    const clean = row({ draftContent: { eyebrow: "Sama" }, publishedContent: { eyebrow: "Sama" }, publishedIsVisible: true });
    const dirty = row({ key: "product_grid", draftContent: { title: "Baru" } });
    expect(homepageHasUnpublishedChanges([clean, dirty])).toBe(true);
    expect(homepageHasUnpublishedChanges([clean, clean])).toBe(false);
  });
});

describe("listPublishableProducts", () => {
  test("only returns products published on the storefront, with their active colors", async () => {
    await withRollback(async (tx) => {
      const { product, color } = await insertProductVariant(tx);
      const unpublished = await insertProductVariant(tx);

      await publishProduct(tx, product.id);
      // `unpublished.product` stays unpublished — default is_published_on_storefront = false.

      const options = await listPublishableProducts(tx);
      const ids = options.map((option) => option.id);
      expect(ids).toContain(product.id);
      expect(ids).not.toContain(unpublished.product.id);

      const published = options.find((option) => option.id === product.id);
      expect(published?.colors.map((c) => c.id)).toContain(color.id);
    });
  });

  test("still returns a published product with zero currently-active variants, just with an empty color list", async () => {
    await withRollback(async (tx) => {
      const { product, variant } = await insertProductVariant(tx);
      await publishProduct(tx, product.id);
      await tx.update(productVariants).set({ isActive: false }).where(eq(productVariants.sku, variant.sku));

      const options = await listPublishableProducts(tx);
      const published = options.find((option) => option.id === product.id);
      expect(published).toBeDefined();
      expect(published?.colors).toEqual([]);
    });
  });
});

describe("save*Draft: product/color reference validation", () => {
  test("saveHeroDraft rejects a product CTA pointing at a product not published on the storefront", async () => {
    await withRollback(async (tx) => {
      const { product } = await insertProductVariant(tx);
      await expect(
        saveHeroDraft(
          {
            isVisible: true,
            content: {
              eyebrow: "",
              headline: "Headline",
              ctaLabel: "Lihat",
              ctaTarget: { type: "product", productId: product.id, fabricColorId: null },
              image: null,
            },
          },
          ACTOR_ID,
          tx,
        ),
      ).rejects.toThrow(ActionError);
    });
  });

  test("saveHeroDraft accepts a product CTA once the product is published", async () => {
    await withRollback(async (tx) => {
      const { product, color } = await insertProductVariant(tx);
      await publishProduct(tx, product.id);

      await saveHeroDraft(
        {
          isVisible: true,
          content: {
            eyebrow: "",
            headline: "Headline",
            ctaLabel: "Lihat",
            ctaTarget: { type: "product", productId: product.id, fabricColorId: color.id },
            image: null,
          },
        },
        ACTOR_ID,
        tx,
      );

      const section = await getHomepageSection("hero", tx);
      expect(section?.draftContent).toMatchObject({ headline: "Headline" });
    });
  });

  test("saveProductGridDraft rejects a tile whose fabricColorId isn't an active color of that product", async () => {
    await withRollback(async (tx) => {
      const { product } = await insertProductVariant(tx);
      const other = await insertProductVariant(tx);
      await publishProduct(tx, product.id);
      await publishProduct(tx, other.product.id);

      await expect(
        saveProductGridDraft(
          {
            isVisible: true,
            content: { title: "Grid", tiles: [{ productId: product.id, fabricColorId: other.color.id }] },
          },
          ACTOR_ID,
          tx,
        ),
      ).rejects.toThrow(ActionError);
    });
  });

  test("saveProductGridDraft accepts multiple valid tiles and persists them in order", async () => {
    await withRollback(async (tx) => {
      const first = await insertProductVariant(tx);
      const second = await insertProductVariant(tx);
      await publishProduct(tx, first.product.id);
      await publishProduct(tx, second.product.id);

      await saveProductGridDraft(
        {
          isVisible: true,
          content: {
            title: "Grid",
            tiles: [
              { productId: first.product.id, fabricColorId: first.color.id },
              { productId: second.product.id, fabricColorId: null },
            ],
          },
        },
        ACTOR_ID,
        tx,
      );

      const section = await getHomepageSection("product_grid", tx);
      expect(section?.draftContent).toMatchObject({
        tiles: [
          { productId: first.product.id, fabricColorId: first.color.id },
          { productId: second.product.id, fabricColorId: null },
        ],
      });
    });
  });

  test("saveFeatureBlockDraft rejects an unpublished linked product", async () => {
    await withRollback(async (tx) => {
      const { product } = await insertProductVariant(tx);
      await expect(
        saveFeatureBlockDraft(
          {
            isVisible: true,
            content: {
              title: "Judul",
              subtitle: "Subjudul",
              ctaLabel: "Lihat",
              linkedProduct: { productId: product.id, fabricColorId: null },
              image: null,
            },
          },
          ACTOR_ID,
          tx,
        ),
      ).rejects.toThrow(ActionError);
    });
  });

  test("saveWhyAmmariDraft has no product reference to validate and always persists", async () => {
    await withRollback(async (tx) => {
      await saveWhyAmmariDraft(
        {
          isVisible: true,
          content: { eyebrow: "", heading: "Kenapa Pilih Kami", points: [{ icon: "syari_design", title: "Judul", text: "Teks" }] },
        },
        ACTOR_ID,
        tx,
      );
      const section = await getHomepageSection("why_ammari", tx);
      expect(section?.draftContent).toMatchObject({ heading: "Kenapa Pilih Kami" });
    });
  });
});

describe("setHomepageSectionDraftVisibility", () => {
  test("flips only draftIsVisible, leaving draftContent untouched", async () => {
    await withRollback(async (tx) => {
      await saveWhyAmmariDraft(
        { isVisible: true, content: { eyebrow: "", heading: "Judul", points: [] } },
        ACTOR_ID,
        tx,
      );
      await setHomepageSectionDraftVisibility("why_ammari", false, ACTOR_ID, tx);

      const section = await getHomepageSection("why_ammari", tx);
      expect(section?.draftIsVisible).toBe(false);
      expect(section?.draftContent).toMatchObject({ heading: "Judul" });
    });
  });
});

describe("publishHomepageSections", () => {
  test("promotes every section's draft to published and writes one audit log row per section", async () => {
    await withRollback(async (tx) => {
      await saveWhyAmmariDraft(
        { isVisible: true, content: { eyebrow: "", heading: "Kenapa Pilih Kami", points: [] } },
        ACTOR_ID,
        tx,
      );

      await publishHomepageSections(ACTOR_ID, tx);

      const section = await getHomepageSection("why_ammari", tx);
      expect(section?.publishedContent).toMatchObject({ heading: "Kenapa Pilih Kami" });
      expect(section?.publishedIsVisible).toBe(true);
      expect(section?.publishedAt).not.toBeNull();

      const entries = await tx
        .select()
        .from(auditLog)
        .where(eq(auditLog.entityType, "storefront_homepage_section"));
      const publishEntries = entries.filter((entry) => entry.action === "publish");
      expect(publishEntries.length).toBe(HOMEPAGE_SECTION_KEYS.length);
    });
  });

  test("a failure partway through rolls back EVERY section's update, including ones already issued — proving one transaction, not 4 independent writes", async () => {
    await withRollback(async (tx) => {
      await saveHeroDraft(
        {
          isVisible: true,
          content: { eyebrow: "", headline: "Headline", ctaLabel: "Lihat", ctaTarget: { type: "anchor" }, image: null },
        },
        ACTOR_ID,
        tx,
      );
      await saveProductGridDraft({ isVisible: true, content: { title: "Grid", tiles: [] } }, ACTOR_ID, tx);

      // A staff id that doesn't exist in staff_users — audit_log.actor_staff_user_id's own FK
      // (ON DELETE RESTRICT, not deferrable) rejects the FIRST section's audit-log INSERT with a
      // real 23503 violation. By then "hero" (processed first, in canonical order) has already
      // had its own UPDATE issued within this same transaction — a real, not synthetic, forced
      // failure partway through the loop.
      const nonExistentStaffId = "00000000-0000-4000-8000-000000000000";
      await expect(publishHomepageSections(nonExistentStaffId, tx)).rejects.toThrow();

      const hero = await getHomepageSection("hero", tx);
      const productGrid = await getHomepageSection("product_grid", tx);
      expect(hero?.publishedContent).toBeNull();
      expect(productGrid?.publishedContent).toBeNull();
    });
  });
});

describe("discardHomepageDraft", () => {
  test("resets every section's draft back to its published content", async () => {
    await withRollback(async (tx) => {
      await saveWhyAmmariDraft(
        { isVisible: true, content: { eyebrow: "", heading: "Published", points: [] } },
        ACTOR_ID,
        tx,
      );
      await publishHomepageSections(ACTOR_ID, tx);

      await saveWhyAmmariDraft(
        { isVisible: false, content: { eyebrow: "", heading: "Unsaved Draft", points: [] } },
        ACTOR_ID,
        tx,
      );
      let section = await getHomepageSection("why_ammari", tx);
      expect(section?.draftContent).toMatchObject({ heading: "Unsaved Draft" });

      await discardHomepageDraft(ACTOR_ID, tx);

      section = await getHomepageSection("why_ammari", tx);
      expect(section?.draftContent).toMatchObject({ heading: "Published" });
      expect(section?.draftIsVisible).toBe(true);
    });
  });

  test("a section never published resets its draft back to the seeded {}/visible defaults", async () => {
    await withRollback(async (tx) => {
      await saveWhyAmmariDraft(
        { isVisible: false, content: { eyebrow: "", heading: "Belum Diterbitkan", points: [] } },
        ACTOR_ID,
        tx,
      );
      await discardHomepageDraft(ACTOR_ID, tx);

      const section = await getHomepageSection("why_ammari", tx);
      expect(section?.draftContent).toEqual({});
      expect(section?.draftIsVisible).toBe(true);
    });
  });
});

// ---------- Content image reference safety (docs/plans/storefront-cms.md, session 5) ----------
//
// Uses a REAL in-memory storage client (not mocked at the function level) so these tests prove
// the actual objects written by uploadContentImage are kept/deleted by the real diffing logic in
// writeSectionDraft/publishHomepageSections/discardHomepageDraft — not just that the right
// ActionError/branch is taken.

async function jpegFixture(): Promise<Buffer> {
  return sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 10, g: 20, b: 30 } } })
    .jpeg()
    .toBuffer();
}

async function heroImage(storageKey: string, overrides: Partial<Record<string, unknown>> = {}) {
  return {
    storageKey,
    altText: "Model memakai gamis",
    width: 1600,
    height: 900,
    mobileStorageKey: null,
    mobileWidth: null,
    mobileHeight: null,
    ...overrides,
  };
}

function objectKeysUnder(storage: InMemoryStorageClient, storageKey: string): string[] {
  return [...storage.objects.keys()].filter((key) => key.startsWith(storageKey));
}

describe("content image reference safety", () => {
  let memoryStorage: InMemoryStorageClient;

  beforeEach(() => {
    memoryStorage = new InMemoryStorageClient();
    __setStorageClientForTests(memoryStorage);
  });

  afterEach(() => {
    __setStorageClientForTests(undefined);
  });

  test("replacing the draft's image keeps the OLD image's storage objects while PUBLISHED still references it", async () => {
    await withRollback(async (tx) => {
      const imageA = await uploadContentImage({ sectionKey: "hero", variant: "desktop", fileBuffer: await jpegFixture() });
      await saveHeroDraft(
        {
          isVisible: true,
          content: { eyebrow: "", headline: "V1", ctaLabel: "Lihat", ctaTarget: { type: "anchor" }, image: await heroImage(imageA.storageKey) },
        },
        ACTOR_ID,
        tx,
      );
      await publishHomepageSections(ACTOR_ID, tx); // published now also references imageA

      const imageB = await uploadContentImage({ sectionKey: "hero", variant: "desktop", fileBuffer: await jpegFixture() });
      await saveHeroDraft(
        {
          isVisible: true,
          content: { eyebrow: "", headline: "V2", ctaLabel: "Lihat", ctaTarget: { type: "anchor" }, image: await heroImage(imageB.storageKey) },
        },
        ACTOR_ID,
        tx,
      );

      // imageA's objects survive — PUBLISHED still points at it — even though the DRAFT moved on.
      // 4 = the 3 WebP sizes + the Hero OG JPEG generated when it was published.
      expect(objectKeysUnder(memoryStorage, imageA.storageKey)).toHaveLength(4);
      expect(objectKeysUnder(memoryStorage, imageB.storageKey)).toHaveLength(3);

      const section = await getHomepageSection("hero", tx);
      expect(section?.draftContent).toMatchObject({ headline: "V2" });
    });
  });

  test("publishing deletes the OLD published image once nothing references it anymore", async () => {
    await withRollback(async (tx) => {
      const imageA = await uploadContentImage({ sectionKey: "hero", variant: "desktop", fileBuffer: await jpegFixture() });
      await saveHeroDraft(
        {
          isVisible: true,
          content: { eyebrow: "", headline: "V1", ctaLabel: "Lihat", ctaTarget: { type: "anchor" }, image: await heroImage(imageA.storageKey) },
        },
        ACTOR_ID,
        tx,
      );
      await publishHomepageSections(ACTOR_ID, tx);

      const imageB = await uploadContentImage({ sectionKey: "hero", variant: "desktop", fileBuffer: await jpegFixture() });
      await saveHeroDraft(
        {
          isVisible: true,
          content: { eyebrow: "", headline: "V2", ctaLabel: "Lihat", ctaTarget: { type: "anchor" }, image: await heroImage(imageB.storageKey) },
        },
        ACTOR_ID,
        tx,
      );
      expect(objectKeysUnder(memoryStorage, imageA.storageKey)).toHaveLength(4); // still kept (+ its OG JPEG), per the test above

      await publishHomepageSections(ACTOR_ID, tx); // promotes draft (imageB) to published

      expect(objectKeysUnder(memoryStorage, imageA.storageKey)).toHaveLength(0); // now orphaned — deleted, OG JPEG included
      expect(objectKeysUnder(memoryStorage, imageB.storageKey)).toHaveLength(4); // the live published image + its OG JPEG
    });
  });

  test("discarding the draft deletes an unsaved-and-never-published image, keeping the published one", async () => {
    await withRollback(async (tx) => {
      const published = await uploadContentImage({ sectionKey: "hero", variant: "desktop", fileBuffer: await jpegFixture() });
      await saveHeroDraft(
        {
          isVisible: true,
          content: { eyebrow: "", headline: "Published", ctaLabel: "Lihat", ctaTarget: { type: "anchor" }, image: await heroImage(published.storageKey) },
        },
        ACTOR_ID,
        tx,
      );
      await publishHomepageSections(ACTOR_ID, tx);

      const unsaved = await uploadContentImage({ sectionKey: "hero", variant: "desktop", fileBuffer: await jpegFixture() });
      await saveHeroDraft(
        {
          isVisible: true,
          content: { eyebrow: "", headline: "Unsaved", ctaLabel: "Lihat", ctaTarget: { type: "anchor" }, image: await heroImage(unsaved.storageKey) },
        },
        ACTOR_ID,
        tx,
      );

      await discardHomepageDraft(ACTOR_ID, tx);

      expect(objectKeysUnder(memoryStorage, unsaved.storageKey)).toHaveLength(0); // never published — gone
      expect(objectKeysUnder(memoryStorage, published.storageKey)).toHaveLength(4); // the real published image (+ OG JPEG) survives

      const section = await getHomepageSection("hero", tx);
      expect(section?.draftContent).toMatchObject({ headline: "Published" });
    });
  });

  test("removing the image entirely (set back to null) deletes the now-unreferenced objects on publish", async () => {
    await withRollback(async (tx) => {
      const image = await uploadContentImage({ sectionKey: "hero", variant: "desktop", fileBuffer: await jpegFixture() });
      await saveHeroDraft(
        {
          isVisible: true,
          content: { eyebrow: "", headline: "V1", ctaLabel: "Lihat", ctaTarget: { type: "anchor" }, image: await heroImage(image.storageKey) },
        },
        ACTOR_ID,
        tx,
      );
      await publishHomepageSections(ACTOR_ID, tx);

      await saveHeroDraft(
        { isVisible: true, content: { eyebrow: "", headline: "V2", ctaLabel: "Lihat", ctaTarget: { type: "anchor" }, image: null } },
        ACTOR_ID,
        tx,
      );
      expect(objectKeysUnder(memoryStorage, image.storageKey)).toHaveLength(4); // still kept (+ OG JPEG) — published still has it

      await publishHomepageSections(ACTOR_ID, tx);
      expect(objectKeysUnder(memoryStorage, image.storageKey)).toHaveLength(0);
    });
  });
});

// ---------- Hero Open Graph image at publish time (migration 0029) ----------

describe("publishHomepageSections: Hero OG image", () => {
  let memoryStorage: InMemoryStorageClient;

  beforeEach(() => {
    memoryStorage = new InMemoryStorageClient();
    __setStorageClientForTests(memoryStorage);
  });

  afterEach(() => {
    __setStorageClientForTests(undefined);
  });

  async function publishedOgKey(tx: TestDatabase): Promise<string | null> {
    const [row] = await tx
      .select({ key: storefrontHomepageSections.publishedOgImageKey })
      .from(storefrontHomepageSections)
      .where(eq(storefrontHomepageSections.key, "hero"));
    return row?.key ?? null;
  }

  async function saveHeroWith(tx: TestDatabase, image: Awaited<ReturnType<typeof heroImage>> | null) {
    await saveHeroDraft(
      { isVisible: true, content: { eyebrow: "", headline: "Hero", ctaLabel: "Lihat", ctaTarget: { type: "anchor" }, image } },
      ACTOR_ID,
      tx,
    );
  }

  test("publishing a Hero with an image stores a 1200x630 JPEG next to it and records its key", async () => {
    await withRollback(async (tx) => {
      const image = await uploadContentImage({ sectionKey: "hero", variant: "desktop", fileBuffer: await jpegFixture() });
      await saveHeroWith(tx, await heroImage(image.storageKey));
      await publishHomepageSections(ACTOR_ID, tx);

      const ogKey = `${image.storageKey}/og.jpg`;
      expect(await publishedOgKey(tx)).toBe(ogKey);
      const object = memoryStorage.objects.get(ogKey);
      expect(object?.contentType).toBe("image/jpeg");
      const metadata = await sharp(object!.body).metadata();
      expect({ format: metadata.format, width: metadata.width, height: metadata.height }).toEqual({ format: "jpeg", width: 1200, height: 630 });
    });
  });

  test("re-publishing the same Hero image reuses the OG image instead of rendering it again", async () => {
    await withRollback(async (tx) => {
      const image = await uploadContentImage({ sectionKey: "hero", variant: "desktop", fileBuffer: await jpegFixture() });
      await saveHeroWith(tx, await heroImage(image.storageKey));
      await publishHomepageSections(ACTOR_ID, tx);

      const putSpy = vi.spyOn(memoryStorage, "put");
      await publishHomepageSections(ACTOR_ID, tx);
      expect(putSpy).not.toHaveBeenCalled();
      expect(await publishedOgKey(tx)).toBe(`${image.storageKey}/og.jpg`);
    });
  });

  test("a new Hero image gets a new OG image (new URL), and the old one is deleted with the old image", async () => {
    await withRollback(async (tx) => {
      const imageA = await uploadContentImage({ sectionKey: "hero", variant: "desktop", fileBuffer: await jpegFixture() });
      await saveHeroWith(tx, await heroImage(imageA.storageKey));
      await publishHomepageSections(ACTOR_ID, tx);

      const imageB = await uploadContentImage({ sectionKey: "hero", variant: "desktop", fileBuffer: await jpegFixture() });
      await saveHeroWith(tx, await heroImage(imageB.storageKey));
      await publishHomepageSections(ACTOR_ID, tx);

      expect(await publishedOgKey(tx)).toBe(`${imageB.storageKey}/og.jpg`);
      expect(memoryStorage.objects.has(`${imageA.storageKey}/og.jpg`)).toBe(false);
    });
  });

  test("a Hero without an image publishes no OG key (the storefront uses its placeholder)", async () => {
    await withRollback(async (tx) => {
      await saveHeroWith(tx, null);
      await publishHomepageSections(ACTOR_ID, tx);
      expect(await publishedOgKey(tx)).toBeNull();
    });
  });

  test("a generation failure never fails the publish: the Hero is live, the OG key is null", async () => {
    await withRollback(async (tx) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      // Never uploaded: the source WebP isn't in storage, so there is nothing to render from.
      await saveHeroWith(tx, await heroImage("content/hero/missing-image"));
      await publishHomepageSections(ACTOR_ID, tx);

      expect(await publishedOgKey(tx)).toBeNull();
      const section = await getHomepageSection("hero", tx);
      expect(section?.publishedContent).toMatchObject({ headline: "Hero" });
    });
  });
});

describe("saveHeroDraft: carousel slides (docs/plans/hero-carousel-and-product-video.md §2.1)", () => {
  const slide = (overrides: Partial<HeroSlide> = {}): HeroSlide => ({
    id: crypto.randomUUID(),
    isActive: true,
    media: null,
    eyebrow: "",
    title: "Slide",
    subtitle: "",
    ctaLabel: "",
    ctaTarget: { type: "anchor" },
    textTone: "dark",
    textPosition: "left",
    ...overrides,
  });

  test("stores the slides plus the legacy keys mirrored from the first ACTIVE slide", async () => {
    await withRollback(async (tx) => {
      await saveHeroDraft(
        {
          isVisible: true,
          content: {
            slides: [slide({ isActive: false, title: "Hidden" }), slide({ title: "Shown", ctaLabel: "Lihat", ctaTarget: { type: "path", path: "/about" } })],
          },
        },
        ACTOR_ID,
        tx,
      );
      const section = await getHomepageSection("hero", tx);
      expect(section?.draftContent).toMatchObject({ headline: "Shown", ctaLabel: "Lihat", ctaTarget: { type: "anchor" }, image: null });
      expect((section?.draftContent as { slides: unknown[] }).slides).toHaveLength(2);
    });
  });

  test("a slide may only use a hero video that has not failed", async () => {
    await withRollback(async (tx) => {
      const insertVideo = async (ownerKind: "hero" | "product", status: "processing" | "failed", productId: string | null = null) => {
        const [row] = await tx
          .insert(mediaVideos)
          .values({ ownerKind, productId, status, failureReason: status === "failed" ? "x" : null, sourceKey: `t/video-sources/${crypto.randomUUID()}/source.mp4`, sourceContentType: "video/mp4", sourceBytes: 1 })
          .returning({ id: mediaVideos.id });
        return row!.id;
      };
      const ok = await insertVideo("hero", "processing");
      await saveHeroDraft({ isVisible: true, content: { slides: [slide({ media: { kind: "video", videoId: ok, altText: "Model" } })] } }, ACTOR_ID, tx);

      const failed = await insertVideo("hero", "failed");
      await expect(
        saveHeroDraft({ isVisible: true, content: { slides: [slide({ media: { kind: "video", videoId: failed, altText: "Model" } })] } }, ACTOR_ID, tx),
      ).rejects.toThrow(ActionError);

      const { product } = await insertProductVariant(tx);
      const productVideo = await insertVideo("product", "processing", product.id);
      await expect(
        saveHeroDraft({ isVisible: true, content: { slides: [slide({ media: { kind: "video", videoId: productVideo, altText: "Model" } })] } }, ACTOR_ID, tx),
      ).rejects.toThrow(ActionError);
    });
  });
});

describe("hero video cleanup", () => {
  afterEach(() => {
    __setStorageClientForTests(undefined);
    __setVideoSourceStorageForTests(undefined);
  });

  test("a save deletes hero videos older than an hour that neither draft nor published uses; used and recent ones stay", async () => {
    __setStorageClientForTests(new InMemoryStorageClient());
    const deletedSources: string[] = [];
    __setVideoSourceStorageForTests({
      createUploadUrl: async () => ({ url: "", headers: {} }),
      head: async () => null,
      downloadToFile: async () => undefined,
      delete: async (key) => {
        deletedSources.push(key);
      },
    });
    await withRollback(async (tx) => {
      const insert = async (age: string) => {
        const [row] = await tx
          .insert(mediaVideos)
          .values({ ownerKind: "hero", status: "processing", sourceKey: `t/video-sources/${crypto.randomUUID()}/source.mp4`, sourceContentType: "video/mp4", sourceBytes: 1 })
          .returning({ id: mediaVideos.id });
        await tx.execute(sql`update media_videos set created_at = now() - ${age}::interval where id = ${row!.id}`);
        return row!.id;
      };
      const used = await insert("2 hours");
      const unused = await insert("2 hours");
      const recent = await insert("5 minutes");
      const slide = { id: crypto.randomUUID(), isActive: true, media: { kind: "video" as const, videoId: used, altText: "Model" }, eyebrow: "", title: "T", subtitle: "", ctaLabel: "", ctaTarget: { type: "anchor" as const }, textTone: "dark" as const, textPosition: "left" as const };
      await saveHeroDraft({ isVisible: true, content: { slides: [slide] } }, ACTOR_ID, tx);
      const left = await tx.select({ id: mediaVideos.id }).from(mediaVideos).where(inArray(mediaVideos.id, [used, unused, recent]));
      expect(left.map((row) => row.id).sort()).toEqual([used, recent].sort());
      expect(deletedSources).toHaveLength(1);
    });
  });
});

describe("homepage Video section (docs/plans/hero-carousel-and-product-video.md §14)", () => {
  afterEach(() => {
    __setStorageClientForTests(undefined);
    __setVideoSourceStorageForTests(undefined);
  });

  async function insertVideo(tx: TestDatabase, ownerKind: "home_video" | "hero", status: "processing" | "failed" | "ready", age = "0 minutes") {
    const [row] = await tx
      .insert(mediaVideos)
      .values({
        ownerKind,
        status,
        failureReason: status === "failed" ? "x" : null,
        sourceKey: `t/video-sources/${crypto.randomUUID()}/source.mp4`,
        sourceContentType: "video/mp4",
        sourceBytes: 1,
        ...(status === "ready" ? { storageKey: "t/videos/a", durationMs: 9000, posterStorageKey: "t/videos/a/poster-1" } : {}),
      })
      .returning({ id: mediaVideos.id });
    await tx.execute(sql`update media_videos set created_at = now() - ${age}::interval where id = ${row!.id}`);
    return row!.id;
  }

  const content = (videos: { videoId: string; linkedProductId?: string | null }[]) => ({
    title: "Lihat gerakannya",
    subtitle: "",
    videos: videos.map((video, index) => ({ videoId: video.videoId, description: `Video ${index + 1}`, linkedProductId: video.linkedProductId ?? null })),
  });

  test("saves 1-3 home videos (processing allowed) with a publishable linked product; refuses failed, hero-owned or unpublished-product links", async () => {
    await withRollback(async (tx) => {
      const { product } = await insertProductVariant(tx);
      await publishProduct(tx, product.id);
      const processing = await insertVideo(tx, "home_video", "processing");
      const ready = await insertVideo(tx, "home_video", "ready");
      await saveHomeVideoDraft({ isVisible: true, content: content([{ videoId: processing }, { videoId: ready, linkedProductId: product.id }]) }, ACTOR_ID, tx);
      const section = await getHomepageSection("video", tx);
      expect(section?.draftContent).toMatchObject({ title: "Lihat gerakannya", videos: [{ videoId: processing }, { videoId: ready, linkedProductId: product.id }] });

      const failed = await insertVideo(tx, "home_video", "failed");
      await expect(saveHomeVideoDraft({ isVisible: true, content: content([{ videoId: failed }]) }, ACTOR_ID, tx)).rejects.toThrow(ActionError);
      const heroVideo = await insertVideo(tx, "hero", "ready");
      await expect(saveHomeVideoDraft({ isVisible: true, content: content([{ videoId: heroVideo }]) }, ACTOR_ID, tx)).rejects.toThrow(ActionError);
      const { product: hidden } = await insertProductVariant(tx);
      await expect(
        saveHomeVideoDraft({ isVisible: true, content: content([{ videoId: ready, linkedProductId: hidden.id }]) }, ACTOR_ID, tx),
      ).rejects.toThrow(/tidak tayang/);
    });
  });

  test("publishing is refused while a video of the visible section is not ready; allowed once ready or when the section is hidden", async () => {
    await withRollback(async (tx) => {
      const processing = await insertVideo(tx, "home_video", "processing");
      await saveHomeVideoDraft({ isVisible: true, content: content([{ videoId: processing }]) }, ACTOR_ID, tx);
      await expect(publishHomepageSections(ACTOR_ID, tx)).rejects.toThrow('Video 1 di bagian Video belum siap. Tunggu sampai statusnya "Siap" sebelum menerbitkan.');
      // Nothing was published (the whole publish is one transaction that never started writing).
      expect((await getHomepageSection("video", tx))?.publishedContent).toBeNull();

      await setHomepageSectionDraftVisibility("video", false, ACTOR_ID, tx);
      await publishHomepageSections(ACTOR_ID, tx);
      expect((await getHomepageSection("video", tx))?.publishedIsVisible).toBe(false);

      await setHomepageSectionDraftVisibility("video", true, ACTOR_ID, tx);
      await expect(publishHomepageSections(ACTOR_ID, tx)).rejects.toThrow(ActionError);
      await tx.update(mediaVideos).set({ status: "ready", storageKey: "t/videos/a", durationMs: 9000, posterStorageKey: "t/videos/a/poster-1" }).where(eq(mediaVideos.id, processing));
      await publishHomepageSections(ACTOR_ID, tx);
      const published = await getHomepageSection("video", tx);
      expect(published?.publishedIsVisible).toBe(true);
      expect(published?.publishedContent).toMatchObject({ videos: [{ videoId: processing }] });
    });
  });

  test("a save deletes home videos older than an hour that neither draft nor published uses; hero videos are left alone", async () => {
    __setStorageClientForTests(new InMemoryStorageClient());
    const deletedSources: string[] = [];
    __setVideoSourceStorageForTests({
      createUploadUrl: async () => ({ url: "", headers: {} }),
      head: async () => null,
      downloadToFile: async () => undefined,
      delete: async (key) => {
        deletedSources.push(key);
      },
    });
    await withRollback(async (tx) => {
      const used = await insertVideo(tx, "home_video", "ready", "2 hours");
      const unused = await insertVideo(tx, "home_video", "ready", "2 hours");
      const recent = await insertVideo(tx, "home_video", "processing", "5 minutes");
      const hero = await insertVideo(tx, "hero", "ready", "2 hours");
      await saveHomeVideoDraft({ isVisible: true, content: content([{ videoId: used }]) }, ACTOR_ID, tx);
      const left = await tx.select({ id: mediaVideos.id }).from(mediaVideos).where(inArray(mediaVideos.id, [used, unused, recent, hero]));
      expect(left.map((row) => row.id).sort()).toEqual([used, recent, hero].sort());
      expect(deletedSources).toHaveLength(1);
    });
  });
});

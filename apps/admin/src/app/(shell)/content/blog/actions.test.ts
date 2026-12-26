import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Konten > Blog actions (docs/plans/blog.md §5.3): content.manage enforced by the real
// requirePermission, input validated before any write, and the storefront revalidated only when
// the storefront can see the post. The DB writes are covered by lib/content/blog.test.ts and
// mocked here.
const { getStaffSessionMock } = vi.hoisted(() => ({ getStaffSessionMock: vi.fn() }));
vi.mock("@/lib/auth/staff-session", () => ({ getStaffSession: getStaffSessionMock }));

const m = vi.hoisted(() => ({
  revalidateBlog: vi.fn(),
  revalidateAdmin: vi.fn(),
  createBlogPost: vi.fn(),
  saveBlogPost: vi.fn(),
  unpublishBlogPost: vi.fn(),
  changeBlogPostSlug: vi.fn(),
  deleteBlogPost: vi.fn(),
  uploadBlogPostImage: vi.fn(),
  blogPostExists: vi.fn(),
  regenerateBlogOgImages: vi.fn(),
}));
vi.mock("@/lib/revalidate", () => ({ revalidateBlog: m.revalidateBlog }));
vi.mock("@/lib/admin-revalidate", () => ({ revalidateAdmin: m.revalidateAdmin }));
vi.mock("@/lib/content/blog", () => ({
  createBlogPost: m.createBlogPost,
  saveBlogPost: m.saveBlogPost,
  unpublishBlogPost: m.unpublishBlogPost,
  changeBlogPostSlug: m.changeBlogPostSlug,
  deleteBlogPost: m.deleteBlogPost,
  uploadBlogPostImage: m.uploadBlogPostImage,
  blogPostExists: m.blogPostExists,
  regenerateBlogOgImages: m.regenerateBlogOgImages,
}));

const {
  createBlogPostAction,
  saveBlogPostAction,
  publishBlogPostAction,
  unpublishBlogPostAction,
  changeBlogPostSlugAction,
  deleteBlogPostAction,
  uploadBlogImageAction,
  createBlogPreviewLinkAction,
  regenerateBlogOgImagesAction,
} = await import("./actions");

function uploadForm(overrides: Record<string, string | null> = {}): FormData {
  const formData = new FormData();
  const values: Record<string, string | null> = { postId: ID, kind: "inline", variant: "desktop", ...overrides };
  for (const [key, value] of Object.entries(values)) if (value !== null) formData.set(key, value);
  formData.set("file", new File([new Uint8Array([0xff, 0xd8, 0xff])], "foto.jpg", { type: "image/jpeg" }));
  return formData;
}

const ID = "0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a0b";
const FIELDS = { title: "Judul", slug: "judul-artikel", excerpt: "", bodyHtml: "<p>Isi</p>", seoTitle: "", seoDescription: "", productIds: [] };

function session(permissionKeys: string[]) {
  return {
    staffUser: { id: "staff-1", name: "Test Staff", email: "staff@example.test", roleId: "role-1" },
    role: { id: "role-1", key: "test_role", name: "Test Role" },
    permissionKeys,
  };
}

function writeResult(overrides: Record<string, unknown> = {}) {
  return { id: ID, revision: 2, slug: "judul-artikel", previousSlug: null, affectsStorefront: false, ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.revalidateBlog.mockResolvedValue({ ok: true });
});

const ALL_ACTIONS: [string, () => Promise<unknown>][] = [
  ["create", () => createBlogPostAction(FIELDS)],
  ["save", () => saveBlogPostAction({ id: ID, revision: 1, fields: FIELDS, publishAt: "" })],
  ["publish", () => publishBlogPostAction({ id: ID, revision: 1, fields: FIELDS, publishAt: "" })],
  ["unpublish", () => unpublishBlogPostAction({ id: ID, revision: 1 })],
  ["change slug", () => changeBlogPostSlugAction({ id: ID, revision: 1, newSlug: "slug-baru" })],
  ["delete", () => deleteBlogPostAction({ id: ID, revision: 1 })],
  ["upload image", () => uploadBlogImageAction(uploadForm())],
  ["preview link", () => createBlogPreviewLinkAction({ id: ID })],
  ["regenerate OG images", () => regenerateBlogOgImagesAction()],
];

describe("every blog action requires content.manage", () => {
  for (const [name, run] of ALL_ACTIONS) {
    test(`${name}: refused without content.manage (products.manage is not enough), and never writes`, async () => {
      getStaffSessionMock.mockResolvedValueOnce(session(["products.manage"]));
      await expect(run()).rejects.toThrow();
      getStaffSessionMock.mockResolvedValueOnce(null);
      await expect(run()).rejects.toThrow();
      for (const write of [m.createBlogPost, m.saveBlogPost, m.unpublishBlogPost, m.changeBlogPostSlug, m.deleteBlogPost, m.uploadBlogPostImage, m.regenerateBlogOgImages]) {
        expect(write).not.toHaveBeenCalled();
      }
    });
  }
});

describe("validation happens before any write", () => {
  test("bad fields return the error keyed by the form's field name", async () => {
    getStaffSessionMock.mockResolvedValue(session(["content.manage"]));
    expect(await createBlogPostAction({ ...FIELDS, slug: "Bukan Slug" })).toMatchObject({ ok: false, fieldErrors: { slug: expect.any(String) } });
    expect(await saveBlogPostAction({ id: ID, revision: 1, fields: { ...FIELDS, title: "" }, publishAt: "" })).toMatchObject({
      ok: false,
      fieldErrors: { title: "Judul wajib diisi." },
    });
    expect(await saveBlogPostAction({ id: "bukan-uuid", revision: 1, fields: FIELDS, publishAt: "" })).toMatchObject({ ok: false });
    expect(await saveBlogPostAction({ id: ID, revision: 0, fields: FIELDS, publishAt: "" })).toMatchObject({ ok: false });
    expect(await changeBlogPostSlugAction({ id: ID, revision: 1, newSlug: "x" })).toMatchObject({ ok: false, fieldErrors: { newSlug: expect.any(String) } });
    expect(m.createBlogPost).not.toHaveBeenCalled();
    expect(m.saveBlogPost).not.toHaveBeenCalled();
    expect(m.changeBlogPostSlug).not.toHaveBeenCalled();
  });
});

describe("storefront revalidation", () => {
  beforeEach(() => {
    getStaffSessionMock.mockResolvedValue(session(["content.manage"]));
  });

  test("a draft-only write never calls the storefront", async () => {
    m.saveBlogPost.mockResolvedValueOnce(writeResult());
    expect(await saveBlogPostAction({ id: ID, revision: 1, fields: FIELDS, publishAt: "" })).toEqual({
      ok: true,
      data: { id: ID, revision: 2, slug: "judul-artikel", revalidationOk: true },
    });
    expect(m.saveBlogPost).toHaveBeenCalledWith(ID, 1, expect.objectContaining({ title: "Judul", seoTitle: null }), { publish: false, publishAt: "" }, "staff-1");
    expect(m.revalidateBlog).not.toHaveBeenCalled();
    expect(m.revalidateAdmin).toHaveBeenCalledWith("/content");
  });

  test("publish passes publish: true and revalidates the post", async () => {
    m.saveBlogPost.mockResolvedValueOnce(writeResult({ affectsStorefront: true }));
    await publishBlogPostAction({ id: ID, revision: 1, fields: FIELDS, publishAt: "2099-01-01T08:00" });
    expect(m.saveBlogPost).toHaveBeenCalledWith(ID, 1, expect.anything(), { publish: true, publishAt: "2099-01-01T08:00" }, "staff-1");
    expect(m.revalidateBlog).toHaveBeenCalledWith(["judul-artikel"]);
  });

  test("a rename revalidates the new and the old slug", async () => {
    m.changeBlogPostSlug.mockResolvedValueOnce(writeResult({ slug: "slug-baru", previousSlug: "judul-artikel", affectsStorefront: true }));
    await changeBlogPostSlugAction({ id: ID, revision: 1, newSlug: "slug-baru" });
    expect(m.revalidateBlog).toHaveBeenCalledWith(["slug-baru", "judul-artikel"]);
  });

  test("a failed revalidation still succeeds, flagged revalidationOk: false", async () => {
    m.deleteBlogPost.mockResolvedValueOnce(writeResult({ affectsStorefront: true }));
    m.revalidateBlog.mockResolvedValueOnce({ ok: false });
    expect(await deleteBlogPostAction({ id: ID, revision: 1 })).toMatchObject({ ok: true, data: { revalidationOk: false } });
  });

  test("a failure after the write committed never turns into an error result", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.saveBlogPost.mockResolvedValueOnce(writeResult({ affectsStorefront: true }));
    m.revalidateAdmin.mockImplementationOnce(() => {
      throw new Error("revalidatePath failed");
    });
    expect(await saveBlogPostAction({ id: ID, revision: 1, fields: FIELDS, publishAt: "" })).toEqual({
      ok: true,
      data: { id: ID, revision: 2, slug: "judul-artikel", revalidationOk: false },
    });
  });

  test("a write refusal (conflict) is returned as an error, not thrown", async () => {
    const { ActionError } = await import("@/lib/errors");
    m.unpublishBlogPost.mockRejectedValueOnce(new ActionError("Artikel ini baru diubah di tab/perangkat lain. Muat ulang halaman."));
    expect(await unpublishBlogPostAction({ id: ID, revision: 1 })).toEqual({ ok: false, error: "Artikel ini baru diubah di tab/perangkat lain. Muat ulang halaman." });
    expect(m.revalidateBlog).not.toHaveBeenCalled();
  });
});

describe("uploadBlogImageAction", () => {
  beforeEach(() => {
    getStaffSessionMock.mockResolvedValue(session(["content.manage"]));
  });

  test("a bad post id, kind or variant, or no file, never reaches the upload", async () => {
    const bad: Record<string, string | null>[] = [{ postId: "bukan-uuid" }, { kind: "avatar" }, { variant: "tablet" }, { postId: null }];
    for (const overrides of bad) {
      expect(await uploadBlogImageAction(uploadForm(overrides))).toMatchObject({ ok: false });
    }
    const noFile = uploadForm();
    noFile.delete("file");
    expect(await uploadBlogImageAction(noFile)).toEqual({ ok: false, error: "File tidak ditemukan." });
    expect(m.uploadBlogPostImage).not.toHaveBeenCalled();
  });

  test("passes the post, kind, variant and the file's bytes; a refusal comes back as an error", async () => {
    const uploaded = { storageKey: `content/blog/${ID}/x`, width: 800, height: 600, previewUrl: "https://cdn.test/x.webp", sizes: [400, 800] };
    m.uploadBlogPostImage.mockResolvedValueOnce(uploaded);
    expect(await uploadBlogImageAction(uploadForm({ kind: "cover", variant: "mobile" }))).toEqual({ ok: true, data: uploaded });
    expect(m.uploadBlogPostImage).toHaveBeenCalledWith({ postId: ID, kind: "cover", variant: "mobile", fileBuffer: expect.any(Buffer) });

    const { ActionError } = await import("@/lib/errors");
    m.uploadBlogPostImage.mockRejectedValueOnce(new ActionError("Artikel tidak ditemukan atau sudah dihapus."));
    expect(await uploadBlogImageAction(uploadForm())).toEqual({ ok: false, error: "Artikel tidak ditemukan atau sudah dihapus." });
  });
});

describe("createBlogPreviewLinkAction", () => {
  let savedSecret: string | undefined;
  beforeEach(() => {
    getStaffSessionMock.mockResolvedValue(session(["content.manage"]));
    savedSecret = process.env.PREVIEW_SECRET;
    process.env.PREVIEW_SECRET = "test-preview-secret";
  });
  afterEach(() => {
    if (savedSecret === undefined) delete process.env.PREVIEW_SECRET;
    else process.env.PREVIEW_SECRET = savedSecret;
  });

  test("links to the public storefront preview of that post with a signed token", async () => {
    m.blogPostExists.mockResolvedValueOnce(true);
    const result = await createBlogPreviewLinkAction({ id: ID.toUpperCase() });
    if (!result.ok) throw new Error(result.error);
    expect(result.data.url).toMatch(new RegExp(`^http://localhost:3000/preview/blog/${ID}\\?token=\\d+\\.[0-9a-f]{64}$`));
    expect(m.blogPostExists).toHaveBeenCalledWith(ID);
  });

  test("a deleted or unknown post gets no link, and a bad id never reaches the lookup", async () => {
    m.blogPostExists.mockResolvedValueOnce(false);
    expect(await createBlogPreviewLinkAction({ id: ID })).toEqual({ ok: false, error: "Artikel tidak ditemukan atau sudah dihapus." });
    expect(await createBlogPreviewLinkAction({ id: "bukan-uuid" })).toMatchObject({ ok: false });
    expect(m.blogPostExists).toHaveBeenCalledTimes(1);
  });
});

describe("regenerateBlogOgImagesAction", () => {
  beforeEach(() => getStaffSessionMock.mockResolvedValue(session(["content.manage"])));

  test("reports the counts and revalidates only the published posts whose key changed", async () => {
    m.regenerateBlogOgImages.mockResolvedValueOnce({ checked: 3, regenerated: 2, failed: 1, changedPublishedSlugs: ["tips-gamis"] });
    expect(await regenerateBlogOgImagesAction()).toEqual({ ok: true, data: { checked: 3, regenerated: 2, failed: 1, revalidationOk: true } });
    expect(m.revalidateBlog).toHaveBeenCalledWith(["tips-gamis"]);
  });

  test("nothing changed on the storefront: no revalidation", async () => {
    m.regenerateBlogOgImages.mockResolvedValueOnce({ checked: 1, regenerated: 1, failed: 0, changedPublishedSlugs: [] });
    await regenerateBlogOgImagesAction();
    expect(m.revalidateBlog).not.toHaveBeenCalled();
  });
});

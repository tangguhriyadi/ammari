"use server";

import { z } from "zod";
import { requirePermission } from "@/lib/auth/require-permission";
import { ActionError } from "@/lib/errors";
import { runAction, type ActionResult } from "@/lib/action-result";
import { revalidateAdmin } from "@/lib/admin-revalidate";
import { revalidateBlog } from "@/lib/revalidate";
import { getMainSiteUrl } from "@/lib/main-site-url";
import { generateBlogPreviewToken } from "@/lib/content/preview-token";
import * as blog from "@/lib/content/blog";
import type { UploadedContentImage } from "@/lib/content/content-image-queries";
import { blogPostFieldsSchema, blogPublishAtSchema, blogRevisionSchema, blogSlugSchema, type BlogPostFieldsInput } from "@/lib/content/blog-schemas";

// Konten > Blog (docs/plans/blog.md §5.3). Every action: content.manage on the server, Zod on the
// input, the write in lib/content/blog.ts (revision-guarded, one transaction), then the admin
// pages and, when the storefront can see the post, apps/web's blog caches. A failed storefront
// revalidation never fails the action: it comes back as `revalidationOk: false` and the editor
// shows the "toko online belum diperbarui" notice (the 1 h cache TTL is the floor).

export interface BlogWriteData {
  id: string;
  revision: number;
  slug: string;
  revalidationOk: boolean;
}

/** Lowercased: image keys are built from the id, and the folder rule matches a lowercase id. */
const idSchema = z.uuid().transform((id) => id.toLowerCase());

/** The first issue, keyed by the form's own field name ("title", not "fields.title"). */
function firstIssue(error: z.ZodError): { ok: false; error: string; fieldErrors: Record<string, string> } {
  const issue = error.issues[0];
  const field = issue?.path[0] === "fields" ? issue.path[1] : issue?.path[0];
  const message = issue?.message ?? "Input tidak valid.";
  return { ok: false, error: message, fieldErrors: typeof field === "string" ? { [field]: message } : {} };
}

/** Runs after the write has COMMITTED, so nothing here may turn it into an error result: the
 * editor would then keep its old revision and every next save would be refused as stale. */
async function afterWrite(result: blog.BlogPostWriteResult): Promise<BlogWriteData> {
  let revalidationOk = true;
  try {
    revalidateAdmin("/content");
    if (result.affectsStorefront) {
      const slugs = result.previousSlug ? [result.slug, result.previousSlug] : [result.slug];
      revalidationOk = (await revalidateBlog(slugs)).ok;
    }
  } catch (error) {
    console.error("blog: revalidation after a committed write failed", error);
    revalidationOk = false;
  }
  return { id: result.id, revision: result.revision, slug: result.slug, revalidationOk };
}

export async function createBlogPostAction(fields: BlogPostFieldsInput): Promise<ActionResult<BlogWriteData>> {
  const session = await requirePermission("content.manage");
  const parsed = blogPostFieldsSchema.safeParse(fields);
  if (!parsed.success) return firstIssue(parsed.error);
  return runAction(async () => afterWrite(await blog.createBlogPost(parsed.data, session.staffUser.id)));
}

const saveInputSchema = z.object({
  id: idSchema,
  revision: blogRevisionSchema,
  fields: blogPostFieldsSchema,
  publishAt: blogPublishAtSchema,
});

async function save(input: z.input<typeof saveInputSchema>, publish: boolean): Promise<ActionResult<BlogWriteData>> {
  const session = await requirePermission("content.manage");
  const parsed = saveInputSchema.safeParse(input);
  if (!parsed.success) return firstIssue(parsed.error);
  const { id, revision, fields, publishAt } = parsed.data;
  return runAction(async () => afterWrite(await blog.saveBlogPost(id, revision, fields, { publish, publishAt }, session.staffUser.id)));
}

/** "Simpan": draft or published. Saving a published post is live (owner answer 1). */
export async function saveBlogPostAction(input: z.input<typeof saveInputSchema>): Promise<ActionResult<BlogWriteData>> {
  return save(input, false);
}

/** "Terbitkan": saves the fields and publishes, now or at a future WIB time (scheduled). */
export async function publishBlogPostAction(input: z.input<typeof saveInputSchema>): Promise<ActionResult<BlogWriteData>> {
  return save(input, true);
}

const revisionInputSchema = z.object({ id: idSchema, revision: blogRevisionSchema });

export async function unpublishBlogPostAction(input: z.input<typeof revisionInputSchema>): Promise<ActionResult<BlogWriteData>> {
  const session = await requirePermission("content.manage");
  const parsed = revisionInputSchema.safeParse(input);
  if (!parsed.success) return firstIssue(parsed.error);
  return runAction(async () => afterWrite(await blog.unpublishBlogPost(parsed.data.id, parsed.data.revision, session.staffUser.id)));
}

const changeSlugInputSchema = revisionInputSchema.extend({ newSlug: blogSlugSchema });

export async function changeBlogPostSlugAction(input: z.input<typeof changeSlugInputSchema>): Promise<ActionResult<BlogWriteData>> {
  const session = await requirePermission("content.manage");
  const parsed = changeSlugInputSchema.safeParse(input);
  if (!parsed.success) return firstIssue(parsed.error);
  const { id, revision, newSlug } = parsed.data;
  return runAction(async () => afterWrite(await blog.changeBlogPostSlug(id, revision, newSlug, session.staffUser.id)));
}

export async function deleteBlogPostAction(input: z.input<typeof revisionInputSchema>): Promise<ActionResult<BlogWriteData>> {
  const session = await requirePermission("content.manage");
  const parsed = revisionInputSchema.safeParse(input);
  if (!parsed.success) return firstIssue(parsed.error);
  return runAction(async () => afterWrite(await blog.deleteBlogPost(parsed.data.id, parsed.data.revision, session.staffUser.id)));
}

const uploadInputSchema = z.object({
  postId: idSchema,
  kind: z.enum(["cover", "inline"]),
  variant: z.enum(["desktop", "mobile"]),
});

/** "Unggah gambar" for the cover (desktop or phone crop) and "Foto" in the body editor. Storage
 * only: the image joins the post with the next save (plan §5.3). */
export async function uploadBlogImageAction(formData: FormData): Promise<ActionResult<UploadedContentImage>> {
  await requirePermission("content.manage");
  const file = formData.get("file");
  if (!(file instanceof File)) return { ok: false, error: "File tidak ditemukan." };
  const parsed = uploadInputSchema.safeParse({ postId: formData.get("postId"), kind: formData.get("kind"), variant: formData.get("variant") });
  if (!parsed.success) return { ok: false, error: "Input tidak valid." };
  return runAction(async () => blog.uploadBlogPostImage({ ...parsed.data, fileBuffer: Buffer.from(await file.arrayBuffer()) }));
}

const previewInputSchema = z.object({ id: idSchema });

/** "Pratinjau": a 15-minute signed link to this post on apps/web (/preview/blog/<id>), for any
 * status. Points at the PUBLIC origin (the owner's own browser opens it), like the homepage
 * preview. The token is bound to this post id and never stored. A deleted or unknown post gets no
 * link. */
export async function createBlogPreviewLinkAction(input: z.input<typeof previewInputSchema>): Promise<ActionResult<{ url: string }>> {
  await requirePermission("content.manage");
  const parsed = previewInputSchema.safeParse(input);
  if (!parsed.success) return firstIssue(parsed.error);
  const { id } = parsed.data;
  return runAction(async () => {
    if (!(await blog.blogPostExists(id))) throw new ActionError("Artikel tidak ditemukan atau sudah dihapus.");
    return { url: `${getMainSiteUrl()}/preview/blog/${id}?token=${encodeURIComponent(generateBlogPreviewToken(id))}` };
  });
}

export interface RegenerateOgData {
  checked: number;
  regenerated: number;
  failed: number;
  revalidationOk: boolean;
}

/** "Buat ulang gambar pratinjau": rewrites every post's link-preview image from its cover. For posts
 * saved before the image existed, or whose generation failed. Safe to repeat. */
export async function regenerateBlogOgImagesAction(): Promise<ActionResult<RegenerateOgData>> {
  await requirePermission("content.manage");
  return runAction(async () => {
    const result = await blog.regenerateBlogOgImages();
    let revalidationOk = true;
    if (result.changedPublishedSlugs.length > 0) revalidationOk = (await revalidateBlog(result.changedPublishedSlugs)).ok;
    return { checked: result.checked, regenerated: result.regenerated, failed: result.failed, revalidationOk };
  });
}

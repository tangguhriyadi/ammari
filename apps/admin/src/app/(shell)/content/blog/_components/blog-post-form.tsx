"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, Card, Dialog, FieldError, Input, Label, Textarea, useToast } from "@ammari/ui";
import { formatDateTime } from "@ammari/ui/lib";
import { BLOG_EXCERPT_MAX_LENGTH, BLOG_SEO_DESCRIPTION_MAX_LENGTH, BLOG_SEO_TITLE_MAX_LENGTH } from "@ammari/db/blog-rules";
import type { ActionResult } from "@/lib/action-result";
import type { BlogLinkedProduct, BlogProductOption } from "@/lib/content/blog";
import { blogLintWarnings, slugifyBlogTitle, type BlogDisplayStatus, type BlogPostFieldsInput } from "@/lib/content/blog-schemas";
import { jakartaLocalToUtc, utcToJakartaLocal } from "@/lib/products/discount";
import { STOREFRONT_STALE_MESSAGE } from "@/lib/storefront-stale";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-changes-guard";
import { RichTextEditor } from "@/app/(shell)/products/_components/rich-text-editor";
import type { BodyImageUpload } from "@/app/(shell)/products/_components/rich-text-blog-dialogs";
import { ContentImageField, type ContentImageFieldValue, type ContentImageUpload } from "@/app/(shell)/content/_components/content-image-field";
import {
  changeBlogPostSlugAction,
  createBlogPostAction,
  createBlogPreviewLinkAction,
  deleteBlogPostAction,
  publishBlogPostAction,
  saveBlogPostAction,
  unpublishBlogPostAction,
  uploadBlogImageAction,
  type BlogWriteData,
} from "../actions";
import { BlogProductPicker } from "./blog-product-picker";
import { BlogStatusBadge } from "./blog-status-badge";
import { GooglePreview } from "./google-preview";

// The blog post editor (docs/plans/blog.md §5.2): text fields, slug, cover (S3), body with h2/h3,
// links and images (S3), SEO with the Google preview, linked products, status and publish date,
// delete, and "Pratinjau" (a signed link to /preview/blog/<id> on the storefront). Images are keyed by post id,
// so the cover and body photos are disabled until the first save.
//
// Every successful write refreshes the page, and the page remounts this form with `key` set to
// the new revision, so the form always starts from what the server saved (including the
// TipTap editor, which only reads its content once at mount).

export interface BlogPostFormPost {
  id: string;
  revision: number;
  title: string;
  slug: string;
  excerpt: string;
  bodyHtml: string;
  seoTitle: string | null;
  seoDescription: string | null;
  displayStatus: BlogDisplayStatus;
  publishedAt: Date | null;
  cover: ContentImageFieldValue | null;
  /** Preview URLs of the body's images, by storage key (built on the server). */
  imagePreviewUrls: Record<string, string>;
  products: BlogLinkedProduct[];
  slugLocked: boolean;
}

interface TextValues {
  title: string;
  slug: string;
  excerpt: string;
  bodyHtml: string;
  seoTitle: string;
  seoDescription: string;
}

function initialValues(post: BlogPostFormPost | undefined): TextValues {
  return {
    title: post?.title ?? "",
    slug: post?.slug ?? "",
    excerpt: post?.excerpt ?? "",
    bodyHtml: post?.bodyHtml ?? "",
    seoTitle: post?.seoTitle ?? "",
    seoDescription: post?.seoDescription ?? "",
  };
}

type CoverInput = NonNullable<BlogPostFieldsInput["coverImage"]>;

function coverPayload(cover: ContentImageFieldValue | null): CoverInput | null {
  if (!cover) return null;
  return {
    storageKey: cover.storageKey,
    altText: cover.altText,
    width: cover.width,
    height: cover.height,
    mobileStorageKey: cover.mobile?.storageKey ?? null,
    mobileWidth: cover.mobile?.width ?? null,
    mobileHeight: cover.mobile?.height ?? null,
    ...(cover.sizes ? { sizes: cover.sizes } : {}),
    ...(cover.mobile?.sizes ? { mobileSizes: cover.mobile.sizes } : {}),
  };
}

function uploadFormData(postId: string, kind: "cover" | "inline", variant: "desktop" | "mobile", file: File, fileName: string): FormData {
  const formData = new FormData();
  formData.set("postId", postId);
  formData.set("kind", kind);
  formData.set("variant", variant);
  formData.set("file", file, fileName);
  return formData;
}

function Counter({ value, max, id }: { value: string; max: number; id: string }) {
  const length = value.trim().length;
  return (
    <span id={id} className={length > max ? "text-sm text-danger-700" : "text-sm text-neutral-600"}>
      {length}/{max}
    </span>
  );
}

export function BlogPostForm({ post, productOptions }: { post?: BlogPostFormPost; productOptions: BlogProductOption[] }) {
  const router = useRouter();
  const toast = useToast();
  const neverSaved = !post;
  const isPublished = post?.displayStatus === "published" || post?.displayStatus === "scheduled";
  const isLive = post?.displayStatus === "published";

  const [values, setValues] = useState<TextValues>(() => initialValues(post));
  const [savedValues] = useState<TextValues>(() => initialValues(post));
  const [linked, setLinked] = useState<BlogLinkedProduct[]>(post?.products ?? []);
  const [cover, setCover] = useState<ContentImageFieldValue | null>(post?.cover ?? null);
  const [coverUploading, setCoverUploading] = useState(false);
  const [publishAt, setPublishAt] = useState(isPublished && post?.publishedAt ? utcToJakartaLocal(post.publishedAt) : "");
  const savedPublishAt = isPublished && post?.publishedAt ? utcToJakartaLocal(post.publishedAt) : "";
  // The slug follows the title until it is edited by hand, or once the post has been published.
  const [slugFollowsTitle, setSlugFollowsTitle] = useState(() => !post || (!post.slugLocked && post.slug === slugifyBlogTitle(post.title)));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // Set on a successful write and never cleared: the page then refreshes (or navigates) and
  // remounts this form with the new revision. Until it does, the form still holds the OLD
  // revision, so every button stays disabled (a second click would be refused as stale, or on
  // /new create a duplicate draft) and the unsaved-changes guard stays off.
  const [settled, setSettled] = useState(false);
  const busy = pending || settled;
  // Writes wait for a cover upload in flight; the fields stay editable meanwhile.
  const writeBlocked = busy || coverUploading;
  const [previewPending, startPreview] = useTransition();
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [slugDialogOpen, setSlugDialogOpen] = useState(false);
  const [newSlug, setNewSlug] = useState(post?.slug ?? "");
  const [slugDialogError, setSlugDialogError] = useState<string | null>(null);
  // Fixed at mount (the form remounts after every write): enough to tell "now" from "later".
  const [mountedAt] = useState(() => Date.now());
  const [seoOpen, setSeoOpen] = useState(() => Boolean(post?.seoTitle || post?.seoDescription));

  const productsChanged = linked.map((product) => product.id).join(",") !== (post?.products ?? []).map((product) => product.id).join(",");
  const coverChanged = JSON.stringify(coverPayload(cover)) !== JSON.stringify(coverPayload(post?.cover ?? null));
  const hasUnsavedEdits =
    (Object.keys(values) as (keyof TextValues)[]).some((key) => values[key] !== savedValues[key]) ||
    productsChanged ||
    coverChanged ||
    publishAt !== savedPublishAt;
  useUnsavedChangesGuard(hasUnsavedEdits && !busy);

  function update<K extends keyof TextValues>(key: K, value: TextValues[K]) {
    setValues((prev) => {
      const next = { ...prev, [key]: value };
      if (key === "title" && slugFollowsTitle && !post?.slugLocked) next.slug = slugifyBlogTitle(value);
      return next;
    });
  }

  function fieldsPayload(): BlogPostFieldsInput {
    // A never-saved post has no cover (images need the post id): leave the field out.
    return { ...values, productIds: linked.map((product) => product.id), ...(post ? { coverImage: coverPayload(cover) } : {}) };
  }

  const uploadCover: ContentImageUpload | undefined = post
    ? (variant, file, fileName) => uploadBlogImageAction(uploadFormData(post.id, "cover", variant, file, fileName))
    : undefined;
  const uploadBodyImage: BodyImageUpload | null = post ? (file, fileName) => uploadBlogImageAction(uploadFormData(post.id, "inline", "desktop", file, fileName)) : null;
  const lintWarnings = blogLintWarnings(values);

  function finish(result: ActionResult<BlogWriteData>, successMessage: string, onDone: (data: BlogWriteData) => void) {
    if (!result.ok) {
      setFormError(result.error);
      setFieldErrors(result.fieldErrors ?? {});
      return;
    }
    setFormError(null);
    setFieldErrors({});
    setSettled(true);
    if (result.data.revalidationOk) toast.success(successMessage);
    else toast.error(STOREFRONT_STALE_MESSAGE);
    onDone(result.data);
  }

  function run(action: () => Promise<ActionResult<BlogWriteData>>, successMessage: string, onDone: (data: BlogWriteData) => void = () => router.refresh()) {
    setFormError(null);
    startTransition(async () => finish(await action(), successMessage, onDone));
  }

  function handleSave() {
    if (!post) {
      run(
        () => createBlogPostAction(fieldsPayload()),
        "Draf artikel berhasil disimpan",
        (data) => router.replace(`/content/blog/${data.id}`),
      );
      return;
    }
    run(
      () =>
        saveBlogPostAction({
          id: post.id,
          revision: post.revision,
          fields: fieldsPayload(),
          publishAt,
        }),
      "Perubahan berhasil disimpan",
    );
  }

  function handlePublish() {
    if (!post) return;
    run(
      () =>
        publishBlogPostAction({
          id: post.id,
          revision: post.revision,
          fields: fieldsPayload(),
          publishAt,
        }),
      "Artikel berhasil diterbitkan",
    );
  }

  function handleUnpublish() {
    if (!post) return;
    run(() => unpublishBlogPostAction({ id: post.id, revision: post.revision }), "Artikel dijadikan draf");
  }

  /** Opens the storefront's signed preview of the SAVED version (unsaved edits are not in it). */
  function handlePreview() {
    if (!post) return;
    setPreviewError(null);
    startPreview(async () => {
      const result = await createBlogPreviewLinkAction({ id: post.id });
      if (!result.ok) {
        setPreviewError(result.error);
        return;
      }
      window.open(result.data.url, "_blank", "noopener,noreferrer");
    });
  }

  function handleDelete() {
    if (!post) return;
    run(
      () => deleteBlogPostAction({ id: post.id, revision: post.revision }),
      "Artikel berhasil dihapus",
      () => {
        setDeleteOpen(false);
        router.push("/content/blog");
      },
    );
  }

  function handleChangeSlug() {
    if (!post) return;
    setSlugDialogError(null);
    startTransition(async () => {
      const result = await changeBlogPostSlugAction({
        id: post.id,
        revision: post.revision,
        newSlug: newSlug.trim(),
      });
      if (!result.ok) {
        setSlugDialogError(result.fieldErrors?.newSlug ?? result.error);
        return;
      }
      setSettled(true);
      setSlugDialogOpen(false);
      if (result.data.revalidationOk) toast.success("Slug berhasil diubah");
      else toast.error(STOREFRONT_STALE_MESSAGE);
      router.refresh();
    });
  }

  const publishAtDate = publishAt ? jakartaLocalToUtc(publishAt) : null;
  const scheduledFuture = publishAtDate !== null && publishAtDate.getTime() > mountedAt;
  const seoTitleFallback = values.title.trim();
  const seoDescriptionFallback = values.excerpt.trim();

  // The dialogs render OUTSIDE the <form>: a native <dialog> inside it would let Enter in "Slug
  // baru" submit the whole form (a save) instead of changing the slug.
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!writeBlocked) handleSave();
        }}
        className="flex max-w-3xl flex-col gap-4"
        data-testid="blog-post-form"
        data-revision={post?.revision ?? 0}
      >
        {post && (
          <div className="flex items-center gap-2">
            <BlogStatusBadge status={post.displayStatus} publishedAt={post.publishedAt} />
            {isLive && <span className="text-sm text-neutral-600">Perubahan langsung tampil di toko setelah disimpan.</span>}
          </div>
        )}

        <Card className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="blog-title" required>
              Judul
            </Label>
            <Input id="blog-title" readOnly={busy} value={values.title} onChange={(event) => update("title", event.target.value)} error={fieldErrors.title} required />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="blog-slug" required>
              Slug
            </Label>
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-sm text-neutral-600">/blog/</span>
              <Input
                id="blog-slug"
                value={values.slug}
                readOnly={post?.slugLocked || busy}
                aria-describedby="blog-slug-hint"
                onChange={(event) => {
                  setSlugFollowsTitle(false);
                  update("slug", event.target.value.toLowerCase());
                }}
                error={fieldErrors.slug}
                required
              />
              {post?.slugLocked && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setNewSlug(values.slug);
                    setSlugDialogError(null);
                    setSlugDialogOpen(true);
                  }}
                  disabled={busy || hasUnsavedEdits}
                  title={hasUnsavedEdits ? "Simpan dulu perubahan lain" : undefined}
                >
                  Ubah slug
                </Button>
              )}
            </div>
            <p id="blog-slug-hint" className="text-sm text-neutral-600">
              {post?.slugLocked
                ? hasUnsavedEdits
                  ? "Slug terkunci karena artikel pernah terbit. Simpan dulu perubahan lain untuk mengubah slug."
                  : 'Slug terkunci karena artikel pernah terbit. Ubah lewat tombol "Ubah slug": link lama akan dialihkan.'
                : "Dibuat otomatis dari judul. Huruf kecil, angka, dan tanda hubung."}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="blog-excerpt">Ringkasan</Label>
              <Counter value={values.excerpt} max={BLOG_EXCERPT_MAX_LENGTH} id="blog-excerpt-counter" />
            </div>
            <Textarea
              id="blog-excerpt"
              readOnly={busy}
              rows={3}
              value={values.excerpt}
              onChange={(event) => update("excerpt", event.target.value)}
              aria-describedby="blog-excerpt-counter"
              error={fieldErrors.excerpt}
            />
            <p className="text-sm text-neutral-600">Tampil di daftar artikel dan sebagai deskripsi di Google. Wajib sebelum terbit.</p>
          </div>
        </Card>

        <Card className="flex flex-col gap-2" data-testid="blog-cover-section">
          <h2 className="text-base font-semibold text-neutral-900">Foto sampul</h2>
          {neverSaved ? (
            <p className="text-sm text-neutral-600">Simpan draf dulu untuk menambahkan foto.</p>
          ) : (
            <>
              <p className="text-sm text-neutral-600">Tampil di atas artikel, di daftar artikel, dan saat link dibagikan. Wajib sebelum terbit.</p>
              <ContentImageField
                upload={uploadCover}
                label="Foto sampul"
                value={cover}
                onChange={setCover}
                allowMobileCrop
                mobileTitle="Foto versi HP (opsional)"
                mobileHelp="Dipakai di layar sempit (ponsel) jika diisi. Jika tidak, foto sampul dipakai untuk semua ukuran layar."
                mobileButtonLabel="Unggah foto versi HP"
                lowResolutionBelowLongEdge={1600}
                disabled={busy}
                onUploadingChange={setCoverUploading}
                data-testid="blog-cover-field"
              />
            </>
          )}
          {fieldErrors.coverImage && <FieldError id="blog-cover-error">{fieldErrors.coverImage}</FieldError>}
        </Card>

        <Card className="flex flex-col gap-2">
          <RichTextEditor
            id="blog-body"
            label="Isi artikel"
            content={values.bodyHtml}
            onChange={(html) => update("bodyHtml", html)}
            error={fieldErrors.bodyHtml}
            headingLevels={[2, 3]}
            allowLinks
            allowImages
            imageUpload={uploadBodyImage}
            imagesDisabledHint="Simpan draf dulu untuk menambahkan foto."
            imagePreviewUrls={post?.imagePreviewUrls}
            disabled={busy}
            data-testid="blog-body-editor"
          />
          {lintWarnings.length > 0 && (
            <ul className="flex flex-col gap-1" data-testid="blog-lint-warnings">
              {lintWarnings.map((warning) => (
                <li key={warning} className="text-sm text-amber-800">
                  {warning}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="flex flex-col gap-3" data-testid="blog-products-section">
          <h2 className="text-base font-semibold text-neutral-900">Produk di artikel ini</h2>
          {neverSaved ? (
            <p className="text-sm text-neutral-600">Simpan draf dulu untuk menambahkan produk.</p>
          ) : (
            <>
              <p className="text-sm text-neutral-600">Maksimal 4 produk, tampil di akhir artikel sesuai urutan ini.</p>
              <BlogProductPicker options={productOptions} value={linked} onChange={setLinked} disabled={busy} error={fieldErrors.productIds} />
            </>
          )}
        </Card>

        <details
          className="rounded-lg border border-neutral-200 bg-white p-4"
          open={seoOpen || Boolean(fieldErrors.seoTitle || fieldErrors.seoDescription)}
          onToggle={(event) => setSeoOpen(event.currentTarget.open)}
        >
          <summary className="cursor-pointer text-base font-semibold text-neutral-900">SEO (opsional)</summary>
          <div className="mt-3 flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="blog-seo-title">Judul SEO</Label>
                <Counter value={values.seoTitle} max={BLOG_SEO_TITLE_MAX_LENGTH} id="blog-seo-title-counter" />
              </div>
              <Input
                id="blog-seo-title"
                readOnly={busy}
                value={values.seoTitle}
                placeholder={seoTitleFallback || "Kosongkan untuk memakai judul"}
                onChange={(event) => update("seoTitle", event.target.value)}
                aria-describedby="blog-seo-title-counter"
                error={fieldErrors.seoTitle}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="blog-seo-description">Deskripsi SEO</Label>
                <Counter value={values.seoDescription} max={BLOG_SEO_DESCRIPTION_MAX_LENGTH} id="blog-seo-description-counter" />
              </div>
              <Textarea
                id="blog-seo-description"
                readOnly={busy}
                rows={2}
                value={values.seoDescription}
                placeholder={seoDescriptionFallback || "Kosongkan untuk memakai ringkasan"}
                onChange={(event) => update("seoDescription", event.target.value)}
                aria-describedby="blog-seo-description-counter"
                error={fieldErrors.seoDescription}
              />
            </div>
            <GooglePreview
              title={seoTitleFallback}
              seoTitle={values.seoTitle}
              slug={values.slug}
              description={values.seoDescription.trim() || seoDescriptionFallback}
            />
          </div>
        </details>

        {post && (
          <Card className="flex flex-col gap-3" data-testid="blog-publish-section">
            <h2 className="text-base font-semibold text-neutral-900">Publikasi</h2>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="blog-publish-at">Tanggal terbit (WIB)</Label>
              <Input
                id="blog-publish-at"
                type="datetime-local"
                readOnly={busy}
                value={publishAt}
                onChange={(event) => setPublishAt(event.target.value)}
                error={fieldErrors.publishedAt}
                aria-describedby="blog-publish-at-hint"
              />
              <p id="blog-publish-at-hint" className="text-sm text-neutral-600" data-testid="blog-publish-at-hint">
                {scheduledFuture && publishAtDate
                  ? `Akan tampil otomatis pada ${formatDateTime(publishAtDate)} WIB.`
                  : isPublished
                    ? "Ubah lalu simpan untuk menjadwalkan ulang."
                    : post.publishedAt
                      ? `Kosongkan untuk memakai tanggal terbit sebelumnya (${formatDateTime(post.publishedAt)}).`
                      : "Kosongkan untuk terbit sekarang, atau isi tanggal nanti untuk menjadwalkan."}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {isPublished ? (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={handleUnpublish}
                  disabled={writeBlocked || hasUnsavedEdits}
                  title={hasUnsavedEdits ? "Simpan dulu perubahan lain" : undefined}
                >
                  Jadikan draf
                </Button>
              ) : (
                <Button type="button" onClick={handlePublish} loading={pending} disabled={writeBlocked}>
                  {scheduledFuture ? "Jadwalkan" : "Terbitkan"}
                </Button>
              )}
            </div>
          </Card>
        )}

        {formError && (
          <p role="alert" className="text-sm text-danger-700" data-testid="blog-form-error">
            {formError}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant={post && !isPublished ? "secondary" : "primary"} loading={pending} disabled={writeBlocked}>
            {isPublished ? "Simpan perubahan" : "Simpan draf"}
          </Button>
          {post && (
            <Button type="button" variant="secondary" onClick={handlePreview} loading={previewPending} disabled={busy} data-testid="blog-preview-button">
              Pratinjau
            </Button>
          )}
          {post && (
            <Button type="button" variant="ghost" className="text-danger-700" onClick={() => setDeleteOpen(true)} disabled={busy}>
              Hapus artikel
            </Button>
          )}
        </div>
        {post && (
          <p className="text-sm text-neutral-600" data-testid="blog-preview-hint">
            {hasUnsavedEdits ? "Pratinjau menampilkan versi yang sudah disimpan. Simpan dulu agar perubahan ikut tampil." : "Pratinjau terbuka di tab baru dan berlaku 15 menit."}
          </p>
        )}
        {previewError && (
          <p role="alert" className="text-sm text-danger-700" data-testid="blog-preview-error">
            {previewError}
          </p>
        )}
      </form>
      {post && (
        <>
          <Dialog
            open={deleteOpen}
            onOpenChange={setDeleteOpen}
            title="Hapus artikel ini?"
            description={isPublished ? "Artikel langsung hilang dari toko online." : "Artikel ini dihapus dari daftar."}
            confirmLabel="Hapus"
            confirmVariant="danger"
            onConfirm={handleDelete}
            loading={pending}
          />
          <Dialog
            open={slugDialogOpen}
            onOpenChange={setSlugDialogOpen}
            title="Ubah slug"
            description="Link lama akan dialihkan ke link baru."
            confirmLabel="Ubah slug"
            onConfirm={handleChangeSlug}
            loading={pending}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="blog-new-slug">Slug baru</Label>
              <Input
                id="blog-new-slug"
                value={newSlug}
                onChange={(event) => setNewSlug(event.target.value.toLowerCase())}
                error={slugDialogError ?? undefined}
              />
            </div>
          </Dialog>
        </>
      )}
    </>
  );
}

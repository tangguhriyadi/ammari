"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, Input, Label, Switch, Textarea, useToast } from "@ammari/ui";
import type { PublishableProductOption } from "@/lib/content/homepage";
import { HOMEPAGE_SECTION_LABELS, unpublishedSectionsBannerText } from "@/lib/content/homepage-types";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-changes-guard";
import { publishHomepageAction, saveFeatureBlockDraftAction } from "../actions";
import { ContentImageField, type ContentImageFieldValue } from "./content-image-field";
import { ProductColorPicker, type ProductColorValue } from "./product-color-picker";
import { UnpublishedChangesBanner } from "./unpublished-changes-banner";

const SECTION_LABEL = HOMEPAGE_SECTION_LABELS.feature_block;

export interface FeatureBlockFormValues {
  isVisible: boolean;
  title: string;
  subtitle: string;
  ctaLabel: string;
  linkedProduct: ProductColorValue | null;
  image: ContentImageFieldValue | null;
}

/** Main image's long edge below this shows a warning in the form: the block is full-bleed, so on a
 * wide or high-density screen a smaller file is scaled up (docs/design/storefront.md §5 item 4). */
export const FEATURE_BLOCK_SHARP_LONG_EDGE = 2400;

/** Strips client-only `previewUrl`s and flattens the optional phone image ("Foto versi HP", the
 * shared mobile crop fields) into contentImageSchema's shape; the server re-validates it. */
function toContentImagePayload(image: ContentImageFieldValue | null) {
  if (!image) return null;
  return {
    storageKey: image.storageKey,
    altText: image.altText,
    width: image.width,
    height: image.height,
    sizes: image.sizes,
    mobileSizes: image.mobile?.sizes,
    mobileStorageKey: image.mobile?.storageKey ?? null,
    mobileWidth: image.mobile?.width ?? null,
    mobileHeight: image.mobile?.height ?? null,
  };
}

export function FeatureBlockForm({
  initialValues,
  products,
  initialUnpublishedSectionLabels,
}: {
  initialValues: FeatureBlockFormValues;
  products: PublishableProductOption[];
  initialUnpublishedSectionLabels: string[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [values, setValues] = useState(initialValues);
  const [savedValues, setSavedValues] = useState(initialValues);
  const [unpublishedSectionLabels, setUnpublishedSectionLabels] = useState(initialUnpublishedSectionLabels);
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [publishPending, startPublishTransition] = useTransition();

  const dirty = JSON.stringify(values) !== JSON.stringify(savedValues);
  useUnsavedChangesGuard(dirty);

  function set<K extends keyof FeatureBlockFormValues>(key: K, value: FeatureBlockFormValues[K]) {
    setValues((prev) => ({ ...prev, [key]: value }));
  }

  function handleSave() {
    setFormError(null);
    startTransition(async () => {
      const result = await saveFeatureBlockDraftAction({
        isVisible: values.isVisible,
        content: {
          title: values.title,
          subtitle: values.subtitle,
          ctaLabel: values.ctaLabel,
          linkedProduct: values.linkedProduct ?? { productId: "", fabricColorId: null },
          image: toContentImagePayload(values.image),
        },
      });
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setSavedValues(values);
      setUnpublishedSectionLabels((prev) => (prev.includes(SECTION_LABEL) ? prev : [...prev, SECTION_LABEL]));
      toast.success("Perubahan berhasil disimpan");
      router.refresh();
    });
  }

  function handlePublish() {
    setFormError(null);
    startPublishTransition(async () => {
      const result = await publishHomepageAction();
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setUnpublishedSectionLabels([]);
      toast.success("Beranda berhasil diterbitkan");
    });
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {unpublishedSectionLabels.length > 0 && (
        <UnpublishedChangesBanner onPublish={handlePublish} pending={publishPending} disabled={dirty} testId="feature-block-unpublished-banner">
          {unpublishedSectionsBannerText(unpublishedSectionLabels)}
        </UnpublishedChangesBanner>
      )}

      <Switch label="Tayang" checked={values.isVisible} onCheckedChange={(checked) => set("isVisible", checked)} />

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="feature-block-title" required>
          Judul
        </Label>
        <Input id="feature-block-title" value={values.title} onChange={(event) => set("title", event.target.value)} maxLength={100} required />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="feature-block-subtitle" required>
          Subjudul
        </Label>
        <Textarea
          id="feature-block-subtitle"
          value={values.subtitle}
          onChange={(event) => set("subtitle", event.target.value)}
          rows={2}
          maxLength={200}
          required
        />
      </div>

      <ContentImageField
        sectionKey="feature_block"
        label="Gambar feature block"
        value={values.image}
        onChange={(image) => set("image", image)}
        allowMobileCrop
        mobileTitle="Foto versi HP (opsional)"
        mobileHelp="Foto tegak atau persegi khusus ponsel, minimal 750x1000 piksel (tegak) atau 1000x1000 (persegi). Tanpa foto ini, ponsel memotong bagian tengah gambar utama yang lebar, sehingga terlihat kurang tajam."
        mobileButtonLabel="Unggah foto versi HP"
        lowResolutionBelowLongEdge={FEATURE_BLOCK_SHARP_LONG_EDGE}
        disabled={pending}
      />

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="feature-block-cta-label" required>
          Label tombol
        </Label>
        <Input
          id="feature-block-cta-label"
          value={values.ctaLabel}
          onChange={(event) => set("ctaLabel", event.target.value)}
          maxLength={40}
          required
        />
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-base text-neutral-900">Produk terkait</span>
        <ProductColorPicker idPrefix="feature-block-linked" products={products} value={values.linkedProduct} onChange={(value) => set("linkedProduct", value)} />
      </div>

      {formError && (
        <p role="alert" className="text-sm text-danger-700">
          {formError}
        </p>
      )}

      <div className="flex justify-end">
        <Button type="button" onClick={handleSave} loading={pending}>
          Simpan
        </Button>
      </div>
    </div>
  );
}

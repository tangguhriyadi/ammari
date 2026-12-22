"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, Input, Label, Switch, useToast } from "@ammari/ui";
import { LINK_PAGE_LABEL_MAX_LENGTH, LINK_PAGE_MAX_BUTTONS, LINK_PAGE_URL_MAX_LENGTH, type LinkPageButton } from "@/lib/content/link-page-schemas";
import { emptyLinkButton } from "@/lib/content/link-page-types";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-changes-guard";
import { discardLinkPageDraftAction, publishLinkPageAction, saveLinkPageDraftAction } from "../../actions";
import { UnpublishedChangesBanner } from "../../_components/unpublished-changes-banner";

// Konten > Halaman Link: draft + its own "Terbitkan" (not tied to the homepage's).

export function LinkPageForm({
  initialButtons,
  neverSaved,
  initialUnpublished,
}: {
  initialButtons: LinkPageButton[];
  neverSaved: boolean;
  initialUnpublished: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [buttons, setButtons] = useState(initialButtons);
  const [savedButtons, setSavedButtons] = useState(initialButtons);
  const [unpublished, setUnpublished] = useState(initialUnpublished);
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [publishPending, startPublishTransition] = useTransition();
  const [discardPending, startDiscardTransition] = useTransition();

  const dirty = JSON.stringify(buttons) !== JSON.stringify(savedButtons);
  useUnsavedChangesGuard(dirty);

  function update(index: number, patch: Partial<LinkPageButton>) {
    setButtons((prev) => prev.map((button, i) => (i === index ? { ...button, ...patch } : button)));
  }

  function move(index: number, direction: -1 | 1) {
    setButtons((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  }

  function handleSave() {
    setFormError(null);
    startTransition(async () => {
      const result = await saveLinkPageDraftAction({ buttons });
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setSavedButtons(buttons);
      setUnpublished(true);
      toast.success("Perubahan berhasil disimpan");
      router.refresh();
    });
  }

  function handlePublish() {
    setFormError(null);
    startPublishTransition(async () => {
      const result = await publishLinkPageAction();
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setUnpublished(false);
      toast.success("Halaman link berhasil diterbitkan");
      router.refresh();
    });
  }

  function handleDiscard() {
    setFormError(null);
    startDiscardTransition(async () => {
      const result = await discardLinkPageDraftAction();
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setUnpublished(false);
      toast.success("Perubahan dibatalkan");
      // The server state is the new source of truth (published buttons, or the defaults).
      window.location.reload();
    });
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {unpublished && (
        <UnpublishedChangesBanner onPublish={handlePublish} pending={publishPending} disabled={dirty} testId="link-page-unpublished-banner">
          Ada perubahan yang belum diterbitkan di Halaman Link.{" "}
          <button type="button" className="underline" onClick={handleDiscard} disabled={discardPending || publishPending}>
            Batalkan perubahan
          </button>
        </UnpublishedChangesBanner>
      )}

      {neverSaved && (
        <p className="text-sm text-neutral-600" data-testid="link-page-defaults-note">
          Belum pernah disimpan. Daftar di bawah adalah bawaan: tombol toko, lalu Shopee, TikTok Shop dan Instagram dari Pengaturan Toko. Tekan Simpan, lalu
          Terbitkan, untuk menetapkannya.
        </p>
      )}

      <ol className="flex flex-col gap-4">
        {buttons.map((button, index) => {
          const prefix = `link-${button.id}`;
          return (
            <li key={button.id} className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-4" data-testid="link-page-card" aria-labelledby={`${prefix}-heading`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id={`${prefix}-heading`} className="text-base font-medium text-neutral-900">
                  Tombol {index + 1}
                </h3>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="ghost" onClick={() => move(index, -1)} disabled={index === 0} aria-label={`Naikkan tombol ${index + 1}`}>
                    Naik
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => move(index, 1)} disabled={index === buttons.length - 1} aria-label={`Turunkan tombol ${index + 1}`}>
                    Turun
                  </Button>
                  <Button type="button" variant="danger" onClick={() => setButtons((prev) => prev.filter((_, i) => i !== index))} aria-label={`Hapus tombol ${index + 1}`}>
                    Hapus
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${prefix}-label`} required>
                  Label
                </Label>
                <Input id={`${prefix}-label`} value={button.label} onChange={(event) => update(index, { label: event.target.value })} maxLength={LINK_PAGE_LABEL_MAX_LENGTH} />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${prefix}-url`} required>
                  Tautan
                </Label>
                <Input
                  id={`${prefix}-url`}
                  value={button.url}
                  onChange={(event) => update(index, { url: event.target.value })}
                  placeholder="https://... atau /products/cyra"
                  maxLength={LINK_PAGE_URL_MAX_LENGTH}
                  inputMode="url"
                />
                <p className="text-sm text-neutral-600">Harus diawali https://, atau halaman di situs ini yang diawali &quot;/&quot;.</p>
              </div>

              <Switch label="Tampilkan" checked={button.isVisible} onCheckedChange={(checked) => update(index, { isVisible: checked })} />
            </li>
          );
        })}
      </ol>

      <div>
        <Button
          type="button"
          variant="secondary"
          onClick={() => setButtons((prev) => [...prev, emptyLinkButton(crypto.randomUUID())])}
          disabled={buttons.length >= LINK_PAGE_MAX_BUTTONS}
        >
          Tambah tombol
        </Button>
        <p className="mt-1 text-sm text-neutral-600">Maksimal {LINK_PAGE_MAX_BUTTONS} tombol.</p>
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

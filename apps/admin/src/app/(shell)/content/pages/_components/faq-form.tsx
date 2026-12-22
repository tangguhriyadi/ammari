"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, Card, Input, Label, Textarea, useToast } from "@ammari/ui";
import { parseStoredFaqItems } from "@ammari/db/faq";
import { emptyFaqItem, FAQ_ANSWER_MAX_LENGTH, FAQ_MAX_ITEMS, FAQ_QUESTION_MAX_LENGTH, type FaqItem } from "@/lib/content/faq-schemas";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-changes-guard";
import { discardInfoPageDraftAction, publishInfoPageAction, saveFaqDraftAction } from "../../actions";
import { UnpublishedChangesBanner } from "../../_components/unpublished-changes-banner";

// Konten > Halaman Info > FAQ: a list of question + answer pairs with its own draft + Terbitkan,
// like every other info page. The list is stored as JSON text in the page's draft/published body.

export function FaqForm({
  initialItems,
  neverSaved,
  isPublished,
  initialHasUnpublishedChanges,
}: {
  initialItems: FaqItem[];
  neverSaved: boolean;
  isPublished: boolean;
  initialHasUnpublishedChanges: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [items, setItems] = useState(initialItems);
  const [savedItems, setSavedItems] = useState(initialItems);
  const [stillNeverSaved, setStillNeverSaved] = useState(neverSaved);
  const [publishedState, setPublishedState] = useState(isPublished);
  const [hasUnpublishedChanges, setHasUnpublishedChanges] = useState(initialHasUnpublishedChanges);
  const [formError, setFormError] = useState<string | null>(null);
  const [savePending, startSave] = useTransition();
  const [publishPending, startPublish] = useTransition();
  const [discardPending, startDiscard] = useTransition();

  const dirty = JSON.stringify(items) !== JSON.stringify(savedItems);
  useUnsavedChangesGuard(dirty);
  const busy = savePending || publishPending || discardPending;

  function update(index: number, patch: Partial<FaqItem>) {
    setItems((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  }

  function move(index: number, direction: -1 | 1) {
    setItems((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  }

  function handleSave() {
    setFormError(null);
    startSave(async () => {
      const result = await saveFaqDraftAction({ items });
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setSavedItems(items);
      setStillNeverSaved(false);
      if (publishedState) setHasUnpublishedChanges(true);
      toast.success("Perubahan berhasil disimpan");
      router.refresh();
    });
  }

  function handlePublish() {
    setFormError(null);
    startPublish(async () => {
      const result = await publishInfoPageAction("faq");
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setPublishedState(true);
      setHasUnpublishedChanges(false);
      toast.success("FAQ berhasil diterbitkan");
      router.refresh();
    });
  }

  function handleDiscard() {
    setFormError(null);
    startDiscard(async () => {
      const result = await discardInfoPageDraftAction("faq");
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      const reset = parseStoredFaqItems(result.data.bodyHtml);
      setItems(reset);
      setSavedItems(reset);
      setHasUnpublishedChanges(false);
      toast.success("Perubahan dibatalkan");
    });
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {publishedState && hasUnpublishedChanges && (
        <UnpublishedChangesBanner onPublish={handlePublish} pending={publishPending} disabled={dirty} testId="faq-unpublished-banner">
          Ada perubahan yang belum diterbitkan. Pengunjung masih melihat versi lama.
        </UnpublishedChangesBanner>
      )}

      {!publishedState && (
        <Card className="border-brand bg-brand/5" data-testid="faq-not-published-note">
          <p className="text-base text-neutral-900">
            {stillNeverSaved
              ? "FAQ belum pernah disimpan. Tambahkan pertanyaan, simpan draf, lalu Terbitkan. Sebelum diterbitkan, halaman FAQ belum tampil di toko online."
              : "FAQ belum pernah diterbitkan, jadi belum tampil di toko online."}
          </p>
        </Card>
      )}

      {items.length === 0 && (
        <p className="text-sm text-neutral-600" data-testid="faq-empty-note">
          Belum ada pertanyaan. Tekan &quot;Tambah pertanyaan&quot; untuk mulai.
        </p>
      )}

      <ol className="flex flex-col gap-4">
        {items.map((item, index) => {
          const prefix = `faq-${item.id}`;
          return (
            <li key={item.id} className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-4" data-testid="faq-card" aria-labelledby={`${prefix}-heading`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id={`${prefix}-heading`} className="text-base font-medium text-neutral-900">
                  Pertanyaan {index + 1}
                </h3>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="ghost" onClick={() => move(index, -1)} disabled={index === 0} aria-label={`Naikkan pertanyaan ${index + 1}`}>
                    Naik
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => move(index, 1)} disabled={index === items.length - 1} aria-label={`Turunkan pertanyaan ${index + 1}`}>
                    Turun
                  </Button>
                  <Button type="button" variant="danger" onClick={() => setItems((prev) => prev.filter((_, i) => i !== index))} aria-label={`Hapus pertanyaan ${index + 1}`}>
                    Hapus
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${prefix}-question`} required>
                  Pertanyaan
                </Label>
                <Input id={`${prefix}-question`} value={item.question} onChange={(event) => update(index, { question: event.target.value })} maxLength={FAQ_QUESTION_MAX_LENGTH} />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${prefix}-answer`} required>
                  Jawaban
                </Label>
                <Textarea id={`${prefix}-answer`} value={item.answer} onChange={(event) => update(index, { answer: event.target.value })} maxLength={FAQ_ANSWER_MAX_LENGTH} rows={5} />
                <p className="text-sm text-neutral-600">Teks biasa. Baris baru dipertahankan, dan alamat yang diawali https:// otomatis menjadi tautan.</p>
              </div>
            </li>
          );
        })}
      </ol>

      <div>
        <Button type="button" variant="secondary" onClick={() => setItems((prev) => [...prev, emptyFaqItem(crypto.randomUUID())])} disabled={items.length >= FAQ_MAX_ITEMS || busy}>
          Tambah pertanyaan
        </Button>
        <p className="mt-1 text-sm text-neutral-600">Maksimal {FAQ_MAX_ITEMS} pertanyaan.</p>
      </div>

      {formError && (
        <p role="alert" className="text-sm text-danger-700">
          {formError}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2" data-testid="faq-actions">
        <Button type="button" variant="secondary" onClick={handleDiscard} loading={discardPending} disabled={!publishedState || busy}>
          Batalkan perubahan
        </Button>
        <Button type="button" variant="secondary" onClick={handleSave} loading={savePending} disabled={busy}>
          Simpan draf
        </Button>
        <Button type="button" onClick={handlePublish} loading={publishPending} disabled={dirty || stillNeverSaved || busy}>
          Terbitkan
        </Button>
      </div>
      {(dirty || stillNeverSaved) && <p className="text-right text-sm text-neutral-600">Simpan draf dulu sebelum menerbitkan.</p>}
    </div>
  );
}

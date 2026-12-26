"use client";

import { useTransition } from "react";
import { Button, useToast } from "@ammari/ui";
import { regenerateBlogOgImagesAction } from "../actions";

/** One-off: rebuilds every post's link-preview image (1200x630) from its cover. For articles saved
 * before the image existed. Safe to press again. */
export function RegenerateOgButton() {
  const toast = useToast();
  const [pending, startTransition] = useTransition();

  function run() {
    startTransition(async () => {
      const result = await regenerateBlogOgImagesAction();
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      const { checked, regenerated, failed, revalidationOk } = result.data;
      if (checked === 0) toast.success("Belum ada artikel dengan foto sampul.");
      else if (failed > 0) toast.error(`${regenerated} dari ${checked} gambar pratinjau dibuat ulang, ${failed} gagal (cek foto sampulnya).`);
      else if (!revalidationOk) toast.error("Gambar dibuat ulang, tetapi toko online belum diperbarui. Coba lagi nanti.");
      else toast.success(`${regenerated} gambar pratinjau dibuat ulang.`);
    });
  }

  return (
    <Button type="button" variant="secondary" onClick={run} disabled={pending}>
      {pending ? "Membuat ulang..." : "Buat ulang gambar pratinjau"}
    </Button>
  );
}

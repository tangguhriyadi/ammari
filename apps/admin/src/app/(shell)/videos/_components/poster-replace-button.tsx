"use client";

import { useRef, useState } from "react";
import { Button } from "@ammari/ui";
import { downscaleImageForUpload } from "@/lib/products/client-image-resize";
import { POSTER_ACCEPT_ATTRIBUTE, POSTER_GENERIC_ERROR, validatePosterFile, validatePosterUpload } from "@/lib/videos/poster-file";
import { replaceVideoPosterAction } from "../actions";

// "Ganti poster" for any video (product, hero slide, homepage Video section). Same route as a
// product photo: guard in the browser (type, 20 MB), downscale (2400 px long edge), then one file to
// the Server Action. Every failure, refused file, server refusal or a request that never got an
// answer, ends as an inline message under the button, never the admin error page.

export function PosterReplaceButton({
  videoId,
  disabled,
  onReplaced,
}: {
  videoId: string;
  disabled?: boolean;
  onReplaced: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleFile(file: File) {
    setError(null);
    const refused = validatePosterFile(file);
    if (refused) return setError(refused);
    setBusy(true);
    try {
      const { file: upload } = await downscaleImageForUpload(file);
      const tooLarge = validatePosterUpload(upload);
      if (tooLarge) return setError(tooLarge);
      const formData = new FormData();
      formData.set("videoId", videoId);
      formData.set("file", upload);
      const result = await replaceVideoPosterAction(formData);
      if (!result.ok) return setError(result.error);
      onReplaced();
    } catch {
      // The request itself failed (offline, a proxy refusing the body, a deploy in between).
      setError(POSTER_GENERIC_ERROR);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <input
        ref={inputRef}
        type="file"
        accept={POSTER_ACCEPT_ATTRIBUTE}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="poster-file-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void handleFile(file);
        }}
      />
      <div>
        <Button type="button" variant="secondary" disabled={disabled || busy} loading={busy} onClick={() => inputRef.current?.click()}>
          Ganti poster
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger-700" data-testid="poster-error">
          {error}
        </p>
      )}
    </div>
  );
}

import { downscaleImageForUpload } from "@/lib/products/client-image-resize";
import { PRIVATE_UPLOAD_ACCEPT, PRIVATE_UPLOAD_MAX_INPUT_BYTES, PROOF_MESSAGES } from "@/lib/supplier-payments/messages";

// What every private-file picker does with a picked file before it is uploaded (browser only;
// docs/plans/purchase-payments.md §6): shared by the single-file PrivateFileField and the
// multi-attachment uploader (attachment-draft-list.tsx).

const ACCEPTED_TYPES = new Set(PRIVATE_UPLOAD_ACCEPT.split(","));

/** Immediate feedback for the common cases. Never the real guard (the server sniffs the bytes). */
export function clientFileError(file: File): string | null {
  if (/^image\/hei[cf]/.test(file.type) || /\.hei[cf]$/i.test(file.name)) return PROOF_MESSAGES.heic;
  if (file.size === 0) return PROOF_MESSAGES.unreadable;
  if (file.size > PRIVATE_UPLOAD_MAX_INPUT_BYTES) return PROOF_MESSAGES.tooLarge;
  // An empty type (some Android file managers) is left for the server to decide.
  if (file.type !== "" && !ACCEPTED_TYPES.has(file.type)) return PROOF_MESSAGES.unsupported;
  return null;
}

async function sha256Hex(file: File): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  try {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

export interface PreparedFile {
  /** What will be uploaded: a photo already downscaled, a PDF unchanged. */
  file: File;
  /** sha256 of exactly those bytes, for the duplicate-proof warning; null when the browser has no
   * WebCrypto (a plain-http LAN address). */
  sha256: string | null;
  isPdf: boolean;
}

/** A photo is downscaled in the browser first (client-image-resize.ts, 2400 px) so it crosses the
 * network quickly; the server still re-validates and re-encodes everything from the bytes. */
export async function preparePrivateFile(file: File): Promise<PreparedFile> {
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  const prepared = isPdf ? file : (await downscaleImageForUpload(file)).file;
  return { file: prepared, sha256: await sha256Hex(prepared), isPdf };
}

export function formatFileSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

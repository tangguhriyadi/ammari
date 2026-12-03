import "server-only";
import { randomUUID } from "node:crypto";
import { PrivateStorageConfigError } from "@ammari/storage";
import type { PrivateFileContentType, PrivateFilePurpose } from "@ammari/db/schema";
import { ActionError } from "@/lib/errors";
import { getPrivateStorageClient } from "@/lib/private-storage";
import { getStorageKeyPrefix } from "@/lib/storage";
import { buildPrivateFileKey } from "@/lib/supplier-payments/private-files";
import { STORAGE_NOT_CONFIGURED_MESSAGE } from "@/lib/supplier-payments/store-upload";

// A server-side copy of a stored private file under a fresh key (D-29: an edited journal's attachments
// carry over to its replacement without a re-upload). record_attachments.file_id and
// private_files.storage_key are both unique, so the replacement needs its own object; the original's
// stays with the original journal. Like every private upload the object is written BEFORE the database
// transaction; a transaction that then fails leaves it unreferenced (harmless, store-upload.ts). Private
// keys are write-once and nothing is ever deleted.

export const COPY_MISSING_MESSAGE = "File lampiran lama tidak ditemukan di penyimpanan. Hubungi pemilik aplikasi.";
const COPY_FAILED_MESSAGE = "Penyimpanan bukti tidak dapat dihubungi. Coba lagi.";

export interface PrivateFileCopySource {
  id: string;
  purpose: PrivateFilePurpose;
  storageKey: string;
  contentType: PrivateFileContentType;
}

export interface PrivateFileCopy {
  /** The new private_files row id, also in the key. */
  id: string;
  storageKey: string;
  sourceId: string;
}

export type CopyPrivateFile = (source: PrivateFileCopySource) => Promise<PrivateFileCopy>;

export const copyPrivateFile: CopyPrivateFile = async (source) => {
  const id = randomUUID();
  const storageKey = buildPrivateFileKey({ prefix: getStorageKeyPrefix(), purpose: source.purpose, id, extension: source.contentType === "application/pdf" ? "pdf" : "jpg" });
  try {
    const client = getPrivateStorageClient();
    const body = await client.get(source.storageKey);
    if (!body) {
      console.error(`[private-copy] source object missing for private file ${source.id}`);
      throw new ActionError(COPY_MISSING_MESSAGE);
    }
    await client.put(storageKey, body, source.contentType);
  } catch (error) {
    if (error instanceof ActionError) throw error;
    if (error instanceof PrivateStorageConfigError) throw new ActionError(STORAGE_NOT_CONFIGURED_MESSAGE);
    console.error(`[private-copy] copy failed for private file ${source.id}: ${error instanceof Error ? error.message : String(error)}`);
    throw new ActionError(COPY_FAILED_MESSAGE);
  }
  return { id, storageKey, sourceId: source.id };
};

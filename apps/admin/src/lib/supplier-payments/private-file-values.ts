import type { StoredPrivateFile } from "./store-upload";

/** The private_files row for a file already stored (store-upload.ts), inserted inside the record's own
 * transaction (docs/plans/purchase-payments.md §5.7). */
export function privateFileValues(file: StoredPrivateFile, actorStaffUserId: string) {
  return {
    id: file.id,
    purpose: file.purpose,
    storageKey: file.storageKey,
    contentType: file.processed.contentType,
    byteSize: file.processed.byteSize,
    sha256: file.processed.sha256,
    originalFilename: file.processed.originalFilename,
    originalContentType: file.processed.originalContentType,
    originalByteSize: file.processed.originalByteSize,
    originalSha256: file.processed.originalSha256,
    uploadedByStaffUserId: actorStaffUserId,
  };
}

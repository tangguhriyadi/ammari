import "server-only";
import { processPrivateUpload } from "@/lib/supplier-payments/proof-processing";
import { storePrivateUpload } from "@/lib/supplier-payments/store-upload";
import { addAttachment } from "./records";
import { attachmentFilePurpose, normalizeAttachmentDescription, type AttachmentTarget } from "./rules";

/** "Tambah lampiran" from an uploaded file (books-from-october.md §6.1): the description first, so a
 * refused form leaves no unreferenced object, then process, store and add. The caller (a server
 * action) has already checked ATTACHMENT_MANAGE_PERMISSIONS for `target`, whose type it fixes
 * itself; a type is never taken from the client. */
export async function addUploadedAttachment(target: AttachmentTarget, file: File, description: string, actorStaffUserId: string) {
  const trimmed = normalizeAttachmentDescription(description);
  const processed = await processPrivateUpload(Buffer.from(await file.arrayBuffer()), file.name);
  const stored = await storePrivateUpload(processed, attachmentFilePurpose(target.type));
  return addAttachment(target, stored, trimmed, actorStaffUserId);
}

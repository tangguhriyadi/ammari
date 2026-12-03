"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import type { RecordAttachmentTargetType } from "@ammari/db/schema";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { requireAnyPermission } from "@/lib/auth/require-any-permission";
import { getStaffSession } from "@/lib/auth/staff-session";
import { runAction, type ActionResult } from "@/lib/action-result";
import { revalidateAdmin, type AdminSection } from "@/lib/admin-revalidate";
import { attachmentTargetOf, findRecordAttachment, replaceAttachment, updateAttachmentDescription, voidAttachment } from "@/lib/attachments/records";
import { assertAttachmentMonthOpen } from "@/lib/attachments/period";
import { ATTACHMENT_MANAGE_PERMISSIONS, ATTACHMENT_MESSAGES, attachmentFilePurpose, normalizeAttachmentDescription, normalizeAttachmentVoidReason } from "@/lib/attachments/rules";
import { processPrivateUpload } from "@/lib/supplier-payments/proof-processing";
import { storePrivateUpload } from "@/lib/supplier-payments/store-upload";
import { text, uploadedFile } from "@/lib/supplier-payments/form-input";
import { PRIVATE_FILE_ANY_VIEW_PERMISSIONS } from "@/lib/supplier-payments/private-files";

// "Ubah keterangan", "Hapus" (a void with a reason) and "Ganti file" of a saved attachment, whatever record it belongs to
// (docs/plans/books-from-october.md §6.1, §8; session S8). The client sends only the attachment's
// id: the record type, and so the keys to check (ATTACHMENT_MANAGE_PERMISSIONS), come from the
// stored row, never from the client. Adding an attachment lives with its record's own actions
// (e.g. components/expenses/actions.ts), which fix the type on the server.

/** The pages that show each record type's attachments or their count. */
const SECTIONS: Record<RecordAttachmentTargetType, readonly AdminSection[]> = {
  business_expense: ["/ads", "/expenses"],
  supplier_payment: ["/purchases", "/production"],
  legacy_purchase_fabric: ["/purchases"],
  legacy_purchase_accessory: ["/purchases"],
  journal_entry: ["/accounting"],
  purchase: ["/purchases"],
};

/** Signs in, then checks every key of the attachment's own record. Null when there is no such
 * attachment. A session that could manage no attachment at all (every key set includes one of
 * PRIVATE_FILE_ANY_VIEW_PERMISSIONS) is refused before the database is read. */
async function authorizeAttachment(attachmentId: string) {
  if (!(await getStaffSession())) redirect("/login");
  await requireAnyPermission(PRIVATE_FILE_ANY_VIEW_PERMISSIONS);
  if (!z.string().uuid().safeParse(attachmentId).success) return null;
  const row = await findRecordAttachment(attachmentId);
  if (!row) return null;
  const target = attachmentTargetOf(row);
  const session = await requireAllPermissions(ATTACHMENT_MANAGE_PERMISSIONS[target.type]);
  return { session, type: target.type, target, voided: row.voidedAt !== null };
}

const NOT_FOUND = { ok: false, error: ATTACHMENT_MESSAGES.notFound } as const;

const describeSchema = z.object({ id: z.string(), description: z.string() });

export async function updateAttachmentDescriptionAction(input: z.input<typeof describeSchema>): Promise<ActionResult> {
  const parsed = describeSchema.safeParse(input);
  const access = await authorizeAttachment(parsed.success ? parsed.data.id : "");
  if (!parsed.success || !access) return NOT_FOUND;
  return runAction(async () => {
    await updateAttachmentDescription(parsed.data.id, parsed.data.description, access.session.staffUser.id);
    revalidateAdmin(...SECTIONS[access.type]);
    return undefined;
  });
}

const voidSchema = z.object({ id: z.string(), reason: z.string() });

export async function voidAttachmentAction(input: z.input<typeof voidSchema>): Promise<ActionResult> {
  const parsed = voidSchema.safeParse(input);
  const access = await authorizeAttachment(parsed.success ? parsed.data.id : "");
  if (!parsed.success || !access) return NOT_FOUND;
  return runAction(async () => {
    await voidAttachment(parsed.data.id, parsed.data.reason, access.session.staffUser.id);
    revalidateAdmin(...SECTIONS[access.type]);
    return undefined;
  });
}

/** "Ganti file" (D-29): one new file and its description in place of an attachment; the old one is voided
 * (kept, under "Riwayat lampiran"). Same file rules as "Tambah lampiran" (type, size, processing); the
 * record type, and so the file purpose and keys, come from the stored row. Only while the record's month
 * is open: checked before the file is stored, again under the record's lock, and by 0070's trigger. */
export async function replaceAttachmentAction(formData: FormData): Promise<ActionResult> {
  const id = text(formData, "id") ?? "";
  const access = await authorizeAttachment(id);
  if (!access) return NOT_FOUND;
  // Before the file is stored: a replaced or deleted attachment can no longer be replaced.
  if (access.voided) return { ok: false, error: ATTACHMENT_MESSAGES.alreadyVoided };
  const upload = uploadedFile(formData, "file", ATTACHMENT_MESSAGES.required);
  if ("error" in upload) return { ok: false, error: upload.error, fieldErrors: { file: upload.error } };
  const description = text(formData, "description") ?? "";
  const reason = text(formData, "reason") ?? "";
  return runAction(async () => {
    // Every rule before storing anything, so a refused form leaves no object behind.
    const trimmed = normalizeAttachmentDescription(description);
    const trimmedReason = reason.trim() === "" ? null : normalizeAttachmentVoidReason(reason);
    await assertAttachmentMonthOpen(access.target);
    const processed = await processPrivateUpload(Buffer.from(await upload.file.arrayBuffer()), upload.file.name);
    const stored = await storePrivateUpload(processed, attachmentFilePurpose(access.type));
    await replaceAttachment(id, stored, trimmed, trimmedReason, access.session.staffUser.id);
    revalidateAdmin(...SECTIONS[access.type]);
    return undefined;
  });
}

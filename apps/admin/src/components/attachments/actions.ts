"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import type { RecordAttachmentTargetType } from "@ammari/db/schema";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { requireAnyPermission } from "@/lib/auth/require-any-permission";
import { getStaffSession } from "@/lib/auth/staff-session";
import { runAction, type ActionResult } from "@/lib/action-result";
import { revalidateAdmin, type AdminSection } from "@/lib/admin-revalidate";
import { attachmentTargetOf, findRecordAttachment, updateAttachmentDescription, voidAttachment } from "@/lib/attachments/records";
import { ATTACHMENT_MANAGE_PERMISSIONS, ATTACHMENT_MESSAGES } from "@/lib/attachments/rules";
import { PRIVATE_FILE_ANY_VIEW_PERMISSIONS } from "@/lib/supplier-payments/private-files";

// "Ubah keterangan" and "Batalkan" of a saved attachment, whatever record it belongs to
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
  const { type } = attachmentTargetOf(row);
  const session = await requireAllPermissions(ATTACHMENT_MANAGE_PERMISSIONS[type]);
  return { session, type };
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

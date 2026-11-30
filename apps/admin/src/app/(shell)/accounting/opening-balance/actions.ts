"use server";

import { z } from "zod";
import { runAction, type ActionResult } from "@/lib/action-result";
import { ATTACHMENT_MESSAGES } from "@/lib/attachments/rules";
import { FieldError } from "@/lib/errors";
import { revalidateAdmin } from "@/lib/admin-revalidate";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { jsonField, lineRows, optionalAttachment, storeJournalAttachment } from "@/lib/accounting/journal-form-data";
import { postOpeningBalance, prevalidateOpeningBalance } from "@/lib/accounting/opening-balance";

// Saldo awal: "Setoran modal barang 1 Oktober 2026" (docs/plans/accounting.md §5.4, D-22;
// books-from-october.md §5, §8, S6): accounting.view + accounting.manage, checked here on the server for
// every call.

const KEYS = ["accounting.view", "accounting.manage"] as const;
const INVALID = "Input tidak valid. Muat ulang halaman.";

const proposalsSchema = z
  .array(z.object({ key: z.string().max(200), confirmed: z.boolean(), amount: z.string().max(40), proposedAmount: z.number().int().safe() }, { error: INVALID }), { error: INVALID })
  .max(1000, INVALID);

export async function postOpeningBalanceAction(formData: FormData): Promise<ActionResult<{ entryNo: string }>> {
  const session = await requireAllPermissions(KEYS);
  const proposals = jsonField(formData, "proposals", proposalsSchema);
  const lines = lineRows(formData);
  const note = formData.get("note");
  if (proposals === null || lines === null || typeof note !== "string" || note.length > 2000) return { ok: false, error: INVALID };
  const attachment = optionalAttachment(formData);
  if ("error" in attachment) return { ok: false, error: attachment.error, fieldErrors: { attachment: attachment.error } };
  const file = attachment.file;

  return runAction(async () => {
    // Every rule before the attachment is stored (postOpeningBalance checks again).
    await prevalidateOpeningBalance({ proposals, lines, note });
    // At least one attachment (books-from-october.md §5 step 4, S7): refused before anything is stored.
    if (file === null) throw new FieldError("attachment", ATTACHMENT_MESSAGES.required);
    const stored = await storeJournalAttachment(file);
    if (!stored) throw new Error("the contribution's attachment was not stored");
    const entry = await postOpeningBalance({ proposals, lines, note }, stored, session.staffUser.id);
    revalidateAdmin("/accounting");
    return { entryNo: entry.entryNo };
  });
}

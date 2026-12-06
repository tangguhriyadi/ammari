"use server";

import { z } from "zod";
import { hasActiveMidtransPayoutJournal } from "@ammari/accounting/runner";
import { runAction, type ActionResult } from "@/lib/action-result";
import { revalidateAdmin } from "@/lib/admin-revalidate";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { defaultDb } from "@/lib/db";
import { ingestNeedsPosting, runMidtransPayoutPosting } from "@/lib/accounting/midtrans-payout";
import { parseEntryNos, PAYOUT_EML_MAX_BYTES, PAYOUT_MESSAGES, rejectReasonLabel } from "@/lib/accounting/midtrans-payout-input";
import {
  approveMidtransPayout,
  markMidtransPayoutManual,
  rejectMidtransPayout,
  saveMidtransPayoutSettings,
  uploadMidtransPayoutEmail,
  voidMidtransPayout,
} from "@/lib/accounting/midtrans-payout-review";
import { uploadedFile } from "@/lib/supplier-payments/form-input";

// Akuntansi › Payout Midtrans (docs/plans/midtrans-payout-email.md §8): every action needs accounting.view +
// accounting.manage, checked here on the server for every call. The W12 posting runs after the write committed
// (it never throws; a busy or failed run leaves the work to the 15-minute cron).

const KEYS = ["accounting.view", "accounting.manage"] as const;
const INVALID = "Input tidak valid. Muat ulang halaman.";

const id = z.string().uuid(PAYOUT_MESSAGES.notFound);
const text = z.string().max(2_000);

async function afterWrite(payoutId: string | null): Promise<{ booked: boolean }> {
  await runMidtransPayoutPosting(defaultDb);
  const booked = payoutId !== null && (await hasActiveMidtransPayoutJournal(defaultDb, payoutId));
  revalidateAdmin("/accounting");
  return { booked };
}

function invalid(error: z.ZodError): { ok: false; error: string } {
  return { ok: false, error: error.issues[0]?.message ?? INVALID };
}

const approveSchema = z.object({ emailId: id, note: text, remainderAccountCode: z.string().max(20).nullable(), expectedRemainder: z.number().int().min(0) });

/** "Bukukan setelah dicek". `booked` false: approved, and the next posting run books it. */
export async function approvePayoutAction(input: z.input<typeof approveSchema>): Promise<ActionResult<{ booked: boolean }>> {
  const session = await requireAllPermissions(KEYS);
  const parsed = approveSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return runAction(async () => {
    const { payoutId } = await approveMidtransPayout(parsed.data, session.staffUser.id);
    return afterWrite(payoutId);
  });
}

const reasonSchema = z.object({ emailId: id, reason: text });

/** "Batalkan pembukuan". `booked` true: the reversal is still to be posted. */
export async function voidPayoutAction(input: z.input<typeof reasonSchema>): Promise<ActionResult<{ booked: boolean }>> {
  const session = await requireAllPermissions(KEYS);
  const parsed = reasonSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return runAction(async () => {
    const { payoutId } = await voidMidtransPayout(parsed.data, session.staffUser.id);
    return afterWrite(payoutId);
  });
}

/** "Tolak". */
export async function rejectPayoutAction(input: z.input<typeof reasonSchema>): Promise<ActionResult> {
  const session = await requireAllPermissions(KEYS);
  const parsed = reasonSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return runAction(async () => {
    const { payoutId } = await rejectMidtransPayout(parsed.data, session.staffUser.id);
    await afterWrite(payoutId);
    return undefined;
  });
}

const markSchema = z.object({
  emailId: id.nullable(),
  payoutId: z.string().max(40).nullable(),
  entryNos: text,
  note: text,
  acknowledgeNoPayoutAccount: z.boolean(),
});

/** "Tandai sudah dicatat manual", "Tandai payout manual" and "Tandai menutup payout Midtrans". A `acknowledge`
 * field error is the warning that no picked journal touches 1-1301 or the payout bank account. */
export async function markPayoutManualAction(input: z.input<typeof markSchema>): Promise<ActionResult<{ payoutId: string; emailId: string | null }>> {
  const session = await requireAllPermissions(KEYS);
  const parsed = markSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return runAction(async () => {
    const result = await markMidtransPayoutManual({ ...parsed.data, entryNos: parseEntryNos(parsed.data.entryNos) }, session.staffUser.id);
    await afterWrite(result.payoutId);
    return result;
  });
}

const settingsSchema = z.object({ bankName: text, accountName: text, accountLast4: z.string().max(40) });

/** "Pengaturan rekening tujuan". Saving re-runs W12, so rows held on c4 are evaluated again. */
export async function savePayoutSettingsAction(input: z.input<typeof settingsSchema>): Promise<ActionResult> {
  const session = await requireAllPermissions(KEYS);
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return runAction(async () => {
    await saveMidtransPayoutSettings(parsed.data, session.staffUser.id);
    await afterWrite(null);
    return undefined;
  });
}

export interface UploadPayoutOutcome {
  /** The stored row (for a repeat, the row stored the first time). */
  emailId: string;
  message: string;
}

/** "Unggah email (.eml)": the original message downloaded from Gmail, through the same ingest as the endpoint. */
export async function uploadPayoutEmailAction(formData: FormData): Promise<ActionResult<UploadPayoutOutcome>> {
  const session = await requireAllPermissions(KEYS);
  const upload = uploadedFile(formData, "file", PAYOUT_MESSAGES.emlRequired);
  if ("error" in upload) return { ok: false, error: upload.error, fieldErrors: { file: upload.error } };
  const { file } = upload;
  const problem = !file.name.toLowerCase().endsWith(".eml") ? PAYOUT_MESSAGES.emlType : file.size > PAYOUT_EML_MAX_BYTES ? PAYOUT_MESSAGES.emlTooLarge : null;
  if (problem) return { ok: false, error: problem, fieldErrors: { file: problem } };
  return runAction(async () => {
    const result = await uploadMidtransPayoutEmail(Buffer.from(await file.arrayBuffer()), session.staffUser.id);
    if (ingestNeedsPosting(result)) await runMidtransPayoutPosting(defaultDb);
    revalidateAdmin("/accounting");
    switch (result.status) {
      case "rejected":
        return { emailId: result.id, message: `Email ditolak. ${rejectReasonLabel(result.reason)}` };
      case "needs_review":
        return { emailId: result.id, message: "Email tersimpan dan perlu dicek." };
      case "manual":
        return { emailId: result.id, message: "Email tersimpan. Payout ini sudah dicatat manual, jadi tidak dibukukan." };
      case "pending":
        return { emailId: result.id, message: "Email tersimpan." };
      case "duplicate":
        return result.reason === "same_email"
          ? { emailId: result.existingId, message: "Duplikat: email ini sudah pernah diterima. Tidak ada baris baru." }
          : { emailId: result.id, message: `Duplikat. ${rejectReasonLabel(result.reason)}` };
    }
  });
}

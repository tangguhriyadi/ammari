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
  reparseMidtransPayoutEmailForStaff,
  rejectMidtransPayout,
  saveMidtransPayoutSettings,
  unrejectMidtransPayout,
  uploadMidtransPayoutEmail,
  voidMidtransPayout,
} from "@/lib/accounting/midtrans-payout-review";
import type { MidtransPayoutEmailStatus } from "@ammari/db/schema";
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

const approveSchema = z.object({
  emailId: id,
  note: text,
  remainderAccountCode: z.string().max(20).nullable(),
  expectedRemainder: z.number().int().min(0),
  expectedWaived: z.array(z.string().max(60)).max(20),
});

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

/** "Batalkan pembukuan". The reversal is written in the same transaction as the void, so `reversed` is the real
 * outcome: false with `hadJournal` true only when the runner's guard holds the journal (shown as "menunggu posting"). */
export async function voidPayoutAction(input: z.input<typeof reasonSchema>): Promise<ActionResult<{ hadJournal: boolean; reversed: boolean }>> {
  const session = await requireAllPermissions(KEYS);
  const parsed = reasonSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return runAction(async () => {
    const { hadJournal, reversed } = await voidMidtransPayout(parsed.data, session.staffUser.id);
    revalidateAdmin("/accounting");
    return { hadJournal, reversed };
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

/** "Batalkan tolakan": lifts the rejection of the payout id; the copy goes back for review or posting when it can. */
export async function unrejectPayoutAction(input: z.input<typeof reasonSchema>): Promise<ActionResult<{ restored: MidtransPayoutEmailStatus | null; booked: boolean }>> {
  const session = await requireAllPermissions(KEYS);
  const parsed = reasonSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return runAction(async () => {
    const { payoutId, restored } = await unrejectMidtransPayout(parsed.data, session.staffUser.id);
    return { restored, ...(await afterWrite(payoutId)) };
  });
}

const reparseSchema = z.object({ emailId: id });

/** "Baca ulang email": parses the stored email again after a parser fix. `status` is where the row went; a covered
 * payout stays manual and a rejected one is refused, so neither ever posts. */
export async function reparsePayoutEmailAction(
  input: z.input<typeof reparseSchema>,
): Promise<ActionResult<{ parsed: boolean; status: MidtransPayoutEmailStatus; booked: boolean }>> {
  const session = await requireAllPermissions(KEYS);
  const parsed = reparseSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return runAction(async () => {
    const outcome = await reparseMidtransPayoutEmailForStaff(parsed.data, session.staffUser.id);
    return { parsed: outcome.parsed, status: outcome.after.status, ...(await afterWrite(outcome.payoutId)) };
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
  /** How the page shows it: only a stored email is a success; a rejected one is an error, a repeat neutral. */
  tone: "success" | "neutral" | "error";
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
        return { emailId: result.id, message: `Email ditolak. ${rejectReasonLabel(result.reason)}`, tone: "error" };
      case "needs_review":
        return { emailId: result.id, message: "Email tersimpan dan perlu dicek.", tone: "success" };
      case "manual":
        return { emailId: result.id, message: "Email tersimpan. Payout ini sudah dicatat manual, jadi tidak dibukukan.", tone: "success" };
      case "pending":
        return { emailId: result.id, message: "Email tersimpan.", tone: "success" };
      case "duplicate":
        if (result.reason === "same_email") {
          // A re-upload of an email stored as rejected is still a rejection, not a neutral repeat.
          if (result.existingStatus === "rejected") return { emailId: result.existingId, message: "Email ini sudah pernah diterima dan ditolak. Tidak ada baris baru.", tone: "error" };
          if (result.existingRejectReason === "owner_rejected") {
            return { emailId: result.existingId, message: "Email ini sudah pernah diterima dan payoutnya ditolak, jadi tidak dibukukan. Pakai Batalkan tolakan bila keliru.", tone: "error" };
          }
          return { emailId: result.existingId, message: "Duplikat: email ini sudah pernah diterima. Tidak ada baris baru.", tone: "neutral" };
        }
        if (result.reason === "owner_rejected") {
          return { emailId: result.id, message: "Email tersimpan di Ditolak: payout ini sudah ditolak, jadi tidak dibukukan. Pakai Batalkan tolakan bila keliru.", tone: "error" };
        }
        return { emailId: result.id, message: `Duplikat. ${rejectReasonLabel(result.reason)}`, tone: "neutral" };
    }
  });
}

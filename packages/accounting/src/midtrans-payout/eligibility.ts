import type { MidtransPayoutEmailStatus } from "@ammari/db/schema";

// The W12 eligibility contract (docs/plans/midtrans-payout-email.md §6.1 "Eligibility"): whether a stored
// payout email row may reach the c1–c8 checks and be posted at all. Session 4's loader and rule must call it
// for every row before anything else; the checks never widen it.
//
//   - only `pending` (fresh signature, parsed) and `approved` (the owner's "Bukukan setelah dicek") rows post;
//     `voided` rows are reversed by §6.5, never posted again from here;
//   - a row whose Midtrans signature was past its x= expiry (§4.3, `dkim_expired`) posts only once the owner
//     approved it: never on its own. The database refuses such a row in `pending` (0072), and this contract
//     refuses it again without a recorded reviewer, so neither alone has to hold;
//   - a payout the owner rejected ("Tolak", owner decision 6 Dec 2026: the rejection is of the PAYOUT ID, not of one
//     copy) never posts until "Batalkan tolakan" lifts it. Its copies are stored as `duplicate` / owner_rejected, so
//     a live row only meets a rejection through a race or a hand edit; refused here anyway, and by the 0074 journal
//     guard in the database.

export type MidtransPayoutEligibilityRow = {
  status: MidtransPayoutEmailStatus;
  dkimExpired: boolean;
  reviewedByStaffUserId: string | null;
  grossSen: number | null;
  /** A midtrans_payout_rejections row exists for the payout id (0074). */
  ownerRejected: boolean;
};

export type MidtransPayoutIneligibleReason = "status_not_postable" | "not_parsed" | "dkim_expired_unreviewed" | "owner_rejected";

export type MidtransPayoutEligibility = { eligible: true } | { eligible: false; reason: MidtransPayoutIneligibleReason };

export function midtransPayoutPostingEligibility(row: MidtransPayoutEligibilityRow): MidtransPayoutEligibility {
  if (row.status !== "pending" && row.status !== "approved") return { eligible: false, reason: "status_not_postable" };
  if (row.ownerRejected) return { eligible: false, reason: "owner_rejected" };
  if (row.grossSen === null) return { eligible: false, reason: "not_parsed" };
  if (row.dkimExpired && (row.status !== "approved" || row.reviewedByStaffUserId === null)) {
    return { eligible: false, reason: "dkim_expired_unreviewed" };
  }
  return { eligible: true };
}

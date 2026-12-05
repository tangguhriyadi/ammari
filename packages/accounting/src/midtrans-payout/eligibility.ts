import type { MidtransPayoutEmailStatus } from "@ammari/db/schema";

// The W12 eligibility contract (docs/plans/midtrans-payout-email.md §6.1 "Eligibility"): whether a stored
// payout email row may reach the c1–c8 checks and be posted at all. Session 4's loader and rule must call it
// for every row before anything else; the checks never widen it.
//
//   - only `pending` (fresh signature, parsed) and `approved` (the owner's "Bukukan setelah dicek") rows post;
//     `voided` rows are reversed by §6.5, never posted again from here;
//   - a row whose Midtrans signature was past its x= expiry (§4.3, `dkim_expired`) posts only once the owner
//     approved it: never on its own. The database refuses such a row in `pending` (0072), and this contract
//     refuses it again without a recorded reviewer, so neither alone has to hold.

export type MidtransPayoutEligibilityRow = {
  status: MidtransPayoutEmailStatus;
  dkimExpired: boolean;
  reviewedByStaffUserId: string | null;
  grossSen: number | null;
};

export type MidtransPayoutIneligibleReason = "status_not_postable" | "not_parsed" | "dkim_expired_unreviewed";

export type MidtransPayoutEligibility = { eligible: true } | { eligible: false; reason: MidtransPayoutIneligibleReason };

export function midtransPayoutPostingEligibility(row: MidtransPayoutEligibilityRow): MidtransPayoutEligibility {
  if (row.status !== "pending" && row.status !== "approved") return { eligible: false, reason: "status_not_postable" };
  if (row.grossSen === null) return { eligible: false, reason: "not_parsed" };
  if (row.dkimExpired && (row.status !== "approved" || row.reviewedByStaffUserId === null)) {
    return { eligible: false, reason: "dkim_expired_unreviewed" };
  }
  return { eligible: true };
}

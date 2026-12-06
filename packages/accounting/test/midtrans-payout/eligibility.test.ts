import { describe, expect, test } from "vitest";
import { midtransPayoutPostingEligibility, type MidtransPayoutEligibilityRow } from "../../src/midtrans-payout/eligibility";

// The W12 eligibility contract (plan §6.1): which stored rows may be posted at all, before checks c1–c8.

const base: MidtransPayoutEligibilityRow = { status: "pending", dkimExpired: false, reviewedByStaffUserId: null, grossSen: 23_900_000, ownerRejected: false };

describe("midtransPayoutPostingEligibility", () => {
  test("a fresh, parsed pending row and an approved row are eligible", () => {
    expect(midtransPayoutPostingEligibility(base)).toEqual({ eligible: true });
    expect(midtransPayoutPostingEligibility({ ...base, status: "approved", reviewedByStaffUserId: "u1" })).toEqual({ eligible: true });
  });

  test.each([["needs_review"], ["manual"], ["rejected"], ["duplicate"], ["voided"]] as const)("%s is never posted", (status) => {
    expect(midtransPayoutPostingEligibility({ ...base, status })).toEqual({ eligible: false, reason: "status_not_postable" });
  });

  test("a payout id the owner rejected is never posted, pending or approved, until the rejection is lifted", () => {
    expect(midtransPayoutPostingEligibility({ ...base, ownerRejected: true })).toEqual({ eligible: false, reason: "owner_rejected" });
    expect(midtransPayoutPostingEligibility({ ...base, ownerRejected: true, status: "approved", reviewedByStaffUserId: "u1" })).toEqual({ eligible: false, reason: "owner_rejected" });
  });

  test("an unparsed row is never posted", () => {
    expect(midtransPayoutPostingEligibility({ ...base, grossSen: null })).toEqual({ eligible: false, reason: "not_parsed" });
  });

  test("an expired-signature row is never posted on its own, even if it were pending", () => {
    expect(midtransPayoutPostingEligibility({ ...base, dkimExpired: true })).toEqual({ eligible: false, reason: "dkim_expired_unreviewed" });
    expect(midtransPayoutPostingEligibility({ ...base, dkimExpired: true, status: "approved" })).toEqual({ eligible: false, reason: "dkim_expired_unreviewed" });
  });

  test("an expired-signature row posts only after the owner's \"Bukukan setelah dicek\" (approved, reviewer recorded)", () => {
    expect(midtransPayoutPostingEligibility({ ...base, dkimExpired: true, status: "approved", reviewedByStaffUserId: "u1" })).toEqual({ eligible: true });
  });
});

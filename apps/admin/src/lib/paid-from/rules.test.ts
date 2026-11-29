import { describe, expect, test } from "vitest";
import { BUSINESS_EXPENSE_METHODS, PAID_FROM_SOURCES } from "@ammari/db/schema";
import {
  PAID_FROM_MESSAGES,
  bankAmmariAllowedOn,
  isUnusualPaidFrom,
  paidFromApplies,
  paidFromProblem,
  paidFromReviewState,
  parsePaidFromFilter,
  showsOctNovHint,
} from "./rules";

// docs/plans/books-from-october.md §7.1, session S3: input validation, the Bank Ammari date floor
// (2026-10-09, Q-12) and the unusual-combination warning matrix (Q-10).

describe("Bank Ammari date floor", () => {
  test("refused on 8 Oct 2026, allowed on 9 Oct 2026 and later", () => {
    expect(bankAmmariAllowedOn("2026-10-08")).toBe(false);
    expect(bankAmmariAllowedOn("2026-10-01")).toBe(false);
    expect(bankAmmariAllowedOn("2026-10-09")).toBe(true);
    expect(bankAmmariAllowedOn("2027-01-01")).toBe(true);
  });

  test("an empty date does not disable the choice yet (the date has its own error)", () => {
    expect(bankAmmariAllowedOn("")).toBe(true);
  });

  test("paidFromProblem names the floor only for Bank Ammari", () => {
    expect(paidFromProblem("bank", "2026-10-08", "transfer")).toBe(PAID_FROM_MESSAGES.bankNotOpened);
    expect(paidFromProblem("bank", "2026-10-09", "transfer")).toBeNull();
    expect(paidFromProblem("cash", "2026-10-08", "cash")).toBeNull();
    expect(paidFromProblem("owner_personal", "2026-10-08", "transfer")).toBeNull();
  });

  test("the message is the Indonesian reason, with the alternative", () => {
    expect(PAID_FROM_MESSAGES.bankNotOpened).toBe("Rekening Bank Ammari baru dibuka 9 Oktober 2026. Pilih Dana pribadi pemilik.");
  });
});

describe("required, never defaulted", () => {
  test("every method except marketplace balance needs a choice", () => {
    for (const method of BUSINESS_EXPENSE_METHODS.filter((key) => key !== "platform_balance")) {
      expect(paidFromProblem(null, "2026-12-10", method)).toBe(PAID_FROM_MESSAGES.required);
    }
  });

  test("a marketplace-balance payment has none, and refuses one", () => {
    expect(paidFromApplies("platform_balance")).toBe(false);
    expect(paidFromProblem(null, "2026-12-10", "platform_balance")).toBeNull();
    expect(paidFromProblem("cash", "2026-12-10", "platform_balance")).toBe(PAID_FROM_MESSAGES.notApplicable);
  });
});

describe("unusual combination warning (never blocking)", () => {
  const unusual = new Set(["cash:transfer", "cash:card", "bank:cash"]);
  for (const source of PAID_FROM_SOURCES) {
    for (const method of BUSINESS_EXPENSE_METHODS) {
      test(`${source} with ${method}`, () => {
        expect(isUnusualPaidFrom(method, source)).toBe(unusual.has(`${source}:${method}`));
      });
    }
  }

  test("nothing chosen yet is not unusual", () => {
    expect(isUnusualPaidFrom("transfer", null)).toBe(false);
  });

  test("an unusual pair is still allowed", () => {
    expect(paidFromProblem("cash", "2026-12-10", "transfer")).toBeNull();
    expect(paidFromProblem("bank", "2026-12-10", "cash")).toBeNull();
  });
});

describe("Oct-Nov hint", () => {
  test("shown for a date before 1 Dec 2026 only", () => {
    expect(showsOctNovHint("2026-10-01")).toBe(true);
    expect(showsOctNovHint("2026-11-30")).toBe(true);
    expect(showsOctNovHint("2026-12-01")).toBe(false);
    expect(showsOctNovHint("")).toBe(false);
  });
});

describe("list state", () => {
  test("not applicable, not chosen, backfilled default, chosen by staff", () => {
    expect(paidFromReviewState({ paidFrom: null, method: "platform_balance", setByStaff: false })).toBe("not_applicable");
    expect(paidFromReviewState({ paidFrom: null, method: "transfer", setByStaff: false })).toBe("unset");
    expect(paidFromReviewState({ paidFrom: "owner_personal", method: "transfer", setByStaff: false })).toBe("unreviewed");
    expect(paidFromReviewState({ paidFrom: "owner_personal", method: "transfer", setByStaff: true })).toBe("chosen");
  });

  test("the filter accepts the sources, 'unset' and 'unreviewed'; anything else is no filter", () => {
    expect(parsePaidFromFilter("bank")).toBe("bank");
    expect(parsePaidFromFilter("unset")).toBe("unset");
    expect(parsePaidFromFilter("unreviewed")).toBe("unreviewed");
    expect(parsePaidFromFilter("x' or 1=1")).toBeUndefined();
    expect(parsePaidFromFilter(undefined)).toBeUndefined();
  });
});

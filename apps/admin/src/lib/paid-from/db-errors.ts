import "server-only";
import { isPostgresConstraintViolation } from "@ammari/commerce/errors";
import { ActionError, FieldError } from "@/lib/errors";
import { PAID_FROM_MESSAGES } from "./rules";

// Migration 0067's refusals as Indonesian messages (docs/plans/books-from-october.md §3.2). The app
// checks first and normally answers before the database does; these cover what slips between a check
// and a write (a month closed meanwhile, a stale page), so no form ever shows a raw database error.

const CHECK_VIOLATION = "23514";

function causeMessage(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return cause instanceof Error ? cause.message : "";
}

/** Rethrows `error` as the form's message, or unchanged when it is not one of 0067's refusals.
 * `bankField` / `bankMessage`: where and how the Bank Ammari floor is shown on this form. */
export function mapPaidFromWriteError(error: unknown, options: { bankField?: string; bankMessage?: string; monthClosedMessage?: string } = {}): never {
  if (isPostgresConstraintViolation(error, CHECK_VIOLATION, ["money_out_bank_opened"])) {
    throw new FieldError(options.bankField ?? "paidFrom", options.bankMessage ?? PAID_FROM_MESSAGES.bankNotOpened);
  }
  // The same constraint name also refuses a wrong isolation level, which is a bug: only the closed
  // month gets the friendly text.
  if (isPostgresConstraintViolation(error, CHECK_VIOLATION, ["money_out_period_open"]) && /is closed/.test(causeMessage(error))) {
    throw new ActionError(options.monthClosedMessage ?? PAID_FROM_MESSAGES.monthClosed);
  }
  if (isPostgresConstraintViolation(error, CHECK_VIOLATION, ["money_out_paid_from_change"])) {
    throw new ActionError(PAID_FROM_MESSAGES.voided);
  }
  if (isPostgresConstraintViolation(error, CHECK_VIOLATION, ["business_expenses_platform_balance_paid_from_check"])) {
    throw new FieldError("paidFrom", PAID_FROM_MESSAGES.notApplicable);
  }
  if (isPostgresConstraintViolation(error, CHECK_VIOLATION, ["legacy_purchase_funding_target"])) {
    throw new ActionError(PAID_FROM_MESSAGES.notFound);
  }
  // A voided row's own refusal (prevent_money_out_mutation raises it without a constraint name).
  if (/has already been voided and can no longer change/.test(causeMessage(error))) {
    throw new ActionError(PAID_FROM_MESSAGES.voided);
  }
  throw error;
}

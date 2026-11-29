import { PAID_FROM_MAPPING_KEYS, RECEIVED_INTO_OWNER_PERSONAL_MAPPING_KEY, type PaidFromSource, type ReceivedIntoDestination } from "@ammari/db/schema";
import { mappedAccount, PostingIssueError, type PostingContext } from "./types";

// "Dibayar dari" and money received into a personal account (docs/plans/books-from-october.md §4.2,
// session S4, Q-1, Q-2, Q-8). Shared by E1/E2, P3/P4, R4, the legacy purchase rule, S6 and M3.
//
//   paid_from bank           → paid_from.bank           (1-1201 Bank Ammari), cash dimension = it
//   paid_from cash           → paid_from.cash           (1-1101 Kas tunai),   cash dimension = it
//   paid_from owner_personal → paid_from.owner_personal (3-1001 Modal pemilik, an equity contribution)
//   received_into owner_personal → received_into.owner_personal (3-1002 Prive)
// An owner line is not cash: it carries no cash_account_code, so Arus kas shows no cash flow for it
// and lists it in its "Transaksi nonkas" note instead (Q-8). A NULL source is never defaulted (A6):
// it is the posting issue `paid_from_missing`.

export const PAID_FROM_MISSING_ISSUE = "paid_from_missing";
export const UNMAPPED_PAID_FROM_ISSUE = "unmapped_paid_from";
export const UNMAPPED_RECEIVED_INTO_ISSUE = "unmapped_received_into";

/** The account a money-out record's funding side posts to, and its cash dimension (null = not cash). */
export interface FundingSide {
  accountCode: string;
  cashAccountCode: string | null;
}

/** The funding side of a money-out record. `missingDetails` describe the record for the
 * `paid_from_missing` issue (raised as a PostingIssueError, so resolveOrIssue turns it into an issue). */
export function paidFromSide(paidFrom: PaidFromSource | null, context: PostingContext, missingDetails: Record<string, unknown>): FundingSide {
  if (paidFrom === null) throw new PostingIssueError(PAID_FROM_MISSING_ISSUE, missingDetails);
  const accountCode = mappedAccount(context, PAID_FROM_MAPPING_KEYS[paidFrom], UNMAPPED_PAID_FROM_ISSUE, { paidFrom });
  return { accountCode, cashAccountCode: paidFrom === "owner_personal" ? null : accountCode };
}

/** Where money received into a personal account posts (3-1002 Prive, never cash). */
export function receivedIntoAccount(destination: ReceivedIntoDestination, context: PostingContext): string {
  return mappedAccount(context, RECEIVED_INTO_OWNER_PERSONAL_MAPPING_KEY, UNMAPPED_RECEIVED_INTO_ISSUE, { destination });
}

/** The owner-funds account (the paid_from.owner_personal target): the one equity account a
 * purchase-side journal may touch (D-14 guard, purchaseGuardViolations). */
export function ownerFundsAccount(context: PostingContext): string | null {
  return context.mappings.get(PAID_FROM_MAPPING_KEYS.owner_personal) ?? null;
}

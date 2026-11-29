import { EXPENSE_LIKE_ACCOUNT_TYPES, PURCHASE_SIDE_JOURNAL_SOURCES, type AccountType } from "@ammari/db/schema";
import type { JournalLineDraft } from "./journal";

// D-14 (docs/plans/accounting-decisions.md): fabric and accessory purchases are always inventory,
// and supplier payments only clear utang or build an advance; a purchase-side journal never
// touches an expense, HPP, other-expense or tax account. The runner checks a rule's lines here
// before writing; the journal_line_purchase_guard trigger (migration 0049) refuses the same lines
// in the database. Both read PURCHASE_SIDE_JOURNAL_SOURCES / EXPENSE_LIKE_ACCOUNT_TYPES.

export interface JournalSourceKey {
  sourceType: string;
  sourceEvent: string;
}

/** Legacy purchases (rule legacy_raw_purchase, books-from-october.md §4.3) are raw-material
 * purchases too. Guarded here, in the engine; the 0049 trigger's list does not name them yet (its
 * PURCHASE_SIDE_JOURNAL_SOURCES twin is pinned by migration-0049.test.ts), so this is the TS-side guard
 * only. The rule itself only ever writes 1-1501/1-1502 against the funding account. */
const ENGINE_ONLY_PURCHASE_SIDE_SOURCES = [
  { sourceType: "fabric_stock_movement", event: "legacy_purchase" },
  { sourceType: "fabric_stock_movement", event: "legacy_purchase_void" },
  { sourceType: "accessory_movement", event: "legacy_purchase" },
  { sourceType: "accessory_movement", event: "legacy_purchase_void" },
] as const;

export function isPurchaseSideSource(source: JournalSourceKey): boolean {
  return [...PURCHASE_SIDE_JOURNAL_SOURCES, ...ENGINE_ONLY_PURCHASE_SIDE_SOURCES].some(
    (guarded) => guarded.sourceType === source.sourceType && (guarded.event === null || guarded.event === source.sourceEvent),
  );
}

export interface PurchaseGuardOptions {
  /** The paid_from.owner_personal target (3-1001 Modal pemilik): the one equity account a
   * purchase-side journal may touch, as the cash side of an owner-funded payment or legacy purchase
   * (books-from-october.md §4.2). Absent = no equity account is allowed. */
  ownerFundsAccount?: string | null;
}

export function isExpenseLikeAccountType(type: AccountType): boolean {
  return (EXPENSE_LIKE_ACCOUNT_TYPES as readonly AccountType[]).includes(type);
}

/** The lines of a purchase-side journal that would post to an expense-like account, or to an equity
 * account other than the owner-funds target (empty when none do, or when the source is not
 * purchase-side). An unknown account code counts as a violation: the guard never assumes an account
 * it cannot classify is safe. This is stricter than the database trigger, which leaves an unknown
 * code to the journal_lines account FK and does not look at equity. */
export function purchaseGuardViolations(
  source: JournalSourceKey,
  lines: readonly JournalLineDraft[],
  accountTypeOf: (accountCode: string) => AccountType | undefined,
  options: PurchaseGuardOptions = {},
): JournalLineDraft[] {
  if (!isPurchaseSideSource(source)) return [];
  return lines.filter((line) => {
    const type = accountTypeOf(line.accountCode);
    if (type === undefined || isExpenseLikeAccountType(type)) return true;
    return type === "equity" && line.accountCode !== options.ownerFundsAccount;
  });
}

import type { BusinessExpenseMethod, ChannelId, PaidFromSource } from "@ammari/db/schema";
import { jakartaDateOf } from "../dates";
import type { JournalLineDraft } from "../journal";
// An inventory account (1-15xx): expenses never land there, since raw materials reach inventory
// only through goods receipts (plan §3 guard, D-14) and an expense mapped to one would count the
// same stock twice. The mapping editor and migration 0051's trigger refuse such a mapping; the
// engine refuses it too, for a mapping written before 0051.
import { isInventoryAccountCode } from "../mapping-rules";
import { paidFromSide } from "./funding";
import { mappedAccount, negateOutcome, resolveOrIssue, systemAccount, PostingIssueError, type PostingContext, type PostingEvent, type PostingOutcome, type PostingRule } from "./types";

// Business expenses (docs/plans/accounting.md §4.7):
//   E1 (business_expense, id, paid), dated expense_date:
//     Dr the mapped account [D-25] (expense.item.<id> when set, else expense.category.<code>;
//        unmapped → posting issue) / Cr by "Dibayar dari" (v2, books-from-october.md §4.2, D-26):
//        bank → paid_from.bank (1-1201 Bank Ammari), cash → paid_from.cash (1-1101), owner_personal
//        → paid_from.owner_personal (3-1001 Modal pemilik, no cash dimension); NULL → the issue
//        paid_from_missing. The method no longer picks the account (Q-10). platform_balance → M4:
//        Saldo Penjual Shopee/TikTok when the expense names that channel, else 1-1305 Saldo
//        marketplace belum dipilah [D-11] (such an expense has no "Dibayar dari", 0067 CHECK).
//   E2 (business_expense, id, void), dated voided_at (Jakarta): the exact negation of E1.

export const EXPENSE_SOURCE_TYPE = "business_expense";
export const EXPENSE_RULE_VERSION = 2;

export interface ExpenseSnapshot {
  id: string;
  expenseNo: string;
  /** Jakarta day the money left. */
  expenseDate: string;
  categoryCode: string;
  categoryName: string;
  itemId: string | null;
  itemName: string | null;
  amount: number;
  method: BusinessExpenseMethod;
  /** "Dibayar dari" (migration 0067); always NULL for platform_balance. */
  paidFrom: PaidFromSource | null;
  channelId: ChannelId | null;
  voidedAt: Date | null;
}

const PLATFORM_BALANCE_BY_CHANNEL: Partial<Record<ChannelId, string>> = {
  shopee: "seller_balance.shopee",
  tiktok: "seller_balance.tiktok",
};

function expenseAccount(expense: ExpenseSnapshot, context: PostingContext): string {
  const itemCode = expense.itemId ? context.mappings.get(`expense.item.${expense.itemId}`) : undefined;
  const code =
    itemCode ??
    mappedAccount(context, `expense.category.${expense.categoryCode}`, "unmapped_expense_category", {
      category: expense.categoryCode,
      categoryName: expense.categoryName,
    });
  if (isInventoryAccountCode(code)) {
    throw new PostingIssueError("expense_mapped_to_inventory", { category: expense.categoryCode, itemId: expense.itemId, accountCode: code });
  }
  return code;
}

/** The credit side and its cash dimension. A marketplace balance keeps M4's dimension (unchanged
 * from v1); an owner-funded expense has none (it is not cash, Q-8). */
function paymentSide(expense: ExpenseSnapshot, context: PostingContext): { accountCode: string; cashAccountCode: string | null } {
  if (expense.method === "platform_balance") {
    const systemKey = (expense.channelId && PLATFORM_BALANCE_BY_CHANNEL[expense.channelId]) ?? "seller_balance.unallocated";
    const accountCode = systemAccount(context, systemKey);
    return { accountCode, cashAccountCode: accountCode };
  }
  return paidFromSide(expense.paidFrom, context, { recordType: EXPENSE_SOURCE_TYPE, expenseNo: expense.expenseNo, expenseDate: expense.expenseDate });
}

function describe(expense: ExpenseSnapshot): string {
  const what = expense.itemName ? `${expense.categoryName}, ${expense.itemName}` : expense.categoryName;
  return `Biaya ${expense.expenseNo}: ${what}`;
}

/** E1's journal. */
export function expensePaidOutcome(expense: ExpenseSnapshot, context: PostingContext): PostingOutcome {
  return resolveOrIssue(() => {
    const debitAccount = expenseAccount(expense, context);
    const credit = paymentSide(expense, context);
    const dimensions = { channelId: expense.channelId, ...(credit.cashAccountCode ? { cashAccountCode: credit.cashAccountCode } : {}) };
    const lines: JournalLineDraft[] = [
      { accountCode: debitAccount, debit: expense.amount, credit: 0, ...dimensions },
      { accountCode: credit.accountCode, debit: 0, credit: expense.amount, ...dimensions },
    ];
    return { kind: "journal", description: describe(expense), lines };
  });
}

export const expenseRule: PostingRule<ExpenseSnapshot> = {
  name: "business_expense",
  // 2: the credit side follows "Dibayar dari" instead of the method (books-from-october.md §4.2). On
  // prod no E1/E2 journal exists yet (nothing was dated on/after the books start); on dev each is
  // re-derived (reverse + repost) inside open months.
  ruleVersion: EXPENSE_RULE_VERSION,
  events(expense, context) {
    const key = (sourceEvent: string) => ({ sourceType: EXPENSE_SOURCE_TYPE, sourceId: expense.id, sourceEvent });
    // Cut-over (plan §2): an expense dated before the posting start lives in the opening balances,
    // so E1 is not posted. E2 is posted only while E1 has an active journal (the runner checks):
    // a void of a record that was never posted does nothing, since its effect is already in the
    // opening balances.
    const paid: PostingOutcome = expense.expenseDate < context.postingStartDate ? { kind: "none" } : expensePaidOutcome(expense, context);
    const events: PostingEvent[] = [{ key: key("paid"), sourceDate: expense.expenseDate, outcome: paid }];
    if (expense.voidedAt) {
      events.push({
        key: key("void"),
        sourceDate: jakartaDateOf(expense.voidedAt),
        // Built from the rule, not copied from the stored journal, so a re-map re-derives both.
        outcome: negateOutcome(expensePaidOutcome(expense, context), `Pembatalan biaya ${expense.expenseNo}`),
        requiresActiveJournalFor: key("paid"),
      });
    }
    return events;
  },
};

import { expenseCategoryLabel, type ExpenseCategoryInfo } from "@/lib/expense-categories/catalog";
import { MARKETING_CHANNEL_LABELS, type MarketingChannelId } from "@/lib/expenses/labels";
import type { BusinessExpenseRow } from "@/lib/expenses/records";

// The text the expense list and the detail view share.

function channelLabel(row: BusinessExpenseRow): string | null {
  if (row.channelId === null) return null;
  return MARKETING_CHANNEL_LABELS[row.channelId as MarketingChannelId] ?? row.channelId;
}

/** "Shopee · Promo 11.11", or null for an operating cost. */
export function marketingLine(row: BusinessExpenseRow): string | null {
  const parts = [channelLabel(row), row.campaign].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** "Langganan · Biteship Grow"; just the category for an expense without an item (every one
 * recorded before items existed, expense-master-data.md S4). Both are CURRENT names (D6). */
export function categoryAndItem(categories: readonly Pick<ExpenseCategoryInfo, "code" | "name">[], row: BusinessExpenseRow): string {
  const category = expenseCategoryLabel(categories, row.category);
  return row.itemName ? `${category} · ${row.itemName}` : category;
}

"use server";

import { z } from "zod";
import { PAID_FROM_SOURCES } from "@ammari/db/schema";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { runAction, type ActionResult } from "@/lib/action-result";
import { revalidateAdmin } from "@/lib/admin-revalidate";
import { changeExpensePaidFrom, changeSupplierPaymentPaidFrom, setLegacyPurchasePaidFrom } from "@/lib/paid-from/change";
import { PAID_FROM_MESSAGES } from "@/lib/paid-from/rules";

// "Ubah" / "Pilih" on a saved record's "Dibayar dari" (docs/plans/books-from-october.md §7.1). The
// keys of §8, re-checked on every call (each is the key that records, or views, that record):
// - expense or ad: ads_expenses.manage + finance.view_profit
// - PO or batch payment: supplier_payments.manage + finance.view_profit
// - legacy purchase: supplier_payments.manage + inventory.view
// What may still change (open month, not voided, Bank Ammari from 9 Oct 2026) is decided in
// lib/paid-from/change.ts and by migration 0067's triggers.

const EXPENSE_KEYS = ["ads_expenses.manage", "finance.view_profit"] as const;
const PAYMENT_KEYS = ["supplier_payments.manage", "finance.view_profit"] as const;
const LEGACY_KEYS = ["supplier_payments.manage", "inventory.view"] as const;

const changeSchema = z.object({
  id: z.string().uuid(PAID_FROM_MESSAGES.notFound),
  paidFrom: z.enum(PAID_FROM_SOURCES, { message: PAID_FROM_MESSAGES.required }),
});

const legacySchema = changeSchema.extend({ itemType: z.enum(["fabric", "accessory"], { message: PAID_FROM_MESSAGES.notFound }) });

type ChangeResult = ActionResult<{ changed: boolean }>;

function invalid(error: z.ZodError): ChangeResult {
  return { ok: false, error: error.issues[0]?.message ?? "Input tidak valid." };
}

export async function changeExpensePaidFromAction(input: z.input<typeof changeSchema>): Promise<ChangeResult> {
  const session = await requireAllPermissions(EXPENSE_KEYS);
  const parsed = changeSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return runAction(async () => {
    const result = await changeExpensePaidFrom(parsed.data.id, parsed.data.paidFrom, session.staffUser.id);
    if (result.changed) revalidateAdmin("/ads", "/expenses");
    return result;
  });
}

export async function changeSupplierPaymentPaidFromAction(input: z.input<typeof changeSchema>): Promise<ChangeResult> {
  const session = await requireAllPermissions(PAYMENT_KEYS);
  const parsed = changeSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return runAction(async () => {
    const result = await changeSupplierPaymentPaidFrom(parsed.data.id, parsed.data.paidFrom, session.staffUser.id);
    if (result.changed) revalidateAdmin("/purchases", "/production");
    return result;
  });
}

export async function setLegacyPurchasePaidFromAction(input: z.input<typeof legacySchema>): Promise<ChangeResult> {
  const session = await requireAllPermissions(LEGACY_KEYS);
  const parsed = legacySchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return runAction(async () => {
    const result = await setLegacyPurchasePaidFrom(parsed.data.itemType, parsed.data.id, parsed.data.paidFrom, session.staffUser.id);
    if (result.changed) revalidateAdmin("/purchases");
    return result;
  });
}

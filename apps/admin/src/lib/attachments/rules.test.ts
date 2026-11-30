import { describe, expect, test } from "vitest";
import { RECORD_ATTACHMENT_TARGET_TYPES } from "@ammari/db/schema";
import { FieldError } from "@/lib/errors";
import {
  ATTACHMENT_MANAGE_PERMISSIONS,
  ATTACHMENT_MESSAGES,
  assertAttachmentCount,
  attachmentFilePurpose,
  DEFAULT_CONTRIBUTION_DESCRIPTION,
  DEFAULT_JOURNAL_DESCRIPTION,
  DEFAULT_PROOF_DESCRIPTION,
  keepsOneAttachment,
  normalizeAttachmentDescription,
  normalizeAttachmentVoidReason,
} from "./rules";

// docs/plans/books-from-october.md §6.2 (S7): the pure attachment rules, mirrored by migration 0069.

function errorOf(fn: () => unknown): FieldError | null {
  try {
    fn();
    return null;
  } catch (error) {
    if (error instanceof FieldError) return error;
    throw error;
  }
}

describe("normalizeAttachmentDescription", () => {
  test("2 and 201 characters are refused, 3 and 200 accepted, after trimming", () => {
    expect(errorOf(() => normalizeAttachmentDescription("ab"))?.message).toBe(ATTACHMENT_MESSAGES.description);
    expect(errorOf(() => normalizeAttachmentDescription("  ab  "))?.message).toBe(ATTACHMENT_MESSAGES.description);
    expect(errorOf(() => normalizeAttachmentDescription("x".repeat(201)))?.message).toBe(ATTACHMENT_MESSAGES.description);
    expect(normalizeAttachmentDescription("  abc ")).toBe("abc");
    expect(normalizeAttachmentDescription("y".repeat(200))).toBe("y".repeat(200));
    expect(errorOf(() => normalizeAttachmentDescription("", "attachments.2.description"))?.field).toBe("attachments.2.description");
  });

  test("the default descriptions pass the rule", () => {
    for (const description of [DEFAULT_PROOF_DESCRIPTION, DEFAULT_CONTRIBUTION_DESCRIPTION, DEFAULT_JOURNAL_DESCRIPTION]) {
      expect(normalizeAttachmentDescription(description)).toBe(description);
    }
    expect(DEFAULT_PROOF_DESCRIPTION).toBe("Bukti bayar");
  });
});

describe("normalizeAttachmentVoidReason", () => {
  test("blank is 'wajib diisi'; 2 and 501 characters are refused; 3 and 500 accepted", () => {
    expect(errorOf(() => normalizeAttachmentVoidReason("   "))?.message).toBe(ATTACHMENT_MESSAGES.reasonRequired);
    expect(errorOf(() => normalizeAttachmentVoidReason("ab"))?.message).toBe(ATTACHMENT_MESSAGES.reasonLength);
    expect(errorOf(() => normalizeAttachmentVoidReason("x".repeat(501)))?.message).toBe(ATTACHMENT_MESSAGES.reasonLength);
    expect(normalizeAttachmentVoidReason(" Salah file ")).toBe("Salah file");
    expect(normalizeAttachmentVoidReason("x".repeat(500))).toHaveLength(500);
  });
});

describe("assertAttachmentCount", () => {
  test("a money-out record takes 1-10 files at create; a purchase's notas 0-10", () => {
    expect(errorOf(() => assertAttachmentCount("business_expense", 0))?.message).toBe(ATTACHMENT_MESSAGES.required);
    expect(errorOf(() => assertAttachmentCount("journal_entry", 0))?.message).toBe(ATTACHMENT_MESSAGES.required);
    expect(errorOf(() => assertAttachmentCount("supplier_payment", 11))?.message).toBe(ATTACHMENT_MESSAGES.tooMany);
    expect(errorOf(() => assertAttachmentCount("purchase", 11))?.message).toBe(ATTACHMENT_MESSAGES.tooMany);
    expect(errorOf(() => assertAttachmentCount("business_expense", 1))).toBeNull();
    expect(errorOf(() => assertAttachmentCount("business_expense", 10))).toBeNull();
    expect(errorOf(() => assertAttachmentCount("purchase", 0))).toBeNull();
  });

  test("only a purchase may go to 0", () => {
    expect(RECORD_ATTACHMENT_TARGET_TYPES.filter((type) => !keepsOneAttachment(type))).toEqual(["purchase"]);
  });
});

describe("targets", () => {
  test("each target's file purpose and manage keys (§8)", () => {
    expect(attachmentFilePurpose("business_expense")).toBe("expense_proof");
    expect(attachmentFilePurpose("supplier_payment")).toBe("payment_proof");
    expect(attachmentFilePurpose("legacy_purchase_fabric")).toBe("legacy_purchase_proof");
    expect(attachmentFilePurpose("legacy_purchase_accessory")).toBe("legacy_purchase_proof");
    expect(attachmentFilePurpose("journal_entry")).toBe("journal_attachment");
    expect(attachmentFilePurpose("purchase")).toBe("purchase_invoice");
    expect(ATTACHMENT_MANAGE_PERMISSIONS.business_expense).toEqual(["ads_expenses.manage", "finance.view_profit"]);
    expect(ATTACHMENT_MANAGE_PERMISSIONS.supplier_payment).toEqual(["supplier_payments.manage", "finance.view_profit"]);
    expect(ATTACHMENT_MANAGE_PERMISSIONS.legacy_purchase_fabric).toContain("supplier_payments.manage");
    expect(ATTACHMENT_MANAGE_PERMISSIONS.legacy_purchase_fabric).toContain("inventory.view");
    expect(ATTACHMENT_MANAGE_PERMISSIONS.journal_entry).toContain("accounting.manage");
    expect(ATTACHMENT_MANAGE_PERMISSIONS.purchase).toEqual(["inventory.manage", "finance.view_profit"]);
  });
});

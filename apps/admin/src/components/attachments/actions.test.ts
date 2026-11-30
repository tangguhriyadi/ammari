import { beforeEach, describe, expect, test, vi } from "vitest";

const { getStaffSessionMock, findMock, updateMock, voidMock, revalidateMock } = vi.hoisted(() => ({
  getStaffSessionMock: vi.fn(),
  findMock: vi.fn(),
  updateMock: vi.fn(),
  voidMock: vi.fn(),
  revalidateMock: vi.fn(),
}));
vi.mock("@/lib/auth/staff-session", () => ({ getStaffSession: getStaffSessionMock }));
vi.mock("@/lib/admin-revalidate", () => ({ revalidateAdmin: revalidateMock }));
// The writes themselves run against the database in lib/attachments/records.test.ts; here only which
// record type decides the keys is under test, so attachmentTargetOf stays real.
vi.mock("@/lib/attachments/records", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/attachments/records")>()),
  findRecordAttachment: findMock,
  updateAttachmentDescription: updateMock,
  voidAttachment: voidMock,
}));

const { updateAttachmentDescriptionAction, voidAttachmentAction } = await import("./actions");

// docs/plans/books-from-october.md §8 (S8): describe and void check every key of the attachment's own
// record type, read from the stored row (never from the client), on every call.

const ID = "33333333-3333-4333-8333-333333333333";
const RECORD = "44444444-4444-4444-8444-444444444444";

const EMPTY_TARGETS = {
  businessExpenseId: null,
  supplierPaymentId: null,
  fabricStockMovementId: null,
  accessoryMovementId: null,
  journalEntryId: null,
  purchaseId: null,
};

const CASES = [
  { targetType: "business_expense", column: "businessExpenseId", keys: ["ads_expenses.manage", "finance.view_profit"], sections: ["/ads", "/expenses"] },
  { targetType: "supplier_payment", column: "supplierPaymentId", keys: ["supplier_payments.manage", "finance.view_profit"], sections: ["/purchases", "/production"] },
  { targetType: "journal_entry", column: "journalEntryId", keys: ["accounting.view", "accounting.manage"], sections: ["/accounting"] },
  { targetType: "purchase", column: "purchaseId", keys: ["inventory.manage", "finance.view_profit"], sections: ["/purchases"] },
  { targetType: "legacy_purchase_fabric", column: "fabricStockMovementId", keys: ["supplier_payments.manage", "inventory.view", "finance.view_profit"], sections: ["/purchases"] },
  { targetType: "legacy_purchase_accessory", column: "accessoryMovementId", keys: ["supplier_payments.manage", "inventory.view", "finance.view_profit"], sections: ["/purchases"] },
] as const;

function sessionWith(permissionKeys: readonly string[]) {
  return {
    staffUser: { id: "staff-1", name: "Test Staff", email: "staff@example.test", roleId: "role-1" },
    role: { id: "role-1", key: "test_role", name: "Test Role" },
    permissionKeys: [...permissionKeys],
  };
}

const EVERY_KEY = [...new Set(CASES.flatMap((entry) => entry.keys))];

beforeEach(() => {
  vi.clearAllMocks();
});

describe.each(CASES)("$targetType", ({ targetType, column, keys, sections }) => {
  const row = { id: ID, targetType, ...EMPTY_TARGETS, [column]: RECORD };

  test("any one missing key refuses both actions, whatever other keys the session holds", async () => {
    findMock.mockResolvedValue(row);
    for (const missing of keys) {
      getStaffSessionMock.mockResolvedValue(sessionWith(EVERY_KEY.filter((key) => key !== missing)));
      await expect(updateAttachmentDescriptionAction({ id: ID, description: "Struk" })).rejects.toThrow();
      await expect(voidAttachmentAction({ id: ID, reason: "Salah file" })).rejects.toThrow();
    }
    expect(updateMock).not.toHaveBeenCalled();
    expect(voidMock).not.toHaveBeenCalled();
  });

  test("with exactly its keys both write, and refresh that record's pages", async () => {
    findMock.mockResolvedValue(row);
    getStaffSessionMock.mockResolvedValue(sessionWith(keys));
    await expect(updateAttachmentDescriptionAction({ id: ID, description: "Struk" })).resolves.toEqual({ ok: true, data: undefined });
    await expect(voidAttachmentAction({ id: ID, reason: "Salah file" })).resolves.toEqual({ ok: true, data: undefined });
    expect(updateMock).toHaveBeenCalledWith(ID, "Struk", "staff-1");
    expect(voidMock).toHaveBeenCalledWith(ID, "Salah file", "staff-1");
    expect(revalidateMock).toHaveBeenLastCalledWith(...sections);
  });
});

describe("before the record is known", () => {
  test("no session: refused without reading the attachment", async () => {
    getStaffSessionMock.mockResolvedValue(null);
    await expect(voidAttachmentAction({ id: ID, reason: "Salah file" })).rejects.toThrow();
    expect(findMock).not.toHaveBeenCalled();
  });

  test("a session that could manage no attachment is refused without reading it", async () => {
    getStaffSessionMock.mockResolvedValue(sessionWith(["orders.view", "ads_expenses.manage"]));
    await expect(voidAttachmentAction({ id: ID, reason: "Salah file" })).rejects.toThrow();
    await expect(updateAttachmentDescriptionAction({ id: ID, description: "Struk" })).rejects.toThrow();
    expect(findMock).not.toHaveBeenCalled();
  });

  test("a malformed or unknown id is 'not found', and nothing is written", async () => {
    getStaffSessionMock.mockResolvedValue(sessionWith(EVERY_KEY));
    const notFound = { ok: false, error: "Lampiran tidak ditemukan." };
    await expect(voidAttachmentAction({ id: "bukan-id", reason: "Salah file" })).resolves.toEqual(notFound);
    expect(findMock).not.toHaveBeenCalled();
    findMock.mockResolvedValue(null);
    await expect(updateAttachmentDescriptionAction({ id: ID, description: "Struk" })).resolves.toEqual(notFound);
    expect(updateMock).not.toHaveBeenCalled();
    expect(voidMock).not.toHaveBeenCalled();
  });
});

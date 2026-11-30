import { describe, expect, test, vi } from "vitest";

const { getStaffSessionMock } = vi.hoisted(() => ({ getStaffSessionMock: vi.fn() }));
vi.mock("@/lib/auth/staff-session", () => ({ getStaffSession: getStaffSessionMock }));

const { recordPurchasePaymentAction } = await import("./payment-actions");
const { addLegacyPurchaseAttachmentAction, addPurchaseNotaAction, findLegacyPurchaseDuplicatesAction, findPurchaseNotaDuplicatesAction } = await import("./attachment-actions");
const { addJournalAttachmentAction, findJournalAttachmentDuplicatesAction } = await import("../accounting/journal/actions");
const { addSupplierPaymentAttachmentAction, findDuplicateProofAction, voidSupplierPaymentAction } = await import("@/components/supplier-payments/actions");

// docs/plans/purchase-payments.md §7: every payment action re-checks its permissions on the
// server, and refuses bad input before touching the database or storage. (The write paths
// themselves are covered against a real database in lib/supplier-payments/purchase-payments.test.ts.)

function sessionWithPermissions(permissionKeys: string[]) {
  return {
    staffUser: { id: "staff-1", name: "Test Staff", email: "staff@example.test", roleId: "role-1" },
    role: { id: "role-1", key: "test_role", name: "Test Role" },
    permissionKeys,
  };
}

const NIL_ID = "00000000-0000-0000-0000-000000000000";
const PAYMENT_KEYS = ["supplier_payments.manage", "finance.view_profit"];

function recordForm(overrides: Record<string, string | File | null> = {}): FormData {
  const values: Record<string, string | File | null> = {
    purchaseId: NIL_ID,
    paidAt: "2026-10-02",
    amount: "300.000",
    method: "transfer",
    paidFrom: "owner_personal",
    note: "",
    description: "Bukti transfer",
    proof: new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "bukti.jpg", { type: "image/jpeg" }),
    ...overrides,
  };
  const formData = new FormData();
  for (const [key, value] of Object.entries(values)) if (value !== null) formData.set(key, value);
  return formData;
}

describe("permissions", () => {
  test("recording needs supplier_payments.manage AND finance.view_profit", async () => {
    getStaffSessionMock.mockResolvedValueOnce(sessionWithPermissions(["finance.view_profit", "inventory.manage", "inventory.view"]));
    await expect(recordPurchasePaymentAction(recordForm())).rejects.toThrow();
    getStaffSessionMock.mockResolvedValueOnce(sessionWithPermissions(["supplier_payments.manage", "inventory.view"]));
    await expect(recordPurchasePaymentAction(recordForm())).rejects.toThrow();
  });

  test("voiding a payment and the duplicate-proof lookup need the same two keys", async () => {
    getStaffSessionMock.mockResolvedValueOnce(sessionWithPermissions(["finance.view_profit"]));
    await expect(voidSupplierPaymentAction({ id: NIL_ID, reason: "Salah" })).rejects.toThrow();
    getStaffSessionMock.mockResolvedValueOnce(sessionWithPermissions(["inventory.view", "inventory.manage"]));
    await expect(findDuplicateProofAction({ sha256: "a".repeat(64) })).rejects.toThrow();
  });

  // books-from-october.md §8 (S9): each "Tambah lampiran" fixes its record type and needs all of
  // that type's keys; every set below is one key short.
  const ADD_CASES = [
    ["a payment attachment", addSupplierPaymentAttachmentAction, findDuplicateProofAction, ["supplier_payments.manage", "finance.view_profit"]],
    ["a PO nota", addPurchaseNotaAction, findPurchaseNotaDuplicatesAction, ["inventory.manage", "finance.view_profit"]],
    ["a legacy purchase attachment", addLegacyPurchaseAttachmentAction, findLegacyPurchaseDuplicatesAction, ["supplier_payments.manage", "inventory.view", "finance.view_profit"]],
    ["a journal attachment", addJournalAttachmentAction, findJournalAttachmentDuplicatesAction, ["accounting.view", "accounting.manage"]],
  ] as const;

  for (const [name, add, findDuplicates, keys] of ADD_CASES) {
    test(`${name} needs ${keys.join(" + ")}`, async () => {
      for (const missing of keys) {
        const short = keys.filter((key) => key !== missing);
        getStaffSessionMock.mockResolvedValueOnce(sessionWithPermissions([...short]));
        await expect(add(new FormData())).rejects.toThrow();
        getStaffSessionMock.mockResolvedValueOnce(sessionWithPermissions([...short]));
        await expect(findDuplicates({ sha256: "a".repeat(64) })).rejects.toThrow();
      }
      getStaffSessionMock.mockResolvedValueOnce(null);
      await expect(add(new FormData())).rejects.toThrow();
    });

    test(`${name}: a malformed id is refused before any database or storage call, whatever type the client sends`, async () => {
      getStaffSessionMock.mockResolvedValueOnce(sessionWithPermissions([...keys]));
      const formData = new FormData();
      for (const field of ["paymentId", "purchaseId", "movementId", "entryId"]) formData.set(field, "bukan-uuid");
      formData.set("targetType", "business_expense");
      formData.set("description", "Foto nota");
      expect(await add(formData)).toMatchObject({ ok: false });
    });
  }

  test("an unauthenticated session is rejected", async () => {
    getStaffSessionMock.mockResolvedValueOnce(null);
    await expect(recordPurchasePaymentAction(recordForm())).rejects.toThrow();
  });
});

describe("input validation, before any database or storage call", () => {
  test("the proof is required", async () => {
    getStaffSessionMock.mockResolvedValueOnce(sessionWithPermissions(PAYMENT_KEYS));
    expect(await recordPurchasePaymentAction(recordForm({ proof: null }))).toEqual({
      ok: false,
      error: "Lampiran wajib diisi, minimal 1 file.",
      fieldErrors: { proof: "Lampiran wajib diisi, minimal 1 file." },
    });
    getStaffSessionMock.mockResolvedValueOnce(sessionWithPermissions(PAYMENT_KEYS));
    const empty = await recordPurchasePaymentAction(recordForm({ proof: new File([], "kosong.jpg", { type: "image/jpeg" }) }));
    expect(empty).toMatchObject({ ok: false, error: "Lampiran wajib diisi, minimal 1 file." });
  });

  test("a file over 10 MB is refused without being read", async () => {
    getStaffSessionMock.mockResolvedValueOnce(sessionWithPermissions(PAYMENT_KEYS));
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "besar.jpg", { type: "image/jpeg" });
    expect(await recordPurchasePaymentAction(recordForm({ proof: big }))).toMatchObject({ ok: false, error: "Ukuran file maksimal 10 MB." });
  });

  test("amount, method and date are validated with Indonesian messages", async () => {
    getStaffSessionMock.mockResolvedValue(sessionWithPermissions(PAYMENT_KEYS));
    expect(await recordPurchasePaymentAction(recordForm({ amount: "0" }))).toMatchObject({ ok: false, error: "Jumlah harus bilangan bulat lebih dari 0." });
    expect(await recordPurchasePaymentAction(recordForm({ amount: "1,5" }))).toMatchObject({ ok: false, fieldErrors: { amount: expect.any(String) } });
    expect(await recordPurchasePaymentAction(recordForm({ method: "cek" }))).toMatchObject({ ok: false, error: "Pilih metode pembayaran." });
    expect(await recordPurchasePaymentAction(recordForm({ paidAt: "kemarin" }))).toMatchObject({ ok: false, error: "Tanggal bayar tidak valid." });
    expect(await recordPurchasePaymentAction(recordForm({ note: "x".repeat(501) }))).toMatchObject({ ok: false, error: "Catatan maksimal 500 karakter." });
    getStaffSessionMock.mockReset();
  });

  test("voiding needs a reason", async () => {
    getStaffSessionMock.mockResolvedValueOnce(sessionWithPermissions(PAYMENT_KEYS));
    expect(await voidSupplierPaymentAction({ id: NIL_ID, reason: "   " })).toEqual({ ok: false, error: "Alasan pembatalan wajib diisi." });
  });

  test("a nota file is required", async () => {
    getStaffSessionMock.mockResolvedValueOnce(sessionWithPermissions(["inventory.manage", "finance.view_profit"]));
    const formData = new FormData();
    formData.set("purchaseId", NIL_ID);
    formData.set("description", "Nota pemasok");
    expect(await addPurchaseNotaAction(formData)).toMatchObject({ ok: false, error: "Lampiran wajib diisi, minimal 1 file.", fieldErrors: { file: "Lampiran wajib diisi, minimal 1 file." } });
  });

  test("a malformed hash finds nothing instead of querying", async () => {
    getStaffSessionMock.mockResolvedValueOnce(sessionWithPermissions(PAYMENT_KEYS));
    expect(await findDuplicateProofAction({ sha256: "zz" })).toEqual({ ok: true, data: { documentNos: [] } });
  });
});

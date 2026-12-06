import { beforeEach, describe, expect, test, vi } from "vitest";
import { ActionError, FieldError } from "@/lib/errors";

const mocks = vi.hoisted(() => ({
  getStaffSession: vi.fn(),
  approveMidtransPayout: vi.fn(),
  markMidtransPayoutManual: vi.fn(),
  rejectMidtransPayout: vi.fn(),
  unrejectMidtransPayout: vi.fn(),
  saveMidtransPayoutSettings: vi.fn(),
  uploadMidtransPayoutEmail: vi.fn(),
  voidMidtransPayout: vi.fn(),
  runMidtransPayoutPosting: vi.fn(),
  readMidtransPayoutRawEmail: vi.fn(),
  reparseMidtransPayoutEmailForStaff: vi.fn(),
}));
vi.mock("@/lib/auth/staff-session", () => ({ getStaffSession: mocks.getStaffSession }));
vi.mock("@/lib/admin-revalidate", () => ({ revalidateAdmin: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(() => {
    throw new Error("redirect");
  }),
  forbidden: vi.fn(() => {
    throw new Error("forbidden");
  }),
}));
// The writes run against a real database in lib/accounting/midtrans-payout-review.test.ts; here only the
// server-side permission gate in front of them, and how their refusals reach the browser.
vi.mock("@/lib/accounting/midtrans-payout-review", () => ({
  approveMidtransPayout: mocks.approveMidtransPayout,
  markMidtransPayoutManual: mocks.markMidtransPayoutManual,
  rejectMidtransPayout: mocks.rejectMidtransPayout,
  unrejectMidtransPayout: mocks.unrejectMidtransPayout,
  saveMidtransPayoutSettings: mocks.saveMidtransPayoutSettings,
  uploadMidtransPayoutEmail: mocks.uploadMidtransPayoutEmail,
  voidMidtransPayout: mocks.voidMidtransPayout,
  reparseMidtransPayoutEmailForStaff: mocks.reparseMidtransPayoutEmailForStaff,
}));
vi.mock("@/lib/accounting/midtrans-payout", () => ({ runMidtransPayoutPosting: mocks.runMidtransPayoutPosting, ingestNeedsPosting: () => false }));
vi.mock("@/lib/accounting/midtrans-payout-raw", () => ({ readMidtransPayoutRawEmail: mocks.readMidtransPayoutRawEmail }));
vi.mock("@ammari/accounting/runner", () => ({ hasActiveMidtransPayoutJournal: vi.fn(async () => true) }));

const actions = await import("./actions");
const { GET } = await import("./[id]/eml/route");

function session(permissionKeys: string[]) {
  return { staffUser: { id: "staff-1", name: "Uji", email: "uji@example.test", roleId: "r" }, role: { id: "r", key: "x", name: "X" }, permissionKeys };
}

const ID = "0b6f3c2e-8e1a-4e8f-9a39-7f3a1c2d4e5f";

function emlForm(name = "payout.eml", size = 10): FormData {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(size)], name, { type: "message/rfc822" }));
  return form;
}

const calls = {
  approve: () => actions.approvePayoutAction({ emailId: ID, note: "Sudah dicek", remainderAccountCode: null, expectedRemainder: 0, expectedWaived: [] }),
  void: () => actions.voidPayoutAction({ emailId: ID, reason: "Salah" }),
  reject: () => actions.rejectPayoutAction({ emailId: ID, reason: "Salah" }),
  unreject: () => actions.unrejectPayoutAction({ emailId: ID, reason: "Keliru tolak" }),
  mark: () => actions.markPayoutManualAction({ emailId: ID, payoutId: null, entryNos: "ju-202611-0001, JU-202611-0001", note: "Dicatat", acknowledgeNoPayoutAccount: false }),
  settings: () => actions.savePayoutSettingsAction({ bankName: "BCA", accountName: "Toko Contoh", accountLast4: "5678" }),
  upload: () => actions.uploadPayoutEmailAction(emlForm()),
  reparse: () => actions.reparsePayoutEmailAction({ emailId: ID }),
};
const writes = [
  mocks.approveMidtransPayout,
  mocks.voidMidtransPayout,
  mocks.rejectMidtransPayout,
  mocks.unrejectMidtransPayout,
  mocks.markMidtransPayoutManual,
  mocks.saveMidtransPayoutSettings,
  mocks.uploadMidtransPayoutEmail,
  mocks.reparseMidtransPayoutEmailForStaff,
];

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  for (const mock of [mocks.approveMidtransPayout, mocks.rejectMidtransPayout, mocks.markMidtransPayoutManual]) mock.mockResolvedValue({ payoutId: "P123456789", emailId: ID });
  mocks.voidMidtransPayout.mockResolvedValue({ payoutId: "P123456789", hadJournal: true, reversed: true });
  mocks.unrejectMidtransPayout.mockResolvedValue({ payoutId: "P123456789", restored: "pending" });
  mocks.uploadMidtransPayoutEmail.mockResolvedValue({ status: "pending", id: ID, payoutId: "P123456789" });
  mocks.reparseMidtransPayoutEmailForStaff.mockResolvedValue({
    emailId: ID,
    payoutId: "P123456789",
    parsed: true,
    before: { status: "manual", reviewReason: "parse_failed", parseProblems: ["missing:branch"] },
    after: { status: "manual", reviewReason: null, parseProblems: null },
  });
});

describe("permissions", () => {
  test.each([[["accounting.view"]], [["accounting.manage"]], [[]]])("every action is forbidden with %j", async (keys) => {
    mocks.getStaffSession.mockResolvedValue(session(keys));
    for (const call of Object.values(calls)) await expect(call()).rejects.toThrow("forbidden");
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });

  test("without a session every action redirects to login", async () => {
    mocks.getStaffSession.mockResolvedValue(null);
    for (const call of Object.values(calls)) await expect(call()).rejects.toThrow("redirect");
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });

  test("accounting.view + accounting.manage runs each write, then posting", async () => {
    mocks.getStaffSession.mockResolvedValue(session(["accounting.view", "accounting.manage"]));
    for (const call of Object.values(calls)) await expect(call()).resolves.toMatchObject({ ok: true });
    for (const write of writes) expect(write).toHaveBeenCalledTimes(1);
    expect(mocks.markMidtransPayoutManual.mock.calls[0]![0]).toMatchObject({ entryNos: ["JU-202611-0001"] });
    expect(mocks.runMidtransPayoutPosting).toHaveBeenCalled();
  });

  test.each([
    [null, 401],
    [["accounting.view"], 403],
  ])("the original email download is refused for %j without reading it", async (keys, status) => {
    mocks.getStaffSession.mockResolvedValue(keys === null ? null : session(keys));
    const response = await GET(new Request("https://admin.example.test/x"), { params: Promise.resolve({ id: ID }) });
    expect(response.status).toBe(status);
    expect(mocks.readMidtransPayoutRawEmail).not.toHaveBeenCalled();
  });

  test("with accounting.manage the download is an uncached attachment", async () => {
    mocks.getStaffSession.mockResolvedValue(session(["accounting.view", "accounting.manage"]));
    mocks.readMidtransPayoutRawEmail.mockResolvedValue({ raw: Buffer.from("x"), fileName: "midtrans-payout-P123456789.eml" });
    const response = await GET(new Request("https://admin.example.test/x"), { params: Promise.resolve({ id: ID }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="midtrans-payout-P123456789.eml"');
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
});

describe("refusals", () => {
  beforeEach(() => mocks.getStaffSession.mockResolvedValue(session(["accounting.view", "accounting.manage"])));

  test("a refused write comes back as data, and nothing is posted", async () => {
    mocks.voidMidtransPayout.mockRejectedValue(new ActionError("Tidak bisa dibatalkan."));
    mocks.markMidtransPayoutManual.mockRejectedValue(new FieldError("acknowledge", "Periksa jurnalnya."));
    await expect(calls.void()).resolves.toEqual({ ok: false, error: "Tidak bisa dibatalkan." });
    await expect(calls.mark()).resolves.toMatchObject({ ok: false, fieldErrors: { acknowledge: "Periksa jurnalnya." } });
    expect(mocks.runMidtransPayoutPosting).not.toHaveBeenCalled();
  });

  test("a malformed id never reaches the write", async () => {
    await expect(actions.voidPayoutAction({ emailId: "x", reason: "Salah" })).resolves.toMatchObject({ ok: false });
    expect(mocks.voidMidtransPayout).not.toHaveBeenCalled();
    await expect(actions.reparsePayoutEmailAction({ emailId: "x" })).resolves.toMatchObject({ ok: false });
    expect(mocks.reparseMidtransPayoutEmailForStaff).not.toHaveBeenCalled();
  });

  test("Baca ulang email reports where the row went; a refusal comes back as data", async () => {
    await expect(calls.reparse()).resolves.toEqual({ ok: true, data: { parsed: true, status: "manual", booked: true } });
    mocks.reparseMidtransPayoutEmailForStaff.mockRejectedValue(new ActionError("Payout ini sudah ditolak."));
    await expect(calls.reparse()).resolves.toEqual({ ok: false, error: "Payout ini sudah ditolak." });
  });

  test("void reports the real outcome of the reversal, without a separate posting run", async () => {
    await expect(calls.void()).resolves.toEqual({ ok: true, data: { hadJournal: true, reversed: true } });
    mocks.voidMidtransPayout.mockResolvedValue({ payoutId: "P123456789", hadJournal: true, reversed: false });
    await expect(calls.void()).resolves.toEqual({ ok: true, data: { hadJournal: true, reversed: false } });
    expect(mocks.runMidtransPayoutPosting).not.toHaveBeenCalled();
  });

  test.each([
    ["stored", { status: "pending", id: ID, payoutId: "P123456789" }, "success"],
    ["rejected", { status: "rejected", id: ID, reason: "dkim_missing" }, "error"],
    ["a copy of a rejected payout", { status: "duplicate", reason: "owner_rejected", id: ID, existingId: null, payoutId: "P123456789" }, "error"],
    ["a repeat of a rejected email", { status: "duplicate", reason: "same_email", id: null, existingId: ID, existingStatus: "rejected", existingRejectReason: "dkim_missing", payoutId: null }, "error"],
    ["a repeat of a rejected payout's email", { status: "duplicate", reason: "same_email", id: null, existingId: ID, existingStatus: "duplicate", existingRejectReason: "owner_rejected", payoutId: "P123456789" }, "error"],
    ["a repeat of a stored email", { status: "duplicate", reason: "same_email", id: null, existingId: ID, existingStatus: "pending", existingRejectReason: null, payoutId: "P123456789" }, "neutral"],
  ])("upload: %s is reported as %s, never as a plain success otherwise", async (_name, result, tone) => {
    mocks.uploadMidtransPayoutEmail.mockResolvedValue(result);
    await expect(calls.upload()).resolves.toMatchObject({ ok: true, data: { emailId: ID, tone } });
  });

  test.each([
    ["not an .eml", () => emlForm("payout.pdf")],
    ["over 512 KiB", () => emlForm("payout.eml", 524_289)],
    ["no file", () => new FormData()],
  ])("upload refused: %s", async (_name, form) => {
    await expect(actions.uploadPayoutEmailAction(form())).resolves.toMatchObject({ ok: false });
    expect(mocks.uploadMidtransPayoutEmail).not.toHaveBeenCalled();
  });
});

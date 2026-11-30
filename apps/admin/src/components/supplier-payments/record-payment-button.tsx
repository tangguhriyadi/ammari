"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Dialog, Input, Label, Select, Textarea, useToast } from "@ammari/ui";
import { formatNumber, formatRupiah } from "@ammari/ui/lib";
import type { PaidFromSource } from "@ammari/db/schema";
import type { ActionResult } from "@/lib/action-result";
import { paidFromProblem } from "@/lib/paid-from/rules";
import { PaidFromField, selectablePaidFrom } from "@/components/paid-from/paid-from-field";
import { todayInJakarta } from "@/lib/products/jakarta-date";
import type { PaymentStatus } from "@/lib/supplier-payments/status";
import type { AttachmentDraft } from "@/components/attachments/attachment-draft-list";
import { RecordAttachmentDrafts, SavedRecordNotice } from "@/components/attachments/record-attachment-drafts";
import { useAttachmentUploads, type FirstSaveResult } from "@/components/attachments/use-attachment-uploads";
import { addSupplierPaymentAttachmentAction, findDuplicateProofAction } from "./actions";
import { paymentDetailPath } from "./payment-paths";

// "Catat pembayaran" (docs/plans/purchase-payments.md §9): date (default today), amount
// (prefilled with the remaining balance), Tunai/Transfer, "Dibayar dari" (required, no
// preselection, books-from-october.md §7.1), 1-10 attachments each with a REQUIRED description
// (S9, saved one file per request by useAttachmentUploads), optional note, and on
// a production batch "Dibayar kepada" (P12: the cap is per payee). The server re-checks every rule
// under the document's row lock; this form only gives early feedback.

const NOTE_MAX = 500;
// Mirrors batch-payments.ts NO_SUPPLIER_PAYEE_KEY (a server-only module, so not imported here).
const NO_SUPPLIER_PAYEE_KEY = "none";
const FIELDS = ["payee", "paidAt", "amount", "method", "paidFrom", "note"] as const;
/** The upload's outcome is unknown: the server may have saved the file before the connection dropped. */
const UPLOAD_UNKNOWN = "Koneksi terputus, file ini mungkin sudah tersimpan. Buka pembayarannya (tab baru) dan periksa dulu sebelum menekan Coba lagi.";

interface SavedPayment {
  id: string;
  paymentNo: string;
  /** The toast once the form is done with it. */
  message: string;
}

type FieldErrors = Partial<Record<(typeof FIELDS)[number], string>>;

export interface PayeeOption {
  /** What the form submits as `payee`: a supplier id, or the "Tanpa pemasok" key. */
  key: string;
  name: string;
  remaining: number;
}

export function RecordPaymentButton({
  recordAction,
  targetFields,
  documentNo,
  remaining,
  payees,
  paidMessage = "Pesanan lunas.",
  documentType,
  canPay,
}: {
  documentType: "purchase" | "production_batch";
  /** False when nothing is left to pay: the button is hidden but the component stays mounted.
   * Saving revalidates the page, so a payment that settles the bill must not unmount the dialog
   * while its further attachments are still uploading. */
  canPay: boolean;
  /** The target's own server action (purchases or production payment-actions.ts). */
  recordAction: (formData: FormData) => Promise<ActionResult<{ paymentId: string; paymentNo: string; status: PaymentStatus }>>;
  /** The target's id field(s), e.g. `{ purchaseId }`. */
  targetFields: Record<string, string>;
  documentNo: string;
  /** The document's remaining balance; ignored when `payees` is given. */
  remaining?: number;
  /** A batch's payees with something left to pay, in display order. */
  payees?: PayeeOption[];
  /** Toast suffix once the document is settled; a payee's own name is used when there are payees. */
  paidMessage?: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [payee, setPayee] = useState("");
  const [paidAt, setPaidAt] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<"transfer" | "cash">("transfer");
  // No preselection: staff always choose (books-from-october.md §0 A6).
  const [paidFrom, setPaidFrom] = useState<PaidFromSource | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const uploads = useAttachmentUploads<SavedPayment>({
    addAction: addSupplierPaymentAttachmentAction,
    targetOf: (record) => ({ paymentId: record.id }),
    unknownOutcome: UPLOAD_UNKNOWN,
    // Whatever did not upload can be added from the payment's page.
    onFinished: (record) => {
      setOpen(false);
      toast.success(record.message);
      router.refresh();
    },
    onIncomplete: (record) => toast.error(`Pembayaran ${record.paymentNo}: ada lampiran yang belum tersimpan.`),
  });
  const { saved, pending, busy } = uploads;

  const selectedPayee = payees?.find((option) => option.key === payee);
  const shownRemaining = payees ? (selectedPayee?.remaining ?? 0) : (remaining ?? 0);

  function reset() {
    const first = payees?.[0];
    setPayee(first?.key ?? "");
    setPaidAt(todayInJakarta());
    setAmount(formatNumber(payees ? (first?.remaining ?? 0) : (remaining ?? 0)));
    setMethod("transfer");
    setPaidFrom(null);
    setNote("");
    uploads.reset();
    setError(null);
    setFieldErrors({});
  }

  /** The payment with its attachment #1; a refusal is shown in the form. */
  async function saveRecord(formData: FormData, first: AttachmentDraft): Promise<FirstSaveResult<SavedPayment>> {
    formData.set("description", first.description);
    formData.set("proof", first.file, first.file.name);
    // Read before the save: its revalidation drops a settled payee from the list.
    const settled = selectedPayee ? `Tagihan ${selectedPayee.key === NO_SUPPLIER_PAYEE_KEY ? "tanpa pemasok" : selectedPayee.name} lunas.` : paidMessage;
    try {
      const result = await recordAction(formData);
      if (result.ok) {
        const { paymentId, paymentNo, status } = result.data;
        const message = status === "paid" ? `Pembayaran ${paymentNo} dicatat. ${settled}` : `Pembayaran ${paymentNo} dicatat.`;
        return { ok: true, record: { id: paymentId, paymentNo, message } };
      }
      const errors = result.fieldErrors;
      // A field's own error shows under that field; anything else under the form.
      const shown: readonly string[] = FIELDS;
      if (!errors?.proof && !errors?.description) {
        if (errors && Object.keys(errors).every((key) => shown.includes(key))) setFieldErrors(errors as FieldErrors);
        else setError(result.error);
      }
      return { ok: false, fileError: errors?.proof, descriptionError: errors?.description };
    } catch {
      // The server may have saved it before the connection dropped.
      setError("Gagal mengunggah bukti. Periksa koneksi, pastikan pembayaran ini belum ada di riwayat, lalu coba lagi.");
      return { ok: false };
    }
  }

  function handleConfirm() {
    if (uploads.processing || uploads.isSending()) return;
    setError(null);
    const chosenPaidFrom = selectablePaidFrom(paidFrom, paidAt);
    const early: FieldErrors = {};
    if (paidAt > todayInJakarta()) early.paidAt = "Tanggal bayar tidak boleh di masa depan.";
    const paidFromError = paidFromProblem(chosenPaidFrom, paidAt, method);
    if (paidFromError) early.paidFrom = paidFromError;
    const filesOk = uploads.check();
    setFieldErrors(early);
    if (Object.keys(early).length > 0 || !filesOk || !chosenPaidFrom) return;
    const formData = new FormData();
    for (const [name, value] of Object.entries(targetFields)) formData.set(name, value);
    if (payees) formData.set("payee", payee);
    formData.set("paidAt", paidAt);
    formData.set("amount", amount);
    formData.set("method", method);
    formData.set("paidFrom", chosenPaidFrom);
    formData.set("note", note);
    void uploads.save((first) => saveRecord(formData, first));
  }

  return (
    <>
      {canPay && (
        <Button
          type="button"
          onClick={() => {
            reset();
            setOpen(true);
          }}
        >
          Catat pembayaran
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (busy) return;
          if (!next && saved && uploads.hasUnfinishedRecord()) {
            // A backdrop tap closes too: say that the files still failing are not stored.
            if (!uploads.allStored) toast.error(`Pembayaran ${saved.paymentNo}: ada lampiran yang belum tersimpan. Tambahkan dari halaman pembayarannya.`);
            uploads.finish();
          } else setOpen(next);
        }}
        title="Catat pembayaran"
        // Once saved, the page's figures already include this payment.
        description={saved ? documentNo : `${documentNo} · Sisa tagihan ${selectedPayee ? `${selectedPayee.name} ` : ""}${formatRupiah(shownRemaining)}`}
        confirmLabel="Simpan pembayaran"
        cancelLabel={saved ? "Tutup" : "Batal"}
        // Once the record exists there is nothing left to confirm: only the files' own retries.
        onConfirm={saved ? undefined : handleConfirm}
        // `busy`, not just `pending`: the dialog must not be dismissed (Escape, backdrop, Batal)
        // while a photo is still being prepared either.
        loading={busy}
      >
        <div className="flex flex-col gap-4">
          {saved && (
            <SavedRecordNotice
              uploads={uploads}
              subject={`Pembayaran ${saved.paymentNo}`}
              pageName="halaman pembayaran ini"
              doNotRepeat="Jangan catat pembayarannya lagi."
              closeLabel="Tutup"
              href={paymentDetailPath(documentType, saved.id)}
              linkLabel={`Buka ${saved.paymentNo}`}
              testId="payment-saved"
            />
          )}
          {!saved && (
            <>
              {payees && (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="payment-payee" required>
                    Dibayar kepada
                  </Label>
                  <Select
                    id="payment-payee"
                    value={payee}
                    onChange={(event) => {
                      const next = payees.find((option) => option.key === event.target.value);
                      setPayee(event.target.value);
                      // The cap is this payee's own remaining balance (P12), so the prefill follows it,
                      // and a refusal about the previous payee no longer applies.
                      if (next) setAmount(formatNumber(next.remaining));
                      setFieldErrors((current) => ({ ...current, amount: undefined, payee: undefined }));
                      setError(null);
                    }}
                    error={fieldErrors.payee}
                    disabled={busy}
                  >
                    {payees.map((option) => (
                      <option key={option.key} value={option.key}>
                        {option.name} (sisa {formatRupiah(option.remaining)})
                      </option>
                    ))}
                  </Select>
                </div>
              )}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="payment-date" required>
                  Tanggal bayar
                </Label>
                <Input
                  id="payment-date"
                  type="date"
                  value={paidAt}
                  max={todayInJakarta()}
                  onChange={(event) => {
                    setPaidAt(event.target.value);
                    setFieldErrors((current) => ({ ...current, paidFrom: undefined }));
                  }}
                  error={fieldErrors.paidAt}
                  disabled={pending}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="payment-amount" required>
                  Jumlah
                </Label>
                <Input
                  id="payment-amount"
                  inputMode="numeric"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  placeholder="0"
                  error={fieldErrors.amount}
                  disabled={pending}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="payment-method" required>
                  Metode
                </Label>
                <Select
                  id="payment-method"
                  value={method}
                  onChange={(event) => setMethod(event.target.value === "cash" ? "cash" : "transfer")}
                  error={fieldErrors.method}
                  disabled={pending}
                >
                  <option value="transfer">Transfer</option>
                  <option value="cash">Tunai</option>
                </Select>
              </div>
              <PaidFromField
                value={paidFrom}
                onChange={(next) => {
                  setPaidFrom(next);
                  setFieldErrors((current) => ({ ...current, paidFrom: undefined }));
                }}
                date={paidAt}
                method={method}
                error={fieldErrors.paidFrom}
                disabled={pending}
              />
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="payment-note">Catatan</Label>
                <Textarea
                  id="payment-note"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  rows={2}
                  maxLength={NOTE_MAX}
                  placeholder="Opsional, mis. DP 30% atau pelunasan"
                  disabled={pending}
                />
              </div>
            </>
          )}
          <RecordAttachmentDrafts id="payment-attachments" uploads={uploads} findDuplicates={findDuplicateProofAction} />
          {pending && !saved && (
            <p className="text-sm text-neutral-600" aria-live="polite">
              Mengunggah dan menyimpan bukti...
            </p>
          )}
          {error && (
            <p role="alert" className="text-base text-danger-700">
              {error}
            </p>
          )}
        </div>
      </Dialog>
    </>
  );
}

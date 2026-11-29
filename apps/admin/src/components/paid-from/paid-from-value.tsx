"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Dialog, useToast } from "@ammari/ui";
import type { BusinessExpenseMethod, PaidFromSource } from "@ammari/db/schema";
import { PAID_FROM_LABELS, PAID_FROM_MESSAGES, PAID_FROM_UNREVIEWED_LABEL, PAID_FROM_UNSET_LABEL, paidFromReviewState } from "@/lib/paid-from/rules";
import { changeExpensePaidFromAction, changeSupplierPaymentPaidFromAction, setLegacyPurchasePaidFromAction } from "./actions";
import { PaidFromField, selectablePaidFrom } from "./paid-from-field";

// A saved record's "Dibayar dari" with "Ubah" (or "Pilih" while nothing is chosen)
// (docs/plans/books-from-october.md §7.1): on the expense lists, the payment histories and the
// legacy purchase pages. "Ubah" only while the record's month is open and it is not voided; a first
// choice is always possible (migration 0067). The server and the database decide again.

export type PaidFromTarget = { kind: "expense"; id: string } | { kind: "payment"; id: string } | { kind: "legacy"; id: string; itemType: "fabric" | "accessory" };

export interface PaidFromRecord {
  paidFrom: PaidFromSource | null;
  setByStaff: boolean;
  /** The record's date (YYYY-MM-DD). */
  date: string;
  /** Null for a legacy purchase, which records no payment method. */
  method: BusinessExpenseMethod | null;
  voided: boolean;
  monthClosed: boolean;
}

function save(target: PaidFromTarget, paidFrom: PaidFromSource) {
  if (target.kind === "expense") return changeExpensePaidFromAction({ id: target.id, paidFrom });
  if (target.kind === "payment") return changeSupplierPaymentPaidFromAction({ id: target.id, paidFrom });
  return setLegacyPurchasePaidFromAction({ id: target.id, itemType: target.itemType, paidFrom });
}

/** The text alone, for a viewer who cannot change it and for list rows. */
export function PaidFromText({ record }: { record: Pick<PaidFromRecord, "paidFrom" | "setByStaff" | "method"> }) {
  const state = paidFromReviewState({ paidFrom: record.paidFrom, method: record.method ?? "transfer", setByStaff: record.setByStaff });
  if (state === "not_applicable") return <span className="text-neutral-600">Tidak dipakai</span>;
  if (record.paidFrom === null) return <Badge variant="warning">{PAID_FROM_UNSET_LABEL}</Badge>;
  return (
    <span className="flex flex-col">
      <span>{PAID_FROM_LABELS[record.paidFrom]}</span>
      {state === "unreviewed" && <span className="text-sm text-warning-700">{PAID_FROM_UNREVIEWED_LABEL}</span>}
    </span>
  );
}

export function PaidFromValue({
  record,
  target,
  documentLabel,
  canChange,
  showLabel = false,
}: {
  record: PaidFromRecord;
  target: PaidFromTarget;
  /** "BYA-202610-001", or a legacy purchase's item name: names the button and the dialog. */
  documentLabel: string;
  canChange: boolean;
  /** "Dibayar dari: " before the value (phone cards, where there is no column heading). */
  showLabel?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  // Mounted from the first opening on, so a long list renders no hidden dialogs, and then kept: the
  // dialog closes while still mounted, which returns focus to the button that opened it.
  const [everOpened, setEverOpened] = useState(false);
  const [choice, setChoice] = useState<PaidFromSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const applies = record.method !== "platform_balance";
  const firstChoice = record.paidFrom === null;
  // A first choice is always allowed; a change needs an open month and a record not voided.
  const editable = canChange && applies && (firstChoice || (!record.voided && !record.monthClosed));
  const showClosed = canChange && applies && !firstChoice && !record.voided && record.monthClosed;
  const verb = firstChoice ? "Pilih" : "Ubah";

  function handleConfirm() {
    setError(null);
    const paidFrom = selectablePaidFrom(choice, record.date);
    if (paidFrom === null) {
      setError(PAID_FROM_MESSAGES.required);
      return;
    }
    startTransition(async () => {
      try {
        const result = await save(target, paidFrom);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setOpen(false);
        toast.success(`Dibayar dari ${documentLabel} tersimpan.`);
        router.refresh();
      } catch {
        setError("Gagal menyimpan. Periksa koneksi lalu coba lagi.");
      }
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="paid-from">
      <span className="flex items-baseline gap-1 text-sm text-neutral-800">
        {showLabel && <span className="text-neutral-600">Dibayar dari:</span>}
        <PaidFromText record={record} />
      </span>
      {showClosed && <span className="text-sm text-neutral-600">Bulan sudah ditutup</span>}
      {editable && (
          <Button
          type="button"
          variant="secondary"
          aria-label={`${verb} Dibayar dari ${documentLabel}`}
          onClick={() => {
            setChoice(record.paidFrom);
            setError(null);
            setEverOpened(true);
            setOpen(true);
          }}
          >
          {verb}
          </Button>
      )}
      {everOpened && (
        // Text alignment is inherited into the dialog (the legacy purchase page right-aligns values).
        <div className="contents text-left font-normal whitespace-normal">
          <Dialog
            open={open}
            onOpenChange={(next) => {
              if (!pending) setOpen(next);
            }}
            title={`Dibayar dari ${documentLabel}`}
            description="Sumber dana bisa diubah selama bulannya belum ditutup. Perubahan dicatat di Log Aktivitas."
            confirmLabel="Simpan"
            onConfirm={handleConfirm}
            loading={pending}
          >
            {/* The radios mount only while open, so closed dialogs add none to the page. */}
            {open && <PaidFromField value={choice} onChange={setChoice} date={record.date} method={record.method} disabled={pending} />}
            {error && (
              <p role="alert" className="mt-2 text-base text-danger-700">
                {error}
              </p>
            )}
          </Dialog>
        </div>
      )}
    </div>
  );
}

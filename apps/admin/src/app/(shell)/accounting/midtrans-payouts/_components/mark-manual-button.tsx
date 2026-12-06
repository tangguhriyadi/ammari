"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button, Checkbox, Dialog, Input, Label, Textarea, useToast, type ButtonVariant } from "@ammari/ui";
import { formatBalance, formatDay } from "@/lib/accounting/format";
import { parseEntryNos, PAYOUT_NOTE_MAX } from "@/lib/accounting/midtrans-payout-input";
import type { CoverageJournalChoice } from "@/lib/accounting/midtrans-payout-queries";
import { markPayoutManualAction } from "../actions";

// "Tandai sudah dicatat manual" (a payout's page), "Tandai payout manual" (no email yet, from the list) and
// "Tandai menutup payout Midtrans" (a manual journal's page), docs/plans/midtrans-payout-email.md §8. The server
// re-checks everything; when no picked journal touches 1-1301 or the payout bank account it asks for a tick first.

export interface MarkManualProps {
  label: string;
  /** A payout's own page: the row to mark. */
  emailId?: string;
  /** Known payout id; without it (and without emailId) the dialog asks for it. */
  payoutId?: string;
  /** A manual journal's page: that journal, already picked. */
  fixedEntryNo?: string;
  choices?: CoverageJournalChoice[];
  variant?: ButtonVariant;
}

type Errors = Partial<Record<"payoutId" | "entryNos" | "note" | "acknowledge" | "form", string>>;

export function MarkManualButton({ label, emailId, payoutId, fixedEntryNo, choices = [], variant = "secondary" }: MarkManualProps) {
  const router = useRouter();
  const toast = useToast();
  const baseId = useId();
  const [open, setOpen] = useState(false);
  const [typedPayoutId, setTypedPayoutId] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [note, setNote] = useState("");
  const [warning, setWarning] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [pending, startTransition] = useTransition();
  const askPayoutId = !emailId && !payoutId;
  const entryNos = fixedEntryNo ? [fixedEntryNo] : [...picked, ...parseEntryNos(typed)];

  function openDialog() {
    setTypedPayoutId("");
    setPicked([]);
    setTyped("");
    setNote("");
    setWarning(null);
    setAcknowledged(false);
    setErrors({});
    setOpen(true);
  }

  /** A changed pick invalidates the earlier "no payout account" warning and its tick. */
  function clearWarning() {
    setWarning(null);
    setAcknowledged(false);
  }

  function confirm() {
    setErrors({});
    startTransition(async () => {
      try {
        const result = await markPayoutManualAction({
          emailId: emailId ?? null,
          payoutId: payoutId ?? (askPayoutId ? typedPayoutId : null),
          entryNos: entryNos.join(" "),
          note,
          acknowledgeNoPayoutAccount: acknowledged,
        });
        if (!result.ok) {
          const fields = result.fieldErrors ?? {};
          if (fields.acknowledge) return setWarning(fields.acknowledge);
          if (fields.payoutId || fields.entryNos || fields.note) return setErrors(fields);
          return setErrors({ form: result.error });
        }
        setOpen(false);
        toast.success(`Payout ${result.data.payoutId} ditandai sudah dicatat manual`);
        router.refresh();
      } catch {
        setErrors({ form: "Gagal menyimpan. Periksa koneksi lalu coba lagi." });
      }
    });
  }

  return (
    <>
      <Button type="button" variant={variant} onClick={openDialog}>
        {label}
      </Button>
      {open && (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (!pending) setOpen(next);
          }}
          title={label}
          description="Payout yang ditandai di sini tidak akan pernah dibukukan otomatis."
          confirmLabel="Tandai manual"
          onConfirm={confirm}
          loading={pending}
        >
          <div className="flex flex-col gap-4">
            {errors.form && (
              <p role="alert" className="text-sm text-danger-700">
                {errors.form}
              </p>
            )}
            {askPayoutId && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${baseId}-payout`} required>
                  ID payout
                </Label>
                <Input id={`${baseId}-payout`} value={typedPayoutId} onChange={(event) => setTypedPayoutId(event.target.value)} placeholder="P784240377" autoCapitalize="characters" disabled={pending} error={errors.payoutId} />
              </div>
            )}
            {fixedEntryNo ? (
              <p className="text-base text-neutral-900">
                Jurnal: <span className="font-medium tabular-nums">{fixedEntryNo}</span>
                {errors.entryNos && (
                  <span role="alert" className="block text-sm text-danger-700">
                    {errors.entryNos}
                  </span>
                )}
              </p>
            ) : (
              <>
                {choices.length > 0 && (
                  <fieldset className="flex max-h-56 flex-col overflow-y-auto rounded-md border border-neutral-200 px-3" disabled={pending}>
                    <legend className="sr-only">Jurnal manual yang menyentuh Piutang Midtrans atau rekening pencairan</legend>
                    {choices.map((choice) => (
                      <Checkbox
                        key={choice.entryNo}
                        label={`${choice.entryNo} · ${formatDay(choice.entryDate)} · ${choice.description} (${formatBalance(choice.amount)})`}
                        checked={picked.includes(choice.entryNo)}
                        onChange={(event) => {
                          clearWarning();
                          setPicked((current) => (event.target.checked ? [...current, choice.entryNo] : current.filter((entryNo) => entryNo !== choice.entryNo)));
                        }}
                      />
                    ))}
                  </fieldset>
                )}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${baseId}-entries`}>{choices.length > 0 ? "Nomor jurnal lain" : "Nomor jurnal"}</Label>
                  <Input
                    id={`${baseId}-entries`}
                    value={typed}
                    onChange={(event) => {
                      clearWarning();
                      setTyped(event.target.value);
                    }}
                    placeholder="JU-202611-0018, JU-202611-0019"
                    disabled={pending}
                    error={errors.entryNos}
                  />
                </div>
              </>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${baseId}-note`} required>
                Catatan
              </Label>
              <Textarea id={`${baseId}-note`} value={note} onChange={(event) => setNote(event.target.value)} maxLength={PAYOUT_NOTE_MAX} disabled={pending} error={errors.note} />
            </div>
            {warning && (
              <div role="alert" className="flex flex-col gap-1 rounded-md bg-warning-50 p-3">
                <p className="text-sm text-warning-700">{warning}</p>
                <Checkbox label="Tetap tandai, jurnalnya sudah benar" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} disabled={pending} />
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}

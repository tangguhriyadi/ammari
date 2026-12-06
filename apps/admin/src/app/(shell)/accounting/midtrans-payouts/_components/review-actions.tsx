"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button, Dialog, Label, Select, Textarea, useToast } from "@ammari/ui";
import { formatBalance } from "@/lib/accounting/format";
import { PAYOUT_NOTE_MAX } from "@/lib/accounting/midtrans-payout-input";
import { approvePayoutAction, rejectPayoutAction, voidPayoutAction } from "../actions";

// "Bukukan setelah dicek", "Batalkan pembukuan" and "Tolak" (docs/plans/midtrans-payout-email.md §8). The server
// decides again, under the payout's lock, whether each still applies.

const CONNECTION_ERROR = "Gagal menyimpan. Periksa koneksi lalu coba lagi.";

export function ApproveButton({ emailId, payoutId, remainder, accounts }: { emailId: string; payoutId: string; remainder: number; accounts: { code: string; name: string }[] }) {
  const router = useRouter();
  const toast = useToast();
  const baseId = useId();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [account, setAccount] = useState("");
  const [errors, setErrors] = useState<Partial<Record<"note" | "remainderAccountCode" | "form", string>>>({});
  const [pending, startTransition] = useTransition();

  function openDialog() {
    setNote("");
    setAccount("");
    setErrors({});
    setOpen(true);
  }

  function confirm() {
    setErrors({});
    startTransition(async () => {
      try {
        const result = await approvePayoutAction({ emailId, note, remainderAccountCode: remainder > 0 ? account || null : null, expectedRemainder: remainder });
        if (!result.ok) {
          const fields = result.fieldErrors ?? {};
          return setErrors(fields.note || fields.remainderAccountCode ? fields : { form: result.error });
        }
        setOpen(false);
        toast.success(result.data.booked ? `Payout ${payoutId} dibukukan` : `Payout ${payoutId} disetujui, dibukukan pada posting berikutnya`);
        router.refresh();
      } catch {
        setErrors({ form: CONNECTION_ERROR });
      }
    });
  }

  return (
    <>
      <Button type="button" onClick={openDialog}>
        Bukukan setelah dicek
      </Button>
      {open && (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (!pending) setOpen(next);
          }}
          title={`Bukukan payout ${payoutId}?`}
          description="Cocokkan dulu dengan mutasi bank dan dashboard Midtrans. Pemeriksaan yang gagal dianggap sudah Anda setujui."
          confirmLabel="Bukukan"
          onConfirm={confirm}
          loading={pending}
        >
          <div className="flex flex-col gap-4">
            {errors.form && (
              <p role="alert" className="text-sm text-danger-700">
                {errors.form}
              </p>
            )}
            {remainder > 0 && (
              <div className="flex flex-col gap-1.5">
                <p className="text-base text-neutral-900">
                  Selisih bukan pesanan aplikasi: <span className="font-semibold tabular-nums">{formatBalance(remainder)}</span>
                </p>
                <Label htmlFor={`${baseId}-account`} required>
                  Akun untuk selisih
                </Label>
                <Select id={`${baseId}-account`} value={account} onChange={(event) => setAccount(event.target.value)} disabled={pending} error={errors.remainderAccountCode}>
                  <option value="">Pilih akun</option>
                  {accounts.map((option) => (
                    <option key={option.code} value={option.code}>
                      {option.code} {option.name}
                    </option>
                  ))}
                </Select>
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${baseId}-note`} required>
                Catatan pemeriksaan
              </Label>
              <Textarea id={`${baseId}-note`} value={note} onChange={(event) => setNote(event.target.value)} maxLength={PAYOUT_NOTE_MAX} disabled={pending} error={errors.note} />
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}

function ReasonButton({
  emailId,
  label,
  title,
  description,
  confirmLabel,
  action,
  success,
}: {
  emailId: string;
  label: string;
  title: string;
  description: string;
  confirmLabel: string;
  action: typeof rejectPayoutAction | typeof voidPayoutAction;
  success: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Partial<Record<"reason" | "form", string>>>({});
  const [pending, startTransition] = useTransition();

  function openDialog() {
    setReason("");
    setErrors({});
    setOpen(true);
  }

  function confirm() {
    setErrors({});
    startTransition(async () => {
      try {
        const result = await action({ emailId, reason });
        if (!result.ok) return setErrors(result.fieldErrors?.reason ? { reason: result.fieldErrors.reason } : { form: result.error });
        setOpen(false);
        toast.success(success);
        router.refresh();
      } catch {
        setErrors({ form: CONNECTION_ERROR });
      }
    });
  }

  return (
    <>
      <Button type="button" variant="secondary" onClick={openDialog}>
        {label}
      </Button>
      {open && (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (!pending) setOpen(next);
          }}
          title={title}
          description={description}
          confirmLabel={confirmLabel}
          confirmVariant="danger"
          onConfirm={confirm}
          loading={pending}
        >
          <div className="flex flex-col gap-1.5">
            {errors.form && (
              <p role="alert" className="text-sm text-danger-700">
                {errors.form}
              </p>
            )}
            <Label htmlFor={reasonId} required>
              Alasan
            </Label>
            <Textarea id={reasonId} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={PAYOUT_NOTE_MAX} disabled={pending} error={errors.reason} />
          </div>
        </Dialog>
      )}
    </>
  );
}

export function VoidButton({ emailId, payoutId }: { emailId: string; payoutId: string }) {
  return (
    <ReasonButton
      emailId={emailId}
      label="Batalkan pembukuan"
      title={`Batalkan pembukuan ${payoutId}?`}
      description="Jurnal payout ini dibalik. Bila bulannya sudah ditutup, pembalik masuk ke bulan pertama yang masih terbuka. Sesudahnya bisa ditandai manual atau dibukukan ulang."
      confirmLabel="Batalkan pembukuan"
      action={voidPayoutAction}
      success={`Pembukuan ${payoutId} dibatalkan`}
    />
  );
}

export function RejectButton({ emailId, payoutId }: { emailId: string; payoutId: string | null }) {
  return (
    <ReasonButton
      emailId={emailId}
      label="Tolak"
      title={payoutId ? `Tolak email payout ${payoutId}?` : "Tolak email ini?"}
      description="Email ini pindah ke Ditolak dan tidak pernah dibukukan. Tidak bisa dikembalikan; bila payoutnya sudah Anda catat sendiri, pakai Tandai sudah dicatat manual."
      confirmLabel="Tolak email"
      action={rejectPayoutAction}
      success="Email payout ditolak"
    />
  );
}

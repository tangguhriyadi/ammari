"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button, Dialog, Label, Select, Textarea, useToast } from "@ammari/ui";
import { formatBalance } from "@/lib/accounting/format";
import { PAYOUT_NOTE_MAX } from "@/lib/accounting/midtrans-payout-input";
import type { ActionResult } from "@/lib/action-result";
import { approvePayoutAction, rejectPayoutAction, reparsePayoutEmailAction, unrejectPayoutAction, voidPayoutAction } from "../actions";

// "Bukukan setelah dicek", "Batalkan pembukuan", "Tolak", "Batalkan tolakan" (docs/plans/midtrans-payout-email.md
// §8) and "Baca ulang email" (after a parser fix). The server decides again, under the payout's lock, whether each still applies.

const CONNECTION_ERROR = "Gagal menyimpan. Periksa koneksi lalu coba lagi.";

export function ApproveButton({
  emailId,
  payoutId,
  remainder,
  waived,
  accounts,
}: {
  emailId: string;
  payoutId: string;
  remainder: number;
  /** The failing checks this page shows as waived: a new one at submit time is refused by the server. */
  waived: string[];
  accounts: { code: string; name: string }[];
}) {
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
        const result = await approvePayoutAction({ emailId, note, remainderAccountCode: remainder > 0 ? account || null : null, expectedRemainder: remainder, expectedWaived: waived });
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

type Outcome = { tone: "success" | "error"; message: string };

function ReasonButton<T>({
  emailId,
  label,
  title,
  description,
  confirmLabel,
  confirmVariant = "danger",
  action,
  outcome,
}: {
  emailId: string;
  label: string;
  title: string;
  description: string;
  confirmLabel: string;
  confirmVariant?: "danger" | "primary";
  action: (input: { emailId: string; reason: string }) => Promise<ActionResult<T>>;
  /** The toast for what the server actually did. */
  outcome: (data: T) => Outcome;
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
        const done = outcome(result.data);
        if (done.tone === "success") toast.success(done.message);
        else toast.error(done.message);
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
          confirmVariant={confirmVariant}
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
      description="Jurnal payout ini langsung dibalik. Bila bulannya sudah ditutup, pembalik masuk ke bulan pertama yang masih terbuka. Sesudahnya bisa ditandai manual atau dibukukan ulang."
      confirmLabel="Batalkan pembukuan"
      action={voidPayoutAction}
      outcome={({ hadJournal, reversed }) =>
        reversed
          ? { tone: "success", message: `Pembukuan ${payoutId} dibatalkan, jurnal pembalik sudah dibuat` }
          : hadJournal
            ? { tone: "error", message: `Pembukuan ${payoutId} dibatalkan, tetapi jurnalnya tidak bisa dibalik otomatis (jurnal versi aturan lebih baru, atau sebelum awal pembukuan). Balik manual lewat Jurnal umum.` }
            : { tone: "success", message: `Persetujuan ${payoutId} dibatalkan. Belum ada jurnal, jadi tidak ada yang dibalik.` }
      }
    />
  );
}

export function RejectButton({ emailId, payoutId }: { emailId: string; payoutId: string | null }) {
  return (
    <ReasonButton
      emailId={emailId}
      label="Tolak"
      title={payoutId ? `Tolak payout ${payoutId}?` : "Tolak email ini?"}
      description={
        payoutId
          ? `Yang ditolak adalah ID payout ${payoutId}, bukan hanya email ini. Email ini dan setiap email berikutnya untuk ${payoutId} masuk ke Ditolak dan tidak pernah dibukukan, sampai Anda memakai Batalkan tolakan. Bila payoutnya sudah Anda catat sendiri, pakai Tandai sudah dicatat manual.`
          : "Email ini pindah ke Ditolak dan tidak pernah dibukukan."
      }
      confirmLabel={payoutId ? "Tolak payout" : "Tolak email"}
      action={rejectPayoutAction}
      outcome={() => ({ tone: "success", message: payoutId ? `Payout ${payoutId} ditolak` : "Email payout ditolak" })}
    />
  );
}

export function UnrejectButton({ emailId, payoutId }: { emailId: string; payoutId: string }) {
  return (
    <ReasonButton
      emailId={emailId}
      label="Batalkan tolakan"
      title={`Batalkan tolakan payout ${payoutId}?`}
      description={`Email untuk ${payoutId} boleh diperiksa dan dibukukan lagi. Email ini kembali ke Perlu dicek atau langsung dibukukan bila semua pemeriksaan lolos.`}
      confirmLabel="Batalkan tolakan"
      confirmVariant="primary"
      action={unrejectPayoutAction}
      outcome={({ restored, booked }) =>
        booked
          ? { tone: "success", message: `Tolakan ${payoutId} dibatalkan dan payout dibukukan` }
          : restored
            ? { tone: "success", message: `Tolakan ${payoutId} dibatalkan` }
            : { tone: "success", message: `Tolakan ${payoutId} dibatalkan. Email ini tidak bisa dipakai lagi (sudah ada email aktif atau isinya sudah dihapus); unggah ulang emailnya bila perlu.` }
      }
    />
  );
}

/** "Baca ulang email": parses the stored email again with the current parser. No reason needed: it changes only what
 * was read from the email, never a decision. A covered payout stays "Sudah dicatat manual". */
export function ReparseButton({ emailId, manual }: { emailId: string; manual: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function confirm() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await reparsePayoutEmailAction({ emailId });
        if (!result.ok) return setError(result.error);
        setOpen(false);
        const { parsed, status, booked } = result.data;
        if (!parsed) toast.error("Email dibaca ulang, tapi isinya masih belum terbaca. Lihat daftar masalahnya.");
        else if (status === "manual") toast.success("Email dibaca ulang. Payout ini tetap sudah dicatat manual dan tidak dibukukan.");
        else if (booked) toast.success("Email dibaca ulang dan payout dibukukan.");
        else if (status === "needs_review") toast.success("Email dibaca ulang. Payout ini masih perlu dicek.");
        else toast.success("Email dibaca ulang. Payout dibukukan pada posting berikutnya bila semua pemeriksaan lolos.");
        router.refresh();
      } catch {
        setError(CONNECTION_ERROR);
      }
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        Baca ulang email
      </Button>
      {open && (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (!pending) setOpen(next);
          }}
          title="Baca ulang email ini?"
          description={
            manual
              ? "Angka dan rekening tujuan dibaca lagi dari email yang tersimpan. Payout ini tetap sudah dicatat manual dan tidak dibukukan otomatis."
              : "Angka dan rekening tujuan dibaca lagi dari email yang tersimpan. Bila sekarang terbaca dan semua pemeriksaan lolos, payout dibukukan otomatis seperti email baru."
          }
          confirmLabel="Baca ulang"
          confirmVariant="primary"
          onConfirm={confirm}
          loading={pending}
        >
          {error && (
            <p role="alert" className="text-sm text-danger-700">
              {error}
            </p>
          )}
        </Dialog>
      )}
    </>
  );
}

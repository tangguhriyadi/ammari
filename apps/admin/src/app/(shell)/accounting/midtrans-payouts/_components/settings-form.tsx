"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { Button, Input, Label, useToast } from "@ammari/ui";
import { savePayoutSettingsAction } from "../actions";

// "Pengaturan rekening tujuan" (docs/plans/midtrans-payout-email.md §8, check c4): bank, account name and the last
// 4 digits only. The full account number is never asked for.

type Errors = Partial<Record<"bankName" | "accountName" | "accountLast4" | "form", string>>;

export function PayoutSettingsForm({ initial }: { initial: { bankName: string; accountName: string; accountLast4: string } | null }) {
  const router = useRouter();
  const toast = useToast();
  const baseId = useId();
  const [bankName, setBankName] = useState(initial?.bankName ?? "");
  const [accountName, setAccountName] = useState(initial?.accountName ?? "");
  const [accountLast4, setAccountLast4] = useState(initial?.accountLast4 ?? "");
  const [errors, setErrors] = useState<Errors>({});
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent) {
    event.preventDefault();
    setErrors({});
    startTransition(async () => {
      try {
        const result = await savePayoutSettingsAction({ bankName, accountName, accountLast4 });
        if (!result.ok) return setErrors(result.fieldErrors ?? { form: result.error });
        toast.success("Rekening tujuan disimpan");
        router.push("/accounting/midtrans-payouts");
      } catch {
        setErrors({ form: "Gagal menyimpan. Periksa koneksi lalu coba lagi." });
      }
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex max-w-md flex-col gap-4" aria-label="Rekening tujuan payout">
      {errors.form && (
        <p role="alert" className="text-sm text-danger-700">
          {errors.form}
        </p>
      )}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${baseId}-bank`} required>
          Nama bank
        </Label>
        <Input id={`${baseId}-bank`} value={bankName} onChange={(event) => setBankName(event.target.value)} placeholder="BCA" maxLength={200} disabled={pending} error={errors.bankName} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${baseId}-name`} required>
          Nama pemilik rekening (persis seperti di email)
        </Label>
        <Input id={`${baseId}-name`} value={accountName} onChange={(event) => setAccountName(event.target.value)} maxLength={200} disabled={pending} error={errors.accountName} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${baseId}-last4`} required>
          4 angka terakhir rekening
        </Label>
        <Input id={`${baseId}-last4`} value={accountLast4} onChange={(event) => setAccountLast4(event.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" autoComplete="off" maxLength={4} disabled={pending} error={errors.accountLast4} />
      </div>
      <div>
        <Button type="submit" loading={pending}>
          Simpan
        </Button>
      </div>
    </form>
  );
}

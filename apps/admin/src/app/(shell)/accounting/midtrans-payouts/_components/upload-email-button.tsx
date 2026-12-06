"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button, Dialog, Input, Label, useToast } from "@ammari/ui";
import { PAYOUT_EML_MAX_BYTES, PAYOUT_MESSAGES } from "@/lib/accounting/midtrans-payout-input";
import { uploadPayoutEmailAction } from "../actions";

// "Unggah email (.eml)" (docs/plans/midtrans-payout-email.md §3.3): the backup when forwarding breaks. The server
// verifies and stores it exactly like a forwarded email, then the row's page opens.

export function UploadEmailButton() {
  const router = useRouter();
  const toast = useToast();
  const fileId = useId();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function openDialog() {
    setFile(null);
    setError(null);
    setOpen(true);
  }

  function confirm() {
    setError(null);
    if (!file) return setError(PAYOUT_MESSAGES.emlRequired);
    // Checked here too, so an oversized file is never sent.
    if (file.size > PAYOUT_EML_MAX_BYTES) return setError(PAYOUT_MESSAGES.emlTooLarge);
    const formData = new FormData();
    formData.set("file", file);
    startTransition(async () => {
      try {
        const result = await uploadPayoutEmailAction(formData);
        if (!result.ok) return setError(result.error);
        setOpen(false);
        toast.success(result.data.message);
        router.push(`/accounting/midtrans-payouts/${result.data.emailId}`);
      } catch {
        setError("Unggahan gagal. Periksa koneksi lalu coba lagi.");
      }
    });
  }

  return (
    <>
      <Button type="button" variant="secondary" onClick={openDialog}>
        Unggah email (.eml)
      </Button>
      {open && (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (!pending) setOpen(next);
          }}
          title="Unggah email (.eml)"
          description="Di Gmail, buka email Payout Request dari Midtrans, pilih menu titik tiga lalu Download message. Unggah file itu di sini."
          confirmLabel="Unggah"
          onConfirm={confirm}
          loading={pending}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fileId} required>
              File email
            </Label>
            <Input id={fileId} type="file" accept=".eml,message/rfc822" disabled={pending} className="py-2" error={error ?? undefined} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          </div>
        </Dialog>
      )}
    </>
  );
}

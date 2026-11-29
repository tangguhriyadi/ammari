"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Dialog, useToast } from "@ammari/ui";
import { markTikTokPayoutToOwnerAction, unmarkTikTokPayoutToOwnerAction } from "../../actions";

// "Dicairkan ke rekening pribadi pemilik" per payout (docs/plans/books-from-october.md §7.1, Q-2):
// set it, or "Batalkan" it, while the payout's month is open. accounting.manage (§8); confirmed in
// the admin dialog. The server and the database decide again.

export function PayoutDestination({
  paymentId,
  payoutLabel,
  toOwner,
  monthClosed,
  canManage,
}: {
  paymentId: string;
  /** "Rp 205.000, 20 Okt 2026 10.00 WIB": names the payout in the buttons and the dialog. */
  payoutLabel: string;
  toOwner: boolean;
  monthClosed: boolean;
  canManage: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  // Mounted from the first opening on, then kept, so closing returns focus to the opening button.
  const [everOpened, setEverOpened] = useState(false);
  // What the open dialog asks, fixed at opening: `toOwner` flips with the refresh while it closes.
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function handleConfirm() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await (removing ? unmarkTikTokPayoutToOwnerAction({ paymentId }) : markTikTokPayoutToOwnerAction({ paymentId }));
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setOpen(false);
        toast.success(removing ? "Tanda rekening pribadi dibatalkan." : "Pencairan ditandai ke rekening pribadi pemilik.");
        router.refresh();
      } catch {
        setError("Gagal menyimpan. Periksa koneksi lalu coba lagi.");
      }
    });
  }

  const editable = canManage && !monthClosed;

  return (
    <div className="flex flex-col items-start gap-1" data-testid="payout-destination">
      {toOwner && <Badge variant="warning">Dicairkan ke rekening pribadi pemilik</Badge>}
      {!toOwner && !editable && <span className="text-sm text-neutral-600">Rekening usaha</span>}
      {canManage && monthClosed && <span className="text-sm text-neutral-600">Bulan sudah ditutup</span>}
      {editable && (
        <>
          <Button
            type="button"
            variant="secondary"
            aria-label={toOwner ? `Batalkan tanda rekening pribadi untuk pencairan ${payoutLabel}` : `Dicairkan ke rekening pribadi pemilik: pencairan ${payoutLabel}`}
            onClick={() => {
              setError(null);
              setRemoving(toOwner);
              setEverOpened(true);
              setOpen(true);
            }}
          >
            {toOwner ? "Batalkan" : "Dicairkan ke rekening pribadi pemilik"}
          </Button>
        </>
      )}
      {everOpened && (
        <div className="contents text-left font-normal whitespace-normal">
          <Dialog
            open={open}
            onOpenChange={(next) => {
              if (!pending) setOpen(next);
            }}
            title={removing ? "Batalkan tanda rekening pribadi?" : "Dicairkan ke rekening pribadi pemilik?"}
            description={
              removing
                ? `Pencairan ${payoutLabel} dibukukan lagi sebagai uang masuk ke rekening usaha.`
                : `Pencairan ${payoutLabel} dibukukan sebagai prive (diambil pemilik), bukan uang masuk ke Bank Ammari.`
            }
            confirmLabel={removing ? "Batalkan tanda" : "Tandai ke rekening pribadi"}
            cancelLabel="Tutup"
            onConfirm={handleConfirm}
            loading={pending}
          >
            {error && (
              <p role="alert" className="text-base text-danger-700">
                {error}
              </p>
            )}
          </Dialog>
        </div>
      )}
    </div>
  );
}

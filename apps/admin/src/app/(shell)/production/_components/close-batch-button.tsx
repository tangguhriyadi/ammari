"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Dialog, Label, Textarea, useToast } from "@ammari/ui";
import { formatRupiah } from "@ammari/ui/lib";
import { closeBatchAction, reopenBatchAction } from "../actions";

/** What the close of a batch costed on delivered pcs will book (D30, §4.4), computed on the server
 * (getClosePreview) and passed only to a finance.view_profit session. Serializable. */
export interface CloseBatchPreview {
  deliveredPcs: number;
  products: { name: string; provisionalUnitCost: number; finalUnitCost: number }[];
  stockAmount: number;
  defectAmount: number;
  soldAmount: number;
  releasedAmount: number;
  /** WIP rest: 5-1201 rounding, or a loss (6-4102) when nothing was delivered. Null when unknown. */
  residual: number | null;
}

function signed(amount: number): string {
  return amount > 0 ? `+${formatRupiah(amount)}` : amount < 0 ? `−${formatRupiah(-amount)}` : formatRupiah(0);
}

/** "Tutup batch" (inventory.manage). A 'planned' batch (D19/D27): short-close with a required reason,
 * HPP unchanged. A batch costed on delivered pcs (D30): fixes the final HPP over the pcs that came
 * and books one adjustment; the note is optional, and the dialog shows the adjustment first when
 * the session may see cost. */
export function CloseBatchButton({
  batchId,
  outstandingPcs,
  deliveredCosting = false,
  preview = null,
}: {
  batchId: string;
  outstandingPcs: number;
  deliveredCosting?: boolean;
  preview?: CloseBatchPreview | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function handleConfirm() {
    setError(null);
    if (!deliveredCosting && reason.trim() === "") {
      setError("Alasan wajib diisi.");
      return;
    }
    startTransition(async () => {
      const result = await closeBatchAction({ batchId, reason });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpen(false);
      toast.success(deliveredCosting ? "Batch ditutup, HPP akhir ditetapkan" : "Batch ditutup");
      router.refresh();
    });
  }

  const description = deliveredCosting
    ? "HPP akhir dihitung dari semua biaya batch dibagi jumlah pcs yang datang (bagus dan cacat). Stok yang masih ada dinilai ulang ke HPP akhir, selisih untuk yang sudah terjual masuk HPP. Setelah ditutup, batch tidak bisa menerima hasil lagi kecuali penutupannya dibatalkan."
    : `Sisa ${outstandingPcs} pcs yang belum diterima tidak akan ditunggu lagi. Hasil yang sudah diterima tetap di stok, dan HPP per pcs tidak berubah.`;

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          setReason("");
          setError(null);
          setOpen(true);
        }}
      >
        Tutup batch
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Tutup batch ini?"
        description={description}
        confirmLabel="Tutup batch"
        onConfirm={handleConfirm}
        loading={pending}
      >
        {deliveredCosting && preview && (
          <div className="mb-4 flex flex-col gap-2 rounded-lg border border-neutral-200 p-3 text-sm" data-testid="close-preview">
            <p className="text-neutral-700">{preview.deliveredPcs} pcs datang</p>
            {preview.products.map((product) => (
              <div key={product.name} className="flex items-center justify-between gap-2" data-testid="close-preview-hpp">
                <span className="text-neutral-700">HPP akhir {preview.products.length > 1 ? product.name : ""}</span>
                <span className="text-right tabular-nums text-neutral-900">
                  <span className="font-semibold">{formatRupiah(product.finalUnitCost)}/pcs</span>
                  <span className="block text-neutral-600">sementara {formatRupiah(product.provisionalUnitCost)}/pcs</span>
                </span>
              </div>
            ))}
            <p className="mt-1 font-medium text-neutral-900">Penyesuaian yang dicatat</p>
            <PreviewRow label="Stok barang jadi" value={signed(preview.stockAmount)} />
            <PreviewRow label="Stok barang cacat" value={signed(preview.defectAmount)} />
            <PreviewRow label="HPP barang yang sudah terjual" value={signed(preview.soldAmount)} />
            {preview.releasedAmount !== 0 && <PreviewRow label="Barang cacat yang sudah dilepas" value={signed(preview.releasedAmount)} />}
            {preview.residual !== null && (
              <PreviewRow label={preview.deliveredPcs > 0 ? "Selisih pembulatan" : "Kerugian (tidak ada yang datang)"} value={signed(preview.residual)} />
            )}
          </div>
        )}
        <Label htmlFor="close-batch-reason" required={!deliveredCosting}>
          {deliveredCosting ? "Catatan" : "Alasan"}
        </Label>
        <Textarea
          id="close-batch-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={3}
          placeholder={deliveredCosting ? "Opsional" : undefined}
          aria-invalid={error !== null}
          aria-describedby={error ? "close-batch-reason-error" : undefined}
        />
        {error && (
          <p id="close-batch-reason-error" role="alert" className="mt-2 text-base text-danger-700">
            {error}
          </p>
        )}
      </Dialog>
    </>
  );
}

function PreviewRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-neutral-700">{label}</span>
      <span className="tabular-nums text-neutral-900">{value}</span>
    </div>
  );
}

/** "Batalkan penutupan" (inventory.manage, D30): reverses the final-HPP close of a batch costed on
 * delivered pcs, so more output can be received or a receipt corrected. */
export function ReopenBatchButton({ batchId }: { batchId: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function handleConfirm() {
    setError(null);
    if (reason.trim() === "") {
      setError("Alasan wajib diisi.");
      return;
    }
    startTransition(async () => {
      const result = await reopenBatchAction({ batchId, reason });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpen(false);
      toast.success("Penutupan batch dibatalkan");
      router.refresh();
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          setReason("");
          setError(null);
          setOpen(true);
        }}
      >
        Batalkan penutupan
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Batalkan penutupan batch?"
        description="Penyesuaian HPP akhir dibalik dan batch bisa menerima hasil lagi. Tutup batch lagi setelah selesai untuk menghitung ulang HPP akhir."
        confirmLabel="Batalkan penutupan"
        onConfirm={handleConfirm}
        loading={pending}
      >
        <Label htmlFor="reopen-batch-reason" required>
          Alasan
        </Label>
        <Textarea
          id="reopen-batch-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={3}
          aria-invalid={error !== null}
          aria-describedby={error ? "reopen-batch-reason-error" : undefined}
        />
        {error && (
          <p id="reopen-batch-reason-error" role="alert" className="mt-2 text-base text-danger-700">
            {error}
          </p>
        )}
      </Dialog>
    </>
  );
}

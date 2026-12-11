"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Badge, Button, Input, Label, Textarea, useToast } from "@ammari/ui";
import { todayInJakarta } from "@/lib/products/jakarta-date";
import { groupLinesByProduct, sizeLabel, type ProductGroup } from "@/lib/production/group-lines";
import { planDifferenceLabel } from "@/lib/production/plan-difference";
import { batchCellError, parseBatchQty } from "@/lib/production/receive-row";
import { STOREFRONT_STALE_MESSAGE } from "@/lib/storefront-stale";
import { ColourName, sizeColumnsStyle } from "@/components/production/colour-grid";
import { ProductPanel } from "@/components/production/product-panel";
import { receiveBatchAction } from "../actions";

/** One batch SKU to receive. */
export interface BatchReceiveLine {
  id: string;
  productId: string;
  productName: string;
  colorName: string;
  colorHex: string | null;
  size: string;
  planned: number;
  received: number;
  /** planned − settled; negative when more than planned already came (D30). */
  outstanding: number;
  /** D30: pcs delivered so far (good + defect − returned to the tailor). */
  delivered: number;
}

function variantLabel(line: BatchReceiveLine): string {
  return `${line.productName} · ${line.colorName} · ${sizeLabel(line.size)}`;
}

const left = (line: BatchReceiveLine) => Math.max(0, line.outstanding);

/** "Terima hasil" for a production batch: one accordion panel per product, one row per colour, one
 * column per size with "Bagus" and "Cacat" inputs. The same server action and payload as ever
 * (receiveBatchAction: one line per SKU with qtyAccepted / qtyRejected); only the layout changed
 * so a batch of 18+ SKUs stays scannable. The purchase receipt keeps ReceiveForm. */
export function BatchReceiveForm({ batchId, receiverName, lines, noCap }: { batchId: string; receiverName: string; lines: BatchReceiveLine[]; noCap: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const today = todayInJakarta();
  const [receivedAt, setReceivedAt] = useState(today);
  const [receivedByName, setReceivedByName] = useState("");
  const [note, setNote] = useState("");
  // Both start blank (blank = 0): receiving everything must be a deliberate "Isi sesuai sisa".
  const [good, setGood] = useState<Record<string, string>>({});
  const [defect, setDefect] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const groups = useMemo(() => groupLinesByProduct(lines), [lines]);
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set(groups[0] ? [groups[0].productId] : []));
  const formRef = useRef<HTMLFormElement>(null);
  const [focusInvalid, setFocusInvalid] = useState(0);

  const cellErrors = new Map(
    lines.map((line) => [line.id, batchCellError({ good: good[line.id] ?? "", defect: defect[line.id] ?? "", outstanding: line.outstanding, noCap })]),
  );
  const groupHasError = (group: ProductGroup<BatchReceiveLine>) => group.lines.some((line) => cellErrors.get(line.id) != null);

  // After a failed submit opened the panel(s), move focus to the first wrong input.
  useEffect(() => {
    if (focusInvalid === 0) return;
    formRef.current?.querySelector<HTMLElement>('input[aria-invalid="true"]')?.focus();
  }, [focusInvalid]);

  function setOpen(productId: string, open: boolean) {
    setOpenIds((current) => {
      const next = new Set(current);
      if (open) next.add(productId);
      else next.delete(productId);
      return next;
    });
  }

  function handleSubmit() {
    setError(null);
    const bad = groups.filter(groupHasError);
    if (bad.length > 0) {
      setError("Periksa lagi jumlah yang diterima.");
      setOpenIds((current) => new Set([...current, ...bad.map((group) => group.productId)]));
      setFocusInvalid((count) => count + 1);
      return;
    }
    if (lines.every((line) => !parseBatchQty(good[line.id] ?? "") && !parseBatchQty(defect[line.id] ?? ""))) {
      setError("Isi minimal satu jumlah");
      return;
    }
    startTransition(async () => {
      const result = await receiveBatchAction({
        receivedAt,
        receivedByName: receivedByName || undefined,
        note: note || undefined,
        batchId,
        lines: lines.map((line) => ({
          productionBatchItemId: line.id,
          qtyAccepted: good[line.id] ?? "",
          qtyRejected: defect[line.id] ?? "",
        })),
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success(`Penerimaan ${result.data.receiptNo} berhasil dicatat`);
      if ("storefrontOk" in result.data && !result.data.storefrontOk) toast.error(STOREFRONT_STALE_MESSAGE);
      router.push(`/production/${batchId}`);
    });
  }

  return (
    <form
      ref={formRef}
      onSubmit={(event) => {
        event.preventDefault();
        handleSubmit();
      }}
      className="flex flex-col gap-4"
    >
      <div>
        <Label htmlFor="receipt-date" required>
          Tanggal terima
        </Label>
        <Input id="receipt-date" type="date" value={receivedAt} max={today} onChange={(event) => setReceivedAt(event.target.value)} />
      </div>
      <div>
        <Label htmlFor="receipt-received-by">Diterima oleh</Label>
        <Input
          id="receipt-received-by"
          value={receivedByName}
          onChange={(event) => setReceivedByName(event.target.value)}
          placeholder="Opsional"
          aria-describedby="receipt-received-by-hint"
        />
        <p id="receipt-received-by-hint" className="mt-1 text-sm text-neutral-600">
          Dicatat oleh {receiverName}. Isi hanya jika barang diterima orang lain.
        </p>
      </div>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-sm font-medium text-neutral-900">Jumlah per produk</legend>
        <div className="flex flex-col gap-1 text-sm text-neutral-600">
          <p>
            Isi <strong className="font-medium text-neutral-900">Bagus</strong> untuk yang siap dijual, dan <strong className="font-medium text-neutral-900">Cacat</strong> untuk yang rusak.
            {noCap ? " Boleh lebih atau kurang dari rencana." : ""} Kosongkan atau isi 0 untuk yang belum datang.
          </p>
          <p>Cacat masuk stok cacat, tidak bisa dijual. Nanti bisa ditukar ke penjahit atau dilepas.</p>
        </div>

        {groups.map((group) => {
          const planned = group.lines.reduce((sum, line) => sum + line.planned, 0);
          const received = group.lines.reduce((sum, line) => sum + line.received, 0);
          const sisa = group.lines.reduce((sum, line) => sum + left(line), 0);
          const filled = group.lines.reduce((sum, line) => sum + (parseBatchQty(good[line.id] ?? "") ?? 0) + (parseBatchQty(defect[line.id] ?? "") ?? 0), 0);
          return (
            <ProductPanel
              key={group.productId}
              panelKey={group.productId}
              title={group.productName}
              open={openIds.has(group.productId)}
              onOpenChange={(open) => setOpen(group.productId, open)}
              summary={
                <>
                  Rencana {planned} · Diterima {received} · Sisa {sisa} <span aria-hidden="true">·</span>{" "}
                  <span data-testid="receive-filled" className="font-medium text-neutral-900">
                    Diisi {filled} pcs
                  </span>
                </>
              }
              badge={groupHasError(group) ? <Badge variant="danger">Perlu diperiksa</Badge> : undefined}
            >
              <div className="flex flex-col gap-4">
                {group.colours.map((colour) => {
                  const cells = colour.cells.filter((cell): cell is BatchReceiveLine => cell !== undefined);
                  const rowErrors = cells.filter((cell) => cellErrors.get(cell.id) != null);
                  return (
                    <div key={colour.key} data-testid="receive-colour" className="flex flex-col gap-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <ColourName name={colour.colorName} hex={colour.colorHex} />
                        <Button
                          type="button"
                          variant="secondary"
                          className="min-h-9 px-3 text-sm"
                          aria-label={`Isi sesuai sisa: ${group.productName} · ${colour.colorName}`}
                          onClick={() => setGood((current) => ({ ...current, ...Object.fromEntries(cells.map((cell) => [cell.id, String(left(cell))])) }))}
                        >
                          Isi sesuai sisa
                        </Button>
                      </div>
                      <div className="overflow-x-auto">
                        <div className="grid gap-2" style={sizeColumnsStyle(group.sizes.length)}>
                          {colour.cells.map((cell, index) => {
                            if (!cell) return <div key={group.sizes[index]} aria-hidden="true" />;
                            const cellError = cellErrors.get(cell.id) ?? null;
                            const base = `receive-${cell.id}`;
                            const arriving = (parseBatchQty(good[cell.id] ?? "") ?? 0) + (parseBatchQty(defect[cell.id] ?? "") ?? 0);
                            const info = noCap ? planDifferenceLabel(cell.planned, cell.delivered + arriving) : null;
                            return (
                              <div key={cell.id} data-testid="receive-line" className="flex min-w-0 flex-col gap-1">
                                <span className="sr-only" id={`${base}-name`}>
                                  {variantLabel(cell)}
                                </span>
                                <p className="text-sm font-semibold text-neutral-900" aria-hidden="true">
                                  {sizeLabel(cell.size)}
                                </p>
                                <p id={`${base}-caption`} className="text-xs leading-tight text-neutral-600 tabular-nums">
                                  Rencana {cell.planned} · Sisa {left(cell)}
                                </p>
                                <label htmlFor={base} className="text-xs text-neutral-700">
                                  Bagus
                                </label>
                                <Input
                                  id={base}
                                  inputMode="numeric"
                                  placeholder="0"
                                  className="min-h-10 px-2 text-right text-sm tabular-nums"
                                  aria-label={variantLabel(cell)}
                                  value={good[cell.id] ?? ""}
                                  onChange={(event) => setGood((current) => ({ ...current, [cell.id]: event.target.value }))}
                                  aria-invalid={cellError?.good === true}
                                  aria-describedby={`${base}-caption`}
                                />
                                <label htmlFor={`${base}-defect`} className="text-xs text-neutral-700">
                                  Cacat
                                </label>
                                <Input
                                  id={`${base}-defect`}
                                  inputMode="numeric"
                                  placeholder="0"
                                  className="min-h-10 px-2 text-right text-sm tabular-nums"
                                  aria-label="Ditolak (cacat)"
                                  value={defect[cell.id] ?? ""}
                                  onChange={(event) => setDefect((current) => ({ ...current, [cell.id]: event.target.value }))}
                                  aria-invalid={cellError?.defect === true}
                                  aria-describedby={`${base}-name`}
                                />
                                {info && (
                                  <p data-testid="receive-plan-info" className="text-xs leading-tight text-neutral-700" aria-live="polite">
                                    <span className="sr-only">Setelah penerimaan ini: </span>
                                    {info}
                                    <span className="sr-only">.</span>
                                  </p>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                      {rowErrors.map((cell) => (
                        <p key={cell.id} data-testid="receive-error" className="text-sm text-danger-700" aria-live="polite">
                          {sizeLabel(cell.size)}: {cellErrors.get(cell.id)!.message}
                        </p>
                      ))}
                    </div>
                  );
                })}
              </div>
            </ProductPanel>
          );
        })}
      </fieldset>

      <div>
        <Label htmlFor="receipt-note">Catatan</Label>
        <Textarea id="receipt-note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} />
      </div>
      {error && (
        <p role="alert" className="text-base text-danger-700">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Link href={`/production/${batchId}`}>
          <Button type="button" variant="secondary">
            Batal
          </Button>
        </Link>
        <Button type="submit" loading={pending}>
          Simpan penerimaan
        </Button>
      </div>
    </form>
  );
}

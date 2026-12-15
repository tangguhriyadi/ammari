"use client";

import { useId } from "react";
import { Button, Input, Label, Select, Textarea } from "@ammari/ui";
import { formatRupiah } from "@ammari/ui/lib";
import { ORDER_ITEM_CONDITION_NOTE_MAX } from "@ammari/db/schema";
import type { SellableDefectSkuRow } from "@/lib/defects/queries";
import { DEFECT_AS_IS_NOTICE } from "@/lib/orders/defect-line";

/** One "Stok cacat" line being typed (D31). Text fields, parsed on submit (same idiom as OrderLine). */
export interface DefectLineDraft {
  key: string;
  sku: string;
  qty: string;
  /** Typed by staff, never prefilled from the list price. */
  unitPrice: string;
  conditionNote: string;
}

export function emptyDefectLine(key: string, sku = ""): DefectLineDraft {
  return { key, sku, qty: sku ? "1" : "", unitPrice: "", conditionNote: "" };
}

function sizeLabel(size: string): string {
  return size === "ALLSIZE" ? "All Size" : size;
}

export function defectSkuLabel(row: Pick<SellableDefectSkuRow, "productName" | "colorName" | "size">): string {
  return `${row.productName} · ${row.colorName} · ${sizeLabel(row.size)}`;
}

function parseWhole(value: string): number {
  const parsed = Number.parseInt(value.replace(/\D/g, ""), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** "Stok cacat" lines of a manual order (accounting-decisions.md Keputusan 31): each picks a SKU that has
 * defect pcs on hand, a quantity up to that, a price typed by staff, and a required condition note. The
 * units come from defect stock only; the server re-checks everything. */
export function DefectLinePicker({
  skus,
  lines,
  onChange,
  disabled,
}: {
  skus: SellableDefectSkuRow[];
  lines: DefectLineDraft[];
  onChange: (lines: DefectLineDraft[]) => void;
  disabled?: boolean;
}) {
  const idPrefix = useId();
  const bySku = new Map(skus.map((row) => [row.sku, row]));
  const subtotal = lines.reduce((sum, line) => sum + parseWhole(line.qty) * parseWhole(line.unitPrice), 0);

  function update(key: string, patch: Partial<DefectLineDraft>) {
    onChange(lines.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  return (
    <section aria-labelledby={`${idPrefix}-heading`} className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-4" data-testid="defect-lines">
      <div className="flex flex-col gap-1">
        <h2 id={`${idPrefix}-heading`} className="text-lg font-semibold text-neutral-900">
          Stok cacat
        </h2>
        <p className="text-pretty text-sm text-neutral-600">
          Barang cacat diambil dari stok cacat, bukan stok normal. Harga diisi sendiri dan catatan kondisi wajib. {DEFECT_AS_IS_NOTICE}.
        </p>
      </div>

      {lines.map((line, index) => {
        const row = bySku.get(line.sku);
        const n = index + 1;
        return (
          <fieldset key={line.key} className="flex flex-col gap-3 rounded-md border border-neutral-200 p-3" data-testid="defect-line">
            <legend className="px-1 text-sm font-medium text-neutral-900">Barang cacat {n}</legend>
            <div>
              <Label htmlFor={`${idPrefix}-sku-${line.key}`} required>
                SKU
              </Label>
              <Select id={`${idPrefix}-sku-${line.key}`} value={line.sku} disabled={disabled} onChange={(event) => update(line.key, { sku: event.target.value })}>
                <option value="">Pilih barang cacat</option>
                {skus.map((option) => (
                  <option key={option.sku} value={option.sku}>
                    {defectSkuLabel(option)} (stok cacat {option.qty})
                  </option>
                ))}
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor={`${idPrefix}-qty-${line.key}`} required>
                  Jumlah
                </Label>
                <Input
                  id={`${idPrefix}-qty-${line.key}`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={row?.qty}
                  step={1}
                  value={line.qty}
                  disabled={disabled}
                  onChange={(event) => update(line.key, { qty: event.target.value })}
                />
                {row && <p className="mt-1 text-sm text-neutral-600">Stok cacat: {row.qty} pcs</p>}
              </div>
              <div>
                <Label htmlFor={`${idPrefix}-price-${line.key}`} required>
                  Harga satuan
                </Label>
                <Input
                  id={`${idPrefix}-price-${line.key}`}
                  inputMode="numeric"
                  placeholder="mis. 150.000"
                  value={line.unitPrice}
                  disabled={disabled}
                  onChange={(event) => update(line.key, { unitPrice: event.target.value })}
                />
              </div>
            </div>
            <div>
              <Label htmlFor={`${idPrefix}-note-${line.key}`} required>
                Catatan kondisi
              </Label>
              <Textarea
                id={`${idPrefix}-note-${line.key}`}
                rows={2}
                maxLength={ORDER_ITEM_CONDITION_NOTE_MAX}
                placeholder="mis. jahitan lengan lepas"
                value={line.conditionNote}
                disabled={disabled}
                onChange={(event) => update(line.key, { conditionNote: event.target.value })}
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm tabular-nums text-neutral-600">= {formatRupiah(parseWhole(line.qty) * parseWhole(line.unitPrice))}</p>
              <Button
                type="button"
                variant="secondary"
                disabled={disabled}
                aria-label={`Hapus barang cacat ${n}`}
                onClick={() => onChange(lines.filter((candidate) => candidate.key !== line.key))}
              >
                Hapus
              </Button>
            </div>
          </fieldset>
        );
      })}

      {skus.length === 0 ? (
        <p className="text-sm text-neutral-600">Tidak ada barang jadi di stok cacat.</p>
      ) : (
        <div>
          <Button type="button" variant="secondary" disabled={disabled} onClick={() => onChange([...lines, emptyDefectLine(`${Date.now()}-${lines.length}`)])}>
            Tambah dari stok cacat
          </Button>
        </div>
      )}
      {lines.length > 0 && <p className="text-base font-semibold text-neutral-900">Subtotal barang cacat: {formatRupiah(subtotal)}</p>}
    </section>
  );
}

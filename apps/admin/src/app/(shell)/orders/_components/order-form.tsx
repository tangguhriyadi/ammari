"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Input, Label, Select, Textarea, useToast } from "@ammari/ui";
import { MARKETPLACE_CHANNEL_IDS } from "@ammari/db/schema";
import type { ChannelId } from "@ammari/db/schema";
import { todayInJakarta } from "@/lib/products/jakarta-date";
import type { OrderableVariantRow } from "@/lib/orders/queries";
import type { ChannelOption } from "@/lib/orders/queries";
import type { CustomerOption } from "@/lib/customers/queries";
import { createCustomerAction, createOrderAction, searchCustomersAction } from "../actions";
import { OrderItemPicker, type OrderLine } from "./order-item-picker";
import { STOREFRONT_STALE_MESSAGE } from "@/lib/storefront-stale";
import type { ManualPaymentOptions } from "@/lib/orders/manual-payment-input";
import { emptyManualPaymentDraft, ManualPaymentFields, manualPaymentFromDraft, type ManualPaymentDraft } from "./manual-payment-fields";
import type { SellableDefectSkuRow } from "@/lib/defects/queries";
import { conditionNoteFormProblem } from "@/lib/orders/defect-line";
import { DefectLinePicker, defectSkuLabel, emptyDefectLine, type DefectLineDraft } from "./defect-line-picker";

type CustomerMode = "none" | "existing" | "new";

/** TikTok Shop is connected (Q16): typing a TikTok order by hand is warned about, never blocked.
 * `applying`: orders already arrive on their own; `connected`: they will once applying is turned on. */
export type TikTokEntryNotice = "applying" | "connected" | null;

const TIKTOK_ENTRY_NOTICE: Record<Exclude<TikTokEntryNotice, null>, string> = {
  applying: "Pesanan TikTok masuk otomatis dari TikTok Shop. Buat manual hanya jika pesanan ini tidak muncul.",
  connected:
    "TikTok Shop sudah terhubung. Setelah penerapan pesanan diaktifkan, pesanan TikTok masuk otomatis. Pesanan yang dicatat manual dengan nomor yang sama akan dicocokkan, tidak dibuat dua kali.",
};

export function OrderForm({
  channels,
  variants,
  paymentOptions,
  tiktokNotice = null,
  defectSkus = [],
  initialDefectSku = null,
}: {
  channels: ChannelOption[];
  variants: OrderableVariantRow[];
  paymentOptions: ManualPaymentOptions;
  tiktokNotice?: TikTokEntryNotice;
  /** D31: finished goods with defect pcs on hand ("Stok cacat"). */
  defectSkus?: SellableDefectSkuRow[];
  /** "Jual sebagai barang cacat": start with a defect line for this SKU. */
  initialDefectSku?: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  // A sale of defect stock is a manual order: start on a manual channel when the form opens for one.
  const [channelId, setChannelId] = useState<ChannelId>(
    (initialDefectSku ? channels.find((channel) => !MARKETPLACE_CHANNEL_IDS.includes(channel.id))?.id : undefined) ?? channels[0]?.id ?? "offline",
  );
  const [channelOrderNo, setChannelOrderNo] = useState("");
  const [orderDate, setOrderDate] = useState(todayInJakarta());
  const [status, setStatus] = useState<"awaiting_payment" | "to_ship">("to_ship");

  const [customerMode, setCustomerMode] = useState<CustomerMode>("none");
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<CustomerOption[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerOption | null>(null);
  const [newCustomerName, setNewCustomerName] = useState("");
  const [newCustomerPhone, setNewCustomerPhone] = useState("");
  const [buyerUsername, setBuyerUsername] = useState("");

  const [shippingAddress, setShippingAddress] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<Record<string, OrderLine>>({});
  const [defectLines, setDefectLines] = useState<DefectLineDraft[]>(() => (initialDefectSku ? [emptyDefectLine("initial", initialDefectSku)] : []));
  const [discountAmount, setDiscountAmount] = useState("");
  const [shippingAmount, setShippingAmount] = useState("");

  const [today] = useState(todayInJakarta);
  const [payment, setPayment] = useState<ManualPaymentDraft>(() => emptyManualPaymentDraft(today));

  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const isMarketplace = MARKETPLACE_CHANNEL_IDS.includes(channelId);
  // D-3: a manual order created already paid records how and where the money came in.
  const needsPayment = !isMarketplace && status === "to_ship";

  useEffect(() => {
    // All setState calls happen inside the timeout callback, never synchronously in the effect
    // body itself (react-hooks/set-state-in-effect) — including the "nothing to search" clear.
    const handle = setTimeout(() => {
      if (customerMode !== "existing" || customerQuery.trim().length === 0) {
        setCustomerResults([]);
        return;
      }
      searchCustomersAction(customerQuery).then(setCustomerResults).catch(() => setCustomerResults([]));
    }, 250);
    return () => clearTimeout(handle);
  }, [customerMode, customerQuery]);

  function handleLineChange(sku: string, line: OrderLine) {
    setLines((prev) => ({ ...prev, [sku]: line }));
  }

  function handleSubmit() {
    setError(null);
    const sellableItems = Object.entries(lines)
      .filter(([, line]) => line.qty > 0)
      .map(([sku, line]) => ({ sku, qty: line.qty, unitPrice: line.unitPrice }));
    // D31: "Stok cacat" lines, checked here for a clear message; the server re-checks every rule.
    const defectSkuBySku = new Map(defectSkus.map((row) => [row.sku, row]));
    const seenDefect = new Set<string>();
    for (const [index, line] of defectLines.entries()) {
      const n = index + 1;
      const row = defectSkuBySku.get(line.sku);
      if (!row) return setError(`Pilih SKU untuk barang cacat ${n}.`);
      if (seenDefect.has(line.sku) || sellableItems.some((item) => item.sku === line.sku)) {
        return setError(`${defectSkuLabel(row)} sudah ada di pesanan ini. Satu SKU hanya bisa dari satu sumber stok per pesanan.`);
      }
      seenDefect.add(line.sku);
      const qty = Number(line.qty);
      if (!Number.isInteger(qty) || qty <= 0) return setError(`Jumlah barang cacat ${n} harus bilangan bulat lebih dari 0.`);
      if (qty > row.qty) return setError(`Stok cacat ${defectSkuLabel(row)} tidak cukup (tersisa ${row.qty}).`);
      if (line.unitPrice.trim() === "") return setError(`Harga satuan barang cacat ${n} wajib diisi.`);
      const noteProblem = conditionNoteFormProblem(line.conditionNote);
      if (noteProblem) return setError(`Barang cacat ${n}: ${noteProblem}`);
    }
    if (defectLines.length > 0 && isMarketplace) {
      setError("Barang cacat hanya bisa dijual lewat pesanan manual (WhatsApp, Instagram, offline), tidak lewat Shopee atau TikTok.");
      return;
    }
    const items = [
      ...sellableItems,
      ...defectLines.map((line) => ({ sku: line.sku, qty: Number(line.qty), unitPrice: line.unitPrice, stockSource: "defect" as const, conditionNote: line.conditionNote })),
    ];
    if (items.length === 0) {
      setError("Pilih minimal 1 item untuk dipesan.");
      return;
    }
    if (isMarketplace && !channelOrderNo.trim()) {
      setError("Nomor pesanan marketplace wajib diisi untuk kanal ini.");
      return;
    }
    if (customerMode === "new" && !newCustomerName.trim()) {
      setError("Nama pelanggan baru wajib diisi.");
      return;
    }
    const paymentInput = needsPayment ? manualPaymentFromDraft(payment, todayInJakarta()) : null;
    if (paymentInput && !paymentInput.ok) {
      setError(paymentInput.error);
      return;
    }

    startTransition(async () => {
      let customerId: string | undefined;
      if (customerMode === "existing") {
        customerId = selectedCustomer?.id;
      } else if (customerMode === "new") {
        const customerResult = await createCustomerAction({ name: newCustomerName, phone: newCustomerPhone || undefined });
        if (!customerResult.ok) {
          setError(customerResult.error);
          return;
        }
        customerId = customerResult.data.id;
      }

      const result = await createOrderAction({
        channelId,
        channelOrderNo: channelOrderNo || undefined,
        orderDate,
        customerId,
        buyerUsername: buyerUsername || undefined,
        shippingAddress: shippingAddress || undefined,
        notes: notes || undefined,
        items,
        discountAmount,
        shippingAmount,
        status,
        payment: paymentInput?.ok ? paymentInput.payment : undefined,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success("Pesanan berhasil ditambahkan");
      if (!result.data.storefrontOk) toast.error(STOREFRONT_STALE_MESSAGE);
      router.push("/orders");
    });
  }

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        handleSubmit();
      }}
      className="flex flex-col gap-6"
    >
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="order-channel" required>
              Kanal
            </Label>
            <Select id="order-channel" value={channelId} onChange={(event) => setChannelId(event.target.value as ChannelId)}>
              {channels.map((channel) => (
                <option key={channel.id} value={channel.id}>
                  {channel.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="order-date" required>
              Tanggal pesanan
            </Label>
            <Input id="order-date" type="date" value={orderDate} onChange={(event) => setOrderDate(event.target.value)} />
          </div>
        </div>
        {/* A live region that stays mounted, so picking TikTok announces the warning. */}
        <div role="status">
          {channelId === "tiktok" && tiktokNotice && (
            <p className="rounded-lg border border-warning-200 bg-warning-50 px-4 py-3 text-sm text-warning-700" data-testid="tiktok-entry-notice">
              {TIKTOK_ENTRY_NOTICE[tiktokNotice]}
            </p>
          )}
        </div>
        <div>
          <Label htmlFor="order-channel-no" required={isMarketplace}>
            Nomor pesanan marketplace
          </Label>
          <Input
            id="order-channel-no"
            value={channelOrderNo}
            onChange={(event) => setChannelOrderNo(event.target.value)}
            placeholder={isMarketplace ? "Wajib diisi" : "Opsional"}
          />
        </div>
        <div>
          <Label htmlFor="order-status" required>
            Status awal
          </Label>
          <Select id="order-status" value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
            <option value="to_ship">Siap Kirim (sudah dibayar)</option>
            <option value="awaiting_payment">Menunggu Bayar</option>
          </Select>
        </div>
      </div>

      {needsPayment && (
        <fieldset className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-4">
          <legend className="px-1 text-lg font-semibold text-neutral-900">Pembayaran</legend>
          <p className="text-sm text-neutral-600">Catat cara bayar dan rekening tempat uang pesanan ini masuk.</p>
          <ManualPaymentFields idPrefix="order-payment" value={payment} onChange={setPayment} options={paymentOptions} maxDate={today} disabled={pending} />
        </fieldset>
      )}

      <div className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-4">
        <h2 className="text-lg font-semibold text-neutral-900">Pelanggan</h2>
        <p className="text-sm text-neutral-600">Nama akan dicetak di kartu terima kasih. Pelanggan tetap opsional.</p>
        <Select value={customerMode} onChange={(event) => setCustomerMode(event.target.value as CustomerMode)} aria-label="Jenis pelanggan">
          <option value="none">Tanpa akun pelanggan</option>
          <option value="existing">Pilih pelanggan yang sudah ada</option>
          <option value="new">Pelanggan baru</option>
        </Select>

        {customerMode === "none" && (
          <div>
            <Label htmlFor="buyer-username">Nama/username pembeli</Label>
            <Input id="buyer-username" value={buyerUsername} onChange={(event) => setBuyerUsername(event.target.value)} placeholder="Opsional" />
          </div>
        )}

        {customerMode === "existing" && (
          <div className="flex flex-col gap-2">
            <Label htmlFor="customer-search">Cari nama atau nomor HP</Label>
            <Input
              id="customer-search"
              value={customerQuery}
              onChange={(event) => {
                setCustomerQuery(event.target.value);
                setSelectedCustomer(null);
              }}
            />
            {selectedCustomer ? (
              <p className="text-sm text-neutral-700">
                Dipilih: <span className="font-medium">{selectedCustomer.name}</span>
                {selectedCustomer.phone ? ` (${selectedCustomer.phone})` : ""}
              </p>
            ) : (
              customerResults.length > 0 && (
                <ul className="flex flex-col gap-1 rounded-md border border-neutral-200">
                  {customerResults.map((customer) => (
                    <li key={customer.id}>
                      <button
                        type="button"
                        className="w-full px-3 py-2 text-left text-base hover:bg-neutral-100"
                        onClick={() => {
                          setSelectedCustomer(customer);
                          setCustomerQuery(customer.name);
                          setCustomerResults([]);
                        }}
                      >
                        {customer.name}
                        {customer.phone ? <span className="ml-2 text-sm text-neutral-600">{customer.phone}</span> : null}
                      </button>
                    </li>
                  ))}
                </ul>
              )
            )}
          </div>
        )}

        {customerMode === "new" && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="new-customer-name" required>
                Nama
              </Label>
              <Input id="new-customer-name" value={newCustomerName} onChange={(event) => setNewCustomerName(event.target.value)} />
            </div>
            <div>
              <Label htmlFor="new-customer-phone">No. HP</Label>
              <Input
                id="new-customer-phone"
                value={newCustomerPhone}
                onChange={(event) => setNewCustomerPhone(event.target.value)}
                placeholder="+62..."
              />
            </div>
          </div>
        )}
      </div>

      <OrderItemPicker variants={variants} lines={lines} onLineChange={handleLineChange} />

      {isMarketplace ? (
        defectLines.length > 0 && (
          <p role="alert" className="rounded-lg border border-warning-200 bg-warning-50 px-4 py-3 text-sm text-warning-700">
            Barang cacat hanya bisa dijual lewat pesanan manual. Pilih kanal WhatsApp, Instagram, atau offline.
          </p>
        )
      ) : (
        <DefectLinePicker skus={defectSkus} lines={defectLines} onChange={setDefectLines} disabled={pending} />
      )}

      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="order-discount">Diskon penjual</Label>
          <Input id="order-discount" inputMode="numeric" value={discountAmount} onChange={(event) => setDiscountAmount(event.target.value)} placeholder="0" />
        </div>
        <div>
          <Label htmlFor="order-shipping">Ongkos kirim (ditanggung pembeli)</Label>
          <Input id="order-shipping" inputMode="numeric" value={shippingAmount} onChange={(event) => setShippingAmount(event.target.value)} placeholder="0" />
        </div>
      </div>

      <div>
        <Label htmlFor="order-shipping-address">Alamat pengiriman</Label>
        <Textarea id="order-shipping-address" value={shippingAddress} onChange={(event) => setShippingAddress(event.target.value)} rows={2} />
      </div>

      <div>
        <Label htmlFor="order-notes">Catatan</Label>
        <Textarea id="order-notes" value={notes} onChange={(event) => setNotes(event.target.value)} rows={2} />
      </div>

      {error && (
        <p role="alert" className="text-base text-danger-700">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Link href="/orders">
          <Button type="button" variant="secondary">
            Batal
          </Button>
        </Link>
        <Button type="submit" loading={pending}>
          Simpan pesanan
        </Button>
      </div>
    </form>
  );
}

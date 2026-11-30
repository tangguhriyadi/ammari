"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { Button, Card, Checkbox, Input, Label, Select, Textarea, useToast } from "@ammari/ui";
import { formatRupiah } from "@ammari/ui/lib";
import { parseRupiah } from "@/lib/products/money";
import { PRIVATE_UPLOAD_ACCEPT } from "@/lib/supplier-payments/messages";
import { postOpeningBalanceAction } from "../actions";

// "Setoran modal barang 1 Oktober 2026" (docs/plans/books-from-october.md §5, Q-3, S6). Step 1: what the
// ledgers held at the end of 30 Sep 2026 at recorded cost, each checked by the owner (the amount may be
// corrected). Step 2: typed lines with a description (tools, Kas, Saldo Biteship and marketplace
// balances), debit only. The total is credited to Modal pemilik, shown live, with a required note.
// The server recomputes the proposal and refuses if it changed since this page was opened.
// One attachment is required (S7, books-from-october.md §5 step 4); the server refuses a post without it.
// More files, and the first one's description, are managed on the journal's page
// (/accounting/journal/[id], books-from-october.md S9).

export interface ContributionItemView {
  key: string;
  accountCode: string;
  accountName: string;
  label: string;
  basis: string;
  amount: number;
  count: number;
  legacyCount: number;
  links: { label: string; href: string }[];
}

export interface NotIncludedView {
  key: string;
  accountCode: string;
  accountName: string;
  label: string;
  basis: string;
  amount: number;
}

interface TypedLine {
  id: number;
  accountCode: string;
  debit: string;
  memo: string;
}

const MAX_TYPED_LINES = 30;
/** The field-error keys this form renders next to a field. */
const RENDERED_FIELD = /^(proposals(\..+)?|lines(\.\d+\.(accountCode|debit|memo))?|note|attachment)$/;
const amountOf = (raw: string) => (raw.trim() === "" ? 0 : (parseRupiah(raw) ?? 0));
const blankLine = (id: number): TypedLine => ({ id, accountCode: "", debit: "", memo: "" });

export function OpeningBalanceForm({
  items,
  notIncluded,
  typedAccounts,
  capitalAccountLabel,
  canPost,
  blockedReason,
}: {
  items: ContributionItemView[];
  notIncluded: NotIncludedView[];
  typedAccounts: { code: string; name: string }[];
  capitalAccountLabel: string;
  canPost: boolean;
  blockedReason: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const formId = useId();
  const [answers, setAnswers] = useState(() => Object.fromEntries(items.map((item) => [item.key, { confirmed: false, amount: String(item.amount) }])));
  // Deterministic ids so the server render and hydration agree; keys only.
  const nextId = useRef(1);
  const [lines, setLines] = useState<TypedLine[]>(() => [blankLine(0)]);
  const [note, setNote] = useState("");
  const [attachment, setAttachment] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, startTransition] = useTransition();
  const [done, setDone] = useState(false);

  const total = items.reduce((sum, item) => sum + amountOf(answers[item.key]?.amount ?? ""), 0) + lines.reduce((sum, line) => sum + amountOf(line.debit), 0);
  const allConfirmed = items.every((item) => answers[item.key]?.confirmed);
  // Read-only while nothing can be posted (no permission, too early, already posted) or saving.
  const locked = saving || !canPost;

  function updateLine(id: number, patch: Partial<TypedLine>) {
    setLines((previous) => previous.map((line) => (line.id === id ? { ...line, ...patch } : line)));
  }

  function handleSubmit() {
    if (saving || done || !canPost) return;
    setError(null);
    setFieldErrors({});
    const formData = new FormData();
    formData.set("proposals", JSON.stringify(items.map((item) => ({ key: item.key, confirmed: answers[item.key]?.confirmed ?? false, amount: answers[item.key]?.amount ?? "", proposedAmount: item.amount }))));
    formData.set("lines", JSON.stringify(lines.map(({ accountCode, debit, memo }) => ({ accountCode, debit, credit: "", memo }))));
    formData.set("note", note);
    if (attachment) formData.set("attachment", attachment);
    startTransition(async () => {
      const result = await postOpeningBalanceAction(formData);
      if (!result.ok) {
        const fields = result.fieldErrors ?? {};
        // A field error is shown at its field; the form-level line whenever no field shows it.
        const shown = Object.keys(fields).some((key) => RENDERED_FIELD.test(key));
        setError(shown ? null : result.error);
        setFieldErrors(fields);
        return;
      }
      setDone(true);
      toast.success(`Setoran modal barang dibukukan: ${result.data.entryNo}`);
      router.push("/accounting/journal?from=2026-10-01&to=2026-10-31&kind=opening");
    });
  }

  return (
    <form
      className="flex flex-col gap-6"
      aria-label="Setoran modal barang"
      onSubmit={(event) => {
        event.preventDefault();
        handleSubmit();
      }}
    >
      <h2 className="text-lg font-semibold text-neutral-900">Setoran modal barang 1 Oktober 2026</h2>
      <p className="-mt-4 text-base text-neutral-600">
        Barang, alat dan saldo yang sudah ada sebelum 1 Oktober 2026 dibukukan pada 1 Oktober sebagai setoran modal pemilik, sebesar harga perolehan yang tercatat.
      </p>

      <section className="flex flex-col gap-3" aria-labelledby={`${formId}-items`}>
        <h3 id={`${formId}-items`} className="text-base font-semibold text-neutral-900">
          1. Barang sebelum 1 Oktober dari data aplikasi
        </h3>
        {items.length === 0 ? (
          <p className="text-base text-neutral-600" data-testid="contribution-empty">
            Tidak ada barang sebelum 1 Oktober 2026 yang tercatat di aplikasi. Bila ada alat atau saldo lain, isi di langkah 2; bila tidak ada apa pun, tidak perlu membukukan.
          </p>
        ) : (
          <p className="text-base text-neutral-600">Periksa setiap baris, betulkan nilainya bila perlu, lalu centang.</p>
        )}
        <ul className="flex flex-col gap-3">
          {items.map((item) => {
            const answer = answers[item.key] ?? { confirmed: false, amount: "" };
            const fieldError = fieldErrors[`proposals.${item.key}`];
            return (
              <li key={item.key} data-testid="contribution-item">
                <Card className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_14rem_auto] md:items-center">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-neutral-900">
                      <span className="tabular-nums text-neutral-600">{item.accountCode}</span> {item.accountName}
                    </span>
                    <span className="text-sm text-neutral-600">{item.basis}</span>
                    <span className="text-sm text-neutral-600">Usulan: {formatRupiah(item.amount)}</span>
                    {item.links.length > 0 && (
                      <span className="flex flex-wrap gap-x-3 text-sm">
                        {item.links.map((link) => (
                          <Link key={link.href} href={link.href} className="font-medium text-brand hover:underline">
                            {link.label}
                          </Link>
                        ))}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`${formId}-item-${item.key}`}>
                      Nilai (Rp)<span className="sr-only">: {item.label}</span>
                    </Label>
                    <Input
                      id={`${formId}-item-${item.key}`}
                      inputMode="numeric"
                      value={answer.amount}
                      onChange={(event) => {
                        const amount = event.target.value;
                        setAnswers((previous) => ({ ...previous, [item.key]: { confirmed: previous[item.key]?.confirmed ?? false, amount } }));
                      }}
                      error={fieldError}
                      disabled={locked}
                    />
                  </div>
                  <Checkbox
                    label={
                      <>
                        Sudah dicek<span className="sr-only">: {item.label}</span>
                      </>
                    }
                    checked={answer.confirmed}
                    onChange={(event) => {
                      const confirmed = event.target.checked;
                      setAnswers((previous) => ({ ...previous, [item.key]: { amount: previous[item.key]?.amount ?? "", confirmed } }));
                    }}
                    disabled={locked}
                  />
                </Card>
              </li>
            );
          })}
        </ul>
        {fieldErrors.proposals && (
          <p role="alert" className="text-sm text-danger-700">
            {fieldErrors.proposals}
          </p>
        )}
        {notIncluded.length > 0 && (
          <div className="flex flex-col gap-1 rounded-md border border-warning-700/30 bg-warning-50 p-3 text-sm text-warning-700" data-testid="contribution-not-included">
            <span className="font-medium">Tidak termasuk setoran modal (kewajiban sebelum 1 Oktober):</span>
            {notIncluded.map((item) => (
              <span key={item.key}>
                {item.accountCode} {item.label}: {formatRupiah(Math.abs(item.amount))}. {item.basis}.
              </span>
            ))}
            <span>Setoran modal hanya berisi barang dan saldo. Minta akuntan memeriksa kewajiban ini dan mencatatnya dengan jurnal manual bila memang ada.</span>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3" aria-labelledby={`${formId}-typed`}>
        <h3 id={`${formId}-typed`} className="text-base font-semibold text-neutral-900">
          2. Alat dan saldo lain per 30 September 2026
        </h3>
        <p className="text-base text-neutral-600">
          Alat dan peralatan yang dibeli sebelum 1 Oktober, uang tunai, saldo Biteship dan saldo marketplace. Beri keterangan setiap baris. Alat di atas batas aset tetap daftarkan juga di Aset tetap dengan tanggal perolehan 1 Oktober 2026 tanpa sumber dana. Rekening bank tidak diisi di sini.
        </p>
        <ol className="flex flex-col gap-3">
          {lines.map((line, index) => (
            <li key={line.id} data-testid="contribution-typed-line" className="grid grid-cols-1 gap-3 rounded-lg border border-neutral-200 p-3 md:grid-cols-[minmax(0,2fr)_10rem_minmax(0,2fr)_auto] md:items-start">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${formId}-typed-account-${index}`}>Akun baris {index + 1}</Label>
                <Select id={`${formId}-typed-account-${index}`} value={line.accountCode} onChange={(event) => updateLine(line.id, { accountCode: event.target.value })} error={fieldErrors[`lines.${index}.accountCode`]} disabled={locked}>
                  <option value="">Pilih akun</option>
                  {typedAccounts.map((account) => (
                    <option key={account.code} value={account.code}>
                      {account.code} {account.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${formId}-typed-debit-${index}`}>Nilai baris {index + 1} (Rp)</Label>
                <Input id={`${formId}-typed-debit-${index}`} inputMode="numeric" value={line.debit} onChange={(event) => updateLine(line.id, { debit: event.target.value })} error={fieldErrors[`lines.${index}.debit`]} disabled={locked} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${formId}-typed-memo-${index}`}>Keterangan baris {index + 1}</Label>
                <Input id={`${formId}-typed-memo-${index}`} value={line.memo} onChange={(event) => updateLine(line.id, { memo: event.target.value })} maxLength={200} error={fieldErrors[`lines.${index}.memo`]} disabled={locked} />
              </div>
              <div className="md:pt-7">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setLines((previous) => previous.filter((item) => item.id !== line.id));
                    setFieldErrors({});
                  }}
                  disabled={locked || lines.length <= 1}
                >
                  Hapus<span className="sr-only"> baris {index + 1}</span>
                </Button>
              </div>
            </li>
          ))}
        </ol>
        <div>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              const id = nextId.current++;
              setLines((previous) => [...previous, blankLine(id)]);
              setFieldErrors({});
            }}
            disabled={locked || lines.length >= MAX_TYPED_LINES}
          >
            Tambah baris
          </Button>
        </div>
        {fieldErrors.lines && (
          <p role="alert" className="text-sm text-danger-700">
            {fieldErrors.lines}
          </p>
        )}
      </section>

      <section className="flex flex-col gap-2" aria-label="Ringkasan setoran modal barang">
        <p className="text-base tabular-nums text-neutral-900" data-testid="contribution-summary">
          Total setoran: {formatRupiah(total)}, dikreditkan ke {capitalAccountLabel}
        </p>
      </section>

      <div className="flex max-w-xl flex-col gap-1.5">
        <Label htmlFor={`${formId}-note`}>Catatan (wajib)</Label>
        <Textarea
          id={`${formId}-note`}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={500}
          rows={3}
          placeholder="Dasar nilainya, misalnya hasil hitung stok 30 September oleh pemilik"
          error={fieldErrors.note}
          disabled={locked}
        />
      </div>

      <div className="flex max-w-xl flex-col gap-1.5">
        <Label htmlFor={`${formId}-attachment`}>Lampiran (wajib: foto hitung stok, nota, daftar pemilik)</Label>
        <input
          id={`${formId}-attachment`}
          type="file"
          accept={PRIVATE_UPLOAD_ACCEPT}
          onChange={(event) => setAttachment(event.target.files?.[0] ?? null)}
          disabled={locked}
          className="text-base text-neutral-700 file:mr-3 file:rounded-md file:border file:border-neutral-300 file:bg-white file:px-3 file:py-2 file:text-base"
        />
        {fieldErrors.attachment && (
          <p role="alert" className="text-sm text-danger-700">
            {fieldErrors.attachment}
          </p>
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm text-danger-700">
          {error}
        </p>
      )}
      {blockedReason && <p className="text-base text-neutral-700">{blockedReason}</p>}
      {!blockedReason && !allConfirmed && <p className="text-base text-neutral-700">Centang semua baris di langkah 1 setelah diperiksa, baru setoran modal barang bisa dibukukan.</p>}
      {!blockedReason && allConfirmed && total === 0 && <p className="text-base text-neutral-700">Total setoran masih Rp 0. Isi nilai barang atau saldo dulu. Bila barang di langkah 1 ternyata tidak ada, betulkan catatan asalnya (misalnya batalkan pembelian lama yang salah) supaya usulannya hilang.</p>}
      <div>
        <Button type="submit" loading={saving} disabled={!canPost || !allConfirmed || total === 0}>
          Bukukan setoran modal barang
        </Button>
      </div>
    </form>
  );
}

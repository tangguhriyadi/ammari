"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Dialog, Input, Label, Select, Textarea, useToast } from "@ammari/ui";
import { formatNumber } from "@ammari/ui/lib";
import type { BusinessExpenseCategory, BusinessExpenseMethod, PaidFromSource } from "@ammari/db/schema";
import {
  amountAfterItemChange,
  expenseCategoriesInGroup,
  expenseItemRequirement,
  expenseItemSelectionError,
  expenseItemsOfCategory,
  findExpenseCategory,
  type ExpenseCategoryInfo,
  type ExpenseItemInfo,
} from "@/lib/expense-categories/catalog";
import { expenseChannelRule } from "@/lib/expenses/figures";
import { expenseMenuPath } from "@/lib/expenses/search-params";
import {
  EXPENSE_CATEGORY_GROUPS,
  EXPENSE_METHOD_LABELS,
  MARKETING_CHANNEL_LABELS,
  MARKETING_CHANNEL_OPTIONS,
  expenseCategoryHint,
  type ExpenseCategoryGroup,
} from "@/lib/expenses/labels";
import { paidFromApplies, paidFromProblem } from "@/lib/paid-from/rules";
import { PaidFromField, selectablePaidFrom } from "@/components/paid-from/paid-from-field";
import { todayInJakarta } from "@/lib/products/jakarta-date";
import { parseRupiah } from "@/lib/products/money";
import { attachmentDraftProblems, type AttachmentDraftProblems } from "@/lib/attachments/form-rules";
import { ATTACHMENT_FILE_HINT } from "@/components/attachments/add-attachment-button";
import { AttachmentDraftList, updateDraft, type AttachmentDraft } from "@/components/attachments/attachment-draft-list";
import { addExpenseAttachmentAction, findExpenseProofDuplicatesAction, recordBusinessExpenseAction } from "./actions";

// "Catat biaya" (docs/plans/growth.md §6): date (default today), category, amount, method, the
// channel for an ad or endorse (fixed for Iklan Shopee/TikTok), an optional campaign, a note
// (required for Lainnya) and 1-10 attachments, each with a REQUIRED description. The server re-checks every rule; this form only
// gives early feedback. The categories are the catalog's ACTIVE ones (expense_categories), passed
// in by the server page with their ACTIVE items; the client never queries.
//
// Items (docs/plans/expense-master-data.md §3.5, session S4): after the category, "Item biaya"
// lists that category's active items. It is required when there are any and hidden when there are
// none (owner answer D1: no free-text item; details go in Catatan). An item's default amount fills
// Jumlah unless the user typed their own (amountAfterItemChange, D4).
//
// Menu split (expense-master-data.md §3.8, session S5): mounted on "Iklan" as "Catat iklan"
// (scope "marketing": ad and endorse categories, under an "Iklan" heading, D2/D7) and on "Biaya"
// as "Catat biaya" (scope "operational"). The scope is posted with the form and the server
// re-checks the category's kind against it.
//
// Attachments (books-from-october.md §6.1, §7.2, session S8): one 10 MB file fits in a request, so
// the form saves the record with attachment #1, then sends each further file on its own, one at a
// time. A file that fails stays here with its error and "Coba lagi"; the record already exists with
// the files saved so far.

const NOTE_MAX = 500;
const CAMPAIGN_MAX = 120;
const FIELDS = ["expenseDate", "category", "itemId", "amount", "method", "paidFrom", "channelId", "campaign", "note"] as const;
/** The upload's outcome is unknown: the server may have saved the file before the connection dropped. */
const UPLOAD_UNKNOWN = "Koneksi terputus, file ini mungkin sudah tersimpan. Buka biayanya (tab baru) dan periksa dulu sebelum menekan Coba lagi.";

interface SavedExpense {
  id: string;
  expenseNo: string;
}
const METHODS = Object.keys(EXPENSE_METHOD_LABELS) as BusinessExpenseMethod[];

type FieldErrors = Partial<Record<(typeof FIELDS)[number], string>>;

export type RecordExpenseCategoryOption = Pick<ExpenseCategoryInfo, "code" | "name" | "kind" | "fixedChannelId">;
export type RecordExpenseItemOption = Pick<ExpenseItemInfo, "id" | "categoryCode" | "name" | "note" | "defaultAmount">;

const SCOPE_TEXT: Record<ExpenseCategoryGroup, { title: string; description: string; confirm: string }> = {
  marketing: { title: "Catat iklan", description: "Biaya iklan atau endorse yang sudah dibayar, dengan bukti.", confirm: "Simpan iklan" },
  operational: { title: "Catat biaya", description: "Biaya operasional yang sudah dibayar, dengan bukti.", confirm: "Simpan biaya" },
};

export function RecordExpenseButton({
  scope,
  categories: allCategories,
  items,
}: {
  scope: ExpenseCategoryGroup;
  categories: readonly RecordExpenseCategoryOption[];
  items: readonly RecordExpenseItemOption[];
}) {
  // The page passes this menu's categories already; filtered again so a wrong prop can never
  // offer a category the server would refuse.
  const categories = expenseCategoriesInGroup(allCategories, scope);
  const text = SCOPE_TEXT[scope];
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [expenseDate, setExpenseDate] = useState("");
  const [category, setCategory] = useState<BusinessExpenseCategory | "">("");
  const [itemId, setItemId] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<BusinessExpenseMethod>("transfer");
  // No preselection: staff always choose (books-from-october.md §0 A6).
  const [paidFrom, setPaidFrom] = useState<PaidFromSource | null>(null);
  const [channelId, setChannelId] = useState("");
  const [campaign, setCampaign] = useState("");
  const [note, setNote] = useState("");
  const [drafts, setDrafts] = useState<AttachmentDraft[]>([]);
  const [draftProblems, setDraftProblems] = useState<AttachmentDraftProblems | null>(null);
  const [processing, setProcessing] = useState(false);
  const [pending, setPending] = useState(false);
  /** Set once the record exists: the form is replaced by the remaining files' progress. */
  const [saved, setSaved] = useState<SavedExpense | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  // Refs, because both are read by events that can fire before the next render: a second tap while
  // saving, and the dialog's own close event after finish() has already run.
  const sending = useRef(false);
  const savedRef = useRef<SavedExpense | null>(null);

  const selected = category === "" ? undefined : findExpenseCategory(categories, category);
  const rule = selected ? expenseChannelRule(selected) : null;
  const hint = category === "" ? undefined : expenseCategoryHint(category);
  const categoryItems = category === "" ? [] : expenseItemsOfCategory(items, category);
  const itemRequirement = expenseItemRequirement(categoryItems.length);
  const selectedItem = categoryItems.find((item) => item.id === itemId);

  function reset() {
    setExpenseDate(todayInJakarta());
    setCategory("");
    setItemId("");
    setAmount("");
    setMethod("transfer");
    setPaidFrom(null);
    setChannelId("");
    setCampaign("");
    setNote("");
    setDrafts([]);
    setDraftProblems(null);
    setSaved(null);
    savedRef.current = null;
    setError(null);
    setFieldErrors({});
  }

  /** The item select (and a default it filled in) belongs to one category. */
  function changeItem(nextId: string, nextCategory: string) {
    const nextItem = nextId === "" ? undefined : expenseItemsOfCategory(items, nextCategory).find((item) => item.id === nextId);
    setItemId(nextItem?.id ?? "");
    // Computed from the rendered value (one event per render), so the amount error is cleared only
    // when Jumlah actually changes.
    const nextAmount = amountAfterItemChange(amount, selectedItem?.defaultAmount ?? null, nextItem?.defaultAmount ?? null, formatNumber);
    setAmount(nextAmount);
    setFieldErrors((current) => ({ ...current, itemId: undefined, ...(nextAmount !== amount ? { amount: undefined } : {}) }));
  }

  function handleCategory(next: BusinessExpenseCategory | "") {
    setCategory(next);
    changeItem("", next);
    const nextCategory = next === "" ? undefined : findExpenseCategory(categories, next);
    const nextRule = nextCategory ? expenseChannelRule(nextCategory) : null;
    // A fixed ad shows its own channel; an operating cost has none and no campaign.
    setChannelId(nextRule?.kind === "fixed" ? nextRule.channelId : "");
    if (nextRule?.kind === "none" || nextRule === null) setCampaign("");
    // Marketplace ads (the fixed-channel ones: Iklan Shopee/TikTok) are usually paid from the seller
    // balance; leaving them restores the default unless the user picked a method themselves.
    const marketplaceAd = nextRule?.kind === "fixed";
    setMethod((current) => (marketplaceAd && current === "transfer" ? "platform_balance" : !marketplaceAd && current === "platform_balance" ? "transfer" : current));
    setFieldErrors((current) => ({ ...current, category: undefined, channelId: undefined, campaign: undefined, note: undefined }));
  }

  /** Closes a dialog whose record is saved: whatever did not upload can be added from its page. */
  function finish() {
    const record = savedRef.current;
    if (!record) return;
    savedRef.current = null;
    setOpen(false);
    toast.success(`Biaya ${record.expenseNo} dicatat.`);
    router.refresh();
  }

  /** One further file on the saved record. True when it is stored. */
  async function uploadOne(record: SavedExpense, draft: AttachmentDraft): Promise<boolean> {
    setDrafts((current) => updateDraft(current, draft.key, { state: "uploading", error: null }));
    const formData = new FormData();
    formData.set("expenseId", record.id);
    formData.set("description", draft.description);
    formData.set("file", draft.file, draft.file.name);
    let failure: string;
    try {
      const result = await addExpenseAttachmentAction(formData);
      if (result.ok) {
        setDrafts((current) => updateDraft(current, draft.key, { state: "saved" }));
        return true;
      }
      failure = result.error;
    } catch {
      // A network drop or a body over the server's limit never reaches runAction.
      failure = UPLOAD_UNKNOWN;
    }
    setDrafts((current) => updateDraft(current, draft.key, { state: "failed", error: failure }));
    return false;
  }

  async function retry(key: string) {
    const record = savedRef.current;
    const draft = drafts.find((candidate) => candidate.key === key);
    if (!record || !draft || sending.current) return;
    const problem = attachmentDraftProblems([draft]);
    if (problem) {
      setDraftProblems(problem);
      return;
    }
    sending.current = true;
    setPending(true);
    const stored = await uploadOne(record, draft);
    sending.current = false;
    setPending(false);
    if (stored && drafts.every((other) => other.key === key || other.state === "saved")) finish();
  }

  /** The record with its attachment #1. Null when it was not saved (the form shows why). */
  async function saveRecord(formData: FormData, first: AttachmentDraft): Promise<SavedExpense | null> {
    formData.set("description", first.description);
    formData.set("proof", first.file, first.file.name);
    setDrafts((current) => updateDraft(current, first.key, { state: "uploading", error: null }));
    /** The row goes back to editable, with the file's own refusal if that is what failed. */
    const reopen = (fileError: string | null = null) => setDrafts((current) => updateDraft(current, first.key, { state: "ready", error: fileError }));
    try {
      const result = await recordBusinessExpenseAction(formData);
      if (result.ok) return { id: result.data.expenseId, expenseNo: result.data.expenseNo };
      const errors = result.fieldErrors;
      reopen(errors?.proof ?? null);
      // A field's own error shows under that field; anything else under the form.
      const shown: readonly string[] = FIELDS;
      // An item error while the item field is hidden means the category gained items after this
      // page loaded: say so under the form, where it is visible.
      if (errors?.itemId && itemRequirement === "hidden") setError("Kategori ini sekarang punya daftar item. Muat ulang halaman, lalu pilih item biaya.");
      else if (errors?.description) setDraftProblems({ list: null, descriptions: { [first.key]: errors.description } });
      else if (!errors?.proof && errors && Object.keys(errors).every((key) => shown.includes(key))) setFieldErrors(errors as FieldErrors);
      else if (!errors?.proof) setError(result.error);
    } catch {
      reopen();
      // The server may have saved it before the connection dropped.
      setError("Gagal mengunggah bukti. Periksa koneksi, pastikan biaya ini belum ada di daftar, lalu coba lagi.");
    }
    return null;
  }

  async function save(formData: FormData, files: AttachmentDraft[]) {
    const [first, ...rest] = files;
    if (!first) return;
    sending.current = true;
    setPending(true);
    try {
      const record = await saveRecord(formData, first);
      if (!record) return;
      savedRef.current = record;
      setSaved(record);
      setDrafts((current) => updateDraft(current, first.key, { state: "saved" }));
      let allStored = true;
      for (const draft of rest) allStored = (await uploadOne(record, draft)) && allStored;
      if (allStored) finish();
      // A toast too: it still shows if the page was left during the uploads (the browser's Back).
      else toast.error(`Biaya ${record.expenseNo}: ada lampiran yang belum tersimpan.`);
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  function handleConfirm() {
    if (processing || sending.current) return;
    setError(null);
    const early: FieldErrors = {};
    if (category === "") early.category = "Pilih kategori.";
    const itemError = category === "" ? null : expenseItemSelectionError(categoryItems.length, itemId === "" ? null : itemId);
    if (itemError) early.itemId = itemError;
    if (expenseDate === "") early.expenseDate = "Tanggal bayar tidak valid.";
    const parsedAmount = parseRupiah(amount);
    if (parsedAmount === null || parsedAmount <= 0) early.amount = "Jumlah harus bilangan bulat lebih dari 0, maksimal Rp1.000.000.000.";
    if (expenseDate > todayInJakarta()) early.expenseDate = "Tanggal bayar tidak boleh di masa depan.";
    if (category === "other" && note.trim() === "") early.note = "Untuk kategori Lainnya, tulis di catatan biaya apa ini.";
    const chosenPaidFrom = paidFromApplies(method) ? selectablePaidFrom(paidFrom, expenseDate) : null;
    const paidFromError = paidFromProblem(chosenPaidFrom, expenseDate, method);
    if (paidFromError) early.paidFrom = paidFromError;
    const problems = attachmentDraftProblems(drafts);
    setDraftProblems(problems);
    setFieldErrors(early);
    if (Object.keys(early).length > 0 || problems) return;
    const formData = new FormData();
    formData.set("scope", scope);
    formData.set("expenseDate", expenseDate);
    formData.set("category", category);
    formData.set("itemId", itemId);
    formData.set("amount", amount);
    formData.set("method", method);
    formData.set("paidFrom", chosenPaidFrom ?? "");
    formData.set("channelId", channelId);
    formData.set("campaign", campaign);
    formData.set("note", note);
    void save(formData, drafts);
  }

  const busy = pending || processing;

  return (
    <>
      <Button
        type="button"
        onClick={() => {
          reset();
          setOpen(true);
        }}
      >
        {text.title}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (busy) return;
          if (!next && savedRef.current) finish();
          else setOpen(next);
        }}
        title={text.title}
        description={text.description}
        confirmLabel={text.confirm}
        cancelLabel={saved ? "Tutup" : "Batal"}
        // Once the record exists there is nothing left to confirm: only the files' own retries.
        onConfirm={saved ? undefined : handleConfirm}
        // `busy`, not just `pending`: the dialog must not be dismissed while a photo is being prepared.
        loading={busy}
      >
        <div className="flex flex-col gap-4">
          {saved && (
            <div className="flex flex-col gap-1" data-testid="expense-saved">
              <p role="status" className="text-base text-neutral-900">
                {pending
                  ? `Biaya ${saved.expenseNo} sudah disimpan. Mengunggah lampiran lainnya, jangan tutup halaman ini.`
                  : drafts.every((draft) => draft.state === "saved")
                    ? `Biaya ${saved.expenseNo} sudah disimpan. Tekan Tutup.`
                    : `Biaya ${saved.expenseNo} sudah disimpan, tetapi ada lampiran yang belum tersimpan. Tekan Coba lagi, atau tambahkan nanti dari halaman biaya ini. Jangan catat biayanya lagi.`}
              </p>
              {/* Not while uploading (leaving would drop the remaining files), and in a new tab, so
                  the failed ones stay here. */}
              {!pending && (
                <Link
                  href={`${expenseMenuPath(scope)}/${saved.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center text-base font-medium text-brand hover:underline"
                >
                  Buka {saved.expenseNo} (tab baru)
                </Link>
              )}
            </div>
          )}
          {!saved && (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="expense-date" required>
                  Tanggal bayar
                </Label>
                <Input
                  id="expense-date"
                  type="date"
                  value={expenseDate}
                  max={todayInJakarta()}
                  onChange={(event) => {
                    setExpenseDate(event.target.value);
                    setFieldErrors((current) => ({ ...current, paidFrom: undefined }));
                  }}
                  error={fieldErrors.expenseDate}
                  disabled={pending}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="expense-category" required>
                  Kategori
                </Label>
                <Select
                  id="expense-category"
                  value={category}
                  onChange={(event) => handleCategory(event.target.value as BusinessExpenseCategory | "")}
                  error={fieldErrors.category}
                  disabled={pending}
                  aria-describedby={hint ? "expense-category-hint" : undefined}
                >
                  <option value="">Pilih kategori</option>
                  {EXPENSE_CATEGORY_GROUPS.filter((group) => group.key === scope).map((group) => {
                    const inGroup = expenseCategoriesInGroup(categories, group.key);
                    if (inGroup.length === 0) return null;
                    return (
                      <optgroup key={group.key} label={group.label}>
                        {inGroup.map((option) => (
                          <option key={option.code} value={option.code}>
                            {option.name}
                          </option>
                        ))}
                      </optgroup>
                    );
                  })}
                </Select>
                {hint && (
                  <p id="expense-category-hint" className="text-sm text-neutral-600">
                    {hint}
                  </p>
                )}
              </div>
              {itemRequirement === "required" && (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="expense-item" required>
                    Item biaya
                  </Label>
                  <Select
                    id="expense-item"
                    value={itemId}
                    onChange={(event) => changeItem(event.target.value, category)}
                    error={fieldErrors.itemId}
                    disabled={pending}
                    aria-describedby={selectedItem?.note ? "expense-item-hint" : undefined}
                  >
                    <option value="">Pilih item</option>
                    {categoryItems.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </Select>
                  {selectedItem?.note && (
                    <p id="expense-item-hint" className="text-sm text-neutral-600">
                      {selectedItem.note}
                    </p>
                  )}
                  {/* A new tab, so the half-filled form (and the chosen proof) is not lost. The list
                      here refreshes after the dialog closes and the page reloads. */}
                  <p className="text-sm text-neutral-600">
                    Item tidak ada di daftar? Tambahkan di{" "}
                    <Link
                      href={`/expense-categories/${encodeURIComponent(category)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-brand hover:underline"
                    >
                      Data Master Kategori Biaya (tab baru)
                    </Link>
                    , lalu muat ulang halaman ini.
                  </p>
                </div>
              )}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="expense-amount" required>
                  Jumlah
                </Label>
                <Input
                  id="expense-amount"
                  inputMode="numeric"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  placeholder="0"
                  error={fieldErrors.amount}
                  disabled={pending}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="expense-method" required>
                  Metode
                </Label>
                <Select
                  id="expense-method"
                  value={method}
                  onChange={(event) => setMethod(event.target.value as BusinessExpenseMethod)}
                  error={fieldErrors.method}
                  disabled={pending}
                >
                  {METHODS.map((key) => (
                    <option key={key} value={key}>
                      {EXPENSE_METHOD_LABELS[key]}
                    </option>
                  ))}
                </Select>
              </div>
              {paidFromApplies(method) && (
                <PaidFromField
                  value={paidFrom}
                  onChange={(next) => {
                    setPaidFrom(next);
                    setFieldErrors((current) => ({ ...current, paidFrom: undefined }));
                  }}
                  date={expenseDate}
                  method={method}
                  error={fieldErrors.paidFrom}
                  disabled={pending}
                />
              )}
              {rule && rule.kind !== "none" && (
                <>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="expense-channel">Kanal</Label>
                    <Select
                      id="expense-channel"
                      value={channelId}
                      onChange={(event) => setChannelId(event.target.value)}
                      error={fieldErrors.channelId}
                      // Iklan Shopee/TikTok always belong to their own channel.
                      disabled={pending || rule.kind === "fixed"}
                    >
                      {rule.kind === "optional" && <option value="">Tanpa kanal</option>}
                      {MARKETING_CHANNEL_OPTIONS.map((key) => (
                        <option key={key} value={key}>
                          {MARKETING_CHANNEL_LABELS[key]}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="expense-campaign">Kampanye</Label>
                    <Input
                      id="expense-campaign"
                      value={campaign}
                      onChange={(event) => setCampaign(event.target.value)}
                      maxLength={CAMPAIGN_MAX}
                      placeholder="Opsional, mis. Promo 11.11"
                      error={fieldErrors.campaign}
                      disabled={pending}
                    />
                  </div>
                </>
              )}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="expense-note" required={category === "other"}>
                  Catatan
                </Label>
                <Textarea
                  id="expense-note"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  rows={2}
                  maxLength={NOTE_MAX}
                  placeholder={category === "other" ? "Wajib, mis. servis mesin jahit" : "Opsional"}
                  error={fieldErrors.note}
                  disabled={pending}
                />
              </div>
            </>
          )}
          <AttachmentDraftList
            id="expense-attachments"
            label="Lampiran"
            hint={`1 sampai 10 file, masing-masing dengan keterangan. ${ATTACHMENT_FILE_HINT}`}
            drafts={drafts}
            onDraftsChange={(next) => {
              setDrafts(next);
              setDraftProblems((current) => (current?.list ? { ...current, list: null } : current));
            }}
            findDuplicates={findExpenseProofDuplicatesAction}
            onProcessingChange={setProcessing}
            error={draftProblems?.list}
            descriptionErrors={draftProblems?.descriptions}
            onDescriptionEdit={(key) =>
              setDraftProblems((current) => {
                if (!current?.descriptions[key]) return current;
                const descriptions = { ...current.descriptions };
                delete descriptions[key];
                return { ...current, descriptions };
              })
            }
            onRetry={saved ? (key) => void retry(key) : undefined}
            saving={pending || saved !== null}
            allowAdd={!saved}
            disabled={pending}
          />
          {pending && !saved && (
            <p className="text-sm text-neutral-600" aria-live="polite">
              Mengunggah dan menyimpan bukti...
            </p>
          )}
          {error && (
            <p role="alert" className="text-base text-danger-700">
              {error}
            </p>
          )}
        </div>
      </Dialog>
    </>
  );
}

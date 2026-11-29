import { Breadcrumb, PageHeader } from "@ammari/ui";
import { jakartaDate } from "@ammari/commerce/jakarta-day";
import { getBooksStart } from "@ammari/accounting/runner";
import { defaultDb } from "@/lib/db";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { defaultManualJournalDate, MANUAL_JOURNAL_TEMPLATES, resolveManualJournalTemplates } from "@/lib/accounting/manual-journal-input";
import { listJournalAccountChoices, loadAccountMappingCodes } from "@/lib/accounting/manual-journals";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { ManualJournalForm } from "../_components/manual-journal-form";

// "Catat jurnal manual" (docs/plans/accounting.md §5, Session 4): only for what the system does not
// record. accounting.view + accounting.manage (plan §7); the action re-checks. Templates name their
// accounts by system key or mapping key ("Dibayar dari" through paid_from.*, Prive through
// received_into.owner_personal; books-from-october.md §5 step 6), resolved here to today's codes (the
// accountant may rename/renumber or re-map).

export default async function NewManualJournalPage() {
  await requireAllPermissions(["accounting.view", "accounting.manage"]);
  const [choices, booksStart, mappingCodes] = await Promise.all([listJournalAccountChoices(), getBooksStart(defaultDb), loadAccountMappingCodes()]);
  const bySystemKey = new Map(choices.filter((row) => row.systemKey).map((row) => [row.systemKey as string, row.code]));
  // A mapping to an account that is not postable today (inactive) resolves to nothing: left out.
  const postable = new Set(choices.map((row) => row.code));
  const byMappingKey = new Map([...mappingCodes].filter(([, code]) => postable.has(code)));
  const templates = resolveManualJournalTemplates(MANUAL_JOURNAL_TEMPLATES, { bySystemKey, byMappingKey });

  return (
    <>
      <Breadcrumb items={[...rootCrumbs("/accounting/journal"), { label: "Jurnal manual" }]} />
      <PageHeader
        title="Catat Jurnal Manual"
        description="Hanya untuk hal yang tidak dicatat aplikasi: modal, prive, top-up Biteship, penarikan saldo, penyesuaian akhir bulan. Jurnal tidak bisa diubah; yang salah dibalik lalu dicatat ulang."
      />
      <ManualJournalForm accounts={choices.map((row) => ({ code: row.code, name: row.name }))} templates={templates} defaultDate={defaultManualJournalDate(jakartaDate(), booksStart)} />
    </>
  );
}

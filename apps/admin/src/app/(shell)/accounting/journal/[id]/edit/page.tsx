import Link from "next/link";
import { notFound } from "next/navigation";
import { Breadcrumb, EmptyState, PageHeader } from "@ammari/ui";
import { jakartaDate } from "@ammari/commerce/jakarta-day";
import { getBooksStart } from "@ammari/accounting/runner";
import { defaultDb } from "@/lib/db";
import { ActionError } from "@/lib/errors";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { defaultManualJournalDate } from "@/lib/accounting/manual-journal-input";
import { listJournalAccountChoices } from "@/lib/accounting/manual-journals";
import { loadJournalForEdit, type JournalForEdit } from "@/lib/accounting/journal-edit";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { ManualJournalForm } from "../../_components/manual-journal-form";

// "Ubah jurnal" (docs/plans/accounting-decisions.md D-29): the manual journal form, prefilled. Saving reverses
// the journal and posts the corrected one in one transaction (lib/accounting/journal-edit.ts); nothing is
// overwritten. accounting.view + accounting.manage; the action re-checks everything, including that the
// journal has not changed since this page was opened.

export default async function EditManualJournalPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAllPermissions(["accounting.view", "accounting.manage"]);
  const { id } = await params;
  let journal: JournalForEdit | null;
  let refusal: string | null = null;
  try {
    journal = await loadJournalForEdit(id);
  } catch (error) {
    if (!(error instanceof ActionError)) throw error;
    journal = null;
    refusal = error.message;
  }
  if (!journal && !refusal) notFound();

  const crumbs = [...rootCrumbs("/accounting/journal"), { label: journal?.entryNo ?? "Jurnal", href: `/accounting/journal/${id}` }, { label: "Ubah" }];
  if (!journal) {
    return (
      <>
        <Breadcrumb items={crumbs} />
        <PageHeader title="Ubah Jurnal" />
        <EmptyState
          title="Jurnal ini tidak bisa diubah"
          description={refusal ?? ""}
          action={
            <Link href={`/accounting/journal/${id}`} className="text-base font-medium text-brand hover:underline">
              Kembali ke jurnal
            </Link>
          }
        />
      </>
    );
  }

  const [choices, booksStart] = await Promise.all([listJournalAccountChoices(), getBooksStart(defaultDb)]);
  return (
    <>
      <Breadcrumb items={crumbs} />
      <PageHeader
        title={`Ubah ${journal.entryNo}`}
        description={`Jurnal lama tidak ditimpa: ${journal.entryNo} dibalik otomatis dan jurnal baru dicatat, saling tertaut. Hanya selama bulannya belum ditutup.`}
      />
      {journal.attachments.length === 0 ? (
        <EmptyState
          title="Tambahkan lampiran dulu"
          description="Jurnal ini belum punya lampiran, padahal setiap jurnal manual wajib punya minimal satu. Tambahkan di halaman jurnal, lalu ubah jurnalnya."
          action={
            <Link href={`/accounting/journal/${journal.id}`} className="text-base font-medium text-brand hover:underline">
              Buka {journal.entryNo}
            </Link>
          }
        />
      ) : (
        <ManualJournalForm
          accounts={choices.map((row) => ({ code: row.code, name: row.name }))}
          templates={[]}
          defaultDate={defaultManualJournalDate(jakartaDate(), booksStart)}
          edit={{ entryId: journal.id, entryNo: journal.entryNo, version: journal.version, attachments: journal.attachments }}
          initial={{ entryDate: journal.entryDate, description: journal.description, lines: journal.lines }}
        />
      )}
    </>
  );
}

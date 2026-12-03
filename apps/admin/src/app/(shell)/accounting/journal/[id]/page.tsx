import { notFound } from "next/navigation";
import { Breadcrumb, PageHeader } from "@ammari/ui";
import { AttachmentList } from "@/components/attachments/attachment-list";
import { requirePermission } from "@/lib/auth/require-permission";
import { listRecordAttachments } from "@/lib/attachments/queries";
import { ATTACHMENT_MANAGE_PERMISSIONS, keepsOneAttachment } from "@/lib/attachments/rules";
import { getJournalEditHistory, getStaffJournalEntry } from "@/lib/accounting/queries";
import { attachmentLockFor } from "@/lib/attachments/period";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { JournalList } from "../../_components/journal-list";
import { addJournalAttachmentAction, findJournalAttachmentDuplicatesAction } from "../actions";

// One manual or opening journal with "Lampiran (n)" (books-from-october.md §7.2, session S9). Read
// with accounting.view, which is also what opens a journal attachment; adding, describing and voiding
// need accounting.manage (the actions re-check).

export default async function JournalEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("accounting.view");
  const { id } = await params;
  const entry = await getStaffJournalEntry(id);
  if (!entry) notFound();
  const canManage = ATTACHMENT_MANAGE_PERMISSIONS.journal_entry.every((key) => session.permissionKeys.includes(key));
  const [attachments, history, locked] = await Promise.all([
    listRecordAttachments({ type: "journal_entry", id: entry.id }),
    getJournalEditHistory(entry.id),
    attachmentLockFor({ type: "journal_entry", id: entry.id }),
  ]);

  return (
    <>
      <Breadcrumb items={[...rootCrumbs("/accounting/journal"), { label: entry.entryNo }]} />
      <PageHeader
        title={entry.entryNo}
        description="Mengubah jurnal manual tidak menimpanya: jurnal lama dibalik dan jurnal baru dicatat, selama bulannya belum ditutup. Lampiran bisa ditambah kapan saja."
      />
      <div className="flex flex-col gap-6">
        <JournalList rows={[entry]} filtered={false} canManage={canManage} linkAttachments={false} />
        <div className="max-w-3xl">
          <AttachmentList
            attachments={attachments}
            keepOne={keepsOneAttachment("journal_entry")}
            canManage={canManage}
            addTarget={{ entryId: entry.id }}
            addAction={addJournalAttachmentAction}
            findDuplicates={findJournalAttachmentDuplicatesAction}
            lockedMonth={locked}
          />
        </div>
        {history.length > 0 && (
          <section id="riwayat-perubahan" aria-labelledby="riwayat-perubahan-heading" className="flex flex-col gap-3">
            <h2 id="riwayat-perubahan-heading" className="text-lg font-semibold text-neutral-900">
              Riwayat perubahan
            </h2>
            <p className="text-base text-neutral-600">Versi sebelumnya dan jurnal pembaliknya. Semuanya tetap dihitung di laporan; hasil bersihnya sama dengan versi terbaru.</p>
            <JournalList rows={history} filtered={false} canManage={false} label="Riwayat perubahan jurnal" />
          </section>
        )}
      </div>
    </>
  );
}

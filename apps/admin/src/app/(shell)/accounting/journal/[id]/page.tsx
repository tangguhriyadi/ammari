import Link from "next/link";
import { notFound } from "next/navigation";
import { Breadcrumb, PageHeader } from "@ammari/ui";
import { AttachmentList } from "@/components/attachments/attachment-list";
import { requirePermission } from "@/lib/auth/require-permission";
import { listRecordAttachments } from "@/lib/attachments/queries";
import { ATTACHMENT_MANAGE_PERMISSIONS, keepsOneAttachment } from "@/lib/attachments/rules";
import { getJournalEditHistory, getStaffJournalEntry } from "@/lib/accounting/queries";
import { attachmentLockFor } from "@/lib/attachments/period";
import { listPayoutsCoveredByJournal } from "@/lib/accounting/midtrans-payout-queries";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { JournalList } from "../../_components/journal-list";
import { MarkManualButton } from "../../midtrans-payouts/_components/mark-manual-button";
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
  // "Tandai menutup payout Midtrans" (midtrans-payout-email.md §8): an active manual journal only.
  const canCover = session.permissionKeys.includes("accounting.manage") && entry.kind === "manual" && entry.reversedByEntryNo === null;
  const [attachments, history, locked, coveredPayouts] = await Promise.all([
    listRecordAttachments({ type: "journal_entry", id: entry.id }),
    getJournalEditHistory(entry.id),
    attachmentLockFor({ type: "journal_entry", id: entry.id }),
    listPayoutsCoveredByJournal(entry.id),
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
        {(canCover || coveredPayouts.length > 0) && (
          <section aria-labelledby="payout-midtrans-heading" className="flex max-w-3xl flex-col items-start gap-3">
            <h2 id="payout-midtrans-heading" className="text-lg font-semibold text-neutral-900">
              Payout Midtrans
            </h2>
            {coveredPayouts.length === 0 ? (
              <p className="text-base text-neutral-600">Bila jurnal ini membukukan sebuah payout Midtrans, tandai di sini agar payout itu tidak dibukukan lagi.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-base text-neutral-900">
                {coveredPayouts.map((payout) => (
                  <li key={payout.payoutId} className="tabular-nums">
                    Menutup payout{" "}
                    {payout.emailId ? (
                      <Link href={`/accounting/midtrans-payouts/${payout.emailId}`} className="font-medium text-brand underline underline-offset-4">
                        {payout.payoutId}
                      </Link>
                    ) : (
                      <span className="font-medium">{payout.payoutId} (email belum masuk)</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canCover && <MarkManualButton label="Tandai menutup payout Midtrans" fixedEntryNo={entry.entryNo} />}
          </section>
        )}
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

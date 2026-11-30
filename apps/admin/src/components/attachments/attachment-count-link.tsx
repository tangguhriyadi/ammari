import Link from "next/link";
import { Paperclip } from "lucide-react";
import { attachmentCountLabel } from "@/lib/attachments/form-rules";

/** The lists' paperclip count (docs/plans/books-from-october.md §7.2), linking to the record's
 * detail view. `recordLabel` names the record for assistive tech: every row has the same text. */
export function AttachmentCountLink({ count, href, recordLabel }: { count: number; href: string; recordLabel: string }) {
  return (
    <Link href={href} className="inline-flex min-h-11 items-center gap-1.5 text-base font-medium whitespace-nowrap text-brand hover:underline" data-testid="attachment-count">
      <Paperclip className="size-4" aria-hidden="true" />
      {attachmentCountLabel(count)}
      <span className="sr-only">: buka {recordLabel}</span>
    </Link>
  );
}

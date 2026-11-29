import Link from "next/link";
import { Badge, Card, type BadgeVariant } from "@ammari/ui";
import type { MonthReview, ReviewLevel } from "@/lib/accounting/month-review";

// Tutup buku: "Pemeriksaan Oktober dan November 2026" (docs/plans/books-from-october.md §7.3, §15,
// S6). One card per month still open, listing what the owner still has to back-enter or check, each
// with links to where it is fixed. Warnings only (Q-11): what blocks a close is the close's own
// refusal on the month row; the one "Menahan tutup buku" item mirrors it. One layout for every width
// (a short list of cards, not a table).

const LEVEL_BADGE: Record<ReviewLevel, { variant: BadgeVariant; label: string }> = {
  blocker: { variant: "danger", label: "Menahan tutup buku" },
  warning: { variant: "warning", label: "Periksa" },
  info: { variant: "neutral", label: "Pengingat" },
  ok: { variant: "success", label: "Beres" },
};

export function MonthReviewPanel({ reviews }: { reviews: MonthReview[] }) {
  if (reviews.length === 0) return null;
  return (
    <section className="mb-6 flex flex-col gap-3" aria-labelledby="month-review-heading">
      <div className="flex flex-col gap-1">
        <h2 id="month-review-heading" className="text-lg font-semibold text-neutral-900">
          Pemeriksaan Oktober dan November 2026
        </h2>
        <p className="text-base text-neutral-600">
          Data yang perlu diinput pemilik sebelum bulan ditutup. Semua di bawah ini hanya peringatan, kecuali setoran modal barang yang menahan tutup buku Oktober. Tutup bulan setelah pemilik menyatakan datanya lengkap.
        </p>
      </div>
      {reviews.map((review) => (
        <Card key={review.month} className="flex flex-col gap-3" data-testid="month-review">
          <h3 className="text-base font-semibold text-neutral-900">{review.label}</h3>
          <ul className="flex flex-col divide-y divide-neutral-200">
            {review.items.map((item) => {
              const badge = LEVEL_BADGE[item.level];
              return (
                <li key={item.key} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0" data-testid="month-review-item" data-key={item.key} data-level={item.level}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-neutral-900">{item.title}</span>
                    <Badge variant={badge.variant}>{badge.label}</Badge>
                  </div>
                  <p className="text-sm text-neutral-700">{item.detail}</p>
                  {item.links.length > 0 && (
                    <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                      {item.links.map((link) => (
                        <Link key={link.href} href={link.href} className="font-medium text-brand hover:underline">
                          {link.label}
                          <span className="sr-only">: {item.title}, {review.label}</span>
                        </Link>
                      ))}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      ))}
    </section>
  );
}

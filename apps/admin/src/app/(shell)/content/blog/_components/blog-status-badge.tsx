import { Badge, type BadgeVariant } from "@ammari/ui";
import { formatDateTime } from "@ammari/ui/lib";
import { BLOG_DISPLAY_STATUS_LABELS, type BlogDisplayStatus } from "@/lib/content/blog-schemas";

const VARIANT: Record<BlogDisplayStatus, BadgeVariant> = { draft: "neutral", scheduled: "warning", published: "success" };

/** Draf (muted), Terjadwal (with its WIB time), Terbit (olive). */
export function BlogStatusBadge({ status, publishedAt }: { status: BlogDisplayStatus; publishedAt: Date | null }) {
  return (
    <Badge variant={VARIANT[status]} data-testid="blog-status-badge">
      {BLOG_DISPLAY_STATUS_LABELS[status]}
      {status === "scheduled" && publishedAt ? ` · ${formatDateTime(publishedAt)}` : ""}
    </Badge>
  );
}

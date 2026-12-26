import Link from "next/link";
import { Breadcrumb, Button, Card, CardList, EmptyState, PageHeader, TableContainer, TableHead, Tabs, Td, Th, Tr } from "@ammari/ui";
import { formatDate, formatDateTime } from "@ammari/ui/lib";
import { requirePermission } from "@/lib/auth/require-permission";
import { listBlogPosts, sweepBlogImageDeletions } from "@/lib/content/blog";
import type { BlogDisplayStatus } from "@/lib/content/blog-schemas";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { RegenerateOgButton } from "./_components/regenerate-og-button";
import { BlogStatusBadge } from "./_components/blog-status-badge";

// Konten > Blog (docs/plans/blog.md §5.1): every post with its status, publish date (WIB) and
// last change, as cards on phones and a table from md. Filter by status in the URL.

const FILTERS: { label: string; value?: BlogDisplayStatus }[] = [
  { label: "Semua" },
  { label: "Draf", value: "draft" },
  { label: "Terjadwal", value: "scheduled" },
  { label: "Terbit", value: "published" },
];

function parseFilter(value: string | undefined): BlogDisplayStatus | undefined {
  return FILTERS.find((filter) => filter.value !== undefined && filter.value === value)?.value;
}

export default async function BlogListPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  await requirePermission("content.manage");
  const { status: rawStatus } = await searchParams;
  const filter = parseFilter(rawStatus);
  // Housekeeping: delete the photos of live posts whose grace period has passed (never throws).
  await sweepBlogImageDeletions();
  const all = await listBlogPosts();
  const posts = filter ? all.filter((post) => post.displayStatus === filter) : all;

  return (
    <>
      <Breadcrumb items={rootCrumbs("/content/blog")} />
      <PageHeader
        title="Blog"
        description="Artikel Catatan Ammari di toko online: tulis, jadwalkan, dan terbitkan."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {all.length > 0 && <RegenerateOgButton />}
            <Link href="/content/blog/new">
              <Button>Tulis artikel</Button>
            </Link>
          </div>
        }
      />
      <div className="flex flex-col gap-3">
        <Tabs
          aria-label="Filter status artikel"
          items={FILTERS.map((option) => ({
            label: option.label,
            href: option.value ? `/content/blog?status=${option.value}` : "/content/blog",
            isActive: option.value === filter,
          }))}
        />

        {posts.length === 0 ? (
          all.length === 0 ? (
            <EmptyState
              title="Belum ada artikel"
              description="Tulis artikel pertama untuk Catatan Ammari."
              action={
                <Link href="/content/blog/new">
                  <Button>Tulis artikel</Button>
                </Link>
              }
            />
          ) : (
            <EmptyState title="Tidak ada artikel dengan status ini" description="Pilih filter lain untuk melihat artikel." />
          )
        ) : (
          <>
            <CardList>
              {posts.map((post) => (
                <li key={post.id} data-testid="blog-post-card">
                  <Link href={`/content/blog/${post.id}`}>
                    <Card className="flex flex-col gap-1.5">
                      <span className="text-base font-semibold text-neutral-900">{post.title}</span>
                      <span>
                        <BlogStatusBadge status={post.displayStatus} publishedAt={post.publishedAt} />
                      </span>
                      <span className="text-sm text-neutral-600">
                        {post.displayStatus === "draft" || !post.publishedAt ? "Belum terbit" : `Terbit ${formatDate(post.publishedAt)}`} · diubah{" "}
                        {formatDateTime(post.updatedAt)}
                      </span>
                    </Card>
                  </Link>
                </li>
              ))}
            </CardList>

            <TableContainer>
              <TableHead>
                <Th>Judul</Th>
                <Th>Status</Th>
                <Th>Tanggal terbit</Th>
                <Th>Terakhir diubah</Th>
              </TableHead>
              <tbody>
                {posts.map((post) => (
                  <Tr key={post.id} data-testid="blog-post-row">
                    <Td>
                      <Link href={`/content/blog/${post.id}`} className="font-medium text-brand hover:underline">
                        {post.title}
                      </Link>
                    </Td>
                    <Td>
                      <BlogStatusBadge status={post.displayStatus} publishedAt={post.publishedAt} />
                    </Td>
                    <Td className="whitespace-nowrap text-neutral-700">
                      {post.displayStatus === "draft" || !post.publishedAt ? "—" : formatDateTime(post.publishedAt)}
                    </Td>
                    <Td className="whitespace-nowrap text-neutral-700">{formatDateTime(post.updatedAt)}</Td>
                  </Tr>
                ))}
              </tbody>
            </TableContainer>
          </>
        )}
      </div>
    </>
  );
}

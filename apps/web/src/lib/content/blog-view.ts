// Pure helpers behind the blog listing and post pages (docs/plans/blog.md §6.1), so pagination, the
// page-parameter rule and "Baca juga" are unit-tested without a route.

/** Cards per page. Page 1 shows the newest post as a hero ABOVE these. */
export const BLOG_PAGE_SIZE = 12;
const RELATED_COUNT = 3;

/** `?page=` as a plain positive integer, no sign, no leading zero, at most 4 digits. Absent is page
 * 1. Anything else is null: the route answers 404, never a quiet fallback to page 1 (every
 * `?page=` value would otherwise be a duplicate of /blog for crawlers). */
export function parseBlogPage(raw: string | string[] | undefined): number | null {
  if (raw === undefined) return 1;
  if (typeof raw !== "string" || !/^[1-9]\d{0,3}$/.test(raw)) return null;
  return Number(raw);
}

export interface BlogListingPage<T> {
  /** The newest post, on page 1 only. */
  hero: T | null;
  cards: T[];
  page: number;
  totalPages: number;
  /** The next page number, or null on the last page. */
  nextPage: number | null;
}

/** `posts` is every live post, newest first. Page 1 is the first post as the hero plus the next
 * BLOG_PAGE_SIZE; page N>1 continues with the next BLOG_PAGE_SIZE. Null when there are no posts or
 * the page is past the last one (the route's 404). */
export function paginateBlogPosts<T>(posts: readonly T[], page: number): BlogListingPage<T> | null {
  if (posts.length === 0) return null;
  const totalPages = Math.max(1, Math.ceil((posts.length - 1) / BLOG_PAGE_SIZE));
  if (!Number.isInteger(page) || page < 1 || page > totalPages) return null;
  const start = 1 + (page - 1) * BLOG_PAGE_SIZE;
  return {
    hero: page === 1 ? (posts[0] ?? null) : null,
    cards: posts.slice(start, start + BLOG_PAGE_SIZE),
    page,
    totalPages,
    nextPage: page < totalPages ? page + 1 : null,
  };
}

/** "Baca juga": the newest other posts, in the order given, never the post itself. */
export function relatedBlogPosts<T extends { id: string }>(posts: readonly T[], selfId: string): T[] {
  return posts.filter((post) => post.id !== selfId).slice(0, RELATED_COUNT);
}

const DATE_FORMAT = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" });

/** "25 Desember 2026", in Asia/Jakarta. */
export function formatBlogDate(date: Date): string {
  return DATE_FORMAT.format(date);
}

import { describe, expect, test } from "vitest";
import { BLOG_PAGE_SIZE, formatBlogDate, paginateBlogPosts, parseBlogPage, relatedBlogPosts } from "./blog-view";

// docs/plans/blog.md §6.1: page 1 is the hero (newest) plus 12 cards, later pages 12 cards, an
// out-of-range page is a 404 (null); "Baca juga" is 3 other posts, newest first.

const posts = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `p${index + 1}`, slug: `post-${index + 1}` }));

describe("parseBlogPage", () => {
  test("absent is page 1; a plain positive integer is that page", () => {
    expect(parseBlogPage(undefined)).toBe(1);
    expect(parseBlogPage("1")).toBe(1);
    expect(parseBlogPage("2")).toBe(2);
    expect(parseBlogPage("99")).toBe(99);
  });

  test("anything else is null (a 404), not silently page 1", () => {
    for (const raw of ["0", "-1", "1.5", "abc", "", " 2", "2 ", "02", "1e3", "99999", ["1", "2"]]) {
      expect(parseBlogPage(raw)).toBeNull();
    }
  });
});

describe("paginateBlogPosts", () => {
  test("no posts at all: null (the route answers 404)", () => {
    expect(paginateBlogPosts([], 1)).toBeNull();
  });

  test("one post is just the hero; page 2 does not exist", () => {
    const page = paginateBlogPosts(posts(1), 1)!;
    expect(page.hero?.id).toBe("p1");
    expect(page.cards).toEqual([]);
    expect(page.nextPage).toBeNull();
    expect(page.totalPages).toBe(1);
    expect(paginateBlogPosts(posts(1), 2)).toBeNull();
  });

  test("page 1 is the newest as hero plus the next 12 as cards", () => {
    const page = paginateBlogPosts(posts(14), 1)!;
    expect(page.hero?.id).toBe("p1");
    expect(page.cards.map((post) => post.id)).toEqual(posts(14).slice(1, 13).map((post) => post.id));
    expect(page.cards).toHaveLength(BLOG_PAGE_SIZE);
    expect(page.nextPage).toBe(2);
    expect(page.totalPages).toBe(2);
  });

  test("page 2 continues where page 1 stopped, with no hero, and is the last", () => {
    const page = paginateBlogPosts(posts(14), 2)!;
    expect(page.hero).toBeNull();
    expect(page.cards.map((post) => post.id)).toEqual(["p14"]);
    expect(page.nextPage).toBeNull();
  });

  test("exactly hero + 12 posts has no page 2 (no empty next page)", () => {
    const page = paginateBlogPosts(posts(13), 1)!;
    expect(page.cards).toHaveLength(12);
    expect(page.nextPage).toBeNull();
    expect(paginateBlogPosts(posts(13), 2)).toBeNull();
  });

  test("one more than that makes a second page of one card", () => {
    expect(paginateBlogPosts(posts(14), 1)!.nextPage).toBe(2);
    expect(paginateBlogPosts(posts(14), 3)).toBeNull();
    expect(paginateBlogPosts(posts(26), 3)!.cards).toHaveLength(1);
  });

  test("a page past the end, however far, is null", () => {
    expect(paginateBlogPosts(posts(14), 99)).toBeNull();
  });
});

describe("relatedBlogPosts", () => {
  test("3 other posts in the given (newest first) order, never the post itself", () => {
    expect(relatedBlogPosts(posts(6), "p1").map((post) => post.id)).toEqual(["p2", "p3", "p4"]);
    expect(relatedBlogPosts(posts(6), "p3").map((post) => post.id)).toEqual(["p1", "p2", "p4"]);
  });

  test("fewer than 3 others: just those; the only post has none", () => {
    expect(relatedBlogPosts(posts(2), "p1").map((post) => post.id)).toEqual(["p2"]);
    expect(relatedBlogPosts(posts(1), "p1")).toEqual([]);
  });

  test("a post that is not in the list (a preview of a draft) still gets the newest 3", () => {
    expect(relatedBlogPosts(posts(5), "draft").map((post) => post.id)).toEqual(["p1", "p2", "p3"]);
  });
});

describe("formatBlogDate", () => {
  test("Indonesian long date in Asia/Jakarta", () => {
    expect(formatBlogDate(new Date("2026-12-25T03:00:00Z"))).toBe("25 Desember 2026");
  });

  test("a late-evening UTC instant is already the next day in Jakarta", () => {
    expect(formatBlogDate(new Date("2026-12-31T18:30:00Z"))).toBe("1 Januari 2027");
  });
});

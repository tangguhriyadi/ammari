// The blog's link rule (docs/plans/blog.md §4.1), on its own subpath (`@ammari/content-sanitize/
// blog-href`) with no sanitize-html import, so the admin's client-side editor can refuse a bad
// link as it is typed with exactly the rule the server sanitizer applies on save.

/** https:, mailto: or a site-relative path ("/..."), nothing else. Rejects protocol-relative
 * ("//host") and the "/\host" form browsers also treat as protocol-relative, any whitespace,
 * control character or backslash inside the URL, and credentials in an https URL. Takes the
 * already entity-decoded attribute value, as sanitize-html passes it. */
export function isAllowedBlogHref(href: string): boolean {
  const value = href.trim();
  // eslint-disable-next-line no-control-regex
  if (value === "" || /[\s\\\u0000-\u001f\u007f]/.test(value)) return false;
  if (/^mailto:/i.test(value)) return value.length > "mailto:".length;
  if (/^https:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.hostname !== "" && url.username === "" && url.password === "";
    } catch {
      return false;
    }
  }
  return /^\/(?![/\\])/.test(value) || value === "/";
}

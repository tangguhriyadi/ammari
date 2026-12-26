import sanitizeHtml from "sanitize-html";
import { isAllowedBlogHref } from "./blog-href";

export { isAllowedBlogHref };

// docs/plans/storefront-cms.md ("Storefront description: rich-text editor + sanitization") —
// the TipTap editor is configured to only ever PRODUCE these 7 shapes (Document/Paragraph/Text/
// Bold/Italic/BulletList/OrderedList/ListItem/HardBreak), but this function is the actual
// security boundary: it must independently reject anything else, on the assumption that the
// HTML it receives could come from somewhere other than that editor (a direct DB edit, a future
// bug in the save path, a replayed request) — never trust the caller's claim that the input is
// already clean.
const STOREFRONT_DESCRIPTION_ALLOWED_TAGS = ["p", "strong", "em", "ul", "ol", "li", "br"];

// Phase 2 (docs/plans/storefront-cms.md, session 8) — info pages (Syarat & ketentuan, Kebijakan
// privasi, Cara pemesanan, Pengiriman, Pengembalian & penukaran) get ONE extra tag beyond the
// storefront description's set: `h2`. These are longer, sectioned documents (numbered clauses in
// a ToS, step-by-step ordering instructions) where a flat wall of paragraphs is genuinely harder
// to scan — unlike the storefront description's 1-2 marketing paragraphs, which never asked for
// section breaks. `h3` is deliberately left out: nothing in this feature calls for a second
// nesting level, and `h2` alone is enough for a single layer of section headings. Links stay
// declined for the same reason the storefront description declines them (no named use case, and
// a meaningfully larger sanitization surface — URL scheme allowlisting, open-redirect concerns,
// target/rel handling — for a feature that was never asked for).
const INFO_PAGE_ALLOWED_TAGS = [...STOREFRONT_DESCRIPTION_ALLOWED_TAGS, "h2"];

// A generous cap for 1-2 paragraphs of product description, not a real document — rejecting
// outright (rather than silently truncating) before doing any parsing work is both the safer
// and the cheaper response to a maliciously (or just accidentally, e.g. a pasted novel)
// oversized payload: sanitize-html still has to walk the whole DOM tree it parses, so this check
// runs BEFORE that happens.
export const MAX_STOREFRONT_DESCRIPTION_HTML_LENGTH = 20_000;

// Info pages are real documents (a full Syarat & Ketentuan or Kebijakan Privasi can legitimately
// run to several thousand words) — a much larger cap than the storefront description's, but
// still a bound, and still rejected outright rather than silently truncated, same reasoning as
// above.
export const MAX_INFO_PAGE_HTML_LENGTH = 200_000;

export class ContentTooLargeError extends Error {
  constructor(public readonly maxLength: number) {
    super(`Content HTML exceeds the maximum allowed length of ${maxLength} characters.`);
    this.name = "ContentTooLargeError";
  }
}

/** Strict allowlist, both ends (docs/plans/storefront-cms.md) — called on EVERY save, server-side,
 * in the product form's storefront-description action, AND again, independently, at render time
 * in apps/web immediately before `dangerouslySetInnerHTML` (defense in depth: a second,
 * independent guarantee that holds even if a bad value ever got into the column some other way).
 *
 * `allowedAttributes: {}` — no attributes survive AT ALL, on any tag: no `class`/`style`/`id`,
 * and no `href` either, since links aren't part of the allowed feature set (see the plan's "No
 * links" note). This single setting is what makes event-handler attributes (`onclick`, `onerror`,
 * ...) and `javascript:`/`data:` URL schemes moot — there is no attribute slot left for either to
 * hide in, on any tag, allowed or not.
 *
 * A disallowed tag (anything outside the allowlist — headings beyond what's allowed, `<a>`,
 * `<img>`, `<table>`, a TipTap extension that was never supposed to be enabled, ...) is
 * unwrapped, not rejected: its text content survives, the tag itself and every attribute do not.
 * `<script>`/`<style>` are the one exception — sanitize-html's `nonTextTags` strips their
 * CONTENTS too (text nodes inside a `<script>` are code, not prose, so keeping them as plain text
 * would still leak the payload into the page, just unexecuted). Listed explicitly here (matching
 * sanitize-html's own default) so this stays correct even if a future sanitize-html major changes
 * that default. */
function sanitize(html: string, allowedTags: string[], maxLength: number): string {
  if (html.length > maxLength) {
    throw new ContentTooLargeError(maxLength);
  }
  return sanitizeHtml(html, {
    allowedTags,
    allowedAttributes: {},
    allowedSchemes: [],
    disallowedTagsMode: "discard",
    nonTextTags: ["script", "style", "textarea", "option", "noscript"],
  });
}

export function sanitizeStorefrontDescriptionHtml(html: string): string {
  return sanitize(html, STOREFRONT_DESCRIPTION_ALLOWED_TAGS, MAX_STOREFRONT_DESCRIPTION_HTML_LENGTH);
}

/** Same security posture as sanitizeStorefrontDescriptionHtml (see its own doc comment) —
 * `h2` is the only additional allowed tag, see INFO_PAGE_ALLOWED_TAGS above for why. Called on
 * EVERY save in the info-page editor's server action, AND again, independently, at render time
 * in apps/web's 5 info-page routes. */
export function sanitizeInfoPageHtml(html: string): string {
  return sanitize(html, INFO_PAGE_ALLOWED_TAGS, MAX_INFO_PAGE_HTML_LENGTH);
}

// ---------- Blog posts (docs/plans/blog.md §4.1) ----------
//
// A third allowlist, wider than the info pages' and kept separate so neither of the other two
// widens with it: h3 (articles nest a second heading level), links, and figures holding images.
// Still no free-form attributes: only the ones listed below survive, each validated by value.
//
// Images carry NO `src`. The editor stores `data-key` (an object key under content/blog/<postId>/)
// plus alt and dimensions, and apps/web builds `src`/`srcset` from the key at render time, so a
// body can never point at a third-party URL, a tracking pixel or an arbitrary path in our bucket.
// An image without a valid key, a non-empty alt, and positive integer width and height is
// dropped whole; a figure left without an image is dropped with its caption.
//
// Links keep only `href`, and only https:, mailto: or a site-relative path. `rel`/`target` are
// never taken from input; the renderer sets them. A link with any other href is unwrapped (its
// text stays).
//
// Structure (a figure holding exactly one image and an optional caption, a caption of plain text)
// is the editor's job, not checked here: it is a layout property, not a security one, and every
// tag and attribute that can appear is already one of the allowed ones.

const BLOG_POST_ALLOWED_TAGS = [...INFO_PAGE_ALLOWED_TAGS, "h3", "a", "figure", "img", "figcaption"];

/** Generous for a ~900-word article with a dozen figures; same bound as an info page. */
export const MAX_BLOG_POST_HTML_LENGTH = 200_000;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** An inline image's storage key prefix (no size or extension): an optional environment prefix
 * (S3_KEY_PREFIX, e.g. "dev/"), then content/blog/<postId>/<imageId>. */
export const BLOG_IMAGE_KEY_PATTERN = `^(?:[a-z0-9_-]+/)*content/blog/${UUID}/${UUID}$`;
const BLOG_IMAGE_KEY_REGEX = new RegExp(BLOG_IMAGE_KEY_PATTERN);
const DIMENSION_REGEX = /^[1-9]\d{0,4}$/;
const SIZES_REGEX = /^[1-9]\d{0,4}(?:,[1-9]\d{0,4})*$/;
// A tag name no allowlist contains: transformTags renames a rejected element to it, and
// `disallowedTagsMode: "discard"` then drops the tag and keeps its text.
const REJECTED_TAG = "rejected-by-blog-sanitizer";

export function sanitizeBlogPostHtml(html: string): string {
  if (html.length > MAX_BLOG_POST_HTML_LENGTH) {
    throw new ContentTooLargeError(MAX_BLOG_POST_HTML_LENGTH);
  }
  return sanitizeHtml(html, {
    allowedTags: BLOG_POST_ALLOWED_TAGS,
    allowedAttributes: { a: ["href"], img: ["data-key", "alt", "width", "height", "data-sizes"] },
    allowedSchemes: ["https", "mailto"],
    allowedSchemesAppliedToAttributes: ["href"],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    nonTextTags: ["script", "style", "textarea", "option", "noscript"],
    transformTags: {
      a: (_tagName, attribs): sanitizeHtml.Tag => {
        const href = attribs.href;
        if (href === undefined || !isAllowedBlogHref(href)) return { tagName: REJECTED_TAG, attribs: {} };
        return { tagName: "a", attribs: { href: href.trim() } };
      },
      img: (_tagName, attribs): sanitizeHtml.Tag => {
        const key = attribs["data-key"];
        const alt = attribs.alt?.trim();
        const { width, height } = attribs;
        if (
          key === undefined ||
          !BLOG_IMAGE_KEY_REGEX.test(key) ||
          !alt ||
          width === undefined ||
          height === undefined ||
          !DIMENSION_REGEX.test(width) ||
          !DIMENSION_REGEX.test(height)
        ) {
          return { tagName: REJECTED_TAG, attribs: {} };
        }
        const sizes = attribs["data-sizes"];
        const kept: sanitizeHtml.Attributes = { "data-key": key, alt, width, height };
        if (sizes !== undefined && SIZES_REGEX.test(sizes)) kept["data-sizes"] = sizes;
        return { tagName: "img", attribs: kept };
      },
    },
    // A figure whose image was rejected (or that never had one) is dropped with its caption.
    exclusiveFilter: (frame) => frame.tag === "figure" && !frame.mediaChildren.includes("img"),
  });
}

// ---------- Blog post render (docs/plans/blog.md §6.1, S4) ----------

/** True when `key` is exactly `<prefix>content/blog/<postId>/<imageId>`: this deploy's own
 * S3_KEY_PREFIX ("" on prod, "dev/" on dev) directly followed by the blog folder. The sanitizer
 * accepts any prefix segments (it cannot know the deploy), so the storefront applies this before
 * building a URL: a body saved on dev can never name a prod object, nor the reverse. */
export function isBlogImageKeyUnderPrefix(key: string, prefix: string): boolean {
  return key.startsWith(prefix) && BLOG_OWN_KEY_REGEX.test(key.slice(prefix.length));
}
const BLOG_OWN_KEY_REGEX = new RegExp(`^content/blog/${UUID}/${UUID}$`);

export interface BlogImageToRender {
  key: string;
  alt: string;
  width: number;
  height: number;
  /** The `data-sizes` variant list, or null when the image has none. */
  sizes: number[] | null;
}

export interface BlogRenderedImage {
  src: string;
  srcset: string;
  sizes: string;
}

/** Turns a stored key into URLs, or returns null to drop that image (a foreign key prefix, say). */
export type BlogImageResolver = (image: BlogImageToRender) => BlogRenderedImage | null;

/** The body as it goes to the page: sanitized again (so a bad row never reaches the browser), then
 * each key-only image rebuilt as a real, lazy `<img>` through `resolveImage`, and every link given
 * its `rel`/`target` here, never taken from stored input. External (https) links open in a new tab
 * with `rel="noopener"`; site-relative and mailto links get neither. An image the resolver refuses
 * is dropped, and a figure left without any image goes with its caption. A figure may hold several
 * images; nothing here assumes one. */
export function renderBlogPostHtml(html: string, options: { resolveImage: BlogImageResolver }): string {
  const clean = sanitizeBlogPostHtml(html);
  return sanitizeHtml(clean, {
    allowedTags: BLOG_POST_ALLOWED_TAGS,
    allowedAttributes: {
      a: ["href", "rel", "target"],
      img: ["src", "srcset", "sizes", "width", "height", "alt", "loading", "decoding"],
    },
    allowedSchemes: ["https", "http", "mailto"],
    allowedSchemesAppliedToAttributes: ["href", "src"],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    nonTextTags: ["script", "style", "textarea", "option", "noscript"],
    transformTags: {
      a: (_tagName, attribs): sanitizeHtml.Tag => {
        const href = attribs.href;
        if (href === undefined) return { tagName: REJECTED_TAG, attribs: {} };
        if (/^https:/i.test(href)) return { tagName: "a", attribs: { href, rel: "noopener", target: "_blank" } };
        return { tagName: "a", attribs: { href } };
      },
      img: (_tagName, attribs): sanitizeHtml.Tag => {
        const key = attribs["data-key"];
        if (key === undefined) return { tagName: REJECTED_TAG, attribs: {} };
        const sizes = attribs["data-sizes"] ? attribs["data-sizes"].split(",").map(Number) : null;
        const width = Number(attribs.width);
        const height = Number(attribs.height);
        // The first pass already validated these; checked again so this pass never emits "NaN".
        if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || (sizes !== null && !sizes.every((size) => Number.isInteger(size) && size > 0))) {
          return { tagName: REJECTED_TAG, attribs: {} };
        }
        const resolved = options.resolveImage({ key, alt: attribs.alt ?? "", width, height, sizes });
        if (!resolved) return { tagName: REJECTED_TAG, attribs: {} };
        return {
          tagName: "img",
          attribs: {
            src: resolved.src,
            srcset: resolved.srcset,
            sizes: resolved.sizes,
            width: String(width),
            height: String(height),
            alt: attribs.alt ?? "",
            loading: "lazy",
            decoding: "async",
          },
        };
      },
    },
    exclusiveFilter: (frame) => frame.tag === "figure" && !frame.mediaChildren.includes("img"),
  });
}

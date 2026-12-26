import { Extension, Mark, Node, mergeAttributes } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { isAllowedBlogHref } from "@ammari/content-sanitize/blog-href";

// The blog body's extra editor nodes (docs/plans/blog.md §4.2), written to produce exactly what
// sanitizeBlogPostHtml (@ammari/content-sanitize, plan §4.1) keeps, so a save never silently
// loses a link or an image:
// - `link`: `<a href>` only. `rel`/`target` are the storefront renderer's, never stored.
// - `blogImage`: `<figure><img data-key alt width height data-sizes><figcaption>…</figcaption></figure>`.
//   No `src` is stored: the editor shows a preview URL looked up by key, and the storefront builds
//   `src`/`srcset` from the key.
// - `blogPasteGuard`: a pasted or dropped image file, and any pasted `<img>` the editor did not
//   upload itself, are refused, so no image reaches a body without the upload pipeline. The text
//   of a mixed paste (text + an image, as Word copies) still goes in.
//
// A minimal link mark rather than @tiptap/extension-link: no autolink, no linkify dependency, and
// the one href rule (isAllowedBlogHref) shared with the server sanitizer.

export const BlogLink = Mark.create({
  name: "link",
  inclusive: false,
  // A link never wraps another link.
  excludes: "link",
  addAttributes() {
    return { href: { default: null, rendered: false } };
  },
  parseHTML() {
    return [
      {
        tag: "a[href]",
        getAttrs: (element) => {
          const href = (element as HTMLElement).getAttribute("href") ?? "";
          return isAllowedBlogHref(href) ? { href: href.trim() } : false;
        },
      },
    ];
  },
  renderHTML({ mark }) {
    return ["a", { href: mark.attrs.href as string }, 0];
  },
});

export interface BlogImageAttributes {
  key: string;
  alt: string;
  width: number;
  height: number;
  /** "400,800,1600": the widths that exist in storage (data-sizes). */
  sizes: string | null;
  caption: string;
}

const SIZES_REGEX = /^[1-9]\d{0,4}(?:,[1-9]\d{0,4})*$/;

function positiveInt(value: string | null): number | null {
  if (!value || !/^[1-9]\d{0,4}$/.test(value)) return null;
  return Number(value);
}

/** An `<img>` the sanitizer would keep, as node attributes; false (no node) otherwise. */
function imageAttributes(img: Element | null, caption: string): BlogImageAttributes | false {
  if (!img) return false;
  const key = img.getAttribute("data-key");
  const alt = img.getAttribute("alt")?.trim();
  const width = positiveInt(img.getAttribute("width"));
  const height = positiveInt(img.getAttribute("height"));
  if (!key || !alt || width === null || height === null) return false;
  const sizes = img.getAttribute("data-sizes");
  return { key, alt, width, height, sizes: sizes && SIZES_REGEX.test(sizes) ? sizes : null, caption: caption.trim() };
}

export interface BlogImageOptions {
  /** The preview URL for a key (server-built, or from the upload), or null when unknown. */
  resolvePreviewUrl: (key: string) => string | null;
}

export const BlogImage = Node.create<BlogImageOptions>({
  name: "blogImage",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  addOptions() {
    return { resolvePreviewUrl: () => null };
  },
  addAttributes() {
    return {
      key: { default: null, rendered: false },
      alt: { default: "", rendered: false },
      width: { default: null, rendered: false },
      height: { default: null, rendered: false },
      sizes: { default: null, rendered: false },
      caption: { default: "", rendered: false },
    };
  },
  parseHTML() {
    return [
      {
        tag: "figure",
        getAttrs: (element) => imageAttributes((element as HTMLElement).querySelector("img"), (element as HTMLElement).querySelector("figcaption")?.textContent ?? ""),
      },
      { tag: "img[data-key]", getAttrs: (element) => imageAttributes(element as HTMLElement, "") },
    ];
  },
  renderHTML({ node, HTMLAttributes }) {
    const attrs = node.attrs as BlogImageAttributes;
    const img = ["img", { "data-key": attrs.key, alt: attrs.alt, width: String(attrs.width), height: String(attrs.height), ...(attrs.sizes ? { "data-sizes": attrs.sizes } : {}) }] as const;
    return attrs.caption ? ["figure", mergeAttributes(HTMLAttributes), img, ["figcaption", {}, attrs.caption]] : ["figure", mergeAttributes(HTMLAttributes), img];
  },
  addNodeView() {
    const resolve = this.options.resolvePreviewUrl;
    return ({ node }) => {
      const dom = document.createElement("figure");
      dom.className = "blog-image";
      dom.setAttribute("data-testid", "blog-body-image");
      const img = document.createElement("img");
      img.draggable = false;
      const caption = document.createElement("figcaption");
      const render = (attrs: BlogImageAttributes) => {
        const url = resolve(attrs.key);
        if (url) img.src = url;
        else img.removeAttribute("src");
        img.alt = attrs.alt;
        img.width = attrs.width;
        img.height = attrs.height;
        caption.textContent = attrs.caption;
        caption.hidden = attrs.caption === "";
      };
      render(node.attrs as BlogImageAttributes);
      dom.append(img, caption);
      return {
        dom,
        update: (updated) => {
          if (updated.type.name !== "blogImage") return false;
          render(updated.attrs as BlogImageAttributes);
          return true;
        },
      };
    };
  },
});

/** The preview URLs the blog editor knows (saved images + this session's uploads) and the paste
 * guard's notice, outside React state: the node view and the paste guard read them when they run. */
export class BlogImageRegistry {
  private readonly urls: Map<string, string>;
  private onBlocked: () => void = () => {};

  constructor(initial: Record<string, string>) {
    this.urls = new Map(Object.entries(initial));
  }

  previewUrl(key: string): string | null {
    return this.urls.get(key) ?? null;
  }

  add(key: string, url: string): void {
    this.urls.set(key, url);
  }

  setOnBlocked(callback: () => void): void {
    this.onBlocked = callback;
  }

  blocked(): void {
    this.onBlocked();
  }
}

export interface BlogPasteGuardOptions {
  /** Whether an image key is one this editor knows (uploaded or loaded with the post). */
  isKnownImageKey: (key: string) => boolean;
  onBlocked: () => void;
}

/** Only an image file and nothing else: Word, Excel, Notes and many web pages put an image next
 * to the text/html of an ordinary text copy, and that paste must go through (transformPastedHTML
 * then strips any <img> from the HTML). */
function isImageOnly(data: DataTransfer | null | undefined): boolean {
  if (!data) return false;
  const hasImage = Array.from(data.files ?? []).some((file) => file.type.startsWith("image/"));
  const hasText = Array.from(data.types ?? []).some((type) => type === "text/html" || type === "text/plain");
  return hasImage && !hasText;
}

export const BlogPasteGuard = Extension.create<BlogPasteGuardOptions>({
  name: "blogPasteGuard",
  addOptions() {
    return { isKnownImageKey: () => false, onBlocked: () => {} };
  },
  addProseMirrorPlugins() {
    const { isKnownImageKey, onBlocked } = this.options;
    return [
      new Plugin({
        key: new PluginKey("blogPasteGuard"),
        props: {
          handlePaste: (_view, event) => {
            if (!isImageOnly(event.clipboardData)) return false;
            onBlocked();
            return true;
          },
          handleDrop: (_view, event) => {
            if (!isImageOnly((event as DragEvent).dataTransfer)) return false;
            onBlocked();
            return true;
          },
          // Cut-and-paste of this post's own image (inside the editor) keeps working; any other
          // `<img>` (another site, another post) is removed before it is parsed.
          transformPastedHTML: (html) => {
            if (!/<img\b/i.test(html)) return html;
            const doc = new DOMParser().parseFromString(html, "text/html");
            let removed = false;
            for (const img of Array.from(doc.querySelectorAll("img"))) {
              const key = img.getAttribute("data-key");
              if (key && isKnownImageKey(key)) continue;
              (img.closest("figure") ?? img).remove();
              removed = true;
            }
            if (removed) onBlocked();
            return doc.body.innerHTML;
          },
        },
      }),
    ];
  },
});

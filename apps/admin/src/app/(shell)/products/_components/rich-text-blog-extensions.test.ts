// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { Document } from "@tiptap/extension-document";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";
import { Bold } from "@tiptap/extension-bold";
import { Italic } from "@tiptap/extension-italic";
import { BulletList } from "@tiptap/extension-bullet-list";
import { OrderedList } from "@tiptap/extension-ordered-list";
import { ListItem } from "@tiptap/extension-list-item";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Heading } from "@tiptap/extension-heading";
import { sanitizeBlogPostHtml } from "@ammari/content-sanitize";
import { BlogImage, BlogImageRegistry, BlogLink, BlogPasteGuard } from "./rich-text-blog-extensions";

// The editor <-> sanitizer contract (docs/plans/blog.md §4): whatever the blog editor produces
// must come back from sanitizeBlogPostHtml unchanged, or a save would silently drop a link, an
// image or its caption. And what the sanitizer stores must load back into the editor intact.

const POST = "0b6f6a2e-4c1d-4a8e-9f2b-1c3d5e7f9a0b";
const KEY = `dev/content/blog/${POST}/1c7a6b3f-5d2e-4b9f-8a3c-2d4e6f8a0b1c`;
const OTHER_KEY = `content/blog/${POST}/2d8b7c4a-6e3f-4c0a-9b4d-3e5f7a9b1c2d`;

// jsdom has no ClipboardEvent; EditorView.pasteHTML only needs one to exist.
if (typeof globalThis.ClipboardEvent === "undefined") {
  (globalThis as { ClipboardEvent?: unknown }).ClipboardEvent = class extends Event {
    clipboardData = null;
  };
}

/** sanitize-html self-closes void tags (`<img />`), TipTap does not: same markup. */
function sanitizedForm(html: string): string {
  return sanitizeBlogPostHtml(html).replace(/ \/>/g, ">");
}

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

function blogEditor(content: string, registry = new BlogImageRegistry({ [KEY]: "https://cdn.test/preview.webp" })) {
  editor = new Editor({
    extensions: [
      Document,
      Paragraph,
      Text,
      Bold,
      Italic,
      BulletList,
      OrderedList,
      ListItem,
      HardBreak,
      Heading.configure({ levels: [2, 3] }),
      BlogLink,
      BlogImage.configure({ resolvePreviewUrl: (key) => registry.previewUrl(key) }),
      BlogPasteGuard.configure({ isKnownImageKey: (key) => registry.previewUrl(key) !== null, onBlocked: () => registry.blocked() }),
    ],
    content,
  });
  return editor;
}

const ARTICLE =
  "<h2>Memilih bahan</h2><h3>Katun rayon</h3>" +
  '<p>Lihat <a href="https://ammari.id/products/gamis">gamis kami</a>, <a href="/blog/ukuran">panduan ukuran</a> atau <a href="mailto:halo@ammari.id">surel</a>.</p>' +
  `<figure><img data-key="${KEY}" alt="Gamis hitam" width="1600" height="900" data-sizes="400,800,1600"><figcaption>Gamis hitam, resleting depan</figcaption></figure>` +
  `<figure><img data-key="${KEY}" alt="Tanpa keterangan" width="800" height="1000"></figure>` +
  "<ul><li><p><strong>Adem</strong> dan <em>jatuh</em></p></li></ul>";

describe("blog editor output survives the sanitizer unchanged", () => {
  test("h2, h3, links, figures with and without a caption, lists", () => {
    const html = blogEditor(sanitizeBlogPostHtml(ARTICLE)).getHTML();
    expect(sanitizedForm(html)).toBe(html);
    expect(html).toContain("<h3>Katun rayon</h3>");
    expect(html).toContain('<a href="/blog/ukuran">panduan ukuran</a>');
    expect(html).toContain(`<figure><img data-key="${KEY}" alt="Gamis hitam" width="1600" height="900" data-sizes="400,800,1600"><figcaption>Gamis hitam, resleting depan</figcaption></figure>`);
    expect(html).toContain(`<figure><img data-key="${KEY}" alt="Tanpa keterangan" width="800" height="1000"></figure>`);
    expect(html).not.toMatch(/\ssrc=|rel=|target=/);
  });

  test("an inserted image node serializes to the stored shape", () => {
    const html = blogEditor("<p>Awal</p>")
      .chain()
      .insertContent({ type: "blogImage", attrs: { key: KEY, alt: "Abaya", width: 1200, height: 1500, sizes: "400,800", caption: "" } })
      .run();
    expect(html).toBe(true);
    const output = editor!.getHTML();
    expect(output).toContain(`<figure><img data-key="${KEY}" alt="Abaya" width="1200" height="1500" data-sizes="400,800"></figure>`);
    expect(sanitizedForm(output)).toBe(output);
  });
});

describe("loading HTML the editor must not keep", () => {
  test("a link with a bad href loses the link and keeps the text", () => {
    const html = blogEditor('<p><a href="javascript:alert(1)">klik</a> <a href="//evil.test">dua</a></p>').getHTML();
    expect(html).toBe("<p>klik dua</p>");
  });

  test("an image without alt, key or size is dropped", () => {
    const html = blogEditor(`<p>a</p><figure><img data-key="${KEY}" alt="" width="1" height="1"></figure><img src="https://evil.test/x.png" alt="x"><p>b</p>`).getHTML();
    expect(html).toBe("<p>a</p><p>b</p>");
  });

  test("the node view shows the preview URL for a known key, and no src for an unknown one", () => {
    const view = blogEditor(
      `<figure><img data-key="${KEY}" alt="Dikenal" width="10" height="10"></figure><figure><img data-key="${OTHER_KEY}" alt="Asing" width="10" height="10"></figure>`,
    ).view;
    const images = Array.from(view.dom.querySelectorAll("img"));
    expect(images.map((img) => img.getAttribute("src"))).toEqual(["https://cdn.test/preview.webp", null]);
  });
});

describe("paste guard", () => {
  test("a pasted image this editor did not upload is removed, with a notice; text stays", () => {
    const registry = new BlogImageRegistry({ [KEY]: "https://cdn.test/preview.webp" });
    const onBlocked = vi.fn();
    registry.setOnBlocked(onBlocked);
    const instance = blogEditor("<p></p>", registry);
    instance.view.pasteHTML(`<p>teks</p><figure><img data-key="${OTHER_KEY}" alt="x" width="1" height="1"></figure><img src="https://evil.test/a.png" alt="y">`);
    expect(instance.getHTML()).not.toContain("<img");
    expect(instance.getHTML()).toContain("teks");
    expect(onBlocked).toHaveBeenCalledTimes(1);
  });

  test("this post's own image (cut and pasted inside the editor) is kept", () => {
    const registry = new BlogImageRegistry({ [KEY]: "https://cdn.test/preview.webp" });
    const onBlocked = vi.fn();
    registry.setOnBlocked(onBlocked);
    const instance = blogEditor("<p></p>", registry);
    instance.view.pasteHTML(`<figure><img data-key="${KEY}" alt="Milik sendiri" width="1" height="1"></figure>`);
    expect(instance.getHTML()).toContain(`data-key="${KEY}"`);
    expect(onBlocked).not.toHaveBeenCalled();
  });
});

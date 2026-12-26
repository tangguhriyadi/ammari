"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { Bold, Heading2, Heading3, ImagePlus, Italic, Link2, List, ListOrdered, Pencil, Trash2 } from "lucide-react";
import { EditorContent, useEditor, useEditorState, type AnyExtension, type Editor } from "@tiptap/react";
import { NodeSelection } from "@tiptap/pm/state";
import { Document } from "@tiptap/extension-document";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";
import { Bold as BoldExtension } from "@tiptap/extension-bold";
import { Italic as ItalicExtension } from "@tiptap/extension-italic";
import { BulletList } from "@tiptap/extension-bullet-list";
import { OrderedList } from "@tiptap/extension-ordered-list";
import { ListItem } from "@tiptap/extension-list-item";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Heading } from "@tiptap/extension-heading";
import { Label, FieldError, cn, useToast } from "@ammari/ui";
import { BlogImage, BlogImageRegistry, BlogLink, BlogPasteGuard, type BlogImageAttributes } from "./rich-text-blog-extensions";
import { ImageDialog, LinkDialog, type BodyImageUpload } from "./rich-text-blog-dialogs";

// docs/plans/storefront-cms.md ("Storefront description: rich-text editor + sanitization") —
// composed from individual extension packages, NOT @tiptap/starter-kit: StarterKit (TipTap v3)
// bundles far more than the plan's 9 allowed node/mark types (Heading, Blockquote, CodeBlock,
// HorizontalRule, Strike, inline Code, Link, Underline, ...), and every one of those would need
// to be explicitly turned back off via `.configure({ ... : false })`. Depending on only the
// extensions actually wanted means there is nothing to misconfigure — an extension that was
// never imported can never end up in the document, full stop. The server-side sanitizer
// (@ammari/content-sanitize) is still the real security boundary on save/render; this list is
// what keeps the EDITING experience itself matching "paragraphs, bold, italic, lists only" with
// no toolbar buttons or keyboard shortcuts for anything else to begin with.
const BASE_EXTENSIONS: AnyExtension[] = [Document, Paragraph, Text, BoldExtension, ItalicExtension, BulletList, OrderedList, ListItem, HardBreak];

// Phase 2 (docs/plans/storefront-cms.md, session 8) — info pages get ONE extra node beyond the
// storefront description's set: an H2 heading, `levels: [2]` only (no H3+ — see
// @ammari/content-sanitize's own doc comment on INFO_PAGE_ALLOWED_TAGS for the full reasoning).
// A second, parallel editor component was deliberately NOT built for this — the only difference
// between "the description editor" and "the info-page editor" is this one extra allowed node, so
// one component with an opt-in flag stays simpler than forking the whole file.
//
// The blog (docs/plans/blog.md §4.2) widens this with `headingLevels={[2, 3]}`, `allowLinks` and
// `allowImages` (rich-text-blog-extensions.ts), matched to sanitizeBlogPostHtml. Every flag is
// opt-in, so the description and info-page editors are unchanged.
export type HeadingLevel = 2 | 3;

function ToolbarButton({
  active,
  onClick,
  label,
  children,
  disabled,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      title={label}
      // The button itself is the >=44px touch target (iPhone/iPad Safari — no hover-only
      // affordance, no keyboard-shortcut-only path to any of these commands: every one is
      // reachable by tapping this button alone). preventDefault on mousedown keeps the editor's
      // focus and text selection from collapsing before the command runs; the command itself
      // runs on click, the one event keyboards and screen readers (VoiceOver, TalkBack) also send.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        "inline-flex size-11 shrink-0 items-center justify-center rounded-md border",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2",
        "disabled:pointer-events-none disabled:opacity-50",
        active ? "border-brand bg-brand/10 text-brand" : "border-neutral-300 bg-white text-neutral-700",
      )}
    >
      {children}
    </button>
  );
}

export interface RichTextEditorProps {
  id?: string;
  label: string;
  content: string;
  onChange: (html: string) => void;
  error?: string;
  disabled?: boolean;
  /** Info pages (docs/plans/storefront-cms.md Phase 2): an alias for `headingLevels={[2]}`. */
  allowHeading?: boolean;
  /** Heading nodes and toolbar buttons; the blog uses [2, 3]. */
  headingLevels?: HeadingLevel[];
  /** Blog only: `<a href>` with the blog href rule. */
  allowLinks?: boolean;
  /** Blog only: the figure/img/figcaption node and the "Foto" button. */
  allowImages?: boolean;
  /** Uploads a body image; null while the post is not saved yet (the button is disabled). */
  imageUpload?: BodyImageUpload | null;
  /** Shown next to the disabled "Foto" button while `imageUpload` is null. */
  imagesDisabledHint?: string;
  /** Preview URLs of the images already in `content`, by storage key (server-built). */
  imagePreviewUrls?: Record<string, string>;
  "data-testid"?: string;
}

/** TipTap's contentEditable-based editor, restricted to paragraphs/bold/italic/bulleted+numbered
 * lists, plus opt-in headings, links and images. Never bundled into apps/web: the storefront only
 * ever renders the already-sanitized HTML string via a plain safe-render helper, with no editor
 * code at all. */
export function RichTextEditor({
  id,
  label,
  content,
  onChange,
  error,
  disabled,
  allowHeading,
  headingLevels,
  allowLinks = false,
  allowImages = false,
  imageUpload = null,
  imagesDisabledHint,
  imagePreviewUrls,
  ...props
}: RichTextEditorProps) {
  const autoId = useId();
  const editorId = id ?? autoId;
  const errorId = `${editorId}-error`;
  const toast = useToast();
  const levels = useMemo<HeadingLevel[]>(() => headingLevels ?? (allowHeading ? [2] : []), [headingLevels, allowHeading]);
  const levelsKey = levels.join(",");
  // Keys the editor can show (and accept on paste): the post's saved images plus this session's
  // uploads. Read by the image node view and the paste guard when they run, never during render.
  const [registry] = useState(() => new BlogImageRegistry(imagePreviewUrls ?? {}));
  useEffect(() => {
    registry.setOnBlocked(() => toast.error("Foto tidak bisa ditempel. Unggah foto lewat tombol Foto."));
  }, [registry, toast]);

  const extensions = useMemo(() => {
    const list: AnyExtension[] = [...BASE_EXTENSIONS];
    const headingList = levelsKey ? (levelsKey.split(",").map(Number) as HeadingLevel[]) : [];
    if (headingList.length > 0) list.push(Heading.configure({ levels: headingList }));
    if (allowLinks) list.push(BlogLink);
    if (allowImages) {
      list.push(
        BlogImage.configure({ resolvePreviewUrl: (key) => registry.previewUrl(key) }),
        BlogPasteGuard.configure({ isKnownImageKey: (key) => registry.previewUrl(key) !== null, onBlocked: () => registry.blocked() }),
      );
    }
    return list;
  }, [levelsKey, allowLinks, allowImages, registry]);

  const labelId = `${editorId}-label`;
  const editor = useEditor({
    extensions,
    content,
    editable: !disabled,
    immediatelyRender: false,
    onUpdate: ({ editor: updatedEditor }) => onChange(updatedEditor.getHTML()),
    editorProps: {
      // The contenteditable itself is the textbox: named by the label, described by the error.
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-labelledby": labelId,
        ...(error ? { "aria-invalid": "true", "aria-describedby": errorId } : {}),
      },
    },
  });
  // useEditor applies only the first `editable`: later changes go through setEditable.
  useEffect(() => {
    if (editor && !editor.isDestroyed && editor.isEditable === Boolean(disabled)) editor.setEditable(!disabled);
  }, [editor, disabled]);

  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [imageDialog, setImageDialog] = useState<{ initial: BlogImageAttributes | null } | null>(null);

  function selectedImage(): BlogImageAttributes | null {
    const selection = editor?.state.selection;
    return selection instanceof NodeSelection && selection.node.type.name === "blogImage" ? (selection.node.attrs as BlogImageAttributes) : null;
  }

  function submitLink(href: string) {
    setLinkDialogOpen(false);
    if (!editor) return;
    const chain = editor.chain().focus().extendMarkRange("link");
    if (href === "") {
      chain.unsetMark("link").run();
    } else if (editor.state.selection.empty && !editor.isActive("link")) {
      chain.insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] }).run();
    } else {
      chain.setMark("link", { href }).run();
    }
  }

  function submitImage(attrs: BlogImageAttributes, previewUrl: string | null) {
    const editing = imageDialog?.initial !== null && imageDialog?.initial !== undefined;
    setImageDialog(null);
    if (!editor) return;
    if (previewUrl) registry.add(attrs.key, previewUrl);
    if (editing) editor.chain().focus().updateAttributes("blogImage", { alt: attrs.alt, caption: attrs.caption }).run();
    else editor.chain().focus().insertContent({ type: "blogImage", attrs }).run();
  }

  return (
    <div className="flex flex-col gap-1.5">
      {label && (
        <Label id={labelId} htmlFor={editorId}>
          {label}
        </Label>
      )}
      <div className={cn("rounded-md border border-neutral-500", error && "border-danger-700")}>
        <Toolbar
          editor={editor}
          disabled={Boolean(disabled)}
          levels={levels}
          allowLinks={allowLinks}
          allowImages={allowImages}
          imagesEnabled={imageUpload !== null && !disabled}
          onLink={() => setLinkDialogOpen(true)}
          onAddImage={() => setImageDialog({ initial: null })}
          onEditImage={() => {
            const image = selectedImage();
            if (image) setImageDialog({ initial: image });
          }}
        />
        {allowImages && imageUpload === null && imagesDisabledHint && (
          <p className="border-b border-neutral-200 px-3 py-1.5 text-sm text-neutral-600" data-testid="rich-text-images-disabled">
            {imagesDisabledHint}
          </p>
        )}
        <EditorContent
          id={editorId}
          editor={editor}
          data-testid={props["data-testid"]}
          className={cn(
            "min-h-32 px-3 py-2 text-base text-neutral-900",
            "[&_.ProseMirror]:min-h-28 [&_.ProseMirror]:outline-none",
            "[&_.ProseMirror_h2]:text-lg [&_.ProseMirror_h2]:font-semibold",
            "[&_.ProseMirror_h3]:text-base [&_.ProseMirror_h3]:font-semibold",
            "[&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:pl-5",
            "[&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:pl-5",
            "[&_.ProseMirror_a]:text-brand [&_.ProseMirror_a]:underline",
            "[&_.ProseMirror_figure]:my-3 [&_.ProseMirror_figure_img]:h-auto [&_.ProseMirror_figure_img]:max-w-full [&_.ProseMirror_figure_img]:rounded-md [&_.ProseMirror_figure_img]:bg-neutral-100",
            "[&_.ProseMirror_figcaption]:mt-1 [&_.ProseMirror_figcaption]:text-sm [&_.ProseMirror_figcaption]:text-neutral-600",
            "[&_.ProseMirror-selectednode]:outline-2 [&_.ProseMirror-selectednode]:outline-brand",
          )}
        />
      </div>
      {error && <FieldError id={errorId}>{error}</FieldError>}
      {linkDialogOpen && (
        <LinkDialog
          open
          initialHref={(editor?.getAttributes("link").href as string | undefined) ?? ""}
          onOpenChange={(open) => {
            setLinkDialogOpen(open);
            // Cancelled: back to where the writer was (a submit focuses the editor itself).
            if (!open) editor?.commands.focus();
          }}
          onSubmit={submitLink}
        />
      )}
      {imageDialog && (
        <ImageDialog
          open
          initial={imageDialog.initial}
          upload={imageUpload}
          onOpenChange={(open) => {
            if (open) return;
            setImageDialog(null);
            editor?.commands.focus();
          }}
          onSubmit={submitImage}
        />
      )}
    </div>
  );
}

function Toolbar({
  editor,
  disabled,
  levels,
  allowLinks,
  allowImages,
  imagesEnabled,
  onLink,
  onAddImage,
  onEditImage,
}: {
  editor: Editor | null;
  disabled: boolean;
  levels: HeadingLevel[];
  allowLinks: boolean;
  allowImages: boolean;
  imagesEnabled: boolean;
  onLink: () => void;
  onAddImage: () => void;
  onEditImage: () => void;
}) {
  // TipTap 3 does not re-render on every transaction by default: this subscribes the toolbar to
  // exactly the state its buttons show.
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      h2: current?.isActive("heading", { level: 2 }) ?? false,
      h3: current?.isActive("heading", { level: 3 }) ?? false,
      bold: current?.isActive("bold") ?? false,
      italic: current?.isActive("italic") ?? false,
      bulletList: current?.isActive("bulletList") ?? false,
      orderedList: current?.isActive("orderedList") ?? false,
      link: current?.isActive("link") ?? false,
      image: current ? current.state.selection instanceof NodeSelection && current.state.selection.node.type.name === "blogImage" : false,
    }),
  });
  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-neutral-200 p-1">
      {levels.includes(2) && (
        <ToolbarButton disabled={disabled} label="Judul bagian (H2)" active={state?.h2 ?? false} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}>
          <Heading2 className="size-4" aria-hidden="true" />
        </ToolbarButton>
      )}
      {levels.includes(3) && (
        <ToolbarButton disabled={disabled} label="Subjudul (H3)" active={state?.h3 ?? false} onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}>
          <Heading3 className="size-4" aria-hidden="true" />
        </ToolbarButton>
      )}
      <ToolbarButton disabled={disabled} label="Tebal" active={state?.bold ?? false} onClick={() => editor?.chain().focus().toggleBold().run()}>
        <Bold className="size-4" aria-hidden="true" />
      </ToolbarButton>
      <ToolbarButton disabled={disabled} label="Miring" active={state?.italic ?? false} onClick={() => editor?.chain().focus().toggleItalic().run()}>
        <Italic className="size-4" aria-hidden="true" />
      </ToolbarButton>
      <ToolbarButton disabled={disabled} label="Daftar bullet" active={state?.bulletList ?? false} onClick={() => editor?.chain().focus().toggleBulletList().run()}>
        <List className="size-4" aria-hidden="true" />
      </ToolbarButton>
      <ToolbarButton disabled={disabled} label="Daftar bernomor" active={state?.orderedList ?? false} onClick={() => editor?.chain().focus().toggleOrderedList().run()}>
        <ListOrdered className="size-4" aria-hidden="true" />
      </ToolbarButton>
      {allowLinks && (
        <ToolbarButton label="Tautan" active={state?.link ?? false} onClick={onLink} disabled={disabled || state?.image}>
          <Link2 className="size-4" aria-hidden="true" />
        </ToolbarButton>
      )}
      {allowImages && (
        <ToolbarButton label="Foto" active={false} onClick={onAddImage} disabled={disabled || !imagesEnabled}>
          <ImagePlus className="size-4" aria-hidden="true" />
        </ToolbarButton>
      )}
      {allowImages && state?.image && (
        <>
          <ToolbarButton disabled={disabled} label="Ubah keterangan foto" active={false} onClick={onEditImage}>
            <Pencil className="size-4" aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton disabled={disabled} label="Hapus foto" active={false} onClick={() => editor?.chain().focus().deleteSelection().run()}>
            <Trash2 className="size-4" aria-hidden="true" />
          </ToolbarButton>
        </>
      )}
    </div>
  );
}

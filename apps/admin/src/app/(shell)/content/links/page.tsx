import { PageHeader, Breadcrumb } from "@ammari/ui";
import { requirePermission } from "@/lib/auth/require-permission";
import { getLinkPageEditorState } from "@/lib/content/link-page";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { LinkPageForm } from "./_components/link-page-form";

/** Konten > Halaman Link: the buttons of the public /links page (link in bio). */
export default async function ContentLinkPage() {
  await requirePermission("content.manage");
  const state = await getLinkPageEditorState();

  return (
    <>
      <Breadcrumb items={[...rootCrumbs("/content"), { label: "Halaman Link" }]} />
      <PageHeader title="Halaman Link" description="Tombol di halaman /links, untuk dipasang di bio Instagram dan TikTok." />
      <LinkPageForm initialButtons={state.buttons} neverSaved={state.neverSaved} initialUnpublished={state.hasUnpublishedChanges} />
    </>
  );
}

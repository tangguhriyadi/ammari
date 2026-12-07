import { PageHeader, Breadcrumb } from "@ammari/ui";
import { requirePermission } from "@/lib/auth/require-permission";
import { getStoreSettings } from "@/lib/content/store-settings";
import { shareImagePreviewUrl } from "@/lib/content/share-image";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { StoreSettingsForm } from "./_components/store-settings-form";

export default async function ContentSettingsPage() {
  await requirePermission("content.manage");
  const settings = await getStoreSettings();

  return (
    <>
      <Breadcrumb items={rootCrumbs("/content/settings")} />
      <PageHeader
        title="Pengaturan Toko"
        description="Kontak toko, akun resmi, bar pengumuman, serta judul, deskripsi dan gambar beranda toko online. Simpan langsung tayang."
      />
      <StoreSettingsForm
        initialValues={{
          whatsappNumber: settings.whatsappNumber ?? "",
          supportEmail: settings.supportEmail ?? "",
          businessAddress: settings.businessAddress ?? "",
          returnPolicySummary: settings.returnPolicySummary ?? "",
          announcementBarEnabled: settings.announcementBarEnabled,
          announcementBarText: settings.announcementBarText ?? "",
          homepageMetaTitle: settings.homepageMetaTitle ?? "",
          homepageMetaDescription: settings.homepageMetaDescription ?? "",
          socialTiktokUrl: settings.socialTiktokUrl ?? "",
          socialInstagramUrl: settings.socialInstagramUrl ?? "",
          socialShopeeUrl: settings.socialShopeeUrl ?? "",
          socialFacebookUrl: settings.socialFacebookUrl ?? "",
          socialYoutubeUrl: settings.socialYoutubeUrl ?? "",
          shareImageKey: settings.shareImageKey ?? "",
        }}
        initialShareImagePreviewUrl={settings.shareImageKey ? shareImagePreviewUrl(settings.shareImageKey) : null}
      />
    </>
  );
}

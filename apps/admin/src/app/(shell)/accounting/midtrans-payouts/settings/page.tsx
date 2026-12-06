import { Breadcrumb, PageHeader } from "@ammari/ui";
import { requireAllPermissions } from "@/lib/auth/require-all-permissions";
import { getMidtransPayoutSettings } from "@/lib/accounting/midtrans-payout-queries";
import { rootCrumbs } from "@/lib/nav/breadcrumb";
import { PayoutSettingsForm } from "../_components/settings-form";

// "Pengaturan rekening tujuan" (docs/plans/midtrans-payout-email.md §7, §8): what check c4 compares each payout
// email's destination with. accounting.manage; every change is in Log Aktivitas with the old and new value.

export default async function MidtransPayoutSettingsPage() {
  await requireAllPermissions(["accounting.view", "accounting.manage"]);
  const settings = await getMidtransPayoutSettings();
  return (
    <>
      <Breadcrumb items={[...rootCrumbs("/accounting/midtrans-payouts"), { label: "Rekening tujuan" }]} />
      <PageHeader
        title="Pengaturan rekening tujuan"
        description="Rekening Bank Ammari seperti tertulis di email payout. Payout yang rekening tujuannya berbeda ditahan untuk dicek."
      />
      <PayoutSettingsForm initial={settings} />
    </>
  );
}

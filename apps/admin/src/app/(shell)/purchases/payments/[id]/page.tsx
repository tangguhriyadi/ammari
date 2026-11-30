import { PaymentDetail } from "@/components/supplier-payments/payment-detail";

export default async function PurchasePaymentPage({ params }: { params: Promise<{ id: string }> }) {
  return <PaymentDetail id={(await params).id} documentType="purchase" />;
}

import { PaymentDetail } from "@/components/supplier-payments/payment-detail";

export default async function BatchPaymentPage({ params }: { params: Promise<{ id: string }> }) {
  return <PaymentDetail id={(await params).id} documentType="production_batch" />;
}

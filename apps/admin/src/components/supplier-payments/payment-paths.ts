// A payment's page lives under the menu of the document it settles (client-safe).

export type PaymentDocumentType = "purchase" | "production_batch";

export const PAYMENT_DOCUMENT_BASE_PATHS = { purchase: "/purchases", production_batch: "/production" } as const;

export function paymentDetailPath(documentType: PaymentDocumentType, paymentId: string): string {
  return `${PAYMENT_DOCUMENT_BASE_PATHS[documentType]}/payments/${paymentId}`;
}

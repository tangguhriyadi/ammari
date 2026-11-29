// @ammari/accounting: the double-entry ledger's posting service (docs/plans/accounting.md §2).
// This entry point is pure (no database): journal validation, the D-14 purchase guard, Jakarta
// period dates, the posting rules and the runner's decision logic. The database runner lives in
// "@ammari/accounting/runner" (server-only).
// Never imported by @ammari/commerce (the ledger is derived; no existing write path calls it).

export { isBalancedJournal, journalLinesProblems, MAX_JOURNAL_MEMO_LENGTH, type JournalLineDraft, type JournalLinesProblem } from "./journal";
export { isExpenseLikeAccountType, isPurchaseSideSource, purchaseGuardViolations, type JournalSourceKey, type PurchaseGuardOptions } from "./purchase-guard";
export { bookSegmentOf, crossesCutover, resolveReportRange, segmentStartOf, type BookSegment, type ReportRange } from "./books";
export { POSTING_START_DATE, isCalendarDate, jakartaDateOf, monthEndOf, monthStartOf, nextMonthStart, postingDateFor } from "./dates";
export { comparableActiveHash, decideAction, guardHold, journalContentHash, planEvent, type GuardHold, type KeyAction, type PlannedOutcome } from "./plan";
export {
  PostingIssueError,
  negateOutcome,
  resolveOrIssue,
  type AccountInfo,
  type PostingContext,
  type PostingEvent,
  type PostingKey,
  type PostingOutcome,
  type PostingRule,
} from "./rules/types";
export { EXPENSE_RULE_VERSION, EXPENSE_SOURCE_TYPE, expenseRule, expensePaidOutcome, type ExpenseSnapshot } from "./rules/expenses";
export {
  PAID_FROM_MISSING_ISSUE,
  UNMAPPED_PAID_FROM_ISSUE,
  UNMAPPED_RECEIVED_INTO_ISSUE,
  ownerFundsAccount,
  paidFromSide,
  receivedIntoAccount,
  type FundingSide,
} from "./rules/funding";
export {
  LEGACY_PURCHASE_EVENT,
  LEGACY_PURCHASE_RULE_VERSION,
  LEGACY_PURCHASE_VALUE_INVALID_ISSUE,
  LEGACY_PURCHASE_VOID_EVENT,
  legacyPurchaseEvents,
  legacyPurchaseOutcome,
  legacyPurchaseRule,
  legacySourceType,
  type LegacyPurchaseSnapshot,
} from "./rules/legacy-purchases";
export {
  DEFECT_MOVEMENT_SOURCE_TYPE,
  GOODS_RECEIPT_ITEM_SOURCE_TYPE,
  PURCHASE_CHAIN_RULE_VERSION,
  PURCHASE_SOURCE_TYPE,
  isTerminalPurchaseStatus,
  positionFor,
  purchaseChainEvents,
  purchaseChainRule,
  replayPurchaseChain,
  stepKey,
  type ChainResult,
  type ChainState,
  type PositionDelta,
  type StepResult,
  type PurchaseDefectReturnSnapshot,
  type PurchaseDocumentSnapshot,
  type PurchasePaymentSnapshot,
  type PurchaseReceiptItemSnapshot,
} from "./rules/purchases";
export {
  ACCESSORY_MOVEMENT_SOURCE_TYPE,
  FABRIC_MOVEMENT_SOURCE_TYPE,
  adjustmentExpenseKey,
  markReclassifications,
  rawMaterialAdjustmentOutcome,
  rawMaterialAdjustmentRule,
  type RawMaterialKind,
  type RawMaterialMovementSnapshot,
} from "./rules/raw-materials";
export {
  PRODUCTION_BATCH_SOURCE_TYPE,
  PRODUCTION_CHAIN_RULE_VERSION,
  batchCost,
  batchEndDate,
  batchWipAsOf,
  batchWipBeforeClose,
  isEndedReceiptStatus,
  productionChainEvents,
  productionChainRule,
  productionStepKey,
  replayProductionChain,
  type PositionChange,
  type ProductionBatchSnapshot,
  type ProductionChainResult,
  type ProductionCostLineSnapshot,
  type ProductionDefectReturnSnapshot,
  type ProductionLegacyStockSnapshot,
  type ProductionPaymentSnapshot,
  type ProductionReceiptItemSnapshot,
} from "./rules/production";
export {
  STOCK_MOVEMENT_SOURCE_TYPE,
  defectDisposalOutcome,
  defectDisposalRule,
  finishedGoodsAdjustmentOutcome,
  finishedGoodsAdjustmentRule,
  type DefectDisposalSnapshot,
  type FinishedGoodsAdjustmentSnapshot,
} from "./rules/inventory";
export {
  MARKETPLACE_SHIP_DATE_MISSING_ISSUE,
  ORDER_SOURCE_TYPE,
  PAYMENT_CHARGEBACK_ISSUE,
  PAYMENT_GATEWAY_FEE_COMPONENT,
  PAYMENT_SOURCE_TYPE,
  SALES_RULE_VERSION,
  SHIPMENT_SOURCE_TYPE,
  depositAtCancel,
  gatewayRefundAt,
  isPaidPayment,
  orderKey,
  orderKind,
  orderSaleValue,
  paidAfterCancel,
  recognitionDate,
  refundParts,
  salesEvents,
  salesRule,
  shipmentChargeOutcome,
  type OrderChannelFeeSnapshot,
  type OrderKind,
  type OrderPaymentSnapshot,
  type OrderShipmentSnapshot,
  type OrderSnapshot,
  type OrderStockMovementSnapshot,
} from "./rules/sales";
export {
  ORDER_CHANNEL_FEE_SOURCE_TYPE,
  ORDER_SETTLEMENT_SOURCE_TYPE,
  mdrOutcome,
  mdrRule,
  midtransSettlementRule,
  settlementOutcome,
  type MdrFeeSnapshot,
  type MdrSource,
  type MidtransSettlementSnapshot,
} from "./rules/midtrans";
export {
  MARKETPLACE_REFUND_NOT_MARKETPLACE_ISSUE,
  MARKETPLACE_REFUND_NOT_SHIPPED_ISSUE,
  MARKETPLACE_REFUND_ORDER_UNDONE_ISSUE,
  MARKETPLACE_REFUND_RULE_VERSION,
  MARKETPLACE_REFUND_SOURCE_TYPE,
  marketplaceRefundEvents,
  marketplaceRefundRule,
  type MarketplaceRefundSnapshot,
} from "./rules/marketplace-refunds";
export {
  TIKTOK_ADJUSTMENT_MAPPING_PREFIX,
  TIKTOK_ADJUSTMENT_RULE_VERSION,
  TIKTOK_ADJUSTMENT_UNMAPPED_ISSUE,
  TIKTOK_PAYOUT_MAPPING_KEY,
  TIKTOK_PAYOUT_PAID_STATUS,
  TIKTOK_PAYOUT_RULE_VERSION,
  TIKTOK_PAYOUT_SOURCE_TYPE,
  TIKTOK_PAYOUT_UNREADABLE_ISSUE,
  TIKTOK_SOURCE_ID_TOO_LONG_ISSUE,
  TIKTOK_STATEMENT_HELD_ISSUE,
  TIKTOK_STATEMENT_TRANSACTION_SOURCE_TYPE,
  UNMAPPED_TIKTOK_PAYOUT_ISSUE,
  isTikTokAdsAdjustmentType,
  tiktokAdjustmentEvents,
  tiktokAdjustmentMappingKey,
  tiktokAdjustmentRule,
  tiktokAdjustmentTypeOfKey,
  tiktokPayoutEvents,
  tiktokPayoutRule,
  type TikTokAdjustmentSnapshot,
  type TikTokPayoutSnapshot,
} from "./rules/tiktok-finance";
export { orderAccountMovements, type OrderAccountMovements } from "./sales-balances";
export { SUPPLIER_PAYMENT_SOURCE_TYPE, supplierPaymentRule, supplierPaymentPaidOutcome, type SupplierPaymentSnapshot } from "./rules/supplier-payments";
export {
  MANUAL_PAYMENT_MISSING_ISSUE,
  cashMethodMappingKey,
  isManualPaymentOrder,
  manualOrderMoneyIn,
  suggestedCashAccountFor,
  type ManualPaymentRecord,
} from "./rules/manual-orders";
export {
  accountCodeMatchesType,
  accountTypesForCode,
  isAccountCode,
  isCashBankAccountCode,
  isInventoryAccountCode,
  mappingFamily,
  mappingTargetProblem,
  TIKTOK_SELLER_BALANCE_SYSTEM_KEY,
  type MappingFamily,
  type MappingTargetAccount,
  type MappingTargetProblem,
} from "./mapping-rules";
export {
  FIXED_ASSET_RULE_VERSION,
  FIXED_ASSET_SOURCE_TYPE,
  accumulatedAtDisposal,
  bookValueAt,
  depreciatedMonths,
  depreciationEvent,
  depreciationSchedule,
  fixedAssetEvents,
  fixedAssetRule,
  type DepreciationMonth,
  type FixedAssetSnapshot,
} from "./rules/fixed-assets";
export {
  PERIOD_CLOSE_SOURCE_TYPES,
  PPH_FINAL_RULE_VERSION,
  PPH_FINAL_SOURCE_ID,
  PPH_FINAL_SOURCE_TYPE,
  PROFIT_AND_LOSS_ACCOUNT_TYPES,
  YEAR_CLOSE_SOURCE_EVENT,
  YEAR_CLOSE_SOURCE_TYPE,
  pphFinalLines,
  pphFinalSourceEvent,
  pphFinalWarning,
  proposePphFinal,
  taxSettingFor,
  yearEndClosingLines,
  type ClosingBalance,
  type PphFinalProposal,
  type PphTaxSetting,
} from "./period-close";
export { ENGINE_ENTRY_KINDS, type EngineEntryKind } from "./rules/types";

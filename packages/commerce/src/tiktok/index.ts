import "server-only";

// TikTok Shop write paths (docs/plans/tiktok-shop-integration.md §2): the connection, OAuth state and
// tokens (T2), the webhook inbox (T3), the order read side: snapshots, projection, SKU mapping, the
// sync run and its dry-run preview (T4), applying orders to admin orders and stock behind the kill
// switch (T5), cancellations and returns (T6), and the finance read side: statements, estimates, fee
// lines into order_channel_fees, payouts (T7), the backfill from 1 Dec 2026 in enrich mode (T9), and the
// stock sync: the listing read and preview (S1) and the push to TikTok (S2).

export {
  consumeTikTokOAuthState,
  createTikTokOAuthState,
  deauthorizeTikTokShop,
  disconnectTikTokShop,
  getTikTokConnectionView,
  loadTikTokCredentials,
  recordTikTokExpiryWarning,
  refreshTikTokToken,
  saveTikTokConnection,
  tiktokAuthErrorRefresher,
  tiktokErrorCode,
  type RefreshTikTokTokenDeps,
  type RefreshTikTokTokenOptions,
  type RefreshTikTokTokenOutcome,
  type SaveTikTokConnectionInput,
  type SaveTikTokConnectionResult,
  type TikTokConnectionView,
  type TikTokCredentials,
  type TikTokCredentialsResult,
  type TikTokReauthReason,
} from "./connection";
export {
  RETURN_RECEIVED_MESSAGES,
  TIKTOK_AFTER_SALE_RECHECK_LIMIT,
  applyTikTokAfterSale,
  ingestTikTokAfterSale,
  listTikTokAfterSalesToApply,
  receiveMarketplaceReturn,
  type ApplyTikTokAfterSaleResult,
  type IngestTikTokAfterSaleResult,
} from "./after-sale";
export {
  TIKTOK_RESPONSE_WINDOW_MS,
  decideTikTokAfterSale,
  tiktokAfterSaleFlags,
  tiktokAfterSaleIsFinal,
  tiktokAfterSaleResponseDue,
  type AfterSaleDecideInput,
  type AfterSaleDecision,
} from "./after-sale-rules";
export {
  TIKTOK_BACKFILL_PREVIEW_LIMIT,
  confirmTikTokBackfill,
  getTikTokBackfillPreview,
  getTikTokBackfillView,
  normalizeTikTokOrderNo,
  startTikTokBackfill,
  type ConfirmTikTokBackfillResult,
  type StartTikTokBackfillResult,
  type TikTokBackfillCreateRow,
  type TikTokBackfillEnrichRow,
  type TikTokBackfillPreview,
  type TikTokBackfillView,
} from "./backfill";
export { tiktokBackfillRange } from "./backfill-windows";
export {
  TIKTOK_MAX_SKUS_PER_PRODUCT,
  TIKTOK_STOCK_PREVIEW_LIMIT,
  finishTikTokListingPass,
  getTikTokStockSyncPreview,
  loadTikTokTargetInputs,
  setTikTokStockSync,
  storeTikTokListingProduct,
  tiktokStockSyncEnabled,
  tiktokTargetFor,
  type SetTikTokStockSyncResult,
  type TikTokStockPreview,
  type TikTokStockPreviewRow,
  type TikTokStockPreviewState,
} from "./stock-sync";
export {
  TIKTOK_STOCK_HEALTH_FAILED_LIMIT,
  TIKTOK_STOCK_PUSH_SCOPE,
  TIKTOK_STOCK_RECONCILE_EVERY_MS,
  emptyTikTokStockPushCounts,
  getTikTokStockPushHealth,
  retryRefusedTikTokStockPushes,
  tiktokStockPushGate,
  type TikTokStockPushCounts,
  type TikTokStockPushFailedRow,
  type TikTokStockPushGate,
  type TikTokStockPushHealth,
  type TikTokStockPushSkip,
} from "./stock-push";
export {
  TIKTOK_STOCK_LISTING_MAX_AGE_MS,
  decideTikTokSkuPush,
  planTikTokProductPush,
  tiktokStockPushBackoffMs,
  tiktokStockPushErrorAction,
  type TikTokPushHoldReason,
  type TikTokPushRefusal,
} from "./stock-push-rules";
export { createTikTokStockPushScheduler, type TikTokStockPushRequest } from "./stock-push-runner";
export {
  TIKTOK_MAX_STOCK_QUANTITY,
  TIKTOK_STOCK_UPDATABLE_STATUSES,
  classifyTikTokListingSku,
  computeTikTokTargetQuantity,
  tiktokHeldOrderQuantities,
  type TikTokTargetHoldReason,
} from "./stock-sync-rules";
export {
  applyTikTokOrder,
  listTikTokOrdersToApply,
  setTikTokOrdersApply,
  tiktokOrdersApplyEnabled,
  type ApplyTikTokOrderOptions,
  type ApplyTikTokOrderResult,
  type SetTikTokOrdersApplyResult,
} from "./apply";
export {
  TIKTOK_PACKING_HOLD_MS,
  decideTikTokOrder,
  formatJakartaTime,
  tiktokPackingRefusal,
  tiktokPackingState,
  tiktokReadyToShip,
  type TikTokDecision,
  type TikTokGateInput,
  type TikTokPackingState,
} from "./apply-rules";
export { FAKE_TIKTOK_GOOD_CODE, FAKE_TIKTOK_SHOP } from "./fake";
export {
  getTikTokPayoutStatementLinks,
  listTikTokOrderFeesToRebuild,
  listTikTokOrdersWithPendingFees,
  rebuildTikTokOrderFees,
  storeTikTokOrderTransactions,
  storeTikTokPayout,
  storeTikTokStatement,
  storeTikTokStatementTransactions,
  storeTikTokUnsettledTransaction,
  type RebuildTikTokOrderFeesResult,
  type TikTokPayoutStatementLink,
} from "./finance";
export {
  TIKTOK_FEE_COST_SIGN,
  TIKTOK_FEE_TYPE_COMPONENTS,
  TIKTOK_ORDER_TRANSACTION_TYPES,
  checkTikTokStatementSum,
  checkTikTokTransactionFeeSums,
  decideTikTokOrderFees,
  tiktokFeeComponent,
  tiktokFeeKey,
  type TikTokFeeComponents,
  type TikTokFeeEvidence,
  type TikTokOrderFeeDecision,
} from "./finance-rules";
export { TIKTOK_FINANCE_INITIAL_LOOKBACK_MS, TIKTOK_FINANCE_MIN_LOOKBACK_MS, TIKTOK_FINANCE_REOPEN_MAX_MS, TIKTOK_FINANCE_SLICE_MS, planTikTokFinanceWindows } from "./finance-windows";
export {
  TIKTOK_ORDER_PREVIEW_LIMIT,
  TIKTOK_ORDER_STATUSES,
  listTikTokOrderPreviews,
  previewTikTokOrder,
  tiktokMoneyProblem,
  type TikTokOrderPreview,
  type TikTokOrderPreviewRow,
  type TikTokPreviewInput,
  type TikTokPreviewOutcome,
} from "./order-preview";
export {
  TIKTOK_BUYER_MESSAGE_RETENTION_MS,
  TIKTOK_TERMINAL_STATUSES,
  ingestTikTokOrder,
  normalizeTikTokSellerSku,
  tiktokBuyerMessagePurgeAfter,
  type IngestTikTokOrderResult,
} from "./order-store";
export {
  TIKTOK_POLL_INITIAL_LOOKBACK_MS,
  TIKTOK_POLL_LAG_MS,
  TIKTOK_POLL_OVERLAP_MS,
  TIKTOK_POLL_SLICE_MS,
  planTikTokPollWindows,
  type TikTokPollCursor,
  type TikTokPollWindow,
} from "./order-windows";
export {
  listTikTokSkuMappings,
  listUnmappedTikTokSkus,
  mapTikTokSku,
  unmapTikTokSku,
  type MapTikTokSkuResult,
  type TikTokSkuMappingView,
  type UnmapTikTokSkuResult,
  type UnmappedTikTokSku,
} from "./sku-mappings";
export {
  TIKTOK_FINANCE_EVERY_MS,
  TIKTOK_FINANCE_SCOPE,
  TIKTOK_SYNC_BUDGET_MS,
  TIKTOK_WEBHOOK_DRAIN_BUDGET_MS,
  TIKTOK_STOCK_PUSH_NOW_BUDGET_MS,
  drainTikTokWebhookOrderEvent,
  pushTikTokStockNow,
  runTikTokSync,
  type DrainTikTokWebhookEventResult,
  type TikTokAfterSaleCounts,
  type TikTokApplyCounts,
  type TikTokFinanceCounts,
  type TikTokSyncDeps,
  type TikTokSyncSummary,
} from "./sync";
export { tiktokRuntimeFromEnv, type TikTokRuntime, type TikTokRuntimeOptions, type TikTokRuntimeResult } from "./runtime";
export {
  TIKTOK_OAUTH_STATE_TTL_MS,
  TIKTOK_REAUTH_WARNING_MS,
  TIKTOK_REFRESH_WHEN_LEFT_MS,
  tiktokConnectionBanner,
  tiktokRefreshDue,
  type TikTokBanner,
  type TikTokBannerInput,
} from "./status";
export {
  TIKTOK_WEBHOOK_ALLOWLIST,
  TIKTOK_WEBHOOK_MAX_ATTEMPTS,
  TIKTOK_WEBHOOK_MAX_BODY_BYTES,
  TIKTOK_WEBHOOK_TOPICS,
  parseTikTokWebhookBody,
  processDueTikTokConnectionEvents,
  processTikTokWebhookEvent,
  recordTikTokWebhookEvent,
  tiktokWebhookInitialStatus,
  tiktokWebhookRetryDelayMs,
  touchTikTokLastWebhook,
  type ParseTikTokWebhookResult,
  type ProcessTikTokWebhookResult,
  type RecordTikTokWebhookResult,
  type TikTokWebhookEvent,
} from "./webhook";

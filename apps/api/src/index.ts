export { MerchantCallbacks } from './merchant/callbacks';
import { type ApiWorkerEnv, createApiApp, evaluateActiveFxRateAlerts } from './app';
export { ClaimReturns } from './approval/claim-expiry';
export { CctpTransfers } from './cctp-transfers';
import { PaymentWatcher } from './approval/payment-checks';
export { WalletEvents } from './wallet-events';
export { MerchantReports } from './merchant/reports';

const app = createApiApp();

export class PaymentChecks extends PaymentWatcher<ApiWorkerEnv> {
  protected readonly check = app.runPaymentCheck;
}

export { app, createApiApp, evaluateActiveFxRateAlerts };
export type {
  ApiAppType,
  ApiWorkerEnv,
  CodeModeProviderConfig,
  CreateApiAppDeps,
  EvaluatedFxRateAlertOutcome,
  EvaluateFxRateAlertsInput,
  EvaluateFxRateAlertsResult,
  ServiceBindingFetcher,
} from './app';
export {
  assertFiatCustomerCopy,
  createWalletApprovalApp,
  getApprovalHealthPayload,
  mountApprovalRoutes,
  type WalletApprovalEnv,
} from './approval/routes';
export {
  type LiveCustomerBalancesResult,
  parseLiveRpcFlag,
  resolveLiveCustomerBalances,
  type ResolveLiveCustomerBalancesInput,
} from './balances';
export {
  buildClassificationRegistries,
  type CashflowWebhookBatchSummary,
  type ClassificationRegistries,
  ingestOnchainTransferEvent,
  type IngestOnchainTransferEventInput,
  type IngestOnchainTransferEventResult,
  type MerchantTxHint,
  type ProcessCashflowWebhookBatchInput,
  processGoldskyCashflowWebhookBatch,
  processStellarSacCashflowWebhookBatch,
  readCustomerWalletInsights,
  type ReadCustomerWalletInsightsInput,
  type ReadCustomerWalletInsightsResult,
  recordMerchantPaymentCashflow,
  recordMerchantRefundCashflow,
  recordProtocolCashflowEvent,
  type RecordProtocolCashflowEventInput,
  toCashflowNetwork,
} from './cashflow';
export { createDiditKycClient, type DiditFetch, signDiditWebhookV2 } from './didit';
export { createMcpApp, getMcpHealthPayload, type McpRouteEnv, mountMcpRoutes } from './mcp/routes';
export {
  createMerchantApp,
  getMerchantHealthPayload,
  type MerchantHealthPayload,
  type MerchantWorkerEnv,
  mountMerchantRoutes,
} from './merchant/routes';
export {
  createRampApp,
  getRampHealthPayload,
  mountRampRoutes,
  type RampWorkerEnv,
} from './ramp/routes';
export {
  buildSettlementReceiptImageInput,
  type BuildSettlementReceiptImageInputParams,
  deliverSettlementReceiptNotification,
  type DeliverSettlementReceiptNotificationInput,
  type DeliverSettlementReceiptNotificationResult,
  renderReceiptImageArtifact,
} from './receipts';
export {
  applyTreasuryApprovalDecision,
  buildTreasuryHmacMessage,
  computeTreasuryPolicyIntentHash,
  createTreasuryApp,
  createTreasuryCapabilities,
  getTreasuryHealthPayload,
  mountTreasuryRoutes,
  type CreateTreasuryAppOptions,
  type MountTreasuryRoutesOptions,
  type TreasuryHealthPayload,
  type TreasuryWorkerEnv,
  verifyTreasuryRequestAuth,
} from './treasury';

export default { fetch: app.fetch.bind(app) };

import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  ensureD1Schema,
} from '@stellar-whatsapp/db';
import { type ApiWorkerEnv, createApiApp, evaluateActiveFxRateAlerts } from './app';

export interface ApiScheduledController {
  readonly cron?: string;
  readonly scheduledTime?: number;
}

export interface ApiWorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

const app = createApiApp();

async function runScheduledFxRateAlerts(env?: ApiWorkerEnv): Promise<void> {
  const db = env?.DB;
  const store = db
    ? await (async () => {
        await ensureD1Schema(db);
        return createD1HarnessStore(db);
      })()
    : createMemoryHarnessStore();

  await evaluateActiveFxRateAlerts({
    store,
    adapterConfig: {
      whatsappAppSecret: env?.WHATSAPP_APP_SECRET,
      whatsappVerifyToken: env?.WHATSAPP_VERIFY_TOKEN,
      whatsappAccessToken: env?.WHATSAPP_ACCESS_TOKEN,
      whatsappPhoneNumberId: env?.WHATSAPP_PHONE_NUMBER_ID,
    },
    fxService: env?.FX,
    horizonUrl: env?.STELLAR_HORIZON_URL,
    allowLiveHorizon: env?.STELLAR_LIVE_RPC === 'true',
    stellarNetwork:
      env?.STELLAR_NETWORK === 'stellar-mainnet' ? 'stellar-mainnet' : 'stellar-testnet',
  });
}

export { app, createApiApp, evaluateActiveFxRateAlerts };
export type {
  ApiAppType,
  ApiWorkerEnv,
  CreateApiAppDeps,
  EvaluatedFxRateAlertOutcome,
  EvaluateFxRateAlertsInput,
  EvaluateFxRateAlertsResult,
  ServiceBindingFetcher,
} from './app';
export {
  API_CODEMODE_CATALOG,
  type CodeModeCatalogDescriptor,
  type CodeModeDispatchContext,
  CodeModeDispatchError,
  type CodeModeProviderConfig,
  type CodeModeServiceFetcher,
  dispatchCodeModeTool,
  searchCodeModeCatalog,
} from './codemode-dispatch';
export {
  buildSettlementReceiptImageInput,
  type BuildSettlementReceiptImageInputParams,
  deliverSettlementReceiptNotification,
  type DeliverSettlementReceiptNotificationInput,
  type DeliverSettlementReceiptNotificationResult,
  renderReceiptImageArtifact,
} from './receipts';

export default {
  fetch: app.fetch.bind(app),
  async scheduled(
    _controller: ApiScheduledController,
    env: ApiWorkerEnv,
    ctx: ApiWorkerExecutionContext
  ): Promise<void> {
    ctx.waitUntil(runScheduledFxRateAlerts(env));
  },
};

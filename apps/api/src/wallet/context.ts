import type { CustomerWalletRecord, D1DatabaseLike, HarnessStore } from '@stellar-whatsapp/db';
import type { ToolExecutorCapabilities } from '@stellar-whatsapp/intelligence';
import type {
  OutboundChannelReply,
  PasilloChannelHooks,
  WhatsAppVisionConfig,
} from '@stellar-whatsapp/whatsapp';
import type { StellarNetwork, StellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import type { ApiWorkerEnv } from '../app';
import type { DeletionCheckResult } from './delete-account';
import type { DeletionAssessment } from './erase-customer';
import type { walletSwapRuntime } from './swap';
import { WalletFailure } from './operations';

export interface WalletContext {
  store: HarnessStore;
  db: D1DatabaseLike;
  env: ApiWorkerEnv;
  wallet: CustomerWalletRecord;
  network: StellarNetwork;
  sessionHash: string;
  expiresAt: string;
  origin: string;
  approvalOrigin: string;
  passkeyMatchesSite: boolean;
  secret?: string;
  hooks?: PasilloChannelHooks;
  liveRpc?: boolean;
  vision?: WhatsAppVisionConfig;
  stellarAdapter: StellarWalletAdapter;
  fetchImpl?: typeof fetch;
  tools: ToolExecutorCapabilities;
  now: Date;
  changed(customerId?: string): void;
  /** Whether WhatsApp took the message. It takes one only for someone whose chat is open. */
  send?(reply: OutboundChannelReply): Promise<boolean>;
  reject(intentId: string, token: string): Promise<Response>;
  checkAccountDeletion(): Promise<DeletionCheckResult>;
  stageAccountDeletion(
    assessment: DeletionAssessment
  ): Promise<{ readonly intentId: string; readonly approvalUrl: string }>;
  canSubmit: boolean;
  canFundClaim: boolean;
  swaps(): ReturnType<typeof walletSwapRuntime>;
}

export function walletNetwork(wallet: CustomerWalletRecord) {
  if (
    !wallet.stellarDeployed ||
    !wallet.stellarAddress ||
    (wallet.stellarNetwork !== 'stellar-mainnet' && wallet.stellarNetwork !== 'stellar-testnet')
  )
    throw new WalletFailure('WALLET_UNAVAILABLE', 503);
  return wallet.stellarNetwork;
}

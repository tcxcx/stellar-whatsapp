import type { CustomerWalletRecord, D1DatabaseLike } from '@stellar-whatsapp/db';
import type { RustMemoryClient } from '@stellar-whatsapp/intelligence';
import { computeIntentHash, type CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import type { StellarNetwork, StellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import type { ApiWorkerEnv } from '../app';
import type { ServiceFetcher } from '../approval/routes';
import {
  assessAccountDeletion,
  CustomerErasureError,
  d1CustomerDatabase,
  eraseCustomer,
  readMoney,
  type CustomerAccount,
  type DeletionAssessment,
  type ErasureErrorCode,
  type ExternalCleanupSummary,
} from './erase-customer';
import { WalletFailure } from './operations';

export interface DeletionCheckResult extends DeletionAssessment {
  readonly passkeyAvailable: boolean;
}

export type ExecuteAccountDeletionResult =
  | {
      readonly ok: true;
      readonly memoryErased: boolean;
      readonly retainedAccountingRows: number;
      readonly erasedRecordCount: number;
      readonly externalCleanupPending: ExternalCleanupSummary;
    }
  | {
      readonly ok: false;
      readonly code: ErasureErrorCode | 'WALLET_NOT_LINKED' | 'DELETION_UNAVAILABLE';
      readonly status: 403 | 409 | 503;
    };

export function createDeletionMoneyReader(input: {
  readonly env?: Pick<ApiWorkerEnv, 'STELLAR_SOROBAN_RPC_URL' | 'ARC_RPC_URL'>;
  readonly liveRpc?: boolean;
  readonly stellarAdapter?: StellarWalletAdapter;
  readonly fetchImpl?: typeof fetch;
  readonly override?: (account: CustomerAccount) => Promise<readonly string[]>;
}): (account: CustomerAccount) => Promise<readonly string[]> {
  if (input.override) return input.override;
  return async (account) => {
    if (input.liveRpc === false) {
      throw new CustomerErasureError(
        'BALANCE_UNAVAILABLE',
        'Live balance verification is disabled.'
      );
    }
    return readMoney(account, {
      fetchImpl: input.fetchImpl,
      sorobanRpcUrl: input.env?.STELLAR_SOROBAN_RPC_URL,
      arcRpcUrl: input.env?.ARC_RPC_URL,
      stellarAdapter: input.stellarAdapter,
    });
  };
}

export function isPostHogApplicable(
  env?: Pick<ApiWorkerEnv, 'POSTHOG_PROJECT_TOKEN' | 'POSTHOG_API_KEY'>
): boolean {
  return Boolean(env?.POSTHOG_PROJECT_TOKEN?.trim() || env?.POSTHOG_API_KEY?.trim());
}

export function isMemoryRequiredForDeletion(
  env?: Pick<ApiWorkerEnv, 'ENVIRONMENT' | 'MEMORY' | 'MEMORY_BRAIN_URL'>
): boolean {
  return Boolean(env?.ENVIRONMENT === 'production' || env?.MEMORY || env?.MEMORY_BRAIN_URL?.trim());
}

export async function checkWalletAccountDeletion(input: {
  readonly db: D1DatabaseLike;
  readonly wallet: CustomerWalletRecord;
  readonly env?: ApiWorkerEnv;
  readonly passkeyMatchesSite: boolean;
  readonly money: (account: CustomerAccount) => Promise<readonly string[]>;
  readonly memoryClient: RustMemoryClient | null;
  readonly now: Date;
}): Promise<DeletionCheckResult> {
  if (!input.wallet.whatsappUserId) {
    throw new WalletFailure('WALLET_NOT_LINKED', 403);
  }
  const assessment = await assessAccountDeletion({
    db: d1CustomerDatabase(input.db),
    phone: input.wallet.whatsappUserId,
    expectedCustomerId: input.wallet.customerId,
    expectedWorkspaceId: input.wallet.workspaceId,
    money: input.money,
    memoryRequired: isMemoryRequiredForDeletion(input.env),
    memoryAvailable: Boolean(input.memoryClient),
    posthogApplicable: isPostHogApplicable(input.env),
    nowIso: input.now.toISOString(),
  });
  return {
    ...assessment,
    passkeyAvailable: input.passkeyMatchesSite,
  };
}

export async function stageWalletAccountDeletion(input: {
  readonly wallet: CustomerWalletRecord;
  readonly network: StellarNetwork;
  readonly approvalService: ServiceFetcher;
  readonly approvalOrigin: string;
  readonly assessment: DeletionAssessment;
  readonly now: Date;
}): Promise<{ readonly intentId: string; readonly approvalUrl: string }> {
  const nowIso = input.now.toISOString();
  const expiresAt = new Date(input.now.getTime() + 300_000).toISOString();
  const intentId = 'wint_del_' + crypto.randomUUID().replace(/-/g, '').slice(0, 14);
  const intent: CanonicalTransferIntent = {
    intentId,
    customerId: input.wallet.customerId,
    lane: 'customer_self_custody',
    actionKind: 'delete_account',
    family: 'stellar',
    network: input.network,
    walletAddress: input.wallet.stellarAddress,
    asset: 'USDC',
    assetDecimals: 7,
    recipientAddress: input.wallet.stellarAddress,
    beneficiaryId: 'self_delete',
    amountMinor: '0',
    feeMinor: '0',
    displayCurrency: 'USD',
    displayAmountCents: 0,
    displayFeeCents: 0,
    nonce: 'delete_' + crypto.randomUUID(),
    expiresAt,
    createdAt: nowIso,
  };
  const intentHash = await computeIntentHash(intent);
  const response = await input.approvalService.fetch(
    'https://approval.internal/v1/approvals/intents',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: input.wallet.customerId,
        workspaceId: input.wallet.workspaceId,
        locale: input.wallet.locale ?? undefined,
        sessionKind: 'account_deletion',
        recipientDisplayName: 'Pasillo',
        bankDisplayName: 'Pasillo',
        destinationCity: 'Pasillo',
        ttlSeconds: 300,
        prepared: {
          intent,
          intentHash,
          unsignedPayload: JSON.stringify({ kind: 'account_deletion', intentId }),
          payloadEncoding: 'local-action-json',
          sponsorMode: 'none',
        },
        actionMetadata: {
          retainedAccountingRows: input.assessment.retainedAccountingRows,
          diditSessionCount: input.assessment.externalCleanupPending.diditSessionCount,
          posthogApplicable: input.assessment.externalCleanupPending.posthogApplicable,
        },
      }),
    }
  );
  const data = (await response.json().catch(() => null)) as {
    ok?: boolean;
    intentId?: string;
    approvalUrl?: string;
  } | null;
  if (!response.ok || !data?.ok || !data.intentId || !data.approvalUrl) {
    throw new WalletFailure('APPROVAL_UNAVAILABLE', 503);
  }
  const parsedUrl = new URL(data.approvalUrl);
  const targetOrigin = new URL(input.approvalOrigin);
  parsedUrl.protocol = targetOrigin.protocol;
  parsedUrl.host = targetOrigin.host;
  if (parsedUrl.origin !== input.approvalOrigin) {
    throw new WalletFailure('APPROVAL_UNAVAILABLE', 503);
  }
  return { intentId: data.intentId, approvalUrl: parsedUrl.toString() };
}

function erasureFailureStatus(code: ErasureErrorCode): 409 | 503 {
  return code === 'BALANCE_UNAVAILABLE' ||
    code === 'MEMORY_UNAVAILABLE' ||
    code === 'MEMORY_ERASE_FAILED'
    ? 503
    : 409;
}

export async function executeWalletAccountDeletion(input: {
  readonly db?: D1DatabaseLike;
  readonly wallet: CustomerWalletRecord;
  readonly intentId: string;
  readonly env?: ApiWorkerEnv;
  readonly money: (account: CustomerAccount) => Promise<readonly string[]>;
  readonly memoryClient: RustMemoryClient | null;
  readonly now: Date;
  readonly notifyChanged?: (customerId: string) => void;
}): Promise<ExecuteAccountDeletionResult> {
  if (!input.db) {
    return { ok: false, code: 'DELETION_UNAVAILABLE', status: 503 };
  }
  if (!input.wallet.whatsappUserId) {
    return { ok: false, code: 'WALLET_NOT_LINKED', status: 403 };
  }
  if (isMemoryRequiredForDeletion(input.env) && !input.memoryClient) {
    return { ok: false, code: 'MEMORY_UNAVAILABLE', status: 503 };
  }
  try {
    const found = await eraseCustomer({
      db: d1CustomerDatabase(input.db),
      phone: input.wallet.whatsappUserId,
      expectedCustomerId: input.wallet.customerId,
      expectedWorkspaceId: input.wallet.workspaceId,
      ignoreApprovalIntentId: input.intentId,
      nowIso: input.now.toISOString(),
      money: input.money,
      forget: input.memoryClient ? (scope) => input.memoryClient!.eraseMemories(scope) : undefined,
    });
    input.notifyChanged?.(input.wallet.customerId);
    return {
      ok: true,
      memoryErased: Boolean(input.memoryClient),
      retainedAccountingRows: found.tables.reduce((sum, row) => sum + row.kept, 0),
      erasedRecordCount: found.tables.reduce((sum, row) => sum + row.erased, 0),
      externalCleanupPending: {
        diditSessionCount: found.customer.identityChecks.length,
        posthogApplicable: isPostHogApplicable(input.env),
      },
    };
  } catch (error) {
    if (error instanceof CustomerErasureError) {
      return {
        ok: false,
        code: error.code,
        status: erasureFailureStatus(error.code),
      };
    }
    return { ok: false, code: 'DELETION_UNAVAILABLE', status: 503 };
  }
}

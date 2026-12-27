import type {
  HarnessStore,
  PendingApprovalRecord,
  TreasuryPolicyStoreRecord,
  TreasuryTransferStoreRecord,
} from '@stellar-whatsapp/db';
import { canonicalizeJsonValue } from '@stellar-whatsapp/harness';
import {
  computeIntentHash,
  isValidStellarStrkey,
  normalizeTreasuryAddress,
  TREASURY_CHAIN_IDS,
  TREASURY_CHAIN_REGISTRY,
} from '@stellar-whatsapp/wallet-core';
import { z } from 'zod';
import { assertSafeStellarHttpsUrl } from '@stellar-whatsapp/wallet-stellar';
import { canonicalIntent } from './approval/intent';
import type { TreasurySourceSubmitter, TreasuryWorkerEnv } from './treasury';

const identity = z.string().min(1).max(120);
const route = z.strictObject({
  workspaceId: identity,
  customerId: identity,
  sourceChain: z.enum(TREASURY_CHAIN_IDS),
  sourceAddress: z.string().trim().min(1).max(160),
  destinationChain: z.enum(TREASURY_CHAIN_IDS),
  rail: z.enum(['cctp', 'layerzero', 'axelar']),
  asset: z.enum(['USDC', 'USDT0', 'ITS_TOKEN']),
  usdItsTokenId: z
    .string()
    .regex(/^0x[a-fA-F0-9]{64}$/)
    .optional(),
});
type Route = z.infer<typeof route>;

function supported(r: Route) {
  const source = TREASURY_CHAIN_REGISTRY[r.sourceChain];
  const destination = TREASURY_CHAIN_REGISTRY[r.destinationChain];
  if (source.environment !== destination.environment || r.sourceChain === r.destinationChain)
    return false;
  if (
    source.family === 'stellar'
      ? !/^[GC]/.test(r.sourceAddress) || !isValidStellarStrkey(r.sourceAddress)
      : !/^0x[0-9a-f]{40}$/i.test(r.sourceAddress) || /^0x0{40}$/i.test(r.sourceAddress)
  )
    return false;
  switch (r.rail) {
    case 'cctp':
      return r.asset === 'USDC' && Boolean(source.cctp && destination.cctp);
    case 'layerzero':
      return (
        r.asset === 'USDT0' &&
        source.layerZero?.status === 'active' &&
        destination.layerZero?.status === 'active' &&
        Boolean(source.layerZero.usdt0Oft && destination.layerZero.usdt0Oft)
      );
    case 'axelar':
      return (
        r.asset === 'ITS_TOKEN' &&
        Boolean(r.usdItsTokenId) &&
        source.axelar?.status === 'active' &&
        destination.axelar?.status === 'active'
      );
  }
}

export function supportedTreasuryRoutes(
  raw: string,
  environment: TreasuryPolicyStoreRecord['environment']
): readonly Route[] {
  let values: unknown;
  try {
    values = JSON.parse(raw);
  } catch {
    return [];
  }
  const routes = z.array(route).safeParse(values);
  return routes.success
    ? routes.data.filter(
        (r) => TREASURY_CHAIN_REGISTRY[r.sourceChain].environment === environment && supported(r)
      )
    : [];
}
export function axelarGasLimit(
  raw: string | undefined,
  source: string,
  destination: string,
  mode: string
) {
  if (!raw) return;
  try {
    const limits = z.record(z.string(), z.number().int().positive()).safeParse(JSON.parse(raw));
    return limits.data?.[[source, destination, mode].join(':')];
  } catch {
    return;
  }
}

export function layerZeroQuoteEndpoint(url: string | undefined) {
  if (!url?.trim()) return;
  try {
    return assertSafeStellarHttpsUrl(url.trim(), 'LayerZero V2 Metadata API');
  } catch {
    return;
  }
}

export function configuredTreasuryRoutes(
  env: TreasuryWorkerEnv | undefined,
  policy: TreasuryPolicyStoreRecord | null
): readonly Route[] {
  if (
    !policy?.enabled ||
    policy.killSwitchEngaged ||
    typeof env?.TREASURY_SOURCE_SUBMITTER?.fetch !== 'function' ||
    !env?.TREASURY_WEBHOOK_SECRET?.trim() ||
    !env.TREASURY_ROUTES ||
    (env.ENVIRONMENT === 'production' && !env.STELLAR_NETWORK) ||
    (env.STELLAR_NETWORK && env.STELLAR_NETWORK !== 'stellar-' + policy.environment)
  )
    return [];
  return supportedTreasuryRoutes(env.TREASURY_ROUTES, policy.environment).filter(
    (r) =>
      r.workspaceId === policy.workspaceId &&
      r.customerId === policy.customerId &&
      policy.allowedChains.includes(r.sourceChain) &&
      policy.allowedChains.includes(r.destinationChain) &&
      policy.allowedRails.includes(r.rail) &&
      (r.rail !== 'layerzero' || !!layerZeroQuoteEndpoint(env.LAYERZERO_METADATA_URL)) &&
      (r.rail !== 'axelar' ||
        !!axelarGasLimit(
          env.AXELAR_GAS_LIMITS,
          r.sourceChain,
          r.destinationChain,
          'its_transfer'
        )) &&
      policy.allowedAssets.includes(r.asset) &&
      (r.rail !== 'axelar' ||
        policy.allowedAxelarItsTokenIds.some(
          (id) => id.toLowerCase() === r.usdItsTokenId?.toLowerCase()
        ))
  );
}

export async function treasuryRoute(
  store: HarnessStore,
  routes: readonly Route[],
  input: {
    sourceChain: string;
    destinationChain: string;
    asset: string;
    rail: string;
    mode: unknown;
    itsTokenId?: unknown;
  }
) {
  const matching = routes.filter(
    (r) =>
      r.sourceChain === input.sourceChain &&
      r.destinationChain === input.destinationChain &&
      r.rail === input.rail &&
      r.asset === input.asset &&
      (r.rail === 'axelar'
        ? input.mode === 'its_transfer' &&
          typeof input.itsTokenId === 'string' &&
          r.usdItsTokenId?.toLowerCase() === input.itsTokenId.toLowerCase()
        : input.mode === 'token_transfer')
  );
  const selected = matching[0];
  if (!selected || matching.length !== 1) return null;
  const sourceAddress = normalizeTreasuryAddress(
    selected.sourceAddress,
    TREASURY_CHAIN_REGISTRY[selected.sourceChain].family
  );
  if (await store.isTreasurySourceLinked(sourceAddress)) return null;
  return { ...selected, sourceAddress };
}

export type TreasuryTerms = Pick<
  TreasuryTransferStoreRecord,
  | 'transferId'
  | 'workspaceId'
  | 'customerId'
  | 'idempotencyKey'
  | 'rail'
  | 'sourceChain'
  | 'destinationChain'
  | 'asset'
  | 'sourceAddress'
  | 'destinationAddress'
  | 'isOwnTreasuryRebalance'
  | 'amountSourceMinor'
  | 'expectedDestinationMinor'
  | 'amountUsdCents'
  | 'bridgeFeeUsdCents'
  | 'nativeGasFeeMinor'
  | 'quote'
  | 'preparedPayload'
  | 'quoteExpiresAt'
>;

export function treasuryTerms(transfer: TreasuryTerms): TreasuryTerms {
  const {
    transferId,
    workspaceId,
    customerId,
    idempotencyKey,
    rail,
    sourceChain,
    destinationChain,
    asset,
    sourceAddress,
    destinationAddress,
    isOwnTreasuryRebalance,
    amountSourceMinor,
    expectedDestinationMinor,
    amountUsdCents,
    bridgeFeeUsdCents,
    nativeGasFeeMinor,
    quote,
    preparedPayload,
    quoteExpiresAt,
  } = transfer;
  return {
    transferId,
    workspaceId,
    customerId,
    idempotencyKey,
    rail,
    sourceChain,
    destinationChain,
    asset,
    sourceAddress,
    destinationAddress,
    isOwnTreasuryRebalance,
    amountSourceMinor,
    expectedDestinationMinor,
    amountUsdCents,
    bridgeFeeUsdCents,
    nativeGasFeeMinor,
    quote,
    preparedPayload,
    quoteExpiresAt,
  };
}

export async function treasuryTermsHash(transfer: TreasuryTerms) {
  const bytes = new TextEncoder().encode(
    'pasillo:treasury-transfer:v1:' + canonicalizeJsonValue(treasuryTerms(transfer))
  );
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function treasuryApprovalPayload(terms: TreasuryTerms, termsHash: string) {
  const {
    transferId,
    idempotencyKey,
    rail,
    sourceChain,
    destinationChain,
    asset,
    amountSourceMinor,
    expectedDestinationMinor,
    amountUsdCents,
    bridgeFeeUsdCents,
    destinationAddress,
    isOwnTreasuryRebalance,
  } = terms;
  return {
    transferId,
    termsHash,
    idempotencyKey,
    rail,
    mode: terms.quote['mode'],
    sourceChain,
    destinationChain,
    asset,
    amountSourceMinor,
    expectedDestinationMinor,
    amountUsdCents,
    bridgeFeeUsdCents,
    destinationAddress,
    isOwnTreasuryRebalance,
    requiresPasskey: true,
  };
}

const signedApproval = z.object({
  status: z.literal('approved'),
  submission: z.object({
    status: z.literal('authorized'),
    intentId: identity,
    intentHash: z.string(),
    network: z.string(),
  }),
});

export async function authorizedTreasuryTerms(
  store: HarnessStore,
  transfer: TreasuryTransferStoreRecord,
  approval: PendingApprovalRecord,
  nowIso: string
) {
  if (
    !transfer.approvalIntentId ||
    transfer.approvalId !== approval.id ||
    approval.actionType !== 'wallet.execute_treasury_transfer' ||
    approval.status !== 'approved' ||
    approval.createdByUserId !== transfer.customerId ||
    approval.decidedByUserId !== transfer.customerId ||
    approval.workspaceId !== transfer.workspaceId ||
    approval.currency !== 'USD' ||
    approval.expiresAt <= nowIso ||
    approval.amountCents !== transfer.amountUsdCents
  )
    return null;
  const [session, wallet, termsHash] = await Promise.all([
    store.getWalletApprovalSession(transfer.approvalIntentId),
    store.getCustomerWallet(transfer.customerId),
    treasuryTermsHash(transfer),
  ]);
  if (
    !session?.consumedAt ||
    session.sessionKind !== 'treasury_transfer' ||
    session.approvalId !== approval.id ||
    session.workspaceId !== transfer.workspaceId ||
    session.customerId !== transfer.customerId ||
    session.expiresAt <= nowIso ||
    canonicalizeJsonValue(approval.payload) !==
      canonicalizeJsonValue(treasuryApprovalPayload(transfer, termsHash)) ||
    !wallet ||
    wallet.workspaceId !== transfer.workspaceId
  )
    return null;
  const execution = signedApproval.safeParse(session.executionResult);
  const parsed = canonicalIntent.safeParse(session.prepared['intent']);
  if (!execution.success || !parsed.success) return null;
  const { submission } = execution.data;
  const intent = parsed.data;
  if (
    intent.nonce !== 'tr_' + session.intentId + '_' + termsHash ||
    intent.intentId !== session.intentId ||
    intent.actionKind !== 'cross_chain_treasury_transfer' ||
    intent.lane !== 'treasury_settlement' ||
    intent.customerId !== transfer.customerId ||
    intent.beneficiaryId !== approval.id ||
    intent.walletAddress !== wallet.stellarAddress ||
    intent.network !== wallet.stellarNetwork ||
    intent.recipientAddress !== transfer.destinationAddress ||
    intent.expiresAt !== session.expiresAt ||
    intent.displayAmountCents !== transfer.amountUsdCents ||
    intent.displayFeeCents !== transfer.bridgeFeeUsdCents ||
    submission.intentId !== session.intentId ||
    submission.network !== intent.network ||
    submission.intentHash !== session.prepared['intentHash'] ||
    submission.intentHash !== (await computeIntentHash(intent))
  )
    return null;
  return {
    termsHash,
    intentHash: submission.intentHash,
    approvalId: approval.id,
    approvalIntentId: session.intentId,
  };
}

export const treasuryTxHash = z
  .string()
  .regex(/^(?:0x)?[0-9a-f]{64}$/i)
  .toLowerCase();
export const treasuryLocation = z.object({
  blockOrLedger: z.number().int().positive(),
  blockHash: treasuryTxHash.nullish(),
  logIndex: z.number().int().nonnegative().optional(),
});
const outcome = z.object({
  transferId: identity,
  termsHash: z.string(),
  sourceTxHash: treasuryTxHash,
  externalMessageId: z.string().trim().min(1).max(256).nullish(),
});
const result = z.discriminatedUnion('status', [
  outcome.extend({ status: z.literal('submitted') }),
  outcome.extend({ ...treasuryLocation.shape, status: z.enum(['confirmed', 'failed']) }),
]);

export async function submitTreasuryTransfer(input: {
  transfer: TreasuryTransferStoreRecord;
  policy: TreasuryPolicyStoreRecord;
  env?: TreasuryWorkerEnv;
  now: Date;
  submitter?: TreasurySourceSubmitter;
  approval: NonNullable<Awaited<ReturnType<typeof authorizedTreasuryTerms>>>;
}) {
  const { transfer, policy, env, now, submitter, approval } = input;
  let raw: unknown;
  if (submitter) {
    const reply = await submitter({ transfer, policy, env, now, ...approval });
    raw = {
      ...reply,
      status: reply.status ?? 'submitted',
      transferId: transfer.transferId,
      termsHash: approval.termsHash,
    };
  } else {
    const request = new Request('https://treasury.internal/v1/transfers', {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': transfer.transferId },
      body: JSON.stringify({
        ...treasuryTerms(transfer),
        ...approval,
        policyVersion: policy.policyVersion,
      }),
    });
    const response = await env?.TREASURY_SOURCE_SUBMITTER?.fetch(request);
    if (!response?.ok) return null;
    raw = await response.json();
  }
  const parsed = result.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.transferId !== transfer.transferId ||
    parsed.data.termsHash !== approval.termsHash ||
    parsed.data.sourceTxHash.startsWith('0x') === transfer.sourceChain.startsWith('stellar-')
  )
    return null;
  return parsed.data;
}

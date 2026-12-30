/**
 * What happens to a rebalance once its owner's passkey approved it. The transport in cctp.ts moves the
 * money on its own. It asks here before it signs, and reports here what the networks confirmed.
 */
import {
  createD1HarnessStore,
  type D1DatabaseLike,
  type HarnessStore,
  type PendingApprovalRecord,
  type TreasuryPolicyStoreRecord,
  type TreasuryTransferStatusDb,
  type TreasuryTransferStoreRecord,
} from '@stellar-whatsapp/db';
import { canonicalizeJsonValue } from '@stellar-whatsapp/harness';
import { formatMoneyWithCode, isolateLtr } from '@stellar-whatsapp/i18n';
import {
  canTransitionTreasuryTransferStatus,
  computeIntentHash,
  TREASURY_CHAIN_REGISTRY,
  type TreasuryChainId,
  treasuryPlace,
} from '@stellar-whatsapp/wallet-core';
import { z } from 'zod';
import { ceremonyCopy } from './approval/ceremony';
import { canonicalIntent } from './approval/intent';
import { assertFiatCustomerCopy } from './approval/pages';
import {
  CCTP_KEYS,
  type CctpEnv,
  type CctpPermission,
  type CctpProgress,
  cctpSender,
  type CctpTransfer,
  missingCctpSettings,
  readCctpTransfer,
  type TransferTerms,
} from './cctp';
import { WalletChanges, type WalletEventRooms } from './wallet-events';
import { linkedWhatsAppRecipient, receiptChannel, sendActivityReceipt } from './whatsapp-template';

export interface TreasuryRunEnv extends CctpEnv {
  readonly DB?: D1DatabaseLike;
  readonly STELLAR_NETWORK?: string;
  readonly TREASURY_WORKSPACE_ID?: string;
  readonly WALLET_EVENTS?: WalletEventRooms;
  readonly WHATSAPP_ACCESS_TOKEN?: string;
  readonly WHATSAPP_PHONE_NUMBER_ID?: string;
  readonly WHATSAPP_ACTIVITY_TEMPLATE?: string;
}

const environmentOf = (env: TreasuryRunEnv | undefined) =>
  env?.STELLAR_NETWORK === 'stellar-mainnet' ? 'mainnet' : 'testnet';

/**
 * The account that holds a workspace's money on a network, or null. Every customer owns a workspace,
 * so the treasury keys belong only to the one that TREASURY_WORKSPACE_ID names.
 */
export function treasuryAccount(
  env: TreasuryRunEnv | undefined,
  workspaceId: string,
  network: TreasuryChainId
): string | null {
  return env?.TREASURY_WORKSPACE_ID?.trim() === workspaceId &&
    TREASURY_CHAIN_REGISTRY[network].environment === environmentOf(env)
    ? cctpSender(env, 'treasury', network)
    : null;
}

/**
 * What a deploy must still set before this workspace can send over a route. The treasury moves money
 * between its own accounts, so it needs the key of both.
 */
export function missingTreasurySettings(
  env: TreasuryRunEnv | undefined,
  workspaceId: string,
  route: Pick<TransferTerms, 'from' | 'to'>
): readonly string[] {
  const { environment, family } = TREASURY_CHAIN_REGISTRY[route.to];
  return [
    ...(env?.DB ? [] : ['DB']),
    ...(environment === environmentOf(env) ? [] : ['STELLAR_NETWORK']),
    ...(env?.TREASURY_WORKSPACE_ID?.trim() === workspaceId ? [] : ['TREASURY_WORKSPACE_ID']),
    ...(cctpSender(env, 'treasury', route.to) ? [] : [CCTP_KEYS.treasury[family]]),
    ...missingCctpSettings(env, { ...route, purpose: 'treasury' }, 'worker'),
  ];
}

const TERMS = [
  'transferId',
  'workspaceId',
  'customerId',
  'idempotencyKey',
  'rail',
  'sourceChain',
  'destinationChain',
  'asset',
  'sourceAddress',
  'destinationAddress',
  'isOwnTreasuryRebalance',
  'amountSourceMinor',
  'expectedDestinationMinor',
  'amountUsdCents',
  'bridgeFeeUsdCents',
  'nativeGasFeeMinor',
  'quote',
  'preparedPayload',
  'quoteExpiresAt',
] as const satisfies readonly (keyof TreasuryTransferStoreRecord)[];

/** Everything the owner's passkey approves. None of it can change afterwards. */
export type TreasuryTerms = Pick<TreasuryTransferStoreRecord, (typeof TERMS)[number]>;

export async function treasuryTermsHash(transfer: TreasuryTerms): Promise<string> {
  const terms = Object.fromEntries(TERMS.map((key) => [key, transfer[key]]));
  const bytes = new TextEncoder().encode(
    'pasillo:treasury-transfer:v1:' + canonicalizeJsonValue(terms)
  );
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The verified passkey is saved first, and the rest of the approval is written after it. */
const signedApproval = z.object({
  status: z.enum(['submitted', 'applying', 'retry_projection', 'approved']),
  submission: z.object({
    status: z.literal('authorized'),
    intentId: z.string().min(1),
    intentHash: z.string().min(1),
    network: z.string().min(1),
  }),
});

/** The hash of the terms, but only if the owner's passkey approved exactly them, and in time. */
async function approvedTermsHash(
  store: HarnessStore,
  transfer: TreasuryTransferStoreRecord,
  approval: PendingApprovalRecord
): Promise<string | null> {
  if (
    !transfer.approvalIntentId ||
    transfer.approvalId !== approval.id ||
    approval.actionType !== 'wallet.execute_treasury_transfer' ||
    approval.status !== 'approved' ||
    approval.createdByUserId !== transfer.customerId ||
    approval.decidedByUserId !== transfer.customerId ||
    approval.workspaceId !== transfer.workspaceId ||
    approval.currency !== 'USD' ||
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
    session.expiresAt <= session.consumedAt ||
    approval.expiresAt <= session.consumedAt ||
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
  return termsHash;
}

export async function applyTreasuryApprovalDecision(input: {
  readonly store: HarnessStore;
  readonly approval: PendingApprovalRecord;
  readonly decision: 'approved' | 'rejected' | 'cancelled';
  readonly actorId: string;
  readonly nowIso: string;
  /** With it, an approved rebalance starts right away and not at its next check. */
  readonly env?: TreasuryRunEnv;
}): Promise<{
  readonly treasuryPolicy?: TreasuryPolicyStoreRecord;
  readonly treasuryTransfer?: TreasuryTransferStoreRecord;
}> {
  const { store, approval, decision, actorId, nowIso, env } = input;

  if (approval.actionType === 'wallet.update_treasury_policy' && decision !== 'approved') {
    await store.recordAuditEvent({
      workspaceId: approval.workspaceId,
      actorUserId: actorId,
      category: 'treasury',
      action: `treasury.policy_update_${decision}`,
      targetType: 'pending_approval',
      targetId: approval.id,
    });
    return {};
  }
  if (approval.actionType !== 'wallet.execute_treasury_transfer') return {};

  const transfer = await store.getTreasuryTransferByApprovalId(approval.id);
  if (
    !transfer ||
    transfer.transferId !== approval.payload['transferId'] ||
    transfer.workspaceId !== approval.workspaceId ||
    transfer.customerId !== actorId ||
    approval.createdByUserId !== actorId ||
    approval.status !== decision
  )
    return {};
  const status: TreasuryTransferStatusDb = decision === 'approved' ? 'approved' : 'cancelled';
  if (!canTransitionTreasuryTransferStatus(transfer.status, status))
    return { treasuryTransfer: transfer };

  const treasuryTransfer = await store
    .saveTreasuryTransfer({
      ...transfer,
      status,
      history: [
        ...transfer.history,
        { status, at: nowIso, actorId, approvalId: approval.id, decision },
      ],
      updatedAt: nowIso,
    })
    .catch(async (error: unknown) => {
      // The transfer's own alarm can see the approval first and already be past this step.
      const current = await store.getTreasuryTransfer(transfer.transferId);
      if (!current || current.status === transfer.status) throw error;
      return current;
    });
  await store.recordAuditEvent({
    idempotencyKey: `treasury:${transfer.transferId}:${status}`,
    workspaceId: approval.workspaceId,
    actorUserId: actorId,
    category: 'treasury',
    action: `treasury.transfer_${status}`,
    targetType: 'treasury_transfer',
    targetId: transfer.transferId,
    metadata: {
      approvalId: approval.id,
      rail: transfer.rail,
      amountUsdCents: transfer.amountUsdCents,
    },
  });
  // Reading wakes the transfer. If this fails, its own alarm finds the approval a little later.
  if (env && status === 'approved')
    await readCctpTransfer(env, transfer.transferId).catch(() => null);
  return { treasuryTransfer };
}

async function withStore<T>(env: TreasuryRunEnv, work: (store: HarnessStore) => Promise<T>) {
  if (!env.DB) throw new Error('TREASURY_STORE_UNAVAILABLE');
  const source = createD1HarnessStore(env.DB);
  const changes = env.WALLET_EVENTS && new WalletChanges(env.WALLET_EVENTS);
  try {
    return await work(changes?.observe(source) ?? source);
  } finally {
    await changes?.publish();
  }
}

/**
 * Nothing is signed without a passkey that approved exactly these terms, under the policy that was in
 * force then. Both are read again before each transaction. Every change to a policy gives it a new
 * version, so freezing it also stops an approved rebalance.
 */
export function mayTreasurySign(
  env: TreasuryRunEnv,
  { terms }: CctpTransfer<TransferTerms>
): Promise<CctpPermission> {
  return withStore(env, async (store) => {
    const nowIso = new Date().toISOString();
    let transfer = await store.getTreasuryTransfer(terms.id);
    const approval = transfer?.approvalId && (await store.getPendingApproval(transfer.approvalId));
    if (!transfer || !approval || approval.status === 'pending') return 'not_yet';
    if (approval.status === 'approved' && transfer.status === 'staged_approval') {
      const actorId = transfer.customerId;
      const decided = { store, approval, decision: 'approved', actorId, nowIso } as const;
      transfer = (await applyTreasuryApprovalDecision(decided)).treasuryTransfer ?? transfer;
    }
    const [termsHash, policy] = await Promise.all([
      approvedTermsHash(store, transfer, approval),
      store.getTreasuryPolicy(transfer.workspaceId),
    ]);
    if (
      !termsHash ||
      transfer.status !== 'approved' ||
      canonicalizeJsonValue(transfer.preparedPayload[transfer.rail]) !==
        canonicalizeJsonValue(terms) ||
      treasuryAccount(env, transfer.workspaceId, terms.from) !== terms.sender ||
      !policy ||
      policy.policyVersion !== transfer.quote['policyVersion']
    )
      return 'no';
    const { customerId, workspaceId, transferId, amountUsdCents } = transfer;
    const claimed = await store.consumeTreasuryPolicyBudget({
      workspaceId,
      transferId,
      amountUsdCents,
      nowIso,
      submission: {
        customerId,
        approvalId: approval.id,
        policyVersion: policy.policyVersion,
        termsHash,
      },
    });
    return claimed.ok ? 'yes' : 'no';
  });
}

/** Writes down what the networks say, forwards and backwards. Safe to run again for the same step. */
export async function onTreasuryChange(
  env: TreasuryRunEnv,
  { terms, progress }: CctpTransfer<TransferTerms>
): Promise<void> {
  if (progress.at === 'signing' || progress.at === 'waiting') return;
  await withStore(env, async (store) => {
    const before = await store.getTreasuryTransfer(terms.id);
    // A rebalance that was never offered for approval has no record to end.
    if (!before) return;
    const after = await recordProgress(store, before, progress);
    if (!after) return;
    await store.recordAuditEvent({
      idempotencyKey: `treasury:${after.transferId}:${after.history.length}`,
      workspaceId: after.workspaceId,
      actorUserId: after.customerId,
      category: 'treasury',
      action: `treasury.transfer_${after.status}`,
      targetType: 'treasury_transfer',
      targetId: after.transferId,
      metadata: {
        rail: after.rail,
        amountUsdCents: after.amountUsdCents,
        errorCode: after.errorCode,
        sourceTxHash: after.sourceTxHash,
        destinationTxHash: after.destinationTxHash,
      },
    });
    if (before.status !== 'staged_approval' && (progress.at === 'done' || progress.at === 'failed'))
      await tellOwner(env, store, after, progress).catch(() => undefined);
  });
}

async function recordProgress(
  store: HarnessStore,
  before: TreasuryTransferStoreRecord,
  progress: Exclude<CctpProgress, { at: 'signing' | 'waiting' }>
): Promise<TreasuryTransferStoreRecord | null> {
  const nowIso = new Date().toISOString();
  const { workspaceId, transferId } = before;
  if (progress.at === 'failed')
    return store.closeTreasuryTransfer({
      workspaceId,
      transferId,
      status: progress.reason === 'too_late' ? 'expired' : 'failed',
      errorCode: `TREASURY_${progress.reason.toUpperCase()}`,
      nowIso,
    });
  const status =
    progress.at === 'done'
      ? 'completed'
      : progress.at === 'burning'
        ? 'source_submitted'
        : 'attesting_or_verifying';
  if (before.status === status) return null;
  const decimals = arrivalDecimals(before.rail, before.destinationChain as TreasuryChainId);
  const after = await store.transitionTreasuryTransfer({
    expected: before,
    next: {
      ...before,
      status,
      sourceTxHash: progress.burnTxHash,
      ...(progress.at === 'done'
        ? {
            destinationTxHash: progress.mintTxHash,
            actualDestinationMinor: (
              BigInt(progress.received) *
              10n ** BigInt(decimals - 6)
            ).toString(),
            completedAt: nowIso,
          }
        : {}),
      history: [...before.history, { status, at: nowIso }],
      updatedAt: nowIso,
    },
  });
  if (!after) throw new Error('TREASURY_TRANSFER_CHANGED');
  return after;
}

/** What arrives over Axelar is a dollar of its own, which keeps the decimals it had on Stellar. */
export function arrivalDecimals(rail: string, to: TreasuryChainId): number {
  const { axelar, cctp } = TREASURY_CHAIN_REGISTRY[to];
  return (rail === 'axelar' ? axelar?.usdc.decimals : cctp?.usdcDecimals) ?? 6;
}

type Outcome = Extract<CctpProgress, { at: 'done' | 'failed' }>;

function outcomeCopy(
  language: 'en' | 'es' | 'pt' | 'ar',
  outcome: Outcome,
  { amount, from, to }: { readonly amount: string; readonly from: string; readonly to: string }
): string {
  const copy = (en: string, es: string, pt: string, ar: string) => ({ en, es, pt, ar })[language];
  const safe = copy(
    'No money moved.',
    'No se movió dinero.',
    'Nenhum valor foi movido.',
    'لم يتحرك أي مال.'
  );
  if (outcome.at === 'done')
    return copy(
      `*Rebalance complete.* ${amount} reached ${to}.`,
      `*Rebalanceo completo.* Llegaron ${amount} a ${to}.`,
      `*Rebalanceamento concluído.* ${amount} chegaram a ${to}.`,
      `*اكتملت إعادة الموازنة.* وصل ${amount} إلى ${to}.`
    );
  const notStarted = copy(
    '*Your rebalance did not start.*',
    '*Tu rebalanceo no empezó.*',
    '*Seu rebalanceamento não começou.*',
    '*لم تبدأ إعادة الموازنة.*'
  );
  switch (outcome.reason) {
    case 'refused':
      return `${notStarted} ${copy(
        'Your spending policy no longer allowed it.',
        'Tu política de gasto ya no lo permitía.',
        'Sua política de gastos não permitia mais.',
        'لم تعد سياسة الإنفاق تسمح بها.'
      )} ${safe}`;
    case 'too_late':
      return `${notStarted} ${copy(
        'The approved time ran out. Ask for a new one.',
        'Se acabó el tiempo aprobado. Pide uno nuevo.',
        'O tempo aprovado acabou. Peça um novo.',
        'انتهت المدة الموافق عليها. اطلب عملية جديدة.'
      )} ${safe}`;
    case 'balance_too_low':
      return `${notStarted} ${copy(
        `The treasury account on ${from} does not hold enough.`,
        `La cuenta de tesorería en ${from} no tiene saldo suficiente.`,
        `A conta de tesouraria em ${from} não tem saldo suficiente.`,
        `لا يوجد رصيد كافٍ في حساب الخزينة على ${from}.`
      )} ${safe}`;
    case 'fee_rose':
      return `${notStarted} ${copy(
        'The fee rose above what you approved.',
        'La comisión subió por encima de lo que aprobaste.',
        'A tarifa subiu acima do que você aprovou.',
        'ارتفعت الرسوم فوق ما وافقت عليه.'
      )} ${safe}`;
    default:
      return copy(
        `*Your rebalance did not go through.* The money is still on ${from}.`,
        `*Tu rebalanceo no se completó.* El dinero sigue en ${from}.`,
        `*Seu rebalanceamento não foi concluído.* O valor continua em ${from}.`,
        `*لم تتم إعادة الموازنة.* ما زال المال على ${from}.`
      );
  }
}

/** At most once. The record already holds the result, so a lost message loses nothing else. */
async function tellOwner(
  env: TreasuryRunEnv,
  store: HarnessStore,
  transfer: TreasuryTransferStoreRecord,
  outcome: Outcome
): Promise<void> {
  const whatsappAccessToken = env.WHATSAPP_ACCESS_TOKEN?.trim();
  const whatsappPhoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const wallet = await store.getCustomerWallet(transfer.customerId);
  const to = wallet && (await linkedWhatsAppRecipient(store, wallet));
  const at = new Date();
  const channel = to && (await receiptChannel(store, wallet, to, at));
  if (!whatsappAccessToken || !whatsappPhoneNumberId || !channel) return;
  const cents =
    outcome.at === 'done' ? Number(BigInt(outcome.received) / 10_000n) : transfer.amountUsdCents;
  const amount = isolateLtr(formatMoneyWithCode(cents, 'USD', channel.locale), channel.locale);
  const { axelarDollar } = ceremonyCopy(channel.locale);
  const body = outcomeCopy(channel.locale, outcome, {
    amount: transfer.rail === 'axelar' ? `${amount} (${axelarDollar})` : amount,
    from: isolateLtr(treasuryPlace(transfer.sourceChain), channel.locale),
    to: isolateLtr(treasuryPlace(transfer.destinationChain), channel.locale),
  });
  assertFiatCustomerCopy(body);
  await sendActivityReceipt(
    channel,
    { to: channel.to, body, config: { whatsappAccessToken, whatsappPhoneNumberId } },
    { template: env.WHATSAPP_ACTIVITY_TEMPLATE, at }
  );
}

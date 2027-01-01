import { z } from 'zod';
import type { CanonicalTransferIntent, FinancialActionKind } from '@stellar-whatsapp/wallet-core';
import type { ApprovalSessionKind } from './pages';

const identifier = z.string().trim().min(1).max(256);
const minor = z.string().regex(/^(?:0|[1-9]\d{0,38})$/);

export const canonicalIntent = z.strictObject({
  intentId: identifier,
  customerId: identifier,
  lane: z.enum(['customer_self_custody', 'treasury_settlement']),
  actionKind: z.enum([
    'p2p_fiat_transfer',
    'fiat_remittance_payout',
    'currency_exchange',
    'cross_chain_treasury_transfer',
    'claimable_payment_link',
    'yield_deposit',
    'yield_withdraw',
    'anchor_cashout',
    'update_spending_policy',
    'update_treasury_policy',
    'manage_signers',
    'initiate_recovery',
    'delegate_session_key',
    'delete_account',
    'raw_contract_call',
  ]),
  family: z.enum(['stellar', 'evm']),
  network: z.enum([
    'stellar-testnet',
    'stellar-mainnet',
    'arc-testnet',
    'arc-mainnet',
    'avalanche-fuji',
    'avalanche-mainnet',
  ]),
  walletAddress: identifier,
  asset: z.enum(['USDC', 'EURC', 'XLM']),
  assetDecimals: z.union([z.literal(6), z.literal(7)]),
  recipientAddress: identifier,
  recipientMemo: z.string().min(1).max(128).optional(),
  beneficiaryId: identifier,
  amountMinor: minor,
  feeMinor: minor,
  displayCurrency: z.enum(['USD', 'EUR']),
  displayAmountCents: z.number().int().nonnegative(),
  displayFeeCents: z.number().int().nonnegative(),
  nonce: identifier,
  expiresAt: z.iso.datetime({ offset: true }),
  createdAt: z.iso.datetime({ offset: true }),
}) satisfies z.ZodType<CanonicalTransferIntent>;

const actions: Record<ApprovalSessionKind, readonly FinancialActionKind[]> = {
  transfer: ['p2p_fiat_transfer'],
  cctp_convert: ['currency_exchange'],
  policy_update: ['update_spending_policy', 'update_treasury_policy'],
  guardian_update: ['manage_signers'],
  claimable_link: ['claimable_payment_link'],
  yield_deposit: ['yield_deposit'],
  yield_withdraw: ['yield_withdraw'],
  anchor_cashout: ['anchor_cashout'],
  session_delegation: ['delegate_session_key'],
  payment_request: ['claimable_payment_link', 'p2p_fiat_transfer'],
  treasury_transfer: ['cross_chain_treasury_transfer'],
  account_deletion: ['delete_account'],
};

export function intentProblem(
  kind: ApprovalSessionKind,
  intent: CanonicalTransferIntent,
  customerId: string,
  mode: unknown
) {
  if (intent.customerId !== customerId) return 'WALLET_MISMATCH';
  if (intent.actionKind === 'fiat_remittance_payout') return 'PAYOUT_PROVIDER_REQUIRED';
  if (!actions[kind].includes(intent.actionKind)) return 'ACTION_MISMATCH';
  if (
    kind === 'payment_request' &&
    mode !== (intent.actionKind === 'p2p_fiat_transfer' ? 'pay' : 'create')
  )
    return 'ACTION_MISMATCH';
  if ((intent.family === 'stellar') !== intent.network.startsWith('stellar-'))
    return 'NETWORK_MISMATCH';
  const treasury = kind === 'treasury_transfer' || intent.actionKind === 'update_treasury_policy';
  if (treasury !== (intent.lane === 'treasury_settlement')) return 'LANE_MISMATCH';
  if (kind === 'account_deletion') {
    if (
      intent.amountMinor !== '0' ||
      intent.feeMinor !== '0' ||
      intent.displayAmountCents !== 0 ||
      intent.displayFeeCents !== 0 ||
      intent.recipientAddress !== intent.walletAddress ||
      intent.beneficiaryId !== 'self_delete'
    )
      return 'ACTION_MISMATCH';
    return null;
  }
  if (['transfer', 'claimable_link', 'payment_request', 'cctp_convert'].includes(kind)) {
    const expectedAsset = intent.displayCurrency === 'USD' ? 'USDC' : 'EURC';
    if (
      intent.asset !== expectedAsset ||
      intent.assetDecimals !== (intent.family === 'stellar' ? 7 : 6)
    )
      return 'CURRENCY_MISMATCH';
    const scale = 10n ** BigInt(intent.assetDecimals - 2);
    if (
      !intent.displayAmountCents ||
      BigInt(intent.displayAmountCents) * scale !== BigInt(intent.amountMinor) ||
      BigInt(intent.displayFeeCents) * scale !== BigInt(intent.feeMinor)
    )
      return 'AMOUNT_MISMATCH';
    if (intent.feeMinor !== '0') return 'UNSUPPORTED_TRANSFER_FEE';
  }
  return null;
}

export function authorizationOnly(kind: string, intent: CanonicalTransferIntent) {
  return (
    kind === 'session_delegation' ||
    kind === 'treasury_transfer' ||
    kind === 'account_deletion' ||
    (kind === 'policy_update' && intent.actionKind === 'update_treasury_policy') ||
    (kind === 'payment_request' && intent.actionKind === 'claimable_payment_link')
  );
}

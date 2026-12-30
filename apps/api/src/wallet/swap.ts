import {
  type CustomerWalletRecord,
  type D1DatabaseLike,
  hashSecretToken,
  type PendingApprovalRecord,
} from '@stellar-whatsapp/db';
import type { StellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import { z } from 'zod';
import type { ApiWorkerEnv } from '../app';
import { requireMainAccountFunds } from '../balances';
import { walletOnNetwork } from '../chain-config';
import {
  exchangeCents,
  exchangeNode,
  exchangePair,
  type ExchangeTerms,
  exchangeTerms,
  priceExchange,
} from '../fx/exchange';
import { walletStatement } from '../wallet-session';
import type { WalletAction, WalletQuote } from './contract';
import { WalletFailure } from './operations';

interface SwapInput {
  db?: D1DatabaseLike;
  wallet: CustomerWalletRecord;
  env?: ApiWorkerEnv;
  now: () => Date;
  fetchImpl?: typeof fetch;
  stellarAdapter: StellarWalletAdapter | null;
  canSubmit: boolean;
}

function unavailable(): never {
  throw new WalletFailure('PROVIDER_UNAVAILABLE', 503);
}
function invalidQuote(): never {
  throw new WalletFailure('QUOTE_UNAVAILABLE', 409);
}

function view(quoteId: string, terms: ExchangeTerms): WalletQuote {
  const { fromCurrency, toCurrency, rate, expiresAt } = terms;
  const amounts = exchangeCents(terms);
  if (!amounts.amountCents || !amounts.minimumReceiveCents) return invalidQuote();
  return { quoteId, fromCurrency, toCurrency, ...amounts, rate, expiresAt };
}

/** Where this account's exchanges are priced, or null when the account cannot make one. */
function accountNode({ wallet, env, stellarAdapter, canSubmit, fetchImpl }: SwapInput) {
  const node = exchangeNode(env, fetchImpl);
  if (
    !node ||
    !walletOnNetwork(wallet, node.network) ||
    !canSubmit ||
    !stellarAdapter ||
    !wallet.stellarDeployed ||
    !wallet.passkeyCredentialId ||
    !wallet.passkeyPublicKeySpki ||
    !wallet.passkeyRpId
  )
    return null;
  return { ...node, walletAddress: wallet.stellarAddress };
}

export function walletSwapRuntime(input: SwapInput) {
  const { wallet, db, now, stellarAdapter } = input;
  const node = accountNode(input);

  async function price(fromCurrency: string, toCurrency: string, amountCents: number) {
    if (!node) return unavailable();
    const pair = exchangePair.safeParse({ fromCurrency, toCurrency });
    if (!pair.success || !Number.isSafeInteger(amountCents) || amountCents <= 0)
      throw new WalletFailure('INVALID_PAIR', 400);
    const terms = await priceExchange({ ...node, ...pair.data, amountCents, now: now() }).catch(
      () => null
    );
    if (terms === 'too_costly') throw new WalletFailure('EXCHANGE_TOO_COSTLY', 409);
    return terms ?? unavailable();
  }

  /** One dollar is priced there and back, so a pair is only listed when it can be undone. */
  async function swapPairs() {
    return price('USD', 'EUR', 100).then(
      () => [
        { fromCurrency: 'USD', toCurrency: 'EUR' },
        { fromCurrency: 'EUR', toCurrency: 'USD' },
      ],
      () => []
    );
  }

  function ownerHash() {
    return hashSecretToken(
      JSON.stringify([
        wallet.workspaceId,
        wallet.customerId,
        wallet.stellarNetwork,
        wallet.stellarAddress,
        wallet.passkeyCredentialId,
      ]),
      'pasillo:wallet-quote:v2'
    );
  }

  function valid(terms: ExchangeTerms) {
    if (terms.network !== node?.network || terms.walletAddress !== node.walletAddress)
      return invalidQuote();
    if (Date.parse(terms.expiresAt) <= now().getTime())
      throw new WalletFailure('QUOTE_EXPIRED', 410);
    return terms;
  }

  async function quote(action: Extract<WalletAction, { kind: 'quote' }>) {
    if (!db) return unavailable();
    const terms = await price(action.fromCurrency, action.toCurrency, action.amountCents);
    const id = 'wq_' + crypto.randomUUID();
    const preview = view(id, terms);
    await walletStatement(
      db,
      'INSERT INTO wallet_quotes(id,owner_hash,terms_json,expires_at) VALUES (?,?,?,?)',
      id,
      await ownerHash(),
      JSON.stringify(terms),
      Date.parse(terms.expiresAt)
    ).run();
    return preview;
  }

  function storedTerms(result: unknown) {
    const row = z.object({ terms_json: z.string() }).safeParse(result);
    if (!row.success) return invalidQuote();
    const terms = exchangeTerms.safeParse(JSON.parse(row.data.terms_json));
    return terms.success ? valid(terms.data) : invalidQuote();
  }

  async function claim(id: string, approvalId?: string) {
    if (!db) return unavailable();
    const result = await walletStatement(
      db,
      approvalId
        ? 'UPDATE wallet_quotes SET approval_id=? WHERE id=? AND owner_hash=? AND expires_at>? AND locked_at IS NOT NULL AND (approval_id IS NULL OR approval_id=?) RETURNING terms_json'
        : 'UPDATE wallet_quotes SET locked_at=? WHERE id=? AND owner_hash=? AND expires_at>? AND locked_at IS NULL RETURNING terms_json',
      approvalId ?? now().getTime(),
      id,
      await ownerHash(),
      now().getTime(),
      ...(approvalId ? [approvalId] : [])
    ).first();
    return storedTerms(result);
  }

  async function requireFunds(currency: string, amountCents: number) {
    if (!node) return unavailable();
    await requireMainAccountFunds(wallet, node.network, stellarAdapter, currency, amountCents);
  }

  async function lockQuote(quoteId: string) {
    if (!db || !node) return unavailable();
    const preview = await walletStatement(
      db,
      'SELECT terms_json FROM wallet_quotes WHERE id=? AND owner_hash=? AND expires_at>? AND locked_at IS NULL',
      quoteId,
      await ownerHash(),
      now().getTime()
    ).first();
    const { fromCurrency, amountCents } = view(quoteId, storedTerms(preview));
    await requireFunds(fromCurrency, amountCents);
    return view(quoteId, await claim(quoteId));
  }

  async function forApproval(approval: PendingApprovalRecord) {
    const { fromCurrency, toCurrency, amountCents, quoteId } = approval.payload;
    if (
      approval.workspaceId !== wallet.workspaceId ||
      approval.createdByUserId !== wallet.customerId ||
      approval.status !== 'pending' ||
      Date.parse(approval.expiresAt) <= now().getTime() ||
      approval.actionType !== 'multicurrency_fx_convert' ||
      approval.currency !== fromCurrency ||
      typeof toCurrency !== 'string' ||
      approval.amountCents !== amountCents
    )
      return invalidQuote();
    if (quoteId === undefined && approval.sourceChannel !== 'web') {
      await requireFunds(approval.currency, approval.amountCents);
      return price(approval.currency, toCurrency, approval.amountCents);
    }
    if (typeof quoteId !== 'string') return invalidQuote();
    const locked = await claim(quoteId, approval.id);
    if (
      locked.fromCurrency !== fromCurrency ||
      locked.toCurrency !== toCurrency ||
      exchangeCents(locked).amountCents !== approval.amountCents
    )
      return invalidQuote();
    return locked;
  }

  return { swapPairs, quote, lockQuote, forApproval };
}

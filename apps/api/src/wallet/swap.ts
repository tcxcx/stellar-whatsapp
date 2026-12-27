import {
  type CustomerWalletRecord,
  type D1DatabaseLike,
  type HarnessStore,
  hashSecretToken,
  type PendingApprovalRecord,
} from '@stellar-whatsapp/db';
import type { WalletAdapter } from '@stellar-whatsapp/wallet-core';
import type { StellarNetwork, StellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import {
  createArcSubmitter,
  createEvmWalletAdapter,
  isVerifiedArcAccount,
} from '@stellar-whatsapp/wallet-evm';
import { z } from 'zod';
import type { ApiWorkerEnv } from '../app';
import { requireMainAccountFunds } from '../balances';
import { type WalletSwapTerms, supportedTerms, walletSwapTerms, swapAmounts } from '../fx/quote';
import { bridgeEnabled, fxChain } from '../fx/network';
import { parseArcSponsorPrivateKey } from '../fx/routes';
import {
  arcIssuer,
  compareDecimalStrings,
  discoverFxRegistry,
  getCanonicalArcRegistry,
  isStableFxAsset,
} from '../fx/stablefx';
import { decimalToMinorUnits, minorUnitsToDecimal } from '../fx/stablefx/providers';
import { walletStatement } from '../wallet-session';
import type { WalletAction, WalletQuote } from './contract';
import { WalletFailure } from './operations';

interface SwapInput {
  store: HarnessStore;
  db?: D1DatabaseLike;
  wallet: CustomerWalletRecord;
  env?: ApiWorkerEnv;
  now: Date | (() => Date);
  fetchImpl?: typeof fetch;
  evmAdapter?: WalletAdapter;
  stellarAdapter: StellarWalletAdapter | null;
  canSubmit?: boolean;
  requestFxJson(
    path: string,
    body: Record<string, unknown> | undefined,
    env: ApiWorkerEnv | undefined
  ): Promise<Response>;
}

function unavailable(): never {
  throw new WalletFailure('PROVIDER_UNAVAILABLE', 503);
}
function invalidQuote(): never {
  throw new WalletFailure('QUOTE_UNAVAILABLE', 409);
}

function view(quoteId: string, terms: WalletSwapTerms): WalletQuote {
  const amounts = swapAmounts(terms);
  if (!amounts.amountCents || !amounts.receiveCents) invalidQuote();
  return {
    quoteId,
    fromCurrency: 'USD',
    toCurrency: terms.toCurrency,
    ...amounts,
    receiveAmount: terms.toAmount,
    fromAsset: terms.fromAsset,
    toAsset: terms.toAsset,
    issuer: arcIssuer(terms.toAsset) ?? invalidQuote(),
    rate: terms.rate,
    expiresAt: terms.expiresAt,
    feeAmount: terms.feeAmount,
    minReceiveAmount: terms.minReceiveAmount,
  };
}

async function resolvePairs(
  { wallet, env, canSubmit, evmAdapter, fetchImpl }: SwapInput,
  now: () => Date
) {
  const chainId = env?.STABLEFX_CHAIN_ID && fxChain(env);
  const stellar: StellarNetwork = chainId === 5042 ? 'stellar-mainnet' : 'stellar-testnet';
  const arc = chainId === 5042 ? 'arc-mainnet' : 'arc-testnet';
  const signing =
    canSubmit ??
    !!(
      env?.STELLAR_SPONSOR_SECRET?.trim() ||
      env?.OZ_CHANNELS_API_KEY?.trim() ||
      env?.CHANNELS_API_KEY?.trim()
    );
  const submitter = env?.ARC_SUBMITTER_URL?.trim() && env?.ARC_SUBMITTER_TOKEN?.trim();
  const dex = env?.ARC_DEX_API_URL?.trim();
  const lifi =
    submitter &&
    env?.LIFI_ENABLED !== 'false' &&
    (env?.LIFI_ENABLED === 'true' || env?.LIFI_API_KEY?.trim());
  if (
    !chainId ||
    !env ||
    !signing ||
    env.STELLAR_NETWORK !== stellar ||
    !bridgeEnabled(env) ||
    !env.STABLEFX_HMAC_SECRET?.trim() ||
    !parseArcSponsorPrivateKey(env.ARC_SPONSOR_PRIVATE_KEY) ||
    (!submitter && !evmAdapter) ||
    (!dex && !lifi) ||
    wallet.stellarNetwork !== stellar ||
    !wallet.stellarDeployed ||
    wallet.arcNetwork !== arc ||
    !wallet.arcDeployed ||
    !/^0x(?!0{40}$)[A-Fa-f0-9]{40}$/.test(wallet.arcAddress) ||
    !wallet.passkeyCredentialId ||
    !wallet.passkeyPublicKeySpki ||
    !wallet.passkeyRpId
  )
    return null;
  const registry = env.ARC_FX_PAIRS_URL?.trim()
    ? await discoverFxRegistry({
        chainId,
        upstreamPairsUrl: env.ARC_FX_PAIRS_URL,
        fetchImpl,
        now,
        strictUpstream: true,
      })
    : getCanonicalArcRegistry(chainId, now);
  const pairs = [];
  for (const pair of registry.pairs) {
    if (
      pair.fromAsset === 'USDC' &&
      pair.fromCurrency === 'USD' &&
      isStableFxAsset(pair.toAsset) &&
      pair.toCurrency !== 'USD' &&
      /^[A-Z]{3}$/.test(pair.toCurrency)
    )
      pairs.push({ ...pair, issuer: arcIssuer(pair.toAsset) });
  }
  return { registry, pairs, stellar };
}

export async function walletSwapRuntime(input: SwapInput) {
  const { wallet, db, env, requestFxJson, fetchImpl, now: clock } = input;
  const now = typeof clock === 'function' ? clock : () => clock;
  const options = await resolvePairs(input, now).catch(() => null);
  const swapPairs = (options?.pairs ?? []).map(({ fromCurrency, toCurrency, toAsset, issuer }) => ({
    toAsset,
    issuer,
    fromCurrency,
    toCurrency,
  }));
  async function ownerHash() {
    return hashSecretToken(
      JSON.stringify([
        wallet.workspaceId,
        wallet.customerId,
        wallet.stellarNetwork,
        wallet.stellarAddress,
        wallet.arcNetwork,
        wallet.arcAddress.toLowerCase(),
        wallet.passkeyCredentialId,
      ]),
      'pasillo:wallet-quote:v1'
    );
  }
  async function verifyAccount() {
    if (!env || !options) return unavailable();
    const adapter =
      input.evmAdapter ??
      createEvmWalletAdapter({
        submitter: createArcSubmitter({
          url: env.ARC_SUBMITTER_URL!,
          token: env.ARC_SUBMITTER_TOKEN!,
          fetchImpl,
          now,
        }),
        rpcUrl: env.ARC_RPC_URL,
        fetchImpl,
        now,
      });
    const account = await adapter
      .createAccount({
        customerId: wallet.customerId,
        network: options.registry.network,
        passkey: {
          credentialId: wallet.passkeyCredentialId,
          publicKeySpkiBase64Url: wallet.passkeyPublicKeySpki,
          rpId: wallet.passkeyRpId,
          counter: wallet.passkeyCounter,
          createdAt: wallet.createdAt,
        },
      })
      .catch(() => null);
    if (
      !account ||
      !isVerifiedArcAccount(account) ||
      !account.deployed ||
      account.network !== options.registry.network ||
      account.address.toLowerCase() !== wallet.arcAddress.toLowerCase() ||
      account.customerId !== wallet.customerId ||
      account.primaryPasskeyId !== wallet.passkeyCredentialId
    )
      return unavailable();
  }
  function valid(terms: WalletSwapTerms) {
    if (
      !options ||
      !supportedTerms(terms, options.registry) ||
      terms.arcWalletAddress.toLowerCase() !== wallet.arcAddress.toLowerCase()
    )
      return invalidQuote();
    if (Date.parse(terms.expiresAt) <= now().getTime())
      throw new WalletFailure('QUOTE_EXPIRED', 410);
    return terms;
  }
  async function price(fromCurrency: string, toCurrency: string, amount: number, toAsset?: string) {
    if (!options) return unavailable();
    const pair = options.pairs.find(
      (p) => p.toCurrency === toCurrency && (toAsset === undefined || p.toAsset === toAsset)
    );
    if (!pair || pair.fromCurrency !== fromCurrency || !Number.isSafeInteger(amount) || amount <= 0)
      throw new WalletFailure('INVALID_PAIR', 400);
    await verifyAccount();
    const fromAmount = minorUnitsToDecimal(String(amount), 2);
    const response = await requestFxJson(
      '/v1/fx/quote',
      {
        fromAsset: pair.fromAsset,
        toAsset: pair.toAsset,
        fromAmount,
        chainId: pair.chainId,
        fromAddress: wallet.arcAddress,
        walletMode: 'customer_owned',
      },
      env
    );
    if (!response.ok) return unavailable();
    const raw = z
      .object({ ok: z.literal(true), quote: z.record(z.string(), z.unknown()) })
      .safeParse(await response.json());
    if (!raw.success) return unavailable();
    const parsed = walletSwapTerms.safeParse({
      ...raw.data.quote,
      toCurrency,
      toDecimals: options.registry.assets[pair.toAsset]?.decimals,
      arcWalletAddress: wallet.arcAddress,
    });
    if (
      !parsed.success ||
      parsed.data.toAsset !== pair.toAsset ||
      compareDecimalStrings(parsed.data.fromAmount, fromAmount) !== 0
    )
      return unavailable();
    return valid(parsed.data);
  }
  async function quote(action: Extract<WalletAction, { kind: 'quote' }>) {
    if (!db) return unavailable();
    const terms = await price(
      action.fromCurrency,
      action.toCurrency,
      action.amountCents,
      action.toAsset
    );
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
    return valid(walletSwapTerms.parse(JSON.parse(row.data.terms_json)));
  }
  async function claim(id: string, approvalId?: string) {
    if (!db || !options) return unavailable();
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
  async function lockQuote(quoteId: string) {
    if (!db || !options) return unavailable();
    const preview = await walletStatement(
      db,
      'SELECT terms_json FROM wallet_quotes WHERE id=? AND owner_hash=? AND expires_at>? AND locked_at IS NULL',
      quoteId,
      await ownerHash(),
      now().getTime()
    ).first();
    const quote = view(quoteId, storedTerms(preview));
    await requireMainAccountFunds(
      wallet,
      options.stellar,
      input.stellarAdapter,
      quote.fromCurrency,
      quote.amountCents
    );
    return view(quoteId, await claim(quoteId));
  }
  async function forApproval(approval: PendingApprovalRecord) {
    if (
      approval.workspaceId !== wallet.workspaceId ||
      approval.createdByUserId !== wallet.customerId ||
      approval.status !== 'pending' ||
      Date.parse(approval.expiresAt) <= now().getTime() ||
      approval.actionType !== 'multicurrency_fx_convert'
    )
      return invalidQuote();
    const { fromCurrency, toCurrency, toAsset, amountCents, quoteId } = approval.payload;
    if (
      fromCurrency !== 'USD' ||
      approval.currency !== fromCurrency ||
      typeof toCurrency !== 'string' ||
      (toAsset !== undefined && typeof toAsset !== 'string') ||
      approval.amountCents !== amountCents
    )
      return invalidQuote();
    if (quoteId === undefined && approval.sourceChannel !== 'web') {
      if (!options) return unavailable();
      await requireMainAccountFunds(
        wallet,
        options.stellar,
        input.stellarAdapter,
        fromCurrency,
        approval.amountCents
      );
      return price(fromCurrency, toCurrency, approval.amountCents, toAsset);
    }
    if (typeof quoteId !== 'string') return invalidQuote();
    const locked = await claim(quoteId, approval.id);
    if (
      locked.toCurrency !== toCurrency ||
      (toAsset !== undefined && locked.toAsset !== toAsset) ||
      decimalToMinorUnits(locked.fromAmount, 2) !== BigInt(approval.amountCents)
    )
      return invalidQuote();
    return locked;
  }
  return { swapPairs, quote, lockQuote, forApproval };
}

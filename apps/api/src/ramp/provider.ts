import { Keypair, StrKey } from '@stellar/stellar-sdk';
import type { PasskeyAssertionProof } from '@stellar-whatsapp/wallet-core';
import type { AnchorNetwork, AnchorSessionRecord, HarnessStore } from '@stellar-whatsapp/db';
import { ProviderNotConfiguredError } from '@stellar-whatsapp/intelligence';
import {
  assertSafeStellarHttpsUrl,
  createStellarWalletAdapter,
  completeSep45Login,
  prepareSep45Challenge,
  type PendingSep45Login,
  type Sep45Binding,
  getStellarNetworkContracts,
  type StellarWalletAdapter,
  isMoneyGramAnchorDomain,
  moneyGramAnchorDomains,
  isSep24SigningKey,
  isSep24Wallet,
  listVerifiedStellarAnchors,
  resolveMoneyGramAnchorDomain,
  startMoneyGramRampSession,
  startSep24InteractiveSession,
  verifySep24Callback,
} from '@stellar-whatsapp/wallet-stellar';
import { z } from 'zod';
import { anchorAmountCents, MoneyGramSessionSchema, Sep24SessionSchema } from './domain';
import { parseLiveRpcFlag, requireMainAccountFunds } from '../balances';

export interface RampProviderEnv {
  readonly STELLAR_NETWORK?: string;
  readonly STELLAR_LIVE_RPC?: string;
  readonly MONEYGRAM_WEB_AUTH_CONTRACT_ID?: string;
  readonly MONEYGRAM_CLIENT_DOMAIN_SECRET?: string;
  readonly PASILLO_WALLET_ORIGIN?: string;
  readonly STELLAR_SOROBAN_RPC_URL?: string;
  readonly RAMP_AUTH_URL?: string;
  readonly RAMP_AUTH_TOKEN?: string;
  readonly RAMP_CALLBACK_ORIGIN?: string;
  readonly MONEYGRAM_WEBHOOK_PUBLIC_KEY?: string;
  readonly MONEYGRAM_ANCHOR_DOMAIN?: string;
  readonly MONEYGRAM_CASH_COUNTRIES?: string;
  readonly MONEYGRAM_DEPOSIT_COUNTRIES?: string;
  readonly RAMP_ESTIMATE_TTL_SECONDS?: string;
  readonly MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED?: string;
  readonly SEP24_WEBHOOK_KEYS?: string;
}

export class AnchorError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 502 | 503
  ) {
    super(code);
  }
}

function https(value?: string) {
  if (!value?.trim()) return;
  try {
    return new URL(assertSafeStellarHttpsUrl(value.trim(), 'ramp endpoint'));
  } catch {
    return;
  }
}

function contractLoginClient(env: RampProviderEnv, callback: string | undefined) {
  const contractId = env.MONEYGRAM_WEB_AUTH_CONTRACT_ID?.trim();
  const secret = env.MONEYGRAM_CLIENT_DOMAIN_SECRET?.trim();
  if (!contractId && !secret) return undefined;
  if (
    !contractId ||
    !secret ||
    !StrKey.isValidContract(contractId) ||
    !StrKey.isValidEd25519SecretSeed(secret) ||
    callback !== env.PASILLO_WALLET_ORIGIN?.trim() ||
    !callback
  )
    return null;
  const publicKey = Keypair.fromSecret(secret).publicKey();
  if (publicKey === env.MONEYGRAM_WEBHOOK_PUBLIC_KEY?.trim()) return null;
  return {
    webAuthContractId: contractId,
    clientDomain: new URL(callback).hostname,
    clientSigningKey: publicKey,
  };
}

function providerConfig(env: RampProviderEnv = {}) {
  const network: AnchorNetwork | null =
    env.STELLAR_NETWORK === 'stellar-mainnet' || env.STELLAR_NETWORK === 'stellar-testnet'
      ? env.STELLAR_NETWORK
      : null;
  const destination = https(env.RAMP_CALLBACK_ORIGIN);
  const callback =
    destination &&
    destination.href === destination.origin + '/' &&
    !destination.hostname.endsWith('.')
      ? destination.origin
      : undefined;
  const auth = https(env.RAMP_AUTH_URL)?.toString();
  const token = env.RAMP_AUTH_TOKEN?.trim();
  const keys = new Map<string, string>();
  let moneyGramDomain: string | null = null;
  if (network && callback) {
    const mg =
      env.MONEYGRAM_ANCHOR_DOMAIN?.trim().toLowerCase() || resolveMoneyGramAnchorDomain(network);
    const key = env.MONEYGRAM_WEBHOOK_PUBLIC_KEY?.trim();
    if (key && isSep24SigningKey(key) && isMoneyGramAnchorDomain(network, mg)) {
      moneyGramDomain = mg;
      keys.set(mg, key);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(env.SEP24_WEBHOOK_KEYS ?? '{}');
    } catch {
      raw = null;
    }
    const pinned = z.record(z.string(), z.string()).safeParse(raw);
    if (pinned.success) {
      for (const provider of listVerifiedStellarAnchors(network)) {
        if (
          isMoneyGramAnchorDomain(network, provider.domain) ||
          !provider.assets.some((code) => code === 'USDC' || code === 'EURC')
        )
          continue;
        const publicKey = pinned.data[provider.domain];
        if (publicKey && isSep24SigningKey(publicKey) && ![...keys.values()].includes(publicKey))
          keys.set(provider.domain, publicKey);
      }
    }
  }
  const client = contractLoginClient(env, callback);
  return { network, callback, auth, token, keys, moneyGramDomain, client };
}

export function rampConfig(env: RampProviderEnv = {}) {
  const { network, auth, token, keys, moneyGramDomain, client } = providerConfig(env);
  return {
    network,
    moneyGramDomain,
    requiresPasskey: client !== undefined,
    moneyGramReady: Boolean(
      (client === undefined ? auth && token : client) &&
      moneyGramDomain &&
      env.MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED === 'true'
    ),
    sep24Anchors:
      auth && token ? [...keys.keys()].filter((domain) => domain !== moneyGramDomain) : [],
    memoSupported: false as const,
  };
}

const authorizationSchema = z.object({
  account: z.string(),
  anchorDomain: z.string(),
  network: z.string(),
  expiresAt: z.iso.datetime({ offset: true }),
  authToken: z.string().regex(/^[\x21-\x7e]{1,8192}$/),
});

export type MoneyGramInput = z.infer<typeof MoneyGramSessionSchema>;
type AnchorInput = MoneyGramInput | z.infer<typeof Sep24SessionSchema>;

export async function findAnchorTransaction(
  store: HarnessStore,
  binding: { network: AnchorNetwork; anchorDomain: string; externalTxId: string }
) {
  const { network, anchorDomain, externalTxId } = binding;
  if (!isMoneyGramAnchorDomain(network, anchorDomain))
    return store.getAnchorSessionByExternal(binding);
  const matches = (
    await Promise.all(
      moneyGramAnchorDomains(network).map((domain) =>
        store.getAnchorSessionByExternal({ network, anchorDomain: domain, externalTxId })
      )
    )
  ).filter((session) => session !== null);
  return matches.length === 1 ? matches[0]! : null;
}

async function partnerAuthorization(
  auth: string,
  token: string,
  request: {
    network: AnchorNetwork;
    account: string;
    anchorDomain: string;
    kind: 'withdraw' | 'deposit';
    assetCode: string;
    amount: string;
  },
  now: Date,
  fetchImpl: typeof fetch
) {
  const { network, account, anchorDomain } = request;
  const authorization = await fetchImpl(auth, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
    headers: {
      'Content-Type': 'application/json',
      authorization: 'Bearer ' + token,
      accept: 'application/json',
    },
    body: JSON.stringify(request),
  }).catch(() => null);
  if (!authorization?.ok) throw new AnchorError('ANCHOR_AUTH_UNAVAILABLE', 502);
  const parsed = authorizationSchema.safeParse(await authorization.json().catch(() => null));
  if (
    !parsed.success ||
    parsed.data.account !== account ||
    parsed.data.network !== network ||
    parsed.data.anchorDomain !== anchorDomain ||
    Date.parse(parsed.data.expiresAt) <= now.getTime()
  ) {
    throw new AnchorError('ANCHOR_AUTH_BINDING_MISMATCH', 502);
  }
  return { authToken: parsed.data.authToken, expiresAt: Date.parse(parsed.data.expiresAt) };
}

export function moneyGramClientToml(env: RampProviderEnv, origin: string) {
  const { network, client, callback } = providerConfig(env);
  if (!network || !client || callback !== origin) return;
  return (
    'NETWORK_PASSPHRASE = "' +
    getStellarNetworkContracts(network).networkPassphrase +
    '"\nSIGNING_KEY = "' +
    client.clientSigningKey +
    '"\n'
  );
}

type ContractLogin = { pending: PendingSep45Login; proof: PasskeyAssertionProof };

function loginOptions(env: RampProviderEnv, account: string, fetchImpl: typeof fetch) {
  const { network, client, moneyGramDomain } = providerConfig(env);
  if (
    !network ||
    !client ||
    !moneyGramDomain ||
    env.MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED !== 'true' ||
    !StrKey.isValidContract(account)
  )
    throw new AnchorError('CONTRACT_AUTH_UNAVAILABLE', 503);
  const binding: Sep45Binding = { ...client, account, anchorDomain: moneyGramDomain, network };
  const rpcUrl = env.STELLAR_SOROBAN_RPC_URL?.trim();
  if (rpcUrl && !https(rpcUrl)) throw new AnchorError('CONTRACT_AUTH_UNAVAILABLE', 503);
  return { binding, fetchImpl, rpcUrl: rpcUrl || undefined };
}

export function prepareMoneyGramLogin(
  env: RampProviderEnv,
  account: string,
  fetchImpl: typeof fetch = fetch
) {
  return prepareSep45Challenge(loginOptions(env, account, fetchImpl)).catch(() => {
    throw new AnchorError('CONTRACT_AUTH_UNAVAILABLE', 503);
  });
}

export async function startAnchorSession(
  store: HarnessStore,
  input: AnchorInput,
  env: RampProviderEnv | undefined,
  now: Date,
  fetchImpl: typeof fetch = globalThis.fetch,
  balanceAdapter?: StellarWalletAdapter | null,
  login?: ContractLogin
): Promise<AnchorSessionRecord> {
  const { network, auth, token, callback, keys, moneyGramDomain, client } = providerConfig(env);
  const isMoneyGram = !('anchorDomain' in input);
  const native = isMoneyGram && client !== undefined;
  const anchorDomain = isMoneyGram ? moneyGramDomain : input.anchorDomain;
  const assetCode = isMoneyGram ? 'USDC' : input.assetCode;
  if (
    !network ||
    !callback ||
    (!native && (!auth || !token)) ||
    !anchorDomain ||
    !keys.has(anchorDomain) ||
    (!isMoneyGram && anchorDomain === moneyGramDomain)
  ) {
    throw new ProviderNotConfiguredError(isMoneyGram ? 'MONEYGRAM' : 'SEP24', [
      ...(!network ? ['STELLAR_NETWORK'] : []),
      ...(!callback ? ['RAMP_CALLBACK_ORIGIN'] : []),
      ...(!auth ? ['RAMP_AUTH_URL'] : []),
      ...(!token ? ['RAMP_AUTH_TOKEN'] : []),
      ...(!anchorDomain ||
      !keys.has(anchorDomain) ||
      (!isMoneyGram && anchorDomain === moneyGramDomain)
        ? [isMoneyGram ? 'MONEYGRAM_WEBHOOK_PUBLIC_KEY' : 'SEP24_WEBHOOK_KEYS']
        : []),
    ]);
  }
  if (
    !isMoneyGram &&
    !listVerifiedStellarAnchors(network).some(
      (entry) => entry.domain === anchorDomain && entry.assets.includes(assetCode)
    )
  )
    throw new AnchorError('ANCHOR_ASSET_UNSUPPORTED', 422);
  const amountCents = anchorAmountCents(input.amount);
  if (!amountCents) throw new AnchorError('INVALID_ANCHOR_AMOUNT', 400);
  const wallet = await store.getCustomerWallet(input.customerId);
  if (!wallet || !wallet.stellarDeployed || !isSep24Wallet(wallet.stellarAddress))
    throw new AnchorError('WALLET_NOT_LINKED', 409);
  if (input.workspaceId !== undefined && wallet.workspaceId !== input.workspaceId)
    throw new AnchorError('ANCHOR_OWNER_MISMATCH', 403);
  if (wallet.stellarNetwork !== network || (input.network && input.network !== network))
    throw new AnchorError('ANCHOR_NETWORK_MISMATCH', 409);
  const account = wallet.stellarAddress;
  if (isMoneyGram && account.startsWith('C') && env?.MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED !== 'true')
    throw new ProviderNotConfiguredError('MONEYGRAM', ['MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED']);
  if (input.kind === 'withdraw') {
    const adapter =
      balanceAdapter === undefined
        ? parseLiveRpcFlag(env?.STELLAR_LIVE_RPC) === false
          ? null
          : createStellarWalletAdapter({ fetchImpl })
        : balanceAdapter;
    await requireMainAccountFunds(
      wallet,
      network,
      adapter,
      assetCode === 'USDC' ? 'USD' : 'EUR',
      amountCents
    );
  }
  let authToken: string;
  let expiresAt: number;
  if (native) {
    if (
      !login ||
      !env?.MONEYGRAM_CLIENT_DOMAIN_SECRET ||
      !client ||
      wallet.passkeyRpId !== client.clientDomain
    )
      throw new AnchorError('CONTRACT_AUTH_REQUIRED', 409);
    const result = await completeSep45Login({
      ...loginOptions(env, account, fetchImpl),
      pending: login.pending,
      clientSecret: env.MONEYGRAM_CLIENT_DOMAIN_SECRET.trim(),
      proof: login.proof,
      passkey: {
        rpId: wallet.passkeyRpId,
        credentialId: wallet.passkeyCredentialId,
        publicKeySpkiBase64Url: wallet.passkeyPublicKeySpki,
        counter: wallet.passkeyCounter,
        createdAt: wallet.createdAt,
      },
    }).catch((e: unknown) => {
      if (e instanceof Error && e.message === 'SEP45_PASSKEY_REJECTED')
        throw new AnchorError('INVALID_PASSKEY', 403);
      throw new AnchorError('CONTRACT_AUTH_UNAVAILABLE', 503);
    });
    if (
      result.counter > 0 &&
      !(await store.updateCustomerWalletPasskeyCounter(
        wallet.customerId,
        result.counter,
        wallet.passkeyCredentialId
      ))
    )
      throw new AnchorError('INVALID_PASSKEY', 403);
    authToken = result.token;
    expiresAt = Number.POSITIVE_INFINITY;
  } else {
    if (login || !auth || !token) throw new AnchorError('CONTRACT_AUTH_UNAVAILABLE', 503);
    ({ authToken, expiresAt } = await partnerAuthorization(
      auth,
      token,
      { network, account, anchorDomain, kind: input.kind, assetCode, amount: input.amount },
      now,
      fetchImpl
    ));
  }
  const parts = authToken.split('.');
  if (native && parts.length !== 3) throw new AnchorError('ANCHOR_AUTH_BINDING_MISMATCH', 502);
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(atob(parts[1]!.replaceAll('-', '+').replaceAll('_', '/')));
      if (
        payload.sub !== account ||
        !Number.isSafeInteger(payload.exp) ||
        payload.exp <= now.getTime() / 1000
      ) {
        throw new Error('Unexpected subject or expiration');
      }
      expiresAt = Math.min(expiresAt, payload.exp * 1000);
    } catch {
      throw new AnchorError('ANCHOR_AUTH_BINDING_MISMATCH', 502);
    }
  }
  const request = {
    network,
    anchorDomain,
    account,
    kind: input.kind,
    assetCode,
    amount: input.amount,
    lang: input.lang,
    authToken,
    fetchImpl,
  };
  const response = isMoneyGram
    ? await startMoneyGramRampSession(request)
    : await startSep24InteractiveSession(request);
  if (!response.ok && response.reason === 'amount_outside_provider_limits')
    throw new AnchorError('RAMP_AMOUNT_OUTSIDE_PROVIDER_LIMITS', 422);
  if (!response.ok && response.reason === 'unsupported_anchor_mode')
    throw new AnchorError('RAMP_PROVIDER_TERMS_UNAVAILABLE', 503);
  if (
    !response.ok ||
    response.status !== 'interactive_ready' ||
    !response.interactiveUrl ||
    !response.transactionId ||
    response.transactionId.length > 256 ||
    response.anchorDomain !== anchorDomain
  )
    throw new AnchorError('ANCHOR_SESSION_UNAVAILABLE', 502);
  const interactive = new URL(response.interactiveUrl);
  if (!isMoneyGram) {
    interactive.searchParams.set(
      'on_change_callback',
      callback + '/v1/webhooks/ramp?anchor=' + encodeURIComponent(anchorDomain)
    );
  }
  const nowIso = now.toISOString();
  return store.saveAnchorSession({
    network,
    walletAddress: account,
    customerId: wallet.customerId,
    workspaceId: wallet.workspaceId,
    anchorDomain,
    kind: input.kind,
    externalTxId: response.transactionId,
    interactiveUrl: interactive.toString(),
    assetCode,
    amountCents,
    status: 'interactive_ready',
    expiresAt: new Date(expiresAt).toISOString(),
    createdAt: nowIso,
    updatedAt: nowIso,
  });
}

export function verifyAnchorNotification(input: {
  env?: RampProviderEnv;
  moneyGram: boolean;
  anchor?: string;
  rawBody: string;
  signature?: string;
  now: Date;
}) {
  const { network, callback, keys, moneyGramDomain } = providerConfig(input.env);
  const anchorDomain = input.moneyGram ? moneyGramDomain : input.anchor;
  const signingKey = anchorDomain ? keys.get(anchorDomain) : undefined;
  if (!network || !callback || (input.moneyGram && !moneyGramDomain) || !keys.size)
    throw new ProviderNotConfiguredError(input.moneyGram ? 'MONEYGRAM' : 'SEP24', [
      'STELLAR_NETWORK',
      'RAMP_CALLBACK_ORIGIN',
      input.moneyGram ? 'MONEYGRAM_WEBHOOK_PUBLIC_KEY' : 'SEP24_WEBHOOK_KEYS',
    ]);
  if (
    !signingKey ||
    !anchorDomain ||
    (!input.moneyGram && anchorDomain === moneyGramDomain) ||
    !verifySep24Callback({
      signingKey,
      host: new URL(callback).hostname,
      signature: input.signature ?? '',
      rawBody: input.rawBody,
      nowSeconds: Math.floor(input.now.getTime() / 1000),
      moneyGram: input.moneyGram,
    })
  ) {
    throw new AnchorError('INVALID_ANCHOR_SIGNATURE', 401);
  }
  return { network, anchorDomain };
}

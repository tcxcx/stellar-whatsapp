/**
 * How USDC crosses between networks, through Circle's CCTP V2.
 *
 * A transfer burns on one network, waits for Circle to attest the burn and mints on the other. One
 * Durable Object per transfer does the waiting, so nobody has to call again for it to finish.
 *
 *   const { maxFee, finality } = await quoteCctp({ from, to, amount });
 *   const terms = await cctpTerms({ id, purpose, from, to, sender, recipient, amount, maxFee, finality });
 *   await startCctpTransfer(env, terms, burn);
 *   const transfer = await readCctpTransfer(env, id); // reading also asks for a fresh check
 *
 * Amounts are USDC with 6 decimals on every network. `burn` says who burns:
 *   { by: 'worker', before }    this Worker, with the key CCTP_KEYS names, and never after `before`. If
 *                               the purpose has a maySign, it waits for that answer first
 *   { by: 'wallet' }            a person, by sending cctpBurnCalls(terms) from their own EVM wallet
 *   { by: 'sent', txHash }      it was already sent, for example through a passkey approval. That
 *                               burn must carry exactly these terms, hook data included
 *
 * Starting an id twice with the same terms is one transfer, and with other terms it is refused.
 * `done` means the destination network reports Circle's message as used, in a block it can no longer
 * drop. `failed` means the source network proves the burn never happened, so no money moved. Anything
 * else is still being worked on, and cctpStatus calls it `checking` once it takes longer than it
 * should. A burn that its network drops goes back a step, so `burned` can turn into `failed`.
 *
 * To act on each change, or to decide when this Worker may sign, add your purpose to OWNERS in
 * cctp-transfers.ts.
 *
 * Into Stellar this Worker pays for the mint, so it needs STELLAR_SPONSOR_SECRET or a Channels key.
 * Into an EVM network Circle mints for a fee taken from the amount, so no key is needed there. When
 * Circle gives up, which it does if its price rises too late for us to see, or takes too long, this
 * Worker mints with the key CCTP_KEYS names for that network. Without one it stays `checking`.
 */
import { ProviderNotConfiguredError } from '@stellar-whatsapp/intelligence';
import {
  buildCctpForwarderHookData,
  getTreasuryChainSpec,
  normalizeTreasuryAddress,
  type TreasuryCctpChainConfig,
  type TreasuryChainId,
  type TreasuryChainSpec,
} from '@stellar-whatsapp/wallet-core';
import {
  cancelEvmTransaction,
  type CctpBurn,
  evmAddress,
  evmBurnCalls,
  type EvmCctpNetwork,
  findEvmBurn,
  isEvmMessageUsed,
  quoteEvmBurnCost,
  readEvmBalances,
  readEvmBlock,
  readEvmTransaction,
  readIrisCctpV2Attestation,
  sendEvmTransaction,
  signEvmBurn,
  signEvmMint,
} from '@stellar-whatsapp/wallet-evm';
import {
  buildCctpForwarderMintAndForwardHostFunction,
  createStellarRelayerFromEnv,
  isStellarMessageUsed,
  readStellarBalances,
  readStellarTransaction,
  sendStellarTransaction,
  signStellarBurn,
  STELLAR_BURN_MAX_COST,
  stellarAddress,
  stellarAddressBytes32,
  type StellarNetwork,
  type StellarRelayerEnv,
} from '@stellar-whatsapp/wallet-stellar';
import { z } from 'zod';

type Hex = `0x${string}`;

export type CctpPurpose = 'treasury' | 'deposit' | 'exchange';

export const CCTP_KEYS = {
  treasury: { stellar: 'TREASURY_STELLAR_SECRET', evm: 'TREASURY_EVM_PRIVATE_KEY' },
  exchange: { stellar: undefined, evm: 'ARC_SPONSOR_PRIVATE_KEY' },
  deposit: { stellar: undefined, evm: undefined },
} as const satisfies Record<CctpPurpose, object>;

export interface CctpEnv extends StellarRelayerEnv {
  readonly CCTP_TRANSFERS?: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
  readonly ARC_RPC_URL?: string;
  readonly ARC_SPONSOR_PRIVATE_KEY?: string;
  readonly TREASURY_STELLAR_SECRET?: string;
  readonly TREASURY_EVM_PRIVATE_KEY?: string;
}

/** What is moving, whichever bridge carries it. Fixed at the start. */
export interface TransferTerms {
  readonly id: string;
  readonly purpose: CctpPurpose;
  readonly from: TreasuryChainId;
  readonly to: TreasuryChainId;
  readonly sender: string;
  readonly recipient: string;
  readonly amount: string;
  /** The most the source network may charge this Worker for each transaction, in its own coin. */
  readonly maxNetworkCost?: string;
}

/** Circle's message is checked against all of it. */
export interface CctpTerms extends TransferTerms {
  readonly maxFee: string;
  /** The most this Worker pays on an EVM network to deliver the money itself, in its own coin. */
  readonly maxDeliveryCost?: string;
  readonly finality: 1000 | 2000;
  readonly hookData: Hex;
}

export type CctpBurnSource =
  | { readonly by: 'worker'; readonly before: number }
  | { readonly by: 'wallet' }
  | { readonly by: 'sent'; readonly txHash: string; readonly expiresAt?: number };

export type CctpProgress =
  | { readonly at: 'waiting'; readonly fromBlock: number }
  | { readonly at: 'signing'; readonly before: number; readonly priceRose?: true }
  | {
      readonly at: 'burning';
      readonly burnTxHash: string;
      /** Stellar proves a loss by its deadline, an EVM network by its nonce. */
      readonly expiresAt?: number;
      readonly nonce?: number;
      readonly lostAt?: number;
    }
  | {
      readonly at: 'burned';
      readonly burnTxHash: string;
      /** Where to go back to if the source network drops the burn before Circle attests it. */
      readonly nonce?: number;
      readonly fromBlock?: number;
    }
  | {
      readonly at: 'minting';
      readonly burnTxHash: string;
      readonly nonce: Hex;
      readonly received: string;
      readonly expires: boolean;
      readonly message: Hex;
      readonly attestation: Hex;
      readonly mintSentAt?: number;
    }
  | {
      readonly at: 'done';
      readonly burnTxHash: string;
      readonly mintTxHash: string | null;
      readonly received: string;
    }
  | {
      readonly at: 'failed';
      readonly reason:
        | 'never_sent'
        | 'reverted'
        | 'too_late'
        | 'balance_too_low'
        | 'fee_rose'
        | 'refused';
    };

export interface CctpTransfer<Terms extends TransferTerms = CctpTerms> {
  readonly terms: Terms;
  readonly progress: CctpProgress;
  /** When `progress.at` last changed, in milliseconds. */
  readonly since: number;
}

/** Whether this Worker may sign now. Asked before each transaction, so it has to be safe to repeat. */
export type CctpPermission = 'yes' | 'not_yet' | 'no';
export type AskPermission = (transfer: CctpTransfer<TransferTerms>) => Promise<CctpPermission>;

const MINUTE = 60_000;
const WATCH_WALLET_FOR = 7 * 24 * 60 * MINUTE;
const LOSS_MUST_HOLD_FOR = 2 * MINUTE;
const CANCEL_UNSEEN_AFTER = 3 * MINUTE;
const RETRY_MINT_AFTER = 1.5 * MINUTE;
/** Circle's attestation of a fast burn lasts 24 hours. */
const REATTEST_AFTER = 12 * 60 * MINUTE;
const LATE_AFTER = {
  waiting: Number.POSITIVE_INFINITY,
  signing: 2 * MINUTE,
  burning: 3 * MINUTE,
  burned: 25 * MINUTE,
  minting: 5 * MINUTE,
};

/** Circle mints for us. https://developers.circle.com/cctp/concepts/forwarding-service.md */
const FORWARD_HOOK = `0x${'cctp-forward'
  .split('')
  .map((letter) => letter.charCodeAt(0).toString(16))
  .join('')
  .padEnd(64, '0')}` as Hex;
const ZERO = `0x${'0'.repeat(64)}` as Hex;

/**
 * Public nodes that need no key, the widest log search each one accepts, and the finality to ask
 * for. Fast transfers exist only where standard finality takes minutes. `settles` is how long a
 * block there can still be dropped, for the networks where that is minutes and not seconds.
 * https://developers.circle.com/cctp/concepts/finality-and-block-confirmations.md
 *
 * `maxDelivery` caps what this Worker pays to deliver the money when Circle does not, in the
 * network's own coin with 18 decimals. A delivery on Arc cost 0.004 USDC.
 */
const EVM_NODES: Partial<
  Record<
    TreasuryChainId,
    {
      rpcUrl: string;
      logRange: number;
      finality: 1000 | 2000;
      settles?: number;
      maxDelivery: bigint;
    }
  >
> = {
  'arc-testnet': {
    rpcUrl: 'https://rpc.testnet.arc.io',
    logRange: 1000,
    finality: 2000,
    maxDelivery: 10n ** 17n,
  },
  'arc-mainnet': {
    rpcUrl: 'https://rpc.mainnet.arc.io',
    logRange: 1000,
    finality: 2000,
    maxDelivery: 10n ** 17n,
  },
  'avalanche-fuji': {
    rpcUrl: 'https://api.avax-test.network/ext/bc/C/rpc',
    logRange: 100,
    finality: 2000,
    maxDelivery: 10n ** 16n,
  },
  'ethereum-sepolia': {
    rpcUrl: 'https://ethereum-sepolia-rpc.publicnode.com',
    logRange: 1000,
    finality: 1000,
    settles: 20 * MINUTE,
    maxDelivery: 2n * 10n ** 15n,
  },
  'base-sepolia': {
    rpcUrl: 'https://sepolia.base.org',
    logRange: 200,
    finality: 1000,
    settles: 22 * MINUTE,
    maxDelivery: 2n * 10n ** 14n,
  },
  'arbitrum-sepolia': {
    rpcUrl: 'https://sepolia-rollup.arbitrum.io/rpc',
    logRange: 1000,
    finality: 1000,
    settles: 22 * MINUTE,
    maxDelivery: 2n * 10n ** 14n,
  },
};

type CctpSpec = TreasuryChainSpec & { readonly cctp: TreasuryCctpChainConfig };

function cctpSpec(network: TreasuryChainId): CctpSpec {
  const spec = getTreasuryChainSpec(network);
  if (!spec?.cctp || (spec.family === 'evm' && !EVM_NODES[network]))
    throw new Error('CCTP_NETWORK_UNAVAILABLE');
  return spec as CctpSpec;
}

export function isCctpRoute(from: TreasuryChainId, to: TreasuryChainId): boolean {
  try {
    return from !== to && cctpSpec(from).environment === cctpSpec(to).environment;
  } catch {
    return false;
  }
}

export function evmNetwork(env: CctpEnv | undefined, network: TreasuryChainId): EvmCctpNetwork {
  const { cctp, evmChainId, nativeGasAsset } = cctpSpec(network);
  const node = EVM_NODES[network];
  if (!node || !evmChainId) throw new Error('CCTP_NETWORK_UNAVAILABLE');
  const arcUrl = network === 'arc-testnet' && env?.ARC_RPC_URL?.trim();
  return {
    chainId: evmChainId,
    rpcUrl: arcUrl || node.rpcUrl,
    logRange: node.logRange,
    paysInUsdc: nativeGasAsset === 'USDC',
    usdc: cctp.usdcContract as Hex,
    tokenMessenger: cctp.tokenMessenger as Hex,
    messageTransmitter: cctp.messageTransmitter as Hex,
  };
}

export function stellarNetwork(env: CctpEnv | undefined, network: TreasuryChainId) {
  return { network: network as StellarNetwork, rpcUrl: env?.STELLAR_SOROBAN_RPC_URL };
}

function bytes32(address: string): Hex {
  return address.startsWith('0x')
    ? `0x${address.slice(2).toLowerCase().padStart(64, '0')}`
    : stellarAddressBytes32(address);
}

/** Where the burn sends the money. A mint into Stellar that skips Circle's forwarder is lost. */
function burnOf(terms: CctpTerms): CctpBurn {
  const { cctp } = cctpSpec(terms.to);
  return {
    amount: BigInt(terms.amount),
    destinationDomain: cctp.domain,
    mintRecipient: bytes32(cctp.cctpForwarder ?? terms.recipient),
    destinationCaller: cctp.cctpForwarder ? bytes32(cctp.cctpForwarder) : ZERO,
    maxFee: BigInt(terms.maxFee),
    finality: terms.finality,
    hookData: terms.hookData,
  };
}

/** What an account must hold on the destination, so that a transfer Circle gives up on still arrives. */
export function cctpDeliveryCost(to: TreasuryChainId): bigint {
  return EVM_NODES[to]?.maxDelivery ?? 0n;
}

/** The two calls a person's own EVM wallet sends, in order. */
export function cctpBurnCalls(terms: CctpTerms) {
  return evmBurnCalls(evmNetwork(undefined, terms.from), burnOf(terms));
}

export async function cctpTerms(
  input: Omit<CctpTerms, 'hookData' | 'maxDeliveryCost'>
): Promise<CctpTerms> {
  if (!isCctpRoute(input.from, input.to)) throw new Error('CCTP_NETWORK_UNAVAILABLE');
  if (!/^[A-Za-z0-9_:-]{8,160}$/.test(input.id)) throw new Error('CCTP_ID_INVALID');
  if (
    !/^[1-9]\d{0,17}$/.test(input.amount) ||
    !/^\d{1,18}$/.test(input.maxFee) ||
    BigInt(input.maxFee) >= BigInt(input.amount)
  )
    throw new Error('CCTP_AMOUNT_INVALID');
  const to = cctpSpec(input.to);
  const recipient = normalizeTreasuryAddress(input.recipient, to.family);
  // Our own id travels with the burn, so it can be found on chain without trusting who reports it.
  const id = new TextEncoder().encode(`pasillo:cctp:${input.id}`);
  const tag = [...new Uint8Array(await crypto.subtle.digest('SHA-256', id))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return {
    ...input,
    sender: normalizeTreasuryAddress(input.sender, cctpSpec(input.from).family),
    recipient,
    ...(to.family === 'evm' ? { maxDeliveryCost: String(cctpDeliveryCost(input.to)) } : {}),
    hookData: to.cctp.cctpForwarder
      ? `${buildCctpForwarderHookData(recipient)}${tag}`
      : FORWARD_HOOK,
  };
}

const FeesSchema = z.array(
  z.object({
    finalityThreshold: z.number(),
    minimumFee: z.number().min(0).max(100),
    forwardFee: z
      .object({ med: z.number().int().positive(), high: z.number().int().positive() })
      .optional(),
  })
);

/**
 * Circle's price right now. It keeps all of `maxFee` when it mints for us, and only what the burn
 * costs otherwise. https://developers.circle.com/cctp/concepts/fees.md
 */
export async function quoteCctp(route: {
  readonly from: TreasuryChainId;
  readonly to: TreasuryChainId;
  readonly amount: string;
}): Promise<{ maxFee: string; minimumFee: string; finality: 1000 | 2000 }> {
  if (!isCctpRoute(route.from, route.to)) throw new Error('CCTP_NETWORK_UNAVAILABLE');
  const from = cctpSpec(route.from).cctp;
  const to = cctpSpec(route.to);
  const forwarded = to.family === 'evm';
  const response = await globalThis.fetch(
    `${from.irisApiBaseUrl}/v2/burn/USDC/fees/${from.domain}/${to.cctp.domain}${forwarded ? '?forward=true' : ''}`,
    { redirect: 'manual', signal: AbortSignal.timeout(10_000) }
  );
  if (!response.ok) throw new Error('CCTP_FEES_UNAVAILABLE');
  const finality = EVM_NODES[route.from]?.finality ?? 2000;
  const fee = FeesSchema.parse(await response.json()).find(
    (entry) => entry.finalityThreshold === finality
  );
  if (!fee || (forwarded && !fee.forwardFee)) throw new Error('CCTP_FEES_UNAVAILABLE');
  const hundredthsOfBps = BigInt(Math.round(fee.minimumFee * 100));
  const burnFee = (BigInt(route.amount) * hundredthsOfBps + 999_999n) / 1_000_000n;
  const forward = fee.forwardFee ?? { med: 0, high: 0 };
  return {
    maxFee: ((burnFee * 12n + 9n) / 10n + BigInt(forward.high)).toString(),
    minimumFee: (burnFee + BigInt(forward.med)).toString(),
    finality,
  };
}

/** A good `maxNetworkCost`. A burn takes up to two transactions, and each can cost this much. */
export async function quoteCctpNetworkCost(
  env: CctpEnv | undefined,
  from: TreasuryChainId
): Promise<string> {
  const stellar = cctpSpec(from).family === 'stellar';
  return String(stellar ? STELLAR_BURN_MAX_COST : await quoteEvmBurnCost(evmNetwork(env, from)));
}

/** USDC with 6 decimals, and the network's own coin in its smallest unit. On Arc both are the same money. */
export async function readCctpBalances(
  env: CctpEnv | undefined,
  network: TreasuryChainId,
  address: string
): Promise<{ readonly usdc: string; readonly coin: string }> {
  const stellar = cctpSpec(network).family === 'stellar';
  const { usdc, coin } = stellar
    ? await readStellarBalances(stellarNetwork(env, network), address)
    : await readEvmBalances(evmNetwork(env, network), address as Hex);
  return { usdc: String(stellar ? usdc / 10n : usdc), coin: String(coin) };
}

/** https://developers.circle.com/cctp/references/technical-guide.md */
export function readCctpMessage(
  terms: CctpTerms,
  message: Hex
): { readonly nonce: Hex; readonly received: string; readonly expires: boolean } {
  const raw = message.slice(2).toLowerCase();
  const field = (offset: number, size = 32): Hex =>
    `0x${raw.slice(offset * 2, (offset + size) * 2)}`;
  const from = cctpSpec(terms.from).cctp;
  const to = cctpSpec(terms.to).cctp;
  const burn = burnOf(terms);
  if (raw.length <= 376 * 2) throw new Error('CCTP_MESSAGE_MISMATCH');
  const fee = BigInt(field(312));
  if (
    BigInt(field(0, 4)) !== 1n ||
    BigInt(field(4, 4)) !== BigInt(from.domain) ||
    BigInt(field(8, 4)) !== BigInt(to.domain) ||
    field(44) !== bytes32(from.tokenMessenger) ||
    field(76) !== bytes32(to.tokenMessenger) ||
    field(108) !== burn.destinationCaller ||
    BigInt(field(148, 4)) !== 1n ||
    field(152) !== bytes32(from.usdcContract) ||
    field(184) !== burn.mintRecipient ||
    BigInt(field(216)) !== burn.amount ||
    field(248) !== bytes32(terms.sender) ||
    fee > burn.maxFee ||
    `0x${raw.slice(376 * 2)}` !== terms.hookData.toLowerCase()
  )
    throw new Error('CCTP_MESSAGE_MISMATCH');
  return {
    nonce: field(12),
    received: (burn.amount - fee).toString(),
    expires: BigInt(field(344)) !== 0n,
  };
}

function signerOf(env: CctpEnv | undefined, purpose: CctpPurpose, network: TreasuryChainId) {
  const { family } = cctpSpec(network);
  const setting = CCTP_KEYS[purpose][family];
  const key = setting && env?.[setting]?.trim();
  const unset = { setting: setting ?? 'CCTP_SIGNER', key: null, address: null };
  if (!setting || !key) return unset;
  try {
    const address = family === 'stellar' ? stellarAddress(key) : evmAddress(key).toLowerCase();
    return { setting, key, address };
  } catch {
    return unset;
  }
}

/** The account this Worker burns from for a purpose, or null when it has no working key. */
export function cctpSender(
  env: CctpEnv | undefined,
  purpose: CctpPurpose,
  network: TreasuryChainId
): string | null {
  return signerOf(env, purpose, network).address;
}

/** What a deploy must still set before this route works. */
export function missingCctpSettings(
  env: CctpEnv | undefined,
  route: Pick<CctpTerms, 'purpose' | 'from' | 'to'>,
  by: CctpBurnSource['by']
): readonly string[] {
  const missing: string[] = [];
  if (!env?.CCTP_TRANSFERS) missing.push('CCTP_TRANSFERS');
  if (by === 'worker') {
    const signer = signerOf(env, route.purpose, route.from);
    if (!signer.key) missing.push(signer.setting);
  }
  if (cctpSpec(route.to).family === 'stellar' && !createStellarRelayerFromEnv(env ?? {}))
    missing.push('STELLAR_SPONSOR_SECRET');
  return missing;
}

/** The first saved state. Fails here, before any money moves, when the source cannot be read. */
export async function openCctpTransfer(
  env: CctpEnv,
  terms: TransferTerms,
  burn: CctpBurnSource
): Promise<CctpProgress> {
  const missing = missingCctpSettings(env, terms, burn.by);
  if (missing.length) throw new ProviderNotConfiguredError('CCTP', missing);
  if (burn.by === 'sent')
    return {
      at: 'burning',
      burnTxHash: burn.txHash,
      ...(burn.expiresAt === undefined ? {} : { expiresAt: burn.expiresAt }),
    };
  if (burn.by === 'wallet')
    return { at: 'waiting', fromBlock: await readEvmBlock(evmNetwork(env, terms.from)) };
  if (signerOf(env, terms.purpose, terms.from).address !== terms.sender)
    throw new Error('CCTP_SENDER_MISMATCH');
  return { at: 'signing', before: burn.before };
}

export interface Step {
  readonly progress: CctpProgress;
  /** Runs only after `progress` is saved, so a crash can lose a broadcast but never repeat one. */
  readonly broadcast?: () => Promise<void>;
}

const failed = (reason: Extract<CctpProgress, { at: 'failed' }>['reason']): Step => ({
  progress: { at: 'failed', reason },
});

/** Signs only once the owner allows it, for no more than was agreed, and never after `before`. */
export async function signWhenAllowed(
  env: CctpEnv,
  transfer: CctpTransfer<TransferTerms>,
  progress: Extract<CctpProgress, { at: 'signing' }>,
  now: number,
  maySign: AskPermission,
  sign: (key: string) => Promise<Step | 'allowance_raised' | 'balance_too_low' | 'cost_too_high'>
): Promise<Step | null> {
  const { terms } = transfer;
  if (now > progress.before) return failed(progress.priceRose ? 'fee_rose' : 'too_late');
  const allowed = async () => {
    const answer = await maySign(transfer);
    return answer === 'yes' || (answer === 'no' ? failed('refused') : null);
  };
  const before = await allowed();
  if (before !== true) return before;
  const { key, address } = signerOf(env, terms.purpose, terms.from);
  if (!key || address !== terms.sender) throw new Error('CCTP_SENDER_MISMATCH');
  const signed = await sign(key);
  // Pricing and signing ask the network several times, and the owner may freeze everything meanwhile.
  const after = await allowed();
  if (after !== true) return after;
  // Nobody delivers an underpaid transfer, so it stays here until the price is right again.
  if (signed === 'cost_too_high') return { progress: { ...progress, priceRose: true } };
  if (signed === 'balance_too_low') return failed(signed);
  return signed === 'allowance_raised' ? null : signed;
}

async function signBurn(env: CctpEnv, terms: CctpTerms, key: string) {
  const { minimumFee } = await quoteCctp(terms);
  if (BigInt(minimumFee) > BigInt(terms.maxFee)) return 'cost_too_high';
  const maxCost = terms.maxNetworkCost === undefined ? undefined : BigInt(terms.maxNetworkCost);
  if (cctpSpec(terms.from).family === 'stellar') {
    const network = stellarNetwork(env, terms.from);
    const signed = await signStellarBurn(network, key, burnOf(terms), maxCost);
    return typeof signed === 'string' ? signed : sendOnStellar(network, signed);
  }
  const network = evmNetwork(env, terms.from);
  const signed = await signEvmBurn(network, key, burnOf(terms), maxCost);
  if (typeof signed === 'string') return signed;
  return {
    progress: { at: 'burning', burnTxHash: signed.txHash, nonce: signed.nonce },
    broadcast: () => sendEvmTransaction(network, signed.raw),
  } satisfies Step;
}

export function sendOnStellar(
  network: ReturnType<typeof stellarNetwork>,
  { txHash, expiresAt, raw }: { txHash: string; expiresAt: number; raw: string }
): Step {
  return {
    progress: { at: 'burning', burnTxHash: txHash, expiresAt },
    broadcast: () => sendStellarTransaction(network, raw),
  };
}

/** Finds out whether the source network took the transaction, or proves that it never will. */
export async function settleBurn(
  env: CctpEnv,
  { terms, since }: CctpTransfer<TransferTerms>,
  progress: Extract<CctpProgress, { at: 'burning' }>,
  now: number
): Promise<Step | null> {
  const { burnTxHash, expiresAt, nonce, lostAt } = progress;
  const burned: Step = {
    progress: { at: 'burned', burnTxHash, ...(nonce === undefined ? {} : { nonce }) },
  };
  if (cctpSpec(terms.from).family === 'stellar') {
    const sent = { txHash: burnTxHash, expiresAt };
    const outcome = await readStellarTransaction(stellarNetwork(env, terms.from), sent);
    if (outcome === 'confirmed') return burned;
    if (outcome === 'failed') return failed('reverted');
    return outcome === 'expired' ? failed('never_sent') : null;
  }
  const network = evmNetwork(env, terms.from);
  const outcome = await readEvmTransaction(network, {
    txHash: burnTxHash as Hex,
    sender: terms.sender as Hex,
    nonce,
  });
  if (outcome === 'confirmed') return burned;
  if (outcome !== 'pending') {
    // One node that lags behind can miss a burn, so a loss has to look the same for a while.
    if (lostAt === undefined) return { progress: { ...progress, lostAt: now } };
    if (now - lostAt < LOSS_MUST_HOLD_FOR) return null;
    return failed(outcome === 'reverted' ? 'reverted' : 'never_sent');
  }
  const { lostAt: _, ...unseen } = progress;
  const { key } = signerOf(env, terms.purpose, terms.from);
  if (nonce === undefined || !key || now - since < CANCEL_UNSEEN_AFTER)
    return lostAt === undefined ? null : { progress: unseen };
  return { progress: unseen, broadcast: () => cancelEvmTransaction(network, key, nonce) };
}

/** Goes back a step when the source network dropped a burn it had confirmed. */
async function recheckBurn(
  env: CctpEnv,
  { terms, since }: CctpTransfer,
  { burnTxHash, nonce, fromBlock }: Extract<CctpProgress, { at: 'burned' }>,
  now: number
): Promise<Step | null> {
  // Stellar never takes a ledger back. Elsewhere, one node that lags behind must not count.
  if (cctpSpec(terms.from).family === 'stellar' || now - since < LOSS_MUST_HOLD_FOR) return null;
  const sent = { txHash: burnTxHash as Hex, sender: terms.sender as Hex, nonce };
  if ((await readEvmTransaction(evmNetwork(env, terms.from), sent)) === 'confirmed') return null;
  return {
    progress:
      fromBlock === undefined
        ? { at: 'burning', burnTxHash, ...(nonce === undefined ? {} : { nonce }) }
        : { at: 'waiting', fromBlock },
  };
}

async function mint(
  env: CctpEnv,
  { terms, since }: CctpTransfer,
  progress: Extract<CctpProgress, { at: 'minting' }>,
  now: number
): Promise<Step | null> {
  const { burnTxHash, nonce, received } = progress;
  const from = cctpSpec(terms.from).cctp;
  const intoStellar = cctpSpec(terms.to).family === 'stellar';
  const used = intoStellar
    ? await isStellarMessageUsed(stellarNetwork(env, terms.to), nonce)
    : await isEvmMessageUsed(evmNetwork(env, terms.to), nonce);
  const askCircle = () =>
    readIrisCctpV2Attestation({
      irisApiBaseUrl: from.irisApiBaseUrl,
      sourceDomain: from.domain,
      transactionHash: burnTxHash,
    });
  if (used) {
    const mintTxHash = (await askCircle())?.mintTxHash;
    if (!mintTxHash && now - since < lateAfter(terms, progress)) return null;
    return { progress: { at: 'done', burnTxHash, mintTxHash: mintTxHash ?? null, received } };
  }
  if (progress.expires && now - since > REATTEST_AFTER) {
    await globalThis.fetch(`${from.irisApiBaseUrl}/v2/reattest/${nonce}`, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    return { progress: { at: 'burned', burnTxHash } };
  }
  if (progress.mintSentAt !== undefined && now - progress.mintSentAt < RETRY_MINT_AFTER)
    return null;
  // The network refuses a second mint of the same message, so trying again cannot pay twice.
  const trying = { ...progress, mintSentAt: now };
  if (!intoStellar) {
    const { key } = signerOf(env, terms.purpose, terms.to);
    const late = now - since > lateAfter(terms, progress);
    if (!key || !(late || (await askCircle())?.deliveryFailed)) return null;
    const network = evmNetwork(env, terms.to);
    const { message, attestation } = progress;
    const maxCost = BigInt(terms.maxDeliveryCost ?? 0);
    const signed = await signEvmMint(network, key, message, attestation, maxCost);
    if (signed === 'cost_too_high') throw new Error('CCTP_DELIVERY_COSTS_TOO_MUCH');
    return { progress: trying, broadcast: () => sendEvmTransaction(network, signed.raw) };
  }
  return {
    progress: trying,
    broadcast: async () => {
      const relayer = createStellarRelayerFromEnv(env);
      if (!relayer) throw new ProviderNotConfiguredError('CCTP', ['STELLAR_SPONSOR_SECRET']);
      const network = terms.to as StellarNetwork;
      await relayer.submitHostFunction({
        network,
        funcXdr: buildCctpForwarderMintAndForwardHostFunction({
          network,
          message: hexBytes(progress.message),
          attestation: hexBytes(progress.attestation),
        }).toXdr('base64'),
        authXdrs: [],
        estimatedResourceFeeStroops: 0n,
        allowCctpContracts: true,
      });
    },
  };
}

function hexBytes(hex: Hex) {
  return Uint8Array.from(hex.slice(2).match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
}

export async function cctpStep(
  env: CctpEnv,
  transfer: CctpTransfer,
  now: number,
  maySign: AskPermission
): Promise<Step | null> {
  const { terms, progress, since } = transfer;
  switch (progress.at) {
    case 'waiting': {
      const { txHash, nextBlock } = await findEvmBurn(evmNetwork(env, terms.from), {
        depositor: terms.sender as Hex,
        hookData: terms.hookData,
        fromBlock: progress.fromBlock,
      });
      if (txHash)
        return {
          progress: { at: 'burned', burnTxHash: txHash, fromBlock: progress.fromBlock },
        };
      if (now - since > WATCH_WALLET_FOR) return failed('never_sent');
      return { progress: { at: 'waiting', fromBlock: nextBlock } };
    }
    case 'signing':
      return signWhenAllowed(env, transfer, progress, now, maySign, (key) =>
        signBurn(env, terms, key)
      );
    case 'burning':
      return settleBurn(env, transfer, progress, now);
    case 'burned': {
      const { irisApiBaseUrl, domain } = cctpSpec(terms.from).cctp;
      const attested = await readIrisCctpV2Attestation({
        irisApiBaseUrl,
        sourceDomain: domain,
        transactionHash: progress.burnTxHash,
      });
      if (!attested) return recheckBurn(env, transfer, progress, now);
      const { message, attestation } = attested;
      return {
        progress: {
          at: 'minting',
          burnTxHash: progress.burnTxHash,
          ...readCctpMessage(terms, message),
          message,
          attestation,
        },
      };
    }
    case 'minting':
      return mint(env, transfer, progress, now);
    default:
      return null;
  }
}

/**
 * Takes a transfer as far as it can go right now. Safe to run again at any point. A send that fails is
 * only reported, because the network may have taken it all the same.
 */
export async function advanceTransfer<Terms extends TransferTerms>(
  transfer: CctpTransfer<Terms>,
  save: (transfer: CctpTransfer<Terms>) => void,
  step: (transfer: CctpTransfer<Terms>, now: number) => Promise<Step | null>,
  report: (error: unknown) => void
): Promise<CctpTransfer<Terms>> {
  let current = transfer;
  const keep = (progress: CctpProgress) => {
    const moved = progress.at !== current.progress.at;
    current = { ...current, progress, since: moved ? Date.now() : current.since };
    save(current);
    return moved;
  };
  for (;;) {
    const next = await step(current, Date.now());
    if (!next) return current;
    const moved = keep(next.progress);
    await next.broadcast?.().catch(report);
    if (!moved) return current;
  }
}

export function hasCctpEnded({ progress }: Pick<CctpTransfer, 'progress'>): boolean {
  return progress.at === 'done' || progress.at === 'failed';
}

function lateAfter(terms: TransferTerms, { at }: { readonly at: keyof typeof LATE_AFTER }): number {
  return LATE_AFTER[at] + (at === 'minting' ? (EVM_NODES[terms.to]?.settles ?? 0) : 0);
}

/** How long a transfer usually takes, in seconds. */
export function cctpSeconds(to: TreasuryChainId): number {
  return 30 + (EVM_NODES[to]?.settles ?? 0) / 1000;
}

export function cctpStatus(
  { terms, progress, since }: CctpTransfer<TransferTerms>,
  now = Date.now()
): 'waiting' | 'moving' | 'checking' | 'done' | 'failed' {
  if (progress.at === 'done' || progress.at === 'failed' || progress.at === 'waiting')
    return progress.at;
  return now - since > lateAfter(terms, progress) ? 'checking' : 'moving';
}

function transferObject(env: CctpEnv | undefined, id: string) {
  const namespace = env?.CCTP_TRANSFERS;
  if (!namespace) throw new ProviderNotConfiguredError('CCTP', ['CCTP_TRANSFERS']);
  return namespace.get(namespace.idFromName(id));
}

export async function startCctpTransfer<Terms extends TransferTerms>(
  env: CctpEnv | undefined,
  terms: Terms,
  burn: CctpBurnSource
): Promise<CctpTransfer<Terms>> {
  const missing = missingCctpSettings(env, terms, burn.by);
  if (missing.length) throw new ProviderNotConfiguredError('CCTP', missing);
  const response = await transferObject(env, terms.id).fetch(
    new Request('https://cctp.internal/', { method: 'POST', body: JSON.stringify({ terms, burn }) })
  );
  if (!response.ok) throw new Error((await response.text()) || 'CCTP_START_FAILED');
  return (await response.json()) as CctpTransfer<Terms>;
}

export async function readCctpTransfer(
  env: CctpEnv | undefined,
  id: string
): Promise<CctpTransfer<TransferTerms> | null> {
  const response = await transferObject(env, id).fetch(new Request('https://cctp.internal/'));
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('CCTP_READ_FAILED');
  return (await response.json()) as CctpTransfer<TransferTerms>;
}

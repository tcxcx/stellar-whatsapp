import { TransactionBuilder } from '@stellar/stellar-sdk';
import type { MerchantChargeRecord } from '@stellar-whatsapp/db';
import {
  fetchSafeStellarHttps,
  getStellarNetworkContracts,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import type { ConfirmedWalletTransfer } from '../deposits';
import type { CreateMerchantAppOptions, MerchantWorkerEnv } from './routes';

export type MerchantLeg = 'payment' | 'refund';

export class MerchantVerificationUnavailable extends Error {
  constructor() {
    super('Merchant payment verification is unavailable.');
  }
}

export function stellarNetwork(value: unknown): value is StellarNetwork {
  return value === 'stellar-mainnet' || value === 'stellar-testnet';
}

function paymentMinor(amount: string) {
  const [integer, decimal = ''] = amount.split('.');
  return BigInt(integer!) * 10_000_000n + BigInt(decimal.padEnd(7, '0'));
}

export function matchesMerchantTransfer(
  charge: MerchantChargeRecord,
  leg: MerchantLeg,
  event: ConfirmedWalletTransfer
) {
  const earliest = Date.parse(
    leg === 'refund' ? (charge.paidAt ?? charge.createdAt) : charge.createdAt
  );
  if (
    !Number.isFinite(event.occurredAtMs) ||
    event.occurredAtMs < Math.floor(earliest / 1000) * 1000
  )
    return false;
  if (
    !stellarNetwork(event.network) ||
    event.network !== charge.metadata['network'] ||
    !event.senderAddress ||
    !event.recipientAddress ||
    event.senderAddress === event.recipientAddress ||
    event.currency !== charge.currency ||
    !Number.isSafeInteger(event.amountDisplayCents) ||
    event.amountDisplayCents <= 0 ||
    event.amountMinor !== (BigInt(event.amountDisplayCents) * 100000n).toString()
  )
    return false;
  const asset = charge.currency === 'USD' ? 'USDC' : charge.currency === 'EUR' ? 'EURC' : null;
  if (!asset || event.asset !== asset) return false;
  const contracts = getStellarNetworkContracts(event.network);
  const issuer = asset === 'USDC' ? contracts.usdcClassicIssuer : contracts.eurcClassicIssuer;
  const { assetCode, assetIssuer, destination } = charge.metadata;
  if ((assetCode && assetCode !== asset) || (assetIssuer && assetIssuer !== issuer)) return false;
  if (leg === 'refund')
    return (
      event.senderAddress === destination &&
      event.recipientAddress === charge.payerAddress &&
      event.amountDisplayCents === charge.paidAmountCents
    );
  return (
    event.recipientAddress === destination &&
    (!charge.payerAddress || event.senderAddress === charge.payerAddress) &&
    (!charge.paidAmountCents || event.amountDisplayCents === charge.paidAmountCents) &&
    (!charge.fixedAmount || event.amountDisplayCents === charge.amountCents)
  );
}

export async function readClassicPayment(
  options: CreateMerchantAppOptions,
  env: MerchantWorkerEnv | undefined,
  network: StellarNetwork,
  txHash: string,
  source: 'request' | 'webhook'
): Promise<ConfirmedWalletTransfer | null> {
  if (!(options.liveRpc ?? env?.STELLAR_LIVE_RPC === 'true'))
    throw new MerchantVerificationUnavailable();
  const contracts = getStellarNetworkContracts(network);
  const horizon = (
    options.horizonUrl?.trim() ||
    env?.STELLAR_HORIZON_URL?.trim() ||
    contracts.horizonUrl
  ).replace(/\/+$/, '');
  let data: Record<string, unknown>;
  try {
    const response = await fetchSafeStellarHttps(
      options.fetchImpl ?? globalThis.fetch.bind(globalThis),
      horizon + '/transactions/' + txHash,
      {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      },
      'Merchant transaction receipt'
    );
    if (response.status === 404 && source === 'request') return null;
    if (!response.ok) throw new MerchantVerificationUnavailable();
    data = await response.json();
  } catch {
    throw new MerchantVerificationUnavailable();
  }
  if (
    !data ||
    data['successful'] !== true ||
    data['hash'] !== txHash ||
    typeof data['ledger'] !== 'number' ||
    !Number.isSafeInteger(data['ledger']) ||
    data['ledger'] < 1 ||
    typeof data['envelope_xdr'] !== 'string'
  )
    return null;
  const occurredAtMs =
    typeof data['created_at'] === 'string' ? Date.parse(data['created_at']) : Number.NaN;
  if (!Number.isFinite(occurredAtMs)) return null;
  try {
    const outer = TransactionBuilder.fromXdr(data['envelope_xdr'], contracts.networkPassphrase);
    if (Buffer.from(outer.hash()).toString('hex') !== txHash) return null;
    const tx = 'innerTransaction' in outer ? outer.innerTransaction : outer;
    const op = tx.operations[0];
    if (
      !tx.signatures.length ||
      tx.operations.length !== 1 ||
      op?.type !== 'payment' ||
      tx.memo.type !== 'text' ||
      !tx.memo.value
    )
      return null;
    const memo =
      typeof tx.memo.value === 'string'
        ? tx.memo.value
        : new TextDecoder('utf-8', { fatal: true }).decode(tx.memo.value);
    const { code: asset, issuer } = op.asset;
    if (
      !(
        (asset === 'USDC' && issuer === contracts.usdcClassicIssuer) ||
        (asset === 'EURC' && issuer === contracts.eurcClassicIssuer)
      )
    )
      return null;
    const minor = paymentMinor(op.amount);
    if (minor <= 0n || minor % 100000n !== 0n) return null;
    return {
      network,
      txHash,
      asset,
      currency: asset === 'USDC' ? 'USD' : 'EUR',
      senderAddress: op.source ?? tx.source,
      recipientAddress: op.destination,
      amountMinor: minor.toString(),
      amountDisplayCents: Number(minor / 100000n),
      memo,
      logIndex: -1,
      blockOrLedger: data['ledger'],
      occurredAtMs,
    };
  } catch {
    return null;
  }
}

import { Address, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import {
  getStellarNetworkContracts,
  STELLAR_SIGNATURE_LEDGERS,
  type StellarNetwork,
} from './constants';
import { assertSafeStellarHttpsUrl } from './sep-anchor';
import { callSorobanJsonRpc, type StellarFetch } from './stellar-rpc';
import { bytesToHex, type StellarBroadcastLimit } from './submission';

export interface StellarBroadcast extends StellarBroadcastLimit {
  readonly startedAt: string;
}

export type StellarOutcome =
  | {
      readonly kind: 'included';
      readonly status: 'confirmed' | 'failed';
      /** The envelope the ledger holds, which wraps the submitted one when a relay paid its fee. */
      readonly txHash: string;
      readonly ledger: number;
      readonly envelopeXdr: string;
      /** The node's whole answer, which holds what the transaction moved. */
      readonly transaction: Readonly<Record<string, unknown>>;
    }
  | { readonly kind: 'impossible' }
  | { readonly kind: 'unknown' };

interface TransactionRead {
  readonly status?: string;
  readonly ledger?: number;
  readonly envelopeXdr?: string;
  readonly latestLedgerCloseTime?: string;
  readonly oldestLedgerCloseTime?: string;
}
interface LedgerRead {
  readonly latestLedger?: number;
  readonly entries?: ReadonlyArray<{ readonly key: string; readonly xdr: string }> | null;
}

const CLOCK_MARGIN_SECONDS = 10;
/**
 * An approval that is offered again keeps its nonce and lives a ledger longer each time, so it may
 * have been used a little earlier than its lifetime tells.
 */
const EXTENSION_MARGIN_LEDGERS = 60;
const ARCHIVAL_SETTINGS_KEY = xdr.LedgerKey.configSetting(
  new xdr.LedgerKeyConfigSetting({
    configSettingId: xdr.ConfigSettingId.configSettingStateArchival,
  })
).toXdr('base64');

/**
 * Asks a node what became of one broadcast. "Impossible" needs proof that no later ledger can
 * include it, because a missing transaction alone is also what a delayed one looks like.
 */
export async function readStellarOutcome(input: {
  readonly network: StellarNetwork;
  readonly broadcast: StellarBroadcast;
  readonly txHash?: string;
  readonly rpcUrl?: string;
  readonly fetchImpl?: StellarFetch;
}): Promise<StellarOutcome> {
  const { network, broadcast, txHash } = input;
  const net = getStellarNetworkContracts(network);
  const rpcUrl = assertSafeStellarHttpsUrl(
    input.rpcUrl?.trim() || net.sorobanRpcUrl,
    'Soroban RPC'
  );
  const fetchImpl = input.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));

  if (txHash) {
    const read = await callSorobanJsonRpc<TransactionRead>(fetchImpl, rpcUrl, 'getTransaction', {
      hash: txHash,
    });
    if (read.status === 'SUCCESS' || read.status === 'FAILED') {
      const { envelopeXdr = '', ledger = 0 } = read;
      const envelope = TransactionBuilder.fromXdr(envelopeXdr, net.networkPassphrase);
      const hashes = [
        envelope,
        ...('innerTransaction' in envelope ? [envelope.innerTransaction] : []),
      ];
      if (!hashes.some((tx) => bytesToHex(tx.hash()) === txHash) || !(ledger > 0))
        throw new Error('The Stellar node returned another transaction.');
      const canonicalHash = bytesToHex(envelope.hash());
      return {
        kind: 'included',
        status: read.status === 'SUCCESS' ? 'confirmed' : 'failed',
        txHash: canonicalHash,
        ledger,
        envelopeXdr,
        transaction: { ...read, network, txHash: canonicalHash },
      };
    }
    const validFrom = Date.parse(broadcast.startedAt) / 1000 - CLOCK_MARGIN_SECONDS;
    if (
      read.status === 'NOT_FOUND' &&
      broadcast.maxTime &&
      Number(read.oldestLedgerCloseTime) <= validFrom &&
      Number(read.latestLedgerCloseTime) > broadcast.maxTime + CLOCK_MARGIN_SECONDS
    )
      return { kind: 'impossible' };
  }
  const { authorization } = broadcast;
  if (authorization && (await expiredUnused(authorization, rpcUrl, fetchImpl)))
    return { kind: 'impossible' };
  return { kind: 'unknown' };
}

/**
 * A relay may wrap one signed approval in several envelopes, so only the approval itself can prove
 * that none of them went through. Using it leaves an entry on the ledger for a known minimum time.
 */
async function expiredUnused(
  authorization: NonNullable<StellarBroadcastLimit['authorization']>,
  rpcUrl: string,
  fetchImpl: StellarFetch
) {
  const { address, nonce, expirationLedger } = authorization;
  const usedKey = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(address).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce: xdr.Int64.fromString(nonce) })),
      durability: xdr.ContractDataDurability.temporary,
    })
  ).toXdr('base64');
  const read = await callSorobanJsonRpc<LedgerRead>(fetchImpl, rpcUrl, 'getLedgerEntries', {
    keys: [usedKey, ARCHIVAL_SETTINGS_KEY],
  });
  const settings = read.entries?.find((entry) => entry.key === ARCHIVAL_SETTINGS_KEY);
  if (!settings || !read.latestLedger || read.entries?.some((entry) => entry.key === usedKey))
    return false;
  const data = xdr.LedgerEntryData.fromXdr(settings.xdr, 'base64');
  if (data.type !== 'configSetting' || data.configSetting.type !== 'configSettingStateArchival')
    return false;
  const signedAfter = expirationLedger - STELLAR_SIGNATURE_LEDGERS - EXTENSION_MARGIN_LEDGERS;
  const visibleUntil = signedAfter + data.configSetting.stateArchivalSettings.minTemporaryTtl - 1;
  return read.latestLedger > expirationLedger && read.latestLedger <= visibleUntil;
}

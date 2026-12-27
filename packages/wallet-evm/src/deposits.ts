import type { ArcNetwork } from './arc-live';
import { EVM_PINNED_CONTRACTS } from './constants';

export const ERC20_TRANSFER_EVENT_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef' as const;

export type ArcTransferAsset = 'USDC' | 'EURC';
export type ArcInboundDepositAsset = ArcTransferAsset;

export interface ArcTransferEvent {
  readonly network: ArcNetwork;
  readonly asset: ArcTransferAsset;
  readonly decimals: 6;
  readonly tokenAddress: `0x${string}`;
  readonly senderAddress: `0x${string}` | null;
  readonly recipientAddress: `0x${string}` | null;
  readonly amountMinor: string;
  readonly txHash: `0x${string}`;
  readonly logIndex: number;
  readonly blockNumber: number;
}

export interface ArcInboundDepositEvent {
  readonly network: ArcNetwork;
  readonly asset: ArcInboundDepositAsset;
  readonly decimals: 6;
  readonly tokenAddress: `0x${string}`;
  readonly recipientAddress: `0x${string}`;
  readonly senderAddress: `0x${string}` | null;
  readonly amountMinor: string;
  readonly txHash: `0x${string}`;
  readonly logIndex: number;
  readonly blockNumber: number;
}

export interface ScanArcInboundDepositsInput {
  readonly network: ArcNetwork;
  readonly recipientAddresses: ReadonlyArray<string>;
  readonly rpcUrl?: string;
  readonly lookbackBlocks?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface ScanArcWalletTransfersInput {
  readonly network: ArcNetwork;
  readonly walletAddresses: ReadonlyArray<string>;
  readonly rpcUrl?: string;
  readonly lookbackBlocks?: number;
  readonly fetchImpl?: typeof fetch;
}

interface EvmJsonRpcResponse<T> {
  readonly result?: T;
  readonly error?: { readonly code?: number; readonly message?: string };
}

interface EvmRawLog {
  readonly address?: string;
  readonly topics?: ReadonlyArray<string>;
  readonly data?: string;
  readonly blockNumber?: string;
  readonly transactionHash?: string;
  readonly logIndex?: string;
  readonly removed?: boolean;
}

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const TOPIC_32_BYTES_RE = /^0x[0-9a-fA-F]{64}$/;
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const HEX_QUANTITY_RE = /^0x[0-9a-fA-F]+$/;
const ZERO_EVM_ADDRESS = '0x0000000000000000000000000000000000000000' as const;
const DEFAULT_LOOKBACK_BLOCKS = 1000;
const MAX_LOOKBACK_BLOCKS = 10_000;
const RPC_TIMEOUT_MS = 10_000;

function clampPositiveInt(value: number | undefined, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(Math.max(1, Math.trunc(value)), max);
}

function normalizeEvmRecipients(addresses: ReadonlyArray<string>): `0x${string}`[] {
  const unique = new Set<`0x${string}`>();
  for (const raw of addresses) {
    if (typeof raw !== 'string') {
      continue;
    }
    const trimmed = raw.trim();
    if (!EVM_ADDRESS_RE.test(trimmed)) {
      continue;
    }
    unique.add(`0x${trimmed.slice(2).toLowerCase()}`);
  }
  return Array.from(unique);
}

async function callEvmJsonRpc<T>(
  fetchFn: typeof fetch,
  rpcUrl: string,
  method: string,
  params: ReadonlyArray<unknown>
): Promise<T> {
  const response = await fetchFn(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Arc RPC "${method}" returned HTTP ${response.status}.`);
  }
  const json = (await response.json()) as EvmJsonRpcResponse<T>;
  if (json.error) {
    throw new Error(
      `Arc RPC "${method}" error: ${json.error.message ?? String(json.error.code ?? 'unknown')}`
    );
  }
  if (json.result === undefined || json.result === null) {
    throw new Error(`Arc RPC "${method}" returned an empty result.`);
  }
  return json.result;
}

function decodeTopicAddress(topic: unknown): `0x${string}` | null {
  if (typeof topic !== 'string') {
    return null;
  }
  const trimmed = topic.trim();
  if (!TOPIC_32_BYTES_RE.test(trimmed)) {
    return null;
  }
  return `0x${trimmed.slice(-40).toLowerCase()}`;
}

function parseHexSafeNonNegativeInt(raw: unknown): number | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!HEX_QUANTITY_RE.test(trimmed)) {
    return null;
  }
  const value = Number(BigInt(trimmed));
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parseArcTransferLog(
  log: EvmRawLog,
  network: ArcNetwork,
  walletSet: ReadonlySet<`0x${string}`>,
  assetByTokenAddress: ReadonlyMap<string, ArcTransferAsset>
): ArcTransferEvent | null {
  if (log.removed === true) {
    return null;
  }
  if (typeof log.address !== 'string') {
    return null;
  }
  const trimmedToken = log.address.trim();
  if (!EVM_ADDRESS_RE.test(trimmedToken)) {
    return null;
  }
  const tokenAddress: `0x${string}` = `0x${trimmedToken.slice(2).toLowerCase()}`;
  const asset = assetByTokenAddress.get(tokenAddress);
  if (!asset) {
    return null;
  }

  if (!Array.isArray(log.topics) || log.topics.length < 3) {
    return null;
  }
  if (
    typeof log.topics[0] !== 'string' ||
    log.topics[0].trim().toLowerCase() !== ERC20_TRANSFER_EVENT_TOPIC
  ) {
    return null;
  }

  const senderRaw = decodeTopicAddress(log.topics[1]);
  const recipientRaw = decodeTopicAddress(log.topics[2]);
  if (!senderRaw || !recipientRaw) {
    return null;
  }
  const senderAddress = senderRaw === ZERO_EVM_ADDRESS ? null : senderRaw;
  const recipientAddress = recipientRaw === ZERO_EVM_ADDRESS ? null : recipientRaw;
  const matchesWallet =
    (senderAddress !== null && walletSet.has(senderAddress)) ||
    (recipientAddress !== null && walletSet.has(recipientAddress));
  if (!matchesWallet) {
    return null;
  }

  if (typeof log.data !== 'string') {
    return null;
  }
  const trimmedData = log.data.trim();
  if (!HEX_QUANTITY_RE.test(trimmedData)) {
    return null;
  }
  const amount = BigInt(trimmedData);
  if (amount <= 0n) {
    return null;
  }

  if (typeof log.transactionHash !== 'string') {
    return null;
  }
  const trimmedTxHash = log.transactionHash.trim();
  if (!TX_HASH_RE.test(trimmedTxHash)) {
    return null;
  }
  const txHash: `0x${string}` = `0x${trimmedTxHash.slice(2).toLowerCase()}`;

  const logIndex = parseHexSafeNonNegativeInt(log.logIndex);
  const blockNumber = parseHexSafeNonNegativeInt(log.blockNumber);
  if (logIndex === null || blockNumber === null) {
    return null;
  }

  return {
    network,
    asset,
    decimals: 6,
    tokenAddress,
    senderAddress,
    recipientAddress,
    amountMinor: amount.toString(),
    txHash,
    logIndex,
    blockNumber,
  };
}

function parseArcDepositLog(
  log: EvmRawLog,
  network: ArcNetwork,
  recipientSet: ReadonlySet<`0x${string}`>,
  assetByTokenAddress: ReadonlyMap<string, ArcInboundDepositAsset>
): ArcInboundDepositEvent | null {
  const transfer = parseArcTransferLog(log, network, recipientSet, assetByTokenAddress);
  if (
    !transfer ||
    transfer.recipientAddress === null ||
    !recipientSet.has(transfer.recipientAddress)
  ) {
    return null;
  }
  if (transfer.senderAddress === transfer.recipientAddress) {
    return null;
  }
  return {
    network: transfer.network,
    asset: transfer.asset,
    decimals: transfer.decimals,
    tokenAddress: transfer.tokenAddress,
    recipientAddress: transfer.recipientAddress,
    senderAddress: transfer.senderAddress,
    amountMinor: transfer.amountMinor,
    txHash: transfer.txHash,
    logIndex: transfer.logIndex,
    blockNumber: transfer.blockNumber,
  };
}

export async function scanArcWalletTransfers(
  input: ScanArcWalletTransfersInput
): Promise<ReadonlyArray<ArcTransferEvent>> {
  const wallets = normalizeEvmRecipients(input.walletAddresses).filter(
    (addr) => addr !== ZERO_EVM_ADDRESS
  );
  if (wallets.length === 0) {
    return [];
  }

  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);
  const net = EVM_PINNED_CONTRACTS.networks[input.network];
  const rpcUrl = (input.rpcUrl ?? net.rpcUrl).trim();
  if (!rpcUrl) {
    throw new Error(`Missing RPC URL for Arc network "${input.network}".`);
  }

  const assetByTokenAddress = new Map<string, ArcTransferAsset>([
    [net.usdcAddress.toLowerCase(), 'USDC'],
    [net.eurcAddress.toLowerCase(), 'EURC'],
  ]);

  const latestHex = await callEvmJsonRpc<string>(fetchFn, rpcUrl, 'eth_blockNumber', []);
  if (typeof latestHex !== 'string' || !HEX_QUANTITY_RE.test(latestHex.trim())) {
    throw new Error('Arc RPC "eth_blockNumber" returned an invalid block number.');
  }
  const latestBlock = BigInt(latestHex.trim());
  const lookbackBlocks = BigInt(
    clampPositiveInt(input.lookbackBlocks, DEFAULT_LOOKBACK_BLOCKS, MAX_LOOKBACK_BLOCKS)
  );
  const fromBlock = latestBlock > lookbackBlocks ? latestBlock - lookbackBlocks : 0n;
  const fromBlockHex = `0x${fromBlock.toString(16)}`;

  const paddedWallets = wallets.map((addr) => `0x${addr.slice(2).padStart(64, '0')}`);
  const [inboundLogs, outboundLogs] = await Promise.all([
    callEvmJsonRpc<ReadonlyArray<EvmRawLog>>(fetchFn, rpcUrl, 'eth_getLogs', [
      {
        fromBlock: fromBlockHex,
        toBlock: 'latest',
        address: [net.usdcAddress, net.eurcAddress],
        topics: [ERC20_TRANSFER_EVENT_TOPIC, null, paddedWallets],
      },
    ]),
    callEvmJsonRpc<ReadonlyArray<EvmRawLog>>(fetchFn, rpcUrl, 'eth_getLogs', [
      {
        fromBlock: fromBlockHex,
        toBlock: 'latest',
        address: [net.usdcAddress, net.eurcAddress],
        topics: [ERC20_TRANSFER_EVENT_TOPIC, paddedWallets, null],
      },
    ]),
  ]);

  const walletSet = new Set<`0x${string}`>(wallets);
  const deduped = new Map<string, ArcTransferEvent>();
  for (const logBatch of [inboundLogs, outboundLogs]) {
    if (!Array.isArray(logBatch)) {
      continue;
    }
    for (const rawLog of logBatch) {
      const transfer = parseArcTransferLog(rawLog, input.network, walletSet, assetByTokenAddress);
      if (!transfer) {
        continue;
      }
      const key = `${transfer.txHash}:${transfer.logIndex}`;
      if (!deduped.has(key)) {
        deduped.set(key, transfer);
      }
    }
  }

  const sorted = Array.from(deduped.values());
  sorted.sort(
    (a, b) =>
      a.blockNumber - b.blockNumber || a.logIndex - b.logIndex || a.txHash.localeCompare(b.txHash)
  );
  return sorted;
}

export async function scanArcInboundDeposits(
  input: ScanArcInboundDepositsInput
): Promise<ReadonlyArray<ArcInboundDepositEvent>> {
  const recipients = normalizeEvmRecipients(input.recipientAddresses);
  if (recipients.length === 0) {
    return [];
  }

  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);
  const net = EVM_PINNED_CONTRACTS.networks[input.network];
  const rpcUrl = (input.rpcUrl ?? net.rpcUrl).trim();
  if (!rpcUrl) {
    throw new Error(`Missing RPC URL for Arc network "${input.network}".`);
  }

  const assetByTokenAddress = new Map<string, ArcInboundDepositAsset>([
    [net.usdcAddress.toLowerCase(), 'USDC'],
    [net.eurcAddress.toLowerCase(), 'EURC'],
  ]);

  const latestHex = await callEvmJsonRpc<string>(fetchFn, rpcUrl, 'eth_blockNumber', []);
  if (typeof latestHex !== 'string' || !HEX_QUANTITY_RE.test(latestHex.trim())) {
    throw new Error('Arc RPC "eth_blockNumber" returned an invalid block number.');
  }
  const latestBlock = BigInt(latestHex.trim());
  const lookbackBlocks = BigInt(
    clampPositiveInt(input.lookbackBlocks, DEFAULT_LOOKBACK_BLOCKS, MAX_LOOKBACK_BLOCKS)
  );
  const fromBlock = latestBlock > lookbackBlocks ? latestBlock - lookbackBlocks : 0n;
  const fromBlockHex = `0x${fromBlock.toString(16)}`;

  const paddedRecipients = recipients.map((addr) => `0x${addr.slice(2).padStart(64, '0')}`);
  const rawLogs = await callEvmJsonRpc<ReadonlyArray<EvmRawLog>>(fetchFn, rpcUrl, 'eth_getLogs', [
    {
      fromBlock: fromBlockHex,
      toBlock: 'latest',
      address: [net.usdcAddress, net.eurcAddress],
      topics: [ERC20_TRANSFER_EVENT_TOPIC, null, paddedRecipients],
    },
  ]);

  const recipientSet = new Set<`0x${string}`>(recipients);
  const deduped = new Map<string, ArcInboundDepositEvent>();
  if (Array.isArray(rawLogs)) {
    for (const rawLog of rawLogs) {
      const deposit = parseArcDepositLog(rawLog, input.network, recipientSet, assetByTokenAddress);
      if (!deposit) {
        continue;
      }
      const key = `${deposit.txHash}:${deposit.logIndex}`;
      if (!deduped.has(key)) {
        deduped.set(key, deposit);
      }
    }
  }

  const sorted = Array.from(deduped.values());
  sorted.sort(
    (a, b) =>
      a.blockNumber - b.blockNumber || a.logIndex - b.logIndex || a.txHash.localeCompare(b.txHash)
  );
  return sorted;
}

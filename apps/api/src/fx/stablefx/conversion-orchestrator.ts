import {
  preservesSwapTerms,
  supportedTerms,
  type WalletSwapTerms,
  walletSwapTerms,
} from '../quote';
import { isValidStellarStrkey } from '@stellar-whatsapp/wallet-core';
import { EVM_PINNED_CONTRACTS } from '@stellar-whatsapp/wallet-evm';
import { getStellarNetworkContracts } from '@stellar-whatsapp/wallet-stellar';
import { z } from 'zod';
import {
  compareDecimalStrings,
  decimalToMinorUnits,
  minorUnitsToDecimal,
  type FxProviderPreference,
  type FxProviderRouter,
  type FxQuoteResult,
  type FxWalletMode,
} from './providers';
import {
  type ArcChainId,
  type ArcFxChainRegistry,
  type EvmAddress,
  findSupportedFxPair,
  getCanonicalArcRegistry,
  validateArcContractAddress,
} from './registry';

export const STELLAR_CCTP_FORWARDER_BY_CHAIN: Readonly<Record<ArcChainId, string>> = {
  5042002: getStellarNetworkContracts('stellar-testnet').cctpForwarder,
  5042: getStellarNetworkContracts('stellar-mainnet').cctpForwarder,
};

export type ConversionDirection = 'stellar_to_arc_fx' | 'arc_fx_to_stellar';

export type ConversionStatus =
  | 'quoted'
  | 'authorized'
  | 'source_leg_submitted'
  | 'attestation_pending'
  | 'bridge_attested'
  | 'mint_submitting'
  | 'mint_submitted'
  | 'fx_submitting'
  | 'fx_submitted'
  | 'requires_review'
  | 'reversed'
  | 'destination_minted'
  | 'fx_settled'
  | 'completed'
  | 'failed_recoverable'
  | 'unwound_to_source';

export type ConversionRecoveryAction = 'retry_fx' | 'unwind_to_source';

export type ConversionStrandedLocation =
  | 'stellar_source'
  | 'arc_source'
  | 'arc_usdc'
  | 'bridge_in_flight';

export type ConversionErrorCode =
  | 'CONVERSION_EVENT_MISMATCH'
  | 'CONVERSION_PROVIDER_NOT_CONFIGURED'
  | 'CONVERSION_NOT_FOUND'
  | 'CONVERSION_IDEMPOTENCY_CONFLICT'
  | 'CONVERSION_INVALID_REQUEST'
  | 'CONVERSION_SYNTHETIC_ASSET_FORBIDDEN'
  | 'CONVERSION_UNSUPPORTED_PAIR'
  | 'CONVERSION_QUOTE_EXPIRED'
  | 'CONVERSION_SLIPPAGE_EXCEEDED'
  | 'CONVERSION_PROVIDER_FAILED'
  | 'CONVERSION_BRIDGE_FAILED'
  | 'CONVERSION_INVALID_TRANSITION'
  | 'CONVERSION_NOT_RECOVERABLE';

export class ConversionError extends Error {
  readonly code: ConversionErrorCode;
  readonly conversionId?: string;

  constructor(code: ConversionErrorCode, detail: string, conversionId?: string) {
    super(`${code}: ${detail}`);
    this.name = 'ConversionError';
    this.code = code;
    this.conversionId = conversionId;
  }
}

export const CONVERSION_TRANSITIONS: Readonly<
  Record<ConversionStatus, readonly ConversionStatus[]>
> = {
  quoted: ['authorized'],
  authorized: ['source_leg_submitted', 'fx_submitting', 'failed_recoverable', 'reversed'],
  source_leg_submitted: [
    'attestation_pending',
    'bridge_attested',
    'failed_recoverable',
    'reversed',
  ],
  attestation_pending: ['bridge_attested', 'failed_recoverable', 'reversed'],
  bridge_attested: ['mint_submitting', 'reversed'],
  mint_submitting: ['mint_submitted', 'destination_minted', 'requires_review', 'reversed'],
  mint_submitted: ['destination_minted', 'requires_review', 'reversed'],
  destination_minted: ['fx_submitting', 'completed', 'failed_recoverable', 'reversed'],
  fx_submitting: [
    'fx_submitted',
    'fx_settled',
    'failed_recoverable',
    'requires_review',
    'reversed',
  ],
  fx_submitted: ['fx_settled', 'requires_review', 'reversed'],
  fx_settled: ['source_leg_submitted', 'completed', 'failed_recoverable', 'reversed'],
  completed: ['reversed'],
  failed_recoverable: [
    'authorized',
    'destination_minted',
    'source_leg_submitted',
    'fx_settled',
    'unwound_to_source',
    'reversed',
  ],
  unwound_to_source: [],
  requires_review: ['reversed'],
  reversed: [],
};

export interface ConversionTransitionEvent {
  readonly from: ConversionStatus;
  readonly to: ConversionStatus;
  readonly at: string;
  readonly detail: string;
  readonly txHash?: string;
}

export interface ConversionFailureDetails {
  readonly code: ConversionErrorCode;
  readonly reason: string;
  readonly failedAt: string;
  readonly strandedLocation: ConversionStrandedLocation;
  readonly strandedAsset: string;
  readonly strandedAmount: string;
}

export interface ConversionRecord {
  readonly proofs?: Partial<Record<ConversionLeg, TransferProof>>;
  readonly reorg?: {
    readonly resume: ConversionStatus;
    readonly missing: readonly ConversionLeg[];
  };
  readonly approvedTerms?: WalletSwapTerms;
  readonly revision: number;
  readonly sourceConfirmedAt?: string;
  readonly attestationEvents?: readonly string[];
  readonly mintAmountUsdc?: string;
  readonly mintConfirmedAt?: string;
  readonly reportedReceivedAmount?: string;
  readonly tradeConfirmedAt?: string;
  readonly deliveringAt?: string;
  readonly deliveredAt?: string;
  readonly reversedAt?: string;
  readonly reversalDeliveredAt?: string;
  readonly conversionId: string;
  readonly idempotencyKey: string;
  readonly direction: ConversionDirection;
  readonly chainId: ArcChainId;
  readonly stellarNetwork: 'stellar-testnet' | 'stellar-mainnet';
  readonly arcNetwork: 'arc-testnet' | 'arc-mainnet';
  readonly status: ConversionStatus;
  readonly syntheticAssetIssued: false;
  readonly stellarWalletAddress: string;
  readonly arcWalletAddress: EvmAddress;
  readonly cctpForwarderAddress: string;
  readonly fromAsset: string;
  readonly toAsset: string;
  readonly fromAmount: string;
  readonly bridgeAmountUsdc: string;
  readonly quote: FxQuoteResult;
  readonly walletMode: FxWalletMode;
  readonly institutionalPrincipalAuthorized?: boolean;
  readonly providerPreference: FxProviderPreference;
  readonly authorizationRef?: string;
  readonly sourceBurnTxHash?: string;
  readonly sourceTxHash?: string;
  readonly attestationHash?: string;
  readonly cctpNonce?: string;
  readonly cctpMessageHex?: `0x${string}`;
  readonly cctpAttestationHex?: `0x${string}`;
  readonly destinationMintTxHash?: string;
  readonly fxTradeId?: string;
  readonly fxTxHash?: string;
  readonly actualReceivedAmount?: string;
  readonly unwindTxHash?: string;
  readonly failure?: ConversionFailureDetails;
  readonly recoveryAttempts: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt?: string;
  readonly unwoundAt?: string;
  readonly history: readonly ConversionTransitionEvent[];
}

export interface ConversionStateStore {
  get(conversionId: string): Promise<ConversionRecord | null>;
  getByIdempotencyKey(idempotencyKey: string): Promise<ConversionRecord | null>;
  save(record: ConversionRecord, expectedRevision?: number): Promise<void>;
  findByTxHash(txHash: string): Promise<readonly ConversionRecord[]>;
  list(): Promise<readonly ConversionRecord[]>;
}

export interface FxConversionPersistenceRecord {
  readonly conversionId: string;
  readonly idempotencyKey: string;
  readonly payload: Record<string, unknown>;
  readonly updatedAt: string;
  readonly createdAt: string;
}

export interface FxConversionPersistenceSaveInput {
  readonly expectedRevision?: number;
  readonly conversionId: string;
  readonly idempotencyKey: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface FxConversionPersistenceBackend {
  saveFxConversion(input: FxConversionPersistenceSaveInput): Promise<FxConversionPersistenceRecord>;
  getFxConversion(conversionId: string): Promise<FxConversionPersistenceRecord | null>;
  getFxConversionByIdempotencyKey(
    idempotencyKey: string
  ): Promise<FxConversionPersistenceRecord | null>;
  listFxConversionsByTxHash(txHash: string): Promise<readonly FxConversionPersistenceRecord[]>;
  listFxConversions(limit?: number): Promise<readonly FxConversionPersistenceRecord[]>;
}

function parsePersistedConversionRecord(
  row: FxConversionPersistenceRecord | null
): ConversionRecord | null {
  if (!row) return null;
  const payload = row.payload;
  if (
    !payload ||
    typeof payload !== 'object' ||
    typeof payload['conversionId'] !== 'string' ||
    typeof payload['idempotencyKey'] !== 'string' ||
    typeof payload['status'] !== 'string' ||
    typeof payload['direction'] !== 'string' ||
    !Array.isArray(payload['history'])
  ) {
    throw new ConversionError(
      'CONVERSION_INVALID_REQUEST',
      `Persisted FX conversion "${row.conversionId}" has a malformed payload.`
    );
  }
  const record = payload as unknown as ConversionRecord;
  if (
    !Number.isSafeInteger(record.revision) ||
    record.revision < 0 ||
    record.conversionId !== row.conversionId ||
    record.idempotencyKey !== row.idempotencyKey ||
    (record.status === 'completed' &&
      (!record.completedAt ||
        !record.actualReceivedAmount ||
        !record.sourceConfirmedAt ||
        !record.mintConfirmedAt ||
        !record.tradeConfirmedAt ||
        !record.sourceTxHash ||
        !record.destinationMintTxHash ||
        !record.fxTxHash))
  ) {
    return {
      ...record,
      revision: 0,
      status: 'requires_review',
      actualReceivedAmount: undefined,
      completedAt: undefined,
    };
  }
  return record;
}

export function createPersistentConversionStore(
  backend: FxConversionPersistenceBackend
): ConversionStateStore {
  return {
    async get(conversionId) {
      return parsePersistedConversionRecord(await backend.getFxConversion(conversionId));
    },
    async getByIdempotencyKey(idempotencyKey) {
      return parsePersistedConversionRecord(
        await backend.getFxConversionByIdempotencyKey(idempotencyKey)
      );
    },
    async findByTxHash(txHash) {
      const rows = await backend.listFxConversionsByTxHash(txHash);
      return rows.flatMap((row) => parsePersistedConversionRecord(row) ?? []);
    },
    async save(record, expectedRevision) {
      const payload = JSON.parse(JSON.stringify(record)) as Record<string, unknown>;
      await backend.saveFxConversion({
        expectedRevision,
        conversionId: record.conversionId,
        idempotencyKey: record.idempotencyKey,
        payload,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
    },
    async list() {
      const rows = await backend.listFxConversions();
      const out: ConversionRecord[] = [];
      for (const row of rows) {
        const parsed = parsePersistedConversionRecord(row);
        if (parsed) {
          out.push(parsed);
        }
      }
      return out;
    },
  };
}

export function createInMemoryConversionStore(): ConversionStateStore {
  const byId = new Map<string, ConversionRecord>();
  const byIdempotencyKey = new Map<string, string>();

  return {
    async get(conversionId) {
      return byId.get(conversionId) ?? null;
    },
    async getByIdempotencyKey(idempotencyKey) {
      const id = byIdempotencyKey.get(idempotencyKey);
      return id ? (byId.get(id) ?? null) : null;
    },
    async findByTxHash(txHash) {
      return [...byId.values()].filter((record) =>
        [
          record.sourceBurnTxHash,
          record.sourceTxHash,
          record.destinationMintTxHash,
          record.fxTxHash,
        ].some((hash) => sameHash(hash, txHash))
      );
    },
    async save(record, expectedRevision) {
      if (
        expectedRevision !== undefined &&
        (byId.get(record.conversionId)?.revision !== expectedRevision ||
          record.revision !== expectedRevision + 1)
      ) {
        throw new Error('FX_CONVERSION_REVISION_CONFLICT');
      }
      const owner = byIdempotencyKey.get(record.idempotencyKey);
      if (owner && owner !== record.conversionId) throw new Error('Duplicate idempotency key.');
      byId.set(record.conversionId, record);
      byIdempotencyKey.set(record.idempotencyKey, record.conversionId);
    },
    async list() {
      return Array.from(byId.values());
    },
  };
}

export interface BridgeBurnInput {
  readonly conversionId: string;
  readonly direction: ConversionDirection;
  readonly chainId: ArcChainId;
  readonly amountUsdc: string;
  readonly sourceAddress: string;
  readonly destinationAddress: string;
  readonly cctpForwarderAddress: string;
  readonly idempotencyKey: string;
  readonly existingTxHash?: string;
}

export interface BridgeBurnResult {
  readonly txHash: string;
  readonly status: 'submitted' | 'confirmed';
  readonly proof?: TransferProof;
}

export interface BridgeAttestationInput {
  readonly sourceAddress: string;
  readonly destinationAddress: string;
  readonly amountUsdc: string;
  readonly conversionId: string;
  readonly direction: ConversionDirection;
  readonly chainId: ArcChainId;
  readonly sourceTxHash: string;
}

export interface BridgeAttestationResult {
  readonly mintAmountUsdc?: string;
  readonly attestationHash: string;
  readonly cctpNonce: string;
  readonly messageHex?: `0x${string}`;
  readonly attestationHex?: `0x${string}`;
}

export interface BridgeMintInput {
  readonly conversionId: string;
  readonly direction: ConversionDirection;
  readonly chainId: ArcChainId;
  readonly attestationHash: string;
  readonly messageHex?: `0x${string}`;
  readonly attestationHex?: `0x${string}`;
  readonly cctpNonce?: string;
  readonly destinationAddress: string;
  readonly cctpForwarderAddress: string;
  readonly amountUsdc: string;
}

export interface BridgeMintResult {
  readonly txHash: string;
  readonly status: 'submitted' | 'confirmed' | 'failed';
  readonly proof?: TransferProof;
}

export interface BridgeUnwindInput {
  readonly conversionId: string;
  readonly direction: ConversionDirection;
  readonly chainId: ArcChainId;
  readonly strandedLocation: ConversionStrandedLocation;
  readonly strandedAsset: string;
  readonly strandedAmount: string;
  readonly returnAddress: string;
  readonly cctpForwarderAddress: string;
}

export interface BridgeUnwindResult {
  readonly status: 'confirmed';
  readonly txHash: string;
}

export interface CrossChainBridgeAdapter {
  submitBurn(input: BridgeBurnInput): Promise<BridgeBurnResult>;
  fetchAttestation(input: BridgeAttestationInput): Promise<BridgeAttestationResult | null>;
  canMint?(direction: ConversionDirection): boolean;
  mintDestination(input: BridgeMintInput): Promise<BridgeMintResult>;
  unwindToSource(input: BridgeUnwindInput): Promise<BridgeUnwindResult>;
}

export interface CreateConversionInput {
  readonly approvedTerms?: WalletSwapTerms;
  readonly sourceConfirmedBySession?: boolean;
  readonly direction: ConversionDirection;
  readonly chainId?: ArcChainId;
  readonly fromAsset: string;
  readonly toAsset: string;
  readonly fromAmount: string;
  readonly idempotencyKey: string;
  readonly stellarWalletAddress: string;
  readonly arcWalletAddress: string;
  readonly provider?: FxProviderPreference;
  readonly maxSlippageBps?: number;
  readonly bridgeFeeUsd?: number;
  readonly spreadBps?: number;
  readonly walletMode?: FxWalletMode;
  readonly institutionalPrincipalAuthorized?: boolean;
  readonly authorizationRef?: string;
  readonly sourceBurnTxHash?: string;
}

export interface AdvanceConversionInput {
  readonly conversionId: string;
  readonly authorizationRef?: string;
  readonly runToCompletion?: boolean;
}

export interface RecoverConversionInput {
  readonly conversionId: string;
  readonly action: ConversionRecoveryAction;
  readonly maxSlippageBps?: number;
  readonly provider?: FxProviderPreference;
}

const eventBase = {
  conversionId: z.string().min(1).max(128),
  txHash: z.string().regex(/^(?:0x)?(?!0{64}$)[a-f0-9]{64}$/i),
  network: z.enum(['arc-mainnet', 'arc-testnet', 'stellar-mainnet', 'stellar-testnet']),
};

const transferLocation = {
  logIndex: z.int().nonnegative(),
  blockOrLedger: z.int().nonnegative().nullish(),
  blockHash: z
    .string()
    .regex(/^(?:0x)?[a-f0-9]{64}$/i)
    .nullish(),
};

export const ConversionEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...eventBase,
    ...transferLocation,
    logIndex: transferLocation.logIndex.optional(),
    kind: z.literal('removed'),
  }),
  z.strictObject({
    ...eventBase,
    kind: z.literal('attestation_ready'),
    eventId: z.string().min(1).max(128),
  }),
  z.strictObject({
    ...eventBase,
    ...transferLocation,
    kind: z.literal('transfer'),
    asset: z.string().min(1).max(16),
    amountMinor: z.string().regex(/^[1-9]\d{0,77}$/),
    senderAddress: z.string().max(128).nullable(),
    recipientAddress: z.string().max(128).nullable(),
    tradeId: z.string().min(1).max(256).optional(),
    cctpNonce: z.string().min(1).max(128).optional(),
  }),
]);

export type ConversionEvent = z.infer<typeof ConversionEventSchema>;
type TransferEvent = Extract<ConversionEvent, { kind: 'transfer' }>;
const legs = ['burn', 'mint', 'debit', 'credit'] as const;
type ConversionLeg = (typeof legs)[number];
type TransferProof = Omit<TransferEvent, 'kind' | 'conversionId' | 'tradeId' | 'cctpNonce'>;
export type FxTransfer =
  | (Omit<TransferEvent, 'conversionId' | 'kind'> & {
      readonly removed?: false;
    })
  | (Omit<Extract<ConversionEvent, { kind: 'removed' }>, 'conversionId' | 'kind'> & {
      readonly removed: true;
    });

function proofAddress(address: string | null): string | null {
  return isBurnOrMint(address) ? null : address?.startsWith('0x') ? address.toLowerCase() : address;
}

function transferProof(event: TransferProof): TransferProof {
  const { network, txHash, logIndex, blockOrLedger, asset, amountMinor } = event;
  return {
    network,
    txHash: txHash.toLowerCase(),
    logIndex,
    blockOrLedger: blockOrLedger ?? null,
    blockHash: event.blockHash?.toLowerCase() ?? null,
    asset,
    amountMinor,
    senderAddress: proofAddress(event.senderAddress),
    recipientAddress: proofAddress(event.recipientAddress),
  };
}

function sameBlock(a: TransferProof, b: TransferProof) {
  if (a.blockOrLedger != null && b.blockOrLedger != null && a.blockOrLedger !== b.blockOrLedger)
    return false;
  if (a.blockHash && b.blockHash) return sameHash(a.blockHash, b.blockHash);
  return a.blockOrLedger != null && a.blockOrLedger === b.blockOrLedger;
}

function removedProof(proof: TransferProof, event: Extract<ConversionEvent, { kind: 'removed' }>) {
  return (
    event.network === proof.network &&
    sameHash(proof.txHash, event.txHash) &&
    (event.logIndex === undefined || event.logIndex === proof.logIndex) &&
    (event.blockOrLedger == null ||
      proof.blockOrLedger == null ||
      event.blockOrLedger === proof.blockOrLedger) &&
    (!event.blockHash || !proof.blockHash || sameHash(proof.blockHash, event.blockHash))
  );
}

function replaces(previous: TransferProof, next: TransferProof): boolean {
  if (
    previous.network !== next.network ||
    !sameHash(previous.txHash, next.txHash) ||
    previous.asset !== next.asset ||
    previous.amountMinor !== next.amountMinor ||
    (previous.blockHash && next.blockHash && sameHash(previous.blockHash, next.blockHash)) ||
    previous.senderAddress !== next.senderAddress ||
    previous.recipientAddress !== next.recipientAddress
  )
    return false;
  if (
    next.blockOrLedger != null &&
    previous.blockOrLedger != null &&
    next.blockOrLedger !== previous.blockOrLedger
  )
    return next.blockOrLedger > previous.blockOrLedger;
  return Boolean(previous.blockHash && next.blockHash && previous.blockHash !== next.blockHash);
}

export interface ConversionReceipt {
  readonly conversion: ConversionRecord;
  readonly network: ConversionEvent['network'];
  readonly txHash: string;
  readonly asset: string;
  readonly amount: string;
}

function sameHash(value: string | undefined, hash: string): boolean {
  return (
    Boolean(value) &&
    value?.toLowerCase().replace(/^0x/, '') === hash.toLowerCase().replace(/^0x/, '')
  );
}

function validHash(value: string, network: ConversionEvent['network']): boolean {
  return network.startsWith('arc-')
    ? /^0x(?!0{64}$)[0-9a-f]{64}$/i.test(value)
    : /^(?:0x)?(?!0{64}$)[0-9a-f]{64}$/i.test(value);
}

function bridgeRoute(record: ConversionRecord) {
  const forward = record.direction === 'stellar_to_arc_fx';
  const stellar = getStellarNetworkContracts(record.stellarNetwork);
  const evm =
    record.chainId === 5042
      ? EVM_PINNED_CONTRACTS.cctpV2.evmMainnet
      : EVM_PINNED_CONTRACTS.cctpV2.evmTestnet;
  return {
    sourceNetwork: forward ? record.stellarNetwork : record.arcNetwork,
    sourceAddress: forward ? record.stellarWalletAddress : record.arcWalletAddress,
    destinationNetwork: forward ? record.arcNetwork : record.stellarNetwork,
    destinationAddress: forward ? record.arcWalletAddress : record.stellarWalletAddress,
    messengerAddress: forward ? stellar.tokenMessengerMinter : evm.tokenMessengerV2,
    sourceDecimals: forward ? 7 : 6,
    destinationDecimals: forward ? 6 : 7,
  };
}

function isBurnOrMint(address: string | null): boolean {
  return address === null || /^0x0{40}$/i.test(address);
}

function hasLocation(transfer: TransferProof) {
  return (
    Number.isSafeInteger(transfer.logIndex) &&
    transfer.logIndex >= 0 &&
    (transfer.blockOrLedger != null
      ? Number.isSafeInteger(transfer.blockOrLedger) && transfer.blockOrLedger >= 0
      : Boolean(transfer.blockHash))
  );
}

function matchesSourceBurn(record: ConversionRecord, transfer: TransferProof) {
  const route = bridgeRoute(record);
  return (
    hasLocation(transfer) &&
    transfer.network === route.sourceNetwork &&
    transfer.asset === 'USDC' &&
    transfer.senderAddress?.toLowerCase() === route.sourceAddress.toLowerCase() &&
    (isBurnOrMint(transfer.recipientAddress) ||
      transfer.recipientAddress?.toLowerCase() === route.messengerAddress.toLowerCase()) &&
    transfer.amountMinor ===
      decimalToMinorUnits(record.bridgeAmountUsdc, route.sourceDecimals)?.toString()
  );
}

function matchesDestinationMint(record: ConversionRecord, transfer: TransferProof) {
  const route = bridgeRoute(record);
  return (
    hasLocation(transfer) &&
    transfer.network === route.destinationNetwork &&
    transfer.asset === 'USDC' &&
    transfer.recipientAddress?.toLowerCase() === route.destinationAddress.toLowerCase() &&
    (record.direction === 'stellar_to_arc_fx'
      ? isBurnOrMint(transfer.senderAddress)
      : transfer.senderAddress === record.cctpForwarderAddress) &&
    record.mintAmountUsdc &&
    transfer.amountMinor ===
      decimalToMinorUnits(record.mintAmountUsdc, route.destinationDecimals)?.toString()
  );
}

export interface CrossChainConversionOrchestratorConfig {
  readonly projectTransfers?: (
    record: ConversionRecord,
    legs: readonly ConversionLeg[]
  ) => Promise<void>;
  readonly readTransfers?: (
    network: TransferProof['network'],
    txHash: string,
    walletAddress: string
  ) => Promise<readonly (TransferProof & { removed: boolean })[]>;
  readonly isRemoved?: (proof: TransferProof) => Promise<boolean>;
  readonly removeTransfer?: (proof: TransferProof) => Promise<void>;
  readonly onConfirmed?: (receipt: ConversionReceipt) => Promise<void>;
  readonly onReversed?: (receipt: ConversionReceipt) => Promise<void>;
  readonly verifyTrade?: (
    record: ConversionRecord,
    txHash: string,
    receivedAmount: string
  ) => Promise<{ debit: TransferProof; credit: TransferProof } | null>;
  readonly fxRouter: FxProviderRouter;
  readonly bridgeAdapter: CrossChainBridgeAdapter;
  readonly executionPaused?: boolean;
  readonly store?: ConversionStateStore;
  readonly registries?: Partial<Record<ArcChainId, ArcFxChainRegistry>>;
  readonly defaultChainId?: ArcChainId;
  readonly now?: () => Date;
}

export interface CrossChainConversionOrchestrator {
  readonly store: ConversionStateStore;
  createConversion(input: CreateConversionInput): Promise<{
    readonly conversion: ConversionRecord;
    readonly idempotentReplay: boolean;
  }>;
  getConversion(conversionId: string): Promise<ConversionRecord | null>;
  listConversions(): Promise<readonly ConversionRecord[]>;
  authorizeConversion(input: {
    readonly conversionId: string;
    readonly authorizationRef: string;
  }): Promise<ConversionRecord>;
  applyEvent(input: ConversionEvent): Promise<ConversionRecord>;
  onTransfer(input: FxTransfer): Promise<number>;
  advanceConversion(input: AdvanceConversionInput): Promise<ConversionRecord>;
  recoverConversion(input: RecoverConversionInput): Promise<ConversionRecord>;
}

function assertTransitionAllowed(from: ConversionStatus, to: ConversionStatus, id: string): void {
  const allowed = CONVERSION_TRANSITIONS[from];
  if (!allowed.includes(to)) {
    throw new ConversionError(
      'CONVERSION_INVALID_TRANSITION',
      `Transition from "${from}" to "${to}" is not permitted.`,
      id
    );
  }
}

function mismatch(record: ConversionRecord): never {
  throw new ConversionError(
    'CONVERSION_EVENT_MISMATCH',
    'Event does not match the expected transfer.',
    record.conversionId
  );
}

export function createCrossChainConversionOrchestrator(
  config: CrossChainConversionOrchestratorConfig
): CrossChainConversionOrchestrator {
  const store = config.store ?? createInMemoryConversionStore();
  const bridgeAdapter = config.bridgeAdapter;
  const defaultChainId: ArcChainId = config.defaultChainId ?? 5042002;
  const nowFn = config.now ?? (() => new Date());

  function resolveRegistry(chainId: ArcChainId): ArcFxChainRegistry {
    return config.registries?.[chainId] ?? getCanonicalArcRegistry(chainId, nowFn);
  }

  async function required(id: string): Promise<ConversionRecord> {
    const value = await store.get(id);
    if (!value) throw new ConversionError('CONVERSION_NOT_FOUND', 'Conversion not found.', id);
    return value;
  }

  function transition(
    record: ConversionRecord,
    to: ConversionStatus,
    detail: string,
    patch: Partial<ConversionRecord> = {},
    txHash?: string
  ): ConversionRecord {
    if (record.status !== 'reversed' || record.reorg?.resume !== to)
      assertTransitionAllowed(record.status, to, record.conversionId);
    const at = nowFn().toISOString();
    return {
      ...record,
      ...patch,
      status: to,
      updatedAt: at,
      history: [...record.history, { from: record.status, to, at, detail, txHash }],
    };
  }

  async function persist(record: ConversionRecord): Promise<ConversionRecord> {
    const next = { ...record, revision: record.revision + 1, updatedAt: nowFn().toISOString() };
    try {
      await store.save(next, record.revision);
    } catch (error) {
      if (error instanceof Error && error.message === 'FX_CONVERSION_REVISION_CONFLICT') {
        throw new ConversionError(
          'CONVERSION_INVALID_TRANSITION',
          'Conversion changed concurrently. Replay the event.',
          record.conversionId
        );
      }
      throw error;
    }
    return next;
  }

  async function saveProviderResult(
    requested: ConversionRecord,
    status: 'bridge_attested' | 'mint_submitted' | 'fx_submitted',
    detail: string,
    result: Partial<ConversionRecord>,
    txHash?: string
  ): Promise<ConversionRecord> {
    const next = transition(requested, status, detail, result, txHash);
    try {
      return await persist(next);
    } catch (error) {
      if (!(error instanceof ConversionError) || error.code !== 'CONVERSION_INVALID_TRANSITION')
        throw error;
      const current = await required(requested.conversionId);
      if (
        current.recoveryAttempts !== requested.recoveryAttempts ||
        current.quote.quoteId !== requested.quote.quoteId ||
        current.sourceTxHash !== requested.sourceTxHash
      )
        throw error;
      if (current.status === requested.status) {
        return persist(transition(current, status, detail, result, txHash));
      }
      if (current.status === 'reversed' && current.reorg?.resume === requested.status) {
        return persist({ ...current, ...result, reorg: { ...current.reorg, resume: status } });
      }
      if (status === 'mint_submitted' && txHash && sameHash(current.destinationMintTxHash, txHash))
        return current;
      throw error;
    }
  }

  async function deliver(record: ConversionRecord): Promise<ConversionRecord> {
    const reversed = record.status === 'reversed';
    const callback = reversed ? config.onReversed : config.onConfirmed;
    if (
      !callback ||
      !record.completedAt ||
      !record.actualReceivedAmount ||
      (reversed ? record.reversalDeliveredAt : record.deliveredAt)
    )
      return record;
    const forward = record.direction === 'stellar_to_arc_fx';
    const txHash = forward ? record.fxTxHash : record.destinationMintTxHash;
    if (
      !txHash ||
      !record.tradeConfirmedAt ||
      !record.mintConfirmedAt ||
      !record.sourceConfirmedAt
    ) {
      throw new ConversionError(
        'CONVERSION_INVALID_TRANSITION',
        'Missing settlement evidence.',
        record.conversionId
      );
    }
    if (record.deliveringAt && nowFn().getTime() - Date.parse(record.deliveringAt) < 60_000)
      return record;
    const claimed = await persist({ ...record, deliveringAt: nowFn().toISOString() });
    try {
      await callback({
        conversion: claimed,
        txHash,
        network: forward ? record.arcNetwork : record.stellarNetwork,
        asset: record.toAsset,
        amount: record.actualReceivedAmount,
      });
    } catch (error) {
      await persist({ ...claimed, deliveringAt: undefined });
      throw error;
    }
    const at = nowFn().toISOString();
    return persist({
      ...claimed,
      deliveringAt: undefined,
      ...(reversed ? { reversalDeliveredAt: at } : { deliveredAt: at }),
    });
  }

  async function fail(
    record: ConversionRecord,
    code: ConversionErrorCode,
    reason: string,
    strandedLocation: ConversionStrandedLocation
  ): Promise<never> {
    const bridged = strandedLocation === 'arc_usdc' || strandedLocation === 'bridge_in_flight';
    await persist(
      transition(record, 'failed_recoverable', reason, {
        failure: {
          code,
          reason,
          failedAt: nowFn().toISOString(),
          strandedLocation,
          strandedAsset: bridged ? 'USDC' : record.fromAsset,
          strandedAmount: bridged
            ? (record.mintAmountUsdc ?? record.bridgeAmountUsdc)
            : record.fromAmount,
        },
      })
    );
    throw new ConversionError(code, reason, record.conversionId);
  }

  async function submitBurn(record: ConversionRecord): Promise<ConversionRecord> {
    const route = bridgeRoute(record);
    let burn: BridgeBurnResult;
    try {
      burn = await bridgeAdapter.submitBurn({
        conversionId: record.conversionId,
        direction: record.direction,
        chainId: record.chainId,
        amountUsdc: record.bridgeAmountUsdc,
        sourceAddress: route.sourceAddress,
        destinationAddress: route.destinationAddress,
        cctpForwarderAddress: record.cctpForwarderAddress,
        idempotencyKey: record.idempotencyKey + ':burn',
        existingTxHash: record.sourceBurnTxHash,
      });
      if (
        !validHash(burn.txHash, route.sourceNetwork) ||
        (record.sourceBurnTxHash && !sameHash(record.sourceBurnTxHash, burn.txHash))
      ) {
        throw new Error('Invalid submitted burn hash.');
      }
    } catch {
      return fail(
        record,
        'CONVERSION_BRIDGE_FAILED',
        'The source burn could not be verified.',
        record.direction === 'stellar_to_arc_fx' ? 'stellar_source' : 'arc_usdc'
      );
    }
    const proof =
      burn.status === 'confirmed' &&
      burn.proof &&
      sameHash(burn.txHash, burn.proof.txHash) &&
      matchesSourceBurn(record, burn.proof) &&
      !(await config.isRemoved?.(burn.proof))
        ? transferProof(burn.proof)
        : undefined;
    const submitted = await persist(
      transition(
        record,
        'source_leg_submitted',
        'Registered a source burn.',
        {
          sourceTxHash: burn.txHash,
          sourceBurnTxHash: burn.txHash,
          proofs: proof ? { ...record.proofs, burn: proof } : record.proofs,
          sourceConfirmedAt: record.sourceConfirmedAt ?? (proof && nowFn().toISOString()),
        },
        burn.txHash
      )
    );
    if (proof) await config.projectTransfers?.(submitted, ['burn']);
    return applyObservedTransfers(submitted, route.sourceNetwork, burn.txHash);
  }

  async function readAttestation(
    record: ConversionRecord,
    eventId?: string
  ): Promise<ConversionRecord> {
    if (!record.sourceTxHash || !record.sourceConfirmedAt) return record;
    const route = bridgeRoute(record);
    const attestationEvents = eventId
      ? [...(record.attestationEvents ?? []), eventId]
      : record.attestationEvents;
    const pending = await persist(
      record.status === 'attestation_pending'
        ? { ...record, attestationEvents }
        : transition(
            record,
            'attestation_pending',
            'The source burn is confirmed. Waiting for an attestation.',
            { attestationEvents }
          )
    );
    let attestation: BridgeAttestationResult | null;
    try {
      attestation = await bridgeAdapter.fetchAttestation({
        conversionId: record.conversionId,
        direction: record.direction,
        chainId: record.chainId,
        sourceTxHash: record.sourceTxHash,
        sourceAddress: route.sourceAddress,
        destinationAddress: route.destinationAddress,
        amountUsdc: record.bridgeAmountUsdc,
      });
    } catch {
      return fail(
        pending,
        'CONVERSION_BRIDGE_FAILED',
        'Could not verify the CCTP attestation.',
        'bridge_in_flight'
      );
    }
    if (!attestation) return pending;
    if (!attestation.cctpNonce || !attestation.attestationHash) mismatch(record);
    return saveProviderResult(pending, 'bridge_attested', 'Verified the CCTP attestation.', {
      attestationHash: attestation.attestationHash,
      cctpNonce: attestation.cctpNonce,
      cctpMessageHex: attestation.messageHex,
      cctpAttestationHex: attestation.attestationHex,
      mintAmountUsdc: attestation.mintAmountUsdc ?? record.bridgeAmountUsdc,
    });
  }

  async function submitMint(record: ConversionRecord): Promise<ConversionRecord> {
    if (!record.attestationHash || !record.cctpNonce || !record.mintAmountUsdc) mismatch(record);
    if (bridgeAdapter.canMint && !bridgeAdapter.canMint(record.direction)) {
      throw new ConversionError(
        'CONVERSION_PROVIDER_NOT_CONFIGURED',
        'Destination mint submitter is not configured.',
        record.conversionId
      );
    }
    const route = bridgeRoute(record);
    const claimed = await persist(
      transition(record, 'mint_submitting', 'Requested a destination mint.')
    );
    let mint: BridgeMintResult;
    try {
      mint = await bridgeAdapter.mintDestination({
        conversionId: record.conversionId,
        direction: record.direction,
        chainId: record.chainId,
        attestationHash: record.attestationHash,
        messageHex: record.cctpMessageHex,
        attestationHex: record.cctpAttestationHex,
        cctpNonce: record.cctpNonce,
        destinationAddress: route.destinationAddress,
        cctpForwarderAddress: record.cctpForwarderAddress,
        amountUsdc: record.mintAmountUsdc,
      });
    } catch {
      throw new ConversionError(
        'CONVERSION_BRIDGE_FAILED',
        'Mint submission requires reconciliation.',
        record.conversionId
      );
    }
    if (!validHash(mint.txHash, route.destinationNetwork) || mint.status === 'failed') {
      await persist(
        transition(
          claimed,
          'requires_review',
          'Mint submission did not yield an accepted transaction.'
        )
      );
      throw new ConversionError(
        'CONVERSION_BRIDGE_FAILED',
        'Mint submission failed.',
        record.conversionId
      );
    }
    if (
      mint.status === 'confirmed' &&
      mint.proof &&
      sameHash(mint.txHash, mint.proof.txHash) &&
      matchesDestinationMint(record, mint.proof) &&
      !(await config.isRemoved?.(mint.proof))
    ) {
      return confirmMint(
        { ...claimed, proofs: { ...claimed.proofs, mint: transferProof(mint.proof) } },
        mint.txHash
      );
    }
    const submitted = await saveProviderResult(
      claimed,
      'mint_submitted',
      'Waiting for the destination transfer.',
      { destinationMintTxHash: mint.txHash },
      mint.txHash
    );
    if (submitted.status !== 'mint_submitted') return submitted;
    return applyObservedTransfers(submitted, route.destinationNetwork, mint.txHash);
  }

  async function confirmMint(record: ConversionRecord, txHash: string): Promise<ConversionRecord> {
    return persist(
      transition(
        record,
        'destination_minted',
        'Confirmed the destination mint.',
        {
          destinationMintTxHash: txHash,
          mintConfirmedAt: nowFn().toISOString(),
        },
        txHash
      )
    );
  }

  async function confirmTrade(
    record: ConversionRecord,
    txHash: string,
    amount: string
  ): Promise<ConversionRecord> {
    const decimals = resolveRegistry(record.chainId).assets[record.toAsset]?.decimals;
    if (
      decimals === undefined ||
      !decimalToMinorUnits(amount, decimals) ||
      compareDecimalStrings(amount, record.quote.minReceiveAmount) < 0 ||
      (record.reportedReceivedAmount &&
        compareDecimalStrings(record.reportedReceivedAmount, amount) !== 0)
    )
      mismatch(record);
    const reverse = record.direction === 'arc_fx_to_stellar';
    return persist(
      transition(
        record,
        'fx_settled',
        'Confirmed the FX transfer.',
        {
          fxTxHash: txHash,
          tradeConfirmedAt: nowFn().toISOString(),
          ...(reverse ? { bridgeAmountUsdc: amount } : { actualReceivedAmount: amount }),
        },
        txHash
      )
    );
  }

  async function executeTrade(
    initial: ConversionRecord,
    recovery?: RecoverConversionInput
  ): Promise<ConversionRecord> {
    let record = initial;
    if (record.approvedTerms || recovery) {
      const terms = record.approvedTerms ?? record.quote;
      const fresh = await config.fxRouter.quote({
        fromAsset: record.fromAsset,
        toAsset: record.toAsset,
        fromAmount: record.mintAmountUsdc ?? record.fromAmount,
        fromAddress: record.arcWalletAddress,
        chainId: record.chainId,
        maxSlippageBps: recovery?.maxSlippageBps ?? terms.maxSlippageBps,
        provider: recovery?.provider ?? record.providerPreference,
        walletMode: record.walletMode,
        institutionalPrincipalAuthorized: record.institutionalPrincipalAuthorized,
      });
      if (
        !fresh.ok ||
        compareDecimalStrings(fresh.quote.minReceiveAmount, terms.minReceiveAmount) < 0 ||
        (record.approvedTerms && !preservesSwapTerms(record.approvedTerms, fresh.quote))
      ) {
        const reason = fresh.ok
          ? 'New terms exceed the approved cost or reduce the minimum.'
          : 'No live quote is available.';
        if (recovery)
          throw new ConversionError('CONVERSION_NOT_RECOVERABLE', reason, record.conversionId);
        return fail(
          record,
          fresh.ok ? 'CONVERSION_SLIPPAGE_EXCEEDED' : 'CONVERSION_PROVIDER_FAILED',
          reason,
          'arc_usdc'
        );
      }
      record = recovery
        ? await persist(
            transition(record, 'destination_minted', 'Retry FX within the authorized terms.', {
              quote: fresh.quote,
              recoveryAttempts: record.recoveryAttempts + 1,
              failure: undefined,
            })
          )
        : { ...record, quote: fresh.quote };
    }
    const strandedLocation = record.direction === 'stellar_to_arc_fx' ? 'arc_usdc' : 'arc_source';
    if (!(Date.parse(record.quote.expiresAt) > nowFn().getTime())) {
      return fail(
        record,
        'CONVERSION_QUOTE_EXPIRED',
        'The FX quote expired before execution.',
        strandedLocation
      );
    }
    if (
      record.direction === 'stellar_to_arc_fx' &&
      (!record.mintConfirmedAt ||
        !record.mintAmountUsdc ||
        compareDecimalStrings(record.mintAmountUsdc, record.quote.fromAmount) !== 0)
    ) {
      return fail(
        record,
        'CONVERSION_INVALID_REQUEST',
        'The minted amount differs from the quote.',
        strandedLocation
      );
    }
    const claimed = await persist(
      transition(record, 'fx_submitting', 'Requested a swap for the approved quote.')
    );
    const outcome = await config.fxRouter.execute({
      quoteId: record.quote.quoteId,
      idempotencyKey: record.idempotencyKey + ':fx:' + record.quote.quoteId,
      authorizationRef: record.authorizationRef,
      recipientAddress: record.arcWalletAddress,
      minReceiveAmount: record.quote.minReceiveAmount,
      expectedQuote: record.quote,
      provider: record.quote.providerId,
      walletMode: record.walletMode,
      institutionalPrincipalAuthorized: record.institutionalPrincipalAuthorized,
    });

    if (!outcome.ok) {
      if (outcome.code === 'UPSTREAM_ERROR' || outcome.code === 'SLIPPAGE_EXCEEDED') {
        await persist(
          transition(
            claimed,
            'requires_review',
            'The swap may have executed. Reconcile it before any retry.'
          )
        );
        throw new ConversionError(
          outcome.code === 'SLIPPAGE_EXCEEDED'
            ? 'CONVERSION_SLIPPAGE_EXCEEDED'
            : 'CONVERSION_PROVIDER_FAILED',
          'Swap requires reconciliation.',
          record.conversionId
        );
      }
      return fail(
        claimed,
        outcome.code === 'PROVIDER_UNAVAILABLE'
          ? 'CONVERSION_PROVIDER_NOT_CONFIGURED'
          : 'CONVERSION_PROVIDER_FAILED',
        'The swap provider could not accept the trade.',
        strandedLocation
      );
    }
    const trade = outcome.trade;
    const txHash = trade.settlementTxHash;
    if (
      trade.status === 'failed' ||
      !trade.tradeId ||
      trade.quoteId !== record.quote.quoteId ||
      trade.providerId !== record.quote.providerId ||
      trade.chainId !== record.chainId ||
      (txHash && !validHash(txHash, record.arcNetwork))
    ) {
      await persist(
        transition(
          claimed,
          'requires_review',
          'The trade failed or did not match the approved quote.'
        )
      );
      throw new ConversionError(
        'CONVERSION_PROVIDER_FAILED',
        'Trade did not settle.',
        record.conversionId
      );
    }
    const pending = await saveProviderResult(
      claimed,
      'fx_submitted',
      'Waiting for the FX transfer.',
      {
        fxTradeId: trade.tradeId,
        fxTxHash: txHash,
        reportedReceivedAmount: trade.status === 'settled' ? trade.receivedAmount : undefined,
      },
      txHash
    );
    if (!txHash || pending.status !== 'fx_submitted') return pending;
    if (trade.status === 'settled' && trade.receivedAmount) {
      const receipt = await config.verifyTrade?.(pending, txHash, trade.receivedAmount);
      if (
        receipt &&
        !(await config.isRemoved?.(receipt.debit)) &&
        !(await config.isRemoved?.(receipt.credit))
      )
        return confirmTrade(
          { ...pending, proofs: { ...pending.proofs, ...receipt } },
          txHash,
          trade.receivedAmount
        );
    }
    return applyObservedTransfers(pending, record.arcNetwork, txHash);
  }

  async function advanceOne(
    record: ConversionRecord,
    authorizationRef?: string
  ): Promise<ConversionRecord> {
    switch (record.status) {
      case 'quoted': {
        if (!authorizationRef?.trim()) {
          throw new ConversionError(
            'CONVERSION_INVALID_REQUEST',
            'A verified approval is required.',
            record.conversionId
          );
        }
        if (!(Date.parse(record.quote.expiresAt) > nowFn().getTime())) {
          throw new ConversionError(
            'CONVERSION_QUOTE_EXPIRED',
            'The FX quote expired.',
            record.conversionId
          );
        }
        return persist(
          transition(record, 'authorized', 'Verified the approval.', {
            authorizationRef: authorizationRef.trim(),
          })
        );
      }
      case 'authorized':
        if (config.executionPaused) return record;
        return record.direction === 'stellar_to_arc_fx' ? submitBurn(record) : executeTrade(record);
      case 'source_leg_submitted':
        return record.sourceConfirmedAt ? readAttestation(record) : record;
      case 'bridge_attested':
        return config.executionPaused ? record : submitMint(record);
      case 'destination_minted':
        await config.projectTransfers?.(record, ['mint']);
        if (record.direction === 'stellar_to_arc_fx')
          return config.executionPaused ? record : executeTrade(record);
        break;
      case 'fx_settled':
        await config.projectTransfers?.(record, ['debit', 'credit']);
        if (record.direction === 'arc_fx_to_stellar')
          return config.executionPaused ? record : submitBurn(record);
        break;
      case 'completed':
      case 'reversed':
        return deliver(record);
      case 'failed_recoverable':
      case 'unwound_to_source':
      case 'requires_review':
        throw new ConversionError(
          'CONVERSION_INVALID_TRANSITION',
          'A new approval or recovery is required.',
          record.conversionId
        );
      case 'attestation_pending':
      case 'mint_submitting':
      case 'mint_submitted':
      case 'fx_submitting':
      case 'fx_submitted':
        return record;
    }
    if (
      !record.sourceConfirmedAt ||
      !record.mintConfirmedAt ||
      !record.tradeConfirmedAt ||
      !record.destinationMintTxHash ||
      !record.fxTxHash ||
      !record.sourceTxHash
    )
      mismatch(record);
    const amount =
      record.direction === 'stellar_to_arc_fx'
        ? record.actualReceivedAmount
        : record.mintAmountUsdc;
    if (!amount) mismatch(record);
    const completed = await persist(
      transition(record, 'completed', 'Confirmed every conversion leg.', {
        completedAt: nowFn().toISOString(),
        actualReceivedAmount: amount,
      })
    );
    return deliver(completed);
  }

  async function progress(
    record: ConversionRecord,
    authorizationRef?: string
  ): Promise<ConversionRecord> {
    const next = await advanceOne(record, authorizationRef);
    if (next.status === record.status || next.status === 'completed' || next.status === 'reversed')
      return next;
    return progress(next);
  }

  async function observedTransfers(
    record: ConversionRecord,
    network: TransferProof['network'],
    txHash: string
  ) {
    const address =
      network === record.arcNetwork ? record.arcWalletAddress : record.stellarWalletAddress;
    const rows = (await config.readTransfers?.(network, txHash, address)) ?? [];
    return {
      active: rows.filter((row) => !row.removed).map(transferProof),
      removed: rows.filter((row) => row.removed).map(transferProof),
    };
  }

  async function applyObservedTransfers(
    record: ConversionRecord,
    network: TransferProof['network'],
    txHash: string
  ): Promise<ConversionRecord> {
    const { active, removed } = await observedTransfers(record, network, txHash);
    if (record.status === 'source_leg_submitted' && record.sourceConfirmedAt) {
      const burn = removed.find((row) => matchesSourceBurn(record, row));
      if (burn && !active.some((row) => matchesSourceBurn(record, row))) {
        return reconcileRemoval(
          { ...record, proofs: { ...record.proofs, burn } },
          { ...burn, kind: 'removed', conversionId: record.conversionId }
        );
      }
    }
    return active.reduce(async (prior, transfer) => {
      const next = await prior;
      if (next.status !== record.status) return next;
      try {
        return await applyEvent({
          ...transfer,
          kind: 'transfer',
          conversionId: record.conversionId,
        });
      } catch (error) {
        if (!(error instanceof ConversionError) || error.code !== 'CONVERSION_EVENT_MISMATCH')
          throw error;
        return next;
      }
    }, Promise.resolve(record));
  }

  async function reconcileRemoval(
    record: ConversionRecord,
    event: Exclude<ConversionEvent, { kind: 'attestation_ready' }>
  ): Promise<ConversionRecord> {
    const proofs = { ...record.proofs };
    const missing = new Set(record.reorg?.missing);
    const resume = record.reorg?.resume ?? record.status;
    const removal = event.kind === 'removed';
    const removed = new Set<TransferProof>();
    let changed = false;
    if (removal) {
      const matching = legs.filter((leg) => {
        const proof = proofs[leg];
        return proof && removedProof(proof, event);
      });
      if (matching.length === 0) {
        if (
          event.logIndex !== undefined ||
          Object.values(proofs).some(
            (proof) => proof.network === event.network && sameHash(proof.txHash, event.txHash)
          )
        )
          mismatch(record);
        if (record.status === 'reversed') return deliver(record);
      }
      for (const leg of matching) {
        removed.add(proofs[leg]!);
        if (missing.has(leg)) continue;
        changed = true;
        missing.add(leg);
        if ((leg === 'debit' || leg === 'credit') && proofs.credit && proofs.debit) {
          missing.add('credit');
          missing.add('debit');
        }
      }
    }
    const candidates = removal
      ? (await observedTransfers(record, event.network, event.txHash)).active
      : [transferProof(event)];
    const replaced: ConversionLeg[] = [];
    for (const leg of missing) {
      const previous = proofs[leg]!;
      const other = leg === 'debit' ? 'credit' : leg === 'credit' ? 'debit' : undefined;
      const sibling = other && !missing.has(other) && proofs[other];
      const replacement = candidates.find(
        (candidate) =>
          replaces(previous, candidate) &&
          (!sibling || (sameBlock(sibling, candidate) && sibling.logIndex !== candidate.logIndex))
      );
      if (!replacement) continue;
      removed.add(previous);
      proofs[leg] = replacement;
      replaced.push(leg);
      missing.delete(leg);
      changed = true;
    }
    await Promise.all([...removed].map((proof) => config.removeTransfer?.(proof)));
    if (replaced.length) await config.projectTransfers?.({ ...record, proofs }, replaced);
    if (!missing.size && changed) {
      if (record.status !== 'reversed') return persist({ ...record, proofs });
      const restored = await persist(
        transition(
          record,
          resume,
          'Verified replacement transfers.',
          {
            proofs,
            reorg: undefined,
            reversedAt: undefined,
            deliveringAt: undefined,
            deliveredAt: undefined,
            reversalDeliveredAt: undefined,
          },
          event.txHash
        )
      );
      if (resume === 'completed') return deliver(restored);
      if (resume === 'bridge_attested') return progress(restored);
      if (resume === 'mint_submitted' && restored.destinationMintTxHash) {
        return applyObservedTransfers(
          restored,
          bridgeRoute(restored).destinationNetwork,
          restored.destinationMintTxHash
        );
      }
      if (resume === 'fx_submitted' && restored.fxTxHash) {
        return applyObservedTransfers(restored, restored.arcNetwork, restored.fxTxHash);
      }
      if (resume === 'source_leg_submitted' && restored.sourceTxHash) {
        return applyObservedTransfers(
          restored,
          bridgeRoute(restored).sourceNetwork,
          restored.sourceTxHash
        );
      }
      return restored;
    }
    const reorg = missing.size ? { resume, missing: [...missing] } : undefined;
    if (record.status === 'reversed') {
      if (!record.reorg || !changed) return removal ? deliver(record) : record;
      return persist({ ...record, proofs, reorg });
    }
    return deliver(
      await persist(
        transition(
          record,
          'reversed',
          'The chain removed a conversion transfer.',
          { proofs, reorg, reversedAt: nowFn().toISOString(), deliveringAt: undefined },
          event.txHash
        )
      )
    );
  }

  async function applyEvent(input: ConversionEvent): Promise<ConversionRecord> {
    const record = await required(input.conversionId);
    if (!validHash(input.txHash, input.network)) mismatch(record);
    const route = bridgeRoute(record);
    const source =
      route.sourceNetwork === input.network &&
      sameHash(record.sourceTxHash ?? record.sourceBurnTxHash, input.txHash);
    const mint =
      route.destinationNetwork === input.network &&
      sameHash(record.destinationMintTxHash, input.txHash);
    const trade = record.arcNetwork === input.network && sameHash(record.fxTxHash, input.txHash);
    if (input.kind === 'removed') {
      if (!source && !mint && !trade) mismatch(record);
      return reconcileRemoval(record, input);
    }
    if (input.kind === 'transfer' && (await config.isRemoved?.(input))) mismatch(record);
    if (record.status === 'reversed') {
      if (
        input.kind !== 'transfer' ||
        !record.reorg ||
        (input.tradeId !== undefined && input.tradeId !== record.fxTradeId) ||
        (input.cctpNonce !== undefined && input.cctpNonce !== record.cctpNonce)
      )
        return record;
      return reconcileRemoval(record, input);
    }
    if (input.kind === 'attestation_ready') {
      if (!source || !record.sourceConfirmedAt) mismatch(record);
      if (
        record.status !== 'attestation_pending' ||
        record.attestationEvents?.includes(input.eventId)
      )
        return record;
      const result = await readAttestation(record, input.eventId);
      return result.status === 'bridge_attested' ? progress(result) : result;
    }
    if (!/^[1-9]\d{0,77}$/.test(input.amountMinor)) mismatch(record);
    const minor = BigInt(input.amountMinor);
    if (source) {
      if (
        !matchesSourceBurn(record, input) ||
        input.tradeId !== undefined ||
        (input.cctpNonce !== undefined && input.cctpNonce !== record.cctpNonce)
      )
        mismatch(record);
      const observed = { ...record, proofs: { ...record.proofs, burn: transferProof(input) } };
      if (
        !record.proofs?.burn &&
        (record.sourceConfirmedAt ||
          record.status === 'authorized' ||
          record.status === 'source_leg_submitted')
      ) {
        await config.projectTransfers?.(observed, ['burn']);
      }
      if (record.status === 'authorized' && record.direction === 'stellar_to_arc_fx') {
        return progress(
          await persist(
            transition(
              observed,
              'source_leg_submitted',
              'Observed the authorized burn.',
              {
                sourceTxHash: record.sourceBurnTxHash,
                sourceConfirmedAt: nowFn().toISOString(),
              },
              input.txHash
            )
          )
        );
      }
      if (record.sourceConfirmedAt) {
        const bound = record.proofs?.burn ? record : await persist(observed);
        return bound.status === 'source_leg_submitted' ? progress(bound) : bound;
      }
      if (record.status !== 'source_leg_submitted') mismatch(record);
      return progress({ ...observed, sourceConfirmedAt: nowFn().toISOString() });
    }
    if (
      mint ||
      (record.status === 'mint_submitting' &&
        input.cctpNonce &&
        input.cctpNonce === record.cctpNonce)
    ) {
      if (
        !matchesDestinationMint(record, input) ||
        input.tradeId !== undefined ||
        (input.cctpNonce !== undefined && input.cctpNonce !== record.cctpNonce)
      )
        mismatch(record);
      const observed = { ...record, proofs: { ...record.proofs, mint: transferProof(input) } };
      if (record.mintConfirmedAt) {
        const bound = record.proofs?.mint ? record : await persist(observed);
        if (bound.status === 'destination_minted') return progress(bound);
        return bound.status === 'completed' && bound.direction === 'arc_fx_to_stellar'
          ? deliver(bound)
          : bound;
      }
      if (record.status !== 'mint_submitted' && record.status !== 'mint_submitting')
        mismatch(record);
      return progress(await confirmMint(observed, input.txHash));
    }
    if (trade || (!record.fxTxHash && input.tradeId && input.tradeId === record.fxTradeId)) {
      const registry = resolveRegistry(record.chainId);
      const debit = input.asset === record.fromAsset;
      const decimals = registry.assets[input.asset]?.decimals;
      const owner = debit ? input.senderAddress : input.recipientAddress;
      const other = debit ? input.recipientAddress : input.senderAddress;
      if (
        input.network !== record.arcNetwork ||
        (!debit && input.asset !== record.toAsset) ||
        decimals === undefined ||
        !other ||
        !/^0x(?!0{40}$)[a-f\d]{40}$/i.test(other) ||
        other.toLowerCase() === record.arcWalletAddress.toLowerCase() ||
        owner?.toLowerCase() !== record.arcWalletAddress.toLowerCase() ||
        (input.tradeId && input.tradeId !== record.fxTradeId) ||
        input.cctpNonce !== undefined ||
        !hasLocation(input)
      )
        mismatch(record);
      const amount = minorUnitsToDecimal(input.amountMinor, decimals);
      const expected =
        record.reportedReceivedAmount ??
        (record.tradeConfirmedAt
          ? record.direction === 'arc_fx_to_stellar'
            ? record.bridgeAmountUsdc
            : record.actualReceivedAmount
          : undefined);
      if (
        debit
          ? minor !== decimalToMinorUnits(record.quote.fromAmount, decimals)
          : compareDecimalStrings(amount, record.quote.minReceiveAmount) < 0 ||
            (expected && compareDecimalStrings(amount, expected) !== 0)
      )
        mismatch(record);
      if (record.tradeConfirmedAt) {
        if (record.status === 'fx_settled') return progress(record);
        return record.status === 'completed' && record.direction === 'stellar_to_arc_fx'
          ? deliver(record)
          : record;
      }
      if (record.status !== 'fx_submitted') mismatch(record);
      const leg = debit ? 'debit' : 'credit';
      if (record.proofs?.[leg]) return record;
      const proofs = { ...record.proofs, [leg]: transferProof(input) };
      const observed = { ...record, proofs, fxTxHash: input.txHash };
      if (!proofs.credit || !proofs.debit) return persist(observed);
      if (
        proofs.credit.logIndex === proofs.debit.logIndex ||
        !sameBlock(proofs.credit, proofs.debit)
      )
        mismatch(record);
      return progress(
        await confirmTrade(
          observed,
          input.txHash,
          minorUnitsToDecimal(proofs.credit.amountMinor, registry.assets[record.toAsset]!.decimals)
        )
      );
    }
    return mismatch(record);
  }

  function replay(record: ConversionRecord, input: CreateConversionInput) {
    if (
      record.direction !== input.direction ||
      record.chainId !== (input.chainId ?? defaultChainId) ||
      record.fromAsset !== input.fromAsset.trim().toUpperCase() ||
      record.toAsset !== input.toAsset.trim().toUpperCase() ||
      compareDecimalStrings(record.fromAmount, input.fromAmount) !== 0 ||
      record.stellarWalletAddress !== input.stellarWalletAddress.trim() ||
      record.arcWalletAddress.toLowerCase() !== input.arcWalletAddress.trim().toLowerCase() ||
      record.authorizationRef !== (input.authorizationRef?.trim() || undefined) ||
      record.walletMode !== (input.walletMode ?? 'customer_owned') ||
      Boolean(record.institutionalPrincipalAuthorized) !==
        Boolean(input.institutionalPrincipalAuthorized) ||
      record.providerPreference !== (input.provider ?? 'auto') ||
      JSON.stringify(record.approvedTerms) !==
        JSON.stringify(input.approvedTerms && walletSwapTerms.parse(input.approvedTerms)) ||
      (record.approvedTerms ?? record.quote).maxSlippageBps !== (input.maxSlippageBps ?? 50) ||
      (input.sourceBurnTxHash && !sameHash(record.sourceBurnTxHash, input.sourceBurnTxHash))
    ) {
      throw new ConversionError(
        'CONVERSION_IDEMPOTENCY_CONFLICT',
        'The idempotency key belongs to a different conversion.',
        record.conversionId
      );
    }
    return { conversion: record, idempotentReplay: true };
  }

  return {
    store,
    applyEvent,
    async onTransfer(input) {
      const rows = await store.findByTxHash(input.txHash);
      const changes = await Promise.all(
        rows.map(async (row) => {
          try {
            const result = await applyEvent(
              input.removed
                ? {
                    ...input,
                    kind: 'removed',
                    conversionId: row.conversionId,
                  }
                : { ...input, kind: 'transfer', conversionId: row.conversionId }
            );
            return result.revision !== row.revision;
          } catch (error) {
            if (!(error instanceof ConversionError) || error.code !== 'CONVERSION_EVENT_MISMATCH')
              throw error;
            return false;
          }
        })
      );
      return changes.filter(Boolean).length;
    },
    async createConversion(input) {
      const idempotencyKey = input.idempotencyKey.trim();
      if (!idempotencyKey) {
        throw new ConversionError('CONVERSION_INVALID_REQUEST', 'idempotencyKey is required.');
      }

      const chainId = input.chainId ?? defaultChainId;
      const fromAsset = input.fromAsset.trim().toUpperCase();
      const toAsset = input.toAsset.trim().toUpperCase();
      const stellarWalletAddress = input.stellarWalletAddress.trim();
      const arcValidation = validateArcContractAddress(input.arcWalletAddress);

      if (
        !isValidStellarStrkey(stellarWalletAddress) ||
        (input.direction === 'stellar_to_arc_fx' && !stellarWalletAddress.startsWith('C'))
      ) {
        throw new ConversionError(
          'CONVERSION_INVALID_REQUEST',
          `stellarWalletAddress "${input.stellarWalletAddress}" is not a valid Stellar strkey.`
        );
      }
      if (!arcValidation.ok) {
        throw new ConversionError('CONVERSION_INVALID_REQUEST', arcValidation.reason);
      }

      if (input.direction === 'stellar_to_arc_fx') {
        if (fromAsset !== 'USDC') {
          throw new ConversionError(
            'CONVERSION_SYNTHETIC_ASSET_FORBIDDEN',
            `stellar_to_arc_fx requires native Stellar USDC as fromAsset, got "${fromAsset}". Synthetic Stellar FX assets are forbidden.`
          );
        }
        if (toAsset === 'USDC') {
          throw new ConversionError(
            'CONVERSION_INVALID_REQUEST',
            'stellar_to_arc_fx requires a non-USDC Arc destination asset.'
          );
        }
      } else {
        if (toAsset !== 'USDC') {
          throw new ConversionError(
            'CONVERSION_SYNTHETIC_ASSET_FORBIDDEN',
            `arc_fx_to_stellar settles native USDC on Stellar via CctpForwarder, got toAsset "${toAsset}". Synthetic Stellar FX assets are forbidden.`
          );
        }
        if (fromAsset === 'USDC') {
          throw new ConversionError(
            'CONVERSION_INVALID_REQUEST',
            'arc_fx_to_stellar requires a non-USDC Arc source asset.'
          );
        }
      }

      const existing = await store.getByIdempotencyKey(idempotencyKey);
      if (existing) return replay(existing, input);
      if (
        input.sourceBurnTxHash &&
        !validHash(
          input.sourceBurnTxHash,
          input.direction === 'stellar_to_arc_fx' ? 'stellar-testnet' : 'arc-testnet'
        )
      ) {
        throw new ConversionError(
          'CONVERSION_INVALID_REQUEST',
          'Expected a source chain transaction hash.'
        );
      }
      if (input.direction === 'stellar_to_arc_fx' && !decimalToMinorUnits(input.fromAmount, 6)) {
        throw new ConversionError(
          'CONVERSION_INVALID_REQUEST',
          'CCTP requires a positive amount in six-decimal units.'
        );
      }

      const registry = resolveRegistry(chainId);
      if (!findSupportedFxPair(registry, fromAsset, toAsset)) {
        throw new ConversionError(
          'CONVERSION_UNSUPPORTED_PAIR',
          `Pair ${fromAsset}/${toAsset} is not supported on Arc chain ${chainId}.`
        );
      }

      const providerPreference = input.provider ?? 'auto';
      const walletMode = input.walletMode ?? 'customer_owned';
      const approvedTerms = input.approvedTerms && walletSwapTerms.parse(input.approvedTerms);
      if (
        approvedTerms &&
        (input.direction !== 'stellar_to_arc_fx' ||
          !input.authorizationRef ||
          !input.sourceBurnTxHash ||
          walletMode !== 'customer_owned' ||
          approvedTerms.providerId !== providerPreference ||
          approvedTerms.maxSlippageBps !== (input.maxSlippageBps ?? 50) ||
          approvedTerms.arcWalletAddress.toLowerCase() !== arcValidation.address.toLowerCase() ||
          !supportedTerms(approvedTerms, registry))
      )
        throw new ConversionError(
          'CONVERSION_INVALID_REQUEST',
          'Conversion does not match the approved terms.'
        );
      const quoteOutcome = approvedTerms
        ? { ok: true as const, quote: approvedTerms }
        : await config.fxRouter.quote({
            fromAsset,
            toAsset,
            fromAmount: input.fromAmount,
            chainId,
            provider: providerPreference,
            fromAddress: arcValidation.address,
            maxSlippageBps: input.maxSlippageBps,
            bridgeFeeUsd: input.bridgeFeeUsd,
            spreadBps: input.spreadBps,
            walletMode,
            institutionalPrincipalAuthorized: input.institutionalPrincipalAuthorized,
          });

      if (!quoteOutcome.ok) {
        const code: ConversionErrorCode =
          quoteOutcome.code === 'UNSUPPORTED_PAIR'
            ? 'CONVERSION_UNSUPPORTED_PAIR'
            : quoteOutcome.code === 'INVALID_AMOUNT'
              ? 'CONVERSION_INVALID_REQUEST'
              : quoteOutcome.providerUnavailable ||
                  quoteOutcome.code === 'KYB_REQUIRED' ||
                  quoteOutcome.code === 'BONDED_MODE_DENIED'
                ? 'CONVERSION_PROVIDER_NOT_CONFIGURED'
                : 'CONVERSION_PROVIDER_FAILED';
        throw new ConversionError(code, quoteOutcome.message);
      }

      const nowIso = nowFn().toISOString();
      const conversionId = `conv_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const sourceBurnTxHash = input.sourceBurnTxHash?.trim() || undefined;
      if (
        quoteOutcome.quote.chainId !== chainId ||
        quoteOutcome.quote.fromAsset !== fromAsset ||
        quoteOutcome.quote.toAsset !== toAsset ||
        compareDecimalStrings(quoteOutcome.quote.fromAmount, input.fromAmount) !== 0
      ) {
        throw new ConversionError('CONVERSION_PROVIDER_FAILED', 'Quote does not match conversion.');
      }
      const baseRecord: ConversionRecord = {
        revision: 0,
        ...(sourceBurnTxHash && input.sourceConfirmedBySession
          ? { sourceConfirmedAt: nowIso }
          : {}),
        conversionId,
        idempotencyKey,
        direction: input.direction,
        chainId,
        stellarNetwork: chainId === 5042 ? 'stellar-mainnet' : 'stellar-testnet',
        arcNetwork: chainId === 5042 ? 'arc-mainnet' : 'arc-testnet',
        status: 'quoted',
        syntheticAssetIssued: false,
        stellarWalletAddress,
        arcWalletAddress: arcValidation.address,
        cctpForwarderAddress: STELLAR_CCTP_FORWARDER_BY_CHAIN[chainId],
        fromAsset,
        toAsset,
        fromAmount: input.fromAmount,
        bridgeAmountUsdc:
          input.direction === 'stellar_to_arc_fx'
            ? quoteOutcome.quote.fromAmount
            : quoteOutcome.quote.toAmount,
        quote: quoteOutcome.quote,
        approvedTerms,
        walletMode,
        institutionalPrincipalAuthorized: input.institutionalPrincipalAuthorized,
        providerPreference,
        ...(sourceBurnTxHash ? { sourceBurnTxHash } : {}),
        recoveryAttempts: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
        history: [],
      };

      const finalRecord = input.authorizationRef?.trim()
        ? transition(
            baseRecord,
            'authorized',
            `Authorized on creation by ${input.authorizationRef.trim()}.`,
            { authorizationRef: input.authorizationRef.trim() }
          )
        : baseRecord;

      try {
        await store.save(finalRecord);
      } catch (error) {
        const raced = await store.getByIdempotencyKey(idempotencyKey);
        if (raced) return replay(raced, input);
        throw error;
      }
      return { conversion: finalRecord, idempotentReplay: false };
    },

    getConversion: (conversionId) => store.get(conversionId),
    listConversions: () => store.list(),
    async authorizeConversion(input) {
      const record = await required(input.conversionId);
      if (record.status === 'authorized' && record.authorizationRef === input.authorizationRef)
        return record;
      if (record.status !== 'quoted') mismatch(record);
      return advanceOne(record, input.authorizationRef);
    },
    async advanceConversion(input) {
      const record = await required(input.conversionId);
      if (
        input.authorizationRef &&
        record.authorizationRef &&
        input.authorizationRef !== record.authorizationRef
      )
        mismatch(record);
      return input.runToCompletion
        ? progress(record, input.authorizationRef)
        : advanceOne(record, input.authorizationRef);
    },
    async recoverConversion(input) {
      const record = await required(input.conversionId);
      if (record.status === 'unwound_to_source' || record.status === 'completed') return record;
      if (record.status !== 'failed_recoverable' || !record.failure) {
        throw new ConversionError(
          'CONVERSION_NOT_RECOVERABLE',
          'This conversion cannot be retried.',
          record.conversionId
        );
      }
      const recoveryAttempts = record.recoveryAttempts + 1;
      if (input.action === 'unwind_to_source') {
        const result = await bridgeAdapter.unwindToSource({
          conversionId: record.conversionId,
          direction: record.direction,
          chainId: record.chainId,
          strandedLocation: record.failure.strandedLocation,
          strandedAsset: record.failure.strandedAsset,
          strandedAmount: record.failure.strandedAmount,
          returnAddress: bridgeRoute(record).sourceAddress,
          cctpForwarderAddress: record.cctpForwarderAddress,
        });
        if (
          result.status !== 'confirmed' ||
          !validHash(result.txHash, bridgeRoute(record).sourceNetwork)
        )
          mismatch(record);
        return persist(
          transition(
            record,
            'unwound_to_source',
            'Confirmed the return transfer.',
            {
              unwindTxHash: result.txHash,
              unwoundAt: nowFn().toISOString(),
              recoveryAttempts,
            },
            result.txHash
          )
        );
      }
      if (record.failure.strandedLocation === 'bridge_in_flight') {
        return progress(
          await persist(
            transition(record, 'source_leg_submitted', 'Retry the attestation lookup.', {
              recoveryAttempts,
              failure: undefined,
            })
          )
        );
      }
      if (
        record.fxTradeId ||
        record.fxTxHash ||
        record.direction !== 'stellar_to_arc_fx' ||
        !record.mintConfirmedAt ||
        !record.mintAmountUsdc ||
        !record.destinationMintTxHash ||
        (input.maxSlippageBps !== undefined && input.maxSlippageBps > record.quote.maxSlippageBps)
      ) {
        throw new ConversionError(
          'CONVERSION_NOT_RECOVERABLE',
          'A new approval is required.',
          record.conversionId
        );
      }
      if (
        record.approvedTerms &&
        input.provider &&
        input.provider !== record.approvedTerms.providerId
      )
        throw new ConversionError(
          'CONVERSION_NOT_RECOVERABLE',
          'A different provider requires a new approval.',
          record.conversionId
        );
      return progress(await executeTrade(record, input));
    },
  };
}

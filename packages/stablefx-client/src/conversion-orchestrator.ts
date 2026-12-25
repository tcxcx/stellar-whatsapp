import {
  compareDecimalStrings,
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

const STELLAR_STRKEY_RE = /^[GMC][A-Z2-7]{55}$/;
const HEX_BYTES_RE = /^0x(?:[0-9a-fA-F]{2})+$/;
const STELLAR_CCTP_DOMAIN = 27;
const ARC_CCTP_DOMAIN = 26;

export const STELLAR_CCTP_FORWARDER_BY_CHAIN: Readonly<Record<ArcChainId, string>> = {
  5042002: 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
  5042: 'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T',
};

export type ConversionDirection = 'stellar_to_arc_fx' | 'arc_fx_to_stellar';

export type ConversionStatus =
  | 'quoted'
  | 'authorized'
  | 'source_leg_submitted'
  | 'bridge_attested'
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
  quoted: ['authorized', 'failed_recoverable'],
  authorized: ['source_leg_submitted', 'failed_recoverable'],
  source_leg_submitted: ['bridge_attested', 'failed_recoverable'],
  bridge_attested: ['destination_minted', 'failed_recoverable'],
  destination_minted: ['fx_settled', 'failed_recoverable'],
  fx_settled: ['completed', 'failed_recoverable'],
  completed: [],
  failed_recoverable: [
    'source_leg_submitted',
    'bridge_attested',
    'destination_minted',
    'fx_settled',
    'unwound_to_source',
    'failed_recoverable',
  ],
  unwound_to_source: [],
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
  readonly cctpMessageHex?: string;
  readonly cctpAttestationHex?: string;
  readonly destinationMintTxHash?: string;
  readonly destinationMintMode?: 'live_onchain' | 'attested_pending_arc_gas' | 'simulated';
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
  save(record: ConversionRecord): Promise<void>;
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
  return payload as unknown as ConversionRecord;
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
    async save(record) {
      const payload = JSON.parse(JSON.stringify(record)) as Record<string, unknown>;
      await backend.saveFxConversion({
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
    async save(record) {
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
  readonly simulated: boolean;
  readonly submittedAt?: string;
}

export interface BridgeAttestationInput {
  readonly conversionId: string;
  readonly direction: ConversionDirection;
  readonly chainId: ArcChainId;
  readonly sourceTxHash: string;
}

export interface BridgeAttestationResult {
  readonly attestationHash: string;
  readonly cctpNonce: string;
  readonly simulated: boolean;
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
  readonly simulated: boolean;
  readonly liveOnChain?: boolean;
  readonly mode?: 'live_onchain' | 'attested_pending_arc_gas' | 'simulated';
  readonly mintedAt?: string;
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
  readonly txHash: string;
  readonly simulated: boolean;
}

export interface CrossChainBridgeAdapter {
  submitBurn(input: BridgeBurnInput): Promise<BridgeBurnResult>;
  fetchAttestation(input: BridgeAttestationInput): Promise<BridgeAttestationResult>;
  mintDestination(input: BridgeMintInput): Promise<BridgeMintResult>;
  unwindToSource(input: BridgeUnwindInput): Promise<BridgeUnwindResult>;
}

function randomHex64(): string {
  const a = crypto.randomUUID().replace(/-/g, '');
  const b = crypto.randomUUID().replace(/-/g, '');
  return `0x${a}${b}`;
}

export function createSimulatedCctpBridgeAdapter(): CrossChainBridgeAdapter {
  return {
    async submitBurn(input) {
      const existingTxHash = input.existingTxHash?.trim();
      if (existingTxHash) {
        return {
          txHash: existingTxHash,
          simulated: false,
          submittedAt: new Date().toISOString(),
        };
      }
      return {
        txHash:
          input.direction === 'stellar_to_arc_fx'
            ? `xlm_burn_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`
            : randomHex64(),
        simulated: true,
      };
    },
    async fetchAttestation() {
      return {
        attestationHash: randomHex64(),
        cctpNonce: `${Date.now()}`,
        simulated: true,
      };
    },
    async mintDestination(input) {
      return {
        txHash:
          input.direction === 'stellar_to_arc_fx'
            ? randomHex64()
            : `xlm_mint_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`,
        simulated: true,
        mode: 'simulated',
      };
    },
    async unwindToSource(input) {
      return {
        txHash:
          input.direction === 'stellar_to_arc_fx'
            ? `xlm_unwind_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`
            : randomHex64(),
        simulated: true,
      };
    },
  };
}

export interface LiveCctpReceiveMessageInput {
  readonly message: `0x${string}`;
  readonly attestation: `0x${string}`;
  readonly destinationChain: 'arc' | 'stellar';
  readonly destinationAddress: string;
  readonly amountUsdc: string;
}

export interface LiveCctpReceiveMessageResult {
  readonly txHash: string;
  readonly mode: 'live_onchain' | 'attested_pending_arc_gas';
}

export interface LiveCctpBridgeAdapterConfig {
  readonly irisApiBaseUrl: string;
  readonly fetchImpl?: typeof fetch;
  readonly pollMaxAttempts?: number;
  readonly pollIntervalMs?: number;
  readonly now?: () => Date;
  readonly submitArcReceiveMessage?: (
    input: LiveCctpReceiveMessageInput
  ) => Promise<LiveCctpReceiveMessageResult>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseHexBytes(value: unknown): `0x${string}` | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return HEX_BYTES_RE.test(trimmed) ? (`0x${trimmed.slice(2)}` as `0x${string}`) : undefined;
}

export function createLiveCctpBridgeAdapter(
  config: LiveCctpBridgeAdapterConfig
): CrossChainBridgeAdapter {
  const baseUrl = config.irisApiBaseUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('irisApiBaseUrl is required for createLiveCctpBridgeAdapter.');
  }
  const fetchImpl =
    config.fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch);
  const pollMaxAttempts = config.pollMaxAttempts ?? 30;
  const pollIntervalMs = config.pollIntervalMs ?? 2_000;
  const nowFn = config.now ?? (() => new Date());

  if (!Number.isInteger(pollMaxAttempts) || pollMaxAttempts < 1) {
    throw new Error(`pollMaxAttempts must be a positive integer, got ${pollMaxAttempts}.`);
  }
  if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 0) {
    throw new Error(`pollIntervalMs must be a non-negative integer, got ${pollIntervalMs}.`);
  }

  return {
    async submitBurn(input) {
      const existingTxHash = input.existingTxHash?.trim();
      if (!existingTxHash) {
        throw new Error(
          'LIVE_BURN_REQUIRES_PASSKEY_TX_HASH: Live CCTP burn requires an on-chain passkey-signed source transaction hash.'
        );
      }
      return {
        txHash: existingTxHash,
        simulated: false,
        submittedAt: nowFn().toISOString(),
      };
    },

    async fetchAttestation(input) {
      const sourceDomain =
        input.direction === 'stellar_to_arc_fx' ? STELLAR_CCTP_DOMAIN : ARC_CCTP_DOMAIN;
      const txHash = input.sourceTxHash.trim();
      if (!txHash) {
        throw new Error('sourceTxHash is required to poll Circle Iris v2 attestation.');
      }
      const url = `${baseUrl}/v2/messages/${sourceDomain}?transactionHash=${encodeURIComponent(txHash)}`;

      async function pollAttempt(
        attempt: number,
        lastStatus: string
      ): Promise<BridgeAttestationResult> {
        if (attempt > pollMaxAttempts) {
          throw new Error(
            `Timed out waiting for Circle Iris v2 attestation after ${pollMaxAttempts} attempt(s) for domain ${sourceDomain} tx ${txHash} (last status: ${lastStatus}).`
          );
        }

        const response = await fetchImpl(url, {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(10_000),
        });

        if (response.status === 404) {
          if (attempt < pollMaxAttempts && pollIntervalMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
          }
          return pollAttempt(attempt + 1, 'not_indexed_yet');
        }

        if (!response.ok) {
          const body = await response.text().catch(() => '');
          throw new Error(
            `Circle Iris v2 attestation request failed with HTTP ${response.status} for domain ${sourceDomain} tx ${txHash}: ${body.slice(0, 200)}`
          );
        }

        const payload: unknown = await response.json();
        const messages =
          isRecord(payload) && Array.isArray(payload['messages']) ? payload['messages'] : undefined;
        const first = messages?.[0];

        let nextStatus = 'no_messages';
        if (isRecord(first)) {
          const status = typeof first['status'] === 'string' ? first['status'] : 'unknown';
          nextStatus = status;
          const messageHex = parseHexBytes(first['message']);
          const attestationHex = parseHexBytes(first['attestation']);
          const decoded = isRecord(first['decodedMessage']) ? first['decodedMessage'] : undefined;

          if (status === 'complete' && messageHex && attestationHex) {
            const eventNonce =
              typeof first['eventNonce'] === 'string' && first['eventNonce'].trim().length > 0
                ? first['eventNonce'].trim()
                : typeof decoded?.['nonce'] === 'string' && decoded['nonce'].trim().length > 0
                  ? decoded['nonce'].trim()
                  : attestationHex.slice(0, 18);

            return {
              attestationHash: attestationHex,
              cctpNonce: eventNonce,
              simulated: false,
              messageHex,
              attestationHex,
            };
          }
        }

        if (attempt < pollMaxAttempts && pollIntervalMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
        }
        return pollAttempt(attempt + 1, nextStatus);
      }

      return pollAttempt(1, 'no_messages');
    },

    async mintDestination(input) {
      const destinationChain = input.direction === 'stellar_to_arc_fx' ? 'arc' : 'stellar';
      const messageHex = parseHexBytes(input.messageHex);
      const attestationHex =
        parseHexBytes(input.attestationHex) ?? parseHexBytes(input.attestationHash);

      if (config.submitArcReceiveMessage) {
        if (!messageHex || !attestationHex) {
          throw new Error(
            'LIVE_MINT_MISSING_ATTESTATION_PAYLOAD: Live CCTP mint requires both Circle Iris message and attestation bytes.'
          );
        }
        const submitted = await config.submitArcReceiveMessage({
          message: messageHex,
          attestation: attestationHex,
          destinationChain,
          destinationAddress: input.destinationAddress,
          amountUsdc: input.amountUsdc,
        });
        return {
          txHash: submitted.txHash,
          simulated: false,
          liveOnChain: submitted.mode === 'live_onchain',
          mode: submitted.mode,
          mintedAt: nowFn().toISOString(),
        };
      }

      const nonceTag = input.cctpNonce?.trim() || input.conversionId;
      return {
        txHash: `attested_pending_arc_gas:${nonceTag}`,
        simulated: false,
        liveOnChain: false,
        mode: 'attested_pending_arc_gas',
        mintedAt: nowFn().toISOString(),
      };
    },

    async unwindToSource(input) {
      throw new Error(
        `LIVE_UNWIND_REQUIRES_MANUAL_BRIDGE: Live CCTP unwind for ${input.conversionId} requires an explicit signed reverse transfer back to ${input.returnAddress}.`
      );
    },
  };
}

export interface CreateConversionInput {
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

export interface CrossChainConversionOrchestratorConfig {
  readonly fxRouter: FxProviderRouter;
  readonly store?: ConversionStateStore;
  readonly bridgeAdapter?: CrossChainBridgeAdapter;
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

export function createCrossChainConversionOrchestrator(
  config: CrossChainConversionOrchestratorConfig
): CrossChainConversionOrchestrator {
  const store = config.store ?? createInMemoryConversionStore();
  const bridgeAdapter = config.bridgeAdapter ?? createSimulatedCctpBridgeAdapter();
  const defaultChainId: ArcChainId = config.defaultChainId ?? 5042002;
  const nowFn = config.now ?? (() => new Date());

  function resolveRegistry(chainId: ArcChainId): ArcFxChainRegistry {
    return config.registries?.[chainId] ?? getCanonicalArcRegistry(chainId, nowFn);
  }

  function transition(
    record: ConversionRecord,
    to: ConversionStatus,
    detail: string,
    patch: Partial<ConversionRecord> = {},
    txHash?: string
  ): ConversionRecord {
    assertTransitionAllowed(record.status, to, record.conversionId);
    const nowIso = nowFn().toISOString();
    const event: ConversionTransitionEvent = {
      from: record.status,
      to,
      at: nowIso,
      detail,
      txHash,
    };
    return {
      ...record,
      ...patch,
      status: to,
      syntheticAssetIssued: false,
      updatedAt: nowIso,
      history: [...record.history, event],
    };
  }

  function assertQuoteNotExpired(record: ConversionRecord): void {
    if (nowFn().getTime() > Date.parse(record.quote.expiresAt)) {
      throw new ConversionError(
        'CONVERSION_QUOTE_EXPIRED',
        `Quote ${record.quote.quoteId} expired at ${record.quote.expiresAt}.`,
        record.conversionId
      );
    }
  }

  async function recordRecoverableFailure(input: {
    readonly record: ConversionRecord;
    readonly code: ConversionErrorCode;
    readonly reason: string;
    readonly strandedLocation: ConversionStrandedLocation;
    readonly strandedAsset: string;
    readonly strandedAmount: string;
  }): Promise<ConversionError> {
    const failedAt = nowFn().toISOString();
    const next = transition(input.record, 'failed_recoverable', input.reason, {
      failure: {
        code: input.code,
        reason: input.reason,
        failedAt,
        strandedLocation: input.strandedLocation,
        strandedAsset: input.strandedAsset,
        strandedAmount: input.strandedAmount,
      },
    });
    await store.save(next);
    return new ConversionError(input.code, input.reason, input.record.conversionId);
  }

  async function advanceUntilCompleted(
    record: ConversionRecord,
    remainingSteps: number,
    authorizationRef?: string
  ): Promise<ConversionRecord> {
    if (record.status === 'completed' || remainingSteps <= 0) {
      return record;
    }
    const next = await advanceOneStep(record, authorizationRef);
    return advanceUntilCompleted(next, remainingSteps - 1, authorizationRef);
  }

  async function executeFxLeg(
    record: ConversionRecord,
    attemptSuffix: string
  ): Promise<{
    readonly tradeId: string;
    readonly txHash?: string;
    readonly receivedAmount: string;
  }> {
    const outcome = await config.fxRouter.execute({
      quoteId: record.quote.quoteId,
      idempotencyKey: `${record.idempotencyKey}:fx:${attemptSuffix}`,
      recipientAddress: record.arcWalletAddress,
      minReceiveAmount: record.quote.minReceiveAmount,
      expectedQuote: record.quote,
      provider: record.quote.providerId,
      walletMode: record.walletMode,
      institutionalPrincipalAuthorized: record.institutionalPrincipalAuthorized,
    });

    if (!outcome.ok) {
      const mappedCode: ConversionErrorCode =
        outcome.code === 'SLIPPAGE_EXCEEDED'
          ? 'CONVERSION_SLIPPAGE_EXCEEDED'
          : outcome.code === 'QUOTE_EXPIRED'
            ? 'CONVERSION_QUOTE_EXPIRED'
            : 'CONVERSION_PROVIDER_FAILED';
      const strandedLocation: ConversionStrandedLocation =
        record.direction === 'stellar_to_arc_fx' ? 'arc_usdc' : 'arc_source';
      const strandedAsset = record.direction === 'stellar_to_arc_fx' ? 'USDC' : record.fromAsset;
      const strandedAmount =
        record.direction === 'stellar_to_arc_fx' ? record.bridgeAmountUsdc : record.fromAmount;

      throw await recordRecoverableFailure({
        record,
        code: mappedCode,
        reason: outcome.message,
        strandedLocation,
        strandedAsset,
        strandedAmount,
      });
    }

    const receivedAmount = outcome.trade.receivedAmount ?? record.quote.toAmount;
    if (compareDecimalStrings(receivedAmount, record.quote.minReceiveAmount) < 0) {
      const strandedLocation: ConversionStrandedLocation =
        record.direction === 'stellar_to_arc_fx' ? 'arc_usdc' : 'arc_source';
      const strandedAsset = record.direction === 'stellar_to_arc_fx' ? 'USDC' : record.fromAsset;
      const strandedAmount =
        record.direction === 'stellar_to_arc_fx' ? record.bridgeAmountUsdc : record.fromAmount;

      throw await recordRecoverableFailure({
        record,
        code: 'CONVERSION_SLIPPAGE_EXCEEDED',
        reason: `FX output ${receivedAmount} ${record.toAsset} fell below minReceiveAmount ${record.quote.minReceiveAmount}.`,
        strandedLocation,
        strandedAsset,
        strandedAmount,
      });
    }

    return {
      tradeId: outcome.trade.tradeId,
      txHash: outcome.trade.settlementTxHash,
      receivedAmount,
    };
  }

  async function advanceOneStep(
    record: ConversionRecord,
    authorizationRef?: string
  ): Promise<ConversionRecord> {
    switch (record.status) {
      case 'quoted': {
        assertQuoteNotExpired(record);
        const ref = authorizationRef?.trim() || record.authorizationRef;
        if (!ref) {
          throw new ConversionError(
            'CONVERSION_INVALID_REQUEST',
            'authorizationRef is required to authorize a quoted conversion.',
            record.conversionId
          );
        }
        const next = transition(record, 'authorized', `Authorized by ${ref}.`, {
          authorizationRef: ref,
        });
        await store.save(next);
        return next;
      }

      case 'authorized': {
        if (nowFn().getTime() > Date.parse(record.quote.expiresAt)) {
          throw await recordRecoverableFailure({
            record,
            code: 'CONVERSION_QUOTE_EXPIRED',
            reason: `Quote ${record.quote.quoteId} expired at ${record.quote.expiresAt}.`,
            strandedLocation:
              record.direction === 'stellar_to_arc_fx' ? 'stellar_source' : 'arc_source',
            strandedAsset: record.fromAsset,
            strandedAmount: record.fromAmount,
          });
        }

        if (record.direction === 'stellar_to_arc_fx') {
          let burn: BridgeBurnResult;
          try {
            burn = await bridgeAdapter.submitBurn({
              conversionId: record.conversionId,
              direction: record.direction,
              chainId: record.chainId,
              amountUsdc: record.bridgeAmountUsdc,
              sourceAddress: record.stellarWalletAddress,
              destinationAddress: record.arcWalletAddress,
              cctpForwarderAddress: record.cctpForwarderAddress,
              idempotencyKey: `${record.idempotencyKey}:burn`,
              ...(record.sourceBurnTxHash ? { existingTxHash: record.sourceBurnTxHash } : {}),
            });
          } catch (err) {
            throw await recordRecoverableFailure({
              record,
              code: 'CONVERSION_BRIDGE_FAILED',
              reason: err instanceof Error ? err.message : String(err),
              strandedLocation: 'stellar_source',
              strandedAsset: 'USDC',
              strandedAmount: record.fromAmount,
            });
          }
          const next = transition(
            record,
            'source_leg_submitted',
            'Submitted native Stellar USDC CCTP burn to Arc.',
            { sourceTxHash: burn.txHash, sourceBurnTxHash: burn.txHash },
            burn.txHash
          );
          await store.save(next);
          return next;
        }

        const fxResult = await executeFxLeg(record, `r${record.recoveryAttempts}`);
        const withFx: ConversionRecord = {
          ...record,
          fxTradeId: fxResult.tradeId,
          fxTxHash: fxResult.txHash,
          actualReceivedAmount: fxResult.receivedAmount,
          bridgeAmountUsdc: fxResult.receivedAmount,
        };

        let burn: BridgeBurnResult;
        try {
          burn = await bridgeAdapter.submitBurn({
            conversionId: record.conversionId,
            direction: record.direction,
            chainId: record.chainId,
            amountUsdc: fxResult.receivedAmount,
            sourceAddress: record.arcWalletAddress,
            destinationAddress: record.stellarWalletAddress,
            cctpForwarderAddress: record.cctpForwarderAddress,
            idempotencyKey: `${record.idempotencyKey}:burn:r${record.recoveryAttempts}`,
            ...(record.sourceBurnTxHash ? { existingTxHash: record.sourceBurnTxHash } : {}),
          });
        } catch (err) {
          throw await recordRecoverableFailure({
            record: withFx,
            code: 'CONVERSION_BRIDGE_FAILED',
            reason: err instanceof Error ? err.message : String(err),
            strandedLocation: 'arc_usdc',
            strandedAsset: 'USDC',
            strandedAmount: fxResult.receivedAmount,
          });
        }

        const next = transition(
          withFx,
          'source_leg_submitted',
          'Settled Arc FX into USDC and submitted Arc CCTP burn to Stellar CctpForwarder.',
          { sourceTxHash: burn.txHash, sourceBurnTxHash: burn.txHash },
          burn.txHash
        );
        await store.save(next);
        return next;
      }

      case 'source_leg_submitted': {
        if (!record.sourceTxHash) {
          throw new ConversionError(
            'CONVERSION_INVALID_TRANSITION',
            'Missing sourceTxHash for attestation polling.',
            record.conversionId
          );
        }
        let attestation: BridgeAttestationResult;
        try {
          attestation = await bridgeAdapter.fetchAttestation({
            conversionId: record.conversionId,
            direction: record.direction,
            chainId: record.chainId,
            sourceTxHash: record.sourceTxHash,
          });
        } catch (err) {
          throw await recordRecoverableFailure({
            record,
            code: 'CONVERSION_BRIDGE_FAILED',
            reason: err instanceof Error ? err.message : String(err),
            strandedLocation: 'bridge_in_flight',
            strandedAsset: 'USDC',
            strandedAmount: record.bridgeAmountUsdc,
          });
        }
        const next = transition(
          record,
          'bridge_attested',
          'Received Circle Iris v2 CCTP attestation.',
          {
            attestationHash: attestation.attestationHash,
            cctpNonce: attestation.cctpNonce,
            ...(attestation.messageHex ? { cctpMessageHex: attestation.messageHex } : {}),
            ...(attestation.attestationHex
              ? { cctpAttestationHex: attestation.attestationHex }
              : {}),
          },
          attestation.attestationHash
        );
        await store.save(next);
        return next;
      }

      case 'bridge_attested': {
        if (!record.attestationHash) {
          throw new ConversionError(
            'CONVERSION_INVALID_TRANSITION',
            'Missing attestationHash for destination mint.',
            record.conversionId
          );
        }
        const destinationAddress =
          record.direction === 'stellar_to_arc_fx'
            ? record.arcWalletAddress
            : record.stellarWalletAddress;
        const messageHex = parseHexBytes(record.cctpMessageHex);
        const attestationHex = parseHexBytes(record.cctpAttestationHex);
        let mint: BridgeMintResult;
        try {
          mint = await bridgeAdapter.mintDestination({
            conversionId: record.conversionId,
            direction: record.direction,
            chainId: record.chainId,
            attestationHash: record.attestationHash,
            ...(messageHex ? { messageHex } : {}),
            ...(attestationHex ? { attestationHex } : {}),
            ...(record.cctpNonce ? { cctpNonce: record.cctpNonce } : {}),
            destinationAddress,
            cctpForwarderAddress: record.cctpForwarderAddress,
            amountUsdc: record.bridgeAmountUsdc,
          });
        } catch (err) {
          throw await recordRecoverableFailure({
            record,
            code: 'CONVERSION_BRIDGE_FAILED',
            reason: err instanceof Error ? err.message : String(err),
            strandedLocation: 'bridge_in_flight',
            strandedAsset: 'USDC',
            strandedAmount: record.bridgeAmountUsdc,
          });
        }
        const destinationMintMode = mint.mode ?? (mint.simulated ? 'simulated' : 'live_onchain');
        const mintDetail =
          destinationMintMode === 'attested_pending_arc_gas'
            ? 'CCTP attestation ready; destination Arc receiveMessage awaits Arc gas sponsorship.'
            : record.direction === 'stellar_to_arc_fx'
              ? 'Minted native USDC into customer Arc wallet.'
              : 'Minted native USDC into customer Stellar wallet via CctpForwarder.';
        const next = transition(
          record,
          'destination_minted',
          mintDetail,
          { destinationMintTxHash: mint.txHash, destinationMintMode },
          mint.txHash
        );
        await store.save(next);
        return next;
      }

      case 'destination_minted': {
        if (record.direction === 'stellar_to_arc_fx') {
          if (nowFn().getTime() > Date.parse(record.quote.expiresAt)) {
            throw await recordRecoverableFailure({
              record,
              code: 'CONVERSION_QUOTE_EXPIRED',
              reason: `Quote ${record.quote.quoteId} expired before Arc FX settlement.`,
              strandedLocation: 'arc_usdc',
              strandedAsset: 'USDC',
              strandedAmount: record.bridgeAmountUsdc,
            });
          }
          const fxResult = await executeFxLeg(record, `r${record.recoveryAttempts}`);
          const next = transition(
            record,
            'fx_settled',
            `Settled Arc FX swap into ${fxResult.receivedAmount} ${record.toAsset}.`,
            {
              fxTradeId: fxResult.tradeId,
              fxTxHash: fxResult.txHash,
              actualReceivedAmount: fxResult.receivedAmount,
            },
            fxResult.txHash
          );
          await store.save(next);
          return next;
        }

        const next = transition(
          record,
          'fx_settled',
          `Confirmed Arc FX trade ${record.fxTradeId ?? 'settled'} reconciled with Stellar USDC delivery.`,
          {},
          record.fxTxHash
        );
        await store.save(next);
        return next;
      }

      case 'fx_settled': {
        const nowIso = nowFn().toISOString();
        const next = transition(
          record,
          'completed',
          record.direction === 'stellar_to_arc_fx'
            ? `Customer holds native ${record.toAsset} in Arc wallet ${record.arcWalletAddress}.`
            : `Customer received native USDC in Stellar wallet ${record.stellarWalletAddress}.`,
          { completedAt: nowIso }
        );
        await store.save(next);
        return next;
      }

      case 'completed':
        return record;

      case 'failed_recoverable':
        throw new ConversionError(
          'CONVERSION_INVALID_TRANSITION',
          'Conversion is in failed_recoverable state; call recoverConversion with retry_fx or unwind_to_source.',
          record.conversionId
        );

      case 'unwound_to_source':
        throw new ConversionError(
          'CONVERSION_INVALID_TRANSITION',
          'Conversion has already been unwound_to_source.',
          record.conversionId
        );
    }
  }

  return {
    store,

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

      if (!STELLAR_STRKEY_RE.test(stellarWalletAddress)) {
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
      if (existing) {
        const sameRequest =
          existing.direction === input.direction &&
          existing.chainId === chainId &&
          existing.fromAsset === fromAsset &&
          existing.toAsset === toAsset &&
          existing.fromAmount === input.fromAmount &&
          existing.stellarWalletAddress === stellarWalletAddress &&
          existing.arcWalletAddress.toLowerCase() === arcValidation.address.toLowerCase();
        if (!sameRequest) {
          throw new ConversionError(
            'CONVERSION_IDEMPOTENCY_CONFLICT',
            `idempotencyKey "${idempotencyKey}" already exists with different conversion parameters.`,
            existing.conversionId
          );
        }
        return { conversion: existing, idempotentReplay: true };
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
      const quoteOutcome = await config.fxRouter.quote({
        fromAsset,
        toAsset,
        fromAmount: input.fromAmount,
        chainId,
        provider: providerPreference,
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
              : 'CONVERSION_PROVIDER_FAILED';
        throw new ConversionError(code, quoteOutcome.message);
      }

      const nowIso = nowFn().toISOString();
      const conversionId = `conv_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const sourceBurnTxHash = input.sourceBurnTxHash?.trim() || undefined;
      const baseRecord: ConversionRecord = {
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

      await store.save(finalRecord);
      return { conversion: finalRecord, idempotentReplay: false };
    },

    async getConversion(conversionId) {
      return store.get(conversionId);
    },

    async listConversions() {
      return store.list();
    },

    async authorizeConversion(input) {
      const record = await store.get(input.conversionId);
      if (!record) {
        throw new ConversionError(
          'CONVERSION_NOT_FOUND',
          `Conversion "${input.conversionId}" not found.`,
          input.conversionId
        );
      }
      if (record.status === 'authorized') {
        return record;
      }
      if (record.status !== 'quoted') {
        throw new ConversionError(
          'CONVERSION_INVALID_TRANSITION',
          `Cannot authorize conversion in "${record.status}" state.`,
          record.conversionId
        );
      }
      return advanceOneStep(record, input.authorizationRef);
    },

    async advanceConversion(input) {
      const initial = await store.get(input.conversionId);
      if (!initial) {
        throw new ConversionError(
          'CONVERSION_NOT_FOUND',
          `Conversion "${input.conversionId}" not found.`,
          input.conversionId
        );
      }
      if (initial.status === 'completed') {
        return initial;
      }
      if (!input.runToCompletion) {
        return advanceOneStep(initial, input.authorizationRef);
      }
      return advanceUntilCompleted(initial, 8, input.authorizationRef);
    },

    async recoverConversion(input) {
      const record = await store.get(input.conversionId);
      if (!record) {
        throw new ConversionError(
          'CONVERSION_NOT_FOUND',
          `Conversion "${input.conversionId}" not found.`,
          input.conversionId
        );
      }

      if (input.action === 'unwind_to_source' && record.status === 'unwound_to_source') {
        return record;
      }
      if (input.action === 'retry_fx' && record.status === 'completed') {
        return record;
      }
      if (record.status !== 'failed_recoverable' || !record.failure) {
        throw new ConversionError(
          'CONVERSION_NOT_RECOVERABLE',
          `Conversion "${record.conversionId}" in state "${record.status}" cannot run "${input.action}".`,
          record.conversionId
        );
      }

      if (input.action === 'unwind_to_source') {
        const returnAddress =
          record.direction === 'stellar_to_arc_fx'
            ? record.stellarWalletAddress
            : record.arcWalletAddress;
        const unwind = await bridgeAdapter.unwindToSource({
          conversionId: record.conversionId,
          direction: record.direction,
          chainId: record.chainId,
          strandedLocation: record.failure.strandedLocation,
          strandedAsset: record.failure.strandedAsset,
          strandedAmount: record.failure.strandedAmount,
          returnAddress,
          cctpForwarderAddress: record.cctpForwarderAddress,
        });
        const unwoundAt = nowFn().toISOString();
        const unwound = transition(
          record,
          'unwound_to_source',
          `Returned ${record.failure.strandedAmount} ${record.failure.strandedAsset} to source wallet ${returnAddress}.`,
          {
            unwindTxHash: unwind.txHash,
            unwoundAt,
            recoveryAttempts: record.recoveryAttempts + 1,
          },
          unwind.txHash
        );
        await store.save(unwound);
        return unwound;
      }

      const nextAttempt = record.recoveryAttempts + 1;
      const needsFreshQuote =
        nowFn().getTime() > Date.parse(record.quote.expiresAt) ||
        record.failure.code === 'CONVERSION_SLIPPAGE_EXCEEDED' ||
        record.failure.code === 'CONVERSION_PROVIDER_FAILED' ||
        input.maxSlippageBps !== undefined ||
        input.provider !== undefined;

      let activeQuote = record.quote;
      if (needsFreshQuote) {
        const requote = await config.fxRouter.quote({
          fromAsset: record.fromAsset,
          toAsset: record.toAsset,
          fromAmount: record.fromAmount,
          chainId: record.chainId,
          provider: input.provider ?? record.providerPreference,
          maxSlippageBps: input.maxSlippageBps ?? record.quote.maxSlippageBps,
          walletMode: record.walletMode,
          institutionalPrincipalAuthorized: record.institutionalPrincipalAuthorized,
        });
        if (!requote.ok) {
          throw new ConversionError(
            'CONVERSION_PROVIDER_FAILED',
            `Recovery requote failed: ${requote.message}`,
            record.conversionId
          );
        }
        activeQuote = requote.quote;
      }

      const recoveryBase: ConversionRecord = {
        ...record,
        quote: activeQuote,
        recoveryAttempts: nextAttempt,
      };

      if (record.failure.strandedLocation === 'bridge_in_flight' && record.sourceTxHash) {
        let current = recoveryBase;
        const existingAttestation = current.attestationHash;
        if (!existingAttestation) {
          const attestation = await bridgeAdapter.fetchAttestation({
            conversionId: current.conversionId,
            direction: current.direction,
            chainId: current.chainId,
            sourceTxHash: record.sourceTxHash,
          });
          current = transition(
            current,
            'bridge_attested',
            `Recovered Circle Iris v2 attestation on attempt ${nextAttempt}.`,
            {
              attestationHash: attestation.attestationHash,
              cctpNonce: attestation.cctpNonce,
              ...(attestation.messageHex ? { cctpMessageHex: attestation.messageHex } : {}),
              ...(attestation.attestationHex
                ? { cctpAttestationHex: attestation.attestationHex }
                : {}),
              failure: undefined,
            },
            attestation.attestationHash
          );
          await store.save(current);
        } else if (!current.destinationMintTxHash) {
          const destinationAddress =
            current.direction === 'stellar_to_arc_fx'
              ? current.arcWalletAddress
              : current.stellarWalletAddress;
          const messageHex = parseHexBytes(current.cctpMessageHex);
          const attestationHex = parseHexBytes(current.cctpAttestationHex);
          const mint = await bridgeAdapter.mintDestination({
            conversionId: current.conversionId,
            direction: current.direction,
            chainId: current.chainId,
            attestationHash: existingAttestation,
            ...(messageHex ? { messageHex } : {}),
            ...(attestationHex ? { attestationHex } : {}),
            ...(current.cctpNonce ? { cctpNonce: current.cctpNonce } : {}),
            destinationAddress,
            cctpForwarderAddress: current.cctpForwarderAddress,
            amountUsdc: current.bridgeAmountUsdc,
          });
          const destinationMintMode = mint.mode ?? (mint.simulated ? 'simulated' : 'live_onchain');
          current = transition(
            current,
            'destination_minted',
            `Recovered destination USDC mint on attempt ${nextAttempt}.`,
            { destinationMintTxHash: mint.txHash, destinationMintMode, failure: undefined },
            mint.txHash
          );
          await store.save(current);
        }

        return advanceUntilCompleted(current, 6);
      }

      if (
        record.direction === 'stellar_to_arc_fx' &&
        record.failure.strandedLocation === 'arc_usdc'
      ) {
        const fxResult = await executeFxLeg(recoveryBase, `r${nextAttempt}`);
        const settled = transition(
          recoveryBase,
          'fx_settled',
          `Recovered Arc FX swap on attempt ${nextAttempt} into ${fxResult.receivedAmount} ${record.toAsset}.`,
          {
            fxTradeId: fxResult.tradeId,
            fxTxHash: fxResult.txHash,
            actualReceivedAmount: fxResult.receivedAmount,
            failure: undefined,
          },
          fxResult.txHash
        );
        await store.save(settled);
        return advanceOneStep(settled);
      }

      if (
        record.direction === 'arc_fx_to_stellar' &&
        record.failure.strandedLocation === 'arc_usdc'
      ) {
        const burn = await bridgeAdapter.submitBurn({
          conversionId: record.conversionId,
          direction: record.direction,
          chainId: record.chainId,
          amountUsdc: record.failure.strandedAmount,
          sourceAddress: record.arcWalletAddress,
          destinationAddress: record.stellarWalletAddress,
          cctpForwarderAddress: record.cctpForwarderAddress,
          idempotencyKey: `${record.idempotencyKey}:burn:r${nextAttempt}`,
        });
        const current = transition(
          recoveryBase,
          'source_leg_submitted',
          `Recovered Arc CCTP burn to Stellar CctpForwarder on attempt ${nextAttempt}.`,
          { sourceTxHash: burn.txHash, failure: undefined },
          burn.txHash
        );
        await store.save(current);
        return advanceUntilCompleted(current, 6);
      }

      if (record.direction === 'arc_fx_to_stellar') {
        const fxResult = await executeFxLeg(recoveryBase, `r${nextAttempt}`);
        const withFx: ConversionRecord = {
          ...recoveryBase,
          fxTradeId: fxResult.tradeId,
          fxTxHash: fxResult.txHash,
          actualReceivedAmount: fxResult.receivedAmount,
          bridgeAmountUsdc: fxResult.receivedAmount,
        };
        const burn = await bridgeAdapter.submitBurn({
          conversionId: record.conversionId,
          direction: record.direction,
          chainId: record.chainId,
          amountUsdc: fxResult.receivedAmount,
          sourceAddress: record.arcWalletAddress,
          destinationAddress: record.stellarWalletAddress,
          cctpForwarderAddress: record.cctpForwarderAddress,
          idempotencyKey: `${record.idempotencyKey}:burn:r${nextAttempt}`,
        });
        const current = transition(
          withFx,
          'source_leg_submitted',
          `Recovered Arc FX and submitted Arc CCTP burn on attempt ${nextAttempt}.`,
          { sourceTxHash: burn.txHash, failure: undefined },
          burn.txHash
        );
        await store.save(current);
        return advanceUntilCompleted(current, 6);
      }

      const burn = await bridgeAdapter.submitBurn({
        conversionId: record.conversionId,
        direction: record.direction,
        chainId: record.chainId,
        amountUsdc: record.bridgeAmountUsdc,
        sourceAddress: record.stellarWalletAddress,
        destinationAddress: record.arcWalletAddress,
        cctpForwarderAddress: record.cctpForwarderAddress,
        idempotencyKey: `${record.idempotencyKey}:burn:r${nextAttempt}`,
        ...(record.sourceBurnTxHash ? { existingTxHash: record.sourceBurnTxHash } : {}),
      });
      const current = transition(
        recoveryBase,
        'source_leg_submitted',
        `Recovered Stellar CCTP burn on attempt ${nextAttempt}.`,
        { sourceTxHash: burn.txHash, sourceBurnTxHash: burn.txHash, failure: undefined },
        burn.txHash
      );
      await store.save(current);
      return advanceUntilCompleted(current, 6);
    },
  };
}

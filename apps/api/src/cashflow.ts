import type {
  CustomerWalletRecord,
  HarnessStore,
  InboundDepositNetwork,
  MerchantChargeRecord,
  WalletCashflowCategory,
  WalletCashflowDirection,
  WalletCashflowEventRecord,
  WalletCashflowFxSource,
  WalletCashflowKind,
  WalletInclusion,
  WalletCashflowProvenance,
} from '@stellar-whatsapp/db';
import type { HarnessScope } from '@stellar-whatsapp/harness';
import {
  classifyWalletCashflowEvent,
  type LiveCustomerWalletBalances,
  type LiveFxRateLookup,
  readWalletInsights,
  type WalletInsightsFocus,
  type WalletInsightsSnapshot,
  type WalletInsightsUiSpec,
} from '@stellar-whatsapp/intelligence';
import { EVM_PINNED_CONTRACTS } from '@stellar-whatsapp/wallet-evm';
import {
  ALLOWED_SAC_ASSETS,
  STELLAR_EXCHANGE_ROUTERS,
  STELLAR_PINNED_CONTRACTS,
  STELLAR_YIELD_VAULTS,
  stellarRecipientAccount,
  type StellarNetwork,
  type StellarWalletAdapter,
} from '@stellar-whatsapp/wallet-stellar';
import { resolveLiveCustomerBalances } from './balances';
import {
  activeWebhookTransfers,
  centsToAmountMinor,
  type ConfirmedWalletTransfer,
  depositsForTransfers,
  type ParsedExternalDeposit,
  matchInternalFxTransfer,
  minorToDisplayCents,
  parseWalletTransferWebhook,
  resolveDepositAssetMeta,
  type WalletTransferRemoval,
} from './deposits';
export {
  type ConfirmedWalletTransfer,
  toCashflowNetwork,
  type WalletTransferRemoval,
} from './deposits';
import {
  ARC_MAINNET_FX_ESCROW,
  ARC_PERMIT2_ADDRESS,
  ARC_TESTNET_FX_ESCROW,
} from './fx/stablefx/registry';

const USD_FX_RATE_MICROS = 1_000_000;
const POSITIVE_DIGITS_RE = /^\d+$/;

const PINNED_CCTP_BRIDGE_CONTRACTS: ReadonlySet<string> = new Set([
  STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter.toUpperCase(),
  STELLAR_PINNED_CONTRACTS.testnet.messageTransmitter.toUpperCase(),
  STELLAR_PINNED_CONTRACTS.testnet.cctpForwarder.toUpperCase(),
  STELLAR_PINNED_CONTRACTS.mainnet.tokenMessengerMinter.toUpperCase(),
  STELLAR_PINNED_CONTRACTS.mainnet.messageTransmitter.toUpperCase(),
  STELLAR_PINNED_CONTRACTS.mainnet.cctpForwarder.toUpperCase(),
  EVM_PINNED_CONTRACTS.cctpV2.evmTestnet.tokenMessengerV2.toLowerCase(),
  EVM_PINNED_CONTRACTS.cctpV2.evmTestnet.messageTransmitterV2.toLowerCase(),
  EVM_PINNED_CONTRACTS.cctpV2.evmMainnet.tokenMessengerV2.toLowerCase(),
  EVM_PINNED_CONTRACTS.cctpV2.evmMainnet.messageTransmitterV2.toLowerCase(),
  'CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6',
  'CA3GUWLOS3QKN6WNRAELSUDSKLDTVTWEDJ3KLGAJG3SIWGA5L3KZYWGJ',
  'CD6VSKXB4HY2DWU7EP2PUIYTBJBJ36LDJXEZN4NSXFYF5YP37DDFX6NF',
  'CBDBMIOFHGWUFRYH3D3STI2DHBOWGDDBCRKQEUB4RGQEBVG74SEED6C6',
  'CB2JYOOZPHO43R57TC5PXV22QICKIDC5NKRF62BZG2J6JYFUIQPIAYY3',
  'CC7LAC4S7KAPIM26WKWFSOXWLNLSG7EXTC2EVY2H2UPKSTX3Z2A7M5YP',
  '0xb5fb4be02232b1bba4dc8f81dc24c26980de9e3c',
]);

const PINNED_FX_SWAP_CONTRACTS: ReadonlySet<string> = new Set([
  ...Object.values(STELLAR_EXCHANGE_ROUTERS),
  STELLAR_PINNED_CONTRACTS.mainnet.soroswapRouter.toUpperCase(),
  STELLAR_PINNED_CONTRACTS.mainnet.soroswapAggregator.toUpperCase(),
  ARC_TESTNET_FX_ESCROW.toLowerCase(),
  ARC_MAINNET_FX_ESCROW.toLowerCase(),
  ARC_PERMIT2_ADDRESS.toLowerCase(),
]);

export interface MerchantTxHint {
  readonly categoryHint: WalletCashflowCategory;
  readonly counterpartyLabel: string | null;
  readonly referenceId: string;
  readonly network: StellarNetwork;
  readonly asset: string;
  readonly amountMinor: string;
  readonly sender: string;
  readonly recipient: string;
  readonly refund: boolean;
}

export interface ClassificationRegistries {
  readonly ownAddresses: ReadonlySet<string>;
  readonly pinnedSavingsVaults: ReadonlySet<string>;
  readonly cctpBridgeContracts: ReadonlySet<string>;
  readonly fxSwapContracts: ReadonlySet<string>;
  readonly treasuryRebalanceTxHashes: ReadonlySet<string>;
  readonly unclaimedLinkEscrowTxHashes: ReadonlySet<string>;
  readonly merchantTxHintsByHash: ReadonlyMap<string, MerchantTxHint>;
}

export interface IngestOnchainTransferEventInput {
  readonly store: HarnessStore;
  readonly wallet: CustomerWalletRecord;
  readonly network: InboundDepositNetwork;
  readonly asset: string;
  readonly currency?: string;
  readonly amountMinor: string;
  readonly amountDisplayCents: number;
  readonly txHash: string;
  readonly logIndex: number;
  readonly blockOrLedger?: number | null;
  readonly blockHash?: string | null;
  readonly senderAddress: string | null;
  readonly recipientAddress: string | null;
  readonly provenance: WalletCashflowProvenance;
  readonly occurredAtMs: number;
  readonly counterpartyLabel?: string | null;
  readonly referenceId?: string | null;
  readonly isRefund?: boolean;
  readonly isCctpBridge?: boolean;
  readonly isFxSwap?: boolean;
  readonly categoryHint?: WalletCashflowCategory;
  readonly registries?: ClassificationRegistries;
  readonly now?: () => Date;
}

export type IngestOnchainTransferEventResult =
  | {
      readonly action: 'ignored';
      readonly reason: 'unrelated_wallet' | 'pending_claim_escrow';
    }
  | {
      readonly action: 'recorded';
      readonly record: WalletCashflowEventRecord;
      readonly created: boolean;
    };

export interface CashflowWebhookBatchSummary {
  readonly recorded: number;
  readonly updated: number;
  readonly ignored: number;
  readonly tombstoned: number;
}

export interface ProcessCashflowWebhookBatchInput {
  readonly payload: unknown;
  readonly store: HarnessStore;
  readonly defaultNetwork?: InboundDepositNetwork;
  readonly acceptsNetwork?: (network: InboundDepositNetwork) => boolean;
  readonly now?: () => Date;
  /** The name of an account that is not a customer's, for history. */
  readonly nameOf?: (address: string) => string | null;
  readonly onDeposits?: (events: readonly ParsedExternalDeposit[]) => Promise<void>;
  readonly onTransfer?: (event: ConfirmedWalletTransfer) => void | Promise<void>;
  readonly onRemoval?: (event: WalletTransferRemoval) => void | Promise<void>;
  readonly onSurvivingReceipt?: (
    event: Required<Pick<WalletInclusion, 'network' | 'txHash' | 'blockHash'>> & {
      blockOrLedger: number;
    }
  ) => Promise<void>;
}

export interface RecordProtocolCashflowEventInput {
  readonly store: HarnessStore;
  readonly customerId: string;
  readonly workspaceId: string;
  readonly network: InboundDepositNetwork;
  readonly txHash: string;
  readonly logIndex?: number;
  readonly blockHash?: string | null;
  readonly direction: WalletCashflowDirection;
  readonly kind: WalletCashflowKind;
  readonly category: WalletCashflowCategory;
  readonly provenance: WalletCashflowProvenance;
  readonly asset: string;
  readonly currency?: string;
  readonly amountMinor?: string;
  readonly amountDisplayCents: number;
  readonly amountUsdCents?: number | null;
  readonly fxRateMicros?: number | null;
  readonly fxSource?: WalletCashflowFxSource;
  readonly counterpartyAddress?: string | null;
  readonly counterpartyLabel?: string | null;
  readonly referenceId?: string | null;
  readonly blockOrLedger?: number | null;
  readonly occurredAtMs: number;
  readonly nowIso?: string;
}

export interface ReadCustomerWalletInsightsInput {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly customerId?: string;
  readonly scope: HarnessScope;
  readonly tzOffsetMinutes?: number;
  readonly focus?: WalletInsightsFocus;
  readonly locale?: string;
  readonly strictUsd?: boolean;
  readonly stellarNetwork?: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly savingsVaults?: string;
  readonly horizonUrl?: string;
  readonly arcRpcUrl?: string;
  readonly goldskyEdgeApiKey?: string;
  readonly liveRpc?: boolean;
  readonly stellarAdapter?: StellarWalletAdapter;
  readonly fetchImpl?: typeof fetch;
  readonly resolveBalances?: () => Promise<LiveCustomerWalletBalances>;
  readonly fetchLiveFxRate?: LiveFxRateLookup;
  readonly now?: () => Date;
}

export interface ReadCustomerWalletInsightsResult {
  readonly locale: string;
  readonly ok: true;
  readonly walletLinked: boolean;
  readonly focus: WalletInsightsFocus;
  readonly balanceStatus: WalletInsightsSnapshot['balanceContext']['status'];
  readonly insights: WalletInsightsSnapshot;
  readonly uiSpec: WalletInsightsUiSpec;
  readonly whatsappCard: string;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeAddress(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('0x') || trimmed.startsWith('0X')) {
    return trimmed.toLowerCase();
  }
  return trimmed.toUpperCase();
}

function resolveUsdNormalization(input: {
  readonly asset: string;
  readonly currency: string;
  readonly amountDisplayCents: number;
  readonly amountUsdCents?: number | null;
  readonly fxRateMicros?: number | null;
  readonly fxSource?: WalletCashflowFxSource;
}): {
  readonly amountUsdCents: number | null;
  readonly fxRateMicros: number | null;
  readonly fxSource: WalletCashflowFxSource;
} {
  const asset = input.asset.trim().toUpperCase();
  const currency = input.currency.trim().toUpperCase();
  if (currency === 'USD' && (asset === 'USDC' || asset === 'USD')) {
    return {
      amountUsdCents: Math.max(0, Math.round(input.amountDisplayCents)),
      fxRateMicros: USD_FX_RATE_MICROS,
      fxSource: 'identity_usd',
    };
  }
  if (
    typeof input.amountUsdCents === 'number' &&
    Number.isSafeInteger(input.amountUsdCents) &&
    input.amountUsdCents >= 0 &&
    input.fxSource &&
    input.fxSource !== 'unquoted' &&
    input.fxSource !== 'identity_usd'
  ) {
    return {
      amountUsdCents: input.amountUsdCents,
      fxRateMicros:
        typeof input.fxRateMicros === 'number' &&
        Number.isSafeInteger(input.fxRateMicros) &&
        input.fxRateMicros > 0
          ? input.fxRateMicros
          : null,
      fxSource: input.fxSource,
    };
  }
  return {
    amountUsdCents: null,
    fxRateMicros: null,
    fxSource: 'unquoted',
  };
}

function merchantTransfer(charge: MerchantChargeRecord) {
  const network = charge.metadata['network'];
  const destination = asNonEmptyString(charge.metadata['destination']);
  const payer = asNonEmptyString(charge.payerAddress);
  const currency = charge.currency.trim().toUpperCase();
  const asset = currency === 'EUR' ? 'EURC' : currency === 'USD' ? 'USDC' : null;
  const cents = charge.paidAmountCents ?? charge.amountCents;
  if (
    (network !== 'stellar-mainnet' && network !== 'stellar-testnet') ||
    !asset ||
    !destination ||
    !payer ||
    destination === payer ||
    !cents ||
    !Number.isSafeInteger(cents) ||
    cents < 0
  ) {
    return null;
  }
  const token = ALLOWED_SAC_ASSETS[network][asset];
  if (
    (charge.metadata['assetCode'] && charge.metadata['assetCode'] !== asset) ||
    (charge.metadata['assetIssuer'] && charge.metadata['assetIssuer'] !== token.issuer)
  )
    return null;
  return {
    network,
    destination,
    payer,
    currency,
    asset,
    cents,
    amountMinor: centsToAmountMinor(cents, token.decimals),
  } as const;
}

export async function buildClassificationRegistries(
  store: HarnessStore,
  wallet: CustomerWalletRecord
): Promise<ClassificationRegistries> {
  const ownAddresses = new Set<string>();
  const stellarNorm = normalizeAddress(wallet.stellarAddress);
  const arcNorm = normalizeAddress(wallet.arcAddress);
  if (stellarNorm) ownAddresses.add(stellarNorm);
  if (arcNorm) ownAddresses.add(arcNorm);

  const [claimableLinks, merchantCharges, treasuryTransfers] = await Promise.all([
    store.listClaimablePaymentLinks(wallet.customerId, 200).catch(() => []),
    store.listMerchantCharges(wallet.workspaceId).catch(() => []),
    store.listTreasuryTransfers(wallet.workspaceId, { limit: 200 }).catch(() => []),
  ]);

  const treasuryRebalanceTxHashes = new Set<string>();
  for (const transfer of treasuryTransfers) {
    if (!transfer.isOwnTreasuryRebalance) continue;
    const src = asNonEmptyString(transfer.sourceTxHash)?.toLowerCase();
    const dst = asNonEmptyString(transfer.destinationTxHash)?.toLowerCase();
    if (src) treasuryRebalanceTxHashes.add(src);
    if (dst) treasuryRebalanceTxHashes.add(dst);
  }

  const network = wallet.stellarNetwork;
  const pinnedSavingsVaults = new Set(
    network === 'stellar-mainnet' || network === 'stellar-testnet'
      ? STELLAR_YIELD_VAULTS[network].map((vault) => vault.contractId)
      : []
  );

  const unclaimedLinkEscrowTxHashes = new Set<string>();
  for (const link of claimableLinks) {
    if (link.kind === 'payment_request') continue;
    const fundingTx = asNonEmptyString(link.txHash)?.toLowerCase();
    if (!fundingTx) continue;
    const claimTx = asNonEmptyString(link.claimTxHash)?.toLowerCase();
    if (link.status !== 'claimed' || (claimTx !== null && claimTx !== fundingTx)) {
      unclaimedLinkEscrowTxHashes.add(fundingTx);
    }
  }

  const merchantTxHintsByHash = new Map<string, MerchantTxHint>();
  for (const charge of merchantCharges) {
    const transfer = merchantTransfer(charge);
    if (!transfer || transfer.network !== wallet.stellarNetwork) continue;
    const { network, payer, destination, amountMinor, asset } = transfer;
    const merchant =
      charge.merchantCustomerId === wallet.customerId && destination === wallet.stellarAddress;
    if (
      !merchant &&
      (payer !== wallet.stellarAddress ||
        (charge.payerCustomerId && charge.payerCustomerId !== wallet.customerId))
    )
      continue;
    const sale = asNonEmptyString(charge.txHash)?.toLowerCase();
    const refund = asNonEmptyString(charge.refundTxHash)?.toLowerCase();
    const hint = {
      categoryHint: 'merchant_pos',
      counterpartyLabel: charge.concept,
      referenceId: charge.id,
      network,
      asset,
      amountMinor,
    } as const;
    if (sale)
      merchantTxHintsByHash.set(sale, {
        ...hint,
        sender: payer,
        recipient: destination,
        refund: false,
      });
    if (charge.status === 'refunded' && refund) {
      merchantTxHintsByHash.set(refund, {
        ...hint,
        sender: destination,
        recipient: payer,
        refund: true,
      });
    }
  }

  return {
    ownAddresses,
    pinnedSavingsVaults,
    cctpBridgeContracts: PINNED_CCTP_BRIDGE_CONTRACTS,
    fxSwapContracts: PINNED_FX_SWAP_CONTRACTS,
    treasuryRebalanceTxHashes,
    unclaimedLinkEscrowTxHashes,
    merchantTxHintsByHash,
  };
}

export async function ingestOnchainTransferEvent(
  input: IngestOnchainTransferEventInput
): Promise<IngestOnchainTransferEventResult> {
  const network = input.network.startsWith('arc-')
    ? input.wallet.arcNetwork
    : input.wallet.stellarNetwork;
  if (network !== input.network) return { action: 'ignored', reason: 'unrelated_wallet' };
  const registries =
    input.registries ?? (await buildClassificationRegistries(input.store, input.wallet));
  const txHashLower = input.txHash.trim().toLowerCase();
  const senderNorm = normalizeAddress(input.senderAddress);
  const recipientAddress =
    input.recipientAddress?.startsWith('M') &&
    stellarRecipientAccount(input.recipientAddress) === input.wallet.stellarAddress
      ? input.wallet.stellarAddress
      : input.recipientAddress;
  const recipientNorm = normalizeAddress(recipientAddress);
  const senderIsOwn = senderNorm !== null && registries.ownAddresses.has(senderNorm);
  const recipientIsOwn = recipientNorm !== null && registries.ownAddresses.has(recipientNorm);
  const counterpartyNorm =
    senderIsOwn && !recipientIsOwn
      ? recipientNorm
      : recipientIsOwn && !senderIsOwn
        ? senderNorm
        : null;

  const fxTransfer = await matchInternalFxTransfer(input);
  const isCctpBridge =
    input.isCctpBridge === true ||
    (counterpartyNorm !== null && registries.cctpBridgeContracts.has(counterpartyNorm)) ||
    registries.treasuryRebalanceTxHashes.has(txHashLower) ||
    fxTransfer === 'bridge';

  const isFxSwap =
    input.isFxSwap === true ||
    fxTransfer === 'swap' ||
    (counterpartyNorm !== null && registries.fxSwapContracts.has(counterpartyNorm));

  const matchedUnclaimedLinkEscrowTx = registries.unclaimedLinkEscrowTxHashes.has(txHashLower);
  const candidate = registries.merchantTxHintsByHash.get(txHashLower);
  const merchantHint =
    candidate &&
    candidate.network === input.network &&
    candidate.asset === input.asset &&
    candidate.amountMinor === input.amountMinor &&
    candidate.sender === senderNorm &&
    candidate.recipient === recipientNorm
      ? candidate
      : null;

  const classification = classifyWalletCashflowEvent({
    ownAddresses: registries.ownAddresses,
    senderAddress: input.senderAddress,
    recipientAddress,
    provenance: input.provenance,
    asset: input.asset,
    pinnedSavingsVaults:
      input.asset.toUpperCase() === 'USDC' ? registries.pinnedSavingsVaults : undefined,
    isRefund: input.isRefund,
    matchedMerchantRefundForPayer: merchantHint?.refund && recipientIsOwn,
    matchedUnclaimedLinkEscrowTx,
    isCctpBridge,
    isFxSwap,
    categoryHint: input.categoryHint ?? merchantHint?.categoryHint,
  });

  if (classification.action === 'ignore') {
    return { action: 'ignored', reason: classification.reason };
  }

  const assetMeta = resolveDepositAssetMeta(input.network, input.asset);
  const currency =
    (input.currency ?? assetMeta.currency).trim().toUpperCase() || assetMeta.currency;
  const fx = resolveUsdNormalization({
    asset: assetMeta.asset,
    currency,
    amountDisplayCents: input.amountDisplayCents,
  });
  const nowIso = (input.now ? input.now() : new Date()).toISOString();

  const { record, created } = await input.store.upsertWalletCashflowEvent({
    customerId: input.wallet.customerId,
    workspaceId: input.wallet.workspaceId,
    network: input.network,
    txHash: txHashLower,
    logIndex: input.logIndex,
    blockOrLedger: input.blockOrLedger ?? null,
    blockHash: input.blockHash ?? null,
    direction: classification.direction,
    kind: classification.kind,
    category: classification.category,
    provenance: input.provenance,
    asset: assetMeta.asset,
    currency,
    amountMinor: input.amountMinor,
    amountDisplayCents: input.amountDisplayCents,
    amountUsdCents: fx.amountUsdCents,
    fxRateMicros: fx.fxRateMicros,
    fxSource: fx.fxSource,
    counterpartyAddress: classification.counterpartyAddress,
    counterpartyLabel: input.counterpartyLabel ?? merchantHint?.counterpartyLabel ?? null,
    referenceId: input.referenceId ?? merchantHint?.referenceId ?? null,
    occurredAtMs: Math.trunc(input.occurredAtMs),
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  return { action: 'recorded', record, created };
}

function applyInOrder<T>(items: Iterable<T>, apply: (item: T) => Promise<void>): Promise<void> {
  let pending = Promise.resolve();
  for (const item of items) pending = pending.then(() => apply(item));
  return pending;
}

function survivingInclusions(rows: readonly WalletInclusion[], finished: Set<number>) {
  const current = new Map<number, WalletInclusion>();
  for (const row of rows) {
    if (row.removed) {
      if (row.pending) finished.add(row.position);
      continue;
    }
    if (!current.has(row.logIndex)) current.set(row.logIndex, row);
  }
  return current;
}

async function processWebhookCashflowEntries(
  input: ProcessCashflowWebhookBatchInput,
  provenance: 'goldsky_webhook' | 'stellar_webhook'
): Promise<CashflowWebhookBatchSummary> {
  const { store, onTransfer, onRemoval } = input;
  const now = input.now?.() ?? new Date();
  const decoded = parseWalletTransferWebhook(
    input.payload,
    input.defaultNetwork ?? 'stellar-testnet',
    provenance === 'stellar_webhook',
    now.getTime()
  );
  const operations = input.acceptsNetwork
    ? decoded.filter((op) =>
        input.acceptsNetwork!(op.kind === 'tombstone' ? op.removal.network : op.transfer.network)
      )
    : decoded;
  const wallets = new Map<string, Promise<CustomerWalletRecord | null>>();
  const registries = new Map<string, Promise<ClassificationRegistries>>();
  const walletAt = (network: InboundDepositNetwork, address: string | null) => {
    if (!address) return null;
    const key = `${network}:${address}`;
    const found = wallets.get(key) ?? store.getCustomerWalletByAddress(address, network);
    wallets.set(key, found);
    return found;
  };
  const removals = new Map<string, WalletTransferRemoval>();
  const active: ConfirmedWalletTransfer[] = [];
  let recorded = 0;
  let updated = 0;
  let ignored = decoded.length - operations.length;
  let tombstoned = 0;

  for (const op of operations) {
    if (op.kind === 'tombstone') removals.set(JSON.stringify(op.removal), op.removal);
  }
  const discarded = new Set<WalletTransferRemoval>();
  await applyInOrder(removals.values(), async (removal) => {
    const count = await store.tombstoneWalletCashflowEvents({
      ...removal,
      reorgedAtIso: now.toISOString(),
    });
    if (count) discarded.add(removal);
    tombstoned += count;
  });

  const finished = new Set<number>();
  const pending = [...operations];
  const survivors = new Map<string, WalletInclusion>();
  await applyInOrder(removals.values(), async (removal) => {
    const current = survivingInclusions(await store.listWalletInclusions(removal), finished);
    for (const row of current.values()) {
      if (row.pending) pending.push({ kind: 'transfer', transfer: row.pending });
      else if (
        row.logIndex === -1 &&
        removal.logIndex === undefined &&
        row.network.startsWith('stellar-')
      )
        survivors.set(row.network + ':' + row.txHash, row);
    }
  });

  await applyInOrder(activeWebhookTransfers(pending), async (transfer) => {
    const previous = await store.listWalletCashflowByTransaction(transfer);
    if (previous.some((leg) => (leg.blockOrLedger ?? -1) > (transfer.blockOrLedger ?? -1))) {
      ignored++;
      return;
    }
    const owners = new Map<string, CustomerWalletRecord>();
    const matches = await Promise.all([
      walletAt(transfer.network, transfer.senderAddress),
      walletAt(
        transfer.network,
        transfer.recipientAddress && stellarRecipientAccount(transfer.recipientAddress)
      ),
    ]);
    for (const wallet of matches) {
      if (wallet) owners.set(wallet.customerId, wallet);
    }
    if (transfer.blockHash && (owners.size || previous.length)) {
      const rows = await store.stageWalletInclusion({ ...transfer, blockHash: transfer.blockHash });
      const current = survivingInclusions(rows, finished).get(transfer.logIndex);
      if (
        !current ||
        current.blockHash !== transfer.blockHash ||
        current.blockOrLedger !== transfer.blockOrLedger ||
        previous.some(
          (leg) =>
            leg.blockOrLedger === transfer.blockOrLedger &&
            leg.blockHash &&
            leg.blockHash !== transfer.blockHash
        )
      ) {
        ignored++;
        return;
      }
      const staged = current.pending;
      if (staged) {
        if (
          staged.recipientAddress !== transfer.recipientAddress ||
          staged.senderAddress !== transfer.senderAddress ||
          staged.asset !== transfer.asset ||
          staged.amountMinor !== transfer.amountMinor
        ) {
          ignored++;
          return;
        }
        finished.add(current.position);
      } else {
        const confirmed = previous.length
          ? previous
          : await store.listWalletCashflowByTransaction(transfer);
        if (
          confirmed.some(
            (leg) =>
              leg.blockHash === transfer.blockHash &&
              (!owners.has(leg.customerId) ||
                leg.asset !== transfer.asset ||
                leg.amountMinor !== transfer.amountMinor ||
                (leg.counterpartyAddress &&
                  leg.counterpartyAddress.toLowerCase() !==
                    (leg.direction === 'inflow'
                      ? transfer.senderAddress
                      : transfer.recipientAddress
                    )?.toLowerCase()))
          )
        ) {
          ignored++;
          return;
        }
      }
    }
    if (!owners.size) {
      ignored += 1;
      active.push(transfer);
      return;
    }
    const outcomes = await Promise.all(
      [...owners.values()].map(async (wallet) => {
        const loaded =
          registries.get(wallet.customerId) ?? buildClassificationRegistries(store, wallet);
        registries.set(wallet.customerId, loaded);
        return ingestOnchainTransferEvent({
          ...transfer,
          store,
          wallet,
          provenance,
          counterpartyLabel: transfer.senderAddress && input.nameOf?.(transfer.senderAddress),
          registries: await loaded,
          now: () => now,
        });
      })
    );
    let current = true;
    for (const outcome of outcomes) {
      if (outcome.action === 'ignored') {
        ignored += 1;
        continue;
      }
      const { record } = outcome;
      if (
        record.reorgedAt !== null ||
        (transfer.blockOrLedger !== null && transfer.blockOrLedger !== record.blockOrLedger) ||
        (transfer.blockHash && transfer.blockHash !== record.blockHash)
      ) {
        current = false;
        ignored += 1;
      } else if (outcome.created) recorded += 1;
      else updated += 1;
    }
    if (current) active.push(transfer);
  });

  if (onRemoval) {
    await applyInOrder(removals.values(), async (removal) => {
      const replaced =
        (removal.blockOrLedger != null || removal.blockHash) &&
        active.some(
          (event) =>
            event.network === removal.network &&
            event.txHash === removal.txHash &&
            (removal.logIndex === undefined || removal.logIndex === event.logIndex)
        );
      if (
        !discarded.has(removal) &&
        !replaced &&
        (await store.listWalletCashflowByTransaction(removal)).length > 0
      )
        return;
      await onRemoval(removal);
    });
  }
  if (onTransfer) {
    await applyInOrder(active, async (transfer) => {
      if (await store.isWalletCashflowRemoved(transfer)) return;
      await onTransfer(transfer);
    });
  }
  for (const { network, txHash, blockHash, blockOrLedger } of survivors.values()) {
    if (blockOrLedger !== null)
      await input.onSurvivingReceipt?.({ network, txHash, blockHash, blockOrLedger });
  }
  if (input.onDeposits) await input.onDeposits(depositsForTransfers(active, provenance));
  if (finished.size) await store.completeWalletInclusions([...finished]);
  return { recorded, updated, ignored, tombstoned };
}

export async function processGoldskyCashflowWebhookBatch(
  input: ProcessCashflowWebhookBatchInput
): Promise<CashflowWebhookBatchSummary> {
  return processWebhookCashflowEntries(input, 'goldsky_webhook');
}

export async function processStellarSacCashflowWebhookBatch(
  input: Omit<ProcessCashflowWebhookBatchInput, 'defaultNetwork'> & {
    readonly defaultNetwork?: StellarNetwork;
  }
): Promise<CashflowWebhookBatchSummary> {
  return processWebhookCashflowEntries(input, 'stellar_webhook');
}

export async function recordProtocolCashflowEvent(
  input: RecordProtocolCashflowEventInput
): Promise<WalletCashflowEventRecord> {
  const assetMeta = resolveDepositAssetMeta(input.network, input.asset);
  const currency =
    (input.currency ?? assetMeta.currency).trim().toUpperCase() || assetMeta.currency;
  if (
    !Number.isSafeInteger(input.amountDisplayCents) ||
    input.amountDisplayCents < 0 ||
    (input.amountMinor !== undefined && !POSITIVE_DIGITS_RE.test(input.amountMinor.trim()))
  ) {
    throw new Error('INVALID_CASHFLOW_AMOUNT');
  }
  const amountMinor =
    input.amountMinor?.trim() ?? centsToAmountMinor(input.amountDisplayCents, assetMeta.decimals);
  const amountDisplayCents =
    currency === assetMeta.currency
      ? minorToDisplayCents(amountMinor, assetMeta.decimals)
      : input.amountDisplayCents;
  const fx = resolveUsdNormalization({
    asset: assetMeta.asset,
    currency,
    amountDisplayCents,
    amountUsdCents: input.amountUsdCents,
    fxRateMicros: input.fxRateMicros,
    fxSource: input.fxSource,
  });
  const nowIso = input.nowIso ?? new Date(input.occurredAtMs).toISOString();

  const { record } = await input.store.upsertWalletCashflowEvent({
    customerId: input.customerId,
    workspaceId: input.workspaceId,
    network: input.network,
    txHash: input.txHash.trim().toLowerCase(),
    logIndex: input.logIndex ?? -1,
    blockHash: input.blockHash ?? null,
    blockOrLedger: input.blockOrLedger ?? null,
    direction: input.direction,
    kind: input.kind,
    category: input.category,
    provenance: input.provenance,
    asset: assetMeta.asset,
    currency,
    amountMinor,
    amountDisplayCents,
    amountUsdCents: fx.amountUsdCents,
    fxRateMicros: fx.fxRateMicros,
    fxSource: fx.fxSource,
    counterpartyAddress: input.counterpartyAddress ?? null,
    counterpartyLabel: input.counterpartyLabel ?? null,
    referenceId: input.referenceId ?? null,
    occurredAtMs: Math.trunc(input.occurredAtMs),
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  return record;
}

interface MerchantCashflowInput {
  readonly store: HarnessStore;
  readonly charge: MerchantChargeRecord;
  readonly occurredAtMs: number;
  readonly nowIso: string;
  readonly blockOrLedger?: number | null;
  readonly logIndex?: number;
  readonly blockHash?: string | null;
}

async function recordMerchantCashflow(
  input: MerchantCashflowInput,
  txHash: string,
  refund: boolean
) {
  const { store, charge, occurredAtMs, nowIso, blockOrLedger } = input;
  const transfer = merchantTransfer(charge);
  if (!transfer) return;
  const { network, destination, payer, currency, asset, cents, amountMinor } = transfer;
  const [merchantWallet, payerWallet] = await Promise.all([
    store.getCustomerWallet(charge.merchantCustomerId),
    store.getCustomerWalletByAddress(payer, network),
  ]);
  if (
    !merchantWallet ||
    merchantWallet.workspaceId !== charge.workspaceId ||
    merchantWallet.stellarNetwork !== network ||
    merchantWallet.stellarAddress !== destination
  )
    return;

  const receipt = {
    store,
    network,
    txHash,
    blockOrLedger,
    logIndex: input.logIndex,
    blockHash: input.blockHash,
    occurredAtMs,
    nowIso,
    asset,
    currency,
    amountMinor,
    category: 'merchant_pos',
    provenance: 'merchant_pos',
    amountDisplayCents: cents,
    referenceId: charge.id,
  } as const;
  await recordProtocolCashflowEvent({
    ...receipt,
    customerId: merchantWallet.customerId,
    workspaceId: merchantWallet.workspaceId,
    direction: refund ? 'outflow' : 'inflow',
    kind: refund ? 'spending_outflow' : 'income_inflow',
    counterpartyAddress: payer,
    counterpartyLabel: payerWallet?.displayName ?? charge.concept,
  });

  if (
    payerWallet &&
    payerWallet.customerId !== merchantWallet.customerId &&
    (!charge.payerCustomerId || charge.payerCustomerId === payerWallet.customerId)
  ) {
    await recordProtocolCashflowEvent({
      ...receipt,
      customerId: payerWallet.customerId,
      workspaceId: payerWallet.workspaceId,
      direction: refund ? 'inflow' : 'outflow',
      kind: refund ? 'refund_inflow' : 'spending_outflow',
      counterpartyAddress: destination,
      counterpartyLabel: charge.concept,
    });
  }
}

export function recordMerchantPaymentCashflow(
  input: MerchantCashflowInput & { readonly txHash: string }
): Promise<void> {
  return recordMerchantCashflow(input, input.txHash, false);
}

export function recordMerchantRefundCashflow(
  input: MerchantCashflowInput & { readonly refundTxHash: string }
): Promise<void> {
  return recordMerchantCashflow(input, input.refundTxHash, true);
}

export async function readCustomerWalletInsights(
  input: ReadCustomerWalletInsightsInput
): Promise<ReadCustomerWalletInsightsResult> {
  const liveBalances = input.resolveBalances
    ? await input.resolveBalances()
    : await resolveLiveCustomerBalances(input);
  return { ok: true, ...(await readWalletInsights({ ...input, liveBalances })) };
}

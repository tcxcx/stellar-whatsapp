import type {
  HarnessStore,
  TreasuryTransferStoreRecord,
  TreasuryTransferStatusDb,
} from '@stellar-whatsapp/db';
import { HARNESS_SIGNATURE_HEADER, verifyHmacPayload } from '@stellar-whatsapp/harness';
import { TREASURY_CHAIN_IDS, TREASURY_CHAIN_REGISTRY } from '@stellar-whatsapp/wallet-core';
import { z } from 'zod';
import {
  type ConfirmedWalletTransfer,
  recordProtocolCashflowEvent,
  toCashflowNetwork,
  type WalletTransferRemoval,
} from './cashflow';
import { minorToDisplayCents } from './deposits';
import { treasuryLocation, treasuryTermsHash, treasuryTxHash } from './treasury-submission';

const amountMinor = z.string().regex(/^[1-9]\d{0,38}$/);
const receipt = treasuryLocation.extend({
  amountMinor: amountMinor.optional(),
  status: z.enum(['confirmed', 'failed', 'removed']),
  txHash: treasuryTxHash,
  occurredAtMs: z.number().int().positive(),
});
const tracking = z.object({
  termsHash: z.string().regex(/^[a-f0-9]{64}$/),
  source: receipt.optional(),
  destination: receipt.optional(),
});
const webhook = receipt
  .extend({
    workspaceId: z.string().min(1).max(120),
    transferId: z.string().min(1).max(120),
    termsHash: tracking.shape.termsHash,
    sourceTxHash: treasuryTxHash,
    leg: z.enum(['source', 'destination']),
    network: z.enum(TREASURY_CHAIN_IDS),
    asset: z.string().min(1).max(32),
    amountMinor,
    address: z.string().min(1).max(160),
    externalMessageId: z.string().min(1).max(256).optional(),
  })
  .strict();

type Tracking = z.infer<typeof tracking>;
type Observation = z.infer<typeof receipt>;
type Event = {
  readonly termsHash: string;
  readonly sourceTxHash: string;
  readonly externalMessageId?: string | null;
  readonly leg: 'source' | 'destination';
} & (Observation | { status: 'submitted'; txHash: string; occurredAtMs: number });

function state({ source, destination }: Tracking): {
  status: TreasuryTransferStatusDb;
  errorCode: string | null;
} {
  if (source?.status === 'failed') return { status: 'failed', errorCode: 'TREASURY_SOURCE_FAILED' };
  if (source?.status === 'removed')
    return { status: 'source_submitted', errorCode: 'TREASURY_SOURCE_REMOVED' };
  if (!source) return { status: 'source_submitted', errorCode: null };
  if (destination?.status === 'failed')
    return { status: 'failed_stranded', errorCode: 'TREASURY_DESTINATION_FAILED' };
  if (destination?.status === 'removed')
    return { status: 'destination_pending_relay', errorCode: 'TREASURY_DESTINATION_REMOVED' };
  return { status: destination ? 'completed' : 'attesting_or_verifying', errorCode: null };
}

function sameObservation(a: Observation, b: Observation) {
  return (
    a.txHash === b.txHash &&
    a.blockOrLedger === b.blockOrLedger &&
    (!a.blockHash || !b.blockHash || a.blockHash === b.blockHash) &&
    (a.logIndex === undefined || b.logIndex === undefined || a.logIndex === b.logIndex)
  );
}

async function project(
  store: HarnessStore,
  transfer: TreasuryTransferStoreRecord,
  record: Tracking,
  nowIso: string
) {
  const source = toCashflowNetwork(transfer.sourceChain);
  const network = source ?? toCashflowNetwork(transfer.destinationChain);
  const observation = source ? record.source : record.destination;
  if (!network || !observation || !transfer.isOwnTreasuryRebalance) return;
  const { txHash, logIndex, blockOrLedger, blockHash, occurredAtMs } = observation;
  const location = { network, txHash, logIndex, blockHash, blockOrLedger };
  if (observation.status === 'removed') {
    await store.tombstoneWalletCashflowEvents({ ...location, reorgedAtIso: nowIso });
    return;
  }
  if (observation.status !== 'confirmed' || (await store.isWalletCashflowRemoved(location))) return;
  const rows = await store.listWalletCashflowByTransaction({
    ...location,
    customerId: transfer.customerId,
  });
  if (
    rows.some(
      (row) =>
        row.referenceId === transfer.transferId &&
        row.blockOrLedger === blockOrLedger &&
        row.blockHash === (blockHash ?? null)
    )
  )
    return;
  const actualMinor = source
    ? transfer.amountSourceMinor
    : (observation.amountMinor ?? transfer.expectedDestinationMinor);
  const spec =
    TREASURY_CHAIN_REGISTRY[
      webhook.shape.network.parse(source ? transfer.sourceChain : transfer.destinationChain)
    ];
  const decimals =
    transfer.asset === 'USDC' && spec.cctp
      ? spec.cctp.usdcDecimals
      : spec.family === 'stellar' || transfer.asset === 'XLM'
        ? 7
        : 6;
  const cents = minorToDisplayCents(actualMinor, decimals);
  await recordProtocolCashflowEvent({
    store,
    customerId: transfer.customerId,
    workspaceId: transfer.workspaceId,
    ...location,
    direction: 'self',
    kind: 'swap_neutral',
    category: 'fx_swap',
    provenance: 'treasury_rebalance',
    asset: transfer.asset,
    currency: 'USD',
    amountMinor: actualMinor,
    amountDisplayCents: cents,
    amountUsdCents: cents,
    counterpartyAddress: source ? transfer.destinationAddress : transfer.sourceAddress,
    counterpartyLabel: 'Treasury rebalance',
    referenceId: transfer.transferId,
    occurredAtMs,
    nowIso,
  });
}

export async function applyTreasuryEvent(
  store: HarnessStore,
  transferId: string,
  event: Event,
  now: Date,
  retryConflict = true
): Promise<TreasuryTransferStoreRecord | null> {
  const transfer = await store.getTreasuryTransfer(transferId);
  const parsed = tracking.safeParse(transfer?.tracking);
  if (
    !transfer?.budgetConsumed ||
    !parsed.success ||
    parsed.data.termsHash !== event.termsHash ||
    (transfer.sourceTxHash && transfer.sourceTxHash !== event.sourceTxHash) ||
    (event.leg === 'source' && event.txHash !== event.sourceTxHash) ||
    (event.leg === 'destination' &&
      transfer.destinationTxHash &&
      transfer.destinationTxHash !== event.txHash) ||
    (transfer.externalMessageId &&
      event.externalMessageId &&
      transfer.externalMessageId !== event.externalMessageId) ||
    (await treasuryTermsHash(transfer)) !== event.termsHash
  )
    return null;
  const current = parsed.data;
  const old = current[event.leg];
  const nowIso = now.toISOString();
  const next = { ...current };
  if (event.status !== 'submitted') {
    const incoming = receipt.parse(event);
    const network = toCashflowNetwork(
      event.leg === 'source' ? transfer.sourceChain : transfer.destinationChain
    );
    if (
      network &&
      incoming.status !== 'removed' &&
      (await store.isWalletCashflowRemoved({ ...incoming, network }))
    ) {
      incoming.status = 'removed';
    }
    if (old) {
      if (sameObservation(old, incoming)) {
        if (old.amountMinor && incoming.amountMinor && old.amountMinor !== incoming.amountMinor)
          return null;
        incoming.amountMinor ??= old.amountMinor;
        const morePrecise =
          (old.logIndex === undefined && incoming.logIndex !== undefined) ||
          (!old.blockHash && incoming.blockHash);
        if (old.status === 'removed' || (old.status === incoming.status && !morePrecise)) {
          await project(store, transfer, current, nowIso);
          return transfer;
        }
        if (incoming.status === old.status) incoming.occurredAtMs = old.occurredAtMs;
        else if (incoming.status !== 'removed') return null;
        incoming.blockHash ??= old.blockHash;
        incoming.logIndex ??= old.logIndex;
      } else if (
        incoming.blockOrLedger < old.blockOrLedger ||
        incoming.status === 'removed' ||
        (old.status !== 'removed' &&
          (incoming.blockOrLedger === old.blockOrLedger || old.status !== incoming.status))
      ) {
        return transfer;
      }
    }
    next[event.leg] = incoming;
  } else if (transfer.sourceTxHash) {
    return transfer;
  }
  const { status, errorCode } = state(next);
  const updated = await store.transitionTreasuryTransfer({
    expected: transfer,
    next: {
      status,
      errorCode,
      tracking: next,
      updatedAt: nowIso,
      sourceTxHash: event.sourceTxHash,
      destinationTxHash: next.destination?.txHash ?? null,
      externalMessageId: event.externalMessageId ?? transfer.externalMessageId,
      actualDestinationMinor:
        status === 'completed'
          ? (next.destination?.amountMinor ?? transfer.expectedDestinationMinor)
          : null,
      completedAt:
        status === 'completed' ? new Date(next.destination!.occurredAtMs).toISOString() : null,
      history: [
        ...transfer.history,
        { status, at: nowIso, leg: event.leg, observation: next[event.leg] },
      ],
    },
  });
  if (!updated) {
    return retryConflict ? applyTreasuryEvent(store, transferId, event, now, false) : null;
  }
  await project(store, updated, next, nowIso);
  return updated;
}

function matchesDestination(t: TreasuryTransferStoreRecord, amount: string) {
  if (t.expectedDestinationMinor === amount) return true;
  const { amountMinor6Decimals: gross, maxFeeMinor6Decimals: cap } = t.preparedPayload;
  if (
    t.rail !== 'cctp' ||
    t.asset !== 'USDC' ||
    typeof gross !== 'string' ||
    typeof cap !== 'string' ||
    !amountMinor.safeParse(gross).success ||
    !/^(0|[1-9]\d{0,38})$/.test(cap) ||
    !amountMinor.safeParse(t.expectedDestinationMinor).success ||
    !amountMinor.safeParse(amount).success
  )
    return false;
  const quantum = t.destinationChain.startsWith('stellar-') ? 10n : 1n;
  const received = BigInt(amount);
  return (
    received % quantum === 0n &&
    received <= BigInt(gross) * quantum &&
    received >= BigInt(t.expectedDestinationMinor) &&
    BigInt(t.expectedDestinationMinor) === (BigInt(gross) - BigInt(cap)) * quantum
  );
}

function matchesTerms(
  t: TreasuryTransferStoreRecord,
  leg: 'source' | 'destination',
  network: string,
  asset: string,
  amount: string,
  address: string | null
) {
  const source = leg === 'source';
  const expectedAddress = source ? t.sourceAddress : t.destinationAddress;
  return (
    (source ? t.sourceChain : t.destinationChain) === network &&
    t.asset === asset &&
    (source ? t.amountSourceMinor === amount : matchesDestination(t, amount)) &&
    (network.startsWith('stellar-')
      ? expectedAddress === address
      : expectedAddress.toLowerCase() === address?.toLowerCase())
  );
}

export async function walletTreasuryEvent(
  store: HarnessStore,
  event: ConfirmedWalletTransfer | WalletTransferRemoval,
  now: Date
) {
  const transfer = await store.getTreasuryTransferByTransaction(event.network, event.txHash);
  const parsed = tracking.safeParse(transfer?.tracking);
  if (!transfer?.sourceTxHash || !parsed.success) return;
  const leg = transfer.sourceChain === event.network ? 'source' : 'destination';
  const { termsHash } = parsed.data;
  const old = parsed.data[leg];
  const confirmed = 'asset' in event;
  if (confirmed) {
    if (
      !matchesTerms(
        transfer,
        leg,
        event.network,
        event.asset,
        event.amountMinor,
        leg === 'source' ? event.senderAddress : event.recipientAddress
      )
    )
      return;
    const spec = TREASURY_CHAIN_REGISTRY[event.network];
    const bridge =
      transfer.rail === 'cctp'
        ? leg === 'source'
          ? spec.cctp?.tokenMessenger
          : spec.cctp?.cctpForwarder
        : transfer.rail === 'layerzero'
          ? spec.layerZero?.usdt0Oft
          : spec.axelar?.its;
    if (
      !bridge ||
      bridge.toLowerCase() !==
        (leg === 'source' ? event.recipientAddress : event.senderAddress)?.toLowerCase()
    )
      return;
  }
  const blockOrLedger = event.blockOrLedger ?? (!confirmed ? old?.blockOrLedger : undefined);
  if (!blockOrLedger) return;
  const applied = await applyTreasuryEvent(
    store,
    transfer.transferId,
    {
      termsHash,
      leg,
      sourceTxHash: transfer.sourceTxHash,
      txHash: event.txHash.toLowerCase(),
      status: confirmed ? 'confirmed' : 'removed',
      ...(confirmed ? { amountMinor: event.amountMinor } : {}),
      blockOrLedger,
      blockHash: event.blockHash,
      logIndex: event.logIndex,
      occurredAtMs: confirmed ? event.occurredAtMs : now.getTime(),
    },
    now
  );
  if (!applied) throw new Error('TREASURY_RECEIPT_CONFLICT');
}

export async function treasuryWebhook(
  request: Request,
  secret: string | undefined,
  resolveStore: () => Promise<HarnessStore>,
  now: Date
) {
  if (!secret?.trim())
    return Response.json({ ok: false, code: 'PROVIDER_NOT_CONFIGURED' }, { status: 503 });
  const raw = await request.text();
  const auth = await verifyHmacPayload(
    raw,
    request.headers.get(HARNESS_SIGNATURE_HEADER),
    secret.trim(),
    { nowSeconds: Math.floor(now.getTime() / 1000) }
  );
  if (!auth.ok) return Response.json({ ok: false, code: 'UNAUTHORIZED' }, { status: 401 });
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return Response.json({ ok: false, code: 'INVALID_RECEIPT' }, { status: 400 });
  }
  const parsed = webhook.safeParse(payload);
  if (!parsed.success || parsed.data.occurredAtMs > now.getTime() + 60000) {
    return Response.json({ ok: false, code: 'INVALID_RECEIPT' }, { status: 400 });
  }
  const e = parsed.data;
  const store = await resolveStore();
  const transfer = await store.getTreasuryTransfer(e.transferId);
  if (
    !transfer ||
    transfer.workspaceId !== e.workspaceId ||
    !matchesTerms(transfer, e.leg, e.network, e.asset, e.amountMinor, e.address) ||
    e.sourceTxHash.startsWith('0x') === transfer.sourceChain.startsWith('stellar-') ||
    e.txHash.startsWith('0x') === e.network.startsWith('stellar-')
  ) {
    return Response.json({ ok: false, code: 'TREASURY_RECEIPT_MISMATCH' }, { status: 409 });
  }
  const updated = await applyTreasuryEvent(store, e.transferId, e, now);
  if (!updated)
    return Response.json({ ok: false, code: 'TREASURY_RECEIPT_MISMATCH' }, { status: 409 });
  return Response.json({ ok: true, status: updated.status });
}

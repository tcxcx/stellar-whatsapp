import type { HarnessStore, WalletApprovalSessionRecord } from '@stellar-whatsapp/db';
import type {
  PasskeyPublicCredential,
  PasskeyAssertionProof,
  SubmittedTransactionResult,
  WalletAdapter,
} from '@stellar-whatsapp/wallet-core';
import {
  StellarRelayQueued,
  StellarRelayRefused,
  getStellarNetworkContracts,
  type BeforeStellarBroadcast,
  renewStellarAuthorization,
  type StellarWalletAdapter,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import { readStellarEnvelope, type FinalityEvent } from '../stellar-receipts';
import type { DiditTransactionScreeningResult } from '../didit';
import type { ParsedApprovalSession } from './pages';
import { sealAssertions, type Assertion, type ApprovalStepReceipt } from './finality';

interface ApprovalAttempt {
  store: HarnessStore;
  session: ParsedApprovalSession;
  passkey: PasskeyPublicCredential;
  proof: PasskeyAssertionProof;
  stellar: StellarWalletAdapter | WalletAdapter;
  remaining?: readonly Assertion[];
  stepSubmissions?: readonly ApprovalStepReceipt[];
  complianceScreening?: DiditTransactionScreeningResult;
  secret?: string;
  now: () => Date;
}

type AttemptOutcome =
  | { kind: 'uncertain' }
  | { kind: 'queued'; receipt?: FinalityEvent }
  | {
      kind: 'preflight';
      record: WalletApprovalSessionRecord;
      code: 'SIMULATION_FAILED' | 'SIMULATION_UNAVAILABLE' | 'STELLAR_RELAYER_NOT_CONFIGURED';
    }
  | {
      kind: 'receipt';
      record: WalletApprovalSessionRecord;
      submitted: SubmittedTransactionResult;
      stepSubmissions?: readonly ApprovalStepReceipt[];
    };

export function withStepReceipt(
  session: ParsedApprovalSession,
  submitted: SubmittedTransactionResult,
  previous: readonly ApprovalStepReceipt[] = [],
  signCount?: number
) {
  const { intent } = session.prepared;
  const step = session.steps[previous.length];
  if (!step || !submitted.txHash) return;
  const network = intent.network as StellarNetwork;
  const current: ApprovalStepReceipt = {
    network,
    kind: step.kind,
    accountAddress: intent.walletAddress,
    intentHash: submitted.intentHash,
    txHash: submitted.txHash,
    status: submitted.status,
    submittedAt: submitted.submittedAt,
    ledger: submitted.ledgerOrBlock,
    explorerUrl: getStellarNetworkContracts(network).explorerTxBaseUrl + submitted.txHash,
    signCount,
  };
  return [...previous, current];
}

export async function recordQueuedRelay(
  store: HarnessStore,
  record: WalletApprovalSessionRecord,
  error: unknown
): Promise<Extract<AttemptOutcome, { kind: 'queued' }> | undefined> {
  if (!(error instanceof StellarRelayQueued)) return;
  const state = record.executionResult;
  if (state?.['status'] !== 'broadcast_uncertain') return;
  const network = state['network'];
  const invocationHash = state['invocationHash'];
  if (
    (network !== 'stellar-testnet' && network !== 'stellar-mainnet') ||
    typeof invocationHash !== 'string'
  )
    return;
  const relayTransactionId = error.transactionId;
  const linked = await store.updateWalletApprovalSessionExecution(
    record.intentId,
    { ...state, relayTransactionId },
    state
  );
  const early =
    linked && (await store.getStellarRelayReceipt(network, { invocationHash, relayTransactionId }));
  if (!early) return { kind: 'queued' };
  const { txHash, blockOrLedger, blockHash, status, innerHash } = early;
  return {
    kind: 'queued',
    receipt: {
      network,
      txHash,
      blockOrLedger,
      blockHash: blockHash ?? undefined,
      status,
      stellarProof: { invocationHash, innerHash },
      relayTransactionId,
    },
  };
}

export async function submitStellarApproval(input: ApprovalAttempt): Promise<AttemptOutcome> {
  const { session, passkey, proof, stellar, stepSubmissions, remaining, store } = input;
  const { record, prepared, simulation, steps } = session;
  const { intent, intentHash } = prepared;
  const { intentId } = record;
  const network = intent.network as StellarNetwork;
  const step = steps[stepSubmissions?.length ?? 0];
  let journal: WalletApprovalSessionRecord | null = null;
  const counter = () =>
    'getRegisteredPasskey' in stellar
      ? stellar.getRegisteredPasskey(intent.walletAddress)?.counter
      : undefined;
  const beforeBroadcast: BeforeStellarBroadcast = async (invocationHash, expectedHash, limit) => {
    const sealed =
      remaining?.length && input.secret
        ? await sealAssertions(input.secret, intentHash + ':' + invocationHash, remaining)
        : undefined;
    const startedAt = input.now().toISOString();
    if (startedAt >= record.expiresAt || startedAt >= intent.expiresAt)
      throw new Error('SOROBAN_SIMULATION_REJECTED');
    journal = await store.updateWalletApprovalSessionExecution(
      intentId,
      {
        status: 'broadcast_uncertain',
        network,
        invocationHash,
        expectedHash,
        startedAt,
        broadcast: { ...limit, startedAt },
        walletAddress: intent.walletAddress,
        credentialId: passkey.credentialId,
        signCount: counter(),
        complianceScreening: input.complianceScreening,
        stepSubmissions,
        sealed,
      },
      record.executionResult
    );
    if (!journal) throw new Error('BROADCAST_ALREADY_CLAIMED');
  };
  let submitted: SubmittedTransactionResult;
  let signCount: number | undefined;
  try {
    if (step && 'submitSignedSorobanStep' in stellar) {
      const result = await stellar.submitSignedSorobanStep({
        network,
        accountAddress: intent.walletAddress,
        intentHash,
        step,
        passkey,
        proof,
        beforeBroadcast,
      });
      signCount = result.signCount;
      submitted = {
        intentId,
        intentHash,
        network: result.network,
        txHash: result.txHash,
        status: result.status,
        ledgerOrBlock: result.ledger,
        submittedAt: result.submittedAt,
        explorerUrl: result.explorerUrl,
      };
    } else if (!steps.length && simulation) {
      const request = {
        prepared,
        simulation,
        authorization: { method: 'passkey_webauthn' as const, proof },
        beforeBroadcast,
      };
      submitted = await stellar.submitTransaction(request);
      signCount = counter();
    } else return { kind: 'preflight', record, code: 'SIMULATION_FAILED' };
  } catch (error) {
    const refused = error instanceof StellarRelayRefused ? error.code : undefined;
    if (journal && !refused)
      return (await recordQueuedRelay(store, journal, error)) ?? { kind: 'uncertain' };
    const reason = error instanceof Error ? error.message : '';
    return {
      kind: 'preflight',
      record: journal ?? record,
      code:
        reason === 'SOROBAN_SIMULATION_REJECTED' ||
        refused === 'SIMULATION_FAILED' ||
        refused === 'SIMULATION_SIGNED_AUTH_VALIDATION_FAILED'
          ? 'SIMULATION_FAILED'
          : reason.startsWith('STELLAR_RELAYER_NOT_CONFIGURED')
            ? 'STELLAR_RELAYER_NOT_CONFIGURED'
            : 'SIMULATION_UNAVAILABLE',
    };
  }
  if (signCount !== undefined && signCount > passkey.counter)
    await store.updateCustomerWalletPasskeyCounter(
      record.customerId,
      signCount,
      passkey.credentialId
    );
  return {
    kind: 'receipt',
    record: journal ?? record,
    submitted,
    stepSubmissions: withStepReceipt(session, submitted, stepSubmissions, signCount),
  };
}

/** Offers the same link again. Only for an attempt that certainly never reached the network. */
export async function reopenApproval(
  store: HarnessStore,
  { record, prepared, steps }: ParsedApprovalSession,
  now: Date
) {
  const nowIso = now.toISOString();
  if (record.expiresAt <= nowIso || prepared.intent.expiresAt <= nowIso) return false;
  if (record.approvalId) {
    const approval = await store.getPendingApproval(record.approvalId);
    if (approval?.status !== 'pending' || approval.expiresAt <= nowIso) return false;
  }
  let renewed: ReturnType<typeof renewStellarAuthorization>;
  try {
    renewed = renewStellarAuthorization(prepared, steps);
  } catch {
    return false;
  }
  await store.saveWalletApprovalSession({
    ...record,
    prepared: { ...record.prepared, unsignedPayload: renewed.unsignedPayload },
    steps: renewed.steps.map((step) => ({ ...step })),
    consumedAt: null,
    executionResult: null,
  });
  return true;
}

export async function matchUnconfirmedBroadcast(input: {
  store: HarnessStore;
  event: FinalityEvent;
  senderAddress?: string;
  horizonUrl?: string;
  fetchImpl?: typeof fetch;
}) {
  const { store, event, senderAddress } = input;
  const { network, txHash } = event;
  if (network !== 'stellar-testnet' && network !== 'stellar-mainnet') return null;
  let details = event.stellarProof;
  if (!details) {
    if (!senderAddress || !(await store.findUnconfirmedStellarApproval(network, { senderAddress })))
      return null;
    details = await readStellarEnvelope({ ...event, network }, input);
  }
  const { invocationHash, innerHash } = details;
  if (innerHash && event.status === 'confirmed') {
    const owners = await store.listWalletApprovalSessionsByTransaction(network, innerHash);
    if (owners.length > 1) return null;
    if (owners[0]) return { record: owners[0], proof: details };
  }
  if (!invocationHash) return null;
  const pending = await store.findUnconfirmedStellarApproval(network, { invocationHash });
  const expected = pending?.executionResult?.['expectedHash'];
  if (
    event.relayTransactionId &&
    event.relayTransactionId !== pending?.executionResult?.['relayTransactionId']
  )
    return null;
  if (event.status === 'failed' && !expected && !event.relayTransactionId) return null;
  if (expected && expected !== txHash && !(event.status === 'confirmed' && expected === innerHash))
    return null;
  return pending ? { record: pending, proof: details } : null;
}

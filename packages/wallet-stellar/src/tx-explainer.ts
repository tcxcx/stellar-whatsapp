import { getStellarNetworkContracts, type StellarNetwork } from './constants';

export type ExplainedStellarTxKind = 'sent' | 'received' | 'swap' | 'contract_action' | 'unknown';
export type ExplainedStellarTxStatus = 'confirmed' | 'failed' | 'pending' | 'unknown';

export interface ExplainStellarTransactionInput {
  readonly txHash: string;
  readonly network: StellarNetwork;
  readonly accountAddress?: string;
  readonly horizonUrl?: string;
  readonly sorobanRpcUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface ExplainedStellarTransaction {
  readonly found: boolean;
  readonly txHash: string;
  readonly network: StellarNetwork;
  readonly status: ExplainedStellarTxStatus;
  readonly kind: ExplainedStellarTxKind;
  readonly amountDisplay?: string;
  readonly asset?: string;
  readonly counterparty?: string;
  readonly ledger?: number;
  readonly createdAt?: string;
  readonly feeStroops?: string;
  readonly explorerUrl: string;
  readonly operationTypes: readonly string[];
}

interface HorizonTransactionRecord {
  readonly hash?: string;
  readonly successful?: boolean;
  readonly ledger?: number;
  readonly created_at?: string;
  readonly fee_charged?: string;
  readonly source_account?: string;
}

interface HorizonAssetBalanceChange {
  readonly asset_type?: string;
  readonly asset_code?: string;
  readonly type?: string;
  readonly from?: string;
  readonly to?: string;
  readonly amount?: string;
}

interface HorizonOperationRecord {
  readonly type?: string;
  readonly from?: string;
  readonly to?: string;
  readonly funder?: string;
  readonly account?: string;
  readonly amount?: string;
  readonly starting_balance?: string;
  readonly source_amount?: string;
  readonly asset_type?: string;
  readonly asset_code?: string;
  readonly source_asset_type?: string;
  readonly source_asset_code?: string;
  readonly asset_balance_changes?: ReadonlyArray<HorizonAssetBalanceChange>;
}

interface HorizonOperationsResponse {
  readonly _embedded?: {
    readonly records?: ReadonlyArray<HorizonOperationRecord>;
  };
}

interface SorobanGetTransactionRpcResponse {
  readonly result?: {
    readonly status?: string;
    readonly ledger?: number;
    readonly createdAt?: string | number;
  };
}

const TX_HASH_RE = /^[0-9a-fA-F]{64}$/;
const FETCH_TIMEOUT_MS = 10_000;

function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return url.slice(0, end);
}

function assetLabel(assetType?: string, assetCode?: string): string {
  if (assetType === 'native') {
    return 'XLM';
  }
  return assetCode?.trim() || 'ASSET';
}

function formatAmount(rawAmount: string | undefined, asset: string): string | undefined {
  const trimmed = rawAmount?.trim();
  if (!trimmed) return undefined;
  return `${trimmed} ${asset}`;
}

function decodeOperations(
  operations: ReadonlyArray<HorizonOperationRecord>,
  accountAddress?: string
): {
  readonly kind: ExplainedStellarTxKind;
  readonly amountDisplay?: string;
  readonly asset?: string;
  readonly counterparty?: string;
  readonly operationTypes: readonly string[];
} {
  const operationTypes = operations
    .map((op) => op.type?.trim())
    .filter((type): type is string => Boolean(type));
  const viewer = accountAddress?.trim();

  for (const op of operations) {
    if (op.type === 'path_payment_strict_send' || op.type === 'path_payment_strict_receive') {
      const srcAsset = assetLabel(op.source_asset_type, op.source_asset_code);
      const destAsset = assetLabel(op.asset_type, op.asset_code);
      const srcAmount = op.source_amount?.trim();
      const destAmount = op.amount?.trim();
      const amountDisplay =
        srcAmount && destAmount
          ? `${srcAmount} ${srcAsset} -> ${destAmount} ${destAsset}`
          : formatAmount(destAmount, destAsset);
      return {
        kind: 'swap',
        ...(amountDisplay ? { amountDisplay } : {}),
        asset: destAsset,
        ...(op.to ? { counterparty: op.to } : {}),
        operationTypes,
      };
    }

    if (op.type === 'payment') {
      const asset = assetLabel(op.asset_type, op.asset_code);
      const isReceived = Boolean(viewer && op.to === viewer && op.from !== viewer);
      const kind: ExplainedStellarTxKind = isReceived ? 'received' : 'sent';
      const counterparty = isReceived ? op.from : op.to;
      const amountDisplay = formatAmount(op.amount, asset);
      return {
        kind,
        ...(amountDisplay ? { amountDisplay } : {}),
        asset,
        ...(counterparty ? { counterparty } : {}),
        operationTypes,
      };
    }

    if (op.type === 'create_account') {
      const isReceived = Boolean(viewer && op.account === viewer && op.funder !== viewer);
      const kind: ExplainedStellarTxKind = isReceived ? 'received' : 'sent';
      const counterparty = isReceived ? op.funder : op.account;
      const amountDisplay = formatAmount(op.starting_balance, 'XLM');
      return {
        kind,
        ...(amountDisplay ? { amountDisplay } : {}),
        asset: 'XLM',
        ...(counterparty ? { counterparty } : {}),
        operationTypes,
      };
    }

    if (op.type === 'invoke_host_function') {
      const changes = op.asset_balance_changes ?? [];
      const transferChange = changes.find((c) => c.type === 'transfer' && c.amount);
      if (transferChange) {
        const asset = assetLabel(transferChange.asset_type, transferChange.asset_code);
        const amountDisplay = formatAmount(transferChange.amount, asset);
        if (viewer && transferChange.to === viewer && transferChange.from !== viewer) {
          return {
            kind: 'received',
            ...(amountDisplay ? { amountDisplay } : {}),
            asset,
            ...(transferChange.from ? { counterparty: transferChange.from } : {}),
            operationTypes,
          };
        }
        if (viewer && transferChange.from === viewer && transferChange.to !== viewer) {
          return {
            kind: 'sent',
            ...(amountDisplay ? { amountDisplay } : {}),
            asset,
            ...(transferChange.to ? { counterparty: transferChange.to } : {}),
            operationTypes,
          };
        }
        return {
          kind: 'contract_action',
          ...(amountDisplay ? { amountDisplay } : {}),
          asset,
          ...(transferChange.to ? { counterparty: transferChange.to } : {}),
          operationTypes,
        };
      }
      return {
        kind: 'contract_action',
        operationTypes,
      };
    }
  }

  return {
    kind: 'unknown',
    operationTypes,
  };
}

function parseRpcTimestamp(raw: string | number | undefined): string | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return new Date(raw * 1000).toISOString();
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const seconds = Number(trimmed);
      if (Number.isFinite(seconds) && seconds > 0) {
        return new Date(seconds * 1000).toISOString();
      }
    }
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
}

export async function explainStellarTransaction(
  input: ExplainStellarTransactionInput
): Promise<ExplainedStellarTransaction> {
  const net = getStellarNetworkContracts(input.network);
  const normalizedHash = input.txHash.trim().toLowerCase();
  const explorerUrl = `${net.explorerTxBaseUrl}${normalizedHash}`;

  if (!TX_HASH_RE.test(normalizedHash)) {
    return {
      found: false,
      txHash: normalizedHash,
      network: input.network,
      status: 'unknown',
      kind: 'unknown',
      explorerUrl,
      operationTypes: [],
    };
  }

  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);
  const horizonBase = trimTrailingSlashes((input.horizonUrl ?? net.horizonUrl).trim());

  try {
    const txRes = await fetchFn(`${horizonBase}/transactions/${normalizedHash}`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (txRes.ok) {
      const tx = (await txRes.json().catch(() => null)) as HorizonTransactionRecord | null;
      if (tx && typeof tx === 'object') {
        let operations: ReadonlyArray<HorizonOperationRecord> = [];
        try {
          const opsRes = await fetchFn(
            `${horizonBase}/transactions/${normalizedHash}/operations?limit=20`,
            {
              method: 'GET',
              headers: { accept: 'application/json' },
              signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            }
          );
          if (opsRes.ok) {
            const opsJson = (await opsRes
              .json()
              .catch(() => null)) as HorizonOperationsResponse | null;
            if (Array.isArray(opsJson?._embedded?.records)) {
              operations = opsJson._embedded.records;
            }
          }
        } catch {
          operations = [];
        }

        const decoded = decodeOperations(operations, input.accountAddress);
        const status: ExplainedStellarTxStatus =
          tx.successful === true ? 'confirmed' : tx.successful === false ? 'failed' : 'unknown';

        return {
          found: true,
          txHash: normalizedHash,
          network: input.network,
          status,
          kind: decoded.kind,
          ...(decoded.amountDisplay ? { amountDisplay: decoded.amountDisplay } : {}),
          ...(decoded.asset ? { asset: decoded.asset } : {}),
          ...(decoded.counterparty ? { counterparty: decoded.counterparty } : {}),
          ...(typeof tx.ledger === 'number' ? { ledger: tx.ledger } : {}),
          ...(typeof tx.created_at === 'string' ? { createdAt: tx.created_at } : {}),
          ...(typeof tx.fee_charged === 'string' ? { feeStroops: tx.fee_charged } : {}),
          explorerUrl,
          operationTypes: decoded.operationTypes,
        };
      }
    }
  } catch {}

  const rpcUrl = (input.sorobanRpcUrl ?? net.sorobanRpcUrl).trim();
  try {
    const rpcRes = await fetchFn(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getTransaction',
        params: { hash: normalizedHash },
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (rpcRes.ok) {
      const json = (await rpcRes
        .json()
        .catch(() => null)) as SorobanGetTransactionRpcResponse | null;
      const rpcStatus = json?.result?.status;
      if (rpcStatus === 'SUCCESS' || rpcStatus === 'FAILED') {
        const createdAt = parseRpcTimestamp(json?.result?.createdAt);
        return {
          found: true,
          txHash: normalizedHash,
          network: input.network,
          status: rpcStatus === 'SUCCESS' ? 'confirmed' : 'failed',
          kind: 'contract_action',
          ...(typeof json?.result?.ledger === 'number' ? { ledger: json.result.ledger } : {}),
          ...(createdAt ? { createdAt } : {}),
          explorerUrl,
          operationTypes: ['invoke_host_function'],
        };
      }
    }
  } catch {
    return {
      found: false,
      txHash: normalizedHash,
      network: input.network,
      status: 'unknown',
      kind: 'unknown',
      explorerUrl,
      operationTypes: [],
    };
  }

  return {
    found: false,
    txHash: normalizedHash,
    network: input.network,
    status: 'unknown',
    kind: 'unknown',
    explorerUrl,
    operationTypes: [],
  };
}

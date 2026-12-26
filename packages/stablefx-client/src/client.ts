export const MOTORA_FX_SIGNATURE_HEADER = 'X-Bufi-Motora-Fx-Signature';
export const MOTORA_FX_MAC_PURPOSE = 'motora-fx:corridor-engine:v1';

export type StableFxChainId = 5042002 | 5042;

export const STABLEFX_SUPPORTED_ASSETS = [
  'USDC',
  'EURC',
  'MXNB',
  'BRLA',
  'GBPA',
  'AUDD',
  'QCAD',
  'JPYC',
] as const;

export type StableFxAsset = (typeof STABLEFX_SUPPORTED_ASSETS)[number];

const LEGACY_STABLEFX_ASSET_SET: ReadonlySet<string> = new Set(STABLEFX_SUPPORTED_ASSETS);

export function isStableFxAsset(symbol: string): symbol is StableFxAsset {
  return LEGACY_STABLEFX_ASSET_SET.has(symbol);
}

export interface StableFxServiceBinding {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface StableFxClientConfig {
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly hmacSecret?: string;
  readonly serviceBinding?: StableFxServiceBinding;
  readonly fetchImpl?: typeof fetch;
  readonly defaultChainId?: StableFxChainId;
  readonly now?: () => Date;
}

export interface StableFxQuoteRequest {
  readonly fromAsset: StableFxAsset;
  readonly toAsset: StableFxAsset;
  readonly fromAmount: string;
  readonly chainId?: StableFxChainId;
  readonly tenor?: 'instant' | 'hourly' | 'daily';
  readonly spreadBps?: number;
}

export interface StableFxQuoteResponse {
  readonly quoteId: string;
  readonly chainId: StableFxChainId;
  readonly fromAsset: StableFxAsset;
  readonly toAsset: StableFxAsset;
  readonly fromAmount: string;
  readonly toAmount: string;
  readonly rate: string;
  readonly feeAmount: string;
  readonly feeAsset: StableFxAsset;
  readonly expiresAt: string;
  readonly settlementNetwork: 'arc-testnet' | 'arc-mainnet';
}

export interface StableFxExecuteRequest {
  readonly quoteId: string;
  readonly idempotencyKey: string;
  readonly recipientAddress?: `0x${string}`;
}

export interface StableFxTradeResponse {
  readonly tradeId: string;
  readonly quoteId: string;
  readonly status: 'pending' | 'settled' | 'failed';
  readonly chainId: StableFxChainId;
  readonly settlementTxHash?: string;
}

async function computeHmacHex(secret: string, canonical: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(canonical));
  return Array.from(new Uint8Array(sig))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export async function signMotoraFxRequest(input: {
  readonly secret: string;
  readonly method: string;
  readonly path: string;
  readonly body: string;
  readonly timestampSeconds: number;
}): Promise<string> {
  const canonical = `${MOTORA_FX_MAC_PURPOSE}:${input.timestampSeconds}:${input.method.toUpperCase()}:${input.path}:${input.body}`;
  const mac = await computeHmacHex(input.secret, canonical);
  return `t=${input.timestampSeconds},v1=${mac}`;
}

export async function verifyMotoraFxSignature(input: {
  readonly secret: string;
  readonly header: string | null;
  readonly method: string;
  readonly path: string;
  readonly body: string;
  readonly nowSeconds?: number;
  readonly maxSkewSeconds?: number;
}): Promise<boolean> {
  if (!input.secret || !input.header) return false;
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/i.exec(input.header.trim());
  if (!match) return false;
  const ts = Number.parseInt(match[1] ?? '', 10);
  const sig = (match[2] ?? '').toLowerCase();
  const nowSec = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxSkew = input.maxSkewSeconds ?? 300;
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > maxSkew) return false;

  const expectedHeader = await signMotoraFxRequest({
    secret: input.secret,
    method: input.method,
    path: input.path,
    body: input.body,
    timestampSeconds: ts,
  });
  const expectedSig = expectedHeader.split('v1=')[1] ?? '';
  if (expectedSig.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < sig.length; i += 1) {
    diff |= sig.charCodeAt(i) ^ expectedSig.charCodeAt(i);
  }
  return diff === 0;
}

export interface StableFxClient {
  quote(req: StableFxQuoteRequest): Promise<StableFxQuoteResponse>;
  execute(req: StableFxExecuteRequest): Promise<StableFxTradeResponse>;
}

export function createStableFxClient(config: StableFxClientConfig = {}): StableFxClient {
  const defaultChainId: StableFxChainId = config.defaultChainId ?? 5042002;
  const nowFn = config.now ?? (() => new Date());
  const baseUrl = (config.baseUrl ?? 'https://motora-fx.internal').replace(/\/+$/, '');
  const fetchFn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> =
    config.serviceBinding
      ? (input, init) => config.serviceBinding!.fetch(input, init)
      : (config.fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch));

  async function requestJson<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const serialized = JSON.stringify(body);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
    };
    if (config.apiKey) {
      headers['authorization'] = `Bearer ${config.apiKey}`;
    }
    if (config.hmacSecret) {
      headers[MOTORA_FX_SIGNATURE_HEADER] = await signMotoraFxRequest({
        secret: config.hmacSecret,
        method: 'POST',
        path,
        body: serialized,
        timestampSeconds: Math.floor(nowFn().getTime() / 1000),
      });
    }
    const response = await fetchFn(`${baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: serialized,
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`StableFX request failed (${response.status}): ${text.slice(0, 200)}`);
    }
    return (await response.json()) as T;
  }

  return {
    async quote(req) {
      const chainId = req.chainId ?? defaultChainId;
      return requestJson<StableFxQuoteResponse>('/v1/fx/quote', {
        fromAsset: req.fromAsset,
        toAsset: req.toAsset,
        fromAmount: req.fromAmount,
        chainId,
        tenor: req.tenor ?? 'instant',
        spreadBps: req.spreadBps,
      });
    },

    async execute(req) {
      return requestJson<StableFxTradeResponse>('/v1/fx/execute', {
        quoteId: req.quoteId,
        idempotencyKey: req.idempotencyKey,
        recipientAddress: req.recipientAddress,
      });
    },
  };
}

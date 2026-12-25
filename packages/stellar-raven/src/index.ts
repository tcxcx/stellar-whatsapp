import { assertNoRawPrivateKeys } from '@stellar-whatsapp/wallet-core';

export const STELLAR_RAVEN_MCP_URL = 'https://raven.stellar.org/mcp' as const;
export const STELLAR_RAVEN_MAX_RESPONSE_BYTES = 32_768;

const MCP_PROTOCOL_VERSION = '2025-03-26';
const MCP_CLIENT_INFO = {
  name: 'pasillo-stellar-raven',
  version: '1.0.0',
} as const;

const FORBIDDEN_EXECUTION_TOOL_RE =
  /(sign|transfer|send|payment|submit|broadcast|custody|keypair|secret|private[_-]?key|wallet[_-]?create|approve|execute[_-]?tx)/i;

const FORBIDDEN_SECRET_QUERY_RE = /\b(S[A-Z2-7]{55}|0x[a-fA-F0-9]{64}|eyJ[A-Za-z0-9_-]{16,})\b/;

export interface StellarRavenToolDescriptor {
  readonly name: string;
  readonly description?: string;
}

export interface UntrustedExternalKnowledge {
  readonly source: 'stellar-raven';
  readonly endpoint: string;
  readonly toolName: string;
  readonly trustLevel: 'untrusted_external';
  readonly canAuthorizePayments: false;
  readonly content: string;
  readonly truncated: boolean;
  readonly retrievedAt: string;
}

export interface StellarRavenClientConfig {
  readonly endpoint?: string;
  readonly bearerToken?: string;
  readonly timeoutMs?: number;
  readonly useSessionHandshake?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

export interface StellarRavenKnowledgeProvider {
  readonly endpoint: string;
  readonly mode: 'read_only_knowledge';
  isConfigured(): boolean;
  listTools(): Promise<readonly StellarRavenToolDescriptor[]>;
  queryKnowledge(input: {
    readonly toolName: string;
    readonly arguments: Record<string, unknown>;
  }): Promise<UntrustedExternalKnowledge>;
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

type SessionState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'ready'; readonly sessionId: string | null }
  | { readonly kind: 'direct' };

interface JsonRpcResponse<T> {
  readonly id?: number | string | null;
  readonly result?: T;
  readonly error?: { readonly code?: number; readonly message?: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function assertReadOnlyKnowledgeToolName(toolName: string): void {
  const trimmed = toolName.trim();
  if (!trimmed) {
    throw new Error('SECURITY_BLOCK: Stellar Raven toolName must be non-empty.');
  }
  if (FORBIDDEN_EXECUTION_TOOL_RE.test(trimmed)) {
    throw new Error(
      `SECURITY_BLOCK: Stellar Raven is a read-only knowledge provider and cannot invoke "${trimmed}".`
    );
  }
}

export function assertReadOnlyKnowledgePayload(payload: unknown): void {
  assertNoRawPrivateKeys(payload);
  const serialized = JSON.stringify(payload);
  if (FORBIDDEN_SECRET_QUERY_RE.test(serialized)) {
    throw new Error(
      'SECURITY_BLOCK: Refusing to send secrets, raw private keys, or bearer tokens to Stellar Raven.'
    );
  }
}

function toJsonRpcResponse<T>(value: unknown): JsonRpcResponse<T> | null {
  if (!isRecord(value)) return null;
  const hasResult = 'result' in value && value.result !== undefined;
  const rawError = value.error;
  const hasError = isRecord(rawError);
  if (!hasResult && !hasError) return null;

  const rawId = value.id;
  const id =
    typeof rawId === 'number' || typeof rawId === 'string' || rawId === null ? rawId : undefined;

  const error = hasError
    ? {
        ...(typeof rawError.code === 'number' ? { code: rawError.code } : {}),
        ...(typeof rawError.message === 'string' ? { message: rawError.message } : {}),
      }
    : undefined;

  return {
    ...(id !== undefined ? { id } : {}),
    ...(hasResult ? { result: value.result as T } : {}),
    ...(error ? { error } : {}),
  };
}

function parseSseJsonRpcResponse<T>(
  rawText: string,
  expectedId: number
): JsonRpcResponse<T> | null {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split(/\n\n+/);
  let fallback: JsonRpcResponse<T> | null = null;

  for (const block of blocks) {
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('data:')) {
        const afterColon = line.slice(5);
        dataLines.push(afterColon.startsWith(' ') ? afterColon.slice(1) : afterColon);
      }
    }
    if (dataLines.length === 0) continue;
    const payload = dataLines.join('\n').trim();
    if (!payload || payload === '[DONE]') continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      continue;
    }

    const envelope = toJsonRpcResponse<T>(parsed);
    if (!envelope) continue;
    if (envelope.id === expectedId) {
      return envelope;
    }
    fallback = envelope;
  }

  return fallback;
}

async function parseRpcResponse<T>(
  res: Response,
  method: string,
  expectedId: number
): Promise<JsonRpcResponse<T>> {
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  const rawText = await res.text();
  const looksLikeSse =
    contentType.includes('text/event-stream') ||
    (!contentType.includes('application/json') && /^\s*(event:|data:|:)/m.test(rawText));

  if (looksLikeSse) {
    const frame = parseSseJsonRpcResponse<T>(rawText, expectedId);
    if (!frame) {
      throw new Error(`Stellar Raven MCP "${method}" returned no JSON-RPC frame in event stream.`);
    }
    return frame;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(
      `Stellar Raven MCP "${method}" returned invalid JSON: ${rawText.slice(0, 200)}`
    );
  }

  const envelope = toJsonRpcResponse<T>(parsed);
  if (!envelope) {
    throw new Error(`Stellar Raven MCP "${method}" returned an invalid JSON-RPC envelope.`);
  }
  return envelope;
}

function extractTextFromMcpResult(result: unknown): string {
  if (typeof result === 'string') return result;
  if (!isRecord(result)) return JSON.stringify(result ?? '');
  const content = result.content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (isRecord(item) && item.type === 'text' && typeof item.text === 'string') {
        parts.push(item.text);
      }
    }
    if (parts.length > 0) return parts.join('\n');
  }
  return JSON.stringify(result);
}

function capKnowledgeText(raw: string): { readonly content: string; readonly truncated: boolean } {
  const encoder = new TextEncoder();
  const encoded = encoder.encode(raw);
  if (encoded.length <= STELLAR_RAVEN_MAX_RESPONSE_BYTES) {
    return { content: raw, truncated: false };
  }
  const sliced = encoded.subarray(0, STELLAR_RAVEN_MAX_RESPONSE_BYTES);
  return {
    content: new TextDecoder('utf-8', { fatal: false }).decode(sliced),
    truncated: true,
  };
}

export function createStellarRavenKnowledgeProvider(
  config: StellarRavenClientConfig = {}
): StellarRavenKnowledgeProvider {
  const endpoint = config.endpoint?.trim() || STELLAR_RAVEN_MCP_URL;
  const bearerToken = config.bearerToken?.trim() || null;
  const timeoutMs = config.timeoutMs ?? 15_000;
  const useSessionHandshake = config.useSessionHandshake ?? true;
  const customFetch = config.fetchImpl;
  const fetchImpl: FetchLike = customFetch
    ? (input, init) => customFetch(input, init)
    : (input, init) => globalThis.fetch(input, init);
  const nowFn = config.now ?? (() => new Date());

  let nextRequestId = 1;
  let sessionState: SessionState = useSessionHandshake ? { kind: 'idle' } : { kind: 'direct' };
  let pendingHandshake: Promise<void> | null = null;

  function buildHeaders(sessionId: string | null): Record<string, string> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (bearerToken) {
      headers.authorization = `Bearer ${bearerToken}`;
    }
    if (sessionId) {
      headers['mcp-session-id'] = sessionId;
    }
    return headers;
  }

  async function runHandshake(): Promise<void> {
    const requestId = nextRequestId++;
    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: buildHeaders(null),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: requestId,
          method: 'initialize',
          params: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: MCP_CLIENT_INFO,
          },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        await res.text().catch(() => '');
        sessionState = { kind: 'direct' };
        return;
      }

      const returnedSessionId = res.headers.get('mcp-session-id')?.trim() || null;
      const body = await parseRpcResponse<unknown>(res, 'initialize', requestId);
      if (body.error) {
        sessionState = { kind: 'direct' };
        return;
      }

      sessionState = { kind: 'ready', sessionId: returnedSessionId };
      const hasProtocolVersion =
        isRecord(body.result) && typeof body.result.protocolVersion === 'string';

      if (returnedSessionId !== null || hasProtocolVersion) {
        try {
          const notifyRes = await fetchImpl(endpoint, {
            method: 'POST',
            headers: buildHeaders(returnedSessionId),
            body: JSON.stringify({
              jsonrpc: '2.0',
              method: 'notifications/initialized',
            }),
            signal: AbortSignal.timeout(timeoutMs),
          });
          await notifyRes.text().catch(() => '');
        } catch {
          return;
        }
      }
    } catch {
      sessionState = { kind: 'direct' };
    }
  }

  async function ensureSession(): Promise<void> {
    if (sessionState.kind !== 'idle') return;
    if (!pendingHandshake) {
      pendingHandshake = runHandshake().finally(() => {
        pendingHandshake = null;
      });
    }
    await pendingHandshake;
  }

  async function postRpc<T>(
    method: string,
    params?: Record<string, unknown>,
    retried = false
  ): Promise<T> {
    await ensureSession();

    const activeSessionId = sessionState.kind === 'ready' ? sessionState.sessionId : null;
    const requestId = nextRequestId++;
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: buildHeaders(activeSessionId),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: requestId,
        method,
        ...(params ? { params } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (
      !retried &&
      useSessionHandshake &&
      activeSessionId !== null &&
      (res.status === 404 || res.status === 400)
    ) {
      await res.text().catch(() => '');
      sessionState = { kind: 'idle' };
      await ensureSession();
      return postRpc<T>(method, params, true);
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(
        `Stellar Raven MCP "${method}" failed with HTTP ${res.status}: ${detail.slice(0, 200)}`
      );
    }

    const rotatedSessionId = res.headers.get('mcp-session-id')?.trim();
    if (rotatedSessionId) {
      sessionState = { kind: 'ready', sessionId: rotatedSessionId };
    }

    const body = await parseRpcResponse<T>(res, method, requestId);
    if (body.error) {
      throw new Error(
        `Stellar Raven MCP "${method}" returned error ${body.error.code ?? 'unknown'}: ${body.error.message ?? 'unknown'}`
      );
    }
    if (body.result === undefined || body.result === null) {
      throw new Error(`Stellar Raven MCP "${method}" returned an empty result.`);
    }
    return body.result;
  }

  return {
    endpoint,
    mode: 'read_only_knowledge',

    isConfigured() {
      return bearerToken !== null;
    },

    async listTools() {
      const result = await postRpc<{
        readonly tools?: ReadonlyArray<{ readonly name: string; readonly description?: string }>;
      }>('tools/list');
      return (result.tools ?? [])
        .filter((tool) => !FORBIDDEN_EXECUTION_TOOL_RE.test(tool.name))
        .map((tool) =>
          tool.description
            ? { name: tool.name, description: tool.description }
            : { name: tool.name }
        );
    },

    async queryKnowledge(input) {
      assertReadOnlyKnowledgeToolName(input.toolName);
      assertReadOnlyKnowledgePayload(input.arguments);

      const rawResult = await postRpc<unknown>('tools/call', {
        name: input.toolName,
        arguments: input.arguments,
      });
      const text = extractTextFromMcpResult(rawResult);
      const capped = capKnowledgeText(text);

      return {
        source: 'stellar-raven',
        endpoint,
        toolName: input.toolName,
        trustLevel: 'untrusted_external',
        canAuthorizePayments: false,
        content: capped.content,
        truncated: capped.truncated,
        retrievedAt: nowFn().toISOString(),
      };
    },
  };
}

export {
  assessStellarCounterpartyRisk,
  type StellarContractInspectionResult,
  type StellarCounterpartyAddressKind,
  type StellarCounterpartyNetwork,
  type StellarCounterpartyRiskAssessment,
  type StellarCounterpartyRiskInput,
  type StellarCounterpartyRiskLevel,
  type StellarRavenEnrichmentStatus,
} from './risk';

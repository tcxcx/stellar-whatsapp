import { assertNoRawPrivateKeys } from '@stellar-whatsapp/wallet-core';

export const STELLAR_RAVEN_MCP_URL = 'https://raven.stellar.org/mcp' as const;
export const STELLAR_RAVEN_MAX_RESPONSE_BYTES = 32_768;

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
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

export interface StellarRavenKnowledgeProvider {
  readonly endpoint: string;
  readonly mode: 'read_only_knowledge';
  listTools(): Promise<readonly StellarRavenToolDescriptor[]>;
  queryKnowledge(input: {
    readonly toolName: string;
    readonly arguments: Record<string, unknown>;
  }): Promise<UntrustedExternalKnowledge>;
}

interface JsonRpcResponse<T> {
  readonly result?: T;
  readonly error?: { readonly code?: number; readonly message?: string };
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

function extractTextFromMcpResult(result: unknown): string {
  if (typeof result === 'string') return result;
  if (typeof result !== 'object' || result === null) return JSON.stringify(result ?? '');
  const content = 'content' in result ? (result as { content?: unknown }).content : undefined;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (
        typeof item === 'object' &&
        item !== null &&
        'type' in item &&
        (item as { type?: unknown }).type === 'text' &&
        'text' in item &&
        typeof (item as { text?: unknown }).text === 'string'
      ) {
        parts.push((item as { text: string }).text);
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
  const timeoutMs = config.timeoutMs ?? 15_000;
  const fetchImpl =
    config.fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch);
  const nowFn = config.now ?? (() => new Date());

  async function postRpc<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (config.bearerToken?.trim()) {
      headers.authorization = `Bearer ${config.bearerToken.trim()}`;
    }

    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        ...(params ? { params } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(
        `Stellar Raven MCP "${method}" failed with HTTP ${res.status}: ${detail.slice(0, 200)}`
      );
    }

    const body = (await res.json()) as JsonRpcResponse<T>;
    if (body.error) {
      throw new Error(
        `Stellar Raven MCP "${method}" returned error ${body.error.code ?? 'unknown'}: ${body.error.message ?? 'unknown'}`
      );
    }
    if (!body.result) {
      throw new Error(`Stellar Raven MCP "${method}" returned an empty result.`);
    }
    return body.result;
  }

  return {
    endpoint,
    mode: 'read_only_knowledge',

    async listTools() {
      const result = await postRpc<{
        readonly tools?: ReadonlyArray<{ readonly name: string; readonly description?: string }>;
      }>('tools/list');
      return (result.tools ?? [])
        .filter((tool) => !FORBIDDEN_EXECUTION_TOOL_RE.test(tool.name))
        .map((tool) => ({
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
        }));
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

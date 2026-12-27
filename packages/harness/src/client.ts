import {
  parseCodeModeBatch,
  parseCodeModeExecution,
  parseCodeModeSearch,
} from './codemode-request';
import { HARNESS_SIGNATURE_HEADER, signHmacPayload } from './hmac';
import type { HarnessScope } from './receipt';
import { createTraceContext, injectTraceHeaders, type TraceContext } from './trace';

export class ScopeFenceError extends Error {
  readonly code = 'SCOPE_FENCE_VIOLATION';
  readonly expectedScope: HarnessScope;
  readonly requestedScope: string;

  constructor(message: string, expectedScope: HarnessScope, requestedScope: string) {
    super(message);
    this.name = 'ScopeFenceError';
    this.expectedScope = expectedScope;
    this.requestedScope = requestedScope;
  }
}

export class HarnessClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = 'HARNESS_CLIENT_ERROR') {
    super(message);
    this.name = 'HarnessClientError';
    this.status = status;
    this.code = code;
  }
}

export interface HarnessClientConfig {
  readonly codemodeBaseUrl?: string;
  readonly memoryBaseUrl?: string;
  readonly hmacSecret: string;
  readonly memoryApiKey?: string;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly scope: HarnessScope;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

export interface CodeModeSearchInput {
  readonly query: string;
  readonly toolsets?: readonly string[];
  readonly limit?: number;
  readonly includeTypes?: boolean;
  readonly readOnly?: boolean;
}

export interface CodeModeExecuteInput {
  readonly tool: string;
  readonly args?: Record<string, unknown>;
  readonly readOnly?: boolean;
}

export interface CodeModeExecuteBatchInput {
  readonly calls: ReadonlyArray<{
    readonly tool: string;
    readonly args?: Record<string, unknown>;
  }>;
  readonly readOnly?: boolean;
}

export interface MemoryQueryInput {
  readonly query: string;
  readonly scope?: HarnessScope;
  readonly workspaceId?: string;
  readonly userId?: string;
  readonly limit?: number;
  readonly category?: string;
}

export interface MemoryStoreInput {
  readonly content: string;
  readonly category?: string;
  readonly tags?: readonly string[];
  readonly scope?: HarnessScope;
  readonly workspaceId?: string;
  readonly userId?: string;
  readonly metadata?: Record<string, unknown>;
}

interface EnvelopeResponse<T> {
  readonly success?: boolean;
  readonly data?: T;
  readonly error?: string | { readonly code?: string; readonly message?: string };
}

function normalizeBaseUrl(url: string | undefined, serviceLabel: string): string {
  if (!url || !url.trim()) {
    throw new HarnessClientError(`${serviceLabel} base URL is not configured`, 500, 'MISSING_URL');
  }
  return url.replace(/\/+$/, '');
}

function unwrapEnvelope<T>(payload: unknown, status: number): T {
  if (typeof payload !== 'object' || payload === null) {
    if (status >= 200 && status < 300) {
      return payload as T;
    }
    throw new HarnessClientError(`Unexpected response (${status})`, status);
  }

  const record = payload as EnvelopeResponse<T>;
  if ('success' in record) {
    if (record.success === true) {
      return record.data as T;
    }
    const errObj = record.error;
    const message =
      typeof errObj === 'string'
        ? errObj
        : (errObj?.message ?? `Request failed with HTTP ${status}`);
    const code = typeof errObj === 'object' && errObj?.code ? errObj.code : 'UPSTREAM_ERROR';
    throw new HarnessClientError(message, status, code);
  }

  if (status < 200 || status >= 300) {
    const errMessage =
      typeof record.error === 'string'
        ? record.error
        : (record.error?.message ?? `Request failed with HTTP ${status}`);
    throw new HarnessClientError(errMessage, status);
  }

  return payload as T;
}

export interface HarnessClient {
  searchTools<T = unknown>(input: CodeModeSearchInput, trace?: TraceContext): Promise<T>;
  executeTool<T = unknown>(input: CodeModeExecuteInput, trace?: TraceContext): Promise<T>;
  executeBatch<T = unknown>(input: CodeModeExecuteBatchInput, trace?: TraceContext): Promise<T>;
  queryMemories<T = unknown>(input: MemoryQueryInput, trace?: TraceContext): Promise<T>;
  storeMemory<T = unknown>(input: MemoryStoreInput, trace?: TraceContext): Promise<T>;
}

export function createHarnessClient(config: HarnessClientConfig): HarnessClient {
  if (!config.workspaceId.trim()) {
    throw new ScopeFenceError('workspaceId must be non-empty', config.scope, config.scope);
  }
  if (!config.actorId.trim()) {
    throw new ScopeFenceError('actorId must be non-empty', config.scope, config.scope);
  }

  const fetchImpl =
    config.fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch);
  const timeoutMs = config.timeoutMs ?? 15_000;

  function assertScopeFence(input: {
    readonly scope?: HarnessScope;
    readonly workspaceId?: string;
    readonly userId?: string;
  }): void {
    const requestedScope = input.scope ?? config.scope;
    if (requestedScope !== config.scope) {
      throw new ScopeFenceError(
        `Scope fence violation: client is bound to "${config.scope}" scope and cannot access "${requestedScope}".`,
        config.scope,
        requestedScope
      );
    }

    if (input.workspaceId && input.workspaceId !== config.workspaceId) {
      throw new ScopeFenceError(
        `Scope fence violation: client is bound to workspace "${config.workspaceId}" and cannot access "${input.workspaceId}".`,
        config.scope,
        requestedScope
      );
    }

    if (config.scope === 'personal' && input.userId && input.userId !== config.actorId) {
      throw new ScopeFenceError(
        `Scope fence violation: personal client is bound to actor "${config.actorId}" and cannot access "${input.userId}".`,
        config.scope,
        requestedScope
      );
    }
  }

  async function postSigned<T>(
    baseUrl: string,
    path: string,
    body: Record<string, unknown>,
    trace?: TraceContext,
    extraHeaders?: Record<string, string>
  ): Promise<T> {
    const activeTrace = trace ?? createTraceContext();
    const rawBody = JSON.stringify(body);
    const signed = await signHmacPayload(
      rawBody,
      config.hmacSecret,
      undefined,
      path.startsWith('/internal/codemode/')
        ? {
            envelope: {
              method: 'POST',
              path,
              workspaceId: config.workspaceId,
              actorId: config.actorId,
              scope: config.scope,
            },
          }
        : undefined
    );

    const headers = injectTraceHeaders(activeTrace, {
      'content-type': 'application/json',
      [HARNESS_SIGNATURE_HEADER]: signed.header,
      'x-workspace-id': config.workspaceId,
      'x-actor-id': config.actorId,
      'x-harness-scope': config.scope,
      ...extraHeaders,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method: 'POST',
        headers,
        body: rawBody,
        signal: controller.signal,
      });

      const text = await response.text();
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new HarnessClientError(
            `Non-JSON response from ${path} (${response.status})`,
            response.status,
            'INVALID_JSON'
          );
        }
      }

      return unwrapEnvelope<T>(parsed, response.status);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async searchTools<T = unknown>(input: CodeModeSearchInput, trace?: TraceContext): Promise<T> {
      const result = parseCodeModeSearch(input);
      if (!result.ok) {
        throw new HarnessClientError(result.error.message, result.status, result.error.code);
      }
      const baseUrl = normalizeBaseUrl(config.codemodeBaseUrl, 'Code Mode');
      return postSigned<T>(baseUrl, '/internal/codemode/search', result.data, trace);
    },

    async executeTool<T = unknown>(input: CodeModeExecuteInput, trace?: TraceContext): Promise<T> {
      const result = parseCodeModeExecution(input);
      if (!result.ok) {
        throw new HarnessClientError(result.error.message, result.status, result.error.code);
      }
      const baseUrl = normalizeBaseUrl(config.codemodeBaseUrl, 'Code Mode');
      return postSigned<T>(baseUrl, '/internal/codemode/execute', result.data, trace);
    },

    async executeBatch<T = unknown>(
      input: CodeModeExecuteBatchInput,
      trace?: TraceContext
    ): Promise<T> {
      const result = parseCodeModeBatch(input);
      if (!result.ok) {
        throw new HarnessClientError(result.error.message, result.status, result.error.code);
      }
      const baseUrl = normalizeBaseUrl(config.codemodeBaseUrl, 'Code Mode');
      return postSigned<T>(baseUrl, '/internal/codemode/execute-batch', result.data, trace);
    },

    async queryMemories<T = unknown>(input: MemoryQueryInput, trace?: TraceContext): Promise<T> {
      assertScopeFence(input);
      const baseUrl = normalizeBaseUrl(config.memoryBaseUrl, 'Memory Brain');
      const authHeaders = config.memoryApiKey
        ? { authorization: `Bearer ${config.memoryApiKey}` }
        : undefined;
      return postSigned<T>(
        baseUrl,
        '/v1/memories/query',
        {
          query: input.query,
          scope: config.scope,
          workspaceId: config.workspaceId,
          userId: config.actorId,
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          ...(input.category ? { category: input.category } : {}),
        },
        trace,
        authHeaders
      );
    },

    async storeMemory<T = unknown>(input: MemoryStoreInput, trace?: TraceContext): Promise<T> {
      assertScopeFence(input);
      const baseUrl = normalizeBaseUrl(config.memoryBaseUrl, 'Memory Brain');
      const authHeaders = config.memoryApiKey
        ? { authorization: `Bearer ${config.memoryApiKey}` }
        : undefined;
      return postSigned<T>(
        baseUrl,
        '/v1/memories/store',
        {
          content: input.content,
          scope: config.scope,
          workspaceId: config.workspaceId,
          userId: config.actorId,
          ...(input.category ? { category: input.category } : {}),
          ...(input.tags ? { tags: input.tags } : {}),
          ...(input.metadata ? { metadata: input.metadata } : {}),
        },
        trace,
        authHeaders
      );
    },
  };
}

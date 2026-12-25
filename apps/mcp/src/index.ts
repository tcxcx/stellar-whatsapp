import { createD1HarnessStore, type D1DatabaseLike } from '@stellar-whatsapp/db/d1';
import {
  createTraceContext,
  HARNESS_SIGNATURE_HEADER,
  injectTraceHeaders,
  signHmacPayload,
} from '@stellar-whatsapp/harness';
import { createRustMemoryClient } from '@stellar-whatsapp/intelligence';
import { createStellarRavenKnowledgeProvider } from '@stellar-whatsapp/stellar-raven';
import { app, createMcpApp } from './app';
import type { CatalogHttpBackend } from './catalog';
import {
  createEnvAudioTranscriber,
  createEnvMediaDocumentParser,
  type WorkersAiRunner,
} from './media';
import type { WorkerLoaderBinding } from './sandbox';

const DEFAULT_SERVICE_BINDING_HMAC_SECRET = 'dev-local-hmac-secret-change-in-production';

export interface ServiceBindingFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface McpWorkerEnv {
  readonly DB?: D1DatabaseLike;
  readonly API?: ServiceBindingFetcher;
  readonly MEMORY?: ServiceBindingFetcher;
  readonly RAMP?: ServiceBindingFetcher;
  readonly FX?: ServiceBindingFetcher;
  readonly APPROVAL?: ServiceBindingFetcher;
  readonly AI?: WorkersAiRunner;
  readonly MEMORY_API_KEY?: string;
  readonly MEMORY_HMAC_SECRET?: string;
  readonly CODE_LOADER?: WorkerLoaderBinding;
  readonly AUTH_SESSION_SECRET?: string;
  readonly HARNESS_HMAC_SECRET?: string;
  readonly POSTHOG_PROJECT_TOKEN?: string;
  readonly POSTHOG_HOST?: string;
  readonly ENVIRONMENT?: string;
  readonly STELLAR_RAVEN_OAUTH_TOKEN?: string;
  readonly STELLAR_RAVEN_MCP_URL?: string;
  readonly STELLAR_SOROBAN_RPC_URL?: string;
  readonly STELLAR_HORIZON_URL?: string;
  readonly STELLAR_NETWORK?: string;
  readonly ARC_RPC_URL?: string;
  readonly GOLDSKY_EDGE_API_KEY?: string;
  readonly APPROVAL_PUBLIC_URL?: string;
  readonly NEXT_PUBLIC_APP_URL?: string;
  readonly DIDIT_API_KEY?: string;
  readonly DIDIT_WORKFLOW_ID?: string;
  readonly DIDIT_CALLBACK_URL?: string;
  readonly RELOADLY_CLIENT_ID?: string;
  readonly RELOADLY_CLIENT_SECRET?: string;
  readonly RELOADLY_SANDBOX?: string;
  readonly STRIPE_SECRET_KEY?: string;
  readonly COINBASE_ONRAMP_APP_ID?: string;
  readonly COINBASE_ONRAMP_API_KEY?: string;
  readonly WHATSAPP_ACCESS_TOKEN?: string;
  readonly GOOGLE_API_KEY?: string;
  readonly GEMINI_API_KEY?: string;
  readonly OPENAI_API_KEY?: string;
}

export interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export function createServiceBindingHttpBackend(
  apiBinding: ServiceBindingFetcher,
  hmacSecret?: string
): CatalogHttpBackend {
  const resolvedSecret = hmacSecret?.trim() || DEFAULT_SERVICE_BINDING_HMAC_SECRET;

  return {
    async execute(input) {
      const rawBody = JSON.stringify({
        tool: input.tool,
        args: input.args,
        readOnly: input.readOnly,
      });
      const signed = await signHmacPayload(rawBody, resolvedSecret);
      const headers = injectTraceHeaders(createTraceContext(), {
        'content-type': 'application/json',
        [HARNESS_SIGNATURE_HEADER]: signed.header,
        'x-workspace-id': input.workspaceId,
        'x-actor-id': input.actorId,
        'x-harness-scope': input.scope,
      });

      const response = await apiBinding.fetch('https://api.internal/internal/codemode/execute', {
        method: 'POST',
        headers,
        body: rawBody,
      });

      const text = await response.text();
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new Error(`API service binding returned non-JSON response (${response.status}).`);
        }
      }

      if (typeof parsed === 'object' && parsed !== null && 'success' in parsed) {
        const envelope = parsed as {
          readonly success?: boolean;
          readonly data?: unknown;
          readonly error?: string | { readonly code?: string; readonly message?: string };
        };
        if (envelope.success === true && response.ok) {
          return envelope.data;
        }
        const message =
          typeof envelope.error === 'string'
            ? envelope.error
            : (envelope.error?.message ?? `API service binding failed (${response.status}).`);
        throw new Error(message);
      }

      if (!response.ok) {
        throw new Error(`API service binding request failed (${response.status}).`);
      }

      return parsed;
    },
  };
}

export { app, createMcpApp } from './app';
export * from './balances';
export * from './catalog';
export * from './media';
export * from './resources-prompts';
export * from './sandbox';
export * from './server';

export default {
  async fetch(
    request: Request,
    env?: McpWorkerEnv,
    ctx?: WorkerExecutionContext
  ): Promise<Response> {
    if (!env || Object.keys(env).length === 0) {
      return app.fetch(request);
    }

    const rustMemoryClient =
      env.MEMORY && env.MEMORY_API_KEY && env.MEMORY_HMAC_SECRET
        ? createRustMemoryClient({
            apiKey: env.MEMORY_API_KEY,
            hmacSecret: env.MEMORY_HMAC_SECRET,
            serviceBinding: env.MEMORY,
          })
        : undefined;

    const ravenToken = env.STELLAR_RAVEN_OAUTH_TOKEN?.trim() || undefined;
    const ravenEndpoint = env.STELLAR_RAVEN_MCP_URL?.trim() || undefined;
    const ravenProvider = ravenToken
      ? createStellarRavenKnowledgeProvider({
          bearerToken: ravenToken,
          ...(ravenEndpoint ? { endpoint: ravenEndpoint } : {}),
        })
      : undefined;

    const authSecret =
      env.AUTH_SESSION_SECRET?.trim() || env.HARNESS_HMAC_SECRET?.trim() || undefined;

    const googleApiKey = env.GOOGLE_API_KEY?.trim() || env.GEMINI_API_KEY?.trim() || undefined;
    const transcribeAudio = createEnvAudioTranscriber({
      whatsappAccessToken: env.WHATSAPP_ACCESS_TOKEN,
      googleApiKey,
      openaiApiKey: env.OPENAI_API_KEY,
      workersAi: env.AI,
    });
    const parseMediaDocument = createEnvMediaDocumentParser({
      whatsappAccessToken: env.WHATSAPP_ACCESS_TOKEN,
      googleApiKey,
      openaiApiKey: env.OPENAI_API_KEY,
    });

    const runtimeApp = createMcpApp({
      store: env.DB ? createD1HarnessStore(env.DB) : undefined,
      rustMemoryClient,
      httpBackend: env.API
        ? createServiceBindingHttpBackend(env.API, env.HARNESS_HMAC_SECRET)
        : undefined,
      rampService: env.RAMP,
      fxService: env.FX,
      approvalService: env.APPROVAL,
      transcribeAudio,
      parseMediaDocument,
      providers: {
        diditApiKey: env.DIDIT_API_KEY,
        diditWorkflowId: env.DIDIT_WORKFLOW_ID,
        diditCallbackUrl: env.DIDIT_CALLBACK_URL,
        reloadlyClientId: env.RELOADLY_CLIENT_ID,
        reloadlyClientSecret: env.RELOADLY_CLIENT_SECRET,
        reloadlySandbox: env.RELOADLY_SANDBOX === 'true',
        stripeSecretKey: env.STRIPE_SECRET_KEY,
        coinbaseOnrampAppId: env.COINBASE_ONRAMP_APP_ID,
        coinbaseOnrampApiKey: env.COINBASE_ONRAMP_API_KEY,
        approvalPublicUrl: env.APPROVAL_PUBLIC_URL,
        publicAppUrl: env.NEXT_PUBLIC_APP_URL,
        arcRpcUrl: env.ARC_RPC_URL,
        goldskyEdgeApiKey: env.GOLDSKY_EDGE_API_KEY,
      },
      workerLoader: env.CODE_LOADER,
      authSecret,
      requireAuth: Boolean(authSecret),
      hmacSecret: env.HARNESS_HMAC_SECRET,
      requireHmacOnInternal: Boolean(env.HARNESS_HMAC_SECRET),
      stellarNetwork:
        env.STELLAR_NETWORK === 'stellar-mainnet' ? 'stellar-mainnet' : 'stellar-testnet',
      sorobanRpcUrl: env.STELLAR_SOROBAN_RPC_URL,
      horizonUrl: env.STELLAR_HORIZON_URL,
      ravenProvider,
      ravenToken,
      ravenEndpoint,
      posthog: {
        projectToken: env.POSTHOG_PROJECT_TOKEN,
        host: env.POSTHOG_HOST,
        environment: env.ENVIRONMENT,
        waitUntil: ctx ? (p) => ctx.waitUntil(p) : undefined,
      },
    });

    return runtimeApp.fetch(request);
  },
};

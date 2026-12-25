import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runSyncCloudflareSecrets } from './sync-cloudflare-secrets';

export const DEFAULT_RAVEN_MCP_URL = 'https://raven.stellar.org/mcp';
const DEFAULT_CALLBACK_TIMEOUT_MS = 180_000;

export interface PkcePair {
  readonly verifier: string;
  readonly challenge: string;
  readonly state: string;
}

export interface RavenOAuthConfig {
  readonly resourceUrl: string;
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint: string;
  readonly scope: string;
}

export interface RavenTokenResponse {
  readonly accessToken: string;
  readonly tokenType: string;
  readonly expiresIn?: number;
  readonly scope?: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function assertHttpsUrl(raw: unknown, field: string): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(`Missing required OAuth URL "${field}".`);
  }
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== 'https:') {
    throw new Error(`OAuth endpoint "${field}" must use HTTPS.`);
  }
  return parsed.toString();
}

export async function createPkcePair(): Promise<PkcePair> {
  const verifierBytes = new Uint8Array(32);
  crypto.getRandomValues(verifierBytes);
  const verifier = toBase64Url(verifierBytes);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = toBase64Url(new Uint8Array(digest));
  const stateBytes = new Uint8Array(16);
  crypto.getRandomValues(stateBytes);
  const state = Array.from(stateBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return { verifier, challenge, state };
}

export async function discoverRavenOAuthConfig(input: {
  readonly resourceUrl?: string;
  readonly fetchImpl?: typeof fetch;
}): Promise<RavenOAuthConfig> {
  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);
  const resourceUrl = assertHttpsUrl(input.resourceUrl ?? DEFAULT_RAVEN_MCP_URL, 'resourceUrl');
  const parsedResource = new URL(resourceUrl);
  const resourceMetaPath =
    parsedResource.pathname === '/' ? '' : parsedResource.pathname.replace(/\/+$/, '');
  const protectedResourceUrl = `${parsedResource.origin}/.well-known/oauth-protected-resource${resourceMetaPath}`;

  const prRes = await fetchFn(protectedResourceUrl, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!prRes.ok) {
    throw new Error(`Failed to load Raven protected-resource metadata (HTTP ${prRes.status}).`);
  }
  const prJson = (await prRes.json()) as {
    readonly authorization_servers?: readonly string[];
    readonly scopes_supported?: readonly string[];
  };
  const authServer = assertHttpsUrl(prJson.authorization_servers?.[0], 'authorization_servers[0]');
  const authServerBase = authServer.replace(/\/+$/, '');

  const asRes = await fetchFn(`${authServerBase}/.well-known/oauth-authorization-server`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!asRes.ok) {
    throw new Error(`Failed to load Raven authorization-server metadata (HTTP ${asRes.status}).`);
  }
  const asJson = (await asRes.json()) as {
    readonly issuer?: string;
    readonly authorization_endpoint?: string;
    readonly token_endpoint?: string;
    readonly registration_endpoint?: string;
    readonly scopes_supported?: readonly string[];
    readonly code_challenge_methods_supported?: readonly string[];
  };

  if (
    Array.isArray(asJson.code_challenge_methods_supported) &&
    !asJson.code_challenge_methods_supported.includes('S256')
  ) {
    throw new Error('Raven authorization server does not advertise PKCE S256 support.');
  }

  const scopes = prJson.scopes_supported ?? asJson.scopes_supported ?? ['mcp'];
  return {
    resourceUrl,
    issuer: assertHttpsUrl(asJson.issuer ?? authServerBase, 'issuer'),
    authorizationEndpoint: assertHttpsUrl(asJson.authorization_endpoint, 'authorization_endpoint'),
    tokenEndpoint: assertHttpsUrl(asJson.token_endpoint, 'token_endpoint'),
    registrationEndpoint: assertHttpsUrl(asJson.registration_endpoint, 'registration_endpoint'),
    scope: scopes[0]?.trim() || 'mcp',
  };
}

export async function registerLoopbackClient(input: {
  readonly registrationEndpoint: string;
  readonly redirectUri: string;
  readonly clientName?: string;
  readonly fetchImpl?: typeof fetch;
}): Promise<{ readonly clientId: string }> {
  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);
  const res = await fetchFn(input.registrationEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: input.clientName ?? 'Pasillo Stellar WhatsApp CLI',
      redirect_uris: [input.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Dynamic OAuth client registration failed (HTTP ${res.status}).`);
  }
  const json = (await res.json()) as { readonly client_id?: string };
  const clientId = json.client_id?.trim();
  if (!clientId) {
    throw new Error('Dynamic OAuth client registration returned no client_id.');
  }
  return { clientId };
}

export function buildAuthorizationUrl(input: {
  readonly authorizationEndpoint: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly resourceUrl: string;
  readonly scope: string;
  readonly state: string;
  readonly codeChallenge: string;
}): string {
  const url = new URL(input.authorizationEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('scope', input.scope);
  url.searchParams.set('state', input.state);
  url.searchParams.set('code_challenge', input.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('resource', input.resourceUrl);
  return url.toString();
}

export async function exchangeAuthorizationCode(input: {
  readonly tokenEndpoint: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly resourceUrl: string;
  readonly code: string;
  readonly codeVerifier: string;
  readonly fetchImpl?: typeof fetch;
}): Promise<RavenTokenResponse> {
  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    code: input.code,
    code_verifier: input.codeVerifier,
    resource: input.resourceUrl,
  });

  const res = await fetchFn(input.tokenEndpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: body.toString(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`OAuth token exchange failed (HTTP ${res.status}).`);
  }
  const json = (await res.json()) as {
    readonly access_token?: string;
    readonly token_type?: string;
    readonly expires_in?: number;
    readonly scope?: string;
  };
  const accessToken = json.access_token?.trim();
  if (!accessToken) {
    throw new Error('OAuth token response did not include access_token.');
  }
  return {
    accessToken,
    tokenType: json.token_type?.trim() || 'Bearer',
    ...(typeof json.expires_in === 'number' ? { expiresIn: json.expires_in } : {}),
    ...(typeof json.scope === 'string' && json.scope.trim() ? { scope: json.scope.trim() } : {}),
  };
}

export function upsertDotEnvEntries(
  existingContent: string,
  entries: Readonly<Record<string, string>>
): string {
  const remaining = new Map<string, string>(Object.entries(entries));
  const lines = existingContent.length > 0 ? existingContent.split(/\r?\n/) : [];
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const updated = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const stripped = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trim()
      : trimmed;
    const eqIndex = stripped.indexOf('=');
    if (eqIndex <= 0) return line;
    const key = stripped.slice(0, eqIndex).trim();
    if (!remaining.has(key)) return line;
    const nextValue = remaining.get(key)!;
    remaining.delete(key);
    return `${key}=${nextValue}`;
  });

  if (remaining.size > 0) {
    if (updated.length > 0 && updated[updated.length - 1] !== '') {
      updated.push('');
    }
    for (const [key, value] of remaining.entries()) {
      updated.push(`${key}=${value}`);
    }
  }

  return `${updated.join('\n')}\n`;
}

async function waitForOAuthCallback(input: {
  readonly expectedState: string;
  readonly timeoutMs: number;
  readonly onReady: (redirectUri: string) => Promise<void>;
}): Promise<string> {
  let resolveCode!: (code: string) => void;
  let rejectCode!: (err: Error) => void;
  const codePromise = new Promise<string>((res, rej) => {
    resolveCode = res;
    rejectCode = rej;
  });

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname !== '/callback') {
        return new Response('Not found', { status: 404 });
      }
      const errParam = url.searchParams.get('error');
      if (errParam) {
        rejectCode(new Error(`Stellar Raven authorization declined: ${errParam}`));
        return new Response('Authorization declined. You may close this tab.', { status: 400 });
      }
      const state = url.searchParams.get('state');
      const code = url.searchParams.get('code')?.trim();
      if (!state || state !== input.expectedState) {
        rejectCode(new Error('OAuth state mismatch on loopback callback.'));
        return new Response('State mismatch. Close this tab and retry.', { status: 400 });
      }
      if (!code) {
        rejectCode(new Error('OAuth callback missing authorization code.'));
        return new Response('Missing authorization code.', { status: 400 });
      }
      resolveCode(code);
      return new Response('Stellar Raven authorized. Return to your terminal.', {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    },
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, rej) => {
    timer = setTimeout(() => {
      rej(
        new Error(`Timed out waiting for Stellar Raven OAuth callback after ${input.timeoutMs}ms.`)
      );
    }, input.timeoutMs);
  });

  try {
    const redirectUri = `http://127.0.0.1:${server.port}/callback`;
    await input.onReady(redirectUri);
    return await Promise.race([codePromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    server.stop(true);
  }
}

function tryOpenBrowser(url: string): void {
  const opener =
    process.platform === 'darwin' ? 'open' : process.platform === 'linux' ? 'xdg-open' : null;
  if (!opener) return;
  try {
    Bun.spawn([opener, url], { stdout: 'ignore', stderr: 'ignore' });
  } catch {}
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Usage: bun scripts/stellar-raven-auth.ts [--sync] [--no-open] [--env-file .env]');
    console.log(
      'Runs OAuth 2.1 PKCE login against https://raven.stellar.org/mcp, writes STELLAR_RAVEN_OAUTH_TOKEN to .env without printing it, and optionally syncs Cloudflare Worker secrets.'
    );
    process.exit(0);
  }

  const syncAfter = argv.includes('--sync');
  const noOpen = argv.includes('--no-open');
  const envArgIndex = argv.indexOf('--env-file');
  const envRelPath = envArgIndex >= 0 && argv[envArgIndex + 1] ? argv[envArgIndex + 1]! : '.env';
  const repoRoot = resolve(import.meta.dir, '..');
  const envPath = resolve(repoRoot, envRelPath);

  const config = await discoverRavenOAuthConfig({ resourceUrl: DEFAULT_RAVEN_MCP_URL });
  const pkce = await createPkcePair();
  let registeredClientId = '';
  let usedRedirectUri = '';

  const code = await waitForOAuthCallback({
    expectedState: pkce.state,
    timeoutMs: DEFAULT_CALLBACK_TIMEOUT_MS,
    async onReady(redirectUri) {
      usedRedirectUri = redirectUri;
      const client = await registerLoopbackClient({
        registrationEndpoint: config.registrationEndpoint,
        redirectUri,
      });
      registeredClientId = client.clientId;
      const authUrl = buildAuthorizationUrl({
        authorizationEndpoint: config.authorizationEndpoint,
        clientId: client.clientId,
        redirectUri,
        resourceUrl: config.resourceUrl,
        scope: config.scope,
        state: pkce.state,
        codeChallenge: pkce.challenge,
      });
      console.log('Open this URL to authorize Stellar Raven MCP:');
      console.log(authUrl);
      if (!noOpen) {
        tryOpenBrowser(authUrl);
      }
    },
  });

  const token = await exchangeAuthorizationCode({
    tokenEndpoint: config.tokenEndpoint,
    clientId: registeredClientId,
    redirectUri: usedRedirectUri,
    resourceUrl: config.resourceUrl,
    code,
    codeVerifier: pkce.verifier,
  });

  const currentEnv = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  const nextEnv = upsertDotEnvEntries(currentEnv, {
    STELLAR_RAVEN_MCP_URL: config.resourceUrl,
    STELLAR_RAVEN_OAUTH_TOKEN: token.accessToken,
  });
  writeFileSync(envPath, nextEnv, 'utf8');
  console.log(`Saved STELLAR_RAVEN_MCP_URL and STELLAR_RAVEN_OAUTH_TOKEN to ${envRelPath}.`);

  if (syncAfter) {
    const syncResult = await runSyncCloudflareSecrets({ repoRoot });
    process.exit(syncResult.ok ? 0 : 1);
  }
}

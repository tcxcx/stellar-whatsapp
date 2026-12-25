import { describe, expect, test } from 'bun:test';
import {
  buildAuthorizationUrl,
  createPkcePair,
  discoverRavenOAuthConfig,
  exchangeAuthorizationCode,
  registerLoopbackClient,
  upsertDotEnvEntries,
} from './stellar-raven-auth';

describe('stellar-raven-auth OAuth 2.1 PKCE helper', () => {
  test('generates S256 PKCE verifier, challenge, and random state', async () => {
    const pair = await createPkcePair();
    expect(pair.verifier.length).toBeGreaterThanOrEqual(43);
    expect(pair.challenge.length).toBe(43);
    expect(pair.state).toMatch(/^[0-9a-f]{32}$/);
    expect(pair.verifier).not.toBe(pair.challenge);
  });

  test('discovers RFC 9728 and authorization-server metadata, registers loopback client, and exchanges code', async () => {
    const seenUrls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seenUrls.push(url);
      if (url === 'https://raven.stellar.org/.well-known/oauth-protected-resource/mcp') {
        return Response.json({
          resource: 'https://raven.stellar.org/mcp',
          authorization_servers: ['https://raven.stellar.org'],
          scopes_supported: ['mcp'],
        });
      }
      if (url === 'https://raven.stellar.org/.well-known/oauth-authorization-server') {
        return Response.json({
          issuer: 'https://raven.stellar.org',
          authorization_endpoint: 'https://raven.stellar.org/authorize',
          token_endpoint: 'https://raven.stellar.org/token',
          registration_endpoint: 'https://raven.stellar.org/register',
          code_challenge_methods_supported: ['S256'],
          scopes_supported: ['mcp'],
        });
      }
      if (url === 'https://raven.stellar.org/register') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { redirect_uris?: string[] };
        expect(body.redirect_uris).toEqual(['http://127.0.0.1:49152/callback']);
        return Response.json({ client_id: 'client_raven_test' });
      }
      if (url === 'https://raven.stellar.org/token') {
        const params = new URLSearchParams(String(init?.body ?? ''));
        expect(params.get('grant_type')).toBe('authorization_code');
        expect(params.get('code')).toBe('auth_code_123');
        expect(params.get('code_verifier')).toBe('pkce_verifier_xyz');
        expect(params.get('resource')).toBe('https://raven.stellar.org/mcp');
        return Response.json({
          access_token: 'raven_tok_test_value',
          token_type: 'Bearer',
          expires_in: 3600,
          scope: 'mcp',
        });
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const config = await discoverRavenOAuthConfig({ fetchImpl });
    expect(config).toEqual({
      resourceUrl: 'https://raven.stellar.org/mcp',
      issuer: 'https://raven.stellar.org/',
      authorizationEndpoint: 'https://raven.stellar.org/authorize',
      tokenEndpoint: 'https://raven.stellar.org/token',
      registrationEndpoint: 'https://raven.stellar.org/register',
      scope: 'mcp',
    });

    const client = await registerLoopbackClient({
      registrationEndpoint: config.registrationEndpoint,
      redirectUri: 'http://127.0.0.1:49152/callback',
      fetchImpl,
    });
    expect(client.clientId).toBe('client_raven_test');

    const authUrl = new URL(
      buildAuthorizationUrl({
        authorizationEndpoint: config.authorizationEndpoint,
        clientId: client.clientId,
        redirectUri: 'http://127.0.0.1:49152/callback',
        resourceUrl: config.resourceUrl,
        scope: config.scope,
        state: 'state_abc',
        codeChallenge: 'challenge_123',
      })
    );
    expect(authUrl.searchParams.get('response_type')).toBe('code');
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('resource')).toBe('https://raven.stellar.org/mcp');

    const token = await exchangeAuthorizationCode({
      tokenEndpoint: config.tokenEndpoint,
      clientId: client.clientId,
      redirectUri: 'http://127.0.0.1:49152/callback',
      resourceUrl: config.resourceUrl,
      code: 'auth_code_123',
      codeVerifier: 'pkce_verifier_xyz',
      fetchImpl,
    });
    expect(token).toEqual({
      accessToken: 'raven_tok_test_value',
      tokenType: 'Bearer',
      expiresIn: 3600,
      scope: 'mcp',
    });
    expect(seenUrls).toHaveLength(4);
  });

  test('upsertDotEnvEntries updates existing keys in place and appends missing keys cleanly', () => {
    const existing = [
      '# Existing config',
      'STELLAR_NETWORK=stellar-testnet',
      'STELLAR_RAVEN_OAUTH_TOKEN=',
      'OTHER_KEY=keep_me',
      '',
    ].join('\n');

    const next = upsertDotEnvEntries(existing, {
      STELLAR_RAVEN_MCP_URL: 'https://raven.stellar.org/mcp',
      STELLAR_RAVEN_OAUTH_TOKEN: 'tok_new_value',
    });

    expect(next).toBe(
      [
        '# Existing config',
        'STELLAR_NETWORK=stellar-testnet',
        'STELLAR_RAVEN_OAUTH_TOKEN=tok_new_value',
        'OTHER_KEY=keep_me',
        '',
        'STELLAR_RAVEN_MCP_URL=https://raven.stellar.org/mcp',
        '',
      ].join('\n')
    );
  });
});

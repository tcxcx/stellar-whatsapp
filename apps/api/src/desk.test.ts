import { expect, test } from 'bun:test';
import { createD1HarnessStore, ensureD1Schema } from '@stellar-whatsapp/db';
import { createSqliteBackedD1Shim } from '../../../packages/db/src/d1-test-shim';
import { createApiApp } from './app';
import { signServiceRequest } from './service-auth';
import { walletLoginIssuer, walletSessionConfig } from './wallet-session';

const now = () => new Date();

test('the signed desk resolves a live operator from a WhatsApp session and rechecks access on each read', async () => {
  const { d1, sqlite, close } = createSqliteBackedD1Shim();
  try {
    await ensureD1Schema(d1);
    const store = createD1HarnessStore(d1);
    const origin = 'https://wallet.example';
    const secret = 'fixture-hmac';
    const env = {
      DB: d1,
      PASILLO_WALLET_ORIGIN: origin,
      HARNESS_HMAC_SECRET: secret,
      STELLAR_NETWORK: 'stellar-testnet',
    };
    const app = createApiApp({ store, liveRpc: false, now });
    const user = {
      customerId: 'operator',
      workspaceId: 'branch',
      whatsappUserId: '15550100033',
      displayName: 'Customer',
    };
    await store.upsertCustomerWallet({
      ...user,
      stellarNetwork: 'stellar-testnet',
      stellarAddress: '',
      stellarDeployed: false,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      passkeyCredentialId: 'cred',
      passkeyPublicKeySpki: 'spki',
      passkeyRpId: 'wallet.example',
      passkeyCounter: 0,
      holdings: [],
    });
    const code = await walletLoginIssuer(
      walletSessionConfig(env)!,
      store,
      now
    )({ ...user, messageId: 'login-1' });
    const login = await app.request(
      '/v1/wallet/session',
      {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      },
      env
    );
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const getDesk = async (path = '/v1/desk', auth = cookie) => {
      const request = await signServiceRequest(
        new Request(origin + path, { headers: { cookie: auth } }),
        secret
      );
      return app.fetch(request, env);
    };
    expect((await app.request('/v1/desk', { headers: { cookie } }, env)).status).toBe(401);
    expect((await getDesk('/v1/desk/session', '')).status).toBe(401);
    const otherNetwork = await app.fetch(
      await signServiceRequest(
        new Request(origin + '/v1/desk/session', { headers: { cookie } }),
        secret
      ),
      { ...env, STELLAR_NETWORK: 'stellar-mainnet' }
    );
    expect(otherNetwork.status).toBe(401);
    expect((await getDesk()).status).toBe(403);
    await store.ensurePersonalWorkspace(user);
    const ownMessage = { recipientWaId: '15550100004', body: 'Approved text' };
    await Promise.all(
      [user.customerId, 'another'].map((createdByUserId) =>
        store.stageApproval({
          workspaceId: user.workspaceId,
          createdByUserId,
          actionType: 'whatsapp.send_message',
          summary: 'Draft by ' + createdByUserId,
          amountCents: 0,
          payload: { ...ownMessage, hiddenField: 'private-key' },
          sourceChannel: 'web',
        })
      )
    );
    const minimal = await getDesk('/v1/desk/session');
    expect(minimal.status).toBe(200);
    expect(await minimal.json()).toEqual({
      actorId: 'operator',
      workspaceId: 'branch',
      role: 'owner',
      expiresAt: expect.any(String),
    });
    const result = await getDesk();
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toContain('no-store');
    const data = await result.json();
    expect(data).toMatchObject({
      workspace: { id: 'branch' },
      approvals: [{ summary: 'Draft by operator', payload: ownMessage }],
    });
    expect(JSON.stringify(data)).not.toContain('private-key');
    expect(JSON.stringify(data)).not.toContain('Draft by another');
    expect((await getDesk('/v1/desk/events')).status).toBe(503);
    const socket = Object.assign(new EventTarget(), {
      accepted: false,
      closed: false,
      accept() {
        this.accepted = true;
      },
      close() {
        this.closed = true;
      },
    });
    const room = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (request: Request) => {
          expect(request.headers.get('cookie')).toBeNull();
          return Object.assign(new Response(null), { webSocket: socket });
        },
      }),
    };
    const events = await app.fetch(
      await signServiceRequest(
        new Request(origin + '/v1/desk/events', { headers: { cookie } }),
        secret
      ),
      { ...env, WALLET_EVENTS: room }
    );
    expect(socket.accepted).toBe(true);
    expect(events.headers.get('content-type')).toContain('text/event-stream');
    const reader = events.body!.getReader();
    socket.dispatchEvent(new MessageEvent('message', { data: 'secret-should-not-be-forwarded' }));
    socket.dispatchEvent(new MessageEvent('message', { data: 'changed' }));
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: changed\n\n');
    await reader.cancel();
    expect(socket.closed).toBe(true);
    const checkRole = async (role: string, status: number) => {
      sqlite
        .query('UPDATE workspace_members SET role = ? WHERE user_id = ?')
        .run(role, user.customerId);
      expect((await getDesk()).status).toBe(status);
    };
    await checkRole('viewer', 403);
    await checkRole('member', 403);
    await checkRole('admin', 200);
    expect(
      (
        await app.request(
          '/v1/wallet/session',
          { method: 'DELETE', headers: { origin, cookie } },
          env
        )
      ).status
    ).toBe(200);
    expect((await getDesk()).status).toBe(401);
  } finally {
    close();
  }
});

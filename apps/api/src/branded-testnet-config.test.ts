import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  ensureD1Schema,
  type CustomerWalletRecord,
} from '@stellar-whatsapp/db';
import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { createSqliteBackedD1Shim } from '../../../packages/db/src/d1-test-shim';
import { createApiApp, type ApiWorkerEnv } from './app';
import { createWalletApprovalApp } from './approval/routes';
import { approvalOrigin, relyingPartyId } from './public-origin';
import { checkWalletAccountDeletion } from './wallet/delete-account';

interface WranglerConfig {
  readonly name: string;
  readonly main: string;
  readonly workers_dev?: boolean;
  readonly preview_urls?: boolean;
  readonly routes?: readonly unknown[];
  readonly custom_domains?: readonly unknown[];
  readonly vars: Record<string, unknown>;
  readonly ratelimits?: readonly { readonly name: string; readonly namespace_id: string }[];
  readonly durable_objects?: {
    readonly bindings: readonly {
      readonly name: string;
      readonly class_name: string;
      readonly script_name?: string;
    }[];
  };
  readonly d1_databases?: readonly {
    readonly binding: string;
    readonly database_name: string;
    readonly database_id: string;
    readonly migrations_dir?: string;
  }[];
  readonly services?: readonly { readonly binding: string; readonly service: string }[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEGACY_D1_ID = 'c1d4d869-c7a4-42a9-b35c-77184ca8d49b';
const LEGACY_RP_ID = 'stellar-whatsapp-approval.tomas-cordero-esp.workers.dev';
const BRANDED_ORIGIN = 'https://api.pasillo.link';
const BRANDED_RP_ID = 'api.pasillo.link';

async function loadWranglerConfig(filename: string): Promise<WranglerConfig> {
  const text = await Bun.file(resolve(import.meta.dir, '..', filename)).text();
  return Bun.JSONC.parse(text) as WranglerConfig;
}

function makeWallet(passkeyRpId: string): CustomerWalletRecord {
  const now = '2026-12-30T00:00:00.000Z';
  return {
    customerId: 'cust_isolation_test',
    workspaceId: 'ws_isolation_test',
    whatsappUserId: '15550100123',
    displayName: 'Isolation Test',
    stellarNetwork: 'stellar-testnet',
    stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: '',
    arcDeployed: false,
    passkeyCredentialId: 'cred_test_1',
    passkeyPublicKeySpki: 'spki_test_1',
    passkeyRpId,
    passkeyCounter: 0,
    holdings: [],
    locale: 'en',
    onchainPolicy: {},
    createdAt: now,
    updatedAt: now,
  };
}

describe('branded testnet isolated Worker config', () => {
  test('leaves the legacy Worker config untouched and isolates the branded testnet config', async () => {
    const legacy = await loadWranglerConfig('wrangler.jsonc');
    const branded = await loadWranglerConfig('wrangler.api-pasillo-testnet.jsonc');

    expect(legacy.name).toBe('stellar-whatsapp-api');
    expect(legacy.d1_databases?.[0]?.database_name).toBe('stellar-whatsapp-db');
    expect(legacy.d1_databases?.[0]?.database_id).toBe(LEGACY_D1_ID);
    expect(legacy.services).toEqual([{ binding: 'MEMORY', service: 'stellar-whatsapp-memory' }]);

    expect(branded.name).toBe('pasillo-api-testnet');
    expect(branded.name).not.toBe(legacy.name);
    expect(branded.name).not.toBe('stellar-whatsapp-approval');
    expect(branded.workers_dev).toBe(false);
    expect(branded.preview_urls).toBe(false);
    expect(branded.routes).toBeUndefined();
    expect(branded.custom_domains).toBeUndefined();
    expect(branded.services).toBeUndefined();

    const db = branded.d1_databases?.[0];
    expect(db?.binding).toBe('DB');
    expect(db?.database_name).toBe('pasillo-api-testnet-db');
    expect(db?.database_id).not.toBe(LEGACY_D1_ID);
    expect(UUID_RE.test(db?.database_id ?? '')).toBe(false);
    expect(db?.database_id).toContain('INVALID-PLACEHOLDER');

    const legacyLimit = legacy.ratelimits?.[0]?.namespace_id;
    const brandedLimit = branded.ratelimits?.[0]?.namespace_id;
    expect(brandedLimit).toBe('7282');
    expect(brandedLimit).not.toBe(legacyLimit);

    for (const binding of branded.durable_objects?.bindings ?? []) {
      expect(binding.script_name).toBeUndefined();
    }
  });

  test('pins testnet endpoints and exact api.pasillo.link provisional RP without legacy WhatsApp coupling', async () => {
    const branded = await loadWranglerConfig('wrangler.api-pasillo-testnet.jsonc');
    const vars = branded.vars as ApiWorkerEnv;

    expect(vars.ENVIRONMENT).toBe('production');
    expect(vars.STELLAR_NETWORK).toBe('stellar-testnet');
    expect(vars.STELLAR_SOROBAN_RPC_URL).toBe('https://soroban-testnet.stellar.org');
    expect(vars.STELLAR_HORIZON_URL).toBe('https://horizon-testnet.stellar.org');
    expect(vars.OZ_CHANNELS_BASE_URL).toBe('https://channels.openzeppelin.com/testnet');
    expect(vars.ARC_RPC_URL).toBe('https://rpc.testnet.arc.io');
    expect(vars.PASILLO_WHATSAPP_NUMBER).toBeUndefined();

    expect(vars.APPROVAL_ORIGIN).toBe(BRANDED_ORIGIN);
    expect(vars.PASILLO_WALLET_ORIGIN).toBe(BRANDED_ORIGIN);
    expect(vars.APPROVAL_PUBLIC_URL).toBe(BRANDED_ORIGIN);
    expect(vars.NEXT_PUBLIC_APP_URL).toBe(BRANDED_ORIGIN);
    expect(vars.APPROVAL_RP_ID).toBe(BRANDED_RP_ID);

    const origin = approvalOrigin(vars);
    expect(origin).toBe(BRANDED_ORIGIN);
    expect(relyingPartyId(origin, vars.APPROVAL_RP_ID)).toBe(BRANDED_RP_ID);
  });

  test('enforces api.pasillo.link origin and RP boundaries without touching legacy passkeys or memory', async () => {
    const branded = await loadWranglerConfig('wrangler.api-pasillo-testnet.jsonc');
    const { d1, sqlite } = createSqliteBackedD1Shim();
    try {
      await ensureD1Schema(d1);
      const store = createD1HarnessStore(d1);
      const brandedWallet = makeWallet(BRANDED_RP_ID);
      await store.createWorkspace({
        id: brandedWallet.workspaceId,
        name: 'Isolation Test',
        ownerUserId: brandedWallet.customerId,
      });
      await store.upsertCustomerWallet(brandedWallet);

      const env: ApiWorkerEnv = {
        ...(branded.vars as ApiWorkerEnv),
        DB: d1,
        REQUEST_LIMITS: {
          async limit() {
            return { success: true };
          },
        },
        AUTH_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
      };

      const approval = createWalletApprovalApp({ store: createMemoryHarnessStore() });
      expect(approval.passkeyMatchesSite(makeWallet(LEGACY_RP_ID), BRANDED_ORIGIN, env)).toBe(
        false
      );
      expect(approval.passkeyMatchesSite(brandedWallet, BRANDED_ORIGIN, env)).toBe(true);

      const api = createApiApp({ store, liveRpc: false });
      const legacyOriginRes = await api.request(
        '/v1/wallet/actions',
        {
          method: 'POST',
          headers: { origin: `https://${LEGACY_RP_ID}` },
        },
        env
      );
      expect(legacyOriginRes.status).toBe(403);
      expect(await legacyOriginRes.json()).toEqual({ ok: false, code: 'INVALID_ORIGIN' });

      const legacyApiOriginRes = await api.request(
        '/v1/wallet/actions',
        {
          method: 'POST',
          headers: { origin: 'https://stellar-whatsapp-api.tomas-cordero-esp.workers.dev' },
        },
        env
      );
      expect(legacyApiOriginRes.status).toBe(403);
      expect(await legacyApiOriginRes.json()).toEqual({ ok: false, code: 'INVALID_ORIGIN' });

      const configRes = await api.request('/v1/pasillo/config', { method: 'GET' }, env);
      expect(configRes.status).toBe(200);
      expect(await configRes.json()).toEqual({ ok: true, whatsappNumber: null });

      const deletion = await checkWalletAccountDeletion({
        db: d1,
        wallet: brandedWallet,
        env,
        passkeyMatchesSite: true,
        money: async () => [],
        memoryClient: null,
        now: new Date('2026-12-30T00:00:00.000Z'),
      });
      expect(deletion.eligible).toBe(false);
      expect(deletion.blockers.map((blocker) => blocker.code)).toContain('MEMORY_UNAVAILABLE');
    } finally {
      sqlite.close();
    }
  });
});

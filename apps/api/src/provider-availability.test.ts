import { test, expect } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { ProviderNotConfiguredError } from '@stellar-whatsapp/intelligence';
import { listStellarYieldVaults } from '@stellar-whatsapp/wallet-stellar';
import { savingsTerms } from './savings';

test('savings without a relay retain the configuration error boundary', async () => {
  const store = createMemoryHarnessStore();
  const wallet = await store.upsertCustomerWallet({
    customerId: 'holder',
    workspaceId: 'team',
    whatsappUserId: null,
    displayName: null,
    stellarAddress: '',
    arcAddress: '',
    stellarDeployed: false,
    arcDeployed: false,
    holdings: [],
    stellarNetwork: 'stellar-testnet',
    arcNetwork: 'arc-testnet',
    passkeyCredentialId: 'key',
    passkeyPublicKeySpki: 'spki',
    passkeyRpId: 'example.test',
    passkeyCounter: 0,
  });
  const [vault] = listStellarYieldVaults('stellar-testnet');
  expect(vault).toBeDefined();
  await expect(savingsTerms(wallet, vault!, 'deposit', 200, {})).rejects.toBeInstanceOf(
    ProviderNotConfiguredError
  );
});

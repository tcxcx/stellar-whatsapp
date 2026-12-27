import { test, expect } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { ProviderNotConfiguredError } from '@stellar-whatsapp/intelligence';
import { listStellarYieldVaults } from '@stellar-whatsapp/wallet-stellar';
import { savingsTerms } from './savings';
import { createLiveCctpBridgeAdapter } from './fx/stablefx/cctp-receipt';

test('disabled savings and destination submitters retain the configuration error boundary', async () => {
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
  const bridge = createLiveCctpBridgeAdapter({ irisApiBaseUrl: 'https://example.invalid' });
  for (const direction of ['stellar_to_arc_fx', 'arc_fx_to_stellar'] as const) {
    expect(bridge.canMint?.(direction)).toBe(false);
    await expect(
      bridge.mintDestination({
        conversionId: 'payment',
        direction,
        chainId: 5042002,
        attestationHash: '',
        destinationAddress: '',
        cctpForwarderAddress: '',
        amountUsdc: '1',
      })
    ).rejects.toBeInstanceOf(ProviderNotConfiguredError);
  }
});

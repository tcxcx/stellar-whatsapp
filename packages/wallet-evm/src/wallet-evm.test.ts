import { describe, expect, test } from 'bun:test';
import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import {
  assertSafeEvmConfiguration,
  buildCctpV2StellarBridgePlan,
  createEvmWalletAdapter,
  EVM_PINNED_CONTRACTS,
} from './index';

describe('@stellar-whatsapp/wallet-evm', () => {
  test('blocks Safe7579 + WebAuthn collision and superseded BufiSessionKeyPlugin', () => {
    expect(() =>
      assertSafeEvmConfiguration({
        engine: 'safe-v1.4.1-passkey',
        useErc7579Launchpad: true,
      })
    ).toThrow('SECURITY_BLOCK');

    expect(() =>
      assertSafeEvmConfiguration({
        engine: 'circle-msca',
        sessionKeyPluginAddress: EVM_PINNED_CONTRACTS.circleMsca.bufiSessionKeyPluginSuperseded,
      })
    ).toThrow('SECURITY_BLOCK');
  });

  test('builds CCTP v2 Arc (Domain 26) <-> Stellar (Domain 27) plan with CctpForwarder invariant and 6<->7 decimal scaling', () => {
    const plan = buildCctpV2StellarBridgePlan({
      direction: 'evm_to_stellar',
      evmNetwork: 'arc-testnet',
      stellarNetwork: 'stellar-testnet',
      amountUsdcMinor6: '200000000',
      stellarRecipientStrkey: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    });

    expect(plan.sourceDomain).toBe(26);
    expect(plan.destinationDomain).toBe(27);
    expect(plan.mintRecipient).toBe(EVM_PINNED_CONTRACTS.cctpV2.stellarTestnet.cctpForwarder);
    expect(plan.destinationCaller).toBe(EVM_PINNED_CONTRACTS.cctpV2.stellarTestnet.cctpForwarder);
    expect(plan.stellarAmountMinor7Decimals).toBe('2000000000');
    expect(plan.tokenMessenger).toBe(EVM_PINNED_CONTRACTS.cctpV2.evmTestnet.tokenMessengerV2);

    expect(() =>
      buildCctpV2StellarBridgePlan({
        direction: 'evm_to_stellar',
        evmNetwork: 'arc-testnet',
        stellarNetwork: 'stellar-mainnet',
        amountUsdcMinor6: '200000000',
        stellarRecipientStrkey: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
      })
    ).toThrow('matching testnet or mainnet');
  });

  test('creates Circle MSCA account on Arc Testnet and prepares + simulates UserOp', async () => {
    const adapter = createEvmWalletAdapter({ engine: 'circle-msca', mode: 'deterministic' });
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const account = await adapter.createAccount({
      customerId: 'cust_ana',
      network: 'arc-testnet',
      passkey: {
        credentialId: 'cred_arc_1',
        publicKeySpkiBase64Url: spki,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-24T20:00:00.000Z',
      },
    });
    expect(account.address).toMatch(/^0x[0-9a-f]{40}$/);
    expect(account.codeHashOrWasmHash).toBe(EVM_PINNED_CONTRACTS.circleMsca.proxyRuntimeCodeHash);

    const prepared = await adapter.prepareTransaction({
      account,
      intent: {
        intentId: 'wint_arc_1',
        customerId: 'cust_ana',
        lane: 'customer_self_custody',
        actionKind: 'cross_chain_cctp_rebalance',
        family: 'evm',
        network: 'arc-testnet',
        walletAddress: account.address,
        asset: 'USDC',
        assetDecimals: 6,
        recipientAddress: EVM_PINNED_CONTRACTS.cctpV2.evmTestnet.tokenMessengerV2,
        beneficiaryId: 'self_stellar',
        amountMinor: '200000000',
        feeMinor: '0',
        displayCurrency: 'USD',
        displayAmountCents: 20_000,
        displayFeeCents: 0,
        nonce: 'arc_n_1',
        expiresAt: '2026-12-25T20:00:00.000Z',
        createdAt: '2026-12-24T20:00:00.000Z',
      },
    });
    const sim = await adapter.simulateTransaction({ prepared });
    expect(sim.ok).toBe(true);
    expect(sim.sponsorAbsorbsGas).toBe(true);
  });
});

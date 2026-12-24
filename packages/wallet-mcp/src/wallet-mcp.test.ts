import { describe, expect, test } from 'bun:test';
import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import {
  createStellarWalletAdapter,
  STELLAR_PINNED_CONTRACTS,
} from '@stellar-whatsapp/wallet-stellar';
import { createWalletMcpExecutor } from './index';

describe('@stellar-whatsapp/wallet-mcp', () => {
  test('blocks arbitrary contract calls, simulates remittances, and returns fiat-only WhatsApp CTA cards', async () => {
    const stellarAdapter = createStellarWalletAdapter({ mode: 'deterministic' });
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const account = await stellarAdapter.createAccount({
      customerId: 'cust_ana',
      network: 'stellar-testnet',
      passkey: {
        credentialId: 'cred_mcp_1',
        publicKeySpkiBase64Url: spki,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-24T20:00:00.000Z',
      },
    });

    const executor = createWalletMcpExecutor({
      stellarAdapter,
      approvalBaseUrl: 'https://approve.pasillo.app',
      getCustomerAccount: async () => account,
      getPolicyForCustomer: async () => ({
        maxSingleTransferCents: 100_000,
        maxDailyVolumeCents: 250_000,
        dailySpentCents: 0,
        requirePasskeyAboveCents: 5_000,
        allowedNetworks: ['stellar-testnet'],
      }),
      mintApprovalLink: async ({ prepared }) => ({
        intentId: prepared.intent.intentId,
        approvalUrl: `https://approve.pasillo.app/approve/${prepared.intent.intentId}?token=one_time_tok`,
      }),
      resolveTreasuryHubAddress: () => STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
    });

    await expect(executor.execute('wallet.call_contract', {}, { readOnly: false })).rejects.toThrow(
      'SECURITY_BLOCK'
    );

    await expect(
      executor.execute(
        'wallet.prepare_remittance',
        {
          customerId: 'cust_ana',
          beneficiaryId: 'ben_mama',
          recipientName: 'tu mamá',
          bankName: 'Produbanco',
          sendAmountCents: 20_000,
        },
        { readOnly: true }
      )
    ).rejects.toThrow('read-only');

    const bal = await executor.execute(
      'wallet.get_fiat_balance',
      { customerId: 'cust_ana' },
      { readOnly: true }
    );
    expect(bal['totalAvailableCents']).toBe(50_000);

    const prepared = await executor.execute(
      'wallet.prepare_remittance',
      {
        customerId: 'cust_ana',
        beneficiaryId: 'ben_mama',
        recipientName: 'tu mamá',
        bankName: 'Produbanco',
        destinationCity: 'Quito, Ecuador',
        sendAmountCents: 20_000,
        sendCurrency: 'USD',
        locale: 'es',
      },
      { readOnly: false }
    );
    expect(prepared['simulatedOk']).toBe(true);
    expect(prepared['requiresPasskey']).toBe(true);
    expect(prepared['feeCents']).toBe(80);
    expect(prepared['receiveAmountCents']).toBe(19_920);
    expect(String(prepared['approvalUrl'])).toContain('/approve/');
  });
});

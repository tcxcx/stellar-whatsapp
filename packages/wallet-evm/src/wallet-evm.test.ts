import { describe, expect, test } from 'bun:test';
import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import {
  assertSafeEvmConfiguration,
  buildArcDepositForBurnWithHookArgs,
  buildCctpV2StellarBridgePlan,
  createEvmWalletAdapter,
  decodeStellarCctpForwarderHookData,
  decodeStellarContractStrkeyToBytes32,
  encodeStellarCctpForwarderHookData,
  EVM_PINNED_CONTRACTS,
  pollIrisCctpV2Attestation,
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

  test('encodes and decodes exact 88-byte Circle Stellar CctpForwarder binary hookData', () => {
    const recipient = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const hookData = encodeStellarCctpForwarderHookData(recipient);

    expect(hookData.startsWith('0x')).toBe(true);
    expect(hookData.length).toBe(2 + 88 * 2);
    expect(hookData.slice(2, 50)).toBe('00'.repeat(24));
    expect(hookData.slice(50, 58)).toBe('00000000');
    expect(hookData.slice(58, 66)).toBe('00000038');

    const decoded = decodeStellarCctpForwarderHookData(hookData);
    expect(decoded).toEqual({
      version: 0,
      recipientStrkey: recipient,
    });

    const classicRecipient = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    expect(
      decodeStellarCctpForwarderHookData(encodeStellarCctpForwarderHookData(classicRecipient))
    ).toEqual({
      version: 0,
      recipientStrkey: classicRecipient,
    });

    expect(() => encodeStellarCctpForwarderHookData('invalid')).toThrow('Stellar strkey');
    expect(() => decodeStellarCctpForwarderHookData(`0x${'00'.repeat(86)}`)).toThrow('too short');
  });

  test('builds CCTP v2 Arc (Domain 26) <-> Stellar (Domain 27) plan with binary CctpForwarder hookData and depositForBurnWithHook args', () => {
    const recipient = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const plan = buildCctpV2StellarBridgePlan({
      direction: 'evm_to_stellar',
      evmNetwork: 'arc-testnet',
      stellarNetwork: 'stellar-testnet',
      amountUsdcMinor6: '200000000',
      stellarRecipientStrkey: recipient,
    });

    expect(plan.sourceDomain).toBe(26);
    expect(plan.destinationDomain).toBe(27);
    expect(plan.mintRecipient).toBe(EVM_PINNED_CONTRACTS.cctpV2.stellarTestnet.cctpForwarder);
    expect(plan.destinationCaller).toBe(EVM_PINNED_CONTRACTS.cctpV2.stellarTestnet.cctpForwarder);
    expect(plan.finalRecipientStrkey).toBe(recipient);
    expect(plan.stellarAmountMinor7Decimals).toBe('2000000000');
    expect(plan.tokenMessenger).toBe(EVM_PINNED_CONTRACTS.cctpV2.evmTestnet.tokenMessengerV2);
    expect(plan.hookData).toBe(encodeStellarCctpForwarderHookData(recipient));

    const args = buildArcDepositForBurnWithHookArgs(plan);
    const expectedForwarderBytes32 =
      '0x3de86ac50b47eaf2840fe23e48179551660fd1072fba6f445d4a6bd7af4ab93e';
    expect(args.amount).toBe(200_000_000n);
    expect(args.destinationDomain).toBe(27);
    expect(args.mintRecipientBytes32).toBe(expectedForwarderBytes32);
    expect(args.destinationCallerBytes32).toBe(expectedForwarderBytes32);
    expect(args.mintRecipientBytes32).toBe(args.destinationCallerBytes32);
    expect(args.burnToken).toBe(EVM_PINNED_CONTRACTS.networks['arc-testnet'].usdcAddress);
    expect(args.maxFee).toBe(0n);
    expect(args.minFinalityThreshold).toBe(1000);
    expect(args.hookData).toBe(encodeStellarCctpForwarderHookData(recipient));

    expect(() =>
      decodeStellarContractStrkeyToBytes32(
        'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSA'
      )
    ).toThrow('CRC16-XMODEM');

    expect(() =>
      buildCctpV2StellarBridgePlan({
        direction: 'evm_to_stellar',
        evmNetwork: 'arc-testnet',
        stellarNetwork: 'stellar-mainnet',
        amountUsdcMinor6: '200000000',
        stellarRecipientStrkey: recipient,
      })
    ).toThrow('matching testnet or mainnet');
  });

  test('polls Circle Iris v2 attestation across pending_confirmations until complete and fails cleanly on HTTP or timeout errors', async () => {
    const requestedUrls: string[] = [];
    let attempt = 0;
    const mockFetch = (async (url: string | URL | Request) => {
      requestedUrls.push(String(url));
      attempt += 1;
      if (attempt === 1) {
        return new Response(
          JSON.stringify({ error: 'Message not found for provided parameters' }),
          {
            status: 404,
            headers: { 'content-type': 'application/json' },
          }
        );
      }
      if (attempt < 3) {
        return new Response(
          JSON.stringify({
            messages: [
              {
                status: 'pending_confirmations',
                message: '0x1234',
                attestation: 'PENDING',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          messages: [
            {
              status: 'complete',
              message: '0xdeadbeef',
              attestation: '0xcafebabe',
              eventNonce: '0x0000000000000001',
              sourceDomain: 26,
              destinationDomain: 27,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const txHash = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const result = await pollIrisCctpV2Attestation({
      irisApiBaseUrl: EVM_PINNED_CONTRACTS.cctpV2.irisSandboxUrl,
      sourceDomain: 26,
      transactionHash: txHash,
      maxAttempts: 5,
      intervalMs: 0,
      fetchImpl: mockFetch,
    });

    expect(attempt).toBe(3);
    expect(requestedUrls[0]).toBe(
      `${EVM_PINNED_CONTRACTS.cctpV2.irisSandboxUrl}/v2/messages/26?transactionHash=${encodeURIComponent(txHash)}`
    );
    expect(result).toEqual({
      status: 'complete',
      message: '0xdeadbeef',
      attestation: '0xcafebabe',
      eventNonce: '0x0000000000000001',
      sourceDomain: 26,
      destinationDomain: 27,
    });

    const failingFetch = (async () =>
      new Response('upstream unavailable', { status: 503 })) as unknown as typeof fetch;
    await expect(
      pollIrisCctpV2Attestation({
        irisApiBaseUrl: EVM_PINNED_CONTRACTS.cctpV2.irisSandboxUrl,
        sourceDomain: 26,
        transactionHash: txHash,
        maxAttempts: 2,
        intervalMs: 0,
        fetchImpl: failingFetch,
      })
    ).rejects.toThrow('HTTP 503');

    const alwaysPendingFetch = (async () =>
      new Response(
        JSON.stringify({
          messages: [
            { status: 'pending_confirmations', message: '0x1234', attestation: 'PENDING' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as unknown as typeof fetch;
    await expect(
      pollIrisCctpV2Attestation({
        irisApiBaseUrl: EVM_PINNED_CONTRACTS.cctpV2.irisSandboxUrl,
        sourceDomain: 26,
        transactionHash: txHash,
        maxAttempts: 2,
        intervalMs: 0,
        fetchImpl: alwaysPendingFetch,
      })
    ).rejects.toThrow('Timed out waiting for Circle Iris v2 attestation');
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

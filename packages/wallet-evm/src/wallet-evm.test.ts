import { describe, expect, test } from 'bun:test';
import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import { decodeFunctionData } from 'viem';
import {
  assertSafeEvmConfiguration,
  buildArcDepositForBurnWithHookArgs,
  buildCctpV2StellarBridgePlan,
  createEvmWalletAdapter,
  decodeStellarCctpForwarderHookData,
  decodeStellarContractStrkeyToBytes32,
  encodeReceiveMessageCalldata,
  encodeStellarCctpForwarderHookData,
  EVM_PINNED_CONTRACTS,
  GOLDSKY_EDGE_BALANCES_URL,
  MESSAGE_TRANSMITTER_V2_ABI,
  pollIrisCctpV2Attestation,
  readArcBalancesViaGoldskyEdge,
  readArcErc20Balance,
  readArcMulticurrencyBalances,
  submitArcReceiveMessage,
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

  test('encodes MessageTransmitterV2.receiveMessage calldata with viem and validates sponsor key without leaking it', async () => {
    const message = '0xdeadbeef01020304' as const;
    const attestation = '0xcafebabe05060708' as const;
    const calldata = encodeReceiveMessageCalldata({ message, attestation });

    expect(calldata.startsWith('0x57ecfd28')).toBe(true);
    const decoded = decodeFunctionData({
      abi: MESSAGE_TRANSMITTER_V2_ABI,
      data: calldata,
    });
    expect(decoded.functionName).toBe('receiveMessage');
    expect(decoded.args).toEqual([message, attestation]);

    expect(() =>
      encodeReceiveMessageCalldata({
        message: '0x123' as `0x${string}`,
        attestation,
      })
    ).toThrow('Invalid message');

    const bogusKey = '0xdeadbeef_not_a_real_key' as `0x${string}`;
    let caughtMessage = '';
    try {
      await submitArcReceiveMessage({
        network: 'arc-testnet',
        message,
        attestation,
        sponsorPrivateKey: bogusKey,
      });
    } catch (err) {
      caughtMessage = err instanceof Error ? err.message : String(err);
    }
    expect(caughtMessage).toContain('Invalid sponsorPrivateKey');
    expect(caughtMessage).not.toContain('deadbeef_not_a_real_key');
  });

  test('reads live Arc ERC-20 balance and multicurrency balances while isolating single-token reverts', async () => {
    const owner = '0x1111111111111111111111111111111111111111' as const;
    const usdcAddr = EVM_PINNED_CONTRACTS.networks['arc-testnet'].usdcAddress;
    const eurcAddr = EVM_PINNED_CONTRACTS.networks['arc-testnet'].eurcAddress;
    const jpycAddr = '0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29' as const;
    const revertingAddr = '0x9999999999999999999999999999999999999999' as const;

    const observedPayloads: Array<{ to: string; data: string }> = [];
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const rpcReq = JSON.parse(String(init?.body ?? '{}')) as {
        method?: string;
        params?: Array<{ to?: string; data?: string } | string>;
      };
      expect(rpcReq.method).toBe('eth_call');
      const callObj = rpcReq.params?.[0] as { to: string; data: string };
      observedPayloads.push(callObj);

      const target = callObj.to.toLowerCase();
      if (target === usdcAddr.toLowerCase()) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: `0x${125_500_000n.toString(16).padStart(64, '0')}`,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (target === eurcAddr.toLowerCase()) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: '0x',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (target === jpycAddr.toLowerCase()) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: `0x${(15_000n * 10n ** 18n).toString(16).padStart(64, '0')}`,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          error: { code: -32000, message: 'execution reverted' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const singleUsdc = await readArcErc20Balance({
      rpcUrl: EVM_PINNED_CONTRACTS.networks['arc-testnet'].rpcUrl,
      tokenAddress: usdcAddr,
      ownerAddress: owner,
      fetchImpl: mockFetch,
    });
    expect(singleUsdc).toBe(125_500_000n);
    expect(observedPayloads[0]?.data).toBe(
      `0x70a08231${owner.slice(2).toLowerCase().padStart(64, '0')}`
    );

    const balances = await readArcMulticurrencyBalances({
      network: 'arc-testnet',
      ownerAddress: owner,
      assets: [
        { symbol: 'USDC', address: usdcAddr, decimals: 6 },
        { symbol: 'EURC', address: eurcAddr, decimals: 6 },
        { symbol: 'JPYC', address: jpycAddr, decimals: 18 },
        { symbol: 'BROKEN', address: revertingAddr, decimals: 6 },
      ],
      fetchImpl: mockFetch,
    });

    expect(balances).toEqual([
      {
        symbol: 'USDC',
        address: usdcAddr,
        decimals: 6,
        rawAmount: '125500000',
        formattedAmount: '125.5',
        synthetic: false,
      },
      {
        symbol: 'EURC',
        address: eurcAddr,
        decimals: 6,
        rawAmount: '0',
        formattedAmount: '0',
        synthetic: false,
      },
      {
        symbol: 'JPYC',
        address: jpycAddr,
        decimals: 18,
        rawAmount: '15000000000000000000000',
        formattedAmount: '15000',
        synthetic: false,
      },
    ]);
  });

  test('reads arc-mainnet multicurrency balances via single-call Goldsky Edge Data Feeds with X-API-Key and zero-defaults missing tokens', async () => {
    const owner = '0x1111111111111111111111111111111111111111' as const;
    const usdcAddr = EVM_PINNED_CONTRACTS.networks['arc-mainnet'].usdcAddress;
    const eurcAddr = EVM_PINNED_CONTRACTS.networks['arc-mainnet'].eurcAddress;
    const jpycAddr = '0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29' as const;

    const observedCalls: Array<{
      readonly url: string;
      readonly method: string;
      readonly apiKey: string | null;
    }> = [];

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      observedCalls.push({
        url,
        method: init?.method ?? 'GET',
        apiKey: headers.get('X-API-Key'),
      });
      return new Response(
        JSON.stringify({
          data: [
            {
              token_address: usdcAddr.toLowerCase(),
              balance_raw: '250750000',
              token_decimals: 6,
            },
            {
              token_address: eurcAddr.toUpperCase().replace('0X', '0x'),
              balance_raw: '42000000',
              token_decimals: 6,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const direct = await readArcBalancesViaGoldskyEdge({
      ownerAddress: owner,
      apiKey: 'direct-goldsky-key',
      assets: [
        { symbol: 'USDC', address: usdcAddr, decimals: 6 },
        { symbol: 'EURC', address: eurcAddr, decimals: 6 },
      ],
      fetchImpl: mockFetch,
    });
    expect(direct).toHaveLength(2);
    expect(observedCalls[0]).toEqual({
      url: `${GOLDSKY_EDGE_BALANCES_URL}?address=${encodeURIComponent(owner)}&chains=arc&page_size=100`,
      method: 'GET',
      apiKey: 'direct-goldsky-key',
    });

    observedCalls.length = 0;

    const balances = await readArcMulticurrencyBalances({
      network: 'arc-mainnet',
      ownerAddress: owner,
      goldskyEdgeApiKey: 'fast-path-goldsky-key',
      rpcUrl: 'https://rpc.mainnet.arc.io',
      assets: [
        { symbol: 'USDC', address: usdcAddr, decimals: 6 },
        { symbol: 'EURC', address: eurcAddr, decimals: 6 },
        { symbol: 'JPYC', address: jpycAddr, decimals: 18 },
      ],
      fetchImpl: mockFetch,
    });

    expect(observedCalls).toHaveLength(1);
    expect(observedCalls[0]).toEqual({
      url: `${GOLDSKY_EDGE_BALANCES_URL}?address=${encodeURIComponent(owner)}&chains=arc&page_size=100`,
      method: 'GET',
      apiKey: 'fast-path-goldsky-key',
    });
    expect(balances).toEqual([
      {
        symbol: 'USDC',
        address: usdcAddr,
        decimals: 6,
        rawAmount: '250750000',
        formattedAmount: '250.75',
        synthetic: false,
      },
      {
        symbol: 'EURC',
        address: eurcAddr,
        decimals: 6,
        rawAmount: '42000000',
        formattedAmount: '42',
        synthetic: false,
      },
      {
        symbol: 'JPYC',
        address: jpycAddr,
        decimals: 18,
        rawAmount: '0',
        formattedAmount: '0',
        synthetic: false,
      },
    ]);
  });

  test('falls back to standard eth_call against rpcUrl on arc-mainnet when Goldsky Edge returns HTTP 500', async () => {
    const owner = '0x1111111111111111111111111111111111111111' as const;
    const usdcAddr = EVM_PINNED_CONTRACTS.networks['arc-mainnet'].usdcAddress;
    const eurcAddr = EVM_PINNED_CONTRACTS.networks['arc-mainnet'].eurcAddress;
    const fallbackRpcUrl = 'https://fallback.rpc.mainnet.arc.io';

    const calls: Array<{
      readonly url: string;
      readonly method: string;
      readonly rpcMethod?: string;
    }> = [];

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const httpMethod = init?.method ?? 'GET';

      if (url.startsWith(GOLDSKY_EDGE_BALANCES_URL)) {
        calls.push({ url, method: httpMethod });
        return new Response('Internal Server Error', { status: 500 });
      }

      const body = JSON.parse(String(init?.body ?? '{}')) as {
        method?: string;
        params?: Array<{ to?: string; data?: string } | string>;
      };
      calls.push({ url, method: httpMethod, rpcMethod: body.method });

      const callObj = body.params?.[0] as { to: string; data: string };
      if (callObj.to.toLowerCase() === usdcAddr.toLowerCase()) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: `0x${88_000_000n.toString(16).padStart(64, '0')}`,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: `0x${19_500_000n.toString(16).padStart(64, '0')}`,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const balances = await readArcMulticurrencyBalances({
      network: 'arc-mainnet',
      ownerAddress: owner,
      goldskyEdgeApiKey: 'goldsky-edge-500-key',
      rpcUrl: fallbackRpcUrl,
      assets: [
        { symbol: 'USDC', address: usdcAddr, decimals: 6 },
        { symbol: 'EURC', address: eurcAddr, decimals: 6 },
      ],
      fetchImpl: mockFetch,
    });

    expect(calls[0]).toEqual({
      url: `${GOLDSKY_EDGE_BALANCES_URL}?address=${encodeURIComponent(owner)}&chains=arc&page_size=100`,
      method: 'GET',
    });
    expect(calls.slice(1)).toEqual([
      { url: fallbackRpcUrl, method: 'POST', rpcMethod: 'eth_call' },
      { url: fallbackRpcUrl, method: 'POST', rpcMethod: 'eth_call' },
    ]);
    expect(balances).toEqual([
      {
        symbol: 'USDC',
        address: usdcAddr,
        decimals: 6,
        rawAmount: '88000000',
        formattedAmount: '88',
        synthetic: false,
      },
      {
        symbol: 'EURC',
        address: eurcAddr,
        decimals: 6,
        rawAmount: '19500000',
        formattedAmount: '19.5',
        synthetic: false,
      },
    ]);
  });

  test('skips Goldsky Edge Data Feeds on arc-testnet and queries rpcUrl directly via eth_call', async () => {
    const owner = '0x1111111111111111111111111111111111111111' as const;
    const usdcAddr = EVM_PINNED_CONTRACTS.networks['arc-testnet'].usdcAddress;
    const eurcAddr = EVM_PINNED_CONTRACTS.networks['arc-testnet'].eurcAddress;
    const testnetRpcUrl = 'https://rpc.testnet.arc.io';

    const calls: Array<{ readonly url: string; readonly rpcMethod?: string }> = [];

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(GOLDSKY_EDGE_BALANCES_URL)) {
        throw new Error('Goldsky Edge Data Feeds must not be called on arc-testnet');
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        method?: string;
        params?: Array<{ to?: string; data?: string } | string>;
      };
      calls.push({ url, rpcMethod: body.method });
      const callObj = body.params?.[0] as { to: string; data: string };
      const raw = callObj.to.toLowerCase() === usdcAddr.toLowerCase() ? 50_000_000n : 12_500_000n;
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: `0x${raw.toString(16).padStart(64, '0')}`,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const balances = await readArcMulticurrencyBalances({
      network: 'arc-testnet',
      ownerAddress: owner,
      goldskyEdgeApiKey: 'ignored-on-testnet-key',
      rpcUrl: testnetRpcUrl,
      assets: [
        { symbol: 'USDC', address: usdcAddr, decimals: 6 },
        { symbol: 'EURC', address: eurcAddr, decimals: 6 },
      ],
      fetchImpl: mockFetch,
    });

    expect(calls).toEqual([
      { url: testnetRpcUrl, rpcMethod: 'eth_call' },
      { url: testnetRpcUrl, rpcMethod: 'eth_call' },
    ]);
    expect(balances).toEqual([
      {
        symbol: 'USDC',
        address: usdcAddr,
        decimals: 6,
        rawAmount: '50000000',
        formattedAmount: '50',
        synthetic: false,
      },
      {
        symbol: 'EURC',
        address: eurcAddr,
        decimals: 6,
        rawAmount: '12500000',
        formattedAmount: '12.5',
        synthetic: false,
      },
    ]);
  });
});

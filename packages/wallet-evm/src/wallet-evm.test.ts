import { describe, expect, test } from 'bun:test';
import {
  bytesToBase64Url,
  type CanonicalTransferIntent,
  type PasskeyAssertionProof,
} from '@stellar-whatsapp/wallet-core';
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
  type EvmTransactionSubmitInput,
  GOLDSKY_EDGE_BALANCES_URL,
  MESSAGE_TRANSMITTER_V2_ABI,
  pollIrisCctpV2Attestation,
  readArcBalancesViaGoldskyEdge,
  readArcErc20Balance,
  readArcMulticurrencyBalances,
  submitArcReceiveMessage,
} from './index';

async function generateTestPasskey() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const spki = bytesToBase64Url(
    new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
  );
  return { keyPair: kp, spki };
}

async function signWebAuthnIntent(input: {
  readonly privateKey: CryptoKey;
  readonly credentialId: string;
  readonly intentHash: string;
  readonly origin: string;
  readonly rpId: string;
  readonly signCount: number;
}): Promise<PasskeyAssertionProof> {
  const challenge = bytesToBase64Url(new TextEncoder().encode(input.intentHash));
  const clientDataBytes = new TextEncoder().encode(
    JSON.stringify({
      type: 'webauthn.get',
      challenge,
      origin: input.origin,
    })
  );
  const rpHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.rpId))
  );
  const authData = new Uint8Array(37);
  authData.set(rpHash, 0);
  authData[32] = 0x05;
  new DataView(authData.buffer).setUint32(33, input.signCount, false);

  const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
  const signedData = new Uint8Array(authData.length + clientDataHash.length);
  signedData.set(authData, 0);
  signedData.set(clientDataHash, authData.length);

  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, input.privateKey, signedData)
  );
  return {
    credentialId: input.credentialId,
    clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
    authenticatorDataBase64Url: bytesToBase64Url(authData),
    signatureBase64Url: bytesToBase64Url(signature),
    expectedOrigin: input.origin,
    expectedRpId: input.rpId,
  };
}

function makeArcIntent(walletAddress: string, nonce = 'arc_n_1'): CanonicalTransferIntent {
  return {
    intentId: 'wint_arc_1',
    customerId: 'cust_ana',
    lane: 'customer_self_custody',
    actionKind: 'cross_chain_cctp_rebalance',
    family: 'evm',
    network: 'arc-testnet',
    walletAddress,
    asset: 'USDC',
    assetDecimals: 6,
    recipientAddress: EVM_PINNED_CONTRACTS.cctpV2.evmTestnet.tokenMessengerV2,
    beneficiaryId: 'self_stellar',
    amountMinor: '200000000',
    feeMinor: '0',
    displayCurrency: 'USD',
    displayAmountCents: 20_000,
    displayFeeCents: 0,
    nonce,
    expiresAt: '2026-12-25T20:00:00.000Z',
    createdAt: '2026-12-24T20:00:00.000Z',
  };
}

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

  test('creates Circle MSCA counterfactual account without fabricating a $250 balance and checks eth_getCode in rpc mode', async () => {
    const { spki } = await generateTestPasskey();
    const zeroBalanceRpcCalls: Array<{ readonly url: string; readonly method?: string }> = [];
    const zeroBalanceFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as { readonly method?: string };
      zeroBalanceRpcCalls.push({ url, method: body.method });
      if (body.method === 'eth_getCode') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (body.method === 'eth_chainId') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: `0x${EVM_PINNED_CONTRACTS.networks['arc-testnet'].chainId.toString(16)}`,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const adapter = createEvmWalletAdapter({
      engine: 'circle-msca',
      fetchImpl: zeroBalanceFetch,
    });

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
    expect(account.deployed).toBe(false);
    expect(zeroBalanceRpcCalls).toEqual([
      { url: EVM_PINNED_CONTRACTS.networks['arc-testnet'].rpcUrl, method: 'eth_getCode' },
    ]);

    zeroBalanceRpcCalls.length = 0;
    const balances = await adapter.getBalances({ account });
    expect(balances).toEqual([]);
    expect(zeroBalanceRpcCalls).toEqual([
      { url: EVM_PINNED_CONTRACTS.networks['arc-testnet'].rpcUrl, method: 'eth_call' },
      { url: EVM_PINNED_CONTRACTS.networks['arc-testnet'].rpcUrl, method: 'eth_call' },
    ]);

    const prepared = await adapter.prepareTransaction({
      account,
      intent: makeArcIntent(account.address),
    });
    const sim = await adapter.simulateTransaction({ prepared });
    expect(sim.ok).toBe(true);
    expect(sim.sponsorAbsorbsGas).toBe(true);

    const customRpcUrl = 'https://custom-arc-rpc.example';
    let codeResult = '0x';
    const observedCodeCalls: Array<{ readonly url: string; readonly params: unknown }> = [];
    const codeCheckFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        readonly method?: string;
        readonly params?: unknown;
      };
      expect(body.method).toBe('eth_getCode');
      observedCodeCalls.push({ url, params: body.params });
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: codeResult }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const rpcAdapter = createEvmWalletAdapter({
      engine: 'circle-msca',
      rpcUrl: customRpcUrl,
      fetchImpl: codeCheckFetch,
    });
    const undeployed = await rpcAdapter.createAccount({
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
    expect(undeployed.deployed).toBe(false);
    expect(observedCodeCalls[0]).toEqual({
      url: customRpcUrl,
      params: [undeployed.address, 'latest'],
    });

    codeResult = '0x6080604052';
    const deployed = await rpcAdapter.createAccount({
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
    expect(deployed.deployed).toBe(true);
  });

  test('getBalances queries live JSON-RPC eth_call for ERC-20 balances and fails closed on RPC error', async () => {
    const { spki } = await generateTestPasskey();
    const customRpcUrl = 'https://live-arc-rpc.example';
    const usdcAddr = EVM_PINNED_CONTRACTS.networks['arc-testnet'].usdcAddress;
    const eurcAddr = EVM_PINNED_CONTRACTS.networks['arc-testnet'].eurcAddress;
    const fujiUsdcAddr = EVM_PINNED_CONTRACTS.networks['avalanche-fuji'].usdcAddress;

    const observedCalls: Array<{
      readonly url: string;
      readonly to: string;
      readonly data: string;
    }> = [];
    const liveBalanceFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        readonly method?: string;
        readonly params?: Array<{ readonly to: string; readonly data: string } | string>;
      };
      if (body.method === 'eth_getCode') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      expect(body.method).toBe('eth_call');
      const callObj = body.params?.[0] as { readonly to: string; readonly data: string };
      observedCalls.push({ url, to: callObj.to, data: callObj.data });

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
            result: `0x${42_250_000n.toString(16).padStart(64, '0')}`,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (target === fujiUsdcAddr.toLowerCase()) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: `0x${7_500_000n.toString(16).padStart(64, '0')}`,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected token contract ${callObj.to}`);
    }) as typeof fetch;

    const adapter = createEvmWalletAdapter({
      rpcUrl: customRpcUrl,
      fetchImpl: liveBalanceFetch,
    });
    const arcAccount = await adapter.createAccount({
      customerId: 'cust_live_bal',
      network: 'arc-testnet',
      passkey: {
        credentialId: 'cred_bal_1',
        publicKeySpkiBase64Url: spki,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-24T20:00:00.000Z',
      },
    });

    const arcBalances = await adapter.getBalances({ account: arcAccount });
    expect(arcBalances).toEqual([
      {
        asset: 'USDC',
        decimals: 6,
        rawAmount: '125500000',
        displayCurrency: 'USD',
        displayAmountCents: 12_550,
      },
      {
        asset: 'EURC',
        decimals: 6,
        rawAmount: '42250000',
        displayCurrency: 'EUR',
        displayAmountCents: 4_225,
      },
    ]);
    const expectedData = `0x70a08231${arcAccount.address.slice(2).toLowerCase().padStart(64, '0')}`;
    expect(observedCalls).toEqual([
      { url: customRpcUrl, to: usdcAddr, data: expectedData },
      { url: customRpcUrl, to: eurcAddr, data: expectedData },
    ]);

    observedCalls.length = 0;
    const fujiAccount = await adapter.createAccount({
      customerId: 'cust_live_bal',
      network: 'avalanche-fuji',
      passkey: {
        credentialId: 'cred_bal_1',
        publicKeySpkiBase64Url: spki,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-24T20:00:00.000Z',
      },
    });
    const fujiBalances = await adapter.getBalances({ account: fujiAccount });
    expect(fujiBalances).toEqual([
      {
        asset: 'USDC',
        decimals: 6,
        rawAmount: '7500000',
        displayCurrency: 'USD',
        displayAmountCents: 750,
      },
    ]);
    expect(observedCalls).toHaveLength(1);
    expect(observedCalls[0]?.to).toBe(fujiUsdcAddr);

    const failingAdapter = createEvmWalletAdapter({
      fetchImpl: (async () => new Response('RPC down', { status: 503 })) as unknown as typeof fetch,
    });
    await expect(failingAdapter.getBalances({ account: arcAccount })).rejects.toThrow('HTTP 503');
  });

  test('submitTransaction fails closed with EVM_SUBMITTER_NOT_CONFIGURED when no submitter is configured', async () => {
    const { keyPair, spki } = await generateTestPasskey();
    const arcRpcFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { readonly method?: string };
      if (body.method === 'eth_getCode') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: `0x${EVM_PINNED_CONTRACTS.networks['arc-testnet'].chainId.toString(16)}`,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;
    const adapter = createEvmWalletAdapter({ fetchImpl: arcRpcFetch });
    const account = await adapter.createAccount({
      customerId: 'cust_ana',
      network: 'arc-testnet',
      passkey: {
        credentialId: 'cred_no_sub',
        publicKeySpkiBase64Url: spki,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-24T20:00:00.000Z',
      },
    });
    const prepared = await adapter.prepareTransaction({
      account,
      intent: makeArcIntent(account.address),
    });
    const simulation = await adapter.simulateTransaction({ prepared });
    const proof = await signWebAuthnIntent({
      privateKey: keyPair.privateKey,
      credentialId: 'cred_no_sub',
      intentHash: prepared.intentHash,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
    });

    await expect(
      adapter.submitTransaction({
        prepared,
        simulation,
        authorization: { method: 'passkey_webauthn', proof },
      })
    ).rejects.toThrow('EVM_SUBMITTER_NOT_CONFIGURED');

    await expect(
      adapter.submitTransaction({
        prepared,
        simulation,
        authorization: {
          method: 'scoped_session_key',
          sessionId: 'sess_1',
          signatureHex: `0x${'ab'.repeat(65)}`,
        },
      })
    ).rejects.toThrow('EVM_SUBMITTER_NOT_CONFIGURED');
  });

  test('submitTransaction verifies WebAuthn passkey and delegates broadcast to configured submitter', async () => {
    const { keyPair, spki } = await generateTestPasskey();
    const customRpcUrl = 'https://arc-bundler-rpc.example';
    const submittedCalls: EvmTransactionSubmitInput[] = [];
    const realTxHash = `0x${'55'.repeat(32)}`;
    const pendingTxHash = `0x${'66'.repeat(32)}`;
    let nextResponse: {
      readonly txHash: string;
      readonly ledgerOrBlock?: number;
      readonly status: 'pending' | 'confirmed' | 'failed';
    } = {
      txHash: realTxHash,
      ledgerOrBlock: 9_102_345,
      status: 'confirmed',
    };

    const adapter = createEvmWalletAdapter({
      rpcUrl: customRpcUrl,
      fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { readonly method?: string };
        if (body.method === 'eth_getCode') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: `0x${EVM_PINNED_CONTRACTS.networks['arc-testnet'].chainId.toString(16)}`,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
      now: () => new Date('2026-12-25T10:00:00.000Z'),
      submitter: async (input) => {
        submittedCalls.push(input);
        return nextResponse;
      },
    });

    const account = await adapter.createAccount({
      customerId: 'cust_ana',
      network: 'arc-testnet',
      passkey: {
        credentialId: 'cred_sub_1',
        publicKeySpkiBase64Url: spki,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-24T20:00:00.000Z',
      },
    });
    const prepared = await adapter.prepareTransaction({
      account,
      intent: makeArcIntent(account.address),
    });
    const simulation = await adapter.simulateTransaction({ prepared });

    const invalidProof = await signWebAuthnIntent({
      privateKey: keyPair.privateKey,
      credentialId: 'cred_sub_1',
      intentHash: 'wrong_intent_hash',
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
    });
    await expect(
      adapter.submitTransaction({
        prepared,
        simulation,
        authorization: { method: 'passkey_webauthn', proof: invalidProof },
      })
    ).rejects.toThrow('WebAuthn verification failed');
    expect(submittedCalls).toHaveLength(0);

    const validProof = await signWebAuthnIntent({
      privateKey: keyPair.privateKey,
      credentialId: 'cred_sub_1',
      intentHash: prepared.intentHash,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
    });
    const confirmed = await adapter.submitTransaction({
      prepared,
      simulation,
      authorization: { method: 'passkey_webauthn', proof: validProof },
    });

    expect(submittedCalls).toHaveLength(1);
    expect(submittedCalls[0]).toEqual({
      prepared,
      authorization: { method: 'passkey_webauthn', proof: validProof },
      network: 'arc-testnet',
      rpcUrl: customRpcUrl,
    });
    expect(confirmed).toEqual({
      intentId: 'wint_arc_1',
      intentHash: prepared.intentHash,
      network: 'arc-testnet',
      txHash: realTxHash,
      ledgerOrBlock: 9_102_345,
      status: 'confirmed',
      explorerUrl: `${EVM_PINNED_CONTRACTS.networks['arc-testnet'].explorerTxBaseUrl}${realTxHash}`,
      submittedAt: '2026-12-25T10:00:00.000Z',
    });
    expect(confirmed.txHash).not.toBe(`0x${prepared.intentHash}`);

    nextResponse = { txHash: pendingTxHash, status: 'pending' };
    const prepared2 = await adapter.prepareTransaction({
      account,
      intent: makeArcIntent(account.address, 'arc_n_2'),
    });
    const simulation2 = await adapter.simulateTransaction({ prepared: prepared2 });
    const validProof2 = await signWebAuthnIntent({
      privateKey: keyPair.privateKey,
      credentialId: 'cred_sub_1',
      intentHash: prepared2.intentHash,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 2,
    });
    const pendingSubmission = await adapter.submitTransaction({
      prepared: prepared2,
      simulation: simulation2,
      authorization: { method: 'passkey_webauthn', proof: validProof2 },
    });
    expect(pendingSubmission.status).toBe('submitted');
    expect(pendingSubmission.ledgerOrBlock).toBeUndefined();
    expect(pendingSubmission.txHash).toBe(pendingTxHash);
  });

  test('getTransactionStatus queries live eth_getTransactionReceipt and returns real block numbers and statuses', async () => {
    const confirmedHash = `0x${'11'.repeat(32)}`;
    const failedHash = `0x${'22'.repeat(32)}`;
    const pendingHash = `0x${'33'.repeat(32)}`;
    const customRpcUrl = 'https://receipt-arc-rpc.example';
    const observedCalls: Array<{
      readonly url: string;
      readonly method?: string;
      readonly params?: unknown;
    }> = [];

    const receiptFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        readonly method?: string;
        readonly params?: readonly string[];
      };
      observedCalls.push({ url, method: body.method, params: body.params });
      expect(body.method).toBe('eth_getTransactionReceipt');
      const requestedHash = body.params?.[0];

      if (requestedHash === confirmedHash) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: { status: '0x1', blockNumber: '0x498f80' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (requestedHash === failedHash) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: { status: '0x0', blockNumber: '0x498f81' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const adapter = createEvmWalletAdapter({
      rpcUrl: customRpcUrl,
      fetchImpl: receiptFetch,
      now: () => new Date('2026-12-25T12:00:00.000Z'),
    });

    const confirmed = await adapter.getTransactionStatus({
      network: 'arc-testnet',
      txHash: confirmedHash,
    });
    expect(confirmed).toEqual({
      txHash: confirmedHash,
      network: 'arc-testnet',
      status: 'confirmed',
      ledgerOrBlock: 4_820_864,
      confirmedAt: '2026-12-25T12:00:00.000Z',
    });

    const failed = await adapter.getTransactionStatus({
      network: 'arc-testnet',
      txHash: failedHash,
    });
    expect(failed).toEqual({
      txHash: failedHash,
      network: 'arc-testnet',
      status: 'failed',
      ledgerOrBlock: 4_820_865,
      failureReason: 'EVM_TRANSACTION_REVERTED',
    });

    const pending = await adapter.getTransactionStatus({
      network: 'arc-testnet',
      txHash: pendingHash,
    });
    expect(pending).toEqual({
      txHash: pendingHash,
      network: 'arc-testnet',
      status: 'pending',
    });

    expect(observedCalls).toEqual([
      { url: customRpcUrl, method: 'eth_getTransactionReceipt', params: [confirmedHash] },
      { url: customRpcUrl, method: 'eth_getTransactionReceipt', params: [failedHash] },
      { url: customRpcUrl, method: 'eth_getTransactionReceipt', params: [pendingHash] },
    ]);

    await expect(
      adapter.getTransactionStatus({ network: 'arc-testnet', txHash: '0x1234' })
    ).rejects.toThrow('Invalid EVM transaction hash');

    const rpcErrorAdapter = createEvmWalletAdapter({
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'rpc down' } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )) as unknown as typeof fetch,
    });
    await expect(
      rpcErrorAdapter.getTransactionStatus({ network: 'arc-testnet', txHash: confirmedHash })
    ).rejects.toThrow('rpc down');
  });

  test('simulateTransaction in rpc mode validates eth_chainId and fails closed on mismatch or RPC failure', async () => {
    const { spki } = await generateTestPasskey();
    let chainIdHex = `0x${EVM_PINNED_CONTRACTS.networks['arc-testnet'].chainId.toString(16)}`;
    let failRpc = false;

    const rpcFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { readonly method?: string };
      if (body.method === 'eth_getCode') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (failRpc) {
        return new Response('Bad Gateway', { status: 502 });
      }
      expect(body.method).toBe('eth_chainId');
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: chainIdHex }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const adapter = createEvmWalletAdapter({ fetchImpl: rpcFetch });
    const account = await adapter.createAccount({
      customerId: 'cust_sim',
      network: 'arc-testnet',
      passkey: {
        credentialId: 'cred_sim_1',
        publicKeySpkiBase64Url: spki,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-24T20:00:00.000Z',
      },
    });
    const prepared = await adapter.prepareTransaction({
      account,
      intent: makeArcIntent(account.address),
    });

    const okSim = await adapter.simulateTransaction({ prepared });
    expect(okSim.ok).toBe(true);

    chainIdHex = '0x1';
    const wrongChainSim = await adapter.simulateTransaction({ prepared });
    expect(wrongChainSim.ok).toBe(false);
    expect(wrongChainSim.error).toContain('CHAIN_ID_MISMATCH');

    failRpc = true;
    const failedRpcSim = await adapter.simulateTransaction({ prepared });
    expect(failedRpcSim.ok).toBe(false);
    expect(failedRpcSim.error).toContain('HTTP 502');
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

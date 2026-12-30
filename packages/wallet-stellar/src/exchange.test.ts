import { expect, test } from 'bun:test';
import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import {
  bytesToBase64Url,
  type CanonicalTransferIntent,
  computeIntentHash,
  type PreparedTransaction,
} from '@stellar-whatsapp/wallet-core';
import {
  ALLOWED_SAC_ASSETS,
  createOpenZeppelinChannelsRelayerProxy,
  createStellarWalletAdapter,
  MAX_RESOURCE_FEE_STROOPS,
  quoteStellarExchange,
  readStellarTransfer,
  STELLAR_EXCHANGE_ROUTERS,
  STELLAR_PINNED_CONTRACTS,
  type StellarExchangeAsset,
  stellarExchangeCall,
  validateRelayerHostFunction,
} from './index';
import { exchangeWorld } from './testing/exchange-world';
import { generatePasskeyFixture, signWebAuthnChallenge } from './testing/passkeys';

const network = 'stellar-testnet';
const { USDC, EURC } = ALLOWED_SAC_ASSETS[network];
const router = STELLAR_EXCHANGE_ROUTERS[network];
const deep = { usd: 10_000_000_000_000n, eur: 8_500_000_000_000n, feeBps: 10n };
const thin = { usd: 5_000_000_000n, eur: 4_250_000_000n, feeBps: 10n };
const oneHundred = 1_000_000_000n;

async function customer(world: ReturnType<typeof exchangeWorld>) {
  const { keyPair, spkiBase64Url } = await generatePasskeyFixture();
  const passkey = {
    credentialId: bytesToBase64Url(new Uint8Array(24).fill(0x3d)),
    publicKeySpkiBase64Url: spkiBase64Url,
    rpId: 'approve.pasillo.app',
    counter: 0,
    createdAt: '2026-12-24T20:00:00.000Z',
  };
  const adapter = createStellarWalletAdapter({
    fetchImpl: world.fetchImpl,
    relayerProxy: createOpenZeppelinChannelsRelayerProxy({ channelsClient: world.channels }),
  });
  const account = await adapter.createAccount({ customerId: 'ana', network, passkey });
  world.holdings.set(account.address, { USDC: oneHundred, EURC: oneHundred });

  async function prepare(fromAsset: StellarExchangeAsset, amountStroops = 200_000_000n) {
    const quote = await quoteStellarExchange({
      network,
      fromAsset,
      amountStroops,
      fetchImpl: world.fetchImpl,
    });
    if (!quote) throw new Error('No route.');
    const step = await adapter.prepareExchangeStep({
      account,
      fromAsset,
      poolIndex: quote.poolIndex,
      amountStroops,
      minimumStroops: (quote.receiveStroops * 995n) / 1000n,
      nonce: 'exchange_1',
    });
    return { quote, step };
  }

  async function approve(step: Awaited<ReturnType<typeof prepare>>['step'], sender = adapter) {
    const { clientDataBytes, authData, sig } = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: step.authDigestBase64Url,
      rpId: passkey.rpId,
      origin: 'https://approve.pasillo.app',
    });
    return sender.submitSignedSorobanStep({
      network,
      accountAddress: account.address,
      intentHash: step.intentHash,
      step,
      passkey,
      proof: {
        credentialId: passkey.credentialId,
        clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(authData),
        signatureBase64Url: bytesToBase64Url(sig),
        expectedOrigin: 'https://approve.pasillo.app',
        expectedRpId: passkey.rpId,
      },
    });
  }
  return { owner: account.address, prepare, approve };
}

test.each(['USDC', 'EURC'] as const)(
  'a quote from %s names the best pool, what arrives and what it costs',
  async (fromAsset) => {
    const world = exchangeWorld({ pools: [thin, deep] });
    const quote = await quoteStellarExchange({
      network,
      fromAsset,
      amountStroops: oneHundred,
      fetchImpl: world.fetchImpl,
    });
    // The pools hold 0.85 euros for each dollar, so that is the price before any cost.
    const [middle, reserve] =
      fromAsset === 'USDC' ? [850_000_000n, deep.usd] : [1_176_470_588n, deep.eur];
    expect(quote?.poolIndex).toBe(world.pools[1]!.index);
    expect(quote!.receiveStroops).toBeLessThan(middle);
    const cost = Number(quote!.costStroops) / Number(oneHundred);
    expect(cost).toBeCloseTo(0.001 + Number(oneHundred) / Number(reserve), 5);
    expect(Number(quote!.receiveStroops) / Number(middle)).toBeCloseTo(1 - cost, 5);
  }
);

test('no pool, an empty pool or a refused amount is no route, and a silent network is an error', async () => {
  const quote = (world: ReturnType<typeof exchangeWorld>, amountStroops = oneHundred) =>
    quoteStellarExchange({
      network,
      fromAsset: 'USDC',
      amountStroops,
      fetchImpl: world.fetchImpl,
    });
  expect(await quote(exchangeWorld({ pools: [] }))).toBeNull();
  expect(await quote(exchangeWorld({ pools: [{ usd: 0n, eur: 0n }] }))).toBeNull();
  expect(await quote(exchangeWorld(), 0n)).toBeNull();
  expect(await quote(exchangeWorld({ pools: [{ usd: 0n, eur: 0n }, deep] }))).toMatchObject({
    poolIndex: exchangeWorld({ pools: [deep, deep] }).pools[1]!.index,
  });
  const offline = exchangeWorld();
  offline.offline = true;
  await expect(quote(offline)).rejects.toThrow();
});

test.each([
  ['USDC', 'EURC'],
  ['EURC', 'USDC'],
] as const)(
  'one passkey approval changes %s to %s in the customer own account and moves nothing else',
  async (fromAsset, toAsset) => {
    const world = exchangeWorld();
    const { owner, prepare, approve } = await customer(world);
    const { quote, step } = await prepare(fromAsset);

    const entry = xdr.SorobanAuthorizationEntry.fromXdr(step.authEntryXdr, 'base64');
    const [nested, ...others] = entry.rootInvocation.subInvocations;
    expect(others).toHaveLength(0);
    expect(nested!.subInvocations).toHaveLength(0);
    if (nested!.function.type !== 'sorobanAuthorizedFunctionTypeContractFn')
      throw new Error('Expected a contract call.');
    const transfer = nested!.function.contractFn;
    expect(Address.fromScAddress(transfer.contractAddress).toString()).toBe(
      ALLOWED_SAC_ASSETS[network][fromAsset].contractId
    );
    expect(transfer.functionName.toString()).toBe('transfer');
    expect(transfer.args.map((arg) => scValToNative(arg))).toEqual([owner, router, 200_000_000n]);
    expect(step).toMatchObject({
      kind: 'currency_exchange',
      functionName: 'swap_chained',
      contractAddress: router,
      sacContract: ALLOWED_SAC_ASSETS[network][fromAsset].contractId,
      contextRuleIds: [0, 0],
    });

    const { txHash, ledger } = await approve(step);
    expect(world.holdings.get(owner)).toMatchObject({
      [fromAsset]: oneHundred - 200_000_000n,
      [toAsset]: oneHundred + quote.receiveStroops,
    });
    expect(
      await readStellarTransfer({
        network,
        token: ALLOWED_SAC_ASSETS[network][toAsset].contractId,
        to: owner,
        txHash,
        ledger,
        fetchImpl: world.fetchImpl,
      })
    ).toEqual({ amountMinor: quote.receiveStroops.toString(), ledger: world.ledger });
    await expect(approve(step)).rejects.toThrow();
    expect(world.sent.size).toBe(1);
  }
);

test('a price that moves past the approved minimum moves no money', async () => {
  const world = exchangeWorld();
  const { owner, prepare, approve } = await customer(world);
  const { step } = await prepare('USDC');
  world.beforeExecution = () => {
    world.pools[0]!.reserves.EURC = (deep.eur * 99n) / 100n;
  };
  await expect(approve(step)).rejects.toThrow();
  expect(world.sent.size).toBe(0);
  expect(world.holdings.get(owner)).toEqual({ USDC: oneHundred, EURC: oneHundred });
});

test('the relayer sends an exchange only for its own customer, on the pinned router, with a floor', () => {
  const owner = STELLAR_PINNED_CONTRACTS.testnet.thresholdPolicy;
  const poolIndex = 'ab'.repeat(32);
  const exchange = {
    network,
    owner,
    fromAsset: 'USDC',
    poolIndex,
    amountStroops: 200_000_000n,
    minimumStroops: 165_000_000n,
  } as const;
  const check = (
    call: xdr.InvokeContractArgs,
    allowedSmartAccountAddress: string | undefined = owner,
    estimatedResourceFeeStroops = 900_000n
  ) =>
    validateRelayerHostFunction({
      network,
      funcXdrBase64: xdr.HostFunction.hostFunctionTypeInvokeContract(call).toXdr('base64'),
      allowedSmartAccountAddress,
      estimatedResourceFeeStroops,
      allowCctpContracts: true,
    });
  const call = stellarExchangeCall(exchange);
  expect(check(call)).toEqual({
    kind: 'invoke_contract',
    contractAddress: router,
    functionName: 'swap_chained',
  });

  const changed = (position: number, value: xdr.ScVal) =>
    new xdr.InvokeContractArgs({
      contractAddress: call.contractAddress,
      functionName: call.functionName,
      args: call.args.map((arg, index) => (index === position ? value : arg)),
    });
  const hop = call.args[1]!.type === 'scvVec' ? call.args[1]!.vec![0]! : xdr.ScVal.scvVoid();
  const refused = [
    new xdr.InvokeContractArgs({
      contractAddress: new Address(STELLAR_EXCHANGE_ROUTERS['stellar-mainnet']).toScAddress(),
      functionName: call.functionName,
      args: call.args,
    }),
    new xdr.InvokeContractArgs({
      contractAddress: call.contractAddress,
      functionName: 'withdraw',
      args: call.args,
    }),
    changed(0, new Address(STELLAR_PINNED_CONTRACTS.testnet.weightedPolicy).toScVal()),
    changed(1, xdr.ScVal.scvVec([hop, hop])),
    changed(1, xdr.ScVal.scvVec([])),
    changed(2, new Address(ALLOWED_SAC_ASSETS[network].XLM.contractId).toScVal()),
    changed(2, new Address(EURC.contractId).toScVal()),
    changed(3, nativeToScVal(200_000_000n, { type: 'i128' })),
    changed(4, nativeToScVal(0n, { type: 'u128' })),
    new xdr.InvokeContractArgs({
      contractAddress: call.contractAddress,
      functionName: call.functionName,
      args: [...call.args, xdr.ScVal.scvVoid()],
    }),
  ];
  for (const other of refused) expect(() => check(other)).toThrow('SECURITY_BLOCK');
  expect(() =>
    validateRelayerHostFunction({
      network,
      funcXdrBase64: xdr.HostFunction.hostFunctionTypeInvokeContract(call).toXdr('base64'),
      estimatedResourceFeeStroops: 900_000n,
    })
  ).toThrow('SECURITY_BLOCK');
});

test('an exchange may cost more network fee than a transfer, up to its own limit', async () => {
  const world = exchangeWorld();
  world.resourceFee = '3000000';
  expect(BigInt(world.resourceFee)).toBeGreaterThan(MAX_RESOURCE_FEE_STROOPS);
  const { owner, prepare, approve } = await customer(world);
  const { step } = await prepare('USDC');
  await approve(step);
  expect(world.sent.size).toBe(1);

  world.resourceFee = '6000000';
  await expect(approve((await prepare('USDC')).step)).rejects.toThrow();
  expect(world.sent.size).toBe(1);

  const transfer = new xdr.InvokeContractArgs({
    contractAddress: new Address(USDC.contractId).toScAddress(),
    functionName: 'transfer',
    args: [
      new Address(owner).toScVal(),
      new Address(owner).toScVal(),
      nativeToScVal(1n, { type: 'i128' }),
    ],
  });
  expect(() =>
    validateRelayerHostFunction({
      network,
      funcXdrBase64: xdr.HostFunction.hostFunctionTypeInvokeContract(transfer).toXdr('base64'),
      estimatedResourceFeeStroops: 3_000_000n,
      allowedSmartAccountAddress: owner,
    })
  ).toThrow('exceeds');
});

test('an exchange is ready only after a full answer from the network, and needs a relay to leave', async () => {
  const world = exchangeWorld();
  const { owner, prepare, approve } = await customer(world);
  const { step } = await prepare('USDC');
  const intent: CanonicalTransferIntent = {
    intentId: 'wint_exchange_1',
    customerId: 'ana',
    lane: 'customer_self_custody',
    actionKind: 'currency_exchange',
    family: 'stellar',
    network,
    walletAddress: owner,
    asset: 'USDC',
    assetDecimals: 7,
    recipientAddress: router,
    amountMinor: '200000000',
    feeMinor: '0',
    displayCurrency: 'USD',
    displayAmountCents: 2_000,
    displayFeeCents: 0,
    nonce: 'exchange_1',
    beneficiaryId: 'self_exchange_eur',
    expiresAt: '2026-12-25T20:00:00.000Z',
    createdAt: '2026-12-24T20:00:00.000Z',
  };
  const intentHash = await computeIntentHash(intent);
  const prepared: PreparedTransaction = {
    intent,
    intentHash,
    unsignedPayload: JSON.stringify({
      scheme: 'soroban-action-bundle',
      steps: [{ ...step, intentHash }],
    }),
    payloadEncoding: 'soroban-auth-xdr',
    sponsorMode: 'oz-channels',
  };
  const unrelayed = createStellarWalletAdapter({ fetchImpl: world.fetchImpl });
  expect(await unrelayed.simulateTransaction({ prepared })).toMatchObject({
    ok: true,
    coverage: 'transaction',
    estimatedFeeStroopsOrWei: world.resourceFee,
    expectedBalanceDeltaMinor: '-200000000',
  });

  const results = [{ xdr: 'AAAAAQ==' }];
  for (const answer of [
    {},
    { latestLedger: 5 },
    { latestLedger: 6, minResourceFee: '1000', results: [] },
    { latestLedger: 5, minResourceFee: '1000', results: [{ xdr: 'not xdr' }] },
    { latestLedger: 5, minResourceFee: '-1', results },
    { latestLedger: 5, minResourceFee: '12', results, restorePreamble: {} },
    { error: 'unavailable' },
    { latestLedger: step.expirationLedger + 1, minResourceFee: '245', results },
  ]) {
    const { simulateTransaction } = createStellarWalletAdapter({
      fetchImpl: async () => Response.json({ jsonrpc: '2.0', id: 1, result: answer }),
    });
    expect((await simulateTransaction({ prepared })).ok).toBeFalse();
  }
  const altered = { ...prepared, unsignedPayload: '{}' };
  expect((await unrelayed.simulateTransaction({ prepared: altered })).ok).toBeFalse();

  await expect(approve(step, unrelayed)).rejects.toThrow('STELLAR_RELAYER_NOT_CONFIGURED');
  expect(world.sent.size).toBe(0);
});

import { describe, expect, test } from 'bun:test';
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  scValToNative,
  SorobanDataBuilder,
  StrKey,
  Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  buildUsdcSacTransferHostFunction,
  getStellarNetworkContracts,
  resolveStellarClaimEscrowAddress,
  type StellarFetch,
  submitStellarClaimPayout,
} from './index';
import { turnsDatabase } from './testing/turns-database';

const sender = StrKey.encodeContract(new Uint8Array(32).fill(0x74));
const recipient = StrKey.encodeContract(new Uint8Array(32).fill(0x69));

function claimFixture(
  asset: 'USDC' | 'EURC' = 'EURC',
  network: 'stellar-mainnet' | 'stellar-testnet' = 'stellar-testnet'
) {
  const escrow = Keypair.random();
  const source = Keypair.random();
  const net = getStellarNetworkContracts(network);
  const contract = new Asset(
    asset,
    asset === 'USDC' ? net.usdcClassicIssuer : net.eurcClassicIssuer
  ).contractId(net.networkPassphrase);
  const funded = new TransactionBuilder(new Account(source.publicKey(), '11'), {
    networkPassphrase: net.networkPassphrase,
    fee: BASE_FEE,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: buildUsdcSacTransferHostFunction({
          tokenContract: contract,
          fromAddress: sender,
          toAddress: escrow.publicKey(),
          amountStroops: '123456700',
        }),
        auth: [],
      })
    )
    .setTimeout(60)
    .build();
  funded.sign(source);
  const fundingHash = Buffer.from(funded.hash()).toString('hex');
  const env = {
    STELLAR_CLAIM_ESCROW_SECRET: escrow.secret(),
    STELLAR_CLAIM_ESCROW_ADDRESS: escrow.publicKey(),
    STELLAR_HORIZON_URL: 'https://horizon.example.com',
    STELLAR_SOROBAN_RPC_URL: 'https://soroban.example.com',
  };
  const reservations: string[] = [];
  const sent: Transaction[] = [];
  const input = {
    claimId: 'claim-123',
    funding: {
      status: 'confirmed' as const,
      network,
      asset,
      txHash: fundingHash,
      escrowAddress: escrow.publicKey(),
      senderAddress: sender,
      amountMinor: '123456700',
    },
    recipientAddress: recipient,
    async beforeBroadcast(txHash: string) {
      if (reservations.length) throw new Error('Claim already reserved');
      reservations.push(txHash);
    },
  };
  const fundingReceipt = {
    successful: true,
    hash: fundingHash,
    ledger: 6_423_901,
    envelope_xdr: funded.toXdr(),
  };
  const fetchImpl: StellarFetch = async (url, init) => {
    if (String(url) === env.STELLAR_HORIZON_URL + '/transactions/' + fundingHash) {
      return Response.json(fundingReceipt);
    }
    if (String(url) === env.STELLAR_HORIZON_URL + '/accounts/' + escrow.publicKey()) {
      return Response.json({ account_id: escrow.publicKey(), sequence: '234' });
    }
    if (String(url) === env.STELLAR_SOROBAN_RPC_URL + '/') {
      const rpc = JSON.parse(String(init?.body));
      expect(rpc.method).toBe('simulateTransaction');
      expect(
        new Transaction(rpc.params.transaction, net.networkPassphrase).signatures
      ).toHaveLength(0);
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: {
          latestLedger: 6_423_950,
          minResourceFee: '145000',
          transactionData: new SorobanDataBuilder()
            .setResourceFee('145000')
            .build()
            .toXdr('base64'),
          results: [{ xdr: xdr.ScVal.scvVoid().toXdr('base64'), auth: [] }],
        },
      });
    }
    if (String(url) === env.STELLAR_HORIZON_URL + '/transactions' && init?.method === 'POST') {
      const signed = new URLSearchParams(String(init.body)).get('tx');
      const tx = new Transaction(signed ?? '', net.networkPassphrase);
      const hash = Buffer.from(tx.hash()).toString('hex');
      expect(reservations).toEqual([hash]);
      sent.push(tx);
      return Response.json({ hash, successful: true, ledger: 6_423_955 });
    }
    throw new Error('Unexpected transport');
  };
  return { env, input, sent, reservations, fetchImpl, escrow, contract, fundingReceipt };
}

describe('Stellar claim payouts', () => {
  test('refuses an unconfigured, invalid or mismatched escrow without contacting a provider', async () => {
    const { input, env } = claimFixture();
    expect(resolveStellarClaimEscrowAddress({})).toBeUndefined();
    expect(
      resolveStellarClaimEscrowAddress({
        STELLAR_CLAIM_ESCROW_ADDRESS: input.funding.escrowAddress,
      })
    ).toBeUndefined();
    let contacted = false;
    const fetchImpl: StellarFetch = async () => {
      contacted = true;
      throw new Error('Unexpected request');
    };
    await Promise.all(
      [
        {},
        { ...env, STELLAR_CLAIM_ESCROW_SECRET: 'unconfigured' },
        { ...env, STELLAR_CLAIM_ESCROW_ADDRESS: Keypair.random().publicKey() },
      ].map(async (config) => {
        await expect(submitStellarClaimPayout(config, input, { fetchImpl })).rejects.toThrow();
      })
    );
    await Promise.all(
      [
        input.funding.escrowAddress,
        'not-a-wallet',
        getStellarNetworkContracts(input.funding.network).eurcClassicIssuer,
      ].map(async (recipientAddress) => {
        await expect(
          submitStellarClaimPayout(env, { ...input, recipientAddress }, { fetchImpl })
        ).rejects.toThrow('recipient');
      })
    );
    expect(contacted).toBe(false);
  });

  test('requires the exact network, sender, escrow, asset and amount from the funded transaction', async () => {
    const { env, input, sent, reservations, fetchImpl, fundingReceipt } = claimFixture();
    await Promise.all(
      (
        [
          { senderAddress: recipient },
          { escrowAddress: Keypair.random().publicKey() },
          { amountMinor: '123456701' },
          { amountMinor: '0' },
          { amountMinor: '9223372036854775808' },
          { asset: 'USDC' },
          { network: 'stellar-mainnet' },
          { txHash: 'fake' },
        ] as const
      ).map(async (changes) => {
        await expect(
          submitStellarClaimPayout(
            env,
            {
              ...input,
              funding: { ...input.funding, ...changes },
            },
            { fetchImpl }
          )
        ).rejects.toThrow();
      })
    );
    await Promise.all(
      [
        { successful: false },
        { ledger: 0 },
        { envelope_xdr: claimFixture().fundingReceipt.envelope_xdr },
        { hash: '0'.repeat(64) },
      ].map(async (changes) => {
        await expect(
          submitStellarClaimPayout(env, input, {
            fetchImpl: async () => Response.json({ ...fundingReceipt, ...changes }),
          })
        ).rejects.toThrow();
      })
    );
    expect(sent).toHaveLength(0);
    expect(reservations).toHaveLength(0);
  });

  test.each(['timeout', 'malformed', 'hash mismatch', 'failure', 'no ledger'])(
    'preserves the reserved hash on Horizon %s',
    async (body) => {
      const { env, input, sent, reservations, fetchImpl } = claimFixture();
      const result = await submitStellarClaimPayout(env, input, {
        async fetchImpl(url, init) {
          const response = await fetchImpl(url, init);
          if (!String(url).endsWith('/transactions')) return response;
          if (body === 'timeout') throw new Error('Timeout');
          if (body === 'malformed') return new Response('', { status: 504 });
          if (body === 'failure') {
            return Response.json(
              { extras: { result_codes: { transaction: 'tx_failed' } } },
              { status: 400 }
            );
          }
          return Response.json({
            successful: true,
            hash: body === 'hash mismatch' ? 'b'.repeat(64) : reservations[0],
            ledger: body === 'no ledger' ? undefined : 6_423_955,
          });
        },
      });
      expect(result.status).toBe(body === 'failure' ? 'failed' : 'submitted');
      expect(reservations).toEqual([result.txHash]);
      expect(sent).toHaveLength(1);
    }
  );

  test('refuses excessive resource fees in the serialized transaction before reserving a payout', async () => {
    const { env, input, reservations, sent, fetchImpl } = claimFixture();
    await expect(
      submitStellarClaimPayout(env, input, {
        async fetchImpl(url, init) {
          const response = await fetchImpl(url, init);
          if (!String(url).startsWith(env.STELLAR_SOROBAN_RPC_URL)) return response;
          const data = (await response.json()) as { result: { transactionData: string } };
          data.result.transactionData = new SorobanDataBuilder()
            .setResourceFee('1000001')
            .build()
            .toXdr('base64');
          return Response.json(data);
        },
      })
    ).rejects.toThrow('resource fee');
    expect(reservations).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  test.each([
    ['USDC', 'stellar-testnet'],
    ['EURC', 'stellar-mainnet'],
  ] as const)(
    'releases funded %s on %s once from the escrow account to the claimed wallet',
    async (asset, network) => {
      const { env, input, sent, reservations, fetchImpl, escrow, contract } = claimFixture(
        asset,
        network
      );
      expect(resolveStellarClaimEscrowAddress(env)).toBe(escrow.publicKey());
      const receipt = await submitStellarClaimPayout(env, input, { fetchImpl });
      expect(receipt.status).toBe('confirmed');
      expect(receipt.ledger).toBe(6_423_955);
      expect(reservations).toEqual([receipt.txHash]);
      const tx = sent[0]!;
      expect(tx.source).toBe(escrow.publicKey());
      expect(tx.sequence).toBe('235');
      expect(tx.memo.type).toBe('none');
      expect(tx.signatures).toHaveLength(1);
      expect(escrow.verify(tx.hash(), tx.signatures[0]!.signature.toBytes())).toBe(true);
      expect(tx.operations).toHaveLength(1);
      const op = tx.operations[0]!;
      if (op.type !== 'invokeHostFunction' || op.func.type !== 'hostFunctionTypeInvokeContract') {
        throw new Error('Expected an invocation');
      }
      const invocation = op.func.invokeContract;
      expect(Address.fromScAddress(invocation.contractAddress).toString()).toBe(contract);
      expect(invocation.functionName.toString()).toBe('transfer');
      expect(invocation.args.map((value) => scValToNative(value))).toEqual([
        escrow.publicKey(),
        recipient,
        123456700n,
      ]);
      expect(op.auth?.[0]?.credentials.type).toBe('sorobanCredentialsSourceAccount');
      await expect(submitStellarClaimPayout(env, input, { fetchImpl })).rejects.toThrow(
        'already reserved'
      );
      expect(sent).toHaveLength(1);
    }
  );

  test('pays everyone who collects at the same moment', async () => {
    const { env, input, fetchImpl, escrow } = claimFixture();
    const { networkPassphrase } = getStellarNetworkContracts(input.funding.network);
    const paid = new Map<string, string>();
    const { promise: ledgerClosed, resolve: closeLedger } = Promise.withResolvers<void>();
    const network: StellarFetch = async (url, init) => {
      if (String(url).includes('/accounts/')) {
        const sequence = String(234 + paid.size);
        return Response.json({ account_id: escrow.publicKey(), sequence });
      }
      if (!String(url).endsWith('/transactions')) return fetchImpl(url, init);
      const signed = new URLSearchParams(String(init?.body)).get('tx');
      const tx = new Transaction(signed ?? '', networkPassphrase);
      const hash = Buffer.from(tx.hash()).toString('hex');
      closeLedger();
      if (paid.has(tx.sequence)) return new Response(null, { status: 504 });
      paid.set(tx.sequence, hash);
      return Response.json({ hash, successful: true, ledger: 6_423_955 });
    };
    const DB = await turnsDatabase();
    const receipts = await Promise.all(
      ['dinner', 'taxi'].map((claimId) =>
        submitStellarClaimPayout(
          { ...env, DB },
          { ...input, claimId, beforeBroadcast: async () => {} },
          { fetchImpl: network, wait: () => ledgerClosed }
        )
      )
    );
    expect(receipts.map((receipt) => receipt.status)).toEqual(['confirmed', 'confirmed']);
    expect(new Set(paid.values())).toEqual(new Set(receipts.map((receipt) => receipt.txHash)));
  });
});

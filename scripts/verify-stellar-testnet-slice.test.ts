import { expect, test } from 'bun:test';
import { Address, Networks, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { STELLAR_PINNED_CONTRACTS } from '@stellar-whatsapp/wallet-stellar';
import { replayConfirmedTransfer, verifyTestnetSlice } from './verify-stellar-testnet-slice';

const txHash = 'ce'.repeat(32);

function transferReceipt() {
  const net = STELLAR_PINNED_CONTRACTS.testnet;
  const source = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
  const recipient = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));
  const contract = Address.fromString(net.usdcSac).toScAddress();
  if (contract.type !== 'scAddressTypeContract') throw Error('Expected a testnet contract');
  const event = new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(),
    contractId: contract.contractId,
    type: xdr.ContractEventType.contract,
    body: xdr.ContractEventBody.v0(
      new xdr.ContractEventV0({
        topics: [
          xdr.ScVal.scvSymbol('transfer'),
          Address.fromString(source).toScVal(),
          Address.fromString(recipient).toScVal(),
          xdr.ScVal.scvString('USDC:' + net.usdcClassicIssuer),
        ],
        data: nativeToScVal(312300000n, { type: 'i128' }),
      })
    ),
  });
  return {
    txHash,
    status: 'SUCCESS',
    ledger: 4510002,
    ledgerHash: 'cb'.repeat(32),
    createdAt: 1756781234,
    events: { contractEventsXdr: [[], [event.toXdr('base64')]] },
  };
}

test('a confirmed event reaches wallet and MCP once, and a late insert cannot defeat its removal', async () => {
  const report = await replayConfirmedTransfer(txHash, transferReceipt());
  expect(report).toMatchObject({
    transfer: {
      ledger: 4510002,
      ledgerHash: 'cb'.repeat(32),
      operationIndex: 1,
      eventIndex: 0,
      amountMinor: '312300000',
      asset: 'USDC',
    },
    localReplay: {
      mcpApp: 'ui://pasillo/wallet-insights',
      afterDuplicate: { activeEntries: 1, walletSpendingCents: 3123, mcpSpendingCents: 3123 },
      afterRemovalAndLateDelivery: {
        activeEntries: 0,
        walletSpendingCents: 0,
        mcpSpendingCents: 0,
      },
    },
  });
});

test('unsettled, foreign or malformed receipts never reach the local wallet', async () => {
  const receipt = transferReceipt();
  const invalid = [
    { status: 'PENDING' },
    { status: 'FAILED' },
    { status: 'NOT_FOUND' },
    { status: 'SUBMITTED' },
    { network: 'stellar-mainnet' },
    { txHash: 'ac'.repeat(32) },
    { events: { contractEventsXdr: [] } },
    { ledgerHash: undefined },
    { ledgerHash: 'invalid' },
    { ledger: 0 },
    { ledger: 1.5 },
    { ledger: Number.MAX_SAFE_INTEGER },
    { createdAt: 0 },
    { createdAt: 'bad' },
    { createdAt: 1e16 },
    { createdAt: 1780000000000 },
    { events: { contractEventsXdr: [['invalid']] } },
    { events: null },
  ];
  await Promise.all(
    invalid.map((fields) =>
      expect(replayConfirmedTransfer(txHash, { ...receipt, ...fields })).rejects.toThrow()
    )
  );
});

test('the testnet check stops at invalid user input, mainnet identity or absent deployments', async () => {
  const controls: string[] = [];
  const source = {
    async getNetwork() {
      controls.push('network');
      return {
        passphrase: Networks.PUBLIC,
        protocolVersion: '30',
      };
    },
    async getLedgerEntries() {
      controls.push('ledger');
      return { latestLedger: 5000, entries: [] };
    },
    async getLedgers() {
      throw Error('No ledger metadata expected.');
    },
    async getEvents() {
      throw Error('No events expected.');
    },
    async getTransaction() {
      throw Error('No transaction expected.');
    },
  };
  await expect(verifyTestnetSlice(source, 'not-a-hash')).rejects.toThrow('transaction hash');
  expect(controls).toEqual([]);
  await expect(verifyTestnetSlice(source, txHash)).rejects.toThrow('testnet');
  expect(controls).toEqual(['network']);
  const testnet = {
    ...source,
    getNetwork: async () => ({ passphrase: Networks.TESTNET, protocolVersion: '30' }),
  };
  await expect(verifyTestnetSlice(testnet, txHash)).rejects.toThrow('Missing');
  const readBytecode = (liveUntilLedgerSeq: number) =>
    verifyTestnetSlice(
      {
        ...testnet,
        async getLedgerEntries(key: xdr.LedgerKey) {
          const val = xdr.LedgerEntryData.contractCode(
            new xdr.ContractCodeEntry({
              ext: xdr.ContractCodeEntryExt.v0(),
              hash: Buffer.from(STELLAR_PINNED_CONTRACTS.accountWasmHashV080, 'hex'),
              code: Buffer.from('unexpected bytecode'),
            })
          );
          return { latestLedger: 5000, entries: [{ key, val, liveUntilLedgerSeq }] };
        },
      },
      txHash
    );
  await expect(readBytecode(4999)).rejects.toThrow('expired');
  await expect(readBytecode(5001)).rejects.toThrow('Account bytecode hash');
});

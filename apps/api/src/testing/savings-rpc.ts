import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { STELLAR_PINNED_CONTRACTS, STELLAR_YIELD_VAULTS } from '@stellar-whatsapp/wallet-stellar';

export function savingsRpc(
  options: {
    shares?: bigint;
    liquid?: bigint;
    underlying?: bigint;
    assetContract?: string;
    receipt?: (
      hash: string
    ) => { owner: string; action: 'deposit' | 'withdraw'; amount: bigint; ledger: number } | null;
  } = {}
): typeof fetch {
  return Object.assign(
    async (_: RequestInfo | URL, init?: RequestInit) => {
      const { id, method, params } = JSON.parse(String(init?.body));
      if (method === 'getTransaction') {
        const txHash = params.hash;
        const transfer = options.receipt?.(txHash);
        if (!transfer)
          return Response.json({ jsonrpc: '2.0', id, result: { status: 'NOT_FOUND', txHash } });
        const ext = xdr.ExtensionPoint.v0();
        const contract = new Address(STELLAR_PINNED_CONTRACTS.testnet.usdcSac).toScAddress();
        if (contract.type !== 'scAddressTypeContract') throw new Error('Expected a contract.');
        const owner = new Address(transfer.owner).toScVal();
        const vault = new Address(STELLAR_YIELD_VAULTS['stellar-testnet'][0]!.contractId).toScVal();
        const event = new xdr.ContractEvent({
          ext,
          contractId: contract.contractId,
          type: xdr.ContractEventType.contract,
          body: xdr.ContractEventBody.v0(
            new xdr.ContractEventV0({
              topics: [
                xdr.ScVal.scvSymbol('transfer'),
                ...(transfer.action === 'deposit' ? [owner, vault] : [vault, owner]),
              ],
              data: nativeToScVal(transfer.amount, { type: 'i128' }),
            })
          ),
        });
        const resultMetaXdr = xdr.TransactionMeta.v4(
          new xdr.TransactionMetaV4({
            ext,
            txChangesBefore: [],
            txChangesAfter: [],
            operations: [new xdr.OperationMetaV2({ ext, changes: [], events: [event] })],
            sorobanMeta: null,
            events: [],
            diagnosticEvents: [],
          })
        ).toXdr('base64');
        return Response.json({
          jsonrpc: '2.0',
          id,
          result: { status: 'SUCCESS', txHash, resultMetaXdr, ledger: transfer.ledger },
        });
      }
      if (method !== 'simulateTransaction') throw new Error('Unexpected RPC method ' + method);
      const envelope = xdr.TransactionEnvelope.fromXdr(params.transaction, 'base64');
      if (envelope.type !== 'envelopeTypeTx') throw new Error('Missing transaction.');
      const op = envelope.v1.tx.operations[0]!.body;
      if (op.type !== 'invokeHostFunction') throw new Error('Missing invocation.');
      const fn = op.invokeHostFunctionOp.hostFunction;
      if (fn.type !== 'hostFunctionTypeInvokeContract') throw new Error('Missing contract.');
      const read = fn.invokeContract.functionName.toString();
      const shares = options.shares ?? 1_000_000_000n;
      const underlying = options.underlying ?? shares;
      const asset = options.assetContract ?? STELLAR_PINNED_CONTRACTS.testnet.usdcSac;
      const destination = Address.fromScAddress(fn.invokeContract.contractAddress).toString();
      const balance =
        destination === STELLAR_YIELD_VAULTS['stellar-testnet'][0]!.contractId
          ? shares
          : destination === STELLAR_PINNED_CONTRACTS.testnet.usdcSac
            ? (options.liquid ?? 0n)
            : 0n;
      const reply =
        read === 'balance'
          ? nativeToScVal(balance, { type: 'i128' })
          : read === 'get_assets'
            ? nativeToScVal([{ address: new Address(asset).toScVal() }])
            : read === 'get_asset_amounts_per_shares'
              ? nativeToScVal([underlying])
              : xdr.ScVal.scvVoid();
      return Response.json({
        jsonrpc: '2.0',
        id,
        result: {
          latestLedger: 5_999_900,
          minResourceFee: '130000',
          results: [{ xdr: reply.toXdr('base64') }],
        },
      });
    },
    { preconnect: () => {} }
  );
}

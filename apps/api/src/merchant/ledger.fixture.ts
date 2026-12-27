import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Memo,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import type { MerchantChargeRecord } from '@stellar-whatsapp/db';
import { getStellarNetworkContracts, type StellarNetwork } from '@stellar-whatsapp/wallet-stellar';

export const ledgerMerchant = Keypair.random();

export function createMerchantLedger(extra?: typeof fetch) {
  const receipts = new Map<string, Record<string, unknown>>();
  const payer = Keypair.random();
  let sequence = 1;
  const fetchImpl = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (!url.pathname.startsWith('/transactions/')) {
        if (extra) return extra(input, init);
        return new Response(null, { status: 403 });
      }
      const record = receipts.get(url.pathname.split('/').at(-1)!);
      return record ? Response.json(record) : new Response(null, { status: 404 });
    },
    { preconnect: globalThis.fetch.preconnect }
  );
  function transfer(
    charge: Pick<MerchantChargeRecord, 'id' | 'amountCents' | 'currency'> & { createdAt?: string },
    options: {
      payer?: Keypair;
      destination?: string;
      amountCents?: number;
      currency?: string;
      memo?: string;
      network?: StellarNetwork;
      issuer?: string;
      refund?: boolean;
      successful?: boolean;
      ledger?: number;
      extraPayment?: boolean;
      timestamp?: string;
    } = {}
  ) {
    const network = getStellarNetworkContracts(options.network ?? 'stellar-testnet');
    const from = options.payer ?? (options.refund ? ledgerMerchant : payer);
    const to = options.destination ?? (options.refund ? payer : ledgerMerchant).publicKey();
    const asset = (options.currency ?? charge.currency) === 'EUR' ? 'EURC' : 'USDC';
    const op = Operation.payment({
      destination: to,
      amount: ((options.amountCents ?? charge.amountCents ?? 0) / 100).toFixed(2),
      asset: new Asset(
        asset,
        options.issuer ?? (asset === 'USDC' ? network.usdcClassicIssuer : network.eurcClassicIssuer)
      ),
    });
    const builder = new TransactionBuilder(new Account(from.publicKey(), String(sequence++)), {
      fee: BASE_FEE,
      networkPassphrase: network.networkPassphrase,
    })
      .addOperation(op)
      .addMemo(Memo.text(options.memo ?? charge.id))
      .setTimeout(60);
    if (options.extraPayment) builder.addOperation(op);
    const tx = builder.build();
    tx.sign(from);
    const hash = Buffer.from(tx.hash()).toString('hex');
    receipts.set(hash, {
      hash,
      successful: options.successful ?? true,
      ledger: options.ledger ?? 100,
      created_at:
        options.timestamp ??
        (options.refund ? undefined : charge.createdAt) ??
        new Date().toISOString(),
      envelope_xdr: tx.toXdr(),
    });
    return hash;
  }
  return { fetchImpl, transfer, payer, receipts };
}

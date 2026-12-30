# Currency exchange

A customer can change dollars into euros and euros back into dollars. Both
stay in the customer's own Stellar account. An exchange is one transaction
there, so the money is never on its way between two accounts or two networks.

## Which currencies work

Pasillo offers an exchange only while it can also be undone. A currency without
a way back is not listed anywhere a customer can choose one.

| Currency | Offered | What it needs |
| --- | --- | --- |
| USD and EUR | Yes | A pool of Circle's USDC and EURC on the selected network, and the sponsor that pays the network for every payment. On the test network [a person opens the pool once](../../infra/stellar/setup.md#open-a-test-pool-for-dollars-and-euros). |
| AUD, BRL, CAD, CHF, GBP, JPY, KRW, MXN, SEK and ZAR | No | Access to [StableFX](https://developers.circle.com/stablefx.md), which Circle gives to vetted institutions, an Arc account that checks the customer's passkey itself, and a way back to Stellar. |
| ARS, CLP, COP, PEN and UYU | No | The same, and a market. StableFX does not list them. |

[Arc's own swap](https://docs.arc.io/app-kit/swap.md) takes only USDC, EURC and
cirBTC, so it adds no currency.

## Prices

[The exchange module](../../apps/api/src/fx/exchange.ts) names the two
currencies and sets the rules. [The pool call](../../packages/wallet-stellar/src/exchange.ts)
asks every pool of the pair on the pinned [Aquarius router](https://docs.aqua.network/developers/reference/router-and-pool-contracts.md)
and takes the best one.

- A quote lasts five minutes. The least a customer receives is 0.5% under the
  estimate.
- The fee shown is half of what going there and back would lose, so it holds the
  pool's fee and the effect of the amount on the price. An exchange that costs
  more than 2% is refused with that reason.
- Spending limits value euros at the pool's price for one euro. An exchange does
  not use up a spending limit, because the money stays with the customer.

## Approval and result

1. The quote is stored for its owner and can be used once.
2. The approval page shows the amount that leaves, the estimate, the least that
   arrives, the fee and the expiry. The passkey signs the exact router call and
   the one transfer inside it. [The Worker compares both](../../apps/api/src/approval/swap.ts)
   with the stored terms, and the [relayer](../../packages/wallet-stellar/src/relayer-proxy.ts)
   accepts no other router call.
3. The Worker sends it once. When the network refuses it, nothing moved. The
   approval ends and the customer asks for a new rate.
4. When the answer is late or lost, the exchange stays pending until the
   [network event](PASILLO-EVENTS.md#stellar-transaction-evidence) arrives or the
   [payment check](../../apps/api/src/approval/payment-checks.ts) finds the
   result. The check is set before anything is sent. When no ledger can include
   the exchange any more, it ends as failed and the money never left. It is
   never sent again.
5. The receipt shows what the network paid. Activity records both sides as one
   exchange, not as spending or income.

## Money on Arc

A customer record can hold an Arc address. Its balance is shown apart as
view-only and is never counted as available. Nobody can open, use or pay from
such an account, and those requests answer `EVM_SUBMITTER_NOT_CONFIGURED`. The
reason is control. The address belongs to a key outside the customer's device,
and nothing on Arc would check the customer's passkey.
[An account that checks it on chain](https://developers.circle.com/wallets/modular/how-passkeys-and-modules-work.md)
would change that.

The [registry](../../apps/api/src/fx/stablefx/registry.ts) pins each Arc token's
address, code and precision, so that a balance or a deposit there gets its right
name and amount. A listed token is not an offer.

A rate alert only sends a notice. It cannot start an exchange.

```sh
bun --no-env-file test packages/wallet-stellar/src/exchange.test.ts apps/api/src/wallet/swap.test.ts apps/api/src/wallet-session.test.ts
```

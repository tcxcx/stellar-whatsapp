# Send Stellar and Arc transfers to Pasillo

Use one Goldsky Turbo pipeline per environment. The renderer fills the
[shared template](../goldsky/pasillo-deposits.pipeline.yaml) with the active
Stellar SAC contracts and the Arc log addresses from the same registry the
wallet uses. The checked-in YAML contains placeholders and cannot be deployed as-is.
It keeps the pipeline name and source names so an update can reuse
[Turbo checkpoints](https://docs.goldsky.com/turbo-pipelines/guides/operating-pipelines).
Apply only the rendered file. Running a second copy would deliver Stellar events twice.

## Configure the two webhook secrets

Select the Goldsky project for the target environment. Create two separate
[`httpauth` secrets](https://docs.goldsky.com/turbo-pipelines/sinks/webhook)
with `goldsky secret create`. Use the `x-webhook-secret` header in both.
Match each value to its own Worker secret. Keep values out of YAML.

| Goldsky secret name              | Worker secret            | POST path                     |
| -------------------------------- | ------------------------ | ----------------------------- |
| `PASILLO_STELLAR_WEBHOOK_SECRET` | `STELLAR_WEBHOOK_SECRET` | `/v1/webhooks/stellar-events` |
| `PASILLO_GOLDSKY_WEBHOOK_SECRET` | `GOLDSKY_WEBHOOK_SECRET` | `/v1/webhooks/goldsky`        |

## Include transactions without a transfer

Give the Worker and renderer the same `STELLAR_RECEIPT_ACCOUNTS` value.
Export this variable in the shell before rendering. Use a comma-separated list
of up to 100 distinct public Stellar G addresses. Include the claim escrow
account and the direct RPC sponsor when enabled. Include dedicated Channels
source or fee accounts only if the operator has supplied the full set. The
renderer rejects secret keys. Never put a seed or API key in a pipeline file.

With this list, the renderer adds the Stellar `transactions` source and
`pasillo_stellar_receipts` sink. Without it the renderer only delivers
transfers. The filter matches `account` or `fee_account` and keeps both
success and failure. A deployment, allowance or failed payment can have no
transfer event.

The [Channels service](https://docs.openzeppelin.com/relayer/1.3.x/guides/stellar-channels-guide)
may assign accounts dynamically. A partial account list cannot cover a shared
pool. Set up a trusted relayer callback for any submission outside the
filter. Acknowledgment from the submission API alone leaves the operation
pending. See [transaction evidence](../../docs/architecture/PASILLO-EVENTS.md#stellar-transaction-evidence)
for the callback contract.

## Render and check

Set `API_ORIGIN` to the HTTPS origin of the target Worker. Use `testnet` with
`STELLAR_NETWORK=stellar-testnet`. Use `mainnet` with
`STELLAR_NETWORK=stellar-mainnet`. Render and apply the file again whenever the
asset registry or the template changes.
From the repository root, run the local tests and generate the file.

```sh
bun --no-env-file test apps/api/src/deposits.test.ts apps/api/src/stellar-events.test.ts apps/api/src/stellar-receipts.test.ts apps/api/src/cashflow.test.ts
stage=testnet
file="pasillo-deposits-${stage}.yaml"
bun --no-env-file infra/stellar/render.ts "$stage" "$API_ORIGIN" > "$file"
bunx --package @goldskycom/cli@13.21.2 goldsky turbo validate "$file"
```

Inspect the rendered account filter, both URLs and the active network.
For a full release check that `pasillo_stellar_receipts` is present. With deployment approval,
run `goldsky turbo apply "$file"` in the same project. A new source starts at
`latest`, so it will receive future activity only.

## Verify delivery

The [Stellar transfers source](https://docs.goldsky.com/turbo-pipelines/sources/stellar)
uses version `1.2.1`. The renderer includes its serialized `topics` and `data`,
success flags, contract, ledger evidence, operation and event ID, and `_gs_op`.
The Worker accepts the configured network's USDC, EURC and XLM contracts.
[CAP-67](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0067.md)
represents a text memo as a string in `to_muxed_id`. Numeric IDs and hashes do
not identify a text memo.

Check a known linked wallet on testnet. An incoming credit should appear once in
wallet activity. Check `cashflow.recorded` in the webhook response. A successful
HTTP response alone can mean that the batch contained only unrelated wallets.
The Arc source uses `erc20_transfers` version `1.1.0`. Arc logs every dollar
movement at a [system address](https://docs.arc.io/arc/references/usdc-system-events.md)
with 18 decimals. The dollar contract repeats some of them with 6. The renderer
follows the system address only. Send one plain payment and one through the
contract. Each must appear once, in the amount that was sent. Missing contract
metadata must never be substituted with another asset.

A sponsor account sends one payment per ledger, about 5 seconds each. The others
wait for their turn in `stellar_fee_payer_turns`. A payment that waits longer
than 30 seconds is refused and never sent. Use the Channels service when many
people pay at the same moment. The claim escrow account pays links out in the
same way, and refuses one that waits longer than 18 seconds.

For each configured sponsor verify a deployment without a transfer, a failed
operation and a transaction wrapped by a fee payer. Send one transaction per
request. Redeliver the same row after restarting the Worker. The transaction
hash and ledger should match the owner’s original approval. A transfer from
an unrelated account must leave every customer record unchanged. A transaction
tombstone removes that inclusion, including its transfer legs.

Delivery retries must keep the same transaction hash, operation and event IDs.
An indexed deletion (`_gs_op: "d"`) removes only that event from active totals.
Check the deleted inclusion before sending a replacement. A late deletion of the
old block must leave the new inclusion intact. Test both arrival orders with the
[receipt and reorg tests](../../apps/api/src/cashflow.test.ts). See
[Pasillo event contracts](../../docs/architecture/PASILLO-EVENTS.md) for
the separate transaction and provider callbacks.

## Open a test pool for dollars and euros

Customers [exchange](../../docs/architecture/CURRENCY-EXCHANGE.md) through an
[Aquarius](https://docs.aqua.network/developers/testing-on-testnet.md) pool of
Circle's USDC and EURC. The wallet hides Convert while the network has none.
Anyone can open one with the
[Stellar command line](https://developers.stellar.org/docs/tools/cli/install-cli).
It needs no deploy and no setting.

Create a test account that can hold both, and print its address.

```sh
stellar network use testnet
stellar keys generate pasillo-pool --fund
stellar tx new change-trust --source pasillo-pool \
  --line USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
stellar tx new change-trust --source pasillo-pool \
  --line EURC:GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO
stellar keys public-key pasillo-pool
```

Ask [Circle's faucet](https://faucet.circle.com) for USDC and for EURC on Stellar
Testnet for that address. It gives 20 USDC every two hours. The router can
charge for a new pool in its own test token, so read that price first.

```sh
router=CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD
usdc=CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
eurc=CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ
stellar contract invoke --send no --source pasillo-pool --id "$router" -- \
  get_conc_pool_payment_amount
stellar contract invoke --source pasillo-pool --id "$router" -- \
  init_concentrated_pool --user pasillo-pool --tokens "[\"$usdc\",\"$eurc\"]" --fee 10
```

The last command prints the pool's address, which starts with C. Put it in
`pool`, then add the money.

```sh
pool=
stellar contract invoke --source pasillo-pool --id "$pool" -- \
  deposit_position --sender pasillo-pool --tick_lower=-2140 --tick_upper=-1120 \
  --desired_amounts '["200000000","170000000"]' --min_liquidity 1
```

The first deposit sets the price. 20 dollars and 17 euros make a euro worth 1.18
dollars, and the pool works between 1.12 and 1.24. With that much money it
serves exchanges of up to about 15 dollars. A larger one would cost more than
2%, and Pasillo refuses it. Twice the money serves twice the amount.

Open the wallet and exchange a few dollars both ways. The test network is
[wiped](https://developers.stellar.org/docs/networks#testnet-and-futurenet-data-reset)
two to four times a year, and the pool goes with it. Open it again after that.

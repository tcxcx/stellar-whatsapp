# Decision record. How Pasillo confirms payments

A customer should see the same payment status in WhatsApp, the wallet, the
merchant checkout and Desk. The API owns that status. It records the proof
once and tells each authorized view which data changed.

## Decision

Persist the intent before submission. Treat a transaction hash as a way to
locate a transaction. Treat confirmation as a separate fact. When a provider
returns a confirmed transaction, run the same settlement logic in the request.
When it returns a submission, wait for a signed push that matches the stored
operation. Do not ask a client to check the chain on a timer.

```mermaid
flowchart TD
  A["Owner approves an intent"] --> B["Submit once and persist the result"]
  B -->|Confirmed| C["Verify the transfer and update its operation"]
  B -->|Submitted| D["Wait for a matching event"]
  E["Authenticated relay, chain or provider"] --> D
  D --> C
  E -->|Removed inclusion| F["Record the tombstone and reconcile affected proofs"]
  F --> G["Project the active cashflow and status"]
  C --> G
  G --> H["Notify authorized wallet, Desk and MCP subscribers"]
  G --> I["Check WhatsApp consent and reserve the notification"]
  I --> J["Record Meta acceptance and later status events separately"]
```

## Incoming requests

All paths in this table accept POST. Verify the original body before processing
it. Preserve event IDs and chain coordinates across retries. Never share keys
between senders. Configure the two chain sources with the [Turbo renderer](../../infra/stellar/setup.md).

| Path                                                      | Sender and proof                                                                                                                  | What changes                                                                                                                                                           |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/v1/channels/whatsapp/webhook`                           | Meta `X-Hub-Signature-256` and `WHATSAPP_APP_SECRET`. GET verifies the subscription token.                                        | Inbound commands, profile media with consent, delivery states and interactive replies.                                                                                 |
| `/v1/webhooks/goldsky`                                    | Arc ERC-20 stream. `x-webhook-secret` must match `GOLDSKY_WEBHOOK_SECRET`.                                                        | Transfer rows, indexed deletions and replacement inclusions.                                                                                                           |
| `/v1/webhooks/stellar-events`                             | Stellar SAC stream and sponsor transaction sink. `x-webhook-secret` must match `STELLAR_WEBHOOK_SECRET`.                          | Contract events, operation and event indexes, deployment and approval receipts, ledger evidence and removals.                                                          |
| `/v1/webhooks/transactions`                               | The relayer signs the [service request](../../packages/harness/src/hmac.ts) with `TRANSACTION_RECEIPT_SECRET`.                    | A [finality message](../../apps/api/src/approval/finality.ts) includes network, transaction hash, confirmed or failed status, block or ledger and optional block hash. |
| `/v1/webhooks/fx-events`                                  | [FX request signature](../../apps/api/src/fx/stablefx/client.ts) in `X-Bufi-Motora-Fx-Signature` using `STABLEFX_HMAC_SECRET`.    | Advance the identified conversion on matching transfer, removal or attestation evidence.                                                                               |
| `/v1/webhooks/fx-rates`                                   | Sign the exact JSON body with `FX_RATES_WEBHOOK_SECRET` and `x-harness-signature`.                                                | Evaluate opted-in alerts for the configured direction. A rate push cannot execute a swap.                                                                              |
| `/v1/webhooks/moneygram` and `/v1/webhooks/ramp?anchor=…` | Verify `Signature` or `X-Stellar-Signature` with the [pinned provider key](../../apps/api/src/ramp/provider.ts) and callback URL. | Match the anchor session and reconcile the provider state with the on-chain payment.                                                                                   |
| `/v1/kyc/didit/webhook`                                   | Didit signature and timestamp bound to the registered verification session.                                                       | Update the matching identity check.                                                                                                                                    |

For internal service signatures use `signServiceRequest`. For raw-body
signatures use `signHmacPayload`. These sign different inputs. An internal
service key does not authorize either production chain sink. The separate
`/v1/webhooks/deposits` route takes a signed internal service request.
Never give a chain indexer the internal service credential.

Treasury rebalances and other dollar transfers between networks have no webhook.
Each [transfer](../../apps/api/src/cctp-transfers.ts) reads both networks, and
Circle or Axelar, on its own alarm until the money has arrived or provably never
left. An arrival counts once its block is final. If the network drops a burn
that it had confirmed, the transfer goes back a step and corrects its record.

## Stellar transaction evidence

Record the exact invocation and signed authorizations before sending them to
the relayer. The journal stores their digest, the network, the expected hash
when the Worker assembled the transaction, and any sealed continuation. A
lost response keeps the spend reserved. A queued Channels submission returns
HTTP 202. Never send the same signed transaction again to discover its status.

The [Turbo transaction sink](../../infra/goldsky/pasillo-deposits.pipeline.yaml)
posts one `stellar_tx` object to `/v1/webhooks/stellar-events`. Its fields
are `network`, `transaction_hash`, `inner_transaction_hash`, `account`,
`fee_account`, `successful`, `ledger_sequence`, `ledger_hash` and `_gs_op`.
Only fee bumps have an inner hash and a fee payer. The
[receiver](../../apps/api/src/stellar-receipts.ts) requires the configured
network and an allowed source or fee account. A deletion removes the
corresponding inclusion. A receipt with a known hash uses the authenticated
outcome directly.

For a queued approval or a possible fee bump, the push can trigger one
[Horizon transaction read](https://developers.stellar.org/docs/data/apis/horizon/api-reference/retrieve-a-transaction).
Pasillo verifies the ledger, result, envelope hash, source, fee payer and
inner hash. The signed invocation must match the journal or the inner
transaction must match a reserved submission. A successful fee bump becomes
the canonical receipt. A missing or inconsistent Horizon record returns HTTP
503 for redelivery. Unrelated transactions do not create customer activity.

A trusted submitter can also POST to `/v1/webhooks/transactions` using
[`signServiceRequest`](../../packages/harness/src/hmac.ts) with a dedicated
`TRANSACTION_RECEIPT_SECRET`. Sign the actual POST path and raw JSON body.
Supply `network`, `txHash`, `status` (`confirmed` or `failed`),
`blockOrLedger` and the inclusion's `blockHash` when available. For an
unbound Stellar submission, include the base64 `envelopeXdr`. To resolve a
failed queued job, also provide the original `relayTransactionId`. A
failure for a matching invocation alone cannot release another submission’s
reservation. An unknown job without conclusive evidence remains unresolved.
Do not synthesize ledger receipts for pre-submission errors.

The [receipt bindings](../../packages/db/migrations/0036_stellar_receipt_bindings.sql)
retain the network, outer and inner hashes, relay job, invocation digest,
ledger, block hash and outcome. [Receipt reconciliation](../../apps/api/src/stellar-receipts.ts)
can resolve the matching payment when a later event references a fee bump
or removes that inclusion. [Merchant receipts](../../apps/api/src/merchant/receipts.ts)
and [claim payouts](../../apps/api/src/approval/claims.ts) each check
their own operation before changing its status.

Removing a deployment disables the linked wallet without deleting the
owner’s passkey or lowering its counter. A surviving confirmation restores
the same account. Transfer reversals follow the inclusion rules below.

## What counts as paid

| Journey                  | Evidence and projection                                                                                                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wallet and WhatsApp send | Match the signed intent, source, destination, asset, network and amount to the confirmed operation. A late push enriches that payment.                                             |
| Claim and request        | Funding, payout and return are different operations. Reserve the winner before submitting a redemption or return. A request closes on the payer's confirmed transfer.              |
| Merchant POS             | Match the checkout and the merchant destination. Verify a refund independently. A browser redirect or a pasted hash cannot close a charge.                                         |
| Conversion               | Keep the source burn, destination mint, trade debit and trade credit distinct. A signed attestation notification allows one Iris read. Verify trade execution against both assets. |
| Deposit or withdrawal    | Require a matching session and settlement evidence. Opening the interactive page, signing the funding step and collecting cash are different states.                               |
| Savings                  | Check the actual vault, its underlying asset and balance. Exclude movements between the owner's accounts and vaults from ordinary spending.                                        |

The [cashflow processors](../../apps/api/src/cashflow.ts) retain the event
position within each transaction. Replaying the same movement must not double
a balance, a refund, spending or a notification. A removal invalidates its
matching inclusion. A different transfer in the same transaction stays active.
An older removal cannot invalidate a later replacement. The same rules apply
when a push arrives before the submit response. The database preserves the
proof needed to resolve that ordering.

## Delivery and disconnection

- The wallet reads its owner-scoped snapshot on entry. `/v1/wallet/events`
  carries change notices. A checkout, a ceremony and Desk each have their own
  scoped event route. Invalidate only the affected view. On return or explicit
  refresh, read the authoritative snapshot again.
- MCP clients use `/mcp` and scoped resources. Hosts that forward subscriptions
  receive resource updates. A read-capable host can also refresh on return or
  by user action. A host that supports only links opens the secured wallet page.
- WhatsApp message acceptance is separate from payment confirmation. The
  internal settlement notification response reports `accepted`. A later
  signed Meta status can mark the message delivered, read or failed. An
  ambiguous send stays unconfirmed. Do not resend just because the response
  was lost.
- The claim deadline and an opted-in merchant report use Durable Object alarms
  for the exact due event. Merchant webhooks can schedule a bounded retry of
  an unsuccessful delivery. None of these alarms checks a chain or polls a provider.
  A blocked or missed provider event requires redelivery or an explicit
  authorized recovery action. There is no background sweep.

## Merchant reporting and callback delivery

An owner can read the schedule with
`wallet.merchant_sales_report({view: "delivery"})` or
`wallet.manage_merchant_automation({action: "report_status"})`.
Use a separate sales query for branch, register or date filters. The
[MCP App](../../apps/api/src/mcp/wallet-cards.ts) opens the private
wallet for changes. Neither read enables WhatsApp delivery.

The [wallet report controls](../../prototypes/landing/wallet/reports.tsx)
let the owner opt in, change cadence or pause. The
[report handler](../../apps/api/src/merchant/reports.ts) validates the
owner binding, linked recipient and configured template. Each due alarm
prepares totals for the elapsed period. A failed or uncertain send remains
visible. Wallet notices let the owner and subscribed MCP clients refresh
`pasillo://wallet/sales?view=delivery`.

A merchant [callback](../../apps/api/src/merchant/callbacks.ts) posts the
raw JSON payload with `x-pasillo-webhook-event`,
`x-pasillo-webhook-signature` and `idempotency-key`. Verify the signature
over the raw body and deduplicate by that key. A transport failure or
HTTP 408, 425, 429 or 5xx can trigger delivery attempts after 5, 30, 120
and 600 seconds. Retrying delivery never initiates another charge.

## Verification

```sh
bun run hono:agent routes api
bun --no-env-file test apps/api/src/e2e-pasillo.integration.test.ts apps/api/src/cashflow.test.ts apps/api/src/stellar-events.test.ts apps/api/src/stellar-receipts.test.ts
bun --no-env-file test apps/api/src/fx apps/api/src/approval apps/api/src/merchant apps/api/src/ramp
bun --no-env-file test apps/api/src/mcp apps/api/src/wallet-session.test.ts
bun run hono:agent verify api
```

Before rollout, verify delivery from the actual senders in a test environment.
A passing local signature test proves the receiver's behavior. It cannot prove
the provider is sending callbacks or that an account has provider approval.

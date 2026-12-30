# Decision record. How Pasillo confirms payments

A customer should see the same payment status in WhatsApp, the wallet, the
merchant checkout and Desk. The API owns that status. It records the proof
once and tells each authorized view which data changed.

## Decision

Persist the intent before submission. Treat a transaction hash as a way to
locate a transaction. Treat confirmation as a separate fact. When a provider
returns a confirmed transaction, run the same settlement logic in the request.
When it returns a submission, a signed push that matches the stored operation
is the fast path. A durable check on the server is the safety net. It asks the
network about the recorded transaction until the payment is final or can no
longer be included. Both use the same settlement logic. A client never checks
the chain.

```mermaid
flowchart TD
  A["Owner approves an intent"] --> B["Submit once and persist the result"]
  B -->|Confirmed| C["Verify the transfer and update its operation"]
  B -->|Submitted| D["Wait for a matching event or the next check"]
  E["Authenticated relay, chain or provider"] --> D
  K["Payment check reads a Stellar node"] --> D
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
| `/v1/webhooks/treasury`                                   | Sign the exact JSON body with `TREASURY_WEBHOOK_SECRET` and `x-harness-signature`.                                                | Apply [treasury evidence](../../apps/api/src/treasury-receipts.ts) to an authorized transfer.                                                                          |
| `/v1/webhooks/moneygram` and `/v1/webhooks/ramp?anchor=…` | Verify `Signature` or `X-Stellar-Signature` with the [pinned provider key](../../apps/api/src/ramp/provider.ts) and callback URL. | Match the anchor session and reconcile the provider state with the on-chain payment.                                                                                   |
| `/v1/kyc/didit/webhook`                                   | Didit signature and timestamp bound to the registered verification session.                                                       | Update the matching identity check.                                                                                                                                    |

For internal service signatures use `signServiceRequest`. For raw-body
signatures use `signHmacPayload`. These sign different inputs. An internal
service key does not authorize either production chain sink. The separate
`/v1/webhooks/deposits` route takes a signed internal service request.
Never give a chain indexer the internal service credential.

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

## When no event arrives

The person who paid and the person who waits both need an answer, even when a
push is lost. Before an approval is consumed, a claim is paid out or an account
is deployed, the Worker arms one [payment check](../../apps/api/src/approval/payment-checks.ts)
in the `PAYMENT_CHECKS` Durable Object. In production an approval is refused,
and stays usable, when the check cannot be armed.

The first check runs after 3 seconds. Each later wait is half the age of the
broadcast, up to 5 minutes in the first hour and up to 6 hours after it. The
checks stop after 7 days, because Stellar nodes keep transactions for that
long. A payment without an answer by then stays unresolved and visible as
stuck. A new step of the same approval starts the short waits again.

A check reads the recorded hash with `getTransaction`. When a relay accepted a
job without naming its transaction, the check asks the relay for the hash of
that job first. It never sends a transaction. A payment that a push already
settled is read once as well. The check goes on while a message to the person
who was paid can still go out.

| What the check finds                                      | What it does                                                                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| The transaction is in a ledger, successful or failed      | Files the result through `onTransactionFinality`, like a push. A second report of the same result changes nothing. |
| The transaction moved money                               | Files each transfer like a push, so whoever was paid gets the message and sees it in an open wallet.               |
| The transaction can no longer be included                 | Marks the payment as failed and releases what it reserved.                                                         |
| The approval was taken up 2 minutes ago and never sent    | Marks the payment as failed. The journal then refuses a late broadcast.                                            |
| The payment failed and still holds a request or a charge  | Releases it again. The release is safe to repeat.                                                                  |
| No answer, or a node that does not hold the whole history | Leaves the payment open and checks again later.                                                                    |

A missing transaction alone never proves a failure. The proof depends on who
built the envelope:

- The Worker built it. The envelope has a time bound of 60 seconds. The proof is
  a node that holds every ledger of that window, has closed a ledger after it
  and does not know the hash.
- A relay built it. The relay may wrap one signed approval in several envelopes,
  so its own "failed" status is not proof. The approval works once and expires
  after 360 ledgers, about 30 minutes. Using it leaves a nonce entry on the
  ledger for at least the network's minimum time. The proof is an expired
  approval without that entry, read while the entry would still be visible.
  That is possible for about 25 minutes, so the checks stay frequent until then.

A relay can also create an account from a request that carries no signed
approval. Such a creation has neither proof. After one hour the check looks for
the account itself. It finishes the registration when the account exists and
marks it as failed when it does not. No money is at stake, and the customer can
start again.

Arc payments have no such check. They need their push.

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
  for the exact due event. A return that cannot be sent, or that the network
  refuses or drops, is tried again until the money is back. The tries become
  rarer with time, up to six hours apart. Merchant webhooks can schedule a
  bounded retry of an unsuccessful delivery. Only the payment check reads a
  chain, and only for a payment that Pasillo sent. A blocked or missed event
  from any other provider requires redelivery or an explicit authorized
  recovery action.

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

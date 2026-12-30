# Pasillo signing architecture

A WhatsApp number identifies a conversation. An authenticated browser can
show the owner's wallet. A passkey authorizes a particular operation.
Only matching settlement evidence changes a pending payment to confirmed.

## Authority

| Caller                   | Allowed action                                           | Boundary                                                                                                                                                    |
| ------------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WhatsApp, Desk or MCP    | Read within the grant or prepare a review                | The [wallet policy](../../packages/wallet-core/src/policy.ts) rejects phone-only signing, arbitrary contract calls and mixing customer funds with treasury. |
| Connected wallet         | Select a recipient, enter an amount or prepare a request | The Worker checks the owner, available balance and [spending limits](../../apps/api/src/approval/limits.ts). A login code cannot sign a payment.            |
| Scoped permission holder | Prepare an operation within the approved terms           | The [permission checks](../../apps/api/src/approval/permission.ts) bind the owner, action and constraints. The customer still approves the debit.           |
| Passkey holder           | Approve the displayed terms on the configured origin     | The [ceremony](../../apps/api/src/approval/routes.ts) verifies the credential, proof, expiry and operation.                                                 |
| Escrow signer            | Pay the reserved claim or return it to its sender        | [Claim handling](../../apps/api/src/approval/claims.ts) checks funding, destination and the winning reservation.                                            |
| Treasury operator        | Approve a separate settlement or policy change | The [treasury run](../../apps/api/src/treasury-run.ts) checks the passkey proof, the policy version, the budget and the approved terms each time before the Worker signs. |

The [unified Worker](../../apps/api/src/app.ts) serves the private approval
page outside the MCP App. Use the one-time link on its original HTTPS
origin. The ceremony rejects framing. Keep the token out of model output,
analytics, referrers and shared logs. `POST /v1/recovery/initiate` returns
HTTP 503. A lost credential cannot be replaced by a WhatsApp confirmation.

## Canonical intent binding

[Wallet core](../../packages/wallet-core/src/intent.ts) serializes the
following fields in order. It encodes the resulting JSON as UTF-8 and
computes its SHA-256 digest. An absent recipient memo becomes `null`.

```text
domain = pasillo:wallet-intent:v1
intentId, customerId, lane, actionKind, family, network, walletAddress
asset, assetDecimals, recipientAddress, recipientMemo, beneficiaryId
amountMinor, feeMinor, displayCurrency, displayAmountCents, displayFeeCents
nonce, expiresAt
```

The hash binds both the exact units and the amounts shown to the customer.
The authorization route checks the stored intent and its preparation.
Changing the beneficiary, price, fee or expiry requires a fresh review.

## Registration and approval

The onboarding flow creates a session at `POST /v1/onboarding/sessions`.
The owner opens `/onboard/:sessionId` and registers a passkey. The Worker
checks the [registration](../../apps/api/src/approval/registration.ts) at
`POST /v1/onboarding/:sessionId/complete`. Deployment and registration are
separate facts. An account awaiting deployment remains unavailable.

```mermaid
sequenceDiagram
  participant Entry as WhatsApp, wallet or Desk
  participant App as Pasillo Worker
  participant Browser as Owner browser
  participant Relay as Stellar relayer
  participant Sink as Authenticated event source

  Entry->>App: Prepare intent and check policy
  App-->>Browser: Review at /approve/:intentId with a one-use token
  Browser->>App: GET /v1/approvals/:intentId/prepare
  App-->>Browser: Operation terms and passkey challenge
  Browser->>Browser: Verify user and sign
  Browser->>App: POST /v1/approvals/:intentId/authorize
  App->>App: Check terms, verify proof and reserve submission
  App->>Relay: Submit the authorized operation
  alt Confirmed in the response
    Relay-->>App: Return transaction evidence
    App->>App: Apply matching confirmation
  else Queued or submitted
    App-->>Browser: Pending
    Sink->>App: Deliver transaction evidence
    App->>App: Resolve the reserved operation
  end
  App-->>Browser: Notify the scoped view
```

Service callers stage approvals at `POST /v1/approvals/intents`. The
browser can use `/v1/ceremonies/:id/events` for changes and
`/v1/ceremonies/:id/status` for a current snapshot. A refresh must never
submit the transaction again.

## Stellar signing

The [Stellar adapter](../../packages/wallet-stellar/src/adapter.ts) and
[Soroban encoder](../../packages/wallet-stellar/src/soroban-xdr.ts) prepare
the invocation and authorization entries. For `preimage-v1` the challenge
is the base64url encoding of the authorization digest. That digest binds
the account and context rule IDs to the Soroban signature payload.
The canonical intent hash cannot replace this challenge.

The [assertion verifier](../../packages/wallet-core/src/intent.ts) checks
the expected origin, relying party hash, challenge, user presence, user
verification and P-256 signature. A positive signature counter must exceed
the stored counter. The encoder normalizes the signature to low-S form for
the contract.

The [relayer](../../packages/wallet-stellar/src/relayer-proxy.ts) decodes
the host function. It checks the approved account WASM for deployment.
Invocation checks depend on the network, target and method. They cover
allowed token transfers, account rule changes, pinned vault operations and
enabled CCTP calls. Never forward an arbitrary host function from chat.

The [submission journal](../../apps/api/src/approval/broadcast.ts) retains
the evidence needed to match a later receipt. A lost response preserves
the reservation. A confirmed receipt or a removal follows the
[settlement rules](../architecture/PASILLO-EVENTS.md#stellar-transaction-evidence).

## Claims, refunds and other networks

- A funded link has its own escrow operation. `POST /v1/claims/:claimId/redeem`
  and the [expiry alarm](../../apps/api/src/approval/claim-expiry.ts)
  compete for the same claim. A [payout](../../packages/wallet-stellar/src/claim-payout.ts)
  has its own proof, distinct from the original deposit.
- A paid merchant charge needs a separate refund authorization and matching
  [receipt](../../apps/api/src/merchant/receipts.ts). An unsuccessful
  refund must leave the original payment visible.
- An [exchange](../architecture/CURRENCY-EXCHANGE.md) is one Stellar call. The
  passkey signs its currencies, its amount and the least that must arrive. The
  network refuses it when less would arrive.
- No customer can open, use or pay from an account on Arc. Those requests fail
  with `EVM_SUBMITTER_NOT_CONFIGURED`, because a key outside the customer's
  device would control it.

## Evidence

The [Stellar verifier](../../scripts/verify-stellar-testnet-slice.ts) can
inspect transaction
`793fd852dce330b136368337485d3954e9b6203b0e29e733599cb150361837b3`
while the configured testnet service retains it. The verifier replays
activity and removals locally. The [submission notes](../../submissions/pasillo/README.md)
describe the evidence limits. This one transfer says nothing about live
FX, cash pickup or bank payout availability.

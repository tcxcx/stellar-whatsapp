# Pasillo wallet SDK and Worker interfaces

[Wallet core](../../packages/wallet-core/src/types.ts) defines the account,
intent, simulation and adapter contracts. The [application Worker](../../apps/api/src/app.ts)
supplies identity, policy, credentials, persistence and network configuration.
An SDK method alone does not establish that a route is enabled.

## Package ownership

| Area                 | Implementation                                                                                                                                                                             | Responsibility                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Accounts             | [WalletAdapter](../../packages/wallet-core/src/types.ts)                                                                                                                                   | Account creation, discovery, balances, preparation, simulation, submission and status reads                                         |
| Intent               | [Canonical intent](../../packages/wallet-core/src/intent.ts)                                                                                                                               | Canonical serialization, intent hash, proof and integrity checks                                                                    |
| Customer policy      | [Wallet policy](../../packages/wallet-core/src/policy.ts) and [approval limits](../../apps/api/src/approval/limits.ts)                                                                     | Authorization method, customer limits and required valuation                                                                        |
| Stellar              | [Adapter](../../packages/wallet-stellar/src/adapter.ts), [Soroban XDR](../../packages/wallet-stellar/src/soroban-xdr.ts) and [relayer](../../packages/wallet-stellar/src/relayer-proxy.ts) | Pinned accounts and assets, simulation, passkey authorization and submission                                                        |
| Arc                  | [EVM adapter](../../packages/wallet-evm/src/adapter.ts)                                                                                                                                    | Reads the balance of a recorded address. Nothing can be sent from it, and a try fails with `EVM_SUBMITTER_NOT_CONFIGURED`.          |
| Currency exchange    | [Prices and terms](../../apps/api/src/fx/exchange.ts), [router call](../../packages/wallet-stellar/src/exchange.ts) and [approval check](../../apps/api/src/approval/swap.ts)              | Quote, least amount received, one signed swap inside the customer's account, and the receipt                                        |
| Claim escrow         | [Claim payouts](../../packages/wallet-stellar/src/claim-payout.ts) and [claim state](../../apps/api/src/approval/claims.ts)                                                                | Funding proof, payout reservation and a separate escrow signer for redemption or return                                             |
| Cross-chain transfers | [CCTP transport](../../apps/api/src/cctp.ts), [Axelar transport](../../apps/api/src/axelar.ts) and [their durable run](../../apps/api/src/cctp-transfers.ts) | Sending, attestation, arrival, retries and finality between Stellar, Arc and the other networks |
| Operator treasury    | [Treasury policy](../../packages/wallet-core/src/treasury-policy.ts) and [treasury run](../../apps/api/src/treasury-run.ts) | Operator route, allowed asset, budget, passkey terms and permission to sign |
| Activity             | [Cashflow](../../apps/api/src/cashflow.ts) and [insights](../../packages/intelligence/src/wallet-insights.ts)                                                                              | Confirmation, removal and weekly totals from active movements                                                                       |
| Persistence          | [Store contract](../../packages/db/src/store.ts) and [D1 store](../../packages/db/src/d1-store.ts)                                                                                         | Approvals, one-use credentials, operations, evidence and delivery records                                                           |
| Intelligence         | [Tool executor](../../packages/intelligence/src/tool-executor.ts) and [provider selection](../../packages/intelligence/src/providers.ts)                                                   | Scope checks, structured reads and preparation of financial actions                                                                 |

## Browser contract

The Worker serves the [wallet client](../../prototypes/landing/wallet/wallet.tsx)
at `/wallet/` on the configured HTTPS origin. Browser sessions and individual
passkey ceremonies have separate lifetimes.

| Method and path                                                      | Result                                                      |
| -------------------------------------------------------------------- | ----------------------------------------------------------- |
| `GET /v1/wallet/session`                                             | Connection state and when it ends, without extending it     |
| `POST /v1/wallet/session`                                            | Redeems the single-use WhatsApp login code                  |
| `DELETE /v1/wallet/session`                                          | Ends the browser session                                    |
| `DELETE /v1/wallet/sessions`                                         | Ends every session of the customer, on every device         |
| `GET /v1/wallet/overview`                                            | Owner snapshot, availability and requests to pay            |
| `GET /v1/wallet/activity` and `GET /v1/wallet/activity.csv`          | Filtered history, one page or as a spreadsheet file         |
| `GET /v1/wallet/charges` and `GET /v1/wallet/reports`                | Authorized checkout details, filters and merchant reports   |
| `GET /v1/wallet/webhooks` and `POST /v1/wallet/webhooks`             | Owner-scoped callback settings                              |
| `GET /v1/wallet/cash` and `GET /v1/wallet/cash-terms`                | Cash sessions and supported provider terms                  |
| `POST /v1/wallet/cash-estimate` and `POST /v1/wallet/cash-reference` | Provider estimate or private pickup reference               |
| `GET /v1/wallet/preview` and `POST /v1/wallet/preview`               | The relevant payment or claim details                       |
| `POST /v1/wallet/actions`                                            | A validated wallet command with an `Idempotency-Key` header |
| `POST /v1/wallet/nearby`                                             | Opens, joins, confirms or leaves a meeting of two phones    |
| `GET /v1/wallet/nearby/:id`                                          | Meeting state, readable only by the two people in it        |
| `POST /v1/wallet/receipts`                                           | Reads the photo of a bill without keeping it                |
| `GET /v1/wallet/splits` and `POST /v1/wallet/splits`                 | The bills someone shares with others, or a change to one    |
| `GET /v1/wallet/splits/:id`                                          | One shared bill, readable only by the people at its table   |
| `GET /v1/wallet/events`                                              | An authenticated WebSocket upgrade for owner changes        |

A customer who lost their phone sends `Pasillo logout` on WhatsApp. It ends the
same sessions as `DELETE /v1/wallet/sessions`. Both also cancel sign-in codes
that were not used yet.

The [activity schema](../../packages/activity/src/index.ts) defines the history
lines, the filters and the spreadsheet. The
[history reader](../../packages/intelligence/src/activity.ts) shows one line per
event and takes its status from the approval, request, charge, cash order or
movement that owns it. The session decides whose records are read.

The [action schema](../../apps/api/src/wallet/contract.ts) defines valid
commands. The [meeting schema](../../packages/nearby/src/index.ts) defines the
nearby commands and replies. A meeting can be joined for 60 seconds, then lasts
three minutes from the join. It only selects who receives the money. A `send` command turns a ready meeting into one approval,
and the sender still signs it with a passkey. The
[operation store](../../apps/api/src/wallet/operations.ts) handles retries. A transfer
draft returns a review step. The separate
[signing ceremony](../security/SIGNING-ARCHITECTURE.md) binds the approved
operation to the credential.

The [split schema](../../packages/nearby/src/split.ts) defines the commands and
replies for sharing a bill. People can join its table for 30 minutes, or until
the host asks them to pay. Each guest then has an ordinary payment request, and
their part counts as paid only when that request does.

## MCP Code Mode

The [MCP gateway](../../apps/api/src/mcp/server.ts) runs inside the same
Worker at `/mcp`. The [canonical catalog](../../packages/harness/src/tool-catalog.ts)
has 33 tools in `whatsapp`, `wallet`, `approvals`, `memory` and `session`.
The public interface has four tools.

| Tool           | Access                                                                  |
| -------------- | ----------------------------------------------------------------------- |
| `search`       | Finds operations within the caller's grant                              |
| `describe`     | Returns a permitted operation's signature and constraints               |
| `execute_read` | Runs authorized reads                                                   |
| `execute`      | Accepts authorized mutations, including drafts that need human approval |

`?read_only=true` removes `execute`. A `toolsets` filter narrows the grant.
Unknown toolsets return HTTP 400. The [argument and repetition guards](../../packages/harness/src/meta-guards.ts)
bound decoded input and detect repeated results. Large outputs use
D1-backed stashes and chunked `resources/read`. The budget for ordinary
tool output is 32 KB.

## MCP App resources

The [resource catalog](../../apps/api/src/mcp/resources-prompts.ts) checks
the granted toolsets and ownership. `ui://pasillo/app` contains the App.
Its [bridge](../../packages/ui/src/mcp-app-bridge.ts) renders approved
[wallet cards](../../apps/api/src/mcp/wallet-cards.ts) and handles host
capabilities. Private action URLs travel in `_meta`. The
[model projection](../../packages/intelligence/src/tool-visibility.ts)
removes private fields from ordinary tool output.

| Resource                        | Scope                                                 |
| ------------------------------- | ----------------------------------------------------- |
| `pasillo://whatsapp/wallet`     | Wallet overview, masked contacts or configured tools  |
| `pasillo://wallet/charges`      | Merchant charge list or owned charge details          |
| `pasillo://wallet/sales`        | Sales filters or the owner's `view=delivery` settings |
| `pasillo://wallet/permissions`  | Scoped permissions and status                         |
| `pasillo://wallet/verification` | Verification state                                    |
| `pasillo://approvals/list`      | Authorized approval list                              |

A resource change prompts a fresh authorized read in a host that supports
subscriptions. Returning to the app or selecting refresh can also initiate
a read. A host with link support can open a private action in a separate
browser. An embedded card cannot complete a passkey ceremony.

## Operational evidence

The [event contracts](PASILLO-EVENTS.md) describe which receipts advance
the operation and how removals affect activity. The [release checks](../handoff/PASILLO-RELEASE.md)
list the bindings and credentials needed for each integration.
[Guardian recovery](../security/RECOVERY.md) is unavailable.

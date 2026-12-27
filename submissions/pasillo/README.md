# Pasillo

_Your money speaks every currency._

Pasillo is a WhatsApp wallet built for Stellar Hacks Full Orbit 2026.
A sender can choose a contact in chat, review a transfer in the wallet
and authorize the payment with a passkey. A merchant can issue a QR code
and see a paid order once Pasillo verifies the transfer.

[Product architecture](../../docs/architecture/PASILLO.md) · [Design system](../../DESIGN.md) · [Event contracts](../../docs/architecture/PASILLO-EVENTS.md)

## What a customer can do

- **Connect.** A WhatsApp sign-in request leads to a single-use browser
  code. A new customer registers a passkey. The signed-out screen shows
  the connection steps without sample balances or activity.
- **Send or collect.** Select a saved recipient or enter an international
  phone number. Review the amount and currency. A funded claim lets the
  recipient collect money. A payment request asks the payer to approve a
  new debit.
- **Accept a payment.** A checkout can start from a merchant code, link
  or QR. Refunds have separate approvals and settlement records.
  The owner can opt into sales reports in the wallet.
- **Check activity.** Confirmed movements feed the weekly spending
  and savings views. An indexed removal corrects the affected entry.

WhatsApp, Desk and the MCP App share the [tool catalog](../../packages/harness/src/tool-catalog.ts).
The assistant can prepare a transfer. The sender makes the decision on
a separate [approval page](../../apps/api/src/approval/pages.ts).
The MCP App provides a private action to open that page outside the host frame.

## What the verifier demonstrates

The [Stellar verifier](../../scripts/verify-stellar-testnet-slice.ts)
reads public testnet data. It checks pinned contracts, the transaction
envelope, ledger inclusion and the USDC transfer event. It then replays
the transfer against a local Worker and database. The local checks cover
duplicate delivery, the wallet and MCP readouts, a removal and a late delivery.

The two parts of the result have different meanings. `liveTestnet` records
what Stellar RPC returned. `localReplay` records what the application did
with that evidence. The removal is a test input. Running the verifier sends
no money or customer messages.

An earlier testnet example used transaction
`793fd852dce330b136368337485d3954e9b6203b0e29e733599cb150361837b3`.
The verifier accepts a hash with `--tx` while the configured RPC retains
the transaction and ledger. Without a hash it looks for a recent eligible
transfer. Insufficient RPC history can prevent verification.

## Reproduce the checks

Use Bun at the repository root. The local Hono check exercises the unified
application Worker, including MCP.

```sh
bun install
bun run verify:all
bun run hono:agent verify api
bun --no-env-file test scripts/verify-stellar-testnet-slice.test.ts
```

The following read-only check also requires access to Stellar testnet RPC.

```sh
bun --no-env-file scripts/verify-stellar-testnet-slice.ts
```

## Deployment boundaries

The checked-in configuration uses test networks. A verified Stellar payment
does not establish a bank payout, identity check, Arc mint, exchange or cash
pickup. Each operation requires its own evidence. The Ecuador illustration
identifies the selected market. Pasillo has no direct Ecuadorian bank payout
adapter. Only configured providers can supply an offer or a cash session.

The [release checklist](../../docs/handoff/PASILLO-RELEASE.md) covers
operator credentials, messaging permissions, network selection, database
migrations and event delivery. A local test cannot establish that those
services are active in a deployment.

## Pre-existing work

The project builds on the team's earlier work. The submission period covers
December 14 through December 29, 2026.

| Earlier project                                          | Reused work                                                                                                 |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `tcxcx/omnichannel-harness` at `666f6c9d`                | WhatsApp integration, four-tool MCP Code Mode, Rust and WASM memory, and the Yellow Tray approval interface |
| `BuFi007/fx-pasillo` at `c4482266` and `BuFi007/desk-v1` | Prior ramp design, the Arc asset registry and account configuration                                         |

This repository connects the Stellar account, passkey review, wallet activity
and merchant checkout to those components. The [wallet SDK guide](../../docs/architecture/WALLET-SDK.md)
maps those responsibilities to the current packages.

# Pasillo wallet architecture

A customer can begin a payment in WhatsApp and finish it in the browser.
Pasillo keeps the same recipient, amount and approval across that change of
device or interface. The assistant prepares the action. The account owner
checks it and signs. Customer activity changes when the Worker receives
evidence for the operation.

## One application Worker

The [Hono application](../../apps/api/src/app.ts) owns the API, wallet,
WhatsApp webhook, MCP gateway, approvals, merchant checkout, FX, ramps and
treasury routes. The separate [memory Worker](../../apps/memory) supplies
conversation memory. The [Web Desk](../../apps/web) gives operators a
workspace view and an approval tray.

```mermaid
flowchart LR
  Chat["WhatsApp Cloud API"] --> Inputs["apps/api"]
  Desk["Web Desk"] --> Inputs
  Host["MCP host"] --> Inputs
  Wallet["Wallet"] --> Inputs
  Inputs --> Tools["Intelligence and Code Mode"]
  Tools --> Review["Pending approval"]
  Review --> Owner["Owner passkey"]
  Owner --> Submit["Configured submitter"]
  Submit -->|Confirmed| Evidence["Settlement checks"]
  Submit -->|Submitted| Wait["Pending evidence"]
  Wait --> Evidence
  Push["Authenticated provider events"] --> Evidence
  Evidence --> DB["D1 operations and cashflows"]
  DB --> Notices["Scoped change notifications"]
  Notices --> Wallet
  Notices --> Desk
  Notices --> Host
```

The [tool catalog](../../packages/harness/src/tool-catalog.ts) describes 33
canonical tools. External clients see up to four public MCP tools.
The [MCP App](../../apps/api/src/mcp/resources-prompts.ts) uses
`ui://pasillo/app` to present authorized results. Approval links stay in
private transport metadata. The host opens the review outside the embedded
app. Tool calls cannot sign money movements.

## Identity and account availability

[Browser sessions](../../apps/api/src/wallet-session.ts) link a single-use
WhatsApp code to a customer and the wallet origin. The session lets the
customer inspect their account and prepare a payment. Signing still requires
the customer's registered credential. Using a session keeps it open. It ends
after a time without use, and at a fixed maximum however much it is used. The
phone app has longer limits than a browser. Both are in one table,
`sessionLimits`. A disconnected wallet displays connection steps. A failed
balance read shows an unavailable state.

Payments, deposits and exchanges use the Stellar smart account, because that
account checks the customer's passkey on chain. A customer record can also
contain an Arc address. It is [view-only](CURRENCY-EXCHANGE.md#money-on-arc).
[Live balances](../../apps/api/src/balances.ts) count only the main account as
available and list the rest apart. When one network cannot be read, the other
one stays visible and the missing part is named.

## Payments and requests

The [wallet action handler](../../apps/api/src/wallet/actions.ts) and the
[tool executor](../../packages/intelligence/src/tool-executor.ts) use
owner-scoped data. The [payment resolver](../../apps/api/src/wallet/payment.ts)
checks the recipient and existing request, charge or refund before preparing
a transfer.

1. In WhatsApp, the sender selects a wallet contact or enters a phone
   number with country code. The picker masks saved numbers. It can offer
   up to three distinct amounts from confirmed transfers to that contact.
   The current main account must cover each amount in its original currency.
2. A sender can type an amount and USD or EUR in response to the contact
   prompt. The [bot](../../packages/whatsapp/src/bot.ts) keeps that selection
   for less than ten minutes. It checks a tapped suggestion again. A stale
   amount requires a fresh choice.
3. Pasillo resolves the destination and checks the balance and spending
   limits. A missing price for a required limit check blocks preparation.
   The review shows the destination and the amount before the owner signs.
4. A direct transfer pays a linked recipient. A funded claim reserves
   money in escrow until a redemption or return wins the reservation.
   A payment request leaves the payer free to decline.
5. A confirmed operation updates the related records. A submitted operation
   remains pending. A WhatsApp delivery receipt describes the message only.

Profile media is optional. An owner can send a photo captioned `/avatar`
and remove it with `/avatar remove`. [Contact visibility](../../apps/api/src/wallet/contacts.ts)
requires that both people saved each other. Pasillo never infers identity
from a picture.

## Merchant operations

A merchant can create a fixed or variable charge and share a payment code,
QR or link. A [checkout](../../apps/api/src/merchant/routes.ts) must match
the correct charge, amount and merchant. Refunds require separate approval
and evidence. The [receipt handler](../../apps/api/src/merchant/receipts.ts)
reconciles replacements and removed inclusions.

Owners can inspect totals in the wallet or call `wallet.merchant_sales_report`.
The `delivery` view shows the report schedule. The `report_status` action
on `wallet.manage_merchant_automation` opens the private wallet controls.
Only the owner can opt into or pause delivery there. The
[report handler](../../apps/api/src/merchant/reports.ts) checks the recipient
before sending. Merchant callbacks use a separate signed delivery channel.

## Routes depend on configuration

| Customer goal            | Source of availability and completion                                                                                                                                                                                                            |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Convert money            | [The exchange](CURRENCY-EXCHANGE.md) changes dollars and euros into each other. It is offered only while a pool can change the money both ways. A rate alert cannot start one.                                                       |
| Deposit or withdraw cash | [Anchor configuration](../../apps/api/src/ramp/provider.ts) determines support, including MoneyGram. A partner session, funding transfer and completed pickup are separate facts. A country flag alone offers no payout route.                   |
| Verify identity          | [Didit](../../apps/api/src/didit) supplies the verification session. Its authenticated result updates the associated customer.                                                                                                                   |
| Move savings             | [Vault checks](../../apps/api/src/savings.ts) require the configured network and underlying asset.                                                                                                                                               |
| Rebalance operator funds | [Treasury runs](../../apps/api/src/treasury-run.ts) sign only for the workspace that holds the treasury keys, and only what its owner approved with a passkey. [Circle](../../apps/api/src/cctp.ts) or [Axelar](../../apps/api/src/axelar.ts) carries the money. A customer account cannot be the source. On WhatsApp only that owner can ask for it. |

The [event contracts](PASILLO-EVENTS.md) define proof, replay, removal and
notification behavior. The [release checks](../handoff/PASILLO-RELEASE.md)
cover provider access, environment selection, subscriptions and migration
requirements. The checked-in Worker configuration targets test networks.

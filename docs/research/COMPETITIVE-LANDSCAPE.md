# Pasillo product comparisons

Use these references to review the customer experience. The
[repository inventory](REPOSITORY-INDEX.md) and
[comparative analysis](COMPARATIVE-ANALYSIS.md) record earlier research.
A source snapshot can establish what that version contained. It cannot
establish a competitor's current custody model, fees or service coverage.

## What to compare

| Design reference | Question for a reviewer                                              | Pasillo behavior to check                                                                                                                                                                          |
| ---------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Félix Pago       | Can a sender understand the next step before opening WhatsApp?       | Check the [landing page](../../prototypes/landing/site.js) and the first message. The sender should see the selected destination and any available terms without an invented fee or delivery time. |
| ChatterPay       | How quickly can someone repeat a payment to a known contact?         | Choose a [saved contact](../../packages/whatsapp/src/bot.ts). Only confirmed past amounts covered by the available balance can appear as suggestions. A sender can enter a different amount.       |
| Chipi Pay        | What separates a signed-in session from permission to spend?         | Open a [permission](../../apps/api/src/approval/permission.ts), inspect its scope, then prepare an allowed operation. Spending still requires the owner's approval.                                |
| SendAm           | What happens when a payment takes longer than a conversation?        | Follow a [pending operation](../architecture/PASILLO-EVENTS.md) across WhatsApp and the wallet. A message receipt and a payment confirmation have different meanings.                              |
| Kustodia         | Who holds the funds while a recipient decides whether to claim them? | Trace [claim funding, redemption and return](../../apps/api/src/approval/claims.ts). Each movement has separate evidence.                                                                          |

## Claims reviewers can verify

The [signing flow](../security/SIGNING-ARCHITECTURE.md) binds a passkey to
a specific operation. The [MCP gateway](../architecture/WALLET-SDK.md)
limits discovery and execution to the caller's grant. A model can prepare
a review. It cannot sign in place of the owner.

Country art on a [wallet](../../DESIGN.md) identifies the selected market.
For Ecuador, the Andean condor identifies a USD market. Before promising
cash pickup, verify the configured MoneyGram route, available terms,
customer eligibility and provider status. Pasillo has no direct Ecuadorian
bank payout adapter. A Stellar transaction cannot establish local delivery.

For release evidence, record the environment, selected route, accepted
terms and the final event for the specific operation. The
[submission notes](../../submissions/pasillo/README.md) separate local
checks from on-chain evidence.

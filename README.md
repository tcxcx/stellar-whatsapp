![Pasillo](./docs/assets/pasillo-banner.jpg)

# Pasillo

Pasillo connects a WhatsApp conversation, a passkey wallet and a merchant
checkout. A customer can ask the assistant to prepare a payment, review the
recipient and amount in the wallet, then sign with a registered passkey. A
verified transfer updates activity, the checkout and authorized receipts.

The checked-in deployment uses test networks. Start with the
[release checks](./docs/handoff/PASILLO-RELEASE.md) before connecting real
customers. The [design system](./DESIGN.md) describes the public site,
signed-out state and authenticated screens.

<p align="center">
  <img src="./docs/assets/demo-landing.webp" alt="Pasillo landing page design walkthrough" width="100%" />
</p>

## Customer journeys

- **Connect.** Open `/wallet/`, start the WhatsApp conversation and redeem a
  single-use login code. New account registration uses an owner passkey.
  The signed-out page has no example balance, transaction history or contacts.
- **Check funds.** Home separates the amount available in the main account
  from the combined portfolio. Partial prices stay marked. Activity and
  insights show confirmed movements, weekly spending and savings rate.
- **Send or request.** Start with a phone number, wallet or link. Confirm the
  actual recipient and funding source. Payment links use escrow. A request
  lets the payer decide whether to pay. The customer can review previous
  approvals, claim status and receipts.
- **Convert.** Review a live offer from Stellar USDC into an available Arc
  asset. Check the issuer, fees, expiry and minimum received before signing.
  [Provider configuration](./docs/architecture/STABLEFX-ACCESS-AND-FX-ENGINE.md)
  determines which routes are available. An FX alert only sends a notice.
- **Accept payments.** A merchant can issue a charge, QR, payment code or
  link, review checkout status and request a refund. Sales and payout views
  use persisted records. A report schedule requires explicit opt-in.
- **Deposit, withdraw and save.** Use enabled anchor sessions, including
  MoneyGram when configured. Cash pickup and wallet funding have separate
  states. Savings actions require a verified vault and underlying asset.
- **Control access.** Review spending limits and scoped preparation permissions.
  Each debit still requires approval. [Guardian recovery](./docs/security/RECOVERY.md)
  is unavailable.

## Architecture

```mermaid
flowchart LR
  WA["WhatsApp Cloud API"] --> API["apps/api"]
  W["Wallet and passkey review"] --> API
  D["Desk and MCP Apps"] --> API
  API --> I["Intelligence and four-tool Code Mode"]
  I --> A["Pending approvals"]
  A --> W
  API --> DB["D1"]
  API --> M["Memory Worker"]
  API --> S["Stellar, Arc and configured providers"]
  S --> P["Signed callbacks and Turbo events"]
  P --> API
  API --> C["Scoped change notifications"]
  C --> W
  C --> D
```

The [event contracts](./docs/architecture/PASILLO-EVENTS.md) describe the two
chain sinks, relay confirmations, provider callbacks and reorg tombstones.
Approval, redemption, checkout, refund and ramp handlers record confirmed
movements in process. A submitted transaction remains pending until evidence
arrives. The app uses no periodic chain reads or scheduled provider checks.

| Path | Responsibility |
| --- | --- |
| `apps/api` | Hono Worker, wallet sessions, WhatsApp, approvals, merchant POS, FX, ramps, treasury, webhooks, Durable Objects and `/mcp` |
| `prototypes/landing` | Source of the V6 static assets and wallet client, built into `apps/api/public` |
| `apps/web` | Next.js Desk and Yellow Tray |
| `apps/memory` | Rust/WASM memory and credential storage |
| `packages/db` | Store implementations and ordered SQL migrations |
| `packages/harness` and `packages/intelligence` | Tool discovery, capability checks, staging, turn execution and cashflow analysis |
| `packages/activity` and `packages/nearby` | Shapes shared by the API and its clients |
| `packages/ui` | Shared UI catalog and MCP App surfaces |
| `packages/whatsapp` and `packages/i18n` | Message parsing, localization, templates and media |
| `packages/wallet-core`, `packages/wallet-stellar` and `packages/wallet-evm` | Intent validation, passkey verification, chain adapters and provider proofs |

## Security and control

`/mcp` exposes `search`, `describe`, `execute_read` and `execute` over a
single catalog. Read-only clients cannot use `execute`. The caller's workspace,
wallet grant and tool selection apply at execution. Sensitive review details
stay in authorized views. A model cannot sign a transaction.

The owner reviews the exact intent at `/approve/:intentId`. Private pages
reject framing. The application checks the registered origin, challenge,
customer and account before signing. A disabled route cannot substitute
another provider or create a successful payment record.

For the vocabulary, see [GLOSSARY.md](./GLOSSARY.md). For provider and
account boundaries, see [the wallet SDK](./docs/architecture/WALLET-SDK.md).
For the streaming pipeline, see [Stellar and Arc setup](./infra/stellar/setup.md).

## Local development

Install Bun 1.4.4 to match CI. Run the local checks before configuring any real
account. Use `.env.example` for local settings. Keep all secret values out of
source control.

```sh
bun install
bun run hono:agent routes api
bun run hono:agent verify api
bun --no-env-file test apps/api/src/mcp
bun run local
```

`bun run local` serves the Worker at `https://localhost:8443` with local storage,
Durable Objects and the public Stellar test network. It makes its own keys, funds a
fee payer with test money and keeps everything in `.pasillo-local`, which git ignores.
It reads no `.env` or `.dev.vars` file. WhatsApp messages stay on your Mac at
`http://127.0.0.1:8444`, where you can write as anyone and read the replies. The command
prints how to trust its certificate on a simulated iPhone, open a wallet, add test
dollars and sign in. `bun run local --help` explains a test with two real phones.

Free wording such as "split $40 with Leo and Maya" and photos of bills need an AI model.
`bun run local --ai` uses the `GOOGLE_GENERATIVE_AI_API_KEY` or `OPENAI_API_KEY` of your
shell. What you write then goes to that company.

`bun run local:prove` starts a separate copy and proves the whole path in about a
minute. Two new people open wallets with passkeys in Google Chrome, pay each other
from WhatsApp, with a payment link and with their phones side by side, and see it in
their balance, history and messages. It also tries a used approval, an expired one,
someone else's passkey and too large an amount. It prints the time and the public
transaction of each step. Run it after a change to wallets, approvals or messages.
With `--no-feed` nothing outside Pasillo reports what happens on the network. Payments
between customers must still confirm and reach everyone. Only money from outside then
waits until its owner opens the wallet.

## Verification

```sh
bun run verify:all
bun run cf:build:web
bunx wrangler deploy --dry-run --config apps/web/wrangler.jsonc
bun run wallet:readiness --testnet
```

The release gate runs formatting, lint, type checks, TypeScript tests, the
harness gate, Hono verification and Worker dry runs. The readiness command
also checks configuration. It will report missing integrations in an empty
environment. Follow the [release guide](./docs/handoff/PASILLO-RELEASE.md)
for read-only remote checks and migration requirements.

## License

MIT. See [LICENSE](./LICENSE).

![Pasillo, a conversational global FX account](./docs/assets/pasillo-banner.jpg)

# Pasillo. A conversational global FX account

**Wise meets WhatsApp, powered by stablecoins.**

Pasillo is a WhatsApp-native global money account. Hold digital dollars, euros, yen, and other supported currencies. Exchange them with natural language or voice notes and send money internationally, protected by Face ID and Touch ID.

<p align="center">
  <img
    src="./docs/assets/demo-landing.webp"
    alt="Pasillo landing page walkthrough showing WhatsApp transfers, USD to EUR conversion, QR merchant checkout, and MoneyGram cash pickup"
    width="100%"
  />
</p>

Each customer uses one WhatsApp identity and one passkey to control two non-custodial smart accounts:

- **Primary Stellar smart account.** An OpenZeppelin `stellar-accounts@0.8.0` contract account (`C...`, deployed through `smart-account-kit@0.11.1`) handles trustline-free USDC receipts, XLM, WhatsApp transfers, on-chain spending limits, recovery guardians, and savings vault deposits.
- **Secondary Arc EVM smart account.** A Circle MSCA ERC-6900 or Safe `v1.4.1` smart account (`0x...`) holds native foreign-currency stablecoins including `EURC`, `MXNB`, `BRLA`, `GBPA`, `AUDF`, `JPYC`, `QCAD`, `KRW1`, `CHFAU`, `SEKAU`, `ZARU`, `PHPC`, `EURAU`, and `AUDD`.

Native USDC bridges directly between Stellar (CCTP Domain 27) and Arc (CCTP Domain 26) through Circle CCTP v2 contracts without wrapped USDC or synthetic Stellar balances.

## What customers can do in WhatsApp

<p align="center">
  <img
    src="./docs/assets/demo-tx.webp"
    alt="Pasillo transfer approval demo showing a 125.00 USDC payment sliding to approve and generating a WhatsApp payment link"
    width="340"
  />
</p>

- **Speak or type in 32 languages.** Every WhatsApp menu, deposit alert, Face ID approval screen, receipt, and Web Desk page supports all 32 languages in `packages/i18n`, including Arabic right-to-left layout and 32-language ElevenLabs OGG/Opus voice replies.
- **Exchange currencies with smart routing.** Liquid Stellar pairs check live Horizon DEX path payments first for 5-second settlement. Cross-chain pairs route through Circle CCTP v2 and `apps/fx` using LI.FI, Arc DEX, institutional StableFX, or labeled simulated RFQ.
- **Verify counterparties before signing.** Before rendering a Face ID prompt, Pasillo checks the customer's Rust `MemoryBrainDO` contact graph and blocklist, live Soroban RPC contract WASM hashes, Horizon account status, and optional read-only Stellar Raven MCP advisories.
- **Send payment links and requests.** Customers can create salted-code claimable payment links (`/claim/:claimId`) for recipients without a wallet yet, or share payment requests (`/pay/:requestId`).
- **Enforce spending caps and social recovery on-chain.** Customers can attach OpenZeppelin v0.8.0 `spendingLimitPolicy` daily caps and `thresholdPolicy` recovery guardians with a 24-hour recovery timelock.
- **Connect to real Stellar anchors.** `apps/ramp` discovers live SEP-1 `stellar.toml` metadata and starts SEP-24 interactive sessions (`testanchor.stellar.org` on testnet and curated anchors such as `mykobo.co` on mainnet) alongside Didit KYC and Ecuador bank payout adapters.
- **Explain transactions in plain words.** Customers can paste any Stellar transaction hash to receive a two-sentence text or voice summary in their chosen language with no blockchain jargon.
- **Save in vetted Soroban vaults.** Customers can deposit into allowlisted DeFindex and Blend vaults and view savings balances alongside USD and EUR in one fiat summary.
- **Pay human-readable handles.** Pasillo resolves SEP-2 federation handles (`user*domain`) and Soroban Domains (`.xlm`), caches verified destinations in Rust memory, and warns if a handle changes destination.
- **Set voice-driven FX rate alerts.** A 15-minute Cloudflare Worker cron checks active rate alerts and pushes a localized WhatsApp card when a target rate hits. Funds never move without a Face ID tap.

## Architecture

```mermaid
flowchart LR
  WA["WhatsApp Cloud (32 Locales + Voice)"] --> API["apps/api (Hono + 15m Alert Cron)"]
  WA --> Approval["apps/wallet-approval (WebAuthn + /claim + /pay)"]
  Desk["apps/web (32-Locale Operations Studio)"] --> API
  MCP["apps/mcp (4-Tool Code Mode Gateway)"] --> API
  API --> Memory["apps/memory (Rust/WASM MemoryBrainDO)"]
  API --> Raven["packages/stellar-raven (Read-Only Risk Checks)"]
  Approval --> Stellar["Primary Stellar Account (C... OZ v0.8.0)"]
  Approval --> Arc["Secondary Arc EVM Account (0x...)"]
  Stellar <-->|"Circle CCTP v2 (Domain 27 <-> 26)"| Arc
  API --> Fx["apps/fx (Stellar DEX Paths + Arc FX)"]
  API --> Ramp["apps/ramp (SEP-24 Anchors + Didit KYC + Ecuador Banks)"]
  Goldsky["Goldsky Turbo Streams"] --> API
```

## Security and approval boundaries

- **Biometric sign-off on every write.** No model turn, webhook, cron trigger, or external MCP call can move funds, change signers, or send an unapproved WhatsApp message. Mutating tools stage into `pending_approvals` and require human sign-off in the Yellow Tray or a one-time `/approve/:intentId?token=...` WebAuthn link.
- **Four-tool Code Mode MCP budget.** `apps/mcp` exposes at most four top-level tools (`search`, `describe`, `execute_read`, and `execute`) at roughly 613 tokens, hides `execute` for `?read_only=true`, enforces strict argument schemas before hitting any backend, breaks 3-call loops, and caps outputs at 32 KB.
- **Fail-closed relayer and screening gates.** `packages/wallet-stellar` rejects unapproved account WASM hashes, unpinned yield vaults, and arbitrary contract calls. `apps/wallet-approval` enforces Didit transaction screening, strict `X-Frame-Options: DENY`, and `Content-Security-Policy: frame-ancestors 'none'`.
- **Zero-PII telemetry.** Phone numbers and emails are pseudonymized with SHA-256 before PostHog emission, and secret seeds, JWTs, and API keys are scrubbed from logs and analytics payloads.

## Quickstart and verification

Install `bun >= 1.3.0`. Zero API keys are needed to run the repository verification suite or the live Stellar Testnet slice.

```bash
bun install
bun run verify:all
bun --filter @stellar-whatsapp/web build
bun scripts/verify-stellar-testnet-slice.ts
bun run dev:web
```

`bun run verify:all` runs `oxfmt`, `oxlint`, Turborepo `typecheck` across all 23 packages, 290 Bun tests across 37 files (including compiled Rust/WASM Durable Object memory tests), the 8-check offline harness regression gate (`100%`), zero-server Hono verification across `api`, `mcp`, `fx`, `ramp`, and `approval`, and `wrangler deploy --dry-run` across all 6 Workers.

`bun scripts/verify-stellar-testnet-slice.ts` deploys a live OZ `v0.8.0` smart account on Stellar Testnet, funds trustline-free USDC, signs `USDC_SAC.approve` and `TokenMessengerMinter.deposit_for_burn` to Arc Domain 26, polls Circle Iris Sandbox v2 until completion, and executes a passkey-signed Ecuador withdrawal.

### Deploying to Cloudflare

Apply remote D1 migrations before deploying Workers so additive `ALTER TABLE` columns in `0005_stellar_native_features.sql` land cleanly before Worker startup hooks run:

```bash
bun run cf:d1:migrate:remote
bun run sync:secrets
bun run cf:deploy:all
```

To enable live Stellar Raven advisories inside Workers, add `STELLAR_RAVEN_OAUTH_TOKEN` to `.env` before running `bun run sync:secrets`. Without that token, counterparty screening still runs live Soroban RPC contract checks, Horizon account checks, and Rust memory checks, and degrades Raven lookups safely.

## Repository layout

| Path | Responsibility |
| --- | --- |
| `packages/i18n` | Zero-dependency 32-language catalog, message packs, Arabic RTL and BiDi helpers, money formatters, and Meta length checks |
| `packages/wallet-core` | Dual Stellar and Arc identity, unified multicurrency portfolio, canonical intent hashing, and WebAuthn P-256 verification |
| `packages/wallet-stellar` | Audited OZ `v0.8.0` Soroban accounts, `spendingLimitPolicy` and `thresholdPolicy` XDR builders, Horizon path payments, SEP-1 and SEP-24 anchors, TX explainer, SEP-2 and `.xlm` handles, DeFindex and Blend vaults, and fail-closed relayer checks |
| `packages/wallet-evm` | Arc (`5042002` and `5042`) and Avalanche Circle MSCA or Safe adapter, `CctpForwarder` hook data, and Circle Iris v2 poller |
| `packages/stellar-raven` | Streamable HTTP read-only Stellar Raven MCP client and live Soroban, Horizon, and Raven counterparty risk engine |
| `packages/stablefx-client` | Dynamic Arc asset registry, provider-agnostic FX router (`lifi`, `arc-dex`, `stablefx`, `simulated-rfq`), and cross-chain conversion state machine |
| `packages/wallet-policy`, `packages/wallet-mcp` | LLM-independent policy engine, three authorization modes, and fixed-schema wallet tools |
| `packages/ramp-core`, `packages/didit`, `packages/whatsapp` | Ecuador remittance quoting, Circle Mint, Didit KYC and transaction monitoring, Meta WhatsApp HMAC verification, 32-locale menus, audio STT, and ElevenLabs OGG/Opus PTT voice notes |
| `packages/harness`, `packages/intelligence`, `packages/db`, `packages/ui`, `packages/cli` | Single intelligence runtime, 3-part cached system prompt, approval-bypass fence, Drizzle D1 and SQLite store, and RTL-aware `UiSpecRenderer` |
| `apps/api`, `apps/wallet-approval`, `apps/fx`, `apps/ramp`, `apps/mcp`, `apps/memory`, `apps/web` | Cloudflare Workers microservices (Hono v5, Rust/WASM Durable Object memory, 15-minute FX alert cron) and Next.js 16 Operations Studio |

## Key documentation

- [Pasillo submission overview](./submissions/pasillo/README.md)
- [Product architecture](./docs/architecture/PASILLO.md)
- [StableFX access and FX engine](./docs/architecture/STABLEFX-ACCESS-AND-FX-ENGINE.md)
- [Wallet SDK and interfaces](./docs/architecture/WALLET-SDK.md)
- [Signing architecture](./docs/security/SIGNING-ARCHITECTURE.md), [Threat model](./docs/security/THREAT-MODEL.md), [Custody model](./docs/security/CUSTODY-MODEL.md), and [Recovery](./docs/security/RECOVERY.md)
- [Repository security audit index](./docs/research/REPOSITORY-INDEX.md), [Comparative analysis](./docs/research/COMPARATIVE-ANALYSIS.md), and [Competitive landscape](./docs/research/COMPETITIVE-LANDSCAPE.md)

## License

MIT. See [LICENSE](./LICENSE).

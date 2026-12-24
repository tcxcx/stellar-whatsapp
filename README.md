# Pasillo. Wise over WhatsApp, powered by Stellar and Arc

**Your money speaks every currency.**

A Cloudflare Workers monorepo implementing a global multicurrency stablecoin account inside WhatsApp, built on our existing Omnichannel Harness foundation. Every customer gets one WhatsApp identity and one unified passkey controlling two non-custodial smart accounts:

- **Primary Stellar wallet (`C...`, OpenZeppelin `stellar-accounts@0.8.0` via `smart-account-kit@0.11.1`):** Trustline-free USDC receipts, WhatsApp remittances, and Ecuador USD withdrawals.
- **Secondary Arc EVM wallet (`0x...`, Circle MSCA ERC-6900 or Safe `v1.4.1` + `Safe4337Module v0.3.0`):** Holds native foreign-currency stablecoins (`EURC`, `MXNB`, `BRLA`, `GBPA`, `AUDF`, `JPYC`, `QCAD`, `KRW1`, `CHFAU`, `SEKAU`, `ZARU`, `PHPC`, `EURAU`, `AUDD`, and Arc Mainnet LATAM wFX tokens) and executes FX through a provider-agnostic FX engine (`arc-dex`, institutional `stablefx`, or explicitly labeled `simulated-rfq`).

Native USDC bridges directly between Stellar (CCTP Domain 27) and Arc (CCTP Domain 26) via Circle's live CCTP v2 contracts with zero wrapped USDC and zero synthetic Stellar currencies.

## Architecture

```mermaid
flowchart LR
  WA["WhatsApp + Passkey (Pure-Fiat UX)"] --> Approval["apps/wallet-approval (WebAuthn)"]
  WA --> Web["apps/web (Operations Studio + WhatsApp Simulator)"]
  WA --> API["apps/api + apps/mcp (4-Tool Code Mode + Yellow Tray)"]
  Approval --> Stellar["Primary Stellar Wallet (C... OZ v0.8.0)"]
  Approval --> Arc["Secondary Arc EVM Wallet (0x...)"]
  Stellar <-->|"Circle CCTP v2 (Domain 27 <-> 26)"| Arc
  Arc --> Fx["apps/fx (Provider-Agnostic FX + Dynamic Arc Registry)"]
  Stellar -->|"CAP-67 Muxed M..."| Ramp["apps/ramp (Didit KYC + Circle Mint + Ecuador Banks)"]
```

## Quickstart and live Stellar Testnet proof

Requirements: `bun >= 1.3.0`. Zero API keys are required to verify the monorepo or execute the live Stellar-to-Arc CCTP v2 proof.

```bash
bun install
bun run verify:all
bun scripts/verify-stellar-testnet-slice.ts
bun run dev:web
```

- `bun run verify:all` runs `oxfmt`, `oxlint`, Turborepo `typecheck` across all 22 workspaces, all Bun unit tests (including compiled Rust/WASM Durable Object memory tests), the 8-check offline harness regression gate (`100%`), zero-server Hono verification across `api`, `mcp`, `fx`, `ramp`, and `approval`, and `wrangler deploy --dry-run` across all 6 Workers.
- `bun scripts/verify-stellar-testnet-slice.ts` deploys a live OZ `v0.8.0` smart account on Stellar Testnet, funds trustline-free USDC, executes passkey-signed `USDC_SAC.approve` and `TokenMessengerMinter.deposit_for_burn` to Arc Domain 26, polls Circle Iris Sandbox v2 until `status: "complete"`, runs dynamic 15-asset Arc FX and reverse CCTP planning, and executes a live passkey-signed Ecuador withdrawal.

## Key documentation

- **Hackathon submission:** [submissions/pasillo/README.md](./submissions/pasillo/README.md)
- **Product architecture:** [docs/architecture/PASILLO.md](./docs/architecture/PASILLO.md)
- **StableFX restrictions & provider-agnostic FX:** [docs/architecture/STABLEFX-ACCESS-AND-FX-ENGINE.md](./docs/architecture/STABLEFX-ACCESS-AND-FX-ENGINE.md)
- **Wallet SDK & interfaces:** [docs/architecture/WALLET-SDK.md](./docs/architecture/WALLET-SDK.md)
- **Signing, custody, recovery, threat model:** [docs/security/SIGNING-ARCHITECTURE.md](./docs/security/SIGNING-ARCHITECTURE.md), [docs/security/THREAT-MODEL.md](./docs/security/THREAT-MODEL.md), [docs/security/CUSTODY-MODEL.md](./docs/security/CUSTODY-MODEL.md), [docs/security/RECOVERY.md](./docs/security/RECOVERY.md)
- **45+ repository security audit:** [docs/research/REPOSITORY-INDEX.md](./docs/research/REPOSITORY-INDEX.md), [docs/research/COMPARATIVE-ANALYSIS.md](./docs/research/COMPARATIVE-ANALYSIS.md), [docs/research/COMPETITIVE-LANDSCAPE.md](./docs/research/COMPETITIVE-LANDSCAPE.md)

## Repository layout

| Path | Responsibility |
| --- | --- |
| `packages/wallet-core` | Dual Stellar/Arc wallet identity, unified multicurrency portfolio, canonical intent hashing, WebAuthn P-256 (`UP`+`UV`) verification, 14 Section 10 interfaces |
| `packages/wallet-stellar` | Audited OZ `v0.8.0` Soroban smart accounts (`CreateContractV2`, `preimage-v1`, low-S WebAuthn), `USDC_SAC.approve`, `TokenMessengerMinter.deposit_for_burn`, `remove_context_rule`, fail-closed OpenZeppelin Channels relayer proxy |
| `packages/wallet-evm` | Arc (`5042002`/`5042`) and Avalanche (`43113`/`43114`) Circle MSCA / Safe adapter, 88-byte binary `CctpForwarder` `hookData`, and Circle Iris v2 poller |
| `packages/stablefx-client` | Dynamic Arc asset/pair registry (15 testnet / 10 mainnet assets), provider-agnostic FX router (`arc-dex`, `stablefx`, `simulated-rfq`), stateful recoverable Stellar <-> Arc conversion orchestrator |
| `packages/wallet-policy`, `packages/wallet-mcp` | LLM-independent policy engine, 3 authorization modes (`explicit_user_approval` default), fixed-schema fiat-first MCP tools |
| `packages/stellar-raven` | Optional read-only Stellar Raven MCP knowledge client blocking signing, custody, and secrets fail-closed |
| `packages/ramp-core`, `packages/didit`, `packages/whatsapp` | Ecuador remittance quoting, Circle Mint, Produbanco/Pichincha adapters, Didit v2 HMAC KYC, Meta WhatsApp HMAC + `wamid` replay + `assertFiatCustomerCopy` |
| `packages/harness`, `packages/intelligence`, `packages/db`, `packages/ui`, `packages/cli` | Existing Omnichannel Harness foundation (BYOK OpenAI/Anthropic/Google/mock, 3-zone prompt cache, approval-bypass fence, D1/SQLite store, `UiSpecRenderer`) |
| `apps/fx`, `apps/ramp`, `apps/wallet-approval`, `apps/api`, `apps/mcp`, `apps/memory`, `apps/web` | Cloudflare Workers microservices (Hono v5, Rust/WASM Durable Object memory, Next.js Operations Studio on OpenNext Cloudflare) |

## License

MIT. See [LICENSE](./LICENSE).

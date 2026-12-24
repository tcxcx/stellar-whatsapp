# Omnichannel Harness (Stellar Agentic Wallet Infrastructure)

**Event:** Stellar Hacks: Full Orbit 2026 (December 14 to December 29, 2026, 20:00 UTC)
**Track / Category:** Reusable open-source agentic wallet and conversational finance infrastructure for Stellar
**Repository:** `https://github.com/tcxcx/stellar-whatsapp` (make public before final DoraHacks submission)
**Companion reference application:** See `submissions/pasillo/README.md` (verify per-team dual-submission terms on the live DoraHacks `/rules` tab before submitting both entries)

## 1. What Omnichannel Harness solves

Conversational crypto bots repeatedly fail on custody and security: server-derived phone-number keys, plaintext chat PINs, unverified webhooks, and prompt-injection-to-transfer exploits (documented across 45+ audited repositories in `docs/research/REPOSITORY-INDEX.md` and `docs/security/WALLET-COMPARISON.md`).

Omnichannel Harness provides a reusable, Cloudflare-native TypeScript runtime where any AI agent or messaging channel can propose Stellar financial actions safely without ever touching private keys:

- **Chain-agnostic, channel-agnostic, model-agnostic Wallet SDK:** `packages/wallet-core`, `packages/wallet-policy`, `packages/wallet-stellar`, `packages/wallet-evm`, and `packages/wallet-mcp` implement all 14 typed wallet lifecycle interfaces and three authorization modes (`read_only`, `explicit_user_approval` default, `scoped_delegated`).
- **Audited Soroban smart accounts (`OpenZeppelin/stellar-contracts@v0.8.0`):** Real `CreateContractV2` deployment XDR, `AuthDigestPreimage` (`preimage-v1`, `GHSA-jpg9-m7w4-c7wc` fix), low-S P-256 `WebAuthnSigData`, `remove_context_rule` session revocation blocking `remove_policy`, `assertAdminRuleSurvival`, and a fail-closed relayer proxy (`createOpenZeppelinChannelsRelayerProxy` + `createSorobanRpcRelayerProxy`) capping fees at `1_000_000` stroops.
- **4-tool Code Mode MCP gateway (`apps/mcp`):** Exposes at most 4 outer tools (`search`, `describe`, `execute_read`, `execute`) under `~870` tokens (`~586` tokens with `?read_only=true`), blocking arbitrary contract execution fail-closed.
- **Isolated non-framed WebAuthn approval Worker (`apps/wallet-approval`):** Enforces `X-Frame-Options: DENY` and `frame-ancestors 'none'`, executes real browser `navigator.credentials.create` / `navigator.credentials.get` (`userVerification: 'required'`), and verifies ASN.1 DER and raw P-256 assertions bound strictly to Soroban `preimage-v1` digests.
- **Prompt-injection and telemetry hardening:** `detectExplicitApprovalBypassOrExfiltration`, `stripWriteToolsForUntrustedTurn`, `WeakSet`-branded read-only `codemode_execute`, Rust/WASM Durable Object memory (`apps/memory`), BYOK LLM support (`OpenAI`, `Anthropic`, `Google`, zero-key `mock`), optional read-only Stellar Raven knowledge client (`packages/stellar-raven`), and zero-PII PostHog telemetry.

## 2. Verifiable Stellar Testnet proofs

Executed live on Stellar Testnet on 2026-12-24 via `bun scripts/verify-stellar-testnet-slice.ts`:

- **Pinned audited OZ `v0.8.0` account WASM hash:** `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`
- **Deployed Soroban smart account (`C...`):** `CAAVNYUCLL2FWEO4QT74ZCM34ILJIUZQJVJHPPSTP6SPTYPAUWJCWENP`
- **`CreateContractV2` deployment transaction:** `eaa412d2179ceefb0e534d601f7261039c5d6654a0617b772103d8c3ca9dbefc` (Ledger `6424134`)
- **Trustline-free USDC SAC receipt transaction (`5.0000000 USDC`):** `2e8e6e4c7846b908b25e70cac6532a694e083eeab2fd4a7cf405f772c32f4518` (Ledger `6424136`)
- **On-chain WebAuthn P-256 passkey-verified `USDC_SAC.transfer` (`2.0000000 USDC` to muxed `M...`):** `793fd852dce330b136368337485d3954e9b6203b0e29e733599cb150361837b3` (Ledger `6424137`, `SUCCESS`)
- **Explorer link:** `https://stellar.expert/explorer/testnet/tx/793fd852dce330b136368337485d3954e9b6203b0e29e733599cb150361837b3`

## 3. Reproducible run instructions

Requirements: `bun >= 1.3.0`. Zero API keys are needed to run the full deterministic suite or the live Stellar Testnet slice.

```bash
bun install
bun run verify:all
bun scripts/verify-stellar-testnet-slice.ts
```

To launch the local Operations Studio with the explicitly labeled WhatsApp simulator and Agent Execution Trace view:

```bash
bun run dev:web
```

Optional environment variables:
- `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GOOGLE_GENERATIVE_AI_API_KEY` for live BYOK model turns (defaults to deterministic `mock` when unset).
- `OZ_CHANNELS_URL` and `OZ_CHANNELS_API_KEY` to route through hosted or self-hosted OpenZeppelin Relayer Channels instead of `createSorobanRpcRelayerProxy`.
- `ARC_CCTP_BURN_TX_HASH` to poll Circle Iris Sandbox v2 and execute live `CctpForwarder.mint_and_forward` on Stellar Testnet.

## 4. Disclosure of pre-existing work and scope boundaries

Per Stellar Hacks Full Orbit 2026 rules, only work created during the December 14 to December 29, 2026 window should be scored:

- **Existing foundation (pre-existing / baseline):**
  - `tcxcx/omnichannel-harness` (initial commit `2026-12-19`, HEAD `666f6c9d`, MIT): core Code Mode MCP server, Rust/WASM Durable Object memory brain, Yellow Tray HITL queue, Next.js Operations Desk, and PostHog zero-PII scaffolding.
  - `tcxcx/BUFI-6900` (`1db1fd51`, `2026-09-08`): ERC-6900 Circle MSCA reference constants for EVM adapters.
- **Newly implemented during Full Orbit 2026 (commits `29c4f90..HEAD`):**
  - WhatsApp-only distillation with Meta `wamid` replay store and `assertFiatCustomerCopy`.
  - Complete Wallet SDK (`packages/wallet-core`, `packages/wallet-policy`, `packages/wallet-stellar`, `packages/wallet-evm`, `packages/wallet-mcp`, `packages/stellar-raven`).
  - Real OpenZeppelin `v0.8.0` Soroban smart account `CreateContractV2`, `preimage-v1`, low-S WebAuthn XDR builders, and fail-closed Channels relayer proxy.
  - Isolated non-framed WebAuthn passkey approval Worker (`apps/wallet-approval`).
  - Live Stellar Testnet vertical slice proof (`scripts/verify-stellar-testnet-slice.ts`) and 45+ repo security and architecture research suite (`docs/research/`, `docs/security/`, `docs/architecture/`).
- **Third-party dependencies:** `@stellar/stellar-sdk@^17.4.0` (`Apache-2.0`), `smart-account-kit@0.11.1` (`Apache-2.0`), `OpenZeppelin/stellar-contracts@v0.8.0` (`MIT`), `@openzeppelin/relayer-plugin-channels@^0.21.1` types (`AGPL-3.0`, isolated over HTTP), Hono, Zod, Bun, Cloudflare Workers.
- **Sandbox and credential-gated components:** OpenZeppelin Channels live submission requires `OZ_CHANNELS_URL` + `OZ_CHANNELS_API_KEY`; live Arc Domain 26 CCTP burn requires `ARC_CCTP_BURN_TX_HASH`; Ecuador bank payouts and Didit KYC in the companion reference app run in Sandbox mode.
- **Future roadmap:** Self-hosted production OpenZeppelin Channels cluster, audited OZ `v0.9.0+` timelocked social recovery, x402 agent micropayments over Stellar USDC SAC, and external security audit before Mainnet launch.

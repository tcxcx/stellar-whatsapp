# Wallet SDK and Omnichannel Harness Architecture

This document defines the chain-agnostic, channel-agnostic, model-agnostic Wallet SDK inside Omnichannel Harness (`stellar-whatsapp`), mapping all Section 10 interfaces, MCP tools, architectural decisions, implementation priorities, and open blockers.

## 1. Layer boundaries

```mermaid
flowchart TB
  subgraph Channels["Transport Adapters (Never Custody)"]
    WA["packages/whatsapp (Meta Cloud API HMAC + wamid replay)"]
    Web["apps/web (Operations Studio + WhatsApp Simulator)"]
    MCP["apps/mcp (4-Tool Code Mode Gateway)"]
  end

  subgraph Runtime["Single Intelligence & Safety Runtime"]
    Intel["packages/intelligence (BYOK: OpenAI, Anthropic, Google, Mock)"]
    Harness["packages/harness (Bypass Fence, WeakSet Tool Stripping, Loop Guard)"]
    Raven["packages/stellar-raven (Optional Read-Only Knowledge Provider)"]
  end

  subgraph WalletSDK["Modular Wallet SDK"]
    Core["packages/wallet-core (14 Typed Interfaces, Canonical Intent, P-256 Verify)"]
    Policy["packages/wallet-policy (3 Auth Modes, Session Caps, Replay Guard)"]
    WMCP["packages/wallet-mcp (Fixed-Schema Fiat-First Tools)"]
    Stellar["packages/wallet-stellar (OZ v0.8.0, preimage-v1, Channels Relayer Proxy)"]
    Evm["packages/wallet-evm (Circle MSCA, Safe Fallback, CCTP v2 CctpForwarder)"]
  end

  subgraph Trust["Isolated Trust & Settlement Workers"]
    Approval["apps/wallet-approval (Non-Framed WebAuthn Passkeys)"]
    Ramp["apps/ramp (Didit KYC + Circle Mint + Ecuador Banks)"]
    Fx["apps/fx (Optional StableFX Arc Worker)"]
  end

  Channels --> Runtime
  Runtime --> WMCP
  WMCP --> Core
  WMCP --> Policy
  Core --> Stellar
  Core --> Evm
  WMCP --> Approval
  Approval --> Stellar
  Approval --> Evm
  Stellar --> Ramp
```

## 2. Section 10 interface coverage map

Every agentic wallet interface required by the engineering handoff is implemented with strict TypeScript types across `packages/wallet-core`, `packages/wallet-policy`, `packages/wallet-stellar`, `packages/wallet-evm`, `packages/wallet-mcp`, and `apps/wallet-approval`:

| Interface capability | Implementing symbol and file |
| --- | --- |
| Account provisioning | `WalletAdapter.createAccount`, `buildCreateContractV2HostFunction` (`packages/wallet-core/src/types.ts`, `packages/wallet-stellar/src/adapter.ts`) |
| Wallet discovery | `WalletDiscoveryQuery`, `WalletDiscoveryResult`, `WalletAdapter.discoverWallet` (`packages/wallet-core/src/types.ts`) |
| Balance queries | `WalletAdapter.getBalances`, `summarizeBalancesAsFiat` (`packages/wallet-core/src/intent.ts`, Soroban RPC `USDC_SAC.balance` in `packages/wallet-stellar/src/adapter.ts`) |
| Transaction preparation | `CanonicalTransferIntent`, `computeIntentHash`, `WalletAdapter.prepareTransaction` (`packages/wallet-core`, `packages/wallet-stellar`, `packages/wallet-evm`) |
| Transaction simulation | `TransactionSimulationResult`, `WalletAdapter.simulateTransaction` (Soroban recording auth mode `auth: []`) |
| Authorization requests | `AuthorizationMode` (`read_only`, `explicit_user_approval`, `scoped_delegated`), `AuthorizationRequest`, `POST /v1/approvals/intents`, `GET /v1/approvals/:intentId/prepare` (`apps/wallet-approval/src/app.ts`) |
| Signature verification | `verifyPasskeyAssertionForIntent`, `normalizeEcdsaP256SignatureToRaw`, `normalizeP256SignatureLowS` (`packages/wallet-core/src/intent.ts`, `packages/wallet-stellar/src/soroban-xdr.ts`) |
| Transaction submission | `WalletAdapter.submitTransaction`, `createOpenZeppelinChannelsRelayerProxy`, `createSorobanRpcRelayerProxy` (`packages/wallet-stellar/src/relayer-proxy.ts`) |
| Settlement monitoring | `TransactionStatusResult`, `WalletAdapter.getTransactionStatus` (Soroban RPC and Horizon lookup) |
| Session-key delegation | `ScopedSessionKeyGrant`, `SessionKeyDelegationRequest`, `SessionKeyDelegationResult` (`packages/wallet-core/src/types.ts`, `packages/wallet-policy/src/index.ts`) |
| Policy enforcement | `WalletPolicyConfig`, `PolicyDecision`, `evaluateWalletPolicy` (`packages/wallet-policy/src/index.ts`) |
| Recovery | `RecoveryPlanRequest`, `RecoveryPlanResult`, `WalletAdapter.initiateRecovery`, `POST /v1/recovery/initiate` (minimum 24h timelock + guardian approvals) |
| Revocation | `SessionKeyRevocationRequest`, `prepareSessionRuleRemoval`, `buildRemoveSessionContextRuleHostFunction` (`remove_context_rule` only; blocks `remove_policy` + enforces `assertAdminRuleSurvival`) |
| Audit and reconciliation | `ReconciliationRecord`, `AuditTrailEntry`, `HarnessStore.recordAuditEvent`, PostHog zero-PII telemetry (`packages/wallet-core`, `packages/db`, `packages/intelligence`) |

## 3. MCP tool surface and Stellar Raven knowledge boundary

- **4-tool outer Code Mode budget preserved:** `apps/mcp` exposes `search`, `describe`, `execute_read`, and `execute` under `6,000` tokens (`~870` tokens default, `~586` tokens with `?read_only=true`).
- **Fixed-schema financial tools (`wallet` toolset):** `wallet.get_fiat_balance`, `wallet.quote_remittance`, `wallet.prepare_remittance`, and `wallet.get_transfer_status`. Arbitrary contract execution tools (`wallet.call_contract`, `wallet.raw_transaction`, `wallet.sign_xdr`, `wallet.sign_raw_hash`, `wallet.export_private_key`) are permanently blocked in `FORBIDDEN_ARBITRARY_CALL_NAMES`.
- **Optional Stellar Raven integration (`packages/stellar-raven`):** `createStellarRavenKnowledgeProvider` queries `https://raven.stellar.org/mcp` over Streamable HTTP as a strictly read-only knowledge provider. `assertReadOnlyKnowledgeToolName` and `assertReadOnlyKnowledgePayload` block any signing, transfer, custody, or secret-bearing query fail-closed, and every answer is tagged `{ trustLevel: 'untrusted_external', canAuthorizePayments: false }` capped at 32 KB.
- **BYOK model providers with zero mandatory Vercel lock-in:** `packages/intelligence/src/providers.ts` supports `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, and zero-key deterministic `mock` mode across Cloudflare Workers.

## 4. Architectural decision records

- **ADR-SDK-01: Keep the workspace layout minimal and aligned to `stellar-whatsapp`.** Instead of splitting into 20 thin packages, keep 14 cohesive workspaces (`wallet-core`, `wallet-policy`, `wallet-stellar`, `wallet-evm`, `wallet-mcp`, `stellar-raven`, `didit`, `ramp-core`, `stablefx-client`, `whatsapp`, `intelligence`, `harness`, `db`, `ui`, `cli`) with one intelligence runtime and one `UiSpecRenderer`.
- **ADR-SDK-02: Native on-chain WebAuthn P-256 over PRF-wrapped raw keys.** Following our Chipi Pay audit, native CAP-0051 Soroban verification avoids browser PRF incompatibility and keeps zero private keys in client memory.
- **ADR-SDK-03: Strict `preimage-v1` challenge matching.** `apps/wallet-approval` serves `sorobanAuthDigestChallenge` directly as `webAuthnChallenge` for Soroban intents, and `packages/wallet-stellar` rejects mismatched `intentHash` proofs with HTTP `401` so no invalid assertion can reach a relayer.
- **ADR-SDK-04: Worker-safe HTTP isolation for AGPL-3.0 relayer.** `createOpenZeppelinChannelsRelayerProxy` communicates over `fetch` using type-only imports from `@openzeppelin/relayer-plugin-channels/dist/client`, keeping Cloudflare Workers bundles clean and AGPL server code isolated.

## 5. Prioritized implementation plan and current blockers

### Completed for Stellar Hacks Full Orbit 2026

1. Audited all 45+ referenced repositories and recorded licenses, commit SHAs, and vulnerabilities.
2. Shipped audited OZ `v0.8.0` Soroban smart accounts (`CreateContractV2`, `preimage-v1`, low-S WebAuthn, `remove_context_rule`, fail-closed relayer proxy) and proved live Stellar Testnet deployment and passkey-verified `USDC_SAC.transfer`.
3. Wired live browser WebAuthn registration and assertion in `apps/wallet-approval` with pure-fiat Spanish UX.
4. Implemented Circle CCTP V2 binary 88-byte `CctpForwarder` `hookData`, CRC16 StrKey decoding, and Iris v2 polling in `packages/wallet-evm`.
5. Added read-only `@stellar-whatsapp/stellar-raven`, complete Section 10 wallet types, and the upgraded Operations Studio simulator and Agent Execution Trace view in `apps/web`.

### Active blockers before production mainnet

1. **External relayer credentials (`BLK-01`):** `OZ_CHANNELS_URL` and `OZ_CHANNELS_API_KEY` are required to exercise live hosted or self-hosted OpenZeppelin Channels instead of the fail-closed Soroban RPC proxy.
2. **Funded Arc Testnet EVM key (`BLK-02`):** `ARC_TESTNET_PRIVATE_KEY` is required to broadcast Arc `MessageTransmitterV2.receiveMessage` and reverse `TokenMessengerV2.depositForBurnWithHook` on Arc Testnet (`5042002`).
3. **Original SCF proposal export (`BLK-03`):** Not stored in accessible GitHub or local files; see `docs/scf/SCF-ALIGNMENT.md`.
4. **External security audit and Ecuador regulatory sign-off (`BLK-04`):** Mandatory before any Mainnet deployment or live Ecuador bank production credentials.
5. **Arc DEX live liquidity endpoint (`BLK-05`):** Set `ARC_DEX_API_URL` (permissionless Arc DEX router) or institutional `STABLEFX_API_KEY` under an authorized own-account entity to replace `simulated-rfq` on live networks; see `docs/architecture/STABLEFX-ACCESS-AND-FX-ENGINE.md`.

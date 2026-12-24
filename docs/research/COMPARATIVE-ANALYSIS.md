# Comparative Architectural Analysis

This analysis synthesizes primary-source code findings across WhatsApp wallets, Chipi Pay's Starknet stack, Stellar smart accounts and SEPs, EVM account abstraction stacks, and Stellar payment primitives to justify the architecture implemented in Omnichannel Harness and Pasillo.

## 1. WhatsApp conversational wallet failure modes

Six conversational wallet codebases were audited from source (`floudwig/ChatterPay-Backend`, `floudwig/ChatterPay-orig`, `EF-CHAIN/SendAm`, `Shijas786/stellapp`, `mayur-samrutwar/finix`, `wasup-wallet/sup-wallet`, and `thatraghavarora/CryptoX`). Every single one violated at least two mandatory security invariants:

| Anti-pattern observed in source | Affected repositories | How Omnichannel Harness + Pasillo fixes it |
| --- | --- | --- |
| Server-custodial keys derived from phone numbers (`SHA256(PRIVATE_KEY + phoneNumber)`) or stored AES-encrypted in DB or on-chain | ChatterPay mirror, SendAm, StellApp, Finix, Wasup, CryptoX | Non-custodial Soroban OZ `v0.8.0` smart accounts (`packages/wallet-stellar`) where the P-256 WebAuthn passkey stays on the customer's device and zero private keys exist in DB, prompts, or chain storage |
| Phone number or plaintext chat PIN authorizes transfers | ChatterPay mirror, SendAm, StellApp, Finix, CryptoX | `evaluateWalletPolicy` denies `whatsapp_phone_only` fail-closed; every write stages a single-use, 5-minute, non-framed WebAuthn link (`apps/wallet-approval`) requiring hardware `UP=1` and `UV=1` |
| Static shared bearer tokens or missing Meta webhook HMAC verification | ChatterPay mirror, SendAm (`rawBody` bug), CryptoX, Wasup | Constant-time `X-Hub-Signature-256` HMAC-SHA256 check, `wamid` replay cache, and 300-second timestamp window in `packages/whatsapp` |
| Prompt injection triggers direct tool execution | StellApp, ChatterPay global `CHATIZALO_TOKEN` | `detectExplicitApprovalBypassOrExfiltration`, `stripWriteToolsForUntrustedTurn`, `WeakSet`-branded read-only `codemode_execute`, and HITL staging for all mutations |
| Global sequential bundler bottleneck or unbounded paymaster signatures | ChatterPay (`1 UserOp / 10s` global `PQueue`, paymaster signs only proxy + expiry) | OpenZeppelin Relayer Channels parallel channel-account pool behind fail-closed `validateRelayerHostFunction` inspecting decoded XDR host functions and `MAX_RESOURCE_FEE_STROOPS = 1_000_000` |

## 2. Translating Chipi Pay (Starknet) patterns to Stellar and EVM

`chipi-pay/sessions-smart-contract` (`1542f1ec`, MIT), `chipi-pay/build-with-chipi` (`a332ada7`, MIT), `haycarlitos/shhh-wallet-cairo` (`ab9a9e9f`, MIT), and `chipi-pay/account-registry` (`ad0cba05`) provide the cleanest session-key and SDK-separation reference in the audit. We do not adopt Starknet, nor do we copy Chipi's legacy `CryptoJS.AES` 4-digit PIN encryption (`chipi-sdk` `450f0ce4`, `chipi-sdk-clerk-demo` `54a78dcc`).

### Patterns adapted and improved

1. **Browser-owner vs server-session custody split (`build-with-chipi/tutorials/04`).** The customer's passkey remains exclusively on the approval web surface (`apps/wallet-approval`), while an autonomous agent can only hold a narrowly scoped, revocable session signer bounded by `ScopedSessionKeyGrant` (`packages/wallet-policy`).
2. **Atomic session and policy registration.** Registering a session key and its spending limit in one owner-signed transaction prevents an uncapped window. On Soroban OZ `v0.8.0`, a single `add_context_rule` call binds signer, contract context, spending-limit policy (`CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5`), and expiration ledger atomically.
3. **Fixing three concrete Chipi contract hazards on Soroban:**
   - *Selector-only whitelists:* Chipi's `SessionKeyComponent` whitelists `transfer` globally across all tokens, and `maxPerWindow = 0` disables enforcement. On Soroban, `ContextRule` scopes authorization to `(USDC_SAC, transfer)` explicitly, and `evaluateWalletPolicy` fails closed on zero or negative caps.
   - *Non-atomic multicall quota burn:* Chipi's `_execute_calls` swallows failed subcalls after debiting `spent_in_window`. Soroban transactions execute atomically and revert state on failed host calls.
   - *WebAuthn PRF AES-wrapping vs native on-chain P-256 verification:* Instead of decrypting a raw private key inside browser JS via WebAuthn PRF (which fails on browsers without PRF support), Soroban OZ `v0.8.0` verifies `WebAuthnSigData` directly on-chain via CAP-0051 `secp256r1_verify` (`CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F`), keeping zero private keys in JavaScript memory.
4. **Admin self-call blocklist and safe revocation.** Chipi blocks 9 admin selectors on session keys. On Soroban OZ `v0.8.0`, we enforce `assertSafeSessionRuleRemoval` (blocking `remove_policy` in favor of `remove_context_rule`) and `assertAdminRuleSurvival` (preventing last-admin lockout) in both `packages/wallet-stellar` and `validateRelayerHostFunction`.
5. **Timelocked recovery and CCTP V2 two-speed UX.** Chipi's 48-hour governance timelock, 7-day guardian recovery (`SHHH V8.5`), and explicit standard-vs-fast CCTP V2 quotes (`tutorials/06`) map directly to `RecoveryPlanRequest` (`timelockSeconds >= 86_400`) and `CctpV2TransferPlan.finalityThreshold` (`1000` fast vs `2000` standard).

## 3. Stellar wallet stacks and SEP compatibility verdict

### Why `OpenZeppelin/stellar-contracts@v0.8.0` + `stellar/smart-account-kit@0.11.1` won

- **Audited contract foundation:** OpenZeppelin completed 8 audits through `v0.8.0` (`bb10b0a5`, MIT), fixing `GHSA-jpg9-m7w4-c7wc` via `preimage-v1` `AuthDigestPreimage` (`c514d35e...04b9e1`).
- **Rejected alternatives:** `stellar/passkey-kit` (`03f6d7fa`) has zero third-party audits and checks `UP` without `UV`. `kalepail/pollywallet` (`c53ac945`) pins vulnerable OZ `0.7.2` and installs unaudited LLM-generated Rust policies. `carstenjacobsen/ai-passkeys-integration` (`205dc753`) committed a secret key and exposes an unauthenticated `/api/send` endpoint. Unaudited OZ `v0.9.0-rc.1` (`social_recovery`, `recipient_guard`) stays excluded until audited.
- **AGPL-3.0 relayer boundary:** `OpenZeppelin/openzeppelin-relayer` (`b0d2ab3f`) and `OpenZeppelin/relayer-plugin-channels` (`0df95e1c`) are `AGPL-3.0`. `packages/wallet-stellar/src/relayer-proxy.ts` imports types only and speaks plain HTTP `fetch` to Channels, avoiding both AGPL taint and Node-only `@actions/exec` inside Cloudflare Workers.

### SEP evaluation and mandatory hybrid `C...` + `G...`/`M...` design

- `SEP-6` (v4.3.0), `SEP-12` (v1.15.0), and `SEP-24` (v3.8.0) support `G...`, `M...`, and `C...` accounts, while `SEP-10` (v3.4.1) and `SEP-31` (v3.1.0) support only `G...` and `M...` accounts.
- `SEP-45` (v0.1.1) for contract authentication remains Draft, has zero implementation in `@stellar/stellar-sdk` v17.5.0 `src/webauth`, and its Java reference implementation (`stellar/anchor-platform` `564b1ca2`) was officially deprecated on `2026-12-21` (EOL Q1 2027).
- `SEP-38` (v2.5.1 Draft) FX quoting is unnecessary for Ecuador's USD-native `USD -> USDC -> USD` corridor.
- **Conclusion:** Customer wallets use Soroban `C...` smart accounts for trustline-free, gasless WebAuthn passkeys, while Pasillo's institutional treasury hub uses classic `G...` and CAP-0067 muxed `M...` addresses for Circle Mint `addressTag` settlement and SEP-10/SEP-31 anchor interoperability.

## 4. EVM adapter comparison (Arc and Avalanche)

- **Primary EVM engine:** BUFI's verified Circle Modular Smart Contract Account (`ERC-6900`, EntryPoint v0.7, `WeightedWebauthnMultisigPlugin` `0x0000000C98...73C8`, `BufiSessionKeyPlugin` `0xBd60...5339` from `tcxcx/BUFI-6900` `1db1fd51`). Live-verified on Arc Testnet (`5042002`), Arc Mainnet (`5042`), Avalanche Fuji (`43113`), and Avalanche Mainnet (`43114`), with built-in chain definitions in `wevm/viem` `2.58.15`.
- **Fallback EVM engine:** Safe `v1.4.1` + `Safe4337Module v0.3.0` + archived `SafeWebAuthnSharedSigner v0.2.1`, requiring explicit `customContracts` overrides because `@safe-global/safe-modules-deployments` omits Arc and Avalanche and Safe Foundation deleted `modules/passkey` from `safe-modules` `main` on `2026-12-14` (PR #562). `Safe7579` + WebAuthn is blocked fail-closed due to address collisions in `permissionless.js <= 0.5.2` and missing `Safe7579` deployments on Arc.
- **Rejected EVM options:** `coinbase/smart-wallet` (EntryPoint v0.6 only, no M-of-N or spending policies, `v1.1` factory missing on Arc Testnet) and `circlefin/arc-neobank` (unaudited testnet ZeroDev sample introducing external bundler lock-in).

## 5. Additional Stellar payment primitives decision

- **Circle CCTP V2 (`circlefin/stellar-cctp`, `circlefin/evm-cctp-contracts`) and Circle Mint:** **Adopt.** Required for institutional USD <-> USDC treasury settlement and cross-chain Arc (Domain 26) <-> Stellar (Domain 27) <-> Avalanche (Domain 1) USDC mobility through `CctpForwarder`.
- **Soroswap (`soroswap/core`, `soroswap/aggregator`):** **Skip for MVP.** Ecuador is dollarized (`USD -> USDC -> USD`), so on-chain DEX routing adds unnecessary slippage and LP fees. Revisit in Phase 2 for EURC or XLM conversions.
- **Trustless Work (`Trustless-Work/trustlesswork-smart-contract-stellar`):** **Skip for MVP.** Designed for multi-milestone deliverable escrow with a 0.3% protocol fee and unlicensed (`NONE`) contract repositories. Unnecessary for direct remittances.
- **Stellar Raven (`stellar-experimental/stellar-raven`):** **Adopt as optional read-only knowledge provider only (`packages/stellar-raven`).** Never grant custody, signing, or payment execution authority.

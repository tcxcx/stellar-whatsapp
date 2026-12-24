# Repository Research Index

Primary-source index of all repositories audited directly via `gh api`, live RPC probes, and public registries on 2026-12-24 before finalizing the Omnichannel Harness and Pasillo architecture.

Verdict definitions:
- **Adopt:** use as a direct runtime dependency or pinned on-chain contract.
- **Adapt:** translate architectural or contract patterns under compatible SPDX licensing without copying incompatible or vulnerable code.
- **Reference:** study for competitive intelligence, protocol specs, or UX patterns only.
- **Reject:** do not use in production due to custody flaws, missing license, deprecation, or security vulnerabilities.

## 1. Existing authorized infrastructure (Omnichannel Harness and BUFI)

| Repository | Availability | Branch | Exact HEAD SHA | Commit date (UTC) | SPDX license | Verdict | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `tcxcx/omnichannel-harness` | Private (authorized) | `main` | `666f6c9d0fc478f677d6b3fe44953ff9eea6603d` | `2026-12-19` | `MIT` | **Adopt** | Monorepo foundation: 4-tool Code Mode MCP, Rust/WASM DO SQLite memory, Yellow Tray HITL, BYOK, PostHog zero-PII |
| `BuFi007/fx-pasillo` | Private (authorized) | `main` | `c44822663b5aef68bedc171b334cb5ffd6987362` | `2026-06-20` | `MIT` | **Adapt** | Ecuador USD <-> USDC Cloudflare Worker (`circle-mint`, `produbanco`, `pichincha`, `bridge`, `alfred`); lacked `XLM` and `ARC` rails before this hackathon |
| `tcxcx/BUFI-6900` | Public | `main` | `1db1fd511a0c888009424c93701d286cc13b4240` | `2026-09-08` | Mixed (`Apache-2.0` core, `GPL-3.0-or-later` root, `AGPL-3.0-only` EarnModule) | **Adapt** | Canonical Circle MSCA v0.7 + `BufiSessionKeyPlugin` (`0xBd60...5339`) on Arc Testnet and Fuji; keep `BufiEarnModule` isolated |
| `BuFi007/pasillo-fx` | Private (authorized) | `main` | `960a060d766fea84370b605c474bd6227a6ebe9c` | `2026-10-19` | `NONE` (proprietary) | **Reference** | Rust Circle StableFX maker/taker on Arc Testnet; Phase 2 FX corridors only, not Ecuador USD -> USDC -> USD MVP |
| `BuFi007/agentic-ai-whatsapp` | Private (authorized) | `main` | `92eee5bb0fc3a752c951ba7127d6a8c1312a6304` | `2026-09-15` | `Apache-2.0` | **Reference** | Legacy Kapso + Trigger.dev + Supabase WhatsApp prototype superseded by Cloudflare-native Omnichannel Harness |

## 2. Conversational WhatsApp wallets and competitive references

| Repository / Target | Priority | Availability | Branch | Exact HEAD SHA | Commit date (UTC) | SPDX license | Verdict | Key security or licensing finding |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `P4-Games/ChatterPay` (+ issues/302, `-Backend`, `-SmartContracts`) | P0 | 404 (private or removed) | N/A | N/A | N/A | N/A | **Reference** | Closed upstream; SCF #46 Build Award ($80k XLM) for Stellar USDC + Soroswap + Trustless Work P2P |
| `chatterpay/chatterpay` | P0 | Public (stub) | `main` | `a687be8e6c248768d07688c7800f293dfe87f2cf` | `2026-10-06` | None | **Reference** | Placeholder README only |
| `floudwig/ChatterPay-Backend` (P4-Games mirror thru PR #245) | P0 | Public | `develop` | `bfd6734d838c48fb9a3d8ae04683f3ff6e2b4911` | `2025-01-04` | No `LICENSE` (`package.json`: `MIT`) | **Reject** | Server-custodial `SHA256(PRIVATE_KEY + phoneNumber)` key derivation; static `===` bearer tokens; 18-decimal ERC-20 bug; 1 UserOp/10s global queue |
| `floudwig/ChatterPay-orig` (P4-Games Next.js mirror thru PR #163) | P0 | Public | `develop` | `9bbf565ac878e4d01b8e41f3f2b0ab357770e41b` | `2024-12-30` | No `LICENSE` (`package.json`: `MIT`) | **Reject** | IDOR on `POST /api/v1/user/[id]/transfer-all`; `Math.random()` 6-digit OTPs; no guardian recovery |
| `floudwig/chatterpay-front-bkk` | P0 | Public | `main` | `c1ed560cf7ee31689c7275e648d670ffc8303035` | `2024-11-17` | None | **Reference** | Circle W3S PIN flow prototype (`@circle-fin/w3s-pw-web-sdk`) |
| `chipi-pay/sessions-smart-contract` | P0 | Public | `main` | `1542f1ecf8cfdd11acba06b6838c74cb82b61381` | `2026-02-18` | `MIT` | **Adapt** | Starknet Cairo session keys + spending policy + 9-selector admin blocklist; fix non-atomic subcall revert and selector-only scope when translating to Soroban |
| `chipi-pay/build-with-chipi` | P0 | Public | `main` | `a332ada728c14d7ccd5e2a06fd72c77d5b42587a` | `2026-10-26` | `MIT` | **Adapt** | Clean browser-owner vs server-session split (`tutorials/04`), atomic policy setup, 48h/7d recovery, CCTP V2 two-speed UX (`tutorials/06`) |
| `chipi-pay/account-registry` | P0 | Public | `main` | `ad0cba05494317a2bcb042bbd95b73b2da7d513f` | `2026-05-18` | No root `LICENSE` (entries list `MIT`) | **Adapt** | Clean JSON schema for smart-account capability, verifier, and audit tracking |
| `haycarlitos/shhh-wallet-cairo` (Chipi `SHHH` V8.4/V8.5) | P0 | Public | `main` | `ab9a9e9f93ca40038ca0e5bd250b61eb492d4e2f` | `2026-11-30` | `MIT` | **Adapt** | Pluggable verifier registry, 48h governance timelock, 7-day gasless guardian recovery |
| `chipi-pay/skills` | P0 | Public | `main` | `6faf7026f407be777d8f8522ddc90394a8266591` | `2026-07-07` | No root `LICENSE` (files declare `MIT`) | **Reference** | Agent skill layout, x402 3-layer budget pattern, dev-time MCP (`https://mcp.chipipay.com/mcp`) |
| `chipi-pay/chipi-sdk` | P0 | Public | `main` | `450f0ce4df06045925fc606b667dcbafa72e3b10` | `2025-07-03` | None | **Reject** | Superseded v3.2.2; weak `CryptoJS.AES` MD5 KDF over short PINs; unlicensed |
| `chipi-pay/chipi-sdk-clerk-demo` | P0 | Public | `main` | `54a78dcc78cfcc8cd14ab6cb9c31f89e64bf3f4b` | `2025-04-22` | No root `LICENSE` | **Reject** | Outdated v2, hardcoded Infura key, stores encrypted key in Clerk `publicMetadata` |
| `chipi-pay/chipi-nextjs-sdk-template` | P0 | Public | `main` | `eea2613d66f1df3aad9d268f98c92287c22f30f8` | `2026-02-12` | None | **Reference** | Defaults to 4-digit PIN encryption; UI scaffolding reference only |
| `EF-CHAIN/SendAm` | P0 | Public | `main` | `4afb5c6c` | `2026-12-23` | `MIT` | **Reference** | 418 test files and clean FSM, but server-custodial DB keys, plaintext chat PINs, 38 dormant security modules, live `rawBody` webhook HMAC bug |
| `Shijas786/stellapp` | P1 | Public | `main` | `396fa891` | `2026-07-21` | None | **Reject** | Prompt-injection-to-transfer, `ADMIN_SECRET=""` wipe bypass, Puppeteer transport, plaintext `S...` chat export |
| `mayur-samrutwar/finix` | P1 | Public | `main` | `38f77370` | `2024-07-15` | None | **Reject** | Logs decrypted private key via `console.log`, AES-CBC zero IV, passkey vaporware |
| `wasup-wallet/sup-wallet` | P1 | Public | `main` | `9d29aae9` | `2023-11-15` | Conflicting (`MIT` / `UNLICENSED` / `GPL-3.0`) | **Reject** | Committed keys and Algorand mnemonic, unauthenticated drain endpoint, zero AA despite showcase claim |
| `thatraghavarora/CryptoX` | P1 | Public | `main` | `8709af39` | `2026-09-15` | No root `LICENSE` (`ISC` / `MIT`) | **Reject** | Committed `.env.backup`, on-chain encrypted private keys, unsalted PIN hashes, missing webhook HMAC |
| `rodrigojille/kustodia_api` and public Kustodia artifacts | P2 | 404 (private) / public npm & web | N/A | N/A | N/A | None | **Reference** | Closed backend; LATAM MXN/SPEI -> MXNB Arbitrum escrow (`0xc8d5...c38f`) benchmark only; reject code adoption |

## 3. Stellar wallet, relayer, protocol, and AI repositories

| Repository | Priority | Availability | Branch | Exact HEAD SHA | Commit date (UTC) | SPDX license | Verdict | Key architectural finding |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `OpenZeppelin/stellar-contracts` | P0 | Public | `main` | `bb10b0a5` (`v0.8.0` tagged `2026-10-20`) | `2026-12-23` | `MIT` | **Adopt** | 8 audits through `v0.8.0` (`preimage-v1`, `GHSA-jpg9-m7w4-c7wc` fix, WASM `c514d35e...04b9e1`); do not deploy unaudited `v0.9.0-rc.1` |
| `stellar/smart-account-kit` | P0 | Public | `main` | `378d53d3` (`v0.11.1`) | `2026-12-09` | `Apache-2.0` (`bindings`: `MIT`) | **Adopt** | Official SDF SDK for OZ `v0.8.0` `CreateContractV2` and `preimage-v1`; SDK and proxy are unaudited, so wrap with strict fail-closed validation |
| `kalepail/pollywallet` | P0 | Public | `main` | `c53ac945` | `2026-11-17` | `Apache-2.0` | **Reject** | Pins vulnerable OZ `0.7.2` WASM (`GHSA-jpg9-m7w4-c7wc`), open relayer, installs LLM-generated Rust policies |
| `stellar/ecosystem-resources` (`wallet-integration`) | P0 | Public | `main` | `3b99ecc1` | `2026-12-23` | None | **Reference** | Official SDF guidance recommending `smart-account-kit` and OpenZeppelin Channels |
| `stellar/passkey-kit` | P1 | Public | `main` | `03f6d7fa` (`v0.20.1`) | `2026-11-27` | `MIT` (contracts `Apache-2.0`) | **Reject** | Zero third-party audits; verifies `UP` only (not `UV`); incompatible sibling of `smart-account-kit` |
| `carstenjacobsen/ai-passkeys-integration` | P1 | Public | `main` | `205dc753` | `2026-03-09` | `Apache-2.0` | **Reject** | Hardcoded secret in `BUILD_REPORT.md`, unauthenticated `/api/send`, obsolete `passkey-kit@0.12.0` |
| `stellar/js-stellar-sdk` | P1 | Public | `main` | `6608b21b42d2f50839068af999e2c329facc2bff` (`v17.5.0`) | `2026-12-11` | `Apache-2.0` | **Adopt** | Native `fetch`, zero `Buffer` dependency in Cloudflare Workers; SEP-10 only (no SEP-45) |
| `stellar/anchor-platform` | P1 | Public (deprecated) | `develop` | `564b1ca294bab6d109584b00ce6f037d7e61ec90` (`5.0.3`) | `2026-12-24` | `Apache-2.0` | **Reject** | Officially deprecated in PR #2196 (`2026-12-21`), EOL Q1 2027, JVM + Postgres + Kafka stack |
| `stellar/stellar-protocol` | P1 | Public | `master` | `f38ffc7b92e67a8bfac74391f9a1a6d6ce8b6531` | `2026-12-24` | None | **Reference** | Source of truth for SEP-6/10/12/24/31/38/45 and CAP-67 hybrid architecture decision |
| `OpenZeppelin/openzeppelin-relayer` | P1 | Public | `main` | `b0d2ab3fd8baee046c83fd8cd22408bc137d1227` (`v1.10.0`) | `2026-12-09` | `AGPL-3.0` | **Adopt (HTTP boundary)** | Self-hostable Rust relayer; consume strictly over HTTP to avoid AGPL taint |
| `OpenZeppelin/relayer-plugin-channels` | P1 | Public | `main` | `0df95e1c1b79b8538e3034faa0e92cb21bc7c310` (`v0.21.1`) | `2026-11-03` | `AGPL-3.0` | **Adopt (HTTP types only)** | Replaces Launchtube; Worker-safe HTTP client imports types only and avoids `@actions/exec` |
| `stellar-experimental/stellar-raven` | AI | Public | `main` | `b51c15bbbd7c005233414685c010c7950e8b2406` | `2026-12-23` | `Apache-2.0` | **Adopt (read-only)** | Read-only Cloudflare Dynamic Worker MCP knowledge provider; never custody or signing |
| `stellar/stellar-dev-skill` | AI | Public | `main` | `4a64dd70f4275d1824bc64f06e103c052a210533` (`v2.0.0`) | `2026-12-23` | `Apache-2.0` | **Reference** | Official 9-skill bundle (`cctp.md`, `smart-accounts.md`, `x402.md`) |

## 4. EVM wallet and tooling repositories (Arc and Avalanche)

| Repository | Priority | Availability | Branch | Exact HEAD SHA | Commit date (UTC) | SPDX license | Verdict | Key architectural finding |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `safe-fndn/safe-smart-account` | P0 | Public | `main` | `beb51a4d` (`v1.5.0`) | `2026-12-23` | `LGPL-3.0` | **Adapt (fallback)** | Audited `v1.4.1` live on Arc and Avalanche; secondary EVM engine behind Circle MSCA |
| `safe-fndn/safe-modules` | P0 | Public | `main` | `08dc99e5` | `2026-12-18` | `LGPL-3.0` / `GPL-3.0` | **Reference (pin v0.2.1/v0.3.0)** | Deleted `modules/passkey` on `2026-12-14` (PR #562); `SocialRecoveryModule` absent on Avalanche/Fuji |
| `safe-global/safe-core-sdk` | P0 | Public | `main` | `c8215dc5` (`protocol-kit@9.0.0`) | `2026-12-21` | `MIT` | **Reference** | `@safe-global/safe-modules-deployments` returns `null` on Arc and Avalanche without manual overrides |
| `circlefin/arc-neobank` | P0 | Public | `master` | `8b07e797` | `2026-12-02` | `Apache-2.0` | **Reference** | Unaudited testnet ZeroDev Kernel sample; adds bundler lock-in vs BUFI Circle MSCA |
| `coinbase/smart-wallet` | P1 | Public | `main` | `a4e83fd3` (`v1.1.0`) | `2026-07-17` | `MIT` | **Reject** | EntryPoint v0.6 only; no M-of-N threshold or spending policies; `v1.1` Factory missing on Arc Testnet |
| `pimlicolabs/permissionless.js` | P1 | Public | `main` | `5b21b41e` (`0.5.2`) | `2026-12-23` | `MIT` | **Reference** | Critical `<= 0.5.2` bug collides WebAuthn + `Safe7579` addresses (fixed PR #583) |
| `eth-infinitism/account-abstraction` | P1 | Public | `develop` | `1c6b669d0eea734e09a87e095ba15e076151718a` (`v0.9.0`) | `2025-12-16` | `GPL-3.0` | **Reference** | Canonical EntryPoint v0.7 (`0x0000...7da032`) live on Arc and Avalanche |
| `wevm/viem` | P1 | Public | `main` | `a4acd633f00fe1985c4a362469029bb7feac20a9` (`2.58.15`) | `2026-12-24` | `MIT` | **Adopt** | Built-in `arc`, `arcTestnet`, `avalanche`, `avalancheFuji`, and EntryPoint v0.6-v0.9 constants |
| `wevm/wagmi` | P1 | Public | `main` | `1f2f114a12ffe1fe670213e1a2c1e27f9af7e09` (`3.7.12`) | `2026-12-16` | `MIT` | **Reference** | Re-exports `viem/chains` including Arc and Avalanche; optional frontend React hooks |
| `MasterKale/SimpleWebAuthn` | P1 | Public | `master` | `f01eb2cc226ca148cdfd1df6dbcee10cea5ec37a` (`v14.2.1`) | `2026-12-22` | `MIT` | **Reference** | Cloudflare Workers and Bun WebCrypto compatible; `wallet-core` uses native WebCrypto P-256 directly to stay zero-dependency |

## 5. Additional Stellar payment primitives

| Organization / Repo | Availability | Branch | Exact HEAD SHA | Commit date (UTC) | SPDX license | Verdict | Role in Pasillo USD -> USDC -> USD |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `circlefin/stellar-cctp` | Public | `master` | `45746f2c803198bc6cd586475eb3c925f12bb488` | `2026-06-18` | `Apache-2.0` | **Adopt** | Core Domain 27 CCTP V2 (`TokenMessengerMinter`, `MessageTransmitter`, `CctpForwarder`) |
| `circlefin/evm-cctp-contracts` | Public | `master` | `a92a2b4e7e6ef99bf0b05dca71780f5ec190e729` | `2026-06-18` | `Apache-2.0` | **Adopt** | Core Domain 26 (Arc) and Domain 1 (Avalanche) CCTP V2 |
| `circlefin/stablecoin-xlm` | Public | `master` | `51816c7468817eef65e6c640ee809d8ef6a1f191` | `2026-10-27` | `Apache-2.0` | **Adopt** | Canonical Stellar USDC and EURC SAC admin contracts |
| `circlefin/modularwallets-web-sdk` | Public | `master` | `14e72eb780105f1541ad08d5c3727aa4c27365e` | `2026-12-22` | `Apache-2.0` | **Adapt** | ERC-6900 Circle MSCA WebAuthn signing reference |
| `circlefin/arc-stablecoin-fx` | Public | `master` | `53b2b39a4041a5df7fbce199727705b4a6fa8aab` | `2026-10-02` | `Apache-2.0` | **Reference** | Optional Phase 2 FX liquidity (not needed for USD -> USDC -> USD) |
| `soroswap/core` and `soroswap/aggregator` | Public | `main` | `6438eb78` / `84de10e0` | `2026-12-24` / `2025-12-22` | `Apache-2.0` | **Reference (skip MVP)** | Audited Stellar DEX aggregator; unnecessary for 1:1 USD -> USDC -> USD Ecuador corridor |
| `Trustless-Work/trustlesswork-smart-contract-stellar` | Public | `single-release-develop` | `ec4182547a0258d4f81694fa596ab90c11a06bd0` | `2026-11-18` | `NONE` | **Reject (skip MVP)** | Milestone escrow charging 0.3% fee with unlicensed contract repo; unnecessary for direct remittances |

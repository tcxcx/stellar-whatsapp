# Autarky Node 2 Integration Handoff (Stellar Raven + Pasillo Full Orbit)

Target workspace on Autarky Node 2: `/Users/daniss/orca/workspaces/stellar-whatsapp/main`
Repository: `https://github.com/tcxcx/stellar-whatsapp`

## 1. What Was Seeded and Verified on `main`

- **Five verified security and architecture docs:**
  - `docs/security/WALLET-COMPARISON.md` (source-code audit of all 17 WhatsApp, Stellar, and EVM wallet repos + BUFI Circle MSCA)
  - `docs/security/THREAT-MODEL.md`
  - `docs/security/CUSTODY-MODEL.md`
  - `docs/security/RECOVERY.md`
  - `docs/architecture/MULTICHAIN-WALLETS.md` (Soroban OZ `v0.8.0` + Circle MSCA + CCTP v2 Domain `26 <-> 27 <-> 1` verified live)
- **Chain-agnostic wallet gateway packages:**
  - `packages/wallet-core` (`WalletAdapter`, canonical `intentHash`, real P-256 WebAuthn `UP+UV+origin+rpIdHash+signCount` verification, lossless 6 <-> 7 decimal scaling, pure-fiat balance summaries, `assertNoRawPrivateKeys`)
  - `packages/wallet-policy` (LLM-independent policy engine: denies phone-only auth, arbitrary contract calls, treasury lane mixing, and expired/replayed nonces; enforces scoped session keys)
  - `packages/wallet-stellar` (pinned audited `OpenZeppelin/stellar-contracts@v0.8.0` WASM `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`, `preimage-v1`, admin-rule survival guard, Soroban RPC/Horizon status checks)
  - `packages/wallet-evm` (Arc `5042002`/`5042` + Avalanche `43113`/`43114` Circle MSCA primary + Safe `v1.4.1`/`Safe4337Module v0.3.0` fallback blocking `Safe7579+WebAuthn`, plus USDC CCTP v2 Domain `26 <-> 27 <-> 1` planner enforcing `CctpForwarder` for Stellar inbound transfers)
  - `packages/wallet-mcp` (fixed-schema fiat-first financial MCP tools wired into `apps/mcp` `wallet` toolset while preserving the 4-tool outer Code Mode budget)
- **Lifted Pasillo settlement and approval Workers:**
  - `packages/didit`, `packages/ramp-core` (Circle Mint `XLM`/`EUR`/`addressTag` + Produbanco & Banco Pichincha), `packages/stablefx-client`
  - `apps/fx` (Circle StableFX Arc `5042002`/`5042` Hono v5 Worker)
  - `apps/ramp` (Pasillo Ecuador off-ramp + Didit KYC gate + Circle Mint + bank payout Hono v5 Worker)
  - `apps/wallet-approval` (isolated non-framed WebAuthn passkey approval Worker with Felix Pago pure-fiat UI)
  - `packages/whatsapp` hardened with Meta `wamid` replay store, stale timestamp rejection (`401`), and `assertFiatCustomerCopy` guard
- **Live Testnet Verification Recorded (`scripts/verify-stellar-testnet-slice.ts`):**
  - Confirmed real Stellar Testnet transaction hash `6a63f885aca8ea6c263a496536060604f8518c404d2b43ace649d7c1d54dc291` on Ledger `6423800` bound to canonical `intentHash` `377a37d20d414830b2a29665860e8025a7213d7f8f232d3a7519d4023aee47da`.

## 2. Exact Integration Work Owned by Autarky Node 2 (Stellar Raven)

Use **Stellar Raven** inside `/Users/daniss/orca/workspaces/stellar-whatsapp/main` to replace the deterministic Soroban contract-deployment and relayer-submission seams with real Soroban Testnet smart-account execution:

1. **Pull and verify baseline:**
   ```bash
   cd /Users/daniss/orca/workspaces/stellar-whatsapp/main
   git pull origin main
   bun install
   bun run verify:all
   ```
2. **Validate Soroban `v0.8.0` Smart Account deployment with Stellar Raven:**
   - Verify live bytecode of pinned OZ `v0.8.0` account WASM `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`, Testnet WebAuthn verifier `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F`, and Testnet Spending Limit policy `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5`.
   - Wire `smart-account-kit@0.11.1` `CreateContractV2` + `preimage-v1` (`AuthDigestPreimage`) signing inside `packages/wallet-stellar/src/adapter.ts` (`createAccount` and `prepareTransaction`), replacing the placeholder JSON envelope with real Soroban `SorobanAuthorizationEntry` XDR bytes.
   - Implement a fail-closed `StellarRelayerProxy` calling `@openzeppelin/relayer-plugin-channels@^0.21.1` (Testnet Channels) that enforces `ALLOWED_ACCOUNT_WASM_HASHES`, `ALLOWED_TOKEN_CONTRACT_IDS` (Testnet USDC SAC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`), and `MAX_RESOURCE_FEE_STROOPS = 1_000_000`.
3. **Wire live browser WebAuthn registration & assertion in `apps/wallet-approval`:**
   - Replace the static CTA button in `GET /approve/:intentId` (`apps/wallet-approval/src/app.ts`) with `@simplewebauthn/browser` `startAuthentication` calling `GET /v1/approvals/:intentId/prepare` and submitting the real passkey assertion to `POST /v1/approvals/:intentId/authorize`.
   - Keep zero crypto jargon on the customer-facing card (`assertFiatCustomerCopy`).
4. **Execute live Arc Testnet (`5042002`) <-> Stellar Testnet (`27`) USDC CCTP v2 + SAC USDC proof:**
   - Use `buildCctpV2StellarBridgePlan` in `packages/wallet-evm/src/cctp.ts` with `mintRecipient === destinationCaller === CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ` (`CctpForwarder`) and `hookData` encoding the deployed `C...` smart account address.
   - Poll `https://iris-api-sandbox.circle.com/v2/messages/26?transactionHash=<arcBurnTx>` and submit `receive_message` on Stellar Testnet `MessageTransmitter` (`CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY`) -> confirm SAC USDC balance lands trustline-free in the `C...` smart account.
   - Execute a passkey-signed `USDC_SAC.transfer(customer_C, pasillo_treasury_M, amount)` via OpenZeppelin Channels -> settle through `apps/ramp` -> send verified Spanish WhatsApp receipt (`Liquidación confirmada`).
5. **Re-run full release gate before demo/PR:**
   ```bash
   bun run verify:all
   bun scripts/verify-stellar-testnet-slice.ts
   ```

## 3. Completed Autarky Node 2 Verification on Stellar Testnet

All customer-facing demos remain restricted to Testnet and Sandbox networks until an independent external security audit and Ecuador compliance sign-off complete.

### Verified live Testnet contracts and WASM bytecode

Soroban Testnet RPC `https://soroban-testnet.stellar.org` confirmed all six pinned artifacts on ledger `6424131`. Stellar Raven MCP OAuth was not authenticated in this session, so contract and WASM validation ran directly against live Soroban RPC `getLedgerEntries`.

| Artifact | Live Testnet identifier | Status |
| --- | --- | --- |
| Audited OpenZeppelin `stellar-accounts@0.8.0` WASM (`preimage-v1`, `GHSA-jpg9-m7w4-c7wc` fix) | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` | Live (`48,273` bytes) |
| WebAuthn Verifier | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` | Live (`e63a030d0f1a1481e36059a4837c433083b33e704c1f9625b7314795b6d72b76`) |
| Spending Limit Policy (`v0.8.0`) | `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5` | Live (`9bc17db0a804d6c82231a268c43bac1413650ea92cac0022e0d0a3b66ddc8189`) |
| Circle USDC SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` | Live Stellar Asset Contract |
| Circle `CctpForwarder` | `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ` | Live (`caa4d100b5d102c07db3ff08d4c53f1f89562e8bbbf45e8bab593b1d99c1dec5`) |
| Circle `MessageTransmitter` | `CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY` | Live (`8927f7389410044b35b1d3d0d7d42ea4ed0677dea18cb1bd89be4a980566c614`) |

### Implemented upgrades

- `packages/wallet-core/src/intent.ts` verifies both browser ASN.1 DER and raw 64-byte P-256 ECDSA WebAuthn signatures and supports explicit `preimage-v1` `authDigest` challenges.
- `packages/wallet-stellar/src/soroban-xdr.ts`, `packages/wallet-stellar/src/relayer-proxy.ts`, and `packages/wallet-stellar/src/adapter.ts` wire `smart-account-kit@0.11.1` `CreateContractV2` deployment XDR, `AuthDigestPreimage` (`preimage-v1`), low-S `WebAuthnSigData`, CAP-0067 `M...` muxed transfers, `remove_context_rule` session revocation blocking `remove_policy`, `assertApprovedAccountWasmHash`, `assertAdminRuleSurvival`, and fail-closed `createOpenZeppelinChannelsRelayerProxy` (`@openzeppelin/relayer-plugin-channels@^0.21.1`) plus `createSorobanRpcRelayerProxy` enforcing `MAX_RESOURCE_FEE_STROOPS = 1_000_000`.
- `apps/wallet-approval/src/app.ts` wires browser `navigator.credentials.create` (`residentKey: 'required'`, `userVerification: 'required'`) and `navigator.credentials.get` (`userVerification: 'required'`) against `/v1/approvals/:intentId/prepare` and `/v1/approvals/:intentId/authorize` while enforcing `assertFiatCustomerCopy` over pure-fiat Spanish UX.
- `packages/wallet-evm/src/cctp.ts` encodes Circle's 88-byte binary `CctpForwarder` `hookData`, decodes `C...` StrKeys with CRC16-XMODEM for `TokenMessengerV2.depositForBurnWithHook` (`0x3de86ac50b47eaf2840fe23e48179551660fd1072fba6f445d4a6bd7af4ab93e`), preserves lossless 6-to-7 decimal scaling, and polls Circle Iris v2 attestations.

### Confirmed live Stellar Testnet slice records

Run command: `bun scripts/verify-stellar-testnet-slice.ts`.

- **Deployed OZ `v0.8.0` smart account (`C...`):** `CAAVNYUCLL2FWEO4QT74ZCM34ILJIUZQJVJHPPSTP6SPTYPAUWJCWENP`
- **Verified on-chain instance WASM hash:** `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`
- **`CreateContractV2` deployment transaction:** `eaa412d2179ceefb0e534d601f7261039c5d6654a0617b772103d8c3ca9dbefc` on ledger `6424134` (initial context rules count `1`)
- **Trustline-free SAC USDC funding transaction (`5.0000000 USDC` into `C...`):** `2e8e6e4c7846b908b25e70cac6532a694e083eeab2fd4a7cf405f772c32f4518` on ledger `6424136` (confirmed `USDC_SAC.balance` `50000000` stroops before transfer)
- **Pasillo treasury classic USDC trustline transaction:** `a57d6441d8c144e7a24f74dd6fd67a038d29b3479a1d7fc5cecf13f2cfa954f8`
- **On-chain WebAuthn P-256 passkey-verified `USDC_SAC.transfer` (`2.0000000 USDC` to muxed `MA7DBH2GZMSN6CREOS4SSFSQUSHFZK4UXESZO6AYHKWPS3EJGFTZKAAAAAAAAART2RAAU`):** `793fd852dce330b136368337485d3954e9b6203b0e29e733599cb150361837b3` on ledger `6424137` (`SUCCESS`, post-transfer `USDC_SAC.balance` `30000000` stroops)
- **Explorer link:** `https://stellar.expert/explorer/testnet/tx/793fd852dce330b136368337485d3954e9b6203b0e29e733599cb150361837b3`
- **Live Arc Testnet and Circle Iris Sandbox checks:** Arc Testnet RPC returned chain ID `0x4cef52` (`5042002`) and Circle Iris Sandbox `/v2/burn/USDC/fees/26/27` returned `0` minimum fee for finality thresholds `1000` and `2000`.
- **Ecuador off-ramp and pure-fiat Spanish receipt:** `apps/ramp` `/v1/settle/offramp` returned status `paid` (`PB-STL_EC_7A7B0`) and `buildSettlementReceiptCard` passed `assertFiatCustomerCopy` with title `Liquidación confirmada`.

### Credential-gated live integrations

The local environment did not supply external relayer or EVM burn keys, so the script exercised two live fallback paths and supports the external credentials directly via environment variables:

- **OpenZeppelin Channels Testnet relayer:** set `OZ_CHANNELS_URL` and `OZ_CHANNELS_API_KEY` (plus optional `OZ_CHANNELS_PLUGIN_ID`) to route through `createOpenZeppelinChannelsRelayerProxy` instead of `createSorobanRpcRelayerProxy`.
- **Live Arc Testnet CCTP v2 burn to Stellar `CctpForwarder`:** set `ARC_CCTP_BURN_TX_HASH` from a funded Arc Testnet `TokenMessengerV2.depositForBurnWithHook` transaction targeting the encoded 88-byte `hookData` to poll `https://iris-api-sandbox.circle.com/v2/messages/26` and execute `CctpForwarder.mint_and_forward` on Stellar Testnet.


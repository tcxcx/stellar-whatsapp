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

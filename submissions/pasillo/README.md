# Pasillo. Wise over WhatsApp, powered by Stellar and Arc

**Tagline.** Your money speaks every currency.
**Event:** Stellar Hacks: Full Orbit 2026 (December 14 to December 29, 2026, 20:00 UTC)
**Scope:** One monorepo. One product. One hackathon submission.
**Repository:** `https://github.com/tcxcx/stellar-whatsapp` (make public before final DoraHacks submission)

## 1. The innovation

Pasillo gives every Stellar wallet holder a global multicurrency stablecoin account inside WhatsApp without ever requiring them to understand or manage a second blockchain.

Each customer gets one WhatsApp identity and one unified passkey authorization experience controlling two non-custodial smart accounts (`DualWalletIdentity` in `packages/wallet-core`):

- **Primary Stellar wallet (`C...`, OpenZeppelin `stellar-accounts@0.8.0` via `smart-account-kit@0.11.1`):** Receives USDC trustline-free, sends remittances and peer payments, and withdraws USD to Ecuadorian bank accounts.
- **Secondary Arc EVM wallet (`0x...`, Circle MSCA ERC-6900 primary or Safe `v1.4.1` + `Safe4337Module v0.3.0`):** Holds native foreign-currency stablecoins (`EURC`, `MXNB`, `BRLA`, `GBPA`, `AUDF`, `JPYC`, `QCAD`, `KRW1`, `CHFAU`, `SEKAU`, `ZARU`, `PHPC`, `EURAU`, `AUDD`, and Arc Mainnet LATAM wFX currencies) and executes FX through a provider-agnostic FX engine.

Native USDC moves between Stellar (CCTP Domain 27) and Arc (CCTP Domain 26) through Circle's live CCTP v2 contracts (`TokenMessengerMinter`, `MessageTransmitter`, `CctpForwarder`). Pasillo never wraps USDC and never issues synthetic Stellar representations of Arc currencies (`syntheticAssetIssued: false`).

## 2. Verifiable live Stellar Testnet and Circle Iris v2 proofs

Executed end-to-end on 2026-12-24 via `bun scripts/verify-stellar-testnet-slice.ts`:

### Live on-chain execution (`simulated: false`)

- **Seven live pinned contracts verified on Ledger `6424578`:**
  - Audited OZ `stellar-accounts@0.8.0` WASM (`preimage-v1`, `GHSA-jpg9-m7w4-c7wc` fix): `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`
  - WebAuthn Verifier: `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F`
  - Spending Limit Policy (`v0.8.0`): `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5`
  - Circle USDC SAC: `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
  - Circle `TokenMessengerMinter`: `CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP`
  - Circle `CctpForwarder`: `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ`
  - Circle `MessageTransmitter`: `CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY`
- **Dual customer wallet provisioned (`cust_ana_quito`):**
  - Deployed Stellar OZ `v0.8.0` Smart Account (`C...`): `CBHJBQFOW7G6KTN4VTDGHAEPZTENFWGGRIXOZGXFA4ZI3YMIQZYHCDFH`
  - `CreateContractV2` deployment tx: `c48f9adec2fe2958ecf9c65f5c5cbc5b77c697734dbff988e41bb13028e0c8bc` (Ledger `6424581`, initial context rules count `1`)
  - Paired Arc Testnet EVM wallet (`0x...`): `0xffd5a2b49c784341d0e4f083c2f771ce4ddda3e1`
- **Trustline-free USDC SAC receipt on Stellar (`5.0000000 USDC`):**
  - Funding tx: `4c36261f4fc88013410a3bedb0b5b226b2b523b39021809e1955bf004bfae195` (Ledger `6424583`)
- **Live passkey-signed Stellar -> Arc CCTP v2 burn (`2.0000000 USDC`, Domain `27 -> 26`):**
  - Passkey-signed `USDC_SAC.approve(customer_C, TokenMessengerMinter, 20000000)`: `87efd0eaae155d3fd4165adb62844c7aae9412b0d0d9e67145d8acd860bb9698` (Ledger `6424584`)
  - Passkey-signed `TokenMessengerMinter.deposit_for_burn(customer_C, 20000000, domain=26, mint_recipient=0xffd5...a3e1)`: `70090f48fa965276e47d1ff5a956a29fcaee502bc41b106561249c130e44c7c8` (Ledger `6424585`)
  - Explorer link: `https://stellar.expert/explorer/testnet/tx/70090f48fa965276e47d1ff5a956a29fcaee502bc41b106561249c130e44c7c8`
  - **Live Circle Iris Sandbox v2 attestation:** `status: "complete"`, `eventNonce: "0x63fb0751744d4ca77a088aa5eaff5e58a04f0a1c6c4b5a690b58ce14585a8e34"`, `sourceDomain: 27`, `destinationDomain: 26`, `376`-byte burn message, `130`-byte attestation.
- **Live passkey-signed Ecuador withdrawal on Stellar (`1.5000000 USDC` to CAP-0067 muxed treasury `MCSDBUP7EPZXOPLEFUYMW3NM37IWCHT4G5GOOFFXGWMXU3SZZ577YAAAAAAAAAR4R5GMO`):**
  - Transfer tx: `b29a0b7785d8ae49699b4cedc4e33bbf8d7a614e521306596b2ad5400b92e70d` (Ledger `6424588`)
  - Explorer link: `https://stellar.expert/explorer/testnet/tx/b29a0b7785d8ae49699b4cedc4e33bbf8d7a614e521306596b2ad5400b92e70d`
  - Final verified on-chain `USDC_SAC.balance(customer_C)`: `15000000` stroops (`5.00 - 2.00 CCTP burn - 1.50 Ecuador withdrawal = 1.50 USDC`).

### Explicitly labeled simulated / sandbox components

- **Arc FX execution (`executionMode: 'simulated_rfq'`, `fxSimulated: true`):** Dynamic Arc Testnet registry discovered 15 assets (`28` valid pairs) via `GET /v1/fx/pairs?chainId=5042002` and executed `USDC -> EURC` (`1.84 EUR`) and reverse `EURC -> USDC` through the stateful conversion orchestrator (`apps/fx`). When live `ARC_DEX_API_URL` or authorized institutional `STABLEFX_API_KEY` credentials are supplied, the provider-agnostic router switches cleanly to live execution.
- **Arc `receiveMessage` and reverse Arc -> Stellar burn:** Reverse `TokenMessengerV2.depositForBurnWithHook` arguments and 88-byte binary `CctpForwarder` `hookData` (`0x3de86ac50b47eaf2840fe23e48179551660fd1072fba6f445d4a6bd7af4ab93e`) are verified; live EVM broadcast requires a funded `ARC_TESTNET_PRIVATE_KEY`.
- **Ecuador fiat payout and KYC (`fiatPayoutSimulated: true`):** `apps/ramp` `/v1/settle/offramp` (Didit KYC + institutional Circle Mint + `Produbanco` / `Banco Pichincha`) runs in Sandbox mode (`PB-STL_EC_869A8`) and produces pure-fiat Spanish WhatsApp receipt `Liquidación confirmada` passing `assertFiatCustomerCopy`.

## 3. Reproducible run instructions

Requirements: `bun >= 1.3.0`. Zero external API keys are required to verify the complete suite or run the live Stellar Testnet + Circle Iris v2 proof.

```bash
bun install
bun run verify:all
bun scripts/verify-stellar-testnet-slice.ts
bun run dev:web
```

In the Operations Studio (`http://localhost:3000`), try **Convert $200 USD → EUR (Arc FX)** or **Pasillo US → Ecuador ($200)** inside the explicitly labeled WhatsApp simulator, inspect the **Agent Execution Trace** and **Verified Stellar ↔ Arc Proof**, and open the Yellow Tray 1-tap approval sheet.

## 4. Disclosure of pre-existing work

Per Stellar Hacks Full Orbit 2026 rules, only work created during the December 14 to December 29, 2026 window should be scored:

- **Existing foundation (not submitted separately):**
  - `tcxcx/omnichannel-harness` (`666f6c9d`, MIT): our reusable WhatsApp + 4-tool Code Mode MCP + Rust/WASM Durable Object memory + Yellow Tray HITL foundation.
  - `BuFi007/fx-pasillo` (`c4482266`, MIT) and `BuFi007/desk-v1` (`motora-fx` Arc token registry, `BUFI-6900` Circle MSCA constants): prior Ecuador ramp patterns and Arc token addresses; `fx-pasillo` had zero Stellar (`XLM`) or Arc (`ARC`) support before this hackathon.
- **Newly built for Stellar Hacks Full Orbit 2026:**
  - Dual Stellar (`C...`, OZ `v0.8.0`) + Arc (`0x...`) wallet identity and unified multicurrency portfolio without synthetic Stellar tokens (`packages/wallet-core`, `packages/wallet-stellar`, `packages/wallet-evm`).
  - Live passkey-signed Soroban `CreateContractV2`, `preimage-v1` low-S WebAuthn signing, `USDC_SAC.approve`, `TokenMessengerMinter.deposit_for_burn`, `remove_context_rule`, and fail-closed OpenZeppelin Channels relayer proxy (`packages/wallet-stellar`).
  - Browser WebAuthn passkey approval Worker (`apps/wallet-approval`) enforcing pure-fiat Spanish UX (`assertFiatCustomerCopy`).
  - Provider-agnostic FX execution engine (`arc-dex`, `stablefx`, `simulated-rfq`), dynamic 15-asset Arc Testnet / 10-asset Arc Mainnet registry (`GET /v1/fx/pairs`), and stateful recoverable Stellar <-> Arc conversion orchestrator (`packages/stablefx-client`, `apps/fx`).
  - Live Stellar-to-Arc CCTP v2 + Circle Iris v2 + Ecuador withdrawal vertical slice proof (`scripts/verify-stellar-testnet-slice.ts`) and 45+ repo security and StableFX access analysis (`docs/research/`, `docs/security/`, `docs/architecture/`).

# Pasillo (WhatsApp-Native US to Ecuador Remittances on Stellar)

**Event:** Stellar Hacks: Full Orbit 2026 (December 14 to December 29, 2026, 20:00 UTC)
**Track / Category:** Consumer remittances and stablecoin on/off-ramp for Ecuador powered by Stellar, Circle, and passkey smart accounts
**Repository:** `https://github.com/tcxcx/stellar-whatsapp` (make public or mirror Pasillo submission package before final DoraHacks submission)
**Underlying agent framework:** Built on Omnichannel Harness (`submissions/omnichannel-harness/README.md`; verify per-team dual-submission eligibility on the live DoraHacks `/rules` tab before submitting both entries)

## 1. The problem and Pasillo's Ecuador wedge

Ecuador is a fully dollarized economy receiving billions in annual US remittances, yet families still pay high fees or face crypto wallet jargon, seed phrases, and custodial chat-bot risks. Competing Stellar WhatsApp approaches rely on custodial phone-derived keys or peer-to-peer OTC escrow with AMM slippage.

Pasillo delivers a pure-fiat Spanish WhatsApp experience backed by non-custodial Stellar Soroban smart accounts and institutional USD-to-USDC settlement:

1. Customer writes in WhatsApp: `"Quiero enviar $200 a mi mamá en Quito."`
2. Pasillo verifies KYC status (`packages/didit`, `apps/ramp`) and returns a pure-fiat quote (`Envías $200.00 USD`, `Comisión estimada $0.80 USD`, `Tu mamá recibe $199.20 USD`, `Produbanco · Quito, Ecuador`).
3. Customer opens a single-use, non-framed approval link (`apps/wallet-approval`) and confirms with Face ID or Touch ID (`WebAuthn`, `userVerification: 'required'`). Every visible customer string passes `assertFiatCustomerCopy` with zero crypto jargon.
4. The passkey signs a Soroban `preimage-v1` digest and executes `USDC_SAC.transfer(customer_C, pasillo_treasury_M, amount)` on-chain through audited OpenZeppelin `stellar-accounts@0.8.0`, requiring zero XLM reserves or classic trustlines on the customer's smart account.
5. `apps/ramp` reconciles the confirmed Stellar transaction hash with institutional Circle Mint USD redemption and local Ecuador bank payout adapters (`Produbanco`, `Banco Pichincha`, explicitly labeled **Sandbox** in hackathon mode) and sends the pure-fiat Spanish WhatsApp receipt `Liquidación confirmada`.

## 2. Verifiable Stellar Testnet proofs

Executed live on Stellar Testnet on 2026-12-24 via `bun scripts/verify-stellar-testnet-slice.ts`:

- **Verified pinned contracts on Ledger `6424131`:** OZ `v0.8.0` WASM `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`, WebAuthn Verifier `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F`, Spending Limit Policy `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5`, Circle USDC SAC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`, `CctpForwarder` `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ`, and `MessageTransmitter` `CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY`.
- **Deployed customer smart account (`C...`):** `CAAVNYUCLL2FWEO4QT74ZCM34ILJIUZQJVJHPPSTP6SPTYPAUWJCWENP`
- **`CreateContractV2` deployment tx:** `eaa412d2179ceefb0e534d601f7261039c5d6654a0617b772103d8c3ca9dbefc` (Ledger `6424134`)
- **Trustline-free SAC USDC receipt (`5.0000000 USDC`):** `2e8e6e4c7846b908b25e70cac6532a694e083eeab2fd4a7cf405f772c32f4518` (Ledger `6424136`)
- **Passkey-verified `USDC_SAC.transfer` (`2.0000000 USDC` to CAP-0067 muxed treasury `MA7DBH2GZMSN6CREOS4SSFSQUSHFZK4UXESZO6AYHKWPS3EJGFTZKAAAAAAAAART2RAAU`):** `793fd852dce330b136368337485d3954e9b6203b0e29e733599cb150361837b3` (Ledger `6424137`, `SUCCESS`)
- **Explorer link:** `https://stellar.expert/explorer/testnet/tx/793fd852dce330b136368337485d3954e9b6203b0e29e733599cb150361837b3`
- **Arc Testnet + Circle Iris Sandbox CCTP v2 checks:** Arc Testnet chain ID `0x4cef52` (`5042002`), Iris `/v2/burn/USDC/fees/26/27` fee `0`, exact 88-byte binary `CctpForwarder` `hookData` targeting `CAAVNYUCLL2FWEO4QT74ZCM34ILJIUZQJVJHPPSTP6SPTYPAUWJCWENP`.
- **Sandbox Ecuador bank payout receipt:** `apps/ramp` `/v1/settle/offramp` status `paid` (`PB-STL_EC_7A7B0`, clearly labeled Sandbox), WhatsApp receipt card `Liquidación confirmada`.

## 3. Reproducible verification steps

```bash
bun install
bun run verify:all
bun scripts/verify-stellar-testnet-slice.ts
bun run dev:web
```

In the Operations Studio (`http://localhost:3000`), click **Pasillo US → Ecuador ($200)** in the explicitly labeled WhatsApp simulator to stage `"Quiero enviar $200 a mi mamá en Quito."`, inspect the **Agent Execution Trace** and **Verified Stellar Testnet Proof**, and open the Yellow Tray 1-tap approval sheet.

## 4. Disclosure of pre-existing work, sandbox integrations, and roadmap

All demos run strictly on Testnet and Sandbox until independent external security audit and Ecuador regulatory sign-off complete.

- **Pre-existing BUFI work (disclosed transparently):**
  - `BuFi007/fx-pasillo` (`c4482266`, `2026-06-20`, MIT): prior Ecuador USD <-> USDC Cloudflare Worker (`Produbanco` and `Banco Pichincha` bank adapter patterns, Circle Mint client, StableFX integration) which supported only EVM/Solana chains and had **no Stellar (`XLM`) or Arc (`ARC`) support**.
  - `tcxcx/omnichannel-harness` (`666f6c9d`, `2026-12-19`, MIT): shared agent harness foundation.
- **Newly built for Full Orbit 2026:**
  - Stellar `XLM` rail addition to `packages/ramp-core` and `apps/ramp`.
  - Audited OpenZeppelin `v0.8.0` Soroban smart-account deployment, `preimage-v1` WebAuthn passkey signing, CAP-0067 muxed `M...` treasury settlement, and fail-closed relayer proxy (`packages/wallet-stellar`).
  - Pure-fiat Spanish WebAuthn approval Worker (`apps/wallet-approval`) enforcing `assertFiatCustomerCopy`.
  - Arc Domain 26 <-> Stellar Domain 27 CCTP v2 binary `CctpForwarder` `hookData` and Iris v2 polling (`packages/wallet-evm`).
  - Operations Studio simulator, Agent Execution Trace, and live Testnet vertical slice proof (`apps/web`, `scripts/verify-stellar-testnet-slice.ts`).
- **Explicit Sandbox / mocked boundaries:**
  - Circle Mint institutional redemption, Didit KYC sessions, and `Produbanco` / `Banco Pichincha` bank payouts run in **Sandbox mode** during hackathon verification. Circle Mint does not pay Ecuador retail bank accounts directly; last-mile payouts run through local Ecuador bank adapters.
  - OpenZeppelin Channels live sponsorship (`OZ_CHANNELS_URL`, `OZ_CHANNELS_API_KEY`) and live Arc Testnet CCTP burn (`ARC_CCTP_BURN_TX_HASH`) are wired via environment variables and fall back transparently to fail-closed Soroban RPC and Horizon Testnet SDEX USDC funding when external keys are absent.
- **Future roadmap:**
  - Attach original SCF grant export (`docs/scf/SCF-ALIGNMENT.md`), complete independent external security audit, onboard production Ecuadorian banking and Circle Mint KYB rails, expand to Phase 2 Spain-to-Ecuador (`EUR -> EURC -> USDC -> USD`) via StableFX, and adopt audited OZ `v0.9.0+` guardian social recovery.

# Pasillo Product and Corridor Architecture

Pasillo is a WhatsApp-native remittance service and stablecoin on/off-ramp for Ecuador built on Omnichannel Harness, Stellar Soroban smart accounts, Circle institutional settlement, and Ecuadorian banking adapters.

All customer-facing demos run strictly on Testnet and Sandbox networks until an independent external security audit and Ecuador compliance sign-off complete.

## 1. Initial corridor and customer experience

Initial target corridor: **United States to Ecuador** (`USD -> USDC -> USD`). Because Ecuador uses the US dollar as legal tender, the corridor avoids retail FX conversion spreads and settles 1:1 on USDC rails.

### Canonical customer conversation

Customer message in WhatsApp: `"Quiero enviar $200 a mi mamá en Quito."`

1. **Beneficiary resolution.** The runtime resolves the saved beneficiary (`Tu mamá`, `Produbanco`, `Quito, Ecuador`) or collects bank details on first send.
2. **Onboarding and compliance status.** `apps/ramp` checks Didit KYC approval (`POST /v1/kyc/didit/session`, HMAC-verified `POST /v1/kyc/didit/webhook` via `packages/didit`).
3. **Deterministic fiat quote.** `quoteEcuadorOfframp` in `packages/ramp-core` computes exact integer-cent fees (`Envías $200.00 USD`, `Comisión estimada $0.80 USD`, `Tu mamá recibe $199.20 USD`).
4. **Policy check and pre-tx simulation.** `evaluateWalletPolicy` verifies limits, nonces, and allowlists, then `packages/wallet-stellar` simulates `USDC_SAC.transfer` in Soroban recording mode.
5. **Non-framed passkey confirmation.** `apps/wallet-approval` mints a single-use, 5-minute `/approve/:intentId?token=...` link. The customer confirms with Face ID or Touch ID using WebAuthn (`userVerification: 'required'`). Visible customer copy passes `assertFiatCustomerCopy` with zero blockchain jargon.
6. **Live Stellar Testnet settlement.** The passkey-signed `preimage-v1` `SorobanAuthorizationEntry` executes `USDC_SAC.transfer(customer_C, pasillo_treasury_M, amount)` via the fail-closed relayer proxy.
7. **Local Ecuador payout tracking.** `apps/ramp` (`POST /v1/settle/offramp`) links the confirmed Stellar transaction hash to institutional Circle Mint redemption and local bank payout dispatch (`Produbanco` or `Banco Pichincha`, explicitly labeled Sandbox in demo mode).
8. **Pure-fiat Spanish receipt.** `buildSettlementReceiptCard` renders `Liquidación confirmada` with net USD amount, bank name, and payout reference.
9. **Reconciliation.** `ReconciliationRecord` (`packages/wallet-core/src/types.ts`) tracks the on-chain Stellar transaction hash and the off-chain fiat bank reference separately so partial failures never silently mark a payout complete.

## 2. Hybrid Stellar account architecture

Pasillo deliberately separates customer custody from institutional settlement:

```mermaid
flowchart LR
  User["Customer WhatsApp + Passkey"] --> Approval["apps/wallet-approval (WebAuthn)"]
  Approval --> Relayer["Fail-Closed Relayer Proxy (OZ Channels)"]
  Relayer --> CustomerC["Customer Smart Account (C... OZ v0.8.0)"]
  CustomerC -->|"USDC_SAC.transfer (CAP-67 muxed M...)"| TreasuryG["Pasillo Treasury Hub (G... + M...)"]
  TreasuryG -->|"Institutional B2B Redeem (G... + addressTag)"| CircleMint["Circle Mint (Institutional USD <-> USDC)"]
  CircleMint -->|"USD Treasury Liquidity"| Banks["Ecuador Bank Adapters (Produbanco / Banco Pichincha)"]
  Banks --> Recipient["Recipient Bank Account in Quito"]
```

### Why hybrid `C...` plus `G...`/`M...` is mandatory

Six protocol constraints verified directly from `stellar/stellar-protocol`, `stellar/js-stellar-sdk`, and Circle documentation make pure `C...` treasury settlement unworkable today:

1. **Circle Mint requires classic `G...` accounts with `addressTag` memos and USDC trustlines.** Soroban `C...` transactions cannot attach classic transaction memos.
2. **Circle Mint does not disburse directly to Ecuador retail bank accounts.** Circle Mint is strictly an institutional B2B USD-to-USDC mint and redeem rail requiring full business KYB. Last-mile retail Ecuador payouts execute through local bank adapters (`Produbanco`, `Banco Pichincha` lifted from `BuFi007/fx-pasillo`) or licensed regional payout partners.
3. **SEP-10 (`sep-0010.md` v3.4.1) and SEP-31 (`sep-0031.md` v3.1.0) support only `G...` and `M...` accounts.** SEP-45 (`sep-0045.md` v0.1.1) for contract accounts remains Draft, is absent from `@stellar/stellar-sdk` v17.5.0 `src/webauth`, and its Java reference implementation (`stellar/anchor-platform`) was deprecated in release `5.0.3` on 2026-12-21.
4. **Customers still get trustline-free, gasless passkey UX on `C...`.** Soroban `C...` smart accounts receive Circle USDC SAC without holding XLM reserves or creating classic trustlines, and route payouts to Pasillo's CAP-0067 muxed `M...` treasury address for deterministic per-remittance attribution.
5. **Cross-chain Arc to Stellar deposits use `CctpForwarder`.** Setting `mintRecipient` and `destinationCaller` to `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ` with 88-byte binary `hookData` delivers CCTP v2 USDC straight into the customer's `C...` smart account.
6. **StableFX is intentionally optional.** For the USD -> USDC -> USD Ecuador corridor, StableFX is unnecessary. `apps/fx` and `packages/stablefx-client` remain available for Phase 2 EUR-to-Ecuador (`ES-EC`) and multi-currency LATAM corridors.

## 3. Component ownership and sandbox disclosure

| Component | Workspace location | Origin and runtime status |
| --- | --- | --- |
| WhatsApp transport, HMAC verification, replay guard, fiat cards | `packages/whatsapp` | Adapted from `tcxcx/omnichannel-harness` with new `wamid` replay store and `assertFiatCustomerCopy` |
| Soroban OZ `v0.8.0` smart accounts, `preimage-v1`, fail-closed relayer | `packages/wallet-stellar` | Net-new hackathon work; verified live on Stellar Testnet |
| Browser WebAuthn passkey approval Worker | `apps/wallet-approval` | Net-new hackathon work; isolated non-framed Worker |
| Arc to Stellar CCTP v2 binary `hookData` and Iris v2 poller | `packages/wallet-evm` | Net-new hackathon work; Arc RPC and Iris Sandbox verified live, live Arc burn gated on `ARC_CCTP_BURN_TX_HASH` |
| Ecuador ramp quotes, Produbanco and Pichincha adapters, Circle Mint client | `packages/ramp-core`, `apps/ramp` | Lifted from `BuFi007/fx-pasillo` and extended with `XLM` Stellar rail; **Sandbox bank and Circle Mint responses in demo mode** |
| Didit v2 KYC webhook verification | `packages/didit` | Adapted from BUFI stack; **Sandbox KYC session in demo mode** |
| StableFX Arc Worker | `packages/stablefx-client`, `apps/fx` | Adapted from `BuFi007/fx-pasillo` / `pasillo-fx`; optional non-USD corridor |

## 4. Architectural decision records

- **ADR-PAS-01: Hybrid `C...` customer smart accounts + `G...`/`M...` treasury hub.** Balances non-custodial passkey UX with institutional Circle Mint and SEP-10/31 compatibility.
- **ADR-PAS-02: Skip Trustless Work escrow and Soroswap DEX for USD -> USDC -> USD MVP.** Direct 1:1 USD settlement eliminates 0.3% escrow fees, multi-step release latency, and AMM slippage; both stay available for future P2P escrow or multi-asset corridors.
- **ADR-PAS-03: Pure-fiat Spanish customer copy enforced in code.** `assertFiatCustomerCopy` blocks `USDC`, `XLM`, `Soroban`, `EVM`, `gas`, `CCTP`, and raw addresses on customer-facing WhatsApp cards and approval screens.
- **ADR-PAS-04: Explicit separation of Stellar settlement and Ecuador bank payout states.** `apps/ramp` records the on-chain Stellar transaction hash independently from bank payout settlement so retries remain idempotent.

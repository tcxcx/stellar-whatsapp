# Pasillo. Wise over WhatsApp, powered by Stellar and Arc

**Tagline.** Your money speaks every currency.

Pasillo is a single, focused product and single Stellar Hacks Full Orbit 2026 submission built on our existing Omnichannel Harness foundation. It gives every Stellar wallet holder a global multicurrency stablecoin account inside WhatsApp without ever asking them to understand or manage a second blockchain.

All customer-facing demos run strictly on Testnet and Sandbox networks until an independent external security audit and Ecuador compliance sign-off complete.

## 1. Core innovation: one identity, two user-controlled wallets

Every Pasillo customer receives one WhatsApp identity and one unified passkey authorization experience controlling two non-custodial smart accounts (`DualWalletIdentity` in `packages/wallet-core/src/types.ts`):

| Wallet | Network and contract | Role | Customer visibility |
| --- | --- | --- | --- |
| Primary Stellar wallet (`C...`) | Stellar Soroban (`OpenZeppelin/stellar-contracts@v0.8.0` via `smart-account-kit@0.11.1`) | Receive USDC, peer payments, remittances, Ecuador USD cash-out | Hidden behind unified USD balance (`Envías $200.00 USD`) |
| Secondary Arc EVM wallet (`0x...`) | Arc (`5042002` / `5042`, Circle MSCA ERC-6900 primary or Safe `v1.4.1` + `Safe4337Module v0.3.0`) | Hold native foreign-currency stablecoins (`EURC`, `MXNB`, `BRLA`, `GBPA`, `AUDF`, `JPYC`, `QCAD`, `KRW1`, `CHFAU`, `SEKAU`, `ZARU`, `PHPC`, `WARS`, `WBRL`, `WMXN`, `WCOP`, `WPEN`, `WCLP`) and execute FX | Hidden behind unified multicurrency balances (`EUR`, `MXN`, `BRL`, `GBP`, `JPY`, ...) |

**Zero synthetic tokens on Stellar.** Pasillo never mints wrapped or synthetic Stellar representations of Arc currencies. Native USDC moves natively between Stellar (CCTP Domain 27) and Arc (CCTP Domain 26) via Circle CCTP v2, while foreign-currency stablecoins live directly inside the customer's Arc smart account.

```mermaid
flowchart LR
  User["Customer in WhatsApp + Passkey"] --> Approval["apps/wallet-approval (Unified Passkey Auth)"]
  Approval --> StellarC["Primary Stellar Wallet (C... OZ v0.8.0)"]
  Approval --> ArcEvm["Secondary Arc Wallet (0x... MSCA / Safe)"]
  StellarC -->|"CCTP v2 deposit_for_burn (Domain 27 -> 26)"| Iris["Circle Iris v2 Attestation"]
  Iris -->|"receiveMessage (Native USDC)"| ArcEvm
  ArcEvm -->|"Provider-Agnostic FX (Arc DEX / StableFX / Simulated RFQ)"| Foreign["Foreign Stablecoins Held in Arc Wallet (EURC, MXNB, BRLA, JPYC, ...)"]
  Foreign -->|"Reverse FX -> USDC + CCTP v2 CctpForwarder (Domain 26 -> 27)"| StellarC
  StellarC -->|"USDC_SAC.transfer (CAP-67 muxed M...)"| Treasury["Pasillo Treasury Hub (G... / M...)"]
  Treasury -->|"Circle Mint (Institutional) + Produbanco / Banco Pichincha"| Ecuador["Ecuador USD Bank Withdrawal"]
```

## 2. Primary customer journeys

1. **Create dual wallet via WhatsApp + Passkey.** Registering one WebAuthn passkey provisions both the customer's Stellar OZ `v0.8.0` `C...` smart account and their Arc `0x...` EVM smart account under one `DualWalletIdentity`.
2. **Receive USDC on Stellar (trustline-free).** Because the customer's primary wallet is a Soroban `C...` smart account, Circle USDC SAC arrives with zero classic trustlines and zero XLM reserve friction.
3. **View unified multicurrency balances.** `summarizeUnifiedMulticurrencyPortfolio` aggregates Stellar USD and Arc foreign-currency balances into one clean fiat view without exposing chain names or contract addresses.
4. **Convert USD to any supported foreign currency (Stellar -> Arc -> FX).**
   - Resolve source balance and dynamically discovered destination asset (`GET /v1/fx/pairs`).
   - Quote bridge fees, FX execution costs, quote expiry, and `minReceiveAmount` (`POST /v1/fx/quote`).
   - Authorize with transaction-specific WebAuthn passkey confirmation (`apps/wallet-approval`).
   - Execute native Stellar-to-Arc CCTP v2 burn (`USDC_SAC.approve` + `TokenMessengerMinter.deposit_for_burn`), poll Circle Iris v2 (`GET /v2/messages/27`), mint native USDC on Arc, and execute the FX trade through the provider-agnostic engine (`arc-dex`, authorized `stablefx`, or explicitly labeled `simulated-rfq`).
   - Hold resulting foreign-currency stablecoins directly in the customer's Arc wallet and update the unified portfolio.
5. **Convert back to USD and return to Stellar (Arc -> Stellar).**
   - Swap foreign stablecoin back to native USDC on Arc, burn via `TokenMessengerV2.depositForBurnWithHook` targeting `CctpForwarder` with 88-byte binary `hookData` (`packages/wallet-evm/src/cctp.ts`), poll Circle Iris v2 (`GET /v2/messages/26`), and mint trustline-free into the customer's Stellar `C...` wallet.
6. **Withdraw USD in Ecuador.**
   - Customer writes `"Quiero enviar $200 a mi mamá en Quito."`
   - Passkey-signed `USDC_SAC.transfer(customer_C, pasillo_treasury_M, amount)` settles on Stellar Testnet.
   - `apps/ramp` links the Stellar tx hash to Didit KYC, institutional Circle Mint redemption, and local Ecuador bank adapters (`Produbanco` and `Banco Pichincha`, explicitly labeled Sandbox in demo mode) and emits the pure-fiat Spanish receipt `Liquidación confirmada`.

## 3. Cross-chain state machine, idempotency, and recovery

`CrossChainConversionOrchestrator` (`packages/stablefx-client/src/conversion-orchestrator.ts`, exposed at `/v1/fx/conversions`) guarantees safe execution across partial cross-chain failures:

- **Idempotency:** Every conversion requires an `idempotencyKey`; duplicate submissions return the persisted record without double-burning or double-swapping.
- **Quote expiration:** Expired quotes fail closed with `CONVERSION_QUOTE_EXPIRED`.
- **Slippage protection:** Execution rejects fills below `minReceiveAmount` (`CONVERSION_SLIPPAGE_EXCEEDED`) and moves the conversion to `failed_recoverable` rather than accepting silent slippage.
- **Partial-failure recovery:** If CCTP delivers native USDC to the customer's Arc wallet and FX execution later fails or expires, `recoverConversion` lets the customer either `retry_fx` with a fresh quote or `unwind_to_source` back to Stellar with zero stranded funds.

## 4. Real on-chain vs simulated boundaries

| Capability | Runtime status | Disclosure |
| --- | --- | --- |
| Dual Stellar (`C...`) + Arc (`0x...`) wallet provisioning | Live Stellar `CreateContractV2` Testnet + deterministic Arc smart-account derivation | Real deployed Stellar OZ `v0.8.0` contract on Testnet |
| WebAuthn passkey signing (`preimage-v1` + low-S) | Live on-chain verification by `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` | Verified live on Stellar Testnet |
| Stellar -> Arc CCTP v2 burn + Circle Iris v2 attestation | Live on-chain `USDC_SAC.approve` + `TokenMessengerMinter.deposit_for_burn` + live Iris Sandbox v2 attestation | Real Testnet burn and real Circle attestation |
| Arc `receiveMessage` + reverse Arc -> Stellar burn | Implemented and tested; live broadcast requires `ARC_TESTNET_PRIVATE_KEY` | Clearly labeled credential-gated when key is unset |
| Arc FX trade execution | Provider-agnostic (`arc-dex`, institutional `stablefx`, `simulated-rfq`) | Explicitly labeled `simulated_rfq` when live DEX / StableFX keys are absent |
| Ecuador fiat payout + Didit KYC + Circle Mint | Lifted from `BuFi007/fx-pasillo` and extended with `XLM` rail | Explicitly labeled Sandbox (`Produbanco` / `Banco Pichincha`) |

See [STABLEFX-ACCESS-AND-FX-ENGINE.md](./STABLEFX-ACCESS-AND-FX-ENGINE.md) for the recovered BUFI StableFX restrictions and institutional compliance analysis.

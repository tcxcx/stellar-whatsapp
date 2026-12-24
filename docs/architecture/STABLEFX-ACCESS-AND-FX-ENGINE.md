# StableFX Access Restrictions, CCTP Stellar-Arc Bridge, and Provider-Agnostic FX Engine

This document records primary-source research on Circle's Stellar-to-Arc CCTP v2 bridge, Circle StableFX institutional access constraints recovered from authorized BUFI repositories, and the resulting provider-agnostic FX architecture for Pasillo.

## 1. Official Stellar to Arc CCTP v2 architecture

Verified from `circlefin/stellar-cctp` (`45746f2c`, `contracts/token-messenger-minter-v2/src/contract.rs` and `deposit.rs`), `circlefin/evm-cctp-contracts` (`a92a2b4e`), and Circle developer documentation (`developers.circle.com/cctp/quickstarts/transfer-usdc-stellar-arc`, `developers.circle.com/cctp/references/stellar-contracts`):

| Direction | Source domain -> Destination domain | On-chain burn call | Circle Iris v2 attestation endpoint | Destination mint call |
| --- | --- | --- | --- | --- |
| Stellar -> Arc | Domain `27` -> Domain `26` | 1. `USDC_SAC.approve(customer_C, TokenMessengerMinter, amount7, expirationLedger)` 2. `TokenMessengerMinter.deposit_for_burn(customer_C, amount7, 26, bytes32(customer_arc_0x), USDC_SAC, 0x00..00, maxFee7, 1000)` | `GET /v2/messages/27?transactionHash=<stellarBurnTx>` | `MessageTransmitterV2.receiveMessage(message, attestation)` on Arc (`5042002` / `5042`) |
| Arc -> Stellar | Domain `26` -> Domain `27` | `TokenMessengerV2.depositForBurnWithHook(amount6, 27, bytes32(CctpForwarder), USDC_ERC20, bytes32(CctpForwarder), maxFee6, 1000, hookData88(customer_C))` | `GET /v2/messages/26?transactionHash=<arcBurnTx>` | `CctpForwarder.mint_and_forward(message, attestation)` on Stellar (`CA66Q2...4VSZ` testnet / `CBZL2I...DF5T` mainnet) |

### Key technical invariants

- **No wrapped USDC and no synthetic Stellar currencies.** Native USDC burns on Stellar and mints natively on Arc (ERC-20 `0x3600000000000000000000000000000000000000`, 6 decimals). Foreign currency stablecoins (`EURC`, `MXNB`, `BRLA`, `GBPA`, `AUDF`, `JPYC`, `QCAD`, `KRW1`, `CHFAU`, `SEKAU`, `ZARU`, `PHPC`, `WARS`, `WBRL`, `WMXN`, `WCOP`, `WPEN`, `WCLP`) live strictly in the customer's Arc EVM wallet.
- **Decimal precision boundary.** Stellar USDC uses 7 decimals; Arc ERC-20 USDC uses 6 decimals. `deposit_for_burn_impl` strips 7th-decimal dust before burning so dust remains safely in the customer's Stellar account. Inbound Stellar mints scale cleanly by `10x` with zero precision loss.
- **Arc dual-USDC hazard.** Arc uses `0x1800000000000000000000000000000000000000` (18 decimals) for native gas and `0x3600000000000000000000000000000000000000` (6 decimals) for ERC-20 USDC. All CCTP and FX token registries reject `0x1800...0000` fail-closed.
- **Forwarder invariant for Arc -> Stellar.** Both `mintRecipient` and `destinationCaller` must equal `CctpForwarder`, with an 88-byte big-endian binary `hookData` payload encoding the customer's Stellar `C...` strkey. Setting `mintRecipient` directly to a `G...` or `M...` address strands funds permanently.

## 2. Recovered BUFI StableFX history and institutional access restrictions

Inspection of authorized BUFI repositories (`BuFi007/pasillo-fx`, `BuFi007/fx-pasillo`, and `BuFi007/desk-v1`) established four verified operational and compliance facts:

1. **Institutional KYB and own-account scope.** Circle StableFX is a permissioned institutional platform for KYB-verified businesses and payment institutions, not retail individuals. In `BuFi007/desk-v1` (`apps/motora-fx/README.md`), BUFI's production access runs strictly through its institutional Platform EOA DCW (`0xa958affd4da2fe107a423068aa84168df995f22c` on Arc Mainnet `5042`, `0xeb9ff09cf38f5e57f34a78c325d461361c956365` on Arc Testnet `5042002`) under `LIVE_API_KEY:` / `TEST_API_KEY:`, with explicit runtime separation preventing customer wallets from sharing the Platform DCW (`PLATFORM_DCW_CUSTODY_IS_PAYER_KEY`).
2. **Maker entity rejection (`3014`).** `BuFi007/pasillo-fx/DECISIONS.md` (`D-004`, 2026-10-19) confirms Circle Sandbox rejected maker queries on BUFI's entity with error `3014 Maker entity does not have an associated institution configured`. BUFI's StableFX entity is taker-only until a dedicated maker institution is onboarded through Circle and Talos.
3. **Bonded-mode signature rejection (`HTTP 400`).** `BuFi007/fx-pasillo/docs/plans/2026-05-28-stablefx-rewrite-removed.md` proved empirically that mutating Circle's Permit2 witness (`permitted.amount`) to force atomic funding causes `POST /v1/exchange/stablefx/trades` to fail with HTTP `400` signature recovery mismatch. Safe integrations default-deny bonded quotes (`STABLEFX_BONDED_REJECTED`) instead of mutating typed data, and unwind inbound transit funds on any definitive `4xx` rejection (`STABLEFX_REJECTED_TRANSIT_UNWOUND`).
4. **Smart-account ERC-1271 verification unconfirmed.** In `BuFi007/desk-v1/packages/services/src/stablefx/validation.ts`, `STABLEFX_TREASURY_PROTOCOL_EVIDENCE` remains empty (`[]`). External end-to-end acceptance, funding, and settlement proof for ERC-1271 contract wallets signing Permit2 witnesses directly on Circle's `FxEscrow` (`0xd68256f4D69C6BbEcB873D8588AE0Dc6B8E22E10` testnet / `0xe2E5F173576B513d994073CCbDaCBE027d43DFe6` mainnet) has not yet been established.

### Permitted execution model for customer-owned Arc wallets

**Non-custodial wallet architecture does not bypass Circle StableFX institutional access restrictions.** A retail customer's self-custodial Arc smart account cannot directly invoke Circle's permissioned StableFX API under another institution's own-account KYB agreement.

To remain both compliant and operational regardless of StableFX institutional eligibility, Pasillo decouples FX execution from StableFX through a **provider-agnostic FX engine** (`packages/stablefx-client`):

| Venue ID | Target wallet and compliance boundary | Execution characteristics |
| --- | --- | --- |
| `arc-dex` | Customer-owned non-custodial Arc smart accounts (`0x...`) | Permissionless on-chain DEX execution on Arc (Uniswap, 0x, or Arc AMM router) with deterministic `minReceiveAmount` slippage guards; independent of StableFX KYB |
| `stablefx` | Authorized institutional taker / principal liquidity flow only | Preferred institutional RFQ when authorized credentials and own-account compliance apply; default-deny bonded mode and `STABLEFX_REJECTED_TRANSIT_UNWOUND` fail-before-strand protection |
| `simulated-rfq` | Testnet / Sandbox demos when live DEX pools or StableFX keys are absent | Explicitly tagged `executionMode: 'simulated_rfq'` and `simulated: true` across API responses, WhatsApp receipts, and Operations Studio UI |

## 3. Dynamic Arc asset and currency-pair registry

Pasillo never hardcodes unsupported pairs. `packages/stablefx-client/src/registry.ts` and `GET /v1/fx/pairs` dynamically expose verified deployed assets per Arc chain and support runtime overlay discovery:

- **Arc Testnet (`5042002`, 15 deployed assets):** `USDC`, `EURC`, `EURAU`, `GBPA`, `AUDD`, `AUDF`, `CHFAU`, `QCAD`, `MXNB`, `SEKAU`, `JPYC`, `BRLA`, `KRW1`, `ZARU`, `PHPC`.
- **Arc Mainnet (`5042`, 10 deployed assets):** `USDC`, `EURC`, `KRW1`, `WARS`, `WBRL`, `WMXN`, `WCOP`, `WPEN`, `WCLP`, `CIRBTC`.

Every quote checks that both legs exist on the target chain, rejects `0x1800000000000000000000000000000000000000`, calculates bridge fees, FX execution fees, and `minReceiveAmount` from `maxSlippageBps`, and binds execution to quote expiration and idempotency keys.

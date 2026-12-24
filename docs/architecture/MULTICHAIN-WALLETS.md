# Multichain Conversational Wallet Architecture (Stellar + Arc + Avalanche)

Pasillo delivers a **Felix Pago-style pure-fiat WhatsApp experience** (`USD`, `EUR` -> Ecuador bank deposit in Produbanco or Banco Pichincha) while running a non-custodial multichain smart-wallet and USDC CCTP v2 settlement fabric underneath.

## 1. End-to-End Architecture

```mermaid
flowchart TB
  USER["WhatsApp Customer (Fiat UX only: USD, EUR, Quito bank payout)"]
  META["Meta WhatsApp Cloud API (HMAC-SHA256 + wamid replay guard)"]
  API["apps/api (Hono v5 Worker: webhooks, onboarding, Didit KYC, chat)"]
  MCP["apps/mcp (4-tool Code Mode MCP + @stellar-whatsapp/wallet-mcp)"]
  APPROVE["apps/wallet-approval (Isolated non-framed WebAuthn passkey Worker)"]
  POLICY["@stellar-whatsapp/wallet-policy (LLM-independent policy + session bounds)"]

  subgraph Wallets["Chain-Agnostic Wallet Gateway (@stellar-whatsapp/wallet-core)"]
    STELLAR["@stellar-whatsapp/wallet-stellar (OZ v0.8.0 C... Smart Account + OZ Channels)"]
    EVM["@stellar-whatsapp/wallet-evm (Circle MSCA / Safe + CCTP v2 Domain 26 <-> 27 <-> 1)"]
  end

  subgraph Settlement["Pasillo Settlement Workers (Cloudflare Service Bindings)"]
    FX["apps/fx (Circle StableFX Arc 5042002 / 5042: EURC <-> USDC)"]
    RAMP["apps/ramp (Circle Mint XLM/USD + Produbanco / Banco Pichincha + Didit KYC)"]
  end

  USER <--> META
  META <--> API
  API <--> MCP
  MCP --> POLICY
  MCP --> STELLAR
  MCP --> EVM
  API -->|"Single-use /approve/:intentId link"| APPROVE
  APPROVE -->|"P-256 WebAuthn UP+UV verified"| POLICY
  APPROVE --> STELLAR
  APPROVE --> EVM
  STELLAR -->|"CCTP v2 Domain 27 <-> Domain 26"| EVM
  STELLAR -->|"SAC USDC -> Treasury G... hub"| RAMP
  RAMP <-->|"Service Binding FX"| FX
```

## 2. Customer Fiat Abstraction Invariant

End users never see `USDC`, `EURC`, `XLM`, `Soroban`, `EVM`, `gas`, `wei`, `CCTP`, or `C...`/`0x...` addresses in WhatsApp messages:

- `@stellar-whatsapp/whatsapp` (`remittance-card.ts`) enforces `assertFiatCustomerCopy`, failing fast in tests and runtime if customer WhatsApp copy leaks blockchain jargon or raw addresses.
- `@stellar-whatsapp/wallet-core` (`summarizeBalancesAsFiat`) aggregates Stellar 7-decimal USDC + Arc/Avalanche 6-decimal USDC into one `USD` balance and aggregates EURC into one `EUR` balance using integer minor units (`bigint` / cents).
- Gas is invisible on both rails: Stellar uses **OpenZeppelin Relayer Channels** (zero XLM held by user); Arc uses **native USDC gas** via a verifying paymaster / Circle Gas Station; Avalanche uses a **verifying or ERC-20 USDC paymaster**.

## 3. Pinned Stellar Contract & Compatibility Matrix (Verified 2026-12-24)

- **Smart Account Engine:** `OpenZeppelin/stellar-contracts@v0.8.0` (`stellar-accounts = 0.8.0`, audited Oct 2026) + `stellar/smart-account-kit@0.11.1`.
  - Pinned Account WASM (`preimage-v1`, includes `GHSA-jpg9-m7w4-c7wc` fix): `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`
  - Testnet WebAuthn Verifier: `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` (WASM `e63a030d0f1a1481e36059a4837c433083b33e704c1f9625b7314795b6d72b76`)
  - Testnet Spending Limit Policy (`v0.8.0`): `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5`
  - Mainnet WebAuthn Verifier: `CB7HENHJ7NF34I5FFXQK7D5I3WWQRGB5O5XO77D3NXMT7LM7LOKRQ5YR`
  - Mainnet Spending Limit Policy (`v0.8.0`): `CDB2CVES2QMAL73US4EEAM43B4V3MBEP4K6I2UM7XZ25O4GGQE5CY3UG`
- **USDC SAC vs Classic Compatibility:**
  - Mainnet USDC SAC: `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` (classic issuer `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`).
  - Testnet USDC SAC: `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (classic issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`).
  - `C...` smart accounts hold SAC USDC with **zero trustlines and zero XLM base reserves**.
  - **Anchor & Circle Mint compatibility reality:** Classic `Operation.payment` cannot target `C...`. SEP-10 supports `G...`/`M...` only; SEP-45 (`v0.1.1` Draft) plus SEP-24/SEP-6 support `C...` (with `memo_type = id` aligned to CAP-0067 muxed transfers), while SEP-31 and Circle Mint classic rails remain `G...`-only. Pasillo therefore routes Circle Mint and legacy anchor rails through its classic `G...`/`M...` Treasury Settlement Hub and moves customer funds atomically via `USDC_SAC.transfer`.

## 4. Pinned EVM + USDC CCTP v2 Matrix (Verified Live 2026-12-24)

Live JSON-RPC checks (`eth_getCode`, `eth_call`, Pimlico `eth_supportedEntryPoints`), Circle Iris v2 fee queries, and Stellar Expert contract probes confirmed every address below.

### EVM Smart Accounts (Arc & Avalanche)

| Contract | Address | Arc Testnet (`5042002`) | Arc Mainnet (`5042`) | Avalanche (`43114`) | Fuji (`43113`) |
| --- | --- | --- | --- | --- | --- |
| RIP-7212 / EIP-7951 P-256 Precompile | `0x0000000000000000000000000000000000000100` | LIVE | LIVE | LIVE | LIVE |
| ERC-4337 EntryPoint v0.7 | `0x0000000071727De22E5E9d8BAf0edAc6f37da032` | DEPLOYED | DEPLOYED | DEPLOYED | DEPLOYED |
| Circle MSCA Factory (BUFI primary) | `0x0000000DF7E6c9Dc387cAFc5eCBfa6c3a6179AdD` | DEPLOYED | DEPLOYED | DEPLOYED | DEPLOYED |
| Circle `WeightedWebauthnMultisigPlugin` | `0x0000000C984AFf541D6cE86Bb697e68ec57873C8` | DEPLOYED | DEPLOYED | DEPLOYED | DEPLOYED |
| Circle `ColdStorageAddressBookPlugin` | `0x0000000d81083B16EA76dfab46B0315B0eDBF3d0` | DEPLOYED | DEPLOYED | DEPLOYED | DEPLOYED |
| `BufiSessionKeyPlugin` (post-fix) | `0xBd607dBAC82CF1351C352FB65fC29dE9D0095339` | DEPLOYED | NO CODE | NO CODE | DEPLOYED |
| Safe v1.4.1 `SafeL2` (fallback option) | `0x29fcB43b46531BcA003ddC8FCB67FFE91900C762` | DEPLOYED | DEPLOYED | DEPLOYED | DEPLOYED |
| `Safe4337Module v0.3.0` (EP v0.7) | `0x75cf11467937ce3F2f357CE24ffc3DBF8fD5c226` | DEPLOYED | DEPLOYED | DEPLOYED | DEPLOYED |
| `SafeWebAuthnSharedSigner v0.2.1` (archived) | `0x94a4F6affBd8975951142c3999aEAB7ecee555c2` | DEPLOYED | DEPLOYED | DEPLOYED | DEPLOYED |
| `DaimoP256Verifier` | `0xc2b78104907F722DABAc4C69f826a522B2754De4` | DEPLOYED | DEPLOYED | DEPLOYED | DEPLOYED |
| Pimlico Bundler (`public.pimlico.io/v2/{id}/rpc`) | v0.6 / v0.7 / v0.8 / v0.9 | LIVE | LIVE | LIVE | LIVE |

### USDC CCTP v2 Domains & Contracts (Arc <-> Stellar <-> Avalanche)

Live Circle Iris v2 queries (`https://iris-api[-sandbox].circle.com/v2/burn/USDC/fees/26/27`, `/27/26`, `/1/27`) returned active zero-minimum-fee routes on both Testnet and Mainnet.

| Network | CCTP v2 Domain | Native USDC | `TokenMessengerV2` / Soroban `TokenMessengerMinter` | `MessageTransmitterV2` / Soroban `MessageTransmitter` | Stellar `CctpForwarder` |
| --- | :---: | --- | --- | --- | --- |
| Arc Testnet (`5042002`) | `26` | `0x3600000000000000000000000000000000000000` | `0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA` | `0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275` | N/A |
| Arc Mainnet (`5042`) | `26` | `0x3600000000000000000000000000000000000000` | `0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d` | `0x81D40F21F12A8F0E3252Bccb954D722d4c464B64` | N/A |
| Avalanche Fuji (`43113`) | `1` | `0x5425890298aed601595a70ab815c96711a31bc65` | `0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA` | `0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275` | N/A |
| Avalanche (`43114`) | `1` | `0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E` | `0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d` | `0x81D40F21F12A8F0E3252Bccb954D722d4c464B64` | N/A |
| Stellar Testnet | `27` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` | `CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP` | `CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY` | `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ` |
| Stellar Mainnet | `27` | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` | `CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL` | `CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV` | `CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T` |

**Mandatory CCTP v2 Stellar Invariants:**
1. Set BOTH `mintRecipient` AND `destinationCaller` to `CctpForwarder`, encoding the final Stellar `C...` (or `G...`/`M...`) strkey in `hookData`.
2. Scale 6-decimal EVM/Arc USDC <-> 7-decimal Stellar USDC losslessly (`scaleStablecoinDecimals`, `bigint` arithmetic only).
3. Use `nativeCurrency.decimals = 18` for Arc viem gas estimation while treating ERC-20 `0x3600...0000` balances as 6 decimals.
4. For non-USDC assets (for example `EURC` -> `USDC`), run StableFX on Arc (`apps/fx`, chain `5042002` / `5042`) before CCTP v2 burn-and-mint to Stellar or Circle Mint USD redemption for Ecuador banks.

## 5. Package Map in `tcxcx/stellar-whatsapp`

- `packages/wallet-core`: chain-agnostic `WalletAdapter` interface, `CanonicalTransferIntent` hashing, WebAuthn P-256 verification (`UP` + `UV` + `origin` + `rpIdHash` + `signCount`), lossless 6 <-> 7 decimal scaling, pure-fiat balance aggregation, `assertNoRawPrivateKeys`.
- `packages/wallet-policy`: LLM-independent policy engine enforcing phone-only denial, arbitrary-call denial, treasury lane separation, single/daily limits, nonce replay blocking, and scoped session keys.
- `packages/wallet-stellar`: OpenZeppelin `v0.8.0` smart account adapter, pinned WASM/verifier/policy registry, admin-rule survival guard, Soroban RPC/Horizon simulation & status tracking.
- `packages/wallet-evm`: Arc (`5042002`/`5042`) and Avalanche (`43113`/`43114`) adapter supporting Circle MSCA (BUFI primary) and Safe v1.4.1/v1.5.0 + `Safe4337Module v0.3.0` (refusing `Safe7579` + WebAuthn), plus USDC CCTP v2 Domain `26 <-> 27 <-> 1` planner and Iris v2 attestation client.
- `packages/wallet-mcp`: fixed-schema financial MCP tools (`wallet.get_fiat_balance`, `wallet.quote_remittance`, `wallet.prepare_remittance`, `wallet.get_transfer_status`) wired into `apps/mcp`'s 4-tool Code Mode contract.
- `apps/wallet-approval`: isolated non-framed Cloudflare Worker serving short-lived single-use passkey approval ceremonies and recovery flows.
- `packages/didit`, `packages/ramp-core`, `packages/stablefx-client`, `apps/fx`, `apps/ramp`: lifted Pasillo Ecuador settlement, StableFX Arc FX engine, and Didit KYC modules.

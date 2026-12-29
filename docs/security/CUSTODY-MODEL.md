# Pasillo Custody Model and Lane Isolation

Pasillo separates **customer self-custody** from **platform settlement treasury** and **gas-sponsorship relayers**. No messaging adapter, LLM runtime, or backend API holds unilateral signing authority over customer funds.

## 1. Three Strictly Isolated Lanes

| Lane | Account Type | Signers | What It Holds | What It Can Never Do |
| --- | --- | --- | --- | --- |
| **Lane 1: Customer Self-Custody** (`customer_self_custody`) | Per-user Soroban Smart Account (`C...`, OZ `stellar-accounts@0.8.0` WASM `c514d35e...`) and optional per-user Arc/Avalanche Circle MSCA (`WeightedWebauthnMultisigPlugin` `0x0000000C98...`) | Customer's hardware WebAuthn passkey (`secp256r1` / P-256 with `UP` + `UV`) + customer-chosen backup passkey or recovery guardian | Customer USDC / EURC balances presented purely as fiat (`USD`, `EUR`) in WhatsApp | Server, LLM, WhatsApp adapter, or relayer cannot forge a transfer, change signers, or export a private key (no raw private key exists on the server) |
| **Lane 2: Scoped Customer Session Keys** (`scoped_session_key`, optional opt-in) | On-chain scoped `ContextRule` (`CallContract(USDC_SAC)` + OZ `v0.8.0` `spending_limit` policy on Stellar; `BufiSessionKeyPlugin` `0xBd60...5339` on Arc/Fuji) | Time-limited, revocable delegated session key bounded on-chain by per-tx cap, period cap, expiry ledger/timestamp, and beneficiary/asset allowlist | Zero independent custody; exercises bounded allowance on Lane 1 only | Cannot exceed caps, cannot call arbitrary contracts, cannot touch unlisted beneficiaries, cannot change signers, initiate recovery, or delegate permissions (`DENY_STRONG_AUTH_REQUIRED`). Revoked via `remove_context_rule`, never `remove_policy` |
| **Lane 3: Pasillo Treasury & Relayer Infrastructure** (`treasury_settlement`) | Classic Stellar `G...` (+ `M...` muxed IDs) settlement hub with USDC trustline; Circle MSCA EOA multisig treasury on Arc/Avalanche; OpenZeppelin Relayer Channels accounts; Circle Mint institutional wallet; Produbanco/Pichincha local USD liquidity float | Treasury multisig EOA quorum and isolated relayer channel keys | Operational gas float (XLM / Arc USDC / AVAX) and transient settlement liquidity between Circle Mint, StableFX, and Ecuador partner banks | Never holds owner weight on customer wallets; customer transfer intents are blocked from executing on `treasury_settlement` (`DENY_TREASURY_LANE_MIXING`) |

**Keys for rebalancing.** The treasury that Pasillo moves between networks is one Stellar account and one EVM account. `apps/api` holds both keys as the Worker secrets `TREASURY_STELLAR_SECRET` and `TREASURY_EVM_PRIVATE_KEY`. The Worker signs with them only after the owner's passkey approves the exact route, amount and costs, and it refuses an account that also belongs to a customer. Anyone who can read those secrets can spend from these two accounts without a passkey, so keep only working funds there.

## 2. Why Customer Private Keys Never Exist on Servers or On-Chain

1. **WebAuthn passkeys live inside device secure hardware** (Apple Secure Enclave, Android StrongBox/TEE, FIDO2 security keys). The private key never leaves the authenticator. Only the P-256 public key (`x, y` / SPKI) and `credentialId` are stored on-chain and in `apps/wallet-approval`.
2. **Never store raw private keys in databases, logs, prompts, or chat messages.** Enforced structurally by `assertNoRawPrivateKeys` in `@stellar-whatsapp/wallet-core` and PII/secret scrubbing in `@stellar-whatsapp/intelligence`.
3. **Never store encrypted customer private keys on-chain.** Our audit of `thatraghavarora/CryptoX` proved that storing server-encrypted private keys in public contract state makes key rotation impossible and turns any future encryption-key leak into irreversible loss of all user funds.

## 3. Dual-Rail Settlement Flow Without Compromising Custody

Because Circle Mint institutional payouts and legacy SEP-10/SEP-31 anchors require classic Stellar `G...` accounts plus deposit memos rather than Soroban `C...` smart accounts, Pasillo preserves non-custodial customer wallets while keeping fiat settlement reliable:

1. **Receive / On-Ramp (USD or Arc USDC -> Customer Wallet).**
   - From Arc/Avalanche/Base/Ethereum USDC via **CCTP v2 (Domain 26/1/6/0 -> Stellar Domain 27)**: `TokenMessengerV2.depositForBurn` targets Stellar `CctpForwarder` (`mintRecipient` AND `destinationCaller` set to `CctpForwarder`, `hookData` carrying the customer's `C...` address), minting directly into the customer's non-custodial `C...` smart account with 6-to-7 decimal scaling.
   - From Circle Mint or classic `G...` anchors: liquidity arrives at Pasillo's classic `G...` treasury hub, which atomically executes `USDC_SAC.transfer(treasury_G, customer_C, amount)` so the customer holds trustline-free USDC directly in their `C...` smart account.
2. **Send to Ecuador Bank (Customer Wallet -> Produbanco / Banco Pichincha USD).**
   - Customer asks in WhatsApp: `"Quiero enviar $200 a mi mamá en Quito 🇪🇨"`.
   - `wallet.prepare_remittance` quotes USD/EUR -> Ecuador USD, checks Didit KYC eligibility, runs `@stellar-whatsapp/wallet-policy`, simulates the Soroban `USDC_SAC.transfer(customer_C, pasillo_treasury_M, amount)` transaction, and sends a single-use passkey link.
   - Customer approves with Face ID / Touch ID on `apps/wallet-approval`. Only then does the signed auth entry submit through OpenZeppelin Relayer Channels (zero XLM needed by customer).
   - Once finality confirms on Stellar, `apps/ramp` executes StableFX (if EURC -> USDC on Arc `5042002`/`5042`), reconciles Circle Mint redemption, instructs Produbanco or Banco Pichincha to release USD, and delivers a pure-fiat WhatsApp receipt (`Liquidación confirmada`).

## 4. Regulatory and Pre-Production Gate

Holding transient settlement float in Lane 3 (Circle Mint + Ecuador bank liquidity) and operating fiat-to-stablecoin corridors requires licensed local banking/MSB/EMI partnerships, Didit KYC/AML screening, sanctions enforcement, and independent security sign-off before accepting real production customer funds. Hackathon and testnet deployments operate exclusively on Stellar Testnet, Arc Testnet (`5042002`), Avalanche Fuji (`43113`), Didit sandbox, and explicit mock flags (`CIRCLE_MINT_MOCK`, `BANK_MOCK`).

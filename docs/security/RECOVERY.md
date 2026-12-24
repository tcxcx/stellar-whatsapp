# Pasillo Account Recovery and Phone-Number Reassignment

WhatsApp phone numbers are recycled by mobile carriers and hijacked via SIM swaps. Pasillo decouples wallet ownership from the WhatsApp phone number so losing a phone or changing numbers never loses funds, and hijacking a phone number can never steal a wallet.

## 1. Recovery Principles

1. **Phone number is an identity alias, never a recovery key.** Controlling a recycled or SIM-swapped WhatsApp number grants zero authority to rotate passkeys, bypass recovery timelocks, or move funds.
2. **Independent recovery credentials.** During onboarding after first deposit, every customer enrolls at least one independent recovery credential that does not depend on their primary phone or SIM:
   - **Option A (Recommended, synced + hardware backup):** A secondary passkey on a second device or FIDO2 hardware security key registered as a backup signer on the smart account's `Default` rule (Stellar OZ `v0.8.0` / EVM Circle MSCA `WeightedWebauthnMultisigPlugin`).
   - **Option B (Trusted guardian):** A designated family guardian (passkey or delegated `G...` / EOA address) enrolled in a threshold backup rule (`2-of-2` guardian + email/Didit re-verification, or `2-of-3` guardians).
3. **Timelock + active-owner cancellation.** Every recovery initiation imposes a minimum 24-hour (`86,400 s`) timelock on testnet and 48–72 hours on mainnet. The existing primary passkey receives immediate out-of-band alerts (WhatsApp + email) and can cancel an unauthorized recovery at any time before execution.

## 2. Stellar Recovery Strategy (Audited `v0.8.0` Today vs `v0.9.0` Roadmap)

- **Audited `OpenZeppelin/stellar-contracts@v0.8.0` (Active Pasillo Implementation).**
  - OpenZeppelin's `social_recovery` policy exists only in `v0.9.0-rc.1` and `main`, which are **unaudited** as of 2026-12-24.
  - On audited `v0.8.0`, Pasillo provisions each customer account with a `Default` rule holding the customer's primary WebAuthn passkey and supports enrolling a backup passkey or guardian signer (`simple_threshold` or `weighted_threshold` policy, both audited in `v0.8.0`).
  - **Fresh-device passkey rediscovery.** When a user signs in on a new device with a synced primary passkey (iCloud Keychain / Google Password Manager), `smart-account-kit@0.11.1`'s `connectWithCredentials` verifies the immutable `CreateContractV2` birth transaction on RPC/Horizon, checks the live WASM hash against pinned `c514d35e...04b9e1`, confirms the live signer on-chain, and requires a fresh WebAuthn assertion.
  - **Admin-rule survival invariant.** Because OZ `v0.8.0` does not block deleting the last admin rule on-chain, `assertAdminRuleSurvival` in `@stellar-whatsapp/wallet-stellar` always adds and verifies the new passkey **before** removing the compromised or lost passkey, and blocks any transaction leaving fewer than 1 active `Default` admin rule and signer.
- **Post-Audit Upgrade Path (`v0.9.0`).** Once OpenZeppelin publishes a formal audit report covering `v0.9.0`'s `social_recovery.rs` and `recipient_guard.rs`, Pasillo can upgrade the smart-account WASM hash (opt-in passkey-authorized upgrade) to enforce on-chain guardian delay and epoch-based cancellation directly in Soroban.

## 3. EVM Recovery Strategy (Arc & Avalanche)

- **Circle MSCA (`WeightedWebauthnMultisigPlugin` `0x0000000C98...`).** Enroll primary passkey (weight 100) plus backup passkey or guardian quorum (combined weight >= 100) on the customer MSCA. Signer rotation uses `owner-change-calls.ts` (reused from BUFI `@bu/circle/smart-wallet`) after timelock and Didit identity re-check.
- **Note on Safe `SocialRecoveryModule v0.1.0`.** Live RPC checks on 2026-12-24 confirmed `0x4Aa5...4897` is NOT deployed on Avalanche (`43114`) or Fuji (`43113`), and Safe's own `docs/v0.1.0/audit.md` notes it omits Candide PR #28's fix for a Certora medium-severity finding. Do not rely on `SocialRecoveryModule v0.1.0` for Avalanche recovery.

## 4. Secure Phone-Number Reassignment Ceremony

When a customer changes WhatsApp numbers or a carrier recycles an old number:

1. **Freeze old WhatsApp channel binding immediately.** Any active scoped session keys linked to the old `wa_id` are revoked on-chain via `remove_context_rule` (Stellar) or `BufiSessionKeyPlugin` revocation (Arc/Fuji).
2. **Require cryptographic proof of wallet ownership.** The customer must authenticate on `apps/wallet-approval` using their existing WebAuthn passkey (or completed timelocked guardian recovery) AND pass a Didit identity liveness match before binding the new `wa_id`.
3. **Never auto-merge by phone suffix.** Unlike `stellapp` (which merged accounts by trailing 7 digits), `channel_identities` keys strictly on full E.164 WhatsApp ID + verified `userId`, and old `wa_id` bindings are marked `revoked_at` and audited in `audit_events`.
4. **No plaintext seed export over WhatsApp.** Recovery never exports raw private keys or recovery phrases into WhatsApp chat, LLM tool results, or server logs.

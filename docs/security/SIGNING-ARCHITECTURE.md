# Signing Architecture

This specification defines the cryptographic signing, authorization, and relayer architecture across customer smart accounts, delegated session rules, and institutional treasury accounts in Omnichannel Harness and Pasillo.

## 1. Three authorization modes

The runtime enforces three explicit authorization modes defined in `packages/wallet-core/src/types.ts` and `packages/wallet-policy/src/index.ts`.

| Mode | Identifier | Default | Allowed operations | Required proof |
| --- | --- | --- | --- | --- |
| Read-only financial intelligence | `read_only` | No | Fiat balance summaries, remittance quotes, settlement status checks, memory recall, Stellar Raven documentation lookups | Authenticated workspace or customer session; write tools are stripped and `execute` is hidden on `?read_only=true` MCP surfaces |
| Explicit user-approved transactions | `explicit_user_approval` | **Yes** | Remittance payouts, peer transfers, signer changes, session delegation, recovery initiation | Short-lived, single-use, non-framed WebAuthn P-256 passkey assertion (`UP=1`, `UV=1`) bound to canonical intent hash or Soroban `preimage-v1` digest |
| Narrowly scoped delegated transactions | `scoped_delegated` | No | Pre-authorized transfers below `requirePasskeyAboveCents` to allowlisted beneficiaries, assets, and chains | On-chain enforced session rule (`ContextRule` + `SpendingLimit` policy on Soroban, or `BufiSessionKeyPlugin` on ERC-6900 MSCA) verified alongside deterministic policy checks |

Phone numbers never act as signing credentials. `evaluateWalletPolicy` rejects `whatsapp_phone_only` fail-closed with `DENY_PHONE_ONLY_AUTH`.

## 2. Canonical intent binding

Every financial transfer builds a `CanonicalTransferIntent` (`packages/wallet-core/src/types.ts`) and computes a deterministic SHA-256 `intentHash` (`computeIntentHash` in `packages/wallet-core/src/intent.ts`). The canonical hash commits to twelve fields in fixed key order:

1. `intentId`
2. `customerId`
3. `lane` (`customer_self_custody` or `treasury_settlement`)
4. `actionKind` (`raw_contract_call` is permanently blocked)
5. `family` (`stellar` or `evm`)
6. `network`
7. `walletAddress`
8. `asset` (`USDC` or `EURC`) and `assetDecimals` (`7` on Stellar SAC, `6` on EVM)
9. `recipientAddress` and optional `recipientMemo`
10. `beneficiaryId`
11. `amountMinor`, `feeMinor`, `displayCurrency`, `displayAmountCents`, `displayFeeCents`
12. `nonce` and `expiresAt`

Staging an approval requires a matching passing `TransactionSimulationResult`. Any mutation to amount, recipient, fee, nonce, or expiry after simulation fails `verifyIntentIntegrity` and blocks submission.

## 3. Stellar Soroban signing flow (`OpenZeppelin/stellar-contracts@v0.8.0`)

Customer Stellar smart accounts run audited OpenZeppelin `stellar-accounts@0.8.0` WASM `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` deployed via `CreateContractV2` (`packages/wallet-stellar/src/soroban-xdr.ts`).

```mermaid
sequenceDiagram
  participant WA as "WhatsApp Cloud API"
  participant Agent as "Omnichannel Harness Agent"
  participant App as "apps/wallet-approval (non-framed)"
  participant Browser as "Customer Device Passkey"
  participant Relayer as "Fail-Closed Relayer Proxy"
  participant Soroban as "Soroban OZ v0.8.0 + WebAuthnVerifier"

  WA->>Agent: "Quiero enviar $200 a mi mama en Quito."
  Agent->>Agent: "Quote + evaluateWalletPolicy + simulateTransaction (recording mode)"
  Agent->>App: "POST /v1/approvals/intents (prepared XDR + simulation)"
  App-->>WA: "Pure-fiat Spanish card + single-use /approve/:intentId?token=..."
  Browser->>App: "GET /v1/approvals/:intentId/prepare"
  App-->>Browser: "webAuthnChallenge = base64url(preimage-v1 authDigest)"
  Browser->>Browser: "navigator.credentials.get (UV=required)"
  Browser->>App: "POST /v1/approvals/:intentId/authorize (DER P-256 assertion)"
  App->>App: "Verify UP+UV+origin+rpIdHash+signCount + normalize low-S"
  App->>Relayer: "Submit funcXdr + signed SorobanAuthorizationEntry"
  Relayer->>Relayer: "Check WASM/USDC allowlist, block remove_policy & CAP-84 W..., fee <= 1_000_000 stroops"
  Relayer->>Soroban: "InvokeHostFunction (USDC_SAC.transfer)"
  Soroban->>Soroban: "__check_auth -> WebAuthnVerifier.verify(authDigest, WebAuthnSigData)"
  Soroban-->>Relayer: "SUCCESS + ledger"
```

### Exact cryptographic details

- **Account creation (`CreateContractV2`).** Constructor arguments pass `[Signer::External(webAuthnVerifier, pubkey65 || credentialIdBytes)]` and an optional policy map. Salt is `sha256(credentialIdBytes)`. `assertApprovedAccountWasmHash` rejects any WASM other than `v0.8.0` (`GHSA-jpg9-m7w4-c7wc` mitigation).
- **Pre-approval simulation.** `simulateTransaction` runs in Soroban recording auth mode (`auth: []`) against a fresh dummy source account to verify balance, recipient validity, and resource fee before presenting the approval card.
- **`preimage-v1` digest.** `computePreimageV1AuthDigest` computes `signature_payload = sha256(HashIdPreimage::SorobanAuthorization)` and `authDigest = sha256(AuthDigestPreimage { account, context_rule_ids, signature_payload }.toXdr())` using `smart-account-kit@0.11.1`. Binding `account` and `context_rule_ids` prevents cross-account and rule-substitution replay.
- **Browser WebAuthn verification and low-S normalization.** `packages/wallet-core/src/intent.ts` verifies both browser ASN.1 DER and raw 64-byte P-256 signatures against `origin`, `rpIdHash`, `UP` (`0x01`), `UV` (`0x04`), monotonic `signCount`, and `challenge === base64url(authDigest)`. `packages/wallet-stellar/src/soroban-xdr.ts` converts signatures to 64-byte low-S `(r || s)` with `s <= N / 2`, encodes `WebAuthnSigData` (`authenticator_data`, `client_data`, `signature`), and sorts `AuthPayload.signers` keys in Soroban host `ScVal` order required by `metered_map`.
- **No silent challenge fallback.** When a Soroban `preimage-v1` envelope is present, `submitTransaction` accepts only the `authDigestBase64Url` challenge and rejects `intentHash`-signed assertions with HTTP `401`.
- **Fail-closed relayer boundary.** `validateRelayerHostFunction` in `packages/wallet-stellar/src/relayer-proxy.ts` inspects every decoded XDR `HostFunction` before any network call:
  - Permits `CreateContractV2` only with the pinned OZ `v0.8.0` WASM hash.
  - Permits `InvokeContract` only on the pinned Circle USDC SAC (`transfer`), the customer's own smart account (`add_context_rule`, `remove_context_rule`), or explicitly opted-in Circle CCTP contracts (`CctpForwarder.mint_and_forward`, `MessageTransmitter.receive_message`).
  - Permanently blocks `remove_policy` (scoped session revocation must call `remove_context_rule` with `assertAdminRuleSurvival`), CAP-84 muxed contract (`W...`) addresses, shared default deployer `GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N` as fee payer, and resource fees above `MAX_RESOURCE_FEE_STROOPS = 1_000_000`.
  - Uses Worker-safe HTTP transport for OpenZeppelin Relayer Channels (`@openzeppelin/relayer-plugin-channels@^0.21.1` types only) to keep AGPL-3.0 server code isolated behind an HTTP boundary and avoid Node-only `@actions/exec` inside Cloudflare Workers.

### Verified live Testnet execution

Verified on Stellar Testnet on 2026-12-24 via `bun scripts/verify-stellar-testnet-slice.ts`:

- Deployed smart account: `CAAVNYUCLL2FWEO4QT74ZCM34ILJIUZQJVJHPPSTP6SPTYPAUWJCWENP` (tx `eaa412d2179ceefb0e534d601f7261039c5d6654a0617b772103d8c3ca9dbefc`, ledger `6424134`).
- On-chain WebAuthn P-256 verified `USDC_SAC.transfer` to CAP-0067 muxed treasury `MA7DBH2GZMSN6CREOS4SSFSQUSHFZK4UXESZO6AYHKWPS3EJGFTZKAAAAAAAAART2RAAU`: tx `793fd852dce330b136368337485d3954e9b6203b0e29e733599cb150361837b3`, ledger `6424137`, status `SUCCESS`.

## 4. EVM signing flow (Arc and Avalanche adapter)

`packages/wallet-evm` targets Arc (`5042002` / `5042`) and Avalanche (`43113` / `43114`) as an extensible secondary adapter:

- **Primary engine:** Circle Modular Smart Contract Account (`UpgradableMSCA`, ERC-6900, EntryPoint v0.7 `0x0000000071727De22E5E9d8BAf0edAc6f37da032`) with `WeightedWebauthnMultisigPlugin` (`0x0000000C984AFf541D6cE86Bb697e68ec57873C8`) and BUFI's post-fix `BufiSessionKeyPlugin` (`0xBd607dBAC82CF1351C352FB65fC29dE9D0095339`). Superseded session key plugin addresses are blocked fail-closed in `assertSafeEvmConfiguration`.
- **Fallback engine:** Safe `v1.4.1` with `Safe4337Module v0.3.0` (`0x75cf11467937ce3F2f357CE24ffc3DBF8fD5c226`) and `SafeWebAuthnSharedSigner v0.2.1` (`0x94a4F6affBd8975951142c3999aEAB7ecee555c2`), with explicit `customContracts` overrides because `@safe-global/safe-modules-deployments` omits Arc and Avalanche. Combining `Safe7579` with WebAuthn is blocked fail-closed (`SECURITY_BLOCK`).
- **CCTP v2 Domain 26 to Domain 27 bridge:** `buildCctpV2StellarBridgePlan` and `buildArcDepositForBurnWithHookArgs` enforce `mintRecipient === destinationCaller === CctpForwarder`, encode Circle's 88-byte binary `hookData` carrying the customer's `C...` smart account address, verify StrKey CRC16-XMODEM checksums, and poll Circle Iris v2 attestations via `pollIrisCctpV2Attestation`.

## 5. Isolation of approval surface and treasury lane

- `apps/wallet-approval` sets `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store` on all routes.
- Customer smart accounts (`customer_self_custody`) never share keys, nonces, or approval lanes with institutional treasury accounts (`treasury_settlement`).
- Institutional Stellar settlement (`G...` and `M...` accounts interacting with Circle Mint or SEP anchors) remains behind backend treasury controls and never receives customer passkey signing requests.

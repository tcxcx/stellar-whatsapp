# Pasillo release checks

The checked-in Worker targets Stellar testnet and Arc testnet. Its production
runtime flag turns on strict checks. It does not select mainnet. Do not send
customer funds to this environment. Keep staging and production databases,
signers, event senders and secrets separate.

## 1. Inspect before changing anything

Run these commands from the project root. The remote check uses Cloudflare
read access. It does not upload a secret, apply a migration or deploy a Worker.

```sh
bun run wallet:readiness --testnet
bun run wallet:readiness --remote --testnet
bun run wallet:readiness --remote
bun run sync:secrets --dry-run
bun run wallet:verify-assets
```

Without `--testnet` the target is mainnet. Add `--json` for structured results.
The [checker](../../scripts/pasillo-readiness.ts) compares the local release
configuration with secret names and schema evidence. It cannot inspect remote
secret values, establish provider permissions or prove that a push subscription
is active. A listed missing capability blocks a full release. Keep it unavailable
in a partial rollout. Do not populate fake values to clear the report.

## 2. Configure the environment

Use the [API manifest](../../apps/api/wrangler.jsonc) for nonsecret bindings
and the [secret inventory](../../scripts/sync-cloudflare-secrets.ts) for
credentials. Keep secrets out of client builds and screenshots. Use independent
high-entropy keys for each role. Record the integration owner and key rotation
procedure in the deployment's secret manager.

| Area | What to verify |
| --- | --- |
| Network | Pair `stellar-testnet`, `5042002` and `sandbox` or `stellar-mainnet`, `5042` and `production`. Set the corresponding RPC, Horizon, relay and Iris endpoints. Confirm explicit `WALLET_LIMITS` in USD cents. |
| Passkeys | Set the exact HTTPS origin in `PASILLO_WALLET_ORIGIN`, `APPROVAL_PUBLIC_URL` and `APPROVAL_ORIGIN`. Use its hostname as `APPROVAL_RP_ID`. Confirm existing credentials will work before changing origins. |
| Identity | Configure `AUTH_SESSION_SECRET`, `APPROVAL_CONTINUATION_SECRET` and the service HMAC. Desk and API must share the correct `HARNESS_HMAC_SECRET`. Point Desk at the same API and `/mcp`. |
| Messaging | Verify `PASILLO_WHATSAPP_NUMBER` is the approved public number ending in 5499. The phone number ID is a separate Meta identifier. Supply the access token, app secret and verify token. Verify webhook GET and signed POST. |
| AI and memory | Match the selected model to its provider key. Verify the memory binding, API key, signing key and memory encryption key. Check a real authorized conversation and scoped memory access. |
| Data and assets | Bind `DB`, `ASSETS`, `IMAGES`, `WALLET_EVENTS`, `CLAIM_RETURNS`, `CCTP_TRANSFERS`, `MERCHANT_CALLBACKS` and `MERCHANT_REPORTS`. Keep the Durable Object migration tags. Use a separate store per environment. |
| Transactions | Configure the Stellar sponsor or Channels relayer. Configure `ARC_SUBMITTER_URL`, `ARC_SUBMITTER_TOKEN` and the Arc sponsor for supported routes. Require sender, nonce and account checks at the submitter. |
| Payment links | Provision a dedicated `STELLAR_CLAIM_ESCROW_SECRET`. Match the optional address to its public key. Check trustlines, asset reserves and fees. Test a return as well as a redemption. |
| Chain delivery | Configure the two distinct Turbo secrets plus `TRANSACTION_RECEIPT_SECRET`. Match `STELLAR_RECEIPT_ACCOUNTS` to the public addresses of escrow, sponsor and any dedicated relay accounts. Render the [network-specific pipeline](../../infra/stellar/setup.md). Exercise both paths, including a failed payment, deployment, deletion and replacement. Confirm [signed relayer delivery](../architecture/PASILLO-EVENTS.md#stellar-transaction-evidence) for any dynamic account pool. |
| Verification | Supply the Didit API key, workflow ID and webhook secret. Require the correct signed callback for the same customer and session. |

## 3. Establish partner capabilities

**WhatsApp.** Confirm that the intended market, account and use cases are
permitted under [Meta's policy](https://business.whatsapp.com/policy).
Obtain the [required opt-in](https://developers.facebook.com/documentation/business-messaging/whatsapp/getting-opt-in/)
and approved templates before activating messages. A connected number is
insufficient evidence of permission for financial use cases. Keep signing in
the wallet. Do not infer consent from an open chat.

| Template setting | Positional body values |
| --- | --- |
| `WHATSAPP_RECEIPT_TEMPLATE` | Recipient display name, formatted amount with currency, reference code |
| `WHATSAPP_ACTIVITY_TEMPLATE` | UTC date and time of the account activity |
| `WHATSAPP_MERCHANT_REPORT_TEMPLATE` | First UTC date, last UTC date, gross sales, refunds, net sales |
| `WHATSAPP_FX_ALERT_TEMPLATE` | Currency pair, observed rate, target rate |

For reports and alerts set the corresponding `WHATSAPP_MERCHANT_REPORT_LANGUAGE`
and `WHATSAPP_FX_ALERT_LANGUAGE` to their approved Meta locale. Verify receipt
translations in each enabled language. Confirm the owner can turn off receipts
and that a signed status received before the send response is retained.

**WhatsApp Flows.** Generate the eight localized Flow JSON files with
`bun --no-env-file run whatsapp:flows <output-directory>`. Validate version
7.3 in the intended Meta account. Configure `WHATSAPP_FLOW_WALLET_SEND_ID`
and `WHATSAPP_FLOW_FX_ID` with a Flow ID or a JSON object mapping `es`, `en`,
`pt` and `ar` to separately registered IDs. Use `WHATSAPP_FLOW_MODE=draft`
for testing and `published` only after Meta approval. Retire the old bank
form. Never reuse its ID for a wallet payment.

Send accepts a phone number, amount and currency. The conversion Flow
receives `data.destinations` from the current USD quote pairs. Each option
carries a currency and an asset ID. A Flow response prepares a draft.
Recheck the recipient, funds, current quote and limits before authorization.
Verify expiry, replay and cancellation without sending a second payment.

**FX.** Follow the [provider boundaries](../architecture/STABLEFX-ACCESS-AND-FX-ENGINE.md).
Agree on the signed transaction, attestation and transfer push contracts before
enabling `CCTP_LIVE`. For alerts, `FX_RATES_PAIRS` lists directed uppercase
pairs separated by commas. An alert observation contains `baseCurrency`,
`quoteCurrency`, `rateMicros` and `observedAt`. Use a positive integer rate in
millionths and an ISO timestamp with offset. Configure a dedicated
`FX_RATES_WEBHOOK_SECRET`. An alert feed cannot be used to settle a trade.

**Cash.** Set `RAMP_CALLBACK_ORIGIN` to the root HTTPS origin of the wallet.
Confirm MoneyGram supports the contract account and network before setting
`MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED=true`. Discovery defaults to
`extmgxanchor.moneygram.com` on testnet and `mgxanchor.moneygram.com` on
mainnet. Set `MONEYGRAM_ANCHOR_DOMAIN` only for a supported provider alias.
Pin `MONEYGRAM_WEBHOOK_PUBLIC_KEY` separately. Register
`POST /v1/webhooks/moneygram` with the provider and verify its signature over
`timestamp.hostname.rawBody` against the actual callback hostname.
Test callbacks both before and after the matching transfer, including a reversal.

Select the sign-in method approved for this wallet.

* For direct [SEP-45](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0045.md)
  sign-in, register the wallet domain with the anchor. Set
  `MONEYGRAM_WEB_AUTH_CONTRACT_ID` to the verified network contract and
  `MONEYGRAM_CLIENT_DOMAIN_SECRET` to a distinct Stellar signing seed. Check
  `/.well-known/stellar.toml` on that host for the matching network and public
  key. The wallet, approval and callback origins must match. A partial
  configuration disables the flow. Chat opens the private sign-in page.
  The login proof never authorizes the withdrawal.
* For partner authorization, leave both direct settings absent. Set
  `RAMP_AUTH_URL` and `RAMP_AUTH_TOKEN`. The service must accept a bearer
  authenticated POST with `network`, `account`, `anchorDomain`, `kind`,
  `assetCode` and `amount`. Return the same network, contract account and
  domain with `authToken` and an ISO `expiresAt`. Other anchors need that
  service plus `SEP24_WEBHOOK_KEYS`, a JSON map of approved domains to
  distinct signing public keys.

List only contracted USD destinations in `MONEYGRAM_CASH_COUNTRIES` and deposit
origins in `MONEYGRAM_DEPOSIT_COUNTRIES`. The current country catalog allows
`EC` and `SV`. Set a provider-approved `RAMP_ESTIMATE_TTL_SECONDS`.
Verify both sets of limits against the provider. If fees are missing, the
customer reviews them in the private provider flow. For withdrawals, verify
that the provider accepts the exact contract or multiplexed destination.
A separate classic memo cannot be attached to a contract transfer. Stop on
`memo_unsupported` and request a supported destination from the anchor.
The wallet displays a pickup reference only to its signed-in owner.

**Savings.** Leave `STELLAR_SAVINGS_VAULTS` empty until the vault, network
and underlying USDC have been verified. The mainnet choices are
`blend-usdc-mainnet` and `defindex-soroswap-usdc-mainnet`. Never substitute
a test token for the wallet's USDC. Test both deposit and withdrawal.

**Operator treasury.** One workspace can hold a treasury that moves its own
USDC between networks. Set `TREASURY_WORKSPACE_ID` to that workspace. The owner
can use the treasury from WhatsApp only if it is the workspace of their own
Pasillo wallet. After the owner has created that wallet, look the workspace up
by their number, in digits with the country code:

```bash
bunx wrangler d1 execute stellar-whatsapp-db --remote --config apps/api/wrangler.jsonc \
  --command "SELECT workspace_id FROM customer_wallets WHERE whatsapp_user_id IN ('15551234567', '+15551234567')"
```

Set `TREASURY_STELLAR_SECRET` to the secret key of its Stellar account and
`TREASURY_EVM_PRIVATE_KEY` to the private key of its account on Arc and the
other networks. Create both accounts for the treasury alone, because an account
that also belongs to a customer wallet is refused. Keep the `CCTP_TRANSFERS`
Durable Object binding from the checked-in configuration. Money that comes back
to Stellar also needs the Stellar sponsor or a Channels relayer. While a setting
is missing, a rebalance answers HTTP 503 before anyone is asked to approve it.

Prepare the accounts and the policy:

1. Give the Stellar account a USDC trustline, USDC and a few lumens for network
   costs. Give the Arc account USDC, which also pays the network there. When
   Circle gives up on a delivery, the treasury delivers the money itself. So a
   rebalance is offered only while the receiving account can pay for that. It
   must hold 0.10 USDC on Arc, 0.01 AVAX on Avalanche, 0.002 ETH on Ethereum, or
   0.0002 ETH on Base or Arbitrum.
2. Save a spending policy with `PUT /v1/treasury/policy`, or ask for it on
   WhatsApp, and approve it with the owner's passkey. A new policy allows no
   network and no amount, so name the networks and the limits.
3. Read `GET /v1/treasury/policy`. `railReadiness` says what can send and what
   is still missing.

On WhatsApp the owner can ask what each network holds, what the policy still
allows and what a move would cost. They can also ask for a rebalance, for other
limits or for a freeze. A rebalance or a looser limit answers with an approval
link and waits for the passkey. A freeze or a tighter limit applies at once.
Every other customer is refused. The owner is refused too when the message was
forwarded, or is a photo, a file or a contact card, because somebody else may
have written what it says.

Then move a small amount in each direction before you raise the limits.
`POST /v1/treasury/transfers` or the `wallet.stage_treasury` tool prices the
rebalance and returns a one-time approval link. The owner has 10 minutes to
approve the exact route, amount and costs. After that the
[transfer runs by itself](../../apps/api/src/cctp-transfers.ts): it burns the
USDC, waits for Circle's attestation and reads the arrival from the network.
`GET /v1/treasury/transfers/:id` shows where it stands. A late transfer shows
that it is being checked and is never sent a second time. A transfer that
provably never left gives its budget back.

[Axelar](../../apps/api/src/axelar.ts) needs no further setting. It carries
dollars one way, from Stellar to Ethereum's test network, and what arrives is
Axelar's own version of the dollar instead of Circle's. Pasillo does not bring
it back, because that trip must be paid for in Ethereum's own coin. A policy
refuses it until the owner allows the rail `axelar`, the network
`ethereum-sepolia` and the asset `ITS_TOKEN`. Axelar's token service on Stellar
does not serve Arc.

LayerZero is not available on the test networks. It carries USDT0, and no test
version of USDT0 exists.

## 4. Check schema and release artifacts

1. Review the remote migration inventory, duplicate checks and indexes. Preserve
   a restorable database checkpoint. Apply the pending numbered files in
   [migration order](../../packages/db/migrations) only after rollout approval.
   Files are ordered by name. Do not infer a missing migration from a gap in
   numbering. The API checks schema compatibility without applying DDL.
2. Plan reissuance of external MCP credentials from before the `0028` grant
   ledger. Confirm older tokens are rejected. Check `0031` on installations
   where referral uniqueness was absent. Inspect any conflict before proceeding.
   Never delete records to satisfy a constraint. Confirm that `0036`
   created `stellar_receipt_bindings` and its lookup indexes for outer and
   inner transaction hashes and relay jobs.
3. Build and verify the same revision for memory, API and Desk. Keep any
   private URLs, passkey proofs and personal information out of the evidence.

```sh
bun run verify:all
bun --no-env-file test apps/api/src/mcp
bun run cf:build:web
bunx wrangler deploy --dry-run --config apps/web/wrangler.jsonc
```

4. With explicit rollout approval, use the intended Cloudflare account for
   migrations, secret changes and release. Verify the nonsecret public config,
   asset manifest, HTTPS origin, trusted passkey domain and live subscriptions
   against the target. Keep [recovery](../security/RECOVERY.md) disabled.
5. On a controlled test account verify signed login, logout, rejected proof,
   approval, delayed finality, link claim and return, charge, refund, rate
   alert, cash settlement, provider denial and a removed event. Check the
   same result in wallet, WhatsApp and the scoped MCP view. Replay an event.
   Expect no second payment or notice. Use a separate approved test plan for
   real messages, transfers or any mainnet operation.

## When something fails

Pause new actions on the affected route. Preserve webhook delivery and event
IDs. Review pending submissions and failed delivery attempts before redelivery.
Use the [event contracts](../architecture/PASILLO-EVENTS.md) and the original
provider record to reconcile. Do not resubmit money because an API response,
screen update or WhatsApp receipt was missing. Rolling back code cannot reverse
a blockchain transaction.

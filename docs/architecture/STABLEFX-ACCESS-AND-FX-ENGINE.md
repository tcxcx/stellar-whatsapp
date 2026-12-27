# Currency conversion

A wallet swap starts with USDC in the customer's Stellar account. The
destination is a supported token in the same customer's Arc account. Other
holdings may have prices even when there is no executable route. Never
present a price lookup as an offer to sell that holding.

## Sources of truth

- The [registry](../../apps/api/src/fx/stablefx/registry.ts) pins the network,
  token address, token code, denomination and precision. USDC is the hub.
  Use `GET /v1/fx/pairs` to inspect the registry. A listed token does not
  establish liquidity or permission to trade.
- If `ARC_FX_PAIRS_URL` is set, Pasillo requests the selected chain ID from
  that HTTPS feed. Only matching, enabled pairs on the returned list are
  usable. Missing pairs stay disabled. A failed discovery does not restore
  the full list. The feed cannot change a pinned contract.
- `bun run wallet:verify-assets` reads token symbols and decimals against
  chain state. Check contract provenance against the [Arc directory](https://portal.arc.io/discover/assets)
  and [Ripio's contracts](https://docs.ripio.com/wfiat/contracts) when adding
  a token. Regenerate the [chain filters](../../infra/stellar/setup.md) after
  changing the registry.
- A spendable [wallet pair](../../apps/api/src/wallet/swap.ts) also needs both
  deployed accounts, the registered passkey, a working signing route, the
  destination submitter and a quoting provider. Spending limits consult the
  exact asset being priced. Prices for one issuer cannot substitute for another.

## Provider boundaries

| Route | Caller | Required configuration |
| --- | --- | --- |
| Horizon path | Read-only Stellar pricing | The selected Stellar network, its Horizon endpoint and enabled Stellar reads. A path lookup cannot settle a wallet conversion. |
| `lifi` | Customer wallet with a real source address | LI.FI enabled for the target chain and a usable route. Submission goes through the approved Arc submitter. |
| `arc-dex` | Customer wallet | An HTTPS DEX integration that accepts the [quote and execution contract](../../apps/api/src/fx/stablefx/providers.ts). |
| `stablefx` | Authorized institutional principal | Explicit KYB and principal-flow flags, approved address, a D1 quote record and a signed broker integration. |

The signed broker uses `MOTORA_FX` or `STABLEFX_BASE_URL` and
`STABLEFX_HMAC_SECRET`. It implements the [adapter protocol](../../apps/api/src/fx/stablefx/client.ts).
The public [Circle quote API](https://developers.circle.com/api-reference/stablefx/all/create-quote)
has a different request contract. An API key alone does not configure this
route. Leave `STABLEFX_ALLOW_PRINCIPAL_FLOW` off for consumer wallets.
An operator may enable it with `STABLEFX_INSTITUTIONAL_KYB_APPROVED` and
`STABLEFX_PRINCIPAL_ADDRESS` only for the approved account. Execution must
match a reserved, unexpired quote and its authorized recipient.

## Customer approval and finality

1. Request a quote with the destination asset and exact source amount. The
   quote binds the account addresses, chain, provider, fees, minimum amount,
   allowed slippage and expiry. Store it against the owner and reserve it once.
2. Display the selected issuer, minimum receipt and fees. The passkey ceremony
   checks the current account, quote, nonce, limits and funding. Verify the
   separate approval and burn instructions. A changed or expired offer needs
   a new review.
3. On source confirmation, persist a conversion tied to the approval and burn
   hash. Read Iris once for the event. If the attestation is pending, wait for
   an authenticated `attestation_ready` event from the integration. The API
   does not operate an Iris watcher.
4. Verify the attestation against both networks, token, amount, nonce and
   accounts. Persist the mint reservation before submitting. Confirm the
   destination amount, recheck the protected terms, and submit the trade once.
   A submitted hash alone cannot advance the trade to settled.
5. Reconcile the observed debit and credit with the actual swap. Publish the
   received amount. Reverse the receipt if a required inclusion is removed.
   A credit and a debit from the same conversion are internal movements for
   spending and savings reports.

See the [state machine](../../apps/api/src/fx/stablefx/conversion-orchestrator.ts)
and [signed event endpoints](PASILLO-EVENTS.md). Setting `CCTP_LIVE=false`
blocks new approvals and pauses execution. Keep the webhook receivers online.
After the integration recovers, use an authorized advance for the affected
conversion. If terms no longer hold, inspect where the funds remain before
authorizing another action. Never repeat an uncertain submission or promise
an automatic reverse bridge.

```sh
bun --no-env-file test apps/api/src/fx apps/api/src/wallet/swap.test.ts apps/api/src/e2e-pasillo.integration.test.ts
```

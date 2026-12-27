# Pasillo on Stellar testnet

## Run a read-only check

From the repository root, run the [verifier](../../scripts/verify-stellar-testnet-slice.ts)
with Bun and public testnet RPC access. It needs no account, signer or provider credentials.
It does not submit transactions, deploy code, write remote D1 data or send messages.

```sh
bun --no-env-file scripts/verify-stellar-testnet-slice.ts
```

This command reads one [event page](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getEvents)
of up to 100 USDC transfers in the previous 1,000 ledgers. It selects a payment with a
positive cent value. Any eligible testnet account can appear in this sample. To check an
existing Pasillo transfer instead, supply its transaction hash.

```sh
bun --no-env-file scripts/verify-stellar-testnet-slice.ts --tx 793fd852dce330b136368337485d3954e9b6203b0e29e733599cb150361837b3
```

The example comes from the historical run below. RPC history expires and testnet can
reset. A missing receipt, missing live contract, unsuccessful transaction, incompatible
ledger or failed local assertion exits nonzero. The command never waits for confirmation
or substitutes another transaction for a requested hash. The [local tests](../../scripts/verify-stellar-testnet-slice.test.ts)
run offline with `bun --no-env-file test scripts/verify-stellar-testnet-slice.test.ts`.

## Interpret the result

**`liveTestnet` records public ledger observations.** The verifier checks the network
passphrase and reads [ledger entries](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries)
for the [configured contracts](../../packages/wallet-stellar/src/constants.ts).
It hashes the account bytecode, checks the verifier and spending policy instance hashes
and derives the USDC, EURC and XLM contract IDs. The three CCTP instances must exist.
Their observed WASM hashes have `hashPinned: false` because the configuration pins their
addresses only.

The verifier recomputes the transaction hash and checks the successful
[transaction result](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction)
against the [ledger](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgers)
at its recorded application order. It compares ledger sequence, close time, header hash,
result set hash, transaction result and ordered contract events. The selected USDC event records its
operation and event indexes. `amountMinor` uses seven decimal places.

**`localReplay` shows how the current Worker handles that event.** The verifier runs Hono
in process with an isolated SQLite store using the D1 schema. It links the sender only in
that store and sets the local clock to the transaction time. The store closes after each run.

1. Reject the wrong source credential, then accept the same event twice at
   `POST /v1/webhooks/stellar-events`. Require one active outflow for that exact inclusion.
2. Read `GET /v1/wallet/insights` and `wallet.get_spending_and_savings` via `execute_read`
   at `/mcp`. Both views must show the same spending in cents. Fetch the MCP App resource
   `ui://pasillo/wallet-insights` and check its wallet card.
3. Deliver a local deletion for the same ledger hash and event index at
   `POST /v1/webhooks/goldsky`. Replay the original event. Both views must remain at zero
   with no active entry. The deletion tests reordering locally. It does not report a real reorg.

For the deployed system, follow the [event contract](../architecture/PASILLO-EVENTS.md)
and [release checks](PASILLO-RELEASE.md). Run `bun run wallet:readiness --testnet` for
configuration and `bun run verify:all` before a pull request or release. Public RPC reads
and local replay cannot establish webhook delivery, live passkey approval, KYC, bridging,
cash payout or WhatsApp delivery. Customer trials stay on testnet and sandbox networks
pending independent security review and Ecuador compliance sign-off.

## Historical Autarky Node 2 record

The original run recorded the following transactions on December 24, 2026 UTC.
A public testnet RPC read on December 26 returned `SUCCESS` and a matching envelope
hash for each. Descriptions reflect the original run. The current verifier opens no
passkey ceremony and initiates no transfers.

| Ledger  | Original purpose                                                                                                               | Transaction hash                                                   |
| ------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| 6423800 | Intent reference                                                                                                               | `6a63f885aca8ea6c263a496536060604f8518c404d2b43ace649d7c1d54dc291` |
| 6424133 | Treasury USDC trustline                                                                                                        | `a57d6441d8c144e7a24f74dd6fd67a038d29b3479a1d7fc5cecf13f2cfa954f8` |
| 6424134 | Smart account deployment                                                                                                       | `eaa412d2179ceefb0e534d601f7261039c5d6654a0617b772103d8c3ca9dbefc` |
| 6424136 | Funding with 5 USDC                                                                                                            | `2e8e6e4c7846b908b25e70cac6532a694e083eeab2fd4a7cf405f772c32f4518` |
| 6424137 | [2 USDC transfer](https://stellar.expert/explorer/testnet/tx/793fd852dce330b136368337485d3954e9b6203b0e29e733599cb150361837b3) | `793fd852dce330b136368337485d3954e9b6203b0e29e733599cb150361837b3` |

The first record referenced intent `377a37d20d414830b2a29665860e8025a7213d7f8f232d3a7519d4023aee47da`.
The original run recorded one context rule on account
`CAAVNYUCLL2FWEO4QT74ZCM34ILJIUZQJVJHPPSTP6SPTYPAUWJCWENP`.
It attributed the final transfer to WebAuthn and recorded a balance change from 5 to 3 USDC
after sending to `MA7DBH2GZMSN6CREOS4SSFSQUSHFZK4UXESZO6AYHKWPS3EJGFTZKAAAAAAAAART2RAAU`.

The archived Arc chain ID (5042002) and Circle Iris sandbox fee quote did not establish
a burn or mint. The old verifier constructed its own Didit approval and receipt card.
The former Ecuador `paid` entry has no provider evidence here. Do not count it as a payout.

### Original contract snapshot

| Artifact                                   | Testnet identifier                                                 | Observation at ledger 6424131                                      |
| ------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| OpenZeppelin `stellar-accounts@0.8.0` WASM | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` | `48,273` bytes                                                     |
| WebAuthn Verifier                          | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F`         | `e63a030d0f1a1481e36059a4837c433083b33e704c1f9625b7314795b6d72b76` |
| Spending Limit Policy (`v0.8.0`)           | `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5`         | `9bc17db0a804d6c82231a268c43bac1413650ea92cac0022e0d0a3b66ddc8189` |
| Circle USDC SAC                            | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`         | Stellar Asset Contract                                             |
| Circle `CctpForwarder`                     | `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ`         | `caa4d100b5d102c07db3ff08d4c53f1f89562e8bbbf45e8bab593b1d99c1dec5` |
| Circle `MessageTransmitter`                | `CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY`         | `8927f7389410044b35b1d3d0d7d42ea4ed0677dea18cb1bd89be4a980566c614` |

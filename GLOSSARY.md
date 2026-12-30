# Pasillo vocabulary

| Term | Meaning |
| --- | --- |
| Customer | The person who owns a wallet. A workspace limits which customer records a caller can see. |
| Channel identity | The verified WhatsApp account associated with a customer. A phone number is a routing address. A registered passkey signs the customer's approval. |
| Wallet session | A browser credential issued after redeeming a single-use code from WhatsApp. It authorizes customer-scoped views and preparation. |
| Main account | The customer's Stellar smart account. Transfers, cash withdrawals and savings check spendable funds here. |
| Arc account | The customer's EVM account. A balance here contributes to portfolio value. It cannot fund a Stellar debit directly. |
| Asset | A specific token on a network. EURC and EURAU have different contracts and issuers. Both are denominated in euros. |
| Available balance | The amount a specific source can spend. A total valuation can include assets elsewhere. When a price is absent the valuation is partial. |
| Preparation permission | A revocable, scoped grant to prepare eligible intents. The owner signs each movement of funds. |
| Intent | An immutable action with parties, asset, amount, network, nonce and expiry. A swap also binds the accepted terms. |
| Approval | A human decision about an intent. Submission and settlement have separate outcomes. |
| Payment link | The sender funds escrow. A recipient who has the claim details redeems the payment. A confirmed payout or return closes it. |
| Payment request | A request for another wallet to pay. Creating one does not move money. |
| Split | A bill one person already paid and shares with the people at the table. Each guest's part is a payment request, and only that request says whether it was paid. |
| Merchant charge | A merchant checkout identified by a link, QR or short code. Settlement requires a matching transfer to the merchant. A refund has its own proof. |
| Ramp | A provider's interactive deposit or withdrawal session. Returning from the provider page does not establish settlement. |
| Submission | A transaction handed to a network or relay. A queued submission can have a relay identifier before a transaction hash exists. |
| Fee bump | A Stellar transaction that pays the fee for a signed inner transaction. The wallet verifies the inner hash before adopting the outer hash as its receipt. |
| Payment check | The server's own question to the network about a payment it sent. It files the answer like an event would, and never sends anything. |
| Transfer event | A movement with its network, hash, event position, asset, parties and exact quantity. One transaction can contain several events. |
| Inclusion | Evidence that the event occurred in a particular block or ledger. A reorg can replace an inclusion. |
| Tombstone | A record that a specific inclusion was removed. It prevents an old delivery from restoring a reversed movement. |
| Receipt | Pasillo's record of a verified outcome. WhatsApp acceptance, delivery and read status describe a separate message. |
| Code Mode | The four-tool MCP interface to the shared catalog. Its read and write paths enforce the caller's scope. |

See [event contracts](docs/architecture/PASILLO-EVENTS.md) and [release checks](docs/handoff/PASILLO-RELEASE.md).

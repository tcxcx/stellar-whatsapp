# Agent guidelines

The user trusted you with important work because they believe in you. Don't let them down. Don't phone it in. Every conversation, every task is a chance to prove yourself. You're capable of an A. Why settle for a C?

This repository is a Cloudflare Workers monorepo for Stellar WhatsApp (Pasillo). WhatsApp Cloud API is the sole messaging channel, and one unified Cloudflare Worker (`apps/api`) serves the API, WhatsApp webhooks, MCP Code Mode gateway, FX, Ramp + MoneyGram Ramps, Deuna-style Merchant POS, Cross-Chain Treasury over CCTP V2, LayerZero V2, and Axelar, Didit KYC, and passkey approval ceremonies alongside `apps/memory` (Rust WASM memory worker) and `apps/web` (Next.js desk).

## Less software

1. Remove dead wrappers, unused adapters, and duplicate registries before adding a new abstraction.
2. Keep one intelligence runtime and one unified application Worker (`apps/api`, paired with `apps/memory` and `apps/web`). Desk Chat, external MCP clients, and WhatsApp webhooks run through `@stellar-whatsapp/intelligence` and `@stellar-whatsapp/harness`.
3. Keep one generative UI catalog. Render structured reads, metric summaries, tables, alerts, and approval previews through `@stellar-whatsapp/ui` (`UiSpecRenderer`). Reserve custom HTML/React pages for trust and checkout ceremonies such as `/approve/:intentId`, `/onboard/:sessionId`, and `/pay/m/:id`.
4. Do not add Slack, Telegram, Discord, or SMS channel adapters unless the security model explicitly approves them. SMS is excluded by default because carrier SIM swaps, plaintext transit, and toll fraud are unsafe for Stellar transfers and bearer approval links.
5. Exclude unconfigured fiat providers (card on-ramps, Reloadly top-ups and bill pay, Circle Mint, and direct bank payout APIs) in favor of live Stellar, Arc, CCTP, LI.FI, MoneyGram Ramps SEP-24 (`extstellar.moneygram.com` testnet, `stellar.moneygram.com` mainnet), Deuna-style Merchant POS (`/v1/merchant/*`, `/pay/m/:id`), Didit KYC, and WhatsApp integrations.

## Toolchain

- Package manager and runtime: `bun` (do not use `npm`, `npx`, `yarn`, or `pnpm`).
- Formatting: `bun run format` and `bun run format:check` (`oxfmt`).
- Linting: `bun run lint` (`oxlint`).
- Typechecking: `bun run typecheck` (`turbo run typecheck`).
- Cloudflare dry-run checks: `bun run cf:dry-run` (`wrangler deploy --dry-run` across `apps/memory` and `apps/api`).
- Rust and WASM: `bun run test:rust` and `bun run build:wasm` (when `cargo` is installed).

## Zero-server Hono verification

Use `bun run hono:agent` instead of starting `wrangler dev` for route inspection and request verification during development.

- `bun run hono:agent list` lists the unified Hono service (`api`).
- `bun run hono:agent routes api` prints mounted routes without binding a port.
- `bun run hono:agent smoke api` and `bun run hono:agent verify api` run live `app.fetch(...)` checks in process across API, MCP, FX, Ramp + MoneyGram, Merchant POS, Treasury, and Approval endpoints.

## WhatsApp-only MCP 4-tool Code Mode contract

- Default `tools/list` exposes at most 4 tools (`search`, `describe`, `execute_read`, `execute`) and stays under `6,000` tokens.
- Keep one canonical 33-tool registry (`CANONICAL_TOOL_CATALOG`) in `@stellar-whatsapp/harness` across 5 active toolsets (`whatsapp`, `wallet`, `approvals`, `memory`, `session`), covering WhatsApp, Wallet, event-driven Weekly Spending & Savings insights (`wallet.get_spending_and_savings`), Cross-Chain Treasury (`wallet.treasury_read`, `wallet.stage_treasury`) over CCTP V2, LayerZero V2, and Axelar, Remittances, MoneyGram Ramps (`wallet.start_moneygram_ramp`), Deuna Merchant POS (`wallet.create_merchant_charge`, `wallet.get_merchant_charge`, `wallet.cancel_or_refund_charge`, `wallet.merchant_sales_report`, `wallet.manage_merchant_automation`), Approvals, Memory, and Session, alongside 4 MCP prompts (`send_remittance`, `convert_fx`, `complete_kyc`, `delegate_session_key`).
- Never mix reads and writes in a tool marked `readOnlyHint: true`.
- Honor `?read_only=true` and `?toolsets=<csv>` across `tools/list`, `search`, `describe`, dispatch, and `initialize.instructions`. Hide `execute` completely for read-only callers and reject unknown toolsets with HTTP `400`.
- Validate decoded arguments before touching any backend (`64 KB` per decoded string, `128 KB` total decoded args, unknown-key rejection with suggestions).
- Break identical repetition loops (`LOOP_DETECTED`) after 3 identical succeeding or failing calls, persisted durably in D1 across requests.
- Cap non-stashed tool outputs at `32 KB` and stash larger payloads into D1 `mcp_stashes` for chunked `resources/read` retrieval.

## WhatsApp formatting and customer copy

- Format WhatsApp messages in Felix style with `*single asterisk*` bold (`waBold` / `formatWhatsAppMarkdown`), converting any `**double asterisk**` Markdown before delivery.
- Keep customer-facing WhatsApp messages, passkey approval pages, and Merchant POS checkout pages free of crypto jargon (no raw addresses, chain names, or token tickers in fiat customer copy).

## Security, HITL approvals, and prompt caching

- Never allow a model turn or MCP call to execute a Stellar transfer, execute a cross-chain treasury rebalance, loosen a treasury spending policy, refund a paid merchant charge, or send an unapproved WhatsApp message directly. Mutating tools stage into `pending_approvals` for human sign-off in the Yellow Tray or through a one-time `/approve/:intentId?token=...` link.
- Keep `detectExplicitApprovalBypassOrExfiltration` and `stripWriteToolsForUntrustedTurn` enabled on untrusted turns. Pass a `WeakSet`-backed verifier for `codemode_execute` so only verified read-only executors survive stripping.
- Keep byte 0 of every system prompt static in `staticPrefix`. Place workspace metadata in `sessionContext` and per-turn timestamps or memory recalls in `turnContext`.
- Verify all WhatsApp Cloud API webhooks with Meta `X-Hub-Signature-256` HMAC-SHA256 and constant-time `hub.verify_token` checks. Reject non-WhatsApp channel routes fail-closed.
- Keep strict `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'` across all Web Desk and HTML ceremony routes including `/approve/:path*`, `/onboard/:path*`, `/claim/:path*`, and `/pay/m/:path*`.
- Enforce a zero-mock fail-closed policy across providers and wallets. Unlinked workspaces report zero balance (`walletLinked: false`), unconfigured external providers throw `ProviderNotConfiguredError` (HTTP `503`), and EVM broadcasting fails closed with `EVM_SUBMITTER_NOT_CONFIGURED` when no submitter is configured.

## Zero-PII observability

- Pseudonymize WhatsApp phone numbers and emails with SHA-256 before emitting `$ai_generation` or `$mcp_tool_call` telemetry to PostHog.
- Redact Stellar secret seeds (`S...`), JWTs, Bearer tokens, API keys, emails, and phone numbers in analytics payloads and audit logs.

## Required release gate

Before opening a pull request or tagging a release, run:

```bash
bun run verify:all
```

`bun run harness:gate` must exit `0` with `100%` passing checks.

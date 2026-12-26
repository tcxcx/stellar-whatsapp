# Agent guidelines

This repository is a Cloudflare Workers monorepo for Stellar WhatsApp. WhatsApp Cloud API is the sole messaging channel, and the MCP gateway exposes WhatsApp-scoped tools only.

## Less software

1. Remove dead wrappers, unused adapters, and duplicate registries before adding a new abstraction.
2. Keep one intelligence runtime. Desk Chat, CLI commands, external MCP clients, and WhatsApp webhooks run through `@stellar-whatsapp/intelligence` and `@stellar-whatsapp/harness`.
3. Keep one generative UI catalog. Render structured reads, metric summaries, tables, alerts, and approval previews through `@stellar-whatsapp/ui` (`UiSpecRenderer`). Reserve custom React pages for trust ceremonies such as `/approve/:intentId`.
4. Do not add Slack, Telegram, Discord, or SMS channel adapters unless the security model explicitly approves them. SMS is excluded by default because carrier SIM swaps, plaintext transit, and toll fraud are unsafe for Stellar transfers and bearer approval links.
5. Exclude unconfigured fiat providers (card on-ramps, Reloadly top-ups and bill pay, Circle Mint, and direct bank payout APIs) in favor of live Stellar, Arc, CCTP, LI.FI, SEP-24 anchor, Didit, and WhatsApp integrations.

## Toolchain

- Package manager and runtime: `bun` (do not use `npm`, `npx`, `yarn`, or `pnpm`).
- Formatting: `bun run format` and `bun run format:check` (`oxfmt`).
- Linting: `bun run lint` (`oxlint`).
- Typechecking: `bun run typecheck` (`turbo run typecheck`).
- Cloudflare dry-run checks: `bun run cf:dry-run` (`wrangler deploy --dry-run` across `apps/memory`, `apps/api`, and `apps/mcp`).
- Rust and WASM: `bun run test:rust` and `bun run build:wasm` (when `cargo` is installed).

## Zero-server Hono verification

Use `bun run hono:agent` instead of starting `wrangler dev` for route inspection and request verification during development.

- `bun run hono:agent list` lists available Hono services (`api`, `mcp`).
- `bun run hono:agent routes api` prints mounted routes without binding a port.
- `bun run hono:agent smoke api` and `bun run hono:agent verify mcp` run live `app.fetch(...)` checks in process.

## WhatsApp-only MCP 4-tool Code Mode contract

- Default `tools/list` exposes at most 4 tools (`search`, `describe`, `execute_read`, `execute`) and stays under `6,000` tokens.
- Keep one canonical 57-tool registry (`CANONICAL_TOOL_CATALOG`) in `@stellar-whatsapp/harness` across 5 active toolsets (`whatsapp`, `wallet`, `approvals`, `memory`, `session`).
- Never mix reads and writes in a tool marked `readOnlyHint: true`.
- Honor `?read_only=true` and `?toolsets=<csv>` across `tools/list`, `search`, `describe`, dispatch, and `initialize.instructions`. Hide `execute` completely for read-only callers and reject unknown toolsets with HTTP `400`.
- Validate decoded arguments before touching any backend (`64 KB` per decoded string, `128 KB` total decoded args, unknown-key rejection with suggestions).
- Break identical repetition loops (`LOOP_DETECTED`) after 3 identical succeeding or failing calls, persisted durably in D1 across requests.
- Cap non-stashed tool outputs at `32 KB` and stash larger payloads into D1 `mcp_stashes` for chunked `resources/read` retrieval.

## Security, HITL approvals, and prompt caching

- Never allow a model turn or MCP call to execute a Stellar transfer or send an unapproved WhatsApp message directly. Mutating tools stage into `pending_approvals` for human sign-off in the Yellow Tray or through a one-time `/approve/:intentId?token=...` link.
- Keep `detectExplicitApprovalBypassOrExfiltration` and `stripWriteToolsForUntrustedTurn` enabled on untrusted turns. Pass a `WeakSet`-backed verifier for `codemode_execute` so only verified read-only executors survive stripping.
- Keep byte 0 of every system prompt static in `staticPrefix`. Place workspace metadata in `sessionContext` and per-turn timestamps or memory recalls in `turnContext`.
- Verify all WhatsApp Cloud API webhooks with Meta `X-Hub-Signature-256` HMAC-SHA256 and constant-time `hub.verify_token` checks. Reject non-WhatsApp channel routes fail-closed.
- Keep strict `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'` across all Web Desk routes including `/approve/:path*`.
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

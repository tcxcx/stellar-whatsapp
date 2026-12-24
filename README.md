# Stellar WhatsApp

A Cloudflare Workers monorepo for Stellar WhatsApp, distilled from `tcxcx/omnichannel-harness`. It pairs one WhatsApp Cloud API channel, one WhatsApp-scoped 4-tool Code Mode MCP gateway, fail-closed human approvals, Cloudflare D1 persistence, and a Rust/WASM Durable Object SQLite memory brain.

## Architecture

```mermaid
flowchart LR
  subgraph Clients["Clients and channel"]
    WEB["Web Desk (Next.js 16 on OpenNext Cloudflare)"]
    MCP_CLIENTS["9 MCP clients (Antigravity, Claude, Cursor, Codex, Grok, VS Code, Windsurf)"]
    WA["WhatsApp Cloud API (HMAC-SHA256)"]
  end

  subgraph Edge["Cloudflare Workers (Hono v5)"]
    MCP["apps/mcp (WhatsApp 4-tool Code Mode MCP)"]
    API["apps/api (WhatsApp webhook, chat, approvals API)"]
  end

  subgraph Core["Shared runtime packages"]
    INTEL["@stellar-whatsapp/intelligence (3-zone cached prompt + turn runner)"]
    GUARD["@stellar-whatsapp/harness (bypass fence, arg guards, loop guard, HMAC, trace)"]
    BOT["@stellar-whatsapp/whatsapp (Meta HMAC crypto, OTP onboarding, interactive CTA)"]
  end

  subgraph State["Cloudflare state and telemetry"]
    DB["@stellar-whatsapp/db (Cloudflare D1 / SQLite / memory)"]
    MEM["apps/memory (Rust/WASM + Durable Object SQLite)"]
    PH["PostHog ($ai_generation + $mcp_tool_call, zero PII)"]
  end

  WEB --> INTEL
  MCP_CLIENTS --> MCP
  WA --> BOT
  BOT --> INTEL
  MCP --> GUARD
  MCP -->|"Service Binding (env.API)"| API
  API --> DB
  API -->|"Service Binding (env.MEMORY)"| MEM
  INTEL --> GUARD
  INTEL --> DB
  INTEL --> PH
```

## Repository layout

| Path | Package or app | Responsibility |
| --- | --- | --- |
| `packages/db` | `@stellar-whatsapp/db` | Drizzle D1 and SQLite schema, `migrations/0001_initial.sql`, and `HarnessStore` adapters (`memory`, `sqlite`, `d1`) |
| `packages/harness` | `@stellar-whatsapp/harness` | Approval-bypass fence, decoded-arg validation, JSON arg repair, `RepetitionLoopGuard`, HMAC, and W3C traceparent |
| `packages/intelligence` | `@stellar-whatsapp/intelligence` | 3-zone cached system prompt, `createCodeModeTools`, `runAgentTurn`, and zero-PII PostHog telemetry with Stellar seed scrubbing |
| `packages/whatsapp` | `@stellar-whatsapp/whatsapp` | WhatsApp Cloud API HMAC-SHA256 webhook verification, `wamid` replay protection, OTP workspace onboarding, pure-fiat Pasillo remittance cards (`assertFiatCustomerCopy`), and Graph API sender |
| `packages/wallet-core` | `@stellar-whatsapp/wallet-core` | Chain-agnostic `WalletAdapter`, canonical intent hashing, WebAuthn P-256 (`UP`+`UV`) verification, 6 <-> 7 decimal scaling, and pure-fiat balance summaries |
| `packages/wallet-policy` | `@stellar-whatsapp/wallet-policy` | LLM-independent policy engine blocking phone-only auth, arbitrary contract calls, treasury lane mixing, and unbounded session keys |
| `packages/wallet-stellar` | `@stellar-whatsapp/wallet-stellar` | Pinned OpenZeppelin `stellar-accounts@0.8.0` (`c514d35e...`) smart-account adapter, admin-rule survival guard, and Soroban RPC/Horizon integration |
| `packages/wallet-evm` | `@stellar-whatsapp/wallet-evm` | Arc (`5042002`/`5042`) and Avalanche (`43113`/`43114`) Circle MSCA / Safe adapter plus USDC CCTP v2 Domain `26 <-> 27 <-> 1` planner |
| `packages/wallet-mcp` | `@stellar-whatsapp/wallet-mcp` | Fixed-schema fiat-first financial MCP tools (`wallet.*`) wired into `apps/mcp`'s 4-tool Code Mode contract |
| `packages/didit` | `@stellar-whatsapp/didit` | Didit v3 KYC session client and v2 HMAC-SHA256 webhook verifier |
| `packages/ramp-core` | `@stellar-whatsapp/ramp-core` | Pasillo Ecuador corridor quoting, Circle Mint (`XLM`/`EUR`/`addressTag`), and Produbanco/Banco Pichincha bank adapters |
| `packages/stablefx-client` | `@stellar-whatsapp/stablefx-client` | HMAC-signed Circle StableFX client for Arc `5042002`/`5042` |
| `packages/ui` | `@stellar-whatsapp/ui` | Inline SVG logos for 9 MCP clients plus WhatsApp, connector snippet catalog, and `@json-render` `UiSpecRenderer` |
| `packages/cli` | `@stellar-whatsapp/cli` | `stellar-wa` CLI (`agents connect`, `agents disconnect`, `agents status`, `mcp --stdio`) |
| `apps/web` | `@stellar-whatsapp/web` | Next.js 16 Desk UI on `@opennextjs/cloudflare`, Yellow Tray approvals, Connect Hub, and non-framed `/approve/:intentId` sheet |
| `apps/wallet-approval` | `@stellar-whatsapp/wallet-approval` | Isolated non-framed Cloudflare Worker serving WebAuthn passkey approval ceremonies and timelocked recovery |
| `apps/fx` | `@stellar-whatsapp/fx` | Hono v5 Cloudflare Worker for Circle StableFX quotes and execution on Arc `5042002`/`5042` |
| `apps/ramp` | `@stellar-whatsapp/ramp` | Hono v5 Cloudflare Worker for Pasillo Ecuador off-ramp (Didit KYC + Circle Mint + Produbanco/Banco Pichincha) |
| `apps/api` | `@stellar-whatsapp/api` | Hono v5 Cloudflare Worker for WhatsApp webhooks, approvals, chat, and signed internal Code Mode dispatch |
| `apps/mcp` | `@stellar-whatsapp/mcp` | Hono v5 Cloudflare Worker for the WhatsApp-only 4-tool Code Mode MCP gateway (`whatsapp`, `wallet`, `approvals`, `memory`, `session`) |
| `apps/memory` | `@stellar-whatsapp/memory` | Prebuilt Rust/WASM (`#![forbid(unsafe_code)]`) and Cloudflare Durable Object SQLite memory brain |
| `docs/security/` & `docs/architecture/` | Security & Architecture Docs | Comparative audit of 17 wallet repos (`WALLET-COMPARISON.md`), `THREAT-MODEL.md`, `CUSTODY-MODEL.md`, `RECOVERY.md`, `MULTICHAIN-WALLETS.md`, and Autarky Node 2 Raven handoff |
| `crates/worker-wasm-kit` | `worker-wasm-kit` | Zeroizing linear-memory WASM slab, RFC 8439 ChaCha20 CSPRNG, and constant-time HMAC auth |
| `scripts/` | Tooling | `harness-gate.ts`, `hono-agent.ts`, and `scaffold-app.ts` |

## Why WhatsApp only (no SMS)

Stellar transactions move real value. SMS is excluded from both the messaging channel and the MCP tool catalog for four reasons:

1. SIM-swap and port-out hijacking let an attacker take over a phone number and send or receive SMS as the victim.
2. SMS travels without end-to-end encryption across carriers and aggregators, which exposes OTPs and one-time `/approve/:intentId?token=...` links.
3. SMS has no verified business identity badge or interactive `cta_url` button, which makes approval links easy to phish.
4. Outbound SMS tools behind an LLM or MCP invite international SMS-pumping toll fraud and require carrier A2P 10DLC registration.

WhatsApp webhooks fail closed on Meta `X-Hub-Signature-256` HMAC-SHA256, and every Stellar transfer or outbound WhatsApp message stages into `pending_approvals` for human review on a one-time, non-framed `/approve/:intentId` sheet.

## Quickstart

### 1. Install dependencies and start the Web Desk

```bash
bun install
bun run dev:web
```

Open `http://localhost:3000`. The desk seeds `Stellar WhatsApp Studio` in memory with a linked WhatsApp identity (`15550199000`) and one pending Yellow Tray Stellar transfer. All turns run in deterministic zero-key mock mode until you set `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY` in `.env.local`.

### 2. Run the full verification suite

```bash
bun run verify:all
```

This command runs formatting (`oxfmt`), linting (`oxlint`), TypeScript typechecks (`turbo run typecheck`), Bun unit tests (including the compiled WASM Durable Object memory tests), the 8-check offline regression gate (`bun run harness:gate`), zero-server Hono verification (`api` and `mcp`), and `wrangler deploy --dry-run` across `apps/memory`, `apps/api`, and `apps/mcp`.

If Rust is installed, also run:

```bash
bun run test:rust
bun run build:wasm
```

## WhatsApp-only 4-tool Code Mode MCP

`apps/mcp` exposes 4 default MCP tools (`search`, `describe`, `execute_read`, `execute`) for read-write sessions and 3 tools (`search`, `describe`, `execute_read`) when `?read_only=true` is set.

Active toolsets are `whatsapp`, `approvals`, `memory`, and `session`:

- `whatsapp.list_threads` (read): list linked WhatsApp identities in the workspace.
- `whatsapp.list_items` (read): list Stellar WhatsApp payment requests and draft items.
- `whatsapp.get_summary` (read): return linked WhatsApp count, ledger totals, and pending approvals.
- `whatsapp.draft_message` (write): save a non-sending WhatsApp draft item.
- `whatsapp.stage_transfer` (write, destructive): stage a Stellar USDC or XLM transfer into `pending_approvals`.
- `whatsapp.stage_outbound` (write, destructive): stage an outbound WhatsApp Cloud API message into `pending_approvals`.
- `approvals.list_pending`, `approvals.get_status`, `approvals.cancel_own`: inspect or cancel creator-owned approvals.
- `memory.recall`, `memory.remember`: query or save scoped workspace or personal memories.
- `session.context`, `session.self_test`: inspect active scope and verify read-only isolation.

`GET /.well-known/oauth-protected-resource` publishes RFC 9728 protected-resource metadata for remote MCP clients.

## Cloudflare Workers deployment

All four apps target Cloudflare Workers:

1. Create a D1 database and set `database_id` in `apps/api/wrangler.jsonc`, `apps/mcp/wrangler.jsonc`, and `apps/web/wrangler.jsonc`:

```bash
bunx wrangler d1 create stellar-whatsapp-db
bun run cf:d1:migrate:remote
```

2. Uncomment the `d1_databases` and `services` bindings (`API` in `apps/mcp/wrangler.jsonc` and `MEMORY` in `apps/api/wrangler.jsonc`) so inter-worker calls use zero-hop Worker Service Bindings.

3. Set secrets per Worker with `wrangler secret put`:

- `HARNESS_HMAC_SECRET` (`apps/api`, `apps/mcp`)
- `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` (`apps/api`, `apps/web`)
- `MEMORY_API_KEY`, `MEMORY_HMAC_SECRET`, `MEMORY_ENCRYPTION_KEY` (`apps/memory`, `apps/api`)
- Optional `POSTHOG_PROJECT_TOKEN` and LLM provider keys.

4. Deploy all four Cloudflare Workers:

```bash
bun run cf:deploy:all
```

## Connecting MCP clients and WhatsApp

```bash
bun run --filter @stellar-whatsapp/cli stellar-wa agents connect antigravity --url https://your-mcp-worker.workers.dev/mcp
bun run --filter @stellar-whatsapp/cli stellar-wa agents connect cursor --url https://your-mcp-worker.workers.dev/mcp --read-only --toolsets whatsapp,approvals
bun run --filter @stellar-whatsapp/cli stellar-wa agents connect whatsapp --api-url https://your-api-worker.workers.dev
bun run --filter @stellar-whatsapp/cli stellar-wa agents status
```

## License

MIT. See [LICENSE](./LICENSE).

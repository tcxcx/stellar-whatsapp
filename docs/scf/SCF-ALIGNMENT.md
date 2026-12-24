# Stellar Community Fund Alignment and Recovery Status

## 1. Recovery search results

We searched all accessible sources on 2026-12-24 to recover the original Stellar Community Fund (SCF) application for Pasillo and BUFI:

- **GitHub organization `BuFi007` (67 repositories) and user `tcxcx`:** searched via `gh search code` for `"Stellar Community Fund"`, `"communityfund"`, and `"SCF"`, and inspected `BuFi007/fx-pasillo`, `BuFi007/pasillo-fx`, `BuFi007/agentic-ai-whatsapp`, `BuFi007/BUFI-6900`, and `BuFi007/desk-v1`. No SCF submission document or grant text is committed in these repositories.
- **Local workspaces (`/Users/daniss/orca/workspaces/desk-v1`, `de-la-nada`, `~/Desktop`, `~/Documents`, `~/Downloads`):** searched for `*scf*`, `*pasillo*`, and `*stellar*`. No local SCF application export exists on this machine.
- **Public SCF portal (`communityfund.stellar.org`):** web search returned no publicly indexed project page under `"Pasillo"` or `"BUFI"`.

**Blocker status (`SCF-BLK-01`):** The original SCF application text, milestone budget, and partner commitment table cannot be verified from repository or public sources. Never fabricate SCF tranche terms or partner sign-offs. Once the founder supplies the exported SCF PDF or markdown draft, attach it under `docs/scf/` and reconcile every milestone against Section 2 below.

## 2. Verified alignment with existing BUFI Pasillo codebase (`BuFi007/fx-pasillo`)

Although the SCF prose submission was not present on disk, primary-source inspection of `BuFi007/fx-pasillo` (`c44822663b5aef68bedc171b334cb5ffd6987362`, MIT license) and `BuFi007/pasillo-fx` (`960a060d766fea84370b605c474bd6227a6ebe9c`) establishes the real baseline commitments and exact gaps filled for Stellar Hacks Full Orbit 2026:

| Dimension | Existing `BuFi007/fx-pasillo` baseline (`2026-06-20`) | Gap before Full Orbit 2026 | Status in `stellar-whatsapp` (`2026-12-24`) |
| --- | --- | --- | --- |
| Primary corridor | Ecuador USD <-> USDC (`US-EC`, `ES-EC`, `EC-EC`) | No Stellar (`XLM`) or Arc (`ARC`) chain support in `src/common/schema.ts` | Extended with Stellar `XLM` rail (`apps/ramp`, `packages/ramp-core`) and Arc Domain 26 <-> Stellar Domain 27 CCTP v2 (`packages/wallet-evm`) |
| Institutional settlement | Circle Mint (`src/providers/circle-mint.ts`) | Needed explicit boundary clarifying Circle Mint does not pay retail Ecuador banks directly | Documented and modeled cleanly: Circle Mint handles institutional USD <-> USDC; local bank adapters handle last-mile retail payouts |
| Local Ecuador banking adapters | `Produbanco` and `Banco Pichincha` adapters (`src/banks/`) | Sandbox credentials only in hackathon environment | Wired in `packages/ramp-core` and `apps/ramp`, explicitly labeled Sandbox in UI, receipts, and submissions |
| Compliance / KYC | Persona webhook integration in `fx-pasillo` | Needed verifiable webhook-gated KYC in standalone Worker | Wired Didit v2 HMAC webhook verification in `packages/didit` and `apps/ramp` (Sandbox mode for demos) |
| Customer custody | Delegated to BUFI `desk-v1` Circle MSCA (`BUFI-6900`) | No Stellar non-custodial passkey smart account | Implemented audited OpenZeppelin `v0.8.0` Soroban smart accounts (`packages/wallet-stellar`) verified live on Stellar Testnet (`CAAVNYUCLL2FWEO4QT74ZCM34ILJIUZQJVJHPPSTP6SPTYPAUWJCWENP`) |
| Conversational channel | Legacy `agentic-ai-whatsapp` prototype (Kapso + Trigger.dev + Supabase) | Superseded by Cloudflare-native harness | Rebuilt cleanly on `tcxcx/omnichannel-harness` with native Meta Cloud API HMAC + replay protection, 4-tool Code Mode MCP, and non-framed WebAuthn approval Worker |

## 3. Open partner and compliance verification items

1. **Original SCF application attachment (`SCF-BLK-01`):** Founder to provide original SCF submission text so tranche deliverables and KPI targets are linked line-by-line.
2. **Ecuador bank production onboarding (`SCF-BLK-02`):** Confirm live production API credentials and compliance approvals for Produbanco and Banco Pichincha (or licensed regional payout intermediary) before leaving Sandbox.
3. **Circle Mint KYB and Stellar address whitelisting (`SCF-BLK-03`):** Confirm active institutional Circle Mint Stellar `G...` deposit/redemption address and `addressTag` reconciliation in production.
4. **Independent external security audit (`SCF-BLK-04`):** Audit `packages/wallet-stellar`, `apps/wallet-approval`, and self-hosted OpenZeppelin Relayer Channels configuration before any Mainnet customer funds.

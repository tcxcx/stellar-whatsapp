# Pasillo design system

Pasillo is a wallet people use from WhatsApp. A conversation starts a payment. A separate review lets the sender check the person, amount and currency before signing. The recipient can open a payment link and claim the funds in a wallet.

**Glow** is the high-fidelity design for that moment of review. Its visual signature is a banknote engraving, a dotted amount and light reflected from the currency. Its most important job is to make a wrong number or a wrong currency easy to spot.

![Glow concept studies of a transfer, exchange and deposit](docs/assets/pasillo-glow.png)

These studies set the visual direction. The signed-in wallet lists only the
balances, routes and actions available to its owner. A concept image cannot
establish that a currency pair or payout method is available.

## 1. Where each design belongs

| Surface         | What the person needs                               | Implementation                                                                                                                                |
| --------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| WhatsApp        | Ask a question, prepare a payment or check a result | [Conversation](packages/whatsapp/src/bot.ts). Keep messages brief and use familiar currency names.                                            |
| Public site     | Understand the product and start a message          | [V6 landing](prototypes/landing/site.js) at `/wallet/`. Serve localized metadata and an editable draft.                                       |
| Customer wallet | Connect, check money and act on a request           | [Wallet client](prototypes/landing/wallet/wallet.tsx). Home, Activity, Merchant, Cash and More share a session.                               |
| Approval        | Verify a recipient, amount and purpose              | [Approval pages](apps/api/src/approval/pages.ts). A private, top-level page binds one operation to the owner's passkey.                       |
| Web Desk        | Inspect a conversation and review pending work      | [Desk styles](apps/web/src/app/globals.css) and [shared UI](packages/ui).                                                                     |
| MCP App         | Read authorized details and open the next action    | [Wallet cards](apps/api/src/mcp/wallet-cards.ts) and [host bridge](packages/ui/src/mcp-app-bridge.ts). Keep private links outside model text. |

The [Glow studies](prototypes/authorize/index.html) preserve earlier visual
experiments. Keep scenario controls out of the signed-in wallet. A person
who changes a payment's terms needs a new review.

## 2. Brand and composition

Use **Pasillo** with a capital P. The hummingbird is the identity. Keep the header lockup still. During a transfer the paper plane unfolds into the same three shapes as the hummingbird. The mark stays on the receipt beside the currency symbol.

- Use the supplied [horizontal lockup](apps/web/public/brand/pasillo.svg) against dark surfaces. Keep the original lettering, gradients and proportions. Leave at least a quarter of the bird's height clear on each side.
- The public header uses a 156 px lockup on wide screens and 96 to 124 px on phones. The Glow study scales down to 128 px on its narrowest headers to preserve room for expiry and details. Prefer a symbol alone if the lettering stops reading clearly.
- Use the flat mark for small browser icons and the full-bleed app icon where the operating system supplies a mask. Keep the mark independent of the selected currency.
- Use the kit's [landscape](apps/web/public/brand/landscape.webp) and [portrait](apps/web/public/brand/portrait.webp) backgrounds. Anchor the bright fold away from body copy. Keep the darkest area behind the reading column.
- Give each decision one dominant amount. A swap needs two amounts because the exchange itself is the decision. Keep secondary values in aligned rows.
- Keep bright light near the lower edge of the card and around the artwork. Put names, account numbers, fees and warnings on quiet, dark surfaces.

### Palette

| Brand token | Value     | Role                                        |
| ----------- | --------- | ------------------------------------------- |
| Night       | `#05030D` | Page background, browser theme, empty space |
| Ink         | `#0B071B` | Dark surface under light text               |
| Violet      | `#7227FF` | Primary brand accent                        |
| Electric    | `#8A42FF` | Bright edge or active detail                |
| Iris        | `#B08AFF` | Focus accents and illustration highlights   |
| Lavender    | `#E7DEFC` | Secondary text on dark surfaces             |
| Cloud       | `#F4F1FA` | Primary light text                          |
| Muted       | `#A49AB9` | Supporting text on dark, quiet areas        |

The brand gradient runs at 135° from `#AA70FF` through `#7425F7` at 45% to `#38049E`. Preserve the gradients embedded in the logo. The glow around a payment takes its color from the source asset. A green glow can mean Brazilian reais, so use a checkmark and a written status to communicate success.

The card uses a dark `#0B0819` base. Layer a tinted top rim, a low wash, then a brighter reflection beneath the slider. The four CSS properties `--ink`, `--light`, `--tone` and `--wash` hold RGB channels. [Base styles](prototypes/authorize/style.css) define USDC, EURC and XLM. The [asset catalog](prototypes/authorize/assets.js) derives the other palettes from hue.

### Type and numbers

| Role                      | Typeface and size                    | Treatment                                                          |
| ------------------------- | ------------------------------------ | ------------------------------------------------------------------ |
| Main amount               | Bitcount Single, 74 px at weight 370 | One line, tight spacing, dimmer fraction, complete accessible text |
| Paired amounts            | Bitcount Single, 56 px               | Left aligned, backed by a dark fade                                |
| Confirmation              | Manrope, 16 px at weight 650         | Verb names the operation                                           |
| Labels and values         | Manrope, 14 to 15 px                 | Regular labels, stronger values, aligned ends                      |
| Timer, issuer and context | Manrope, 12 to 14 px                 | High contrast and stable numeral width                             |
| Public headline           | Manrope, 38 to 96 px at weight 760   | Balanced lines with room for longer translations                   |

[Manrope](https://fonts.google.com/specimen/Manrope) and [Bitcount Single](https://fonts.google.com/specimen/Bitcount+Single) are local WOFF2 files with [their licenses](prototypes/authorize/fonts). Preload the two faces where the first view uses both. Refit amounts after fonts load or the viewport changes. Use ordinary text for a phone number, a reference, a fee or any value people copy.

**Show the unit twice when ambiguity matters.** Keep the fiat code beside
the amount and in the debit row. A dollar sign can mean either a peso or a
US dollar. Use the precision specified by the actual quote and settlement
instructions. Reserve technical asset identifiers for tools that require them.

## 3. Currency art

![Sixteen engraved design studies including the Ecuador condor](docs/assets/pasillo-currencies.png)

Start with a single recognizable subject. Use engraved contours, directional crosshatching, saturated ink and a narrow iridescent strip. The strip is decorative. Never reproduce a negotiable note, serial number or bank seal. Give each subject a clear silhouette when the image is reduced to a picker thumbnail.

| Display                                                     | Art association     | Focal subject                           | Crop rule                                                    |
| ----------------------------------------------------------- | ------------------- | --------------------------------------- | ------------------------------------------------------------ |
| [USDC · USD](prototypes/authorize/art/usdc.webp)            | Circle              | Franklin eye engraving in violet        | Hold both eyes above the chip                                |
| [EURC · EUR](prototypes/authorize/art/eurc.webp)            | Circle              | Blue and mint architectural arch        | Keep the arch and the line of stars                          |
| [XLM](prototypes/authorize/art/xlm.webp)                    | Stellar             | Coral planet and diagonal orbit         | Keep the orbit uninterrupted                                 |
| [wARS · ARS](prototypes/authorize/art/wars.webp)            | Ripio               | Golden Sun of May on sky blue and white | Center the face and keep both straight and wavy rays visible |
| [wBRL · BRL](prototypes/authorize/art/wbrl.webp)            | Ripio               | Jaguar in emerald leaves                | Keep the eyes above the amount                               |
| [wMXN · MXN](prototypes/authorize/art/wmxn.webp)            | Ripio               | Stepped pyramid and marigolds           | Center the stairway                                          |
| [wCOP · COP](prototypes/authorize/art/wcop.webp)            | Ripio               | Hummingbird and orchid                  | Keep the beak and flower together                            |
| [wPEN · PEN](prototypes/authorize/art/wpen.webp)            | Ripio               | Machu Picchu in red and gold            | Keep the peak and terraces                                   |
| [wCLP · CLP](prototypes/authorize/art/wclp.webp)            | Ripio               | Patagonian towers and lake              | Preserve the skyline                                         |
| [KRW1 · KRW](prototypes/authorize/art/krw1.webp)            | BDACS               | Palace roof and blossoms                | Show the roof ridge                                          |
| [CHFAU · CHF](prototypes/authorize/art/chfau.webp)          | AllUnity            | Matterhorn and edelweiss                | Hold the summit clear of controls                            |
| [GBPA · GBP](prototypes/authorize/art/gbpa.webp)            | Agant               | Westminster clock                       | Keep the dial on the right                                   |
| [SEKAU · SEK](prototypes/authorize/art/sekau.webp)          | AllUnity            | Moose and aurora                        | Retain the antlers                                           |
| [AUDF · AUD](prototypes/authorize/art/audf.webp)            | Forte               | Sydney Opera House                      | Keep the sails above the waterline                           |
| [CADD · CAD](prototypes/authorize/art/cadd.webp)            | Tetra Digital Group | Red maple leaf and mountains            | Preserve the leaf tips                                       |
| [UYU](prototypes/authorize/art/wuyu.webp)                   | Uruguay             | Shorebird beside the waterfront         | Keep the bird and the distant tower                          |
| [JPY](prototypes/authorize/art/jpyc.webp)                   | Japan               | Snowy peak, sun and crane               | Keep the wings and the summit                                |
| [ZAR](prototypes/authorize/art/zaru.webp)                   | South Africa        | Elephant, flowers and mountains         | Preserve the tusks and ear                                   |
| [Ecuador · USD](prototypes/authorize/art/ecuador.webp)      | Cash market         | Andean condor over the Andes            | Put the head in the upper right                              |
| [El Salvador · USD](prototypes/authorize/art/salvador.webp) | Cash market         | Turquoise bird above a volcanic lake    | Keep the perch and lake visible                              |

**Country and currency are independent.** The
[art registry](apps/api/src/wallet/currency-art.ts) maps currencies and
cash markets to images. A USD balance uses Franklin. Ecuador and El
Salvador select their own art when a cash journey specifies that market.
Neither image implies direct bank delivery.

**Put the flag to the right of the code.** Use [local flags](prototypes/authorize/art/flags)
in menus, amount entry, swaps and reviews. Use the EU flag for EUR.
Leave space for assets without a national flag. The label must still
identify the currency if the image fails.

The art table describes the original engraving references. Resolve the
exact asset, issuer and available route from the backend. CADD and QCAD
are distinct assets. For a new design, add a WebP to [art](prototypes/authorize/art),
update the registry and check both the wide strip and the picker thumbnail.

## 4. Anatomy and layout

The following dimensions are design targets for Glow. Use a single column on phones and keep it centered on desktop. The approval must read in the same order by eye, by keyboard and through a screen reader.

| Region       | Standard geometry                                                                   | Behavior                                                                                         |
| ------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Frame        | 404 px maximum width, 12 px minimum side margin, 42 px corners, 24 px inner padding | Scroll the page on short screens. Respect the bottom safe area.                                  |
| Header       | 44 px tall                                                                          | Logo at the start. Expiry and request details at the end.                                        |
| Transfer art | 126 px tall, 23 px corners, 16 px from the outer edge                               | Currency selector overlaps the lower edge by 20 px.                                              |
| Swap         | Two 147 px panels with 24 px corners                                                | Offer reversal only when a reverse quote is available.                                           |
| Cash         | Deposit and Withdraw choices, 88% width illustration slot                           | Name the party receiving the net amount.                                                         |
| Facts        | Three rows with a divider before the last                                           | Start-align labels. End-align values. Wrap long values before shrinking text.                    |
| Decision     | 70 px track, 56 px thumb                                                            | Put rejection directly beneath. Leave room for a full horizontal gesture.                        |
| Sheet        | Native modal dialog with a named heading and close button                           | Search, confirmations and details stay inside the current task. Scroll long lists independently. |

At 800 px of viewport height and below, the Glow reference shortens the card from 674 to 630 px. At 740 px and below, use 580 px, a 62 px track and a 48 px thumb. Reduce decoration before reducing the legibility of the amount or hiding fees. See [responsive rules](prototypes/authorize/studio.css).

### Home and Activity

![Glow studies for Home, Merchant POS and MoneyGram](docs/assets/pasillo-wallet.jpg)

[Home](prototypes/landing/wallet/dashboard.tsx) puts the available balance
above the actions. Keep the two weekly indicators together. Distinguish the
spendable amount from a portfolio total and from savings.

- **Balance.** Display a verified zero as zero. Mark incomplete reads so the owner can tell which amounts are missing. An unlinked wallet needs a connection step.
- **Weekly spending.** Compare the last seven days with the preceding seven. Subtract refunds from confirmed spending with a floor of zero. Exclude movements between the owner's own holdings.
- **Savings rate.** When the owner moved money into or out of a vault, divide net deposits by income. Otherwise use income less net spending as the numerator. The [insights calculation](packages/intelligence/src/wallet-insights.ts) limits the rate to the range from −100% to 100%. Without income the rate is unavailable.
- **Activity.** Keep a new submission pending until the backend confirms it. A removed inclusion can change the result. Use the [event contracts](docs/architecture/PASILLO-EVENTS.md) when a screen resumes or receives a change notice.

### Merchant and cash views

The merchant can create a fixed or open charge and share its QR, code or
link. Show the amount, expiry and status from the [checkout](apps/api/src/merchant/routes.ts).
Treat a refund as its own approval and result. The original payment must
remain distinguishable from a refund still in progress.

Keep sales totals and delivery preferences separate. In
[Reports](prototypes/landing/wallet/reports.tsx), show the period and any
branch or register filter. Only the owner can opt into WhatsApp delivery,
choose daily, weekly, every two weeks or monthly, and pause it. Display
the next scheduled time, last send and any error when available.
[Merchant webhooks](prototypes/landing/wallet/webhooks.tsx) have separate
settings and delivery results.

Use the red MoneyGram mark for cash. Keep direction, market, actual costs
and remaining steps visible when the customer returns from the provider.
A sign-in page does not confirm a deposit. Keep pickup details private.

[More](prototypes/landing/wallet/tools.tsx) groups tools such as verification
and [permissions](prototypes/landing/wallet/permissions.tsx). Explain what
each permission lets the assistant prepare and when it expires. Each debit
still requires the owner's passkey.

### Public entry from WhatsApp

Use the [evening portrait](apps/web/public/brand/evening.webp) as an
illustration. Keep the face clear on phones. Give **Comenzar envío** a
WhatsApp mark and an editable [localized draft](prototypes/landing/content.ts).
If the public number is unavailable, keep the draft copyable. A chat link
cannot authorize a transfer. Avoid promises about fees, rates, speed or
availability without current evidence for the selected route.

### Transfer

1. Select a contact or enter a phone number with its country code. Show a masked number in the picker. Confirm the destination before signing.
2. On WhatsApp, a contact prompt accepts a typed USD or EUR amount for less than ten minutes. The assistant may offer up to three distinct amounts from confirmed payments to this contact that the current balance covers. Check each selection again. Expired suggestions require a new choice.
3. The [payment view](prototypes/landing/wallet/payments.tsx) must make the person, currency, amount, fees and total debit legible together. A change to the terms invalidates the old review.
4. After approval, show the actual result. A direct transfer pays a linked recipient. A funded link needs a separate redemption or return. Never infer payment from a WhatsApp delivery status.
5. A request at `/pay/:requestId` asks someone to pay. A claim at `/claim/:claimId` offers funds to a recipient. Give each a distinct action, expiry and outcome. A return to a completed claim should show the existing outcome.

### Swap

Show **You pay** above **You receive**. The [quote resolver](apps/api/src/wallet/swap.ts)
selects eligible USD source pairs and preserves the destination issuer.
[Trade](prototypes/landing/wallet/trade.tsx) should show the quoted rate,
fees, minimum received and expiry where supplied. A new amount or expired
quote needs new terms. Unsupported directions stay unavailable. Distinguish
submission, settlement of the source and receipt of the destination funds.

### Deposit and withdrawal

| Direction | Source | Main amount        | Supporting facts                                      |
| --------- | ------ | ------------------ | ----------------------------------------------------- |
| Deposit   | Cash   | Wallet receives    | Provider terms and deposit status                     |
| Withdraw  | Wallet | Recipient collects | Total debit, pickup eligibility and collection status |

Use [cash terms](docs/architecture/WALLET-SDK.md#browser-contract) for
availability and fees. Explain an unavailable estimate. Keep wallet funding
and completed cash collection as separate events.

### Approval and receipt

| State                    | What to display                                 | Action                                |
| ------------------------ | ----------------------------------------------- | ------------------------------------- |
| Reviewing                | Live remaining time, amount, parties, costs     | Inspect, approve or reject            |
| Confirming               | Explicit verb, summary and details              | Confirm or keep reviewing             |
| Rejected                 | Written result and reference                    | Return to chat. Do not issue a claim. |
| Expired                  | Link expired and recovery instructions          | Request a new link in WhatsApp        |
| Approved                 | What was approved, reference and next step      | Continue to delivery or check status  |
| Pending claim            | Sender, amount, intended recipient and deadline | Claim once or return to WhatsApp      |
| Claimed                  | Amount received and recipient                   | Review the result in either chat      |
| Unavailable or uncertain | Known status, reference and a safe next step    | Check existing status before retrying |

Approval, delivery, claim and settlement are distinct events. Only describe events the system has confirmed. A completed animation cannot certify a payment. Real signing stays in the [approval routes](apps/api/src/approval/routes.ts), with the passkey bound to the reviewed intent. If a wallet is unlinked or a provider is unavailable, explain that state and withhold execution.

## 5. Motion and interaction

These timings are visual targets from the Glow studies. Keep the header
stationary. Amounts, names and controls must remain readable while art loads.

| Event             | Duration | Behavior                                                                                                         |
| ----------------- | -------- | ---------------------------------------------------------------------------------------------------------------- |
| Press             | 140 ms   | Scale ordinary buttons to 0.966. Keep the slider and artwork fixed under the pointer.                            |
| Currency reveal   | 620 ms   | A left-to-right, irregular wave clears a mask of roughly 4 px cells. A few bright cells mark the advancing edge. |
| Reverse pair      | 280 ms   | The chips cross on opposite arcs. The control rotates half a turn.                                               |
| Incomplete slide  | 250 ms   | Return the thumb to the start. Restore the hint.                                                                 |
| Approved transfer | 1,580 ms | Launch at the thumb, unfold the plane into the bird, settle into the receipt seal and focus the heading.         |

The [pixel reveal](prototypes/authorize/assets.js) overlays a static image. It waits for image decoding, removes its canvas on completion and stops when detached. Replay replaces the old mask. Keep the final artwork visible if canvas is unavailable. A missing image must leave the ticker, amount and decision usable.

The [Glow gesture study](prototypes/authorize/flow.js) uses a 92% slide
threshold and 18 px of fresh movement. Cancel on a vertical deviation over
60 px, lost capture, pointer cancellation or Escape. Give keyboard users
a named confirmation control. A gesture alone can never replace a passkey.

Only an approved transfer gets a flight. A swap, cash action, rejection or expired
request goes to its own result. With reduced motion, skip the mask,
crossing and flight. Preserve the text, action and focus destination.

### Explore Pasillo

The [original tour](prototypes/authorize/journey.js) uses a 4K valley,
transparent paper layers and coin studies. Preserve alpha in foreground
WebPs. Place the crags and curling foil in front of the title plane.

Use scroll position for camera depth. Move the near foil faster than the mountains. A fine pointer adds a small opposing offset. Keep the wallet controls fixed. Reduced motion selects the nearest scene without camera travel. Left and right arrows navigate the five scenes. Escape returns to Home. A scene action opens its corresponding wallet view.

The [flight](prototypes/authorize/flight.js) interpolates matching Bézier points between the paper folds and the Pasillo mark. The same geometry follows scroll in the tour and elapsed time on an approved transfer. Tapping the bird replays only the flight. Navigation cancels it. Rotation or a change to reduced motion goes straight to the receipt.

### V6 landing and tour

The [public wallet entry](prototypes/landing/site.js) opens with the evening portrait. Keep the person, phone and copyable draft in view. **Comenzar envío** opens the editable WhatsApp draft. **Ver cómo funciona** brings the activation film into view. **Explora Pasillo** jumps to the folded landscape. Use the existing [localized copy and entry links](prototypes/landing/content.ts) for Spanish, English, Portuguese and Arabic.

The phone rises from the portrait as the three activation steps appear. The [engraved paper edge](prototypes/landing/ridge.webp) uses a native transparent 3840 × 2160 layer. Its two faces hide the change from the city to the valley. Keep the cut inside the paper as the viewport changes. The paper also frames the closing links below the FAQ.

The camera is shared with V5. The [3D scene](prototypes/landing/coins/scene.js) draws two engraved coins from the same geometry as [USD](prototypes/landing/coins/USD.glb) and [EUR](prototypes/landing/coins/EUR.glb). Rebuild both with `bun prototypes/landing/coins/export.js`. Keep the still fallback for browsers without WebGL. Reduced motion holds each pose and starts the film only on request.

Place the WhatsApp mark immediately to the left of the name, including in Arabic. Keep the [red MoneyGram symbol](https://cdn.prod.website-files.com/69e24c063beca24ba258eadd/69e68d69f15c8d490c24dc86_logo_symbol_color.svg) beside the brand name. The terminal QR opens the merchant's editable request for a payment code. Scanning the landing page cannot pay a merchant.

### Connecting a customer wallet

**Mi billetera** opens the [private wallet](prototypes/landing/wallet/session.tsx).
If the account needs a code, ask the owner to start from their own WhatsApp
number. Keep connection, registration and spending approval separate.

| State                  | What the customer sees                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Signed out             | Connect through WhatsApp or begin onboarding. Hide the previous owner's details.                                   |
| Waiting for a code     | Enter the 16 characters of the code. Request another if it expires after five minutes.                             |
| Connected              | Show the owner's data and available actions. Identify a test network explicitly.                                   |
| Empty                  | A verified zero with a relevant funding or receive action.                                                         |
| Partial or unavailable | Explain which balance or feature could not load. Offer a retry.                                                    |
| Session ended          | Clear private content after sign-out, session expiry or an owner binding change. A session lasts up to 30 minutes. |

The [session endpoint](apps/api/src/wallet-session.ts) uses the signed inbound sender and a one-time code. D1 stores a customer reference and hashes. Treat the customer reference as private because it may include the sender's number. Keep codes, cookies and balances out of URLs, browser storage and analytics. Preserve the separate Desk sign-in.

Serve the bundle from the same HTTPS origin as `/v1/wallet/session`.
The [release checks](docs/handoff/PASILLO-RELEASE.md) cover D1 migrations,
`PASILLO_WALLET_ORIGIN`, provider access and event subscriptions.
[Wallet notices](apps/api/src/wallet-events.ts) invalidate the affected
view. Read fresh data on entry or return. Never use a refresh timer to
infer settlement.

## 6. People and privacy

Use phone numbers for routing and optional photos for recognition.
Two contacts can share a name. A photo cannot establish ownership.

- A person can send a JPEG or PNG with the caption `/avatar` in WhatsApp. The [avatar handler](apps/api/src/wallet/avatar.ts) converts it to a square WebP. Use `/avatar remove` to withdraw it.
- [Contact visibility](apps/api/src/wallet/contacts.ts) requires mutual contacts. Reuse the authorized image where available. Otherwise fall back to initials. Pasillo does not import WhatsApp profile photos automatically.
- Keep names, numbers, balances, codes, cookies and link secrets out of analytics and public metadata. Show the actual expiry from the server. Never reset the deadline when a customer reloads a page.

## 7. Language and accessibility

Write to the person acting. Use **You pay**, **Wallet receives** and
**Reject transfer**. State what failed and how to continue. Use ordinary
currency names and avoid chain identifiers in customer copy.

The public page supports English, Spanish, Portuguese and Arabic through the [locale catalog](packages/i18n/src/locales.ts). Set language and direction on localized content. Use logical spacing, mirror reading order for Arabic and isolate phone numbers, currency codes and references so their digits stay in order. Do not mirror the logo or an engraved design. Use the [wallet messages](prototypes/landing/wallet/messages.ts) for connected views.

Before adopting a new component in production, check the following.

- Provide a visible focus indicator, a text alternative to every icon-only command and a keyboard path for every gesture. Keep focus inside dialogs and return it to the invoking control or the new result.
- Use one accessible, complete amount. Hide the decorative dots, duplicate glyphs, canvas and flight trail from assistive technology.
- Aim for a 44 px hit area. Maintain at least 4.5 to 1 text contrast for ordinary text and 3 to 1 for large text and essential controls. Check the brightest point behind each label.
- Announce a changed outcome once. Avoid announcing every second of a countdown. Give a written warning and a way to recover after expiry.
- At 200% text zoom, allow content to grow and scroll. Test long international numbers, localized names, zero-decimal amounts, RTL, reduced motion and unavailable images.

## 8. Public identity and private links

The public search result should explain the wallet. A private link should reveal nothing about the underlying transaction to a crawler.

| Surface                                                                         | Policy                                                                                                                                                                                   |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Public Worker](apps/api/src/public-site.ts)                                    | Index the bare `/wallet/` and valid language variants. Give private queries `noindex` and `private, no-store`.                                                                           |
| [Worker manifest and sitemap](apps/api/src/public-site.ts)                      | Use `PASILLO_WALLET_ORIGIN`. Include public locale URLs only.                                                                                                                            |
| [Public overview](apps/web/src/app/about/page.tsx)                              | Index `/about` and its supported language alternatives. Give each a localized title, description, canonical URL, language alternates, social card and structured page data.              |
| [Sitemap](apps/web/src/app/sitemap.ts) and [robots](apps/web/src/app/robots.ts) | List public overview URLs only. Exclude API and approval paths from crawling.                                                                                                            |
| [Desk](apps/web/src/app/layout.tsx)                                             | Default to no indexing. Keep the root workspace, API and approval responses out of search through [response headers](apps/web/next.config.ts).                                           |
| [Approval service](apps/api/src/approval/routes.ts)                             | Keep onboarding, payment, claim, approval, receipt and error responses private. Only the public privacy, terms and data-deletion pages are exempt from the default indexing restriction. |
| [Glow studies](prototypes/authorize/index.html)                                 | Keep the historical studies separate from customer URLs.                                                                                                                                 |

[Desk site configuration](apps/web/src/lib/site.ts) uses the HTTPS origin from `NEXT_PUBLIC_APP_URL` and falls back to `https://pasillo.app`. Build public URLs from that origin and the language allowlist. Discard unrelated query parameters. Confirm the canonical host before publishing.

The [web icon set](apps/web/public) contains an ICO, 16/32/48/64 px PNGs, a 180 px Apple touch icon and 192/512 px [manifest icons](apps/web/src/app/manifest.ts). The [social image](apps/web/public/brand/share.png) is 1200 × 630. The [approval pages](apps/api/src/approval/pages.ts) reference an ICO, 48 px PNG and Apple touch icon. Keep assets on the same origin as their pages. Do not add third-party scripts to a signing page.

Crawler directives control discoverability. Continue to require authorization, one-time links and anti-framing headers for sensitive pages.

### Desk and live approval surfaces

The Desk is a reading and triage tool. Keep the warm canvas `#F7F6F3`, white panels, `#F1EFE9` secondary surfaces, `#141413` text, `#57554F` secondary text and `#E6E4DF` hairlines. Use Geist for controls, Newsreader for editorial headings and Geist Mono for identifiers. The Yellow Tray uses `#FBF3DB` with `#E5CA78` edges and `#8A5A00` ink. Keep structured reads and approval previews in `UiSpecRenderer`.

The [approval page](apps/api/src/approval/pages.ts) keeps the amount,
party, expiry, risk notices and passkey action together. Preserve masking
and the independent path to decline. Never embed it inside a card.

## 9. Review and handoff

Exercise the Worker in process from the project root.

```sh
bun run hono:agent verify api
bun --no-env-file test apps/api/src/public-site.test.ts apps/api/src/wallet-session.test.ts apps/api/src/balances.test.ts
bun --no-env-file test apps/api/src/approval/pages.test.ts apps/api/src/mcp/wallet-cards.test.ts apps/api/src/merchant
```

Review the signed-in wallet on a configured test origin. A static export
can show composition and motion only.

| Review             | Acceptance check                                                                                                                             |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Layout             | Check widths of 320, 360, 375, 390, 430 and 1440 px. Inspect Arabic, long names, incomplete balances and a large amount.                     |
| Connection         | Start signed out. Redeem a code once. Sign out in another tab and check that the previous owner's content disappears.                        |
| Contact            | Select a saved person. Type an amount, then try a stale suggestion. Check photo visibility before and after removal.                         |
| Authorization      | Check amount, recipient, fees and expiry. Cancel the passkey prompt. A cancelled prompt cannot spend.                                        |
| Delivery           | Compare submitted, confirmed and removed payments across the wallet, WhatsApp and the private MCP App. Repeat an event and check the total.  |
| Merchant           | Check a charge, a separately authorized refund, sales filters and an opted-in report. Pause delivery and confirm the schedule view changes.  |
| Artwork            | Inspect the Sun of May and the Andean condor. Return to ordinary USD and check that Franklin replaces the cash artwork. Test reduced motion. |
| Search and sharing | Inspect canonical URLs, language variants, icons and share images. Check private responses for indexing and cache restrictions.              |

Run the [release checks](docs/handoff/PASILLO-RELEASE.md) before rollout.

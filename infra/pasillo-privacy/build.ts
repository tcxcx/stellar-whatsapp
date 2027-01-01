import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLocaleBundle, SUPPORTED_LANGUAGE_CODES } from '@stellar-whatsapp/i18n';

const VARIANTS = ['default', ...SUPPORTED_LANGUAGE_CODES] as const;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const CONFIRMED_PRIVACY_CONTACT_EMAIL = 'tomas@bufi.tech';

export type LegalVariant = (typeof VARIANTS)[number];

export interface PrivacyPolicySection {
  readonly heading: string;
  readonly paragraphs: readonly string[];
}

export interface PrivacyPolicySpec {
  readonly canonicalUrl: string;
  readonly updated: string;
  readonly summary: string;
  readonly contactEmail: string | null;
  readonly sections: readonly PrivacyPolicySection[];
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function parseContactEmail(raw?: string | null): string | null {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return null;
  if (!EMAIL_PATTERN.test(trimmed)) {
    throw new Error(`Invalid privacy contact email: ${trimmed}`);
  }
  return trimmed;
}

export function buildPrivacyPolicySpec(
  contactEmail: string | null = CONFIRMED_PRIVACY_CONTACT_EMAIL
): PrivacyPolicySpec {
  const confirmedEmail = parseContactEmail(contactEmail);
  const contactParagraph = confirmedEmail
    ? `To request off-chain data erasure, email ${confirmedEmail} and confirm ownership from the WhatsApp phone number linked to your Pasillo wallet.`
    : 'To request off-chain data erasure, contact the Pasillo team using the monitored support email listed on the Pasillo App Store page and confirm ownership from the WhatsApp phone number linked to your wallet.';

  return {
    canonicalUrl: 'https://pasillo.link/privacy',
    updated: 'January 1, 2027',
    summary:
      'Pasillo provides WhatsApp, web wallet, and mobile (iOS and Android) multicurrency account, nearby transfer, and bill-splitting workflows protected by device passkeys.',
    contactEmail: confirmedEmail,
    sections: [
      {
        heading: 'Information We Process',
        paragraphs: [
          'When you message Pasillo on WhatsApp, we process your WhatsApp phone number, profile display name, and message content to respond to your requests and prepare operations you initiate.',
          'When you activate and sign in to your wallet, we store your WebAuthn public passkey credential, smart account addresses, short-lived sign-in codes, HTTP-only session records, approval sessions, saved contacts, payment links, merchant charges, nearby meeting sessions, and shared bill splits in our database. Private passkey material stays on your device.',
        ],
      },
      {
        heading: 'Mobile Device Permissions and Local Files',
        paragraphs: [
          'When you send or receive money nearby or join a shared table, the mobile app uses Bluetooth to discover a nearby Pasillo phone and match a confirmation number before opening passkey approval. Proximity alone never authorizes a transfer.',
          'When you split a bill from a receipt, the mobile app uses your camera or a photo you pick (microphone access is disabled) and reads the bill on your device first. Only when on-device reading cannot balance the totals does the app upload a resized JPEG (up to 2 MB) to Pasillo, which forwards the image bytes to the configured third-party AI vision service (Google Gemini or OpenAI) to extract line items without storing the photo in our database. You can enter a bill total manually instead of scanning a photo.',
          'Temporary copies of bill photos and exported history spreadsheets are deleted when you leave the screen and cleared again each time the mobile app starts.',
        ],
      },
      {
        heading: 'Third-Party Services, Compliance, and Telemetry',
        paragraphs: [
          'Pasillo uses Meta WhatsApp Cloud API to deliver WhatsApp messages, configured AI providers (Google Gemini, OpenAI, or Anthropic, plus ElevenLabs when voice replies are enabled) to process assistant requests and fallback receipt scans, and Didit for identity verification and transaction risk screening when required. Optional cash partners (such as MoneyGram) run separate partner sessions only when enabled and started by you. Confirmed transfers settle on public payment networks (Stellar and, where used, Arc).',
          'When operational telemetry (PostHog) is configured, Pasillo hashes phone numbers and emails with SHA-256 and redacts tokens, keys, and secrets before transmission. The mobile app sets NSPrivacyTracking to false and includes no advertising SDKs. We do not sell personal data or share WhatsApp message content with advertisers.',
        ],
      },
      {
        heading: 'Sign-Out, Retention, and Deletion',
        paragraphs: [
          'Signing out in the mobile app ends your session on that device, and sending "Pasillo logout" in WhatsApp revokes all active sessions, without deleting your account records.',
          contactParagraph,
          'Off-chain erasure is processed manually by an operator after ownership verification from your WhatsApp number. Erasure runs only once spendable balances and savings are withdrawn below one cent, no transfers or payment links are in flight, and no other person shares the workspace.',
          'When erasure runs, Pasillo deletes your off-chain profile, sessions, contacts, and assistant memory. Minimal de-identified accounting fields (amount, date, status, and transaction hash) remain for completed money movements, records saved or held by other users remain intact with your name masked, database history backups expire within 30 days, and transactions already broadcast to public networks cannot be altered. Third-party processor records (such as Didit or PostHog, where used) are handled separately.',
        ],
      },
    ],
  };
}

export function renderPrivacyPageHtml(
  lang: (typeof SUPPORTED_LANGUAGE_CODES)[number],
  spec: PrivacyPolicySpec
): string {
  const bundle = getLocaleBundle(lang);
  const title = bundle.messages.approval.legalPrivacyTitle;
  const metaParts = [
    `<span dir="ltr">${escapeHtml(spec.updated)}</span>`,
    ...(spec.contactEmail ? [`<span dir="ltr">${escapeHtml(spec.contactEmail)}</span>`] : []),
  ].join(' · ');
  const sectionsHtml = spec.sections
    .map(
      (section) =>
        `<section><h2>${escapeHtml(section.heading)}</h2>${section.paragraphs
          .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
          .join('')}</section>`
    )
    .join('');

  return `<!doctype html>
<html lang="${bundle.language}" dir="${bundle.dir}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="application-name" content="Pasillo" />
  <meta name="referrer" content="no-referrer" />
  <meta name="theme-color" content="#05030D" />
  <link rel="canonical" href="${escapeHtml(spec.canonicalUrl)}" />
  <link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48 64x64" />
  <link rel="icon" href="/favicon-48.png" type="image/png" sizes="48x48" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180" />
  <meta name="description" content="${escapeHtml(spec.summary)}" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f8fafc; color: #0f172a; line-height: 1.6; }
    main { max-width: 720px; margin: 40px auto; padding: 32px 24px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; }
    h1 { margin: 0 0 8px; font-size: 28px; }
    h2 { margin: 24px 0 8px; font-size: 18px; }
    p { margin: 0 0 12px; color: #334155; }
    .meta { font-size: 14px; color: #64748b; margin-bottom: 20px; }
    nav { margin-top: 28px; padding-top: 16px; border-top: 1px solid #e2e8f0; font-size: 14px; display: flex; gap: 16px; flex-wrap: wrap; }
    nav a { color: #0f766e; text-decoration: none; font-weight: 600; }
    [dir="rtl"] * { letter-spacing: 0 !important; text-transform: none !important; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p class="meta">${metaParts}</p>
    <p>${escapeHtml(spec.summary)}</p>
    ${sectionsHtml}
    <nav>
      <a href="/">Pasillo</a>
    </nav>
  </main>
</body>
</html>`;
}

export function buildPrivacyPageMap(
  contactEmail: string | null = CONFIRMED_PRIVACY_CONTACT_EMAIL
): Record<LegalVariant, string> {
  const spec = buildPrivacyPolicySpec(contactEmail);
  const out = {} as Record<LegalVariant, string>;
  out.default = renderPrivacyPageHtml('en', spec);
  for (const lang of SUPPORTED_LANGUAGE_CODES) {
    out[lang] = renderPrivacyPageHtml(lang, spec);
  }
  return out;
}

export function renderGeneratedJson(
  contactEmail: string | null = CONFIRMED_PRIVACY_CONTACT_EMAIL
): string {
  return JSON.stringify(buildPrivacyPageMap(contactEmail), null, 2) + '\n';
}

function readCliContactEmail(argv: readonly string[]): string {
  const flagIndex = argv.indexOf('--contact-email');
  if (flagIndex === -1) return CONFIRMED_PRIVACY_CONTACT_EMAIL;
  const value = argv[flagIndex + 1];
  if (!value || value.startsWith('--')) {
    throw new Error('Pass an email address after --contact-email.');
  }
  return value;
}

if (import.meta.main) {
  const dir = dirname(fileURLToPath(import.meta.url));
  const outPath = resolve(dir, 'src/generated-pages.json');
  const contactEmail = readCliContactEmail(process.argv.slice(2));
  writeFileSync(outPath, renderGeneratedJson(contactEmail), 'utf8');
  console.log(`Generated ${outPath}`);
}

import {
  formatLocaleMoney,
  formatTemplate,
  getMessages,
  LOCALE_CATALOG,
  normalizeSupportedLanguage,
  normalizeSupportedLocale,
  resolveLanguageCode,
  SUPPORTED_LANGUAGE_CODES,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';
import {
  buildRustViewerPrincipal,
  type RustContextPacket,
  type RustGraphEdge,
  type RustGraphNode,
  type RustMemoryClient,
  type RustMemoryKind,
  type RustMemoryRecord,
  type RustScopeKey,
  sanitizeMemoryIdentifier,
} from './rust-memory-client';

export type WalletLanguage = SupportedLanguageCode;
export type WalletResponseMode = 'mirror' | 'text' | 'audio' | 'both';
export type WalletResponseStyle = 'concise' | 'detailed' | 'casual' | 'formal';
export type WalletEntityTrust = 'trusted' | 'watch' | 'blocked';

export const WALLET_LANGUAGES: readonly WalletLanguage[] = SUPPORTED_LANGUAGE_CODES;
export const WALLET_RESPONSE_MODES: readonly WalletResponseMode[] = [
  'mirror',
  'text',
  'audio',
  'both',
];
export const WALLET_RESPONSE_STYLES: readonly WalletResponseStyle[] = [
  'concise',
  'detailed',
  'casual',
  'formal',
];

export const DEFAULT_LOCALE_BY_LANGUAGE: Readonly<Record<WalletLanguage, string>> =
  Object.fromEntries(
    SUPPORTED_LANGUAGE_CODES.map((code) => [code, LOCALE_CATALOG[code].defaultLocale])
  ) as Record<WalletLanguage, string>;

export interface WalletContactAlias {
  readonly slug: string;
  readonly alias: string;
  readonly displayName: string;
  readonly trust: WalletEntityTrust;
  readonly bankDisplayName?: string;
  readonly destinationCity?: string;
  readonly stellarAddress?: string;
  readonly arcAddress?: string;
  readonly federationHandle?: string;
  readonly sorobanDomain?: string;
  readonly notes?: string;
  readonly memoryId: string;
  readonly updatedAt: string;
}

export interface WalletGuardrailEntry {
  readonly slug: string;
  readonly label: string;
  readonly rule: string;
  readonly memoryId: string;
  readonly updatedAt: string;
}

export interface WalletCommunicationNote {
  readonly slug: string;
  readonly note: string;
  readonly memoryId: string;
  readonly updatedAt: string;
}

export interface WalletSecurityPolicy {
  readonly warnOnUnfamiliarAddress: boolean;
  readonly requireExplicitConfirmAboveCents?: number;
  readonly blockedTermsOrAddresses: readonly string[];
  readonly guardrails: readonly WalletGuardrailEntry[];
}

export interface PersonalWalletProfile {
  readonly userId: string;
  readonly language?: WalletLanguage;
  readonly locale?: string;
  readonly voiceId?: string;
  readonly responseMode: WalletResponseMode;
  readonly responseStyle: WalletResponseStyle;
  readonly displayCurrency?: string;
  readonly communicationNotes: readonly WalletCommunicationNote[];
  readonly contacts: readonly WalletContactAlias[];
  readonly security: WalletSecurityPolicy;
  readonly activeSlotMemoryIds: Readonly<Record<string, string>>;
  readonly activeMemoryCount: number;
}

export interface UpdateWalletPreferenceInput {
  readonly language?: string;
  readonly locale?: string;
  readonly voiceId?: string | null;
  readonly responseMode?: WalletResponseMode;
  readonly responseStyle?: WalletResponseStyle;
  readonly displayCurrency?: string;
  readonly warnOnUnfamiliarAddress?: boolean;
  readonly requireExplicitConfirmAboveCents?: number | null;
  readonly communicationNote?: string;
  readonly guardrailLabel?: string;
  readonly guardrailRule?: string;
  readonly blockTermOrAddress?: string;
  readonly unblockTermOrAddress?: string;
  readonly removeSlotKey?: string;
}

export interface SaveWalletContactInput {
  readonly alias: string;
  readonly displayName?: string;
  readonly trust?: WalletEntityTrust;
  readonly bankDisplayName?: string;
  readonly destinationCity?: string;
  readonly stellarAddress?: string;
  readonly arcAddress?: string;
  readonly federationHandle?: string;
  readonly sorobanDomain?: string;
  readonly notes?: string;
}

export interface PortfolioBalanceSummary {
  readonly totalDisplayUsdCents: number;
  readonly balances: ReadonlyArray<{
    readonly currency: string;
    readonly formattedAmount: string;
  }>;
}

export interface WalletPreferenceMutationResult {
  readonly updatedSlots: readonly string[];
  readonly supersededIds: readonly string[];
  readonly profile: PersonalWalletProfile;
}

export interface TransferSecurityAssessment {
  readonly blocked: boolean;
  readonly unfamiliarRecipient: boolean;
  readonly matchedContact: WalletContactAlias | null;
  readonly warnings: readonly string[];
}

export interface PersonalWalletMemoryStore {
  readonly userId: string;
  listActiveRecords(): Promise<readonly PersonalSlotRecord[]>;
  upsertSlotRecord(input: {
    readonly slotKey: string;
    readonly content: string;
    readonly kind: RustMemoryKind;
    readonly supersedesId?: string | null;
  }): Promise<{
    readonly memoryId: string;
    readonly supersededId: string | null;
    readonly updatedAt: string;
  }>;
  deleteRecord(memoryId: string): Promise<boolean>;
  syncContactGraph?(contact: WalletContactAlias): Promise<void>;
  getTurnContextPacket?(query: string): Promise<RustContextPacket | null>;
  consolidate?(): Promise<Record<string, unknown>>;
}

export interface PersonalSlotRecord {
  readonly id: string;
  readonly content: string;
  readonly updatedAt: string;
  readonly isOwnerCorrection: boolean;
}

const SLOT_PREFIX_RE = /^wp_slot\s+([a-z0-9_:-]+)\s+::\s+([\s\S]+)$/i;

export function toProfileSlug(raw: string, fallback = 'item'): string {
  const slug = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return slug || fallback;
}

export function normalizeWalletLanguage(raw: string | undefined): WalletLanguage | undefined {
  return normalizeSupportedLanguage(raw);
}

export function normalizeResponseMode(raw: string | undefined): WalletResponseMode | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'audio' || lower === 'voice' || lower === 'voz' || lower === '음성') {
    return 'audio';
  }
  if (lower === 'both' || lower === 'ambos' || lower === 'voice_and_text') {
    return 'both';
  }
  if (lower === 'text' || lower === 'texto' || lower === '텍스트') {
    return 'text';
  }
  if (lower === 'mirror' || lower === 'auto' || lower === 'match') {
    return 'mirror';
  }
  return undefined;
}

export function normalizeResponseStyle(raw: string | undefined): WalletResponseStyle | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'concise' || lower === 'short' || lower === 'brief' || lower === 'corto') {
    return 'concise';
  }
  if (lower === 'detailed' || lower === 'long' || lower === 'detallado') {
    return 'detailed';
  }
  if (lower === 'casual' || lower === 'friendly' || lower === 'informal') {
    return 'casual';
  }
  if (lower === 'formal' || lower === 'professional' || lower === '존댓말') {
    return 'formal';
  }
  return undefined;
}

export function encodeSlotContent(slotKey: string, payload: unknown, summaryHint: string): string {
  return `wp_slot ${slotKey} :: ${JSON.stringify(payload)} | ${summaryHint}`;
}

function parseSlotRecord(
  record: PersonalSlotRecord
): { readonly slotKey: string; readonly payload: unknown } | null {
  const match = SLOT_PREFIX_RE.exec(record.content.trim());
  if (!match?.[1] || !match[2]) return null;
  const slotKey = match[1].toLowerCase();
  const rest = match[2];
  const sepIndex = rest.indexOf(' | ');
  const jsonPart = sepIndex >= 0 ? rest.slice(0, sepIndex).trim() : rest.trim();
  try {
    return { slotKey, payload: JSON.parse(jsonPart) };
  } catch {
    return null;
  }
}

export function synthesizePersonalWalletProfile(
  userId: string,
  records: readonly PersonalSlotRecord[]
): PersonalWalletProfile {
  const sorted = [...records].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  let language: WalletLanguage | undefined;
  let locale: string | undefined;
  let voiceId: string | undefined;
  let responseMode: WalletResponseMode = 'mirror';
  let responseStyle: WalletResponseStyle = 'concise';
  let displayCurrency: string | undefined;
  let warnOnUnfamiliarAddress = true;
  let requireExplicitConfirmAboveCents: number | undefined;
  const blockedSet = new Map<string, string>();
  const communicationNotes = new Map<string, WalletCommunicationNote>();
  const contacts = new Map<string, WalletContactAlias>();
  const guardrails = new Map<string, WalletGuardrailEntry>();
  const activeSlotMemoryIds: Record<string, string> = {};

  for (const record of sorted) {
    const parsed = parseSlotRecord(record);
    if (!parsed) continue;
    const { slotKey, payload } = parsed;
    activeSlotMemoryIds[slotKey] = record.id;

    if (slotKey === 'pref:language' && typeof payload === 'string') {
      language = normalizeWalletLanguage(payload) ?? language;
      continue;
    }
    if (slotKey === 'pref:locale' && typeof payload === 'string') {
      locale = normalizeSupportedLocale(payload) ?? (payload.trim() || locale);
      continue;
    }
    if (slotKey === 'pref:voice_id') {
      if (typeof payload === 'string' && payload.trim()) {
        voiceId = payload.trim();
      } else if (payload === null) {
        voiceId = undefined;
      }
      continue;
    }
    if (slotKey === 'pref:response_mode' && typeof payload === 'string') {
      responseMode = normalizeResponseMode(payload) ?? responseMode;
      continue;
    }
    if (slotKey === 'pref:response_style' && typeof payload === 'string') {
      responseStyle = normalizeResponseStyle(payload) ?? responseStyle;
      continue;
    }
    if (slotKey === 'pref:display_currency' && typeof payload === 'string') {
      const code = payload.trim().toUpperCase();
      if (/^[A-Z]{3,4}$/.test(code)) {
        displayCurrency = code;
      }
      continue;
    }
    if (slotKey === 'pref:warn_unfamiliar' && typeof payload === 'boolean') {
      warnOnUnfamiliarAddress = payload;
      continue;
    }
    if (slotKey === 'pref:confirm_above_cents') {
      if (typeof payload === 'number' && Number.isFinite(payload) && payload > 0) {
        requireExplicitConfirmAboveCents = Math.round(payload);
      } else if (payload === null) {
        requireExplicitConfirmAboveCents = undefined;
      }
      continue;
    }
    if (slotKey.startsWith('comm_note:')) {
      const slug = slotKey.slice('comm_note:'.length);
      if (typeof payload === 'string' && payload.trim()) {
        communicationNotes.set(slug, {
          slug,
          note: payload.trim(),
          memoryId: record.id,
          updatedAt: record.updatedAt,
        });
      }
      continue;
    }
    if (slotKey.startsWith('block:')) {
      const slug = slotKey.slice('block:'.length);
      if (
        payload &&
        typeof payload === 'object' &&
        'term' in payload &&
        typeof (payload as { term?: unknown }).term === 'string'
      ) {
        const entry = payload as { term: string; active?: boolean };
        if (entry.active === false) {
          blockedSet.delete(slug);
        } else if (entry.term.trim()) {
          blockedSet.set(slug, entry.term.trim());
        }
      }
      continue;
    }
    if (slotKey.startsWith('guardrail:')) {
      const slug = slotKey.slice('guardrail:'.length);
      if (payload && typeof payload === 'object') {
        const raw = payload as { label?: unknown; rule?: unknown };
        if (typeof raw.rule === 'string' && raw.rule.trim()) {
          guardrails.set(slug, {
            slug,
            label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : slug,
            rule: raw.rule.trim(),
            memoryId: record.id,
            updatedAt: record.updatedAt,
          });
        }
      }
      continue;
    }
    if (slotKey.startsWith('contact:')) {
      const slug = slotKey.slice('contact:'.length);
      if (payload && typeof payload === 'object') {
        const raw = payload as Record<string, unknown>;
        const alias = typeof raw['alias'] === 'string' ? raw['alias'].trim() : '';
        const displayName =
          typeof raw['displayName'] === 'string' && raw['displayName'].trim()
            ? raw['displayName'].trim()
            : alias;
        const trustRaw = raw['trust'];
        const trust: WalletEntityTrust =
          trustRaw === 'watch' || trustRaw === 'blocked' ? trustRaw : 'trusted';
        if (alias) {
          contacts.set(slug, {
            slug,
            alias,
            displayName,
            trust,
            ...(typeof raw['bankDisplayName'] === 'string' && raw['bankDisplayName'].trim()
              ? { bankDisplayName: raw['bankDisplayName'].trim() }
              : {}),
            ...(typeof raw['destinationCity'] === 'string' && raw['destinationCity'].trim()
              ? { destinationCity: raw['destinationCity'].trim() }
              : {}),
            ...(typeof raw['stellarAddress'] === 'string' && raw['stellarAddress'].trim()
              ? { stellarAddress: raw['stellarAddress'].trim() }
              : {}),
            ...(typeof raw['arcAddress'] === 'string' && raw['arcAddress'].trim()
              ? { arcAddress: raw['arcAddress'].trim() }
              : {}),
            ...(typeof raw['federationHandle'] === 'string' && raw['federationHandle'].trim()
              ? { federationHandle: raw['federationHandle'].trim() }
              : {}),
            ...(typeof raw['sorobanDomain'] === 'string' && raw['sorobanDomain'].trim()
              ? { sorobanDomain: raw['sorobanDomain'].trim() }
              : {}),
            ...(typeof raw['notes'] === 'string' && raw['notes'].trim()
              ? { notes: raw['notes'].trim() }
              : {}),
            memoryId: record.id,
            updatedAt: record.updatedAt,
          });
        }
      }
    }
  }

  return {
    userId,
    ...(language ? { language } : {}),
    ...(locale ? { locale } : {}),
    ...(voiceId ? { voiceId } : {}),
    responseMode,
    responseStyle,
    ...(displayCurrency ? { displayCurrency } : {}),
    communicationNotes: Array.from(communicationNotes.values()),
    contacts: Array.from(contacts.values()),
    security: {
      warnOnUnfamiliarAddress,
      ...(requireExplicitConfirmAboveCents !== undefined
        ? { requireExplicitConfirmAboveCents }
        : {}),
      blockedTermsOrAddresses: Array.from(blockedSet.values()),
      guardrails: Array.from(guardrails.values()),
    },
    activeSlotMemoryIds,
    activeMemoryCount: Object.keys(activeSlotMemoryIds).length,
  };
}

export async function loadPersonalWalletProfile(
  store: PersonalWalletMemoryStore
): Promise<PersonalWalletProfile> {
  const records = await store.listActiveRecords();
  return synthesizePersonalWalletProfile(store.userId, records);
}

export async function updatePersonalWalletPreferences(
  store: PersonalWalletMemoryStore,
  patch: UpdateWalletPreferenceInput
): Promise<WalletPreferenceMutationResult> {
  const current = await loadPersonalWalletProfile(store);
  const updatedSlots: string[] = [];
  const supersededIds: string[] = [];

  async function writeSlot(
    slotKey: string,
    payload: unknown,
    summaryHint: string,
    kind: RustMemoryKind = 'preference'
  ): Promise<void> {
    const existingId = current.activeSlotMemoryIds[slotKey] ?? null;
    const content = encodeSlotContent(slotKey, payload, summaryHint);
    const outcome = await store.upsertSlotRecord({
      slotKey,
      content,
      kind,
      supersedesId: existingId,
    });
    updatedSlots.push(slotKey);
    if (outcome.supersededId) {
      supersededIds.push(outcome.supersededId);
    }
  }

  if (patch.language) {
    const lang = normalizeWalletLanguage(patch.language);
    if (lang) {
      await writeSlot(
        'pref:language',
        lang,
        `preferred language ${lang} for personal agent wallet replies`
      );
      if (!patch.locale) {
        const defaultLocale = DEFAULT_LOCALE_BY_LANGUAGE[lang];
        await writeSlot(
          'pref:locale',
          defaultLocale,
          `active regional locale ${defaultLocale} matching ${lang}`
        );
      }
    }
  }

  if (patch.locale && patch.locale.trim()) {
    const cleanLocale = normalizeSupportedLocale(patch.locale) ?? patch.locale.trim();
    await writeSlot(
      'pref:locale',
      cleanLocale,
      `regional locale setting ${cleanLocale} for formatting and language`
    );
    const inferredLang = normalizeWalletLanguage(cleanLocale);
    if (inferredLang && !patch.language) {
      await writeSlot(
        'pref:language',
        inferredLang,
        `preferred language ${inferredLang} derived from locale ${cleanLocale}`
      );
    }
  }

  if (patch.voiceId !== undefined) {
    const cleanVoice = patch.voiceId === null ? null : patch.voiceId.trim() || null;
    await writeSlot(
      'pref:voice_id',
      cleanVoice,
      cleanVoice
        ? `preferred audio voice ${cleanVoice}`
        : 'audio voice preference reset to locale default'
    );
  }

  if (patch.responseMode) {
    const mode = normalizeResponseMode(patch.responseMode);
    if (mode) {
      await writeSlot(
        'pref:response_mode',
        mode,
        `reply delivery channel preference ${mode} voice audio or text`
      );
    }
  }

  if (patch.responseStyle) {
    const style = normalizeResponseStyle(patch.responseStyle);
    if (style) {
      await writeSlot(
        'pref:response_style',
        style,
        `conversation tone and verbosity style ${style}`
      );
    }
  }

  if (patch.displayCurrency && patch.displayCurrency.trim()) {
    const code = patch.displayCurrency.trim().toUpperCase();
    if (/^[A-Z]{3,4}$/.test(code)) {
      await writeSlot(
        'pref:display_currency',
        code,
        `default fiat display currency ${code} for wallet summaries`
      );
    }
  }

  if (typeof patch.warnOnUnfamiliarAddress === 'boolean') {
    await writeSlot(
      'pref:warn_unfamiliar',
      patch.warnOnUnfamiliarAddress,
      `adversary unfamiliar address warning ${patch.warnOnUnfamiliarAddress ? 'enabled' : 'disabled'}`
    );
  }

  if (patch.requireExplicitConfirmAboveCents !== undefined) {
    const val =
      patch.requireExplicitConfirmAboveCents === null
        ? null
        : Math.max(100, Math.round(patch.requireExplicitConfirmAboveCents));
    await writeSlot(
      'pref:confirm_above_cents',
      val,
      val === null
        ? 'soft transfer warning threshold cleared'
        : `soft transfer warning threshold ${val} cents`
    );
  }

  if (patch.communicationNote && patch.communicationNote.trim()) {
    const note = patch.communicationNote.trim();
    const slug = toProfileSlug(note.slice(0, 32), 'comm');
    await writeSlot(`comm_note:${slug}`, note, `communication preference note ${slug}: ${note}`);
  }

  if (patch.guardrailRule && patch.guardrailRule.trim()) {
    const rule = patch.guardrailRule.trim();
    const label = patch.guardrailLabel?.trim() || rule.slice(0, 32);
    const slug = toProfileSlug(label, 'guardrail');
    await writeSlot(
      `guardrail:${slug}`,
      { label, rule },
      `adversary security guardrail ${slug}: ${label} ${rule}`,
      'procedure'
    );
  }

  if (patch.blockTermOrAddress && patch.blockTermOrAddress.trim()) {
    const term = patch.blockTermOrAddress.trim();
    const slug = toProfileSlug(term, 'blocked');
    await writeSlot(
      `block:${slug}`,
      { term, active: true },
      `blocked adversary term or address ${slug} ${term}`,
      'procedure'
    );
  }

  if (patch.unblockTermOrAddress && patch.unblockTermOrAddress.trim()) {
    const term = patch.unblockTermOrAddress.trim();
    const slug = toProfileSlug(term, 'blocked');
    await writeSlot(
      `block:${slug}`,
      { term, active: false },
      `unblocked term or address ${slug} ${term}`,
      'procedure'
    );
  }

  if (patch.removeSlotKey && patch.removeSlotKey.trim()) {
    const key = patch.removeSlotKey.trim().toLowerCase();
    const targetId = current.activeSlotMemoryIds[key];
    if (targetId) {
      await store.deleteRecord(targetId);
      updatedSlots.push(`deleted:${key}`);
    }
  }

  const profile = await loadPersonalWalletProfile(store);
  return { updatedSlots, supersededIds, profile };
}

export async function saveWalletContactAlias(
  store: PersonalWalletMemoryStore,
  input: SaveWalletContactInput
): Promise<{
  readonly contact: WalletContactAlias;
  readonly supersededId: string | null;
  readonly profile: PersonalWalletProfile;
}> {
  const alias = input.alias.trim();
  if (!alias) {
    throw new Error('Contact alias is required.');
  }
  const slug = toProfileSlug(alias, 'contact');
  const slotKey = `contact:${slug}`;
  const current = await loadPersonalWalletProfile(store);
  const existing = current.contacts.find((c) => c.slug === slug);
  const existingId = current.activeSlotMemoryIds[slotKey] ?? null;

  const displayName = input.displayName?.trim() || existing?.displayName || alias;
  const trust: WalletEntityTrust = input.trust ?? existing?.trust ?? 'trusted';
  const bankDisplayName = input.bankDisplayName?.trim() || existing?.bankDisplayName;
  const destinationCity = input.destinationCity?.trim() || existing?.destinationCity;
  const stellarAddress = input.stellarAddress?.trim() || existing?.stellarAddress;
  const arcAddress = input.arcAddress?.trim() || existing?.arcAddress;
  const federationHandle = input.federationHandle?.trim() || existing?.federationHandle;
  const sorobanDomain = input.sorobanDomain?.trim() || existing?.sorobanDomain;
  const notes = input.notes?.trim() || existing?.notes;

  const payload = {
    alias,
    displayName,
    trust,
    ...(bankDisplayName ? { bankDisplayName } : {}),
    ...(destinationCity ? { destinationCity } : {}),
    ...(stellarAddress ? { stellarAddress } : {}),
    ...(arcAddress ? { arcAddress } : {}),
    ...(federationHandle ? { federationHandle } : {}),
    ...(sorobanDomain ? { sorobanDomain } : {}),
    ...(notes ? { notes } : {}),
  };

  const hintParts = [
    `familiar wallet entity ${slug}`,
    alias,
    displayName,
    trust,
    bankDisplayName,
    destinationCity,
    stellarAddress,
    arcAddress,
    federationHandle,
    sorobanDomain,
  ].filter(Boolean);

  const outcome = await store.upsertSlotRecord({
    slotKey,
    content: encodeSlotContent(slotKey, payload, hintParts.join(' ')),
    kind: 'fact',
    supersedesId: existingId,
  });

  const savedContact: WalletContactAlias = {
    slug,
    alias,
    displayName,
    trust,
    ...(bankDisplayName ? { bankDisplayName } : {}),
    ...(destinationCity ? { destinationCity } : {}),
    ...(stellarAddress ? { stellarAddress } : {}),
    ...(arcAddress ? { arcAddress } : {}),
    ...(federationHandle ? { federationHandle } : {}),
    ...(sorobanDomain ? { sorobanDomain } : {}),
    ...(notes ? { notes } : {}),
    memoryId: outcome.memoryId,
    updatedAt: outcome.updatedAt,
  };

  if (store.syncContactGraph) {
    await store.syncContactGraph(savedContact).catch(() => {});
  }

  const profile = await loadPersonalWalletProfile(store);
  return {
    contact: savedContact,
    supersededId: outcome.supersededId,
    profile,
  };
}

function normalizeMatchToken(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function resolveContactFromProfile(
  profile: PersonalWalletProfile,
  candidateNameOrAddress: string
): WalletContactAlias | null {
  const needle = normalizeMatchToken(candidateNameOrAddress);
  if (!needle) return null;

  for (const contact of profile.contacts) {
    if (
      normalizeMatchToken(contact.alias) === needle ||
      normalizeMatchToken(contact.displayName) === needle ||
      (contact.stellarAddress && contact.stellarAddress.toLowerCase() === needle) ||
      (contact.arcAddress && contact.arcAddress.toLowerCase() === needle) ||
      (contact.federationHandle && contact.federationHandle.toLowerCase() === needle) ||
      (contact.sorobanDomain && contact.sorobanDomain.toLowerCase() === needle)
    ) {
      return contact;
    }
  }

  for (const contact of profile.contacts) {
    const aliasNorm = normalizeMatchToken(contact.alias);
    const displayNorm = normalizeMatchToken(contact.displayName);
    const fedNorm = contact.federationHandle ? contact.federationHandle.toLowerCase() : '';
    const domNorm = contact.sorobanDomain ? contact.sorobanDomain.toLowerCase() : '';
    if (
      (aliasNorm.length >= 3 && needle.includes(aliasNorm)) ||
      (displayNorm.length >= 3 && needle.includes(displayNorm)) ||
      (fedNorm.length >= 3 && needle.includes(fedNorm)) ||
      (domNorm.length >= 3 && needle.includes(domNorm))
    ) {
      return contact;
    }
  }

  return null;
}

export function evaluateTransferAgainstPersonalSecurity(
  profile: PersonalWalletProfile,
  transfer: {
    readonly recipientName?: string;
    readonly recipientAddress?: string;
    readonly handle?: string;
    readonly amountCents: number;
    readonly currency?: string;
    readonly memo?: string;
  },
  locale?: string
): TransferSecurityAssessment {
  const effectiveLocale = locale ?? profile.language ?? profile.locale;
  const resolvedLang = resolveLanguageCode(effectiveLocale, 'en');
  const securityMessages = getMessages(resolvedLang, 'en').security;
  const warnings: string[] = [];
  let blocked = false;

  const matchedContact =
    (transfer.handle ? resolveContactFromProfile(profile, transfer.handle) : null) ??
    (transfer.recipientAddress
      ? resolveContactFromProfile(profile, transfer.recipientAddress)
      : null) ??
    (transfer.recipientName ? resolveContactFromProfile(profile, transfer.recipientName) : null);

  if (matchedContact?.trust === 'blocked') {
    blocked = true;
    warnings.push(
      formatTemplate(securityMessages.blockedCounterparty, {
        alias: matchedContact.alias,
        displayName: matchedContact.displayName,
      })
    );
  } else if (matchedContact?.trust === 'watch') {
    warnings.push(
      formatTemplate(securityMessages.watchCounterparty, {
        alias: matchedContact.alias,
        displayName: matchedContact.displayName,
      })
    );
  }

  const combinedText = [
    transfer.recipientName,
    transfer.recipientAddress,
    transfer.handle,
    transfer.memo,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  for (const term of profile.security.blockedTermsOrAddresses) {
    if (term.trim() && combinedText.includes(term.trim().toLowerCase())) {
      blocked = true;
      warnings.push(formatTemplate(securityMessages.blockedTerm, { term }));
    }
  }

  const isTrustedFamiliar = matchedContact?.trust === 'trusted';
  const unfamiliarRecipient =
    profile.security.warnOnUnfamiliarAddress && !isTrustedFamiliar && !blocked;

  if (unfamiliarRecipient) {
    const target =
      transfer.handle ?? transfer.recipientAddress ?? transfer.recipientName ?? 'recipient';
    warnings.push(formatTemplate(securityMessages.unfamiliarRecipient, { target }));
  }

  if (
    profile.security.requireExplicitConfirmAboveCents !== undefined &&
    transfer.amountCents > profile.security.requireExplicitConfirmAboveCents
  ) {
    const limit = formatLocaleMoney(
      profile.security.requireExplicitConfirmAboveCents,
      transfer.currency ?? profile.displayCurrency ?? 'USD',
      LOCALE_CATALOG[resolvedLang].defaultLocale
    );
    warnings.push(formatTemplate(securityMessages.aboveThreshold, { limit }));
  }

  return {
    blocked,
    unfamiliarRecipient,
    matchedContact,
    warnings,
  };
}

interface LanguageTermMatcher {
  readonly code: WalletLanguage;
  readonly term: string;
  readonly nonLatin: boolean;
  readonly pattern?: RegExp;
}

const LATIN_ONLY_RE = /^[\p{Script=Latin}\s'-]+$/u;
const LANGUAGE_SWITCH_TRIGGER_RE =
  /(?:talk|speak|reply|answer|respond|switch|change|set|use|prefer|chat|write|habla|h[aá]blame|responde|contesta|cambia|idioma|language|fale|falar|responda|mude|mudar|말해|답해|언어|으로\s*(?:말|답)|로\s*(?:말|답)|話して|答えて|返信|言語|日本語で|说|回复|用中文|语言|تحدث|تكلم|أجب|رد|بالعربية|اللغة|parle|r[eé]ponds|langue|sprich|antworte|sprache|parla|lingua|говори|отвечай|язык|konu[sş]|dil|m[oó]w|j[eę]zyk|n[oó]i|ng[oô]n\s+ng[uữ]|bicara|bahasa|बोल|भाषा|பேச)/iu;
const EXPLICIT_LANGUAGE_CODE_RE =
  /(?:language|idioma|lang|언어|言語|语言|اللغة|langue|sprache|lingua|taal|язык|dil|j[eę]zyk|ng[oô]n\s+ng[uữ]|bahasa)\s*(?:to|a|para|en|em|in|=|:)?\s*([a-z]{2,3}(?:[-_][a-z]{2})?)(?![\p{L}\p{N}])/iu;

function escapeRegexLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripLatinDiacritics(raw: string): string {
  return raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const SUPPLEMENTARY_LANGUAGE_ALIASES: Readonly<Partial<Record<WalletLanguage, readonly string[]>>> =
  {
    ar: ['عربي', 'عربية'],
    ja: ['にほんご'],
    zh: ['汉语', '漢語'],
  };

const LANGUAGE_TERM_MATCHERS: readonly LanguageTermMatcher[] = (() => {
  const seen = new Set<string>();
  const items: LanguageTermMatcher[] = [];

  for (const code of SUPPORTED_LANGUAGE_CODES) {
    const entry = LOCALE_CATALOG[code];
    const extra = SUPPLEMENTARY_LANGUAGE_ALIASES[code] ?? [];
    const candidates = [entry.nativeName, entry.englishName, ...entry.aliases, ...extra];

    for (const rawCandidate of candidates) {
      const cleaned = rawCandidate.trim().toLowerCase();
      if (!cleaned) continue;
      const isLatin = LATIN_ONLY_RE.test(cleaned);
      if (isLatin && cleaned.length < 3) continue;
      if (!isLatin && cleaned.length < 2) continue;

      const forms = isLatin ? [cleaned, stripLatinDiacritics(cleaned)] : [cleaned];
      for (const form of forms) {
        const dedupeKey = `${code}:${form}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        if (isLatin) {
          items.push({
            code,
            term: form,
            nonLatin: false,
            pattern: new RegExp(
              `(?<![\\p{L}\\p{N}])${escapeRegexLiteral(form)}(?![\\p{L}\\p{N}])`,
              'iu'
            ),
          });
        } else {
          items.push({
            code,
            term: form,
            nonLatin: true,
          });
        }
      }
    }
  }

  return items.sort((a, b) => b.term.length - a.term.length);
})();

export function detectRequestedLanguageSwitch(message: string): WalletLanguage | undefined {
  const trimmed = message.trim();
  if (!trimmed) return undefined;

  const explicitCodeMatch = EXPLICIT_LANGUAGE_CODE_RE.exec(trimmed);
  if (explicitCodeMatch?.[1]) {
    const normalized = normalizeSupportedLanguage(explicitCodeMatch[1]);
    if (normalized) return normalized;
  }

  if (!LANGUAGE_SWITCH_TRIGGER_RE.test(trimmed)) {
    return undefined;
  }

  const lower = trimmed.toLowerCase();
  const asciiFolded = stripLatinDiacritics(lower);

  for (const matcher of LANGUAGE_TERM_MATCHERS) {
    if (matcher.nonLatin) {
      if (lower.includes(matcher.term)) {
        return matcher.code;
      }
    } else if (
      matcher.pattern &&
      (matcher.pattern.test(lower) || matcher.pattern.test(asciiFolded))
    ) {
      return matcher.code;
    }
  }

  return undefined;
}

export function parseNaturalPreferenceUpdate(message: string): Record<string, unknown> | null {
  const lower = message.toLowerCase();
  const patch: Record<string, unknown> = {};

  const requestedLanguage = detectRequestedLanguageSwitch(message);
  if (requestedLanguage) {
    patch['language'] = requestedLanguage;
  }

  const localeMatch = /\blocale\s*(?:to|=|:)?\s*([a-z]{2,3}[-_][a-z]{2})\b/i.exec(message);
  if (localeMatch?.[1]) {
    const normalizedLocale = normalizeSupportedLocale(localeMatch[1]);
    if (normalizedLocale) {
      patch['locale'] = normalizedLocale;
    }
  }

  if (
    /(?:always\s+(?:reply|answer|respond)\s+(?:with\s+|in\s+)?(?:voice|audio)|siempre\s+(?:resp[oó]nde|contesta)\w*\s+(?:con\s+|en\s+)?(?:audio|voz)|sempre\s+(?:responda|fale)\s+(?:com\s+|em\s+)?(?:[aá]udio|voz)|prefer\s+(?:voice|audio)|음성으로\s*(?:답|말)|보이스\s*노트|音声で(?:返信|答|話)|(?:رد|أجب)\s*(?:بالصوت|بصوت)|语音回复)/iu.test(
      message
    )
  ) {
    patch['responseMode'] = /\b(?:both|ambos|text\s+and\s+audio)\b/i.test(lower) ? 'both' : 'audio';
  } else if (
    /(?:only\s+text|text\s+only|solo\s+texto|sin\s+audio|apenas\s+texto|somente\s+texto|텍스트로만|テキストのみ|نص\s+فقط|بالنص\s+فقط)/iu.test(
      message
    )
  ) {
    patch['responseMode'] = 'text';
  } else if (/(?:mirror\s+mode|modo\s+espejo|modo\s+espelho)/iu.test(message)) {
    patch['responseMode'] = 'mirror';
  }

  if (
    /(?:block\s+(?:adversary|term|address|recipient)\s+|bloquea\s+(?:el\s+t[eé]rmino|la\s+direcci[oó]n)\s+|bloqueie\s+(?:o\s+termo|o\s+endere[cç]o)\s+)/iu.test(
      message
    )
  ) {
    const m =
      /(?:block\s+(?:adversary|term|address|recipient)\s+|bloquea\s+(?:el\s+t[eé]rmino|la\s+direcci[oó]n)\s+|bloqueie\s+(?:o\s+termo|o\s+endere[cç]o)\s+)([^\n.,!?]+)/iu.exec(
        message
      );
    if (m?.[1]?.trim()) {
      patch['blockTermOrAddress'] = m[1].trim();
    }
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

function sanitizeBalanceCurrencyCode(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (upper === 'USDC') return 'USD';
  if (upper === 'EURC') return 'EUR';
  return upper;
}

export function formatProfileSummaryReply(
  profile: PersonalWalletProfile,
  lang: WalletLanguage | undefined
): string {
  const effectiveLang = resolveLanguageCode(profile.language ?? lang, 'en');
  if (effectiveLang === 'ko') {
    return [
      `개인 지갑 설정 (${profile.locale ?? 'ko-KR'}):`,
      `- 언어: ${profile.language ?? 'auto'}`,
      `- 응답 방식: ${profile.responseMode} (${profile.responseStyle})`,
      `- 저장된 연락처: ${profile.contacts.length}개`,
      `- 낯선 주소 경고: ${profile.security.warnOnUnfamiliarAddress ? '켜짐' : '꺼짐'}`,
    ].join('\n');
  }
  if (effectiveLang === 'es') {
    return [
      `Tus preferencias de billetera personal (${profile.locale ?? 'es-EC'}):`,
      `- Idioma: ${profile.language ?? 'auto'}`,
      `- Modo de respuesta: ${profile.responseMode} (${profile.responseStyle})`,
      `- Contactos familiares: ${profile.contacts.length}`,
      `- Alerta en direcciones desconocidas: ${profile.security.warnOnUnfamiliarAddress ? 'activa' : 'inactiva'}`,
    ].join('\n');
  }
  if (effectiveLang === 'en') {
    return [
      `Your personal agent wallet preferences (${profile.locale ?? 'en-US'}):`,
      `- Language: ${profile.language ?? 'auto'}`,
      `- Reply mode: ${profile.responseMode} (${profile.responseStyle})`,
      `- Saved familiar contacts: ${profile.contacts.length}`,
      `- Warn on unfamiliar addresses: ${profile.security.warnOnUnfamiliarAddress ? 'on' : 'off'}`,
    ].join('\n');
  }
  const catalog = LOCALE_CATALOG[effectiveLang];
  const msgs = getMessages(effectiveLang, 'en');
  const activeLocale = profile.locale ?? catalog.defaultLocale;
  return [
    `${msgs.whatsapp.menu.sectionWallet} · ${catalog.nativeName} (${activeLocale}):`,
    `- ${msgs.web.languageLabel}: ${catalog.nativeName} (${effectiveLang})`,
    `- ${msgs.approval.rowDetails}: ${profile.responseMode} (${profile.responseStyle})`,
    `- ${msgs.whatsapp.approvalCards.fieldRecipient}: ${profile.contacts.length}`,
    `- ${msgs.approval.riskWarningTitle}: ${profile.security.warnOnUnfamiliarAddress ? 'on' : 'off'}`,
  ].join('\n');
}

export function formatPortfolioReply(
  portfolio: PortfolioBalanceSummary,
  spanish: boolean,
  language?: WalletLanguage
): string {
  const effectiveLang = resolveLanguageCode(language ?? (spanish ? 'es' : 'en'), 'en');
  const catalog = LOCALE_CATALOG[effectiveLang];
  const totalFormatted =
    effectiveLang === 'en'
      ? `${formatLocaleMoney(portfolio.totalDisplayUsdCents, 'USD', 'en-US')} USD`
      : formatLocaleMoney(portfolio.totalDisplayUsdCents, 'USD', catalog.defaultLocale);

  if (portfolio.balances.length === 0) {
    if (effectiveLang === 'ko') {
      return `현재 사용 가능한 잔액은 ${totalFormatted}입니다.`;
    }
    if (effectiveLang === 'es') {
      return `Tu saldo disponible actualmente es de ${totalFormatted}.`;
    }
    if (effectiveLang === 'en') {
      return `Your available balance is currently ${totalFormatted}.`;
    }
    const msgs = getMessages(effectiveLang, 'en');
    return `${msgs.whatsapp.menu.sectionWallet} · ${msgs.whatsapp.menu.rowBalanceTitle}: ${totalFormatted}`;
  }

  const lines = portfolio.balances.map(
    (entry) => `- ${sanitizeBalanceCurrencyCode(entry.currency)}: ${entry.formattedAmount}`
  );
  if (effectiveLang === 'ko') {
    return `현재 사용 가능한 총 잔액은 ${totalFormatted}입니다:\n${lines.join('\n')}`;
  }
  if (effectiveLang === 'es') {
    return `Tu saldo total disponible es de ${totalFormatted}:\n${lines.join('\n')}`;
  }
  if (effectiveLang === 'en') {
    return `Your total available balance is ${totalFormatted}:\n${lines.join('\n')}`;
  }
  const msgs = getMessages(effectiveLang, 'en');
  return `${msgs.whatsapp.menu.sectionWallet} · ${msgs.whatsapp.menu.rowBalanceTitle}: ${totalFormatted}\n${lines.join('\n')}`;
}

export function formatPersonalProfileForPrompt(
  profile: PersonalWalletProfile,
  contextPacket?: RustContextPacket | null
): string {
  const lines: string[] = [
    'PERSONAL AGENT WALLET PROFILE (from Rust MemoryBrainDO; honor these preferences over defaults, while never bypassing Face ID HITL approvals):',
  ];

  if (profile.language) {
    lines.push(`- preferred_language: ${profile.language}`);
  }
  if (profile.locale) {
    lines.push(`- preferred_locale: ${profile.locale}`);
  }
  if (profile.voiceId) {
    lines.push(`- preferred_voice_id: ${profile.voiceId}`);
  }
  lines.push(`- response_mode: ${profile.responseMode}`);
  lines.push(`- response_style: ${profile.responseStyle}`);
  if (profile.displayCurrency) {
    lines.push(`- preferred_display_currency: ${profile.displayCurrency}`);
  }
  lines.push(
    `- warn_on_unfamiliar_address: ${profile.security.warnOnUnfamiliarAddress ? 'true' : 'false'}`
  );
  if (profile.security.requireExplicitConfirmAboveCents !== undefined) {
    lines.push(
      `- personal_soft_limit_usd: $${(profile.security.requireExplicitConfirmAboveCents / 100).toFixed(2)}`
    );
  }
  if (profile.communicationNotes.length > 0) {
    lines.push(
      `- communication_notes: ${profile.communicationNotes.map((n) => n.note).join(' ; ')}`
    );
  }
  if (profile.contacts.length > 0) {
    const contactSummaries = profile.contacts.slice(0, 12).map((c) => {
      const details = [
        c.displayName !== c.alias ? c.displayName : null,
        c.bankDisplayName,
        c.destinationCity,
        c.stellarAddress,
        c.arcAddress,
        c.federationHandle,
        c.sorobanDomain,
        `trust=${c.trust}`,
      ]
        .filter(Boolean)
        .join(', ');
      return `${c.alias} (${details})`;
    });
    lines.push(`- familiar_contacts_and_addresses: ${contactSummaries.join(' | ')}`);
  }
  if (profile.security.blockedTermsOrAddresses.length > 0) {
    lines.push(
      `- blocked_adversary_terms_or_addresses: ${profile.security.blockedTermsOrAddresses.join(', ')}`
    );
  }
  if (profile.security.guardrails.length > 0) {
    lines.push(
      `- personal_security_guardrails: ${profile.security.guardrails.map((g) => `${g.label}: ${g.rule}`).join(' ; ')}`
    );
  }
  if (contextPacket && contextPacket.rendered_context.trim().length > 0) {
    const nonSlotLines = contextPacket.items
      .filter((item) => !item.rendered_text.includes('wp_slot '))
      .slice(0, 4)
      .map((item) => item.rendered_text);
    if (nonSlotLines.length > 0) {
      lines.push(`- account_memory_recalls: ${nonSlotLines.join(' | ')}`);
    }
  }

  return lines.join('\n');
}

export function createRustPersonalWalletStore(
  client: RustMemoryClient,
  options: {
    readonly userId: string;
    readonly workspaceId?: string;
    readonly nowSecs?: () => number;
  }
): PersonalWalletMemoryStore {
  const safeUserId = sanitizeMemoryIdentifier(options.userId, 'usr_default');
  const scope: RustScopeKey = { kind: 'personal', user_id: safeUserId };
  const viewer = buildRustViewerPrincipal({
    actorId: safeUserId,
    workspaceId: options.workspaceId,
    role: 'owner',
  });
  const nowSecsFn = options.nowSecs ?? (() => Math.floor(Date.now() / 1000));

  return {
    userId: safeUserId,

    async listActiveRecords() {
      const hits = await client.queryMemories({
        viewer,
        scope,
        query: 'wp_slot pref language locale response_mode contact guardrail block comm_note',
        limit: 64,
        reinforce: false,
        now_secs: nowSecsFn(),
      });
      return hits
        .filter((hit) => hit.memory.content.startsWith('wp_slot '))
        .map((hit) => toPersonalSlotRecord(hit.memory));
    },

    async upsertSlotRecord({ content, kind, supersedesId }) {
      const nowSecs = nowSecsFn();
      const hasSupersededTarget = typeof supersedesId === 'string' && supersedesId.length > 0;
      const outcome = await client.storeMemory({
        scope,
        visibility: 'standard',
        kind: hasSupersededTarget ? 'correction' : kind,
        content,
        confidence: 1.0,
        salience: 1.0,
        is_owner_correction: hasSupersededTarget,
        supersedes_id: hasSupersededTarget ? supersedesId : null,
        now_secs: nowSecs,
      });

      if (outcome.status === 'created') {
        return {
          memoryId: outcome.memory.id,
          supersededId: null,
          updatedAt: new Date(outcome.memory.updated_at_secs * 1000).toISOString(),
        };
      }
      if (outcome.status === 'corrected') {
        return {
          memoryId: outcome.memory.id,
          supersededId: outcome.superseded_id,
          updatedAt: new Date(outcome.memory.updated_at_secs * 1000).toISOString(),
        };
      }
      if (outcome.status === 'deduplicated') {
        return {
          memoryId: outcome.existing_id,
          supersededId: null,
          updatedAt: new Date(nowSecs * 1000).toISOString(),
        };
      }
      throw new Error(`Rust memory rejected wallet preference write: ${outcome.reason}`);
    },

    async deleteRecord(memoryId) {
      const res = await client.deleteMemory({ viewer, scope, memory_id: memoryId });
      return res.deleted;
    },

    async syncContactGraph(contact) {
      const userNodeId = `user:${safeUserId}`;
      const contactNodeId = `contact:${contact.slug}`;
      const nodes: RustGraphNode[] = [
        {
          id: userNodeId,
          scope,
          entity_type: 'wallet_owner',
          canonical_name: safeUserId,
        },
        {
          id: contactNodeId,
          scope,
          entity_type: contact.trust === 'blocked' ? 'blocked_entity' : 'contact',
          canonical_name: contact.displayName,
        },
      ];

      const relation =
        contact.trust === 'blocked'
          ? 'adversary_blocked'
          : contact.trust === 'watch'
            ? 'adversary_watch'
            : 'trusted_contact';

      const edges: RustGraphEdge[] = [
        {
          id: `edge:${userNodeId}:${contactNodeId}:${relation}`,
          scope,
          from_id: userNodeId,
          to_id: contactNodeId,
          relation,
          weight: contact.trust === 'trusted' ? 1.0 : 0.9,
          confidence: 1.0,
        },
      ];

      if (contact.stellarAddress) {
        const addrNodeId = `stellar:${contact.stellarAddress}`;
        nodes.push({
          id: addrNodeId,
          scope,
          entity_type: 'stellar_address',
          canonical_name: contact.stellarAddress,
        });
        edges.push({
          id: `edge:${contactNodeId}:${addrNodeId}`,
          scope,
          from_id: contactNodeId,
          to_id: addrNodeId,
          relation: 'uses_stellar_address',
          weight: 1.0,
          confidence: 1.0,
        });
      }

      if (contact.bankDisplayName) {
        const bankNodeId = `bank:${toProfileSlug(contact.bankDisplayName, 'bank')}`;
        nodes.push({
          id: bankNodeId,
          scope,
          entity_type: 'bank',
          canonical_name: contact.bankDisplayName,
        });
        edges.push({
          id: `edge:${contactNodeId}:${bankNodeId}`,
          scope,
          from_id: contactNodeId,
          to_id: bankNodeId,
          relation: 'uses_bank',
          weight: 1.0,
          confidence: 1.0,
        });
      }

      await client.traverseGraph({
        viewer,
        scope,
        upsert_nodes: nodes,
        upsert_edges: edges,
        operation: 'neighborhood',
        start_node: userNodeId,
        max_hops: 2,
      });
    },

    async getTurnContextPacket(query) {
      return client
        .buildContextPacket({
          viewer,
          scope,
          query,
          budget: { max_tokens: 400, max_bytes: 2_048, max_items: 6 },
        })
        .catch(() => null);
    },

    async consolidate() {
      const report = await client.runDreamcycle({ scope, now_secs: nowSecsFn() });
      return { ...report };
    },
  };
}

function toPersonalSlotRecord(mem: RustMemoryRecord): PersonalSlotRecord {
  return {
    id: mem.id,
    content: mem.content,
    updatedAt: new Date(mem.updated_at_secs * 1000).toISOString(),
    isOwnerCorrection: mem.is_owner_correction,
  };
}

const IN_MEMORY_PERSONAL_SLOTS = new Map<
  string,
  Map<string, PersonalSlotRecord & { supersededBy?: string }>
>();
let inMemorySlotSeq = 0;

export function clearInMemoryPersonalWalletProfiles(): void {
  IN_MEMORY_PERSONAL_SLOTS.clear();
  inMemorySlotSeq = 0;
}

export function createInMemoryPersonalWalletStore(userId: string): PersonalWalletMemoryStore {
  const safeUserId = sanitizeMemoryIdentifier(userId, 'usr_default');

  function getBucket(): Map<string, PersonalSlotRecord & { supersededBy?: string }> {
    let bucket = IN_MEMORY_PERSONAL_SLOTS.get(safeUserId);
    if (!bucket) {
      bucket = new Map();
      IN_MEMORY_PERSONAL_SLOTS.set(safeUserId, bucket);
    }
    return bucket;
  }

  return {
    userId: safeUserId,

    async listActiveRecords() {
      return Array.from(getBucket().values()).filter((rec) => !rec.supersededBy);
    },

    async upsertSlotRecord({ content, supersedesId }) {
      const bucket = getBucket();
      inMemorySlotSeq += 1;
      const newId = `pmem_${safeUserId}_${inMemorySlotSeq}`;
      const updatedAt = new Date(Date.now() + inMemorySlotSeq).toISOString();
      let actualSuperseded: string | null = null;
      if (supersedesId) {
        const old = bucket.get(supersedesId);
        if (old && !old.supersededBy) {
          old.supersededBy = newId;
          actualSuperseded = supersedesId;
        }
      }
      bucket.set(newId, {
        id: newId,
        content,
        updatedAt,
        isOwnerCorrection: Boolean(actualSuperseded),
      });
      return { memoryId: newId, supersededId: actualSuperseded, updatedAt };
    },

    async deleteRecord(memoryId) {
      return getBucket().delete(memoryId);
    },
  };
}

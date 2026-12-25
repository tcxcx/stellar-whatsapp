import {
  CANONICAL_TOOL_CATALOG,
  type CanonicalToolDescriptor,
  isKnownToolset,
  type KnownToolset,
  searchCanonicalCatalog,
} from '@stellar-whatsapp/harness';
import { formatTemplate, getMessages, resolveLanguageCode } from '@stellar-whatsapp/i18n';
import {
  assessStellarCounterpartyRisk,
  type StellarCounterpartyRiskAssessment,
  type StellarCounterpartyRiskLevel,
  type StellarRavenKnowledgeProvider,
} from '@stellar-whatsapp/stellar-raven';
import {
  detectHandleAddressChange,
  type ExplainedStellarTransaction,
  getStellarNetworkContracts,
  type HandleAddressChangeResult,
  isStellarHandle,
  type ResolvedStellarHandle,
  resolveStellarHandle,
  type StellarNetwork,
  type StellarPathAsset,
} from '@stellar-whatsapp/wallet-stellar';
import {
  evaluateTransferAgainstPersonalSecurity,
  type PersonalWalletProfile,
  resolveContactFromProfile,
  type TransferSecurityAssessment,
  type WalletContactAlias,
} from './wallet-profile';

export type IntelligenceCatalogDescriptor = CanonicalToolDescriptor;

export const INTELLIGENCE_CATALOG_DESCRIPTORS: readonly IntelligenceCatalogDescriptor[] =
  CANONICAL_TOOL_CATALOG;

export interface SearchIntelligenceCatalogInput {
  readonly query: string;
  readonly toolsets?: readonly string[];
  readonly readOnly?: boolean;
  readonly limit?: number;
}

export function searchIntelligenceCatalog(
  input: SearchIntelligenceCatalogInput
): Array<IntelligenceCatalogDescriptor & { readonly score: number }> {
  const rawToolsets = input.toolsets;
  let validToolsets: KnownToolset[] | undefined;

  if (rawToolsets && rawToolsets.length > 0) {
    validToolsets = rawToolsets.filter((value): value is KnownToolset => isKnownToolset(value));
    if (validToolsets.length === 0) {
      return [];
    }
  }

  return searchCanonicalCatalog(INTELLIGENCE_CATALOG_DESCRIPTORS, {
    query: input.query,
    ...(validToolsets ? { toolsets: validToolsets } : {}),
    readOnly: input.readOnly,
    limit: input.limit,
  });
}

export const STELLAR_HANDLE_TOKEN_RE =
  /(?:^|[\s,(])([^\s*@,()]+\*[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.xlm)(?=$|[\s,!?);:])/iu;

export const STELLAR_TX_HASH_RE = /\b([0-9a-fA-F]{64})\b/;

const DIRECT_COUNTERPARTY_ADDRESS_RE = /^(?:[GC][A-Z2-7]{55}|0x[a-fA-F0-9]{40})$/;

export function resolveScopedStellarEndpoints(input: {
  readonly network: StellarNetwork;
  readonly defaultNetwork: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
}): { readonly sorobanRpcUrl?: string; readonly horizonUrl?: string } {
  if (input.network === input.defaultNetwork) {
    return {
      ...(input.sorobanRpcUrl ? { sorobanRpcUrl: input.sorobanRpcUrl } : {}),
      ...(input.horizonUrl ? { horizonUrl: input.horizonUrl } : {}),
    };
  }
  const net = getStellarNetworkContracts(input.network);
  return {
    ...(input.sorobanRpcUrl ? { sorobanRpcUrl: net.sorobanRpcUrl } : {}),
    ...(input.horizonUrl ? { horizonUrl: net.horizonUrl } : {}),
  };
}

const RISK_LEVEL_RANK: Readonly<Record<StellarCounterpartyRiskLevel, number>> = {
  low: 0,
  medium: 1,
  high: 2,
};

function maxRiskLevel(
  a: StellarCounterpartyRiskLevel,
  b: StellarCounterpartyRiskLevel
): StellarCounterpartyRiskLevel {
  return RISK_LEVEL_RANK[b] > RISK_LEVEL_RANK[a] ? b : a;
}

const RAVEN_WARNING_DETAILS: Readonly<Record<string, string>> = {
  secret_material_detected: 'sensitive secret material was detected in the recipient field',
  unrecognized_address_format: 'destination format could not be verified',
  unfunded_account: 'destination account has no prior on-chain activity',
  vulnerable_contract_wasm: 'destination contract matched a known vulnerable implementation',
  contract_not_deployed: 'destination contract is not deployed on this network',
  unverified_contract_wasm: 'destination contract code is unverified',
  raven_advisory_flagged: 'security advisory matched this counterparty',
};

export function extractStellarHandleFromText(text: string): string | undefined {
  const match = STELLAR_HANDLE_TOKEN_RE.exec(text);
  const candidate = match?.[1]?.trim();
  if (!candidate || !isStellarHandle(candidate)) return undefined;
  return candidate;
}

export function resolveStellarNetworkArg(raw: unknown, fallback: StellarNetwork): StellarNetwork {
  if (raw === 'stellar-mainnet' || raw === 'mainnet' || raw === 'public') {
    return 'stellar-mainnet';
  }
  if (raw === 'stellar-testnet' || raw === 'testnet') {
    return 'stellar-testnet';
  }
  return fallback;
}

export function normalizeStellarPathAsset(raw: unknown): StellarPathAsset | undefined {
  if (typeof raw !== 'string') return undefined;
  const upper = raw.trim().toUpperCase();
  if (upper === 'USDC' || upper === 'USD') return 'USDC';
  if (upper === 'EURC' || upper === 'EUR') return 'EURC';
  if (upper === 'XLM') return 'XLM';
  return undefined;
}

export function formatRavenRiskWarnings(
  assessment: StellarCounterpartyRiskAssessment,
  locale: string,
  options?: { readonly includeUnknownFormat?: boolean }
): readonly string[] {
  const secMsgs = getMessages(resolveLanguageCode(locale, 'en'), 'en').security;
  const out: string[] = [];

  for (const code of assessment.warnings) {
    if (code === 'unrecognized_address_format' && options?.includeUnknownFormat === false) {
      continue;
    }
    if (
      code === 'horizon_unavailable' ||
      code === 'soroban_rpc_unavailable' ||
      code === 'contract_inspection_unavailable'
    ) {
      continue;
    }
    const baseDetail = RAVEN_WARNING_DETAILS[code];
    if (!baseDetail) continue;
    const detail =
      code === 'raven_advisory_flagged' && assessment.ravenSummary
        ? `${baseDetail} (${assessment.ravenSummary.slice(0, 160)})`
        : baseDetail;
    out.push(formatTemplate(secMsgs.ravenRiskWarning, { detail }));
  }

  return out;
}

export interface ScreenStellarCounterpartyInput {
  readonly profile: PersonalWalletProfile | null;
  readonly address?: string;
  readonly handle?: string;
  readonly counterparty?: string;
  readonly amountCents: number;
  readonly currency?: string;
  readonly memo?: string;
  readonly locale: string;
  readonly network: StellarNetwork;
  readonly runRavenWhenNoAddress?: boolean;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly ravenToken?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface ScreenStellarCounterpartyResult {
  readonly blocked: boolean;
  readonly riskLevel: StellarCounterpartyRiskLevel;
  readonly resolvedAddress?: string;
  readonly handle?: string;
  readonly matchedContact: WalletContactAlias | null;
  readonly resolvedHandle?: ResolvedStellarHandle;
  readonly handleChange?: HandleAddressChangeResult;
  readonly personalSecurity: TransferSecurityAssessment | null;
  readonly riskAssessment?: StellarCounterpartyRiskAssessment;
  readonly securityWarnings: readonly string[];
}

export async function screenStellarCounterparty(
  input: ScreenStellarCounterpartyInput
): Promise<ScreenStellarCounterpartyResult> {
  const resolvedLang = resolveLanguageCode(input.locale, 'en');
  const secMsgs = getMessages(resolvedLang, 'en').security;

  const rawAddress = input.address?.trim() || undefined;
  const rawCounterparty = input.counterparty?.trim() || undefined;
  const explicitHandle = input.handle?.trim() || undefined;

  const detectedHandle =
    (explicitHandle && isStellarHandle(explicitHandle) ? explicitHandle : undefined) ??
    (rawAddress && isStellarHandle(rawAddress) ? rawAddress : undefined) ??
    (rawCounterparty && isStellarHandle(rawCounterparty) ? rawCounterparty : undefined);

  let effectiveAddress =
    (rawAddress && !isStellarHandle(rawAddress) ? rawAddress : undefined) ??
    (rawCounterparty && DIRECT_COUNTERPARTY_ADDRESS_RE.test(rawCounterparty)
      ? rawCounterparty
      : undefined);
  let resolvedHandle: ResolvedStellarHandle | undefined;
  let handleChange: HandleAddressChangeResult | undefined;
  const securityWarnings: string[] = [];
  let riskLevel: StellarCounterpartyRiskLevel = 'low';

  const savedContactByHandleOrInput = input.profile
    ? ((detectedHandle ? resolveContactFromProfile(input.profile, detectedHandle) : null) ??
      (effectiveAddress ? resolveContactFromProfile(input.profile, effectiveAddress) : null) ??
      (rawCounterparty ? resolveContactFromProfile(input.profile, rawCounterparty) : null))
    : null;

  if (detectedHandle) {
    resolvedHandle = await resolveStellarHandle({
      handle: detectedHandle,
      network: input.network,
      ...(input.sorobanRpcUrl ? { sorobanRpcUrl: input.sorobanRpcUrl } : {}),
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });

    if (resolvedHandle.ok) {
      if (!effectiveAddress) {
        effectiveAddress = resolvedHandle.accountId;
      }
      handleChange = detectHandleAddressChange({
        handle: resolvedHandle.handle,
        previousAddress: savedContactByHandleOrInput?.stellarAddress,
        resolvedAddress: resolvedHandle.accountId,
      });
      if (handleChange.changed) {
        riskLevel = maxRiskLevel(riskLevel, 'high');
        securityWarnings.push(
          formatTemplate(secMsgs.handleChangedWarning, { handle: handleChange.handle })
        );
      }
    } else {
      riskLevel = maxRiskLevel(riskLevel, 'medium');
      securityWarnings.push(
        formatTemplate(secMsgs.ravenRiskWarning, {
          detail: `${detectedHandle} (${resolvedHandle.reason})`,
        })
      );
    }
  }

  const personalSecurity = input.profile
    ? evaluateTransferAgainstPersonalSecurity(
        input.profile,
        {
          recipientName: rawCounterparty,
          recipientAddress: effectiveAddress,
          handle: detectedHandle,
          amountCents: input.amountCents,
          currency: input.currency,
          memo: input.memo,
        },
        resolvedLang
      )
    : null;

  const matchedContact = personalSecurity?.matchedContact ?? savedContactByHandleOrInput;
  const blocked = Boolean(personalSecurity?.blocked);

  if (personalSecurity) {
    for (const warning of personalSecurity.warnings) {
      if (!securityWarnings.includes(warning)) {
        securityWarnings.push(warning);
      }
    }
    if (personalSecurity.blocked) {
      riskLevel = maxRiskLevel(riskLevel, 'high');
    } else if (personalSecurity.unfamiliarRecipient || personalSecurity.warnings.length > 0) {
      riskLevel = maxRiskLevel(riskLevel, 'medium');
    }
  }

  let riskAssessment: StellarCounterpartyRiskAssessment | undefined;
  const hasAddressOrHandle = Boolean(effectiveAddress || detectedHandle);

  if (hasAddressOrHandle || input.runRavenWhenNoAddress) {
    riskAssessment = await assessStellarCounterpartyRisk({
      ...(effectiveAddress ? { address: effectiveAddress } : {}),
      ...(detectedHandle ? { handle: detectedHandle } : {}),
      ...(rawCounterparty ? { counterpartyLabel: rawCounterparty } : {}),
      network: input.network,
      ...(input.sorobanRpcUrl ? { sorobanRpcUrl: input.sorobanRpcUrl } : {}),
      ...(input.horizonUrl ? { horizonUrl: input.horizonUrl } : {}),
      ...(input.ravenProvider !== undefined ? { ravenProvider: input.ravenProvider } : {}),
      ...(input.ravenToken ? { ravenToken: input.ravenToken } : {}),
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });

    if (hasAddressOrHandle || riskAssessment.riskLevel === 'high') {
      riskLevel = maxRiskLevel(riskLevel, riskAssessment.riskLevel);
    }

    const ravenWarnings = formatRavenRiskWarnings(riskAssessment, resolvedLang, {
      includeUnknownFormat: hasAddressOrHandle,
    });
    for (const warning of ravenWarnings) {
      if (!securityWarnings.includes(warning)) {
        securityWarnings.push(warning);
      }
    }
  }

  return {
    blocked,
    riskLevel,
    ...(effectiveAddress ? { resolvedAddress: effectiveAddress } : {}),
    ...(detectedHandle ? { handle: detectedHandle } : {}),
    matchedContact,
    ...(resolvedHandle ? { resolvedHandle } : {}),
    ...(handleChange ? { handleChange } : {}),
    personalSecurity,
    ...(riskAssessment ? { riskAssessment } : {}),
    securityWarnings,
  };
}

function sanitizePlainLanguageAmount(raw: string | undefined): string {
  if (!raw) return 'funds';
  return raw
    .replace(/\bUSDC\b/gi, 'USD')
    .replace(/\bEURC\b/gi, 'EUR')
    .replace(/\bXLM\b/gi, 'Stellar lumens');
}

function sanitizePlainLanguageCounterparty(
  raw: string | undefined,
  profile: PersonalWalletProfile | null
): string {
  if (!raw) return 'another account';
  if (profile) {
    const contact = resolveContactFromProfile(profile, raw);
    if (contact) return contact.displayName;
  }
  if (/^[GC][A-Z2-7]{55}$/.test(raw) || /^0x[a-fA-F0-9]{40}$/.test(raw)) {
    return `account ending in ${raw.slice(-4)}`;
  }
  return raw;
}

export function formatExplainedTransactionReply(
  explained: ExplainedStellarTransaction,
  locale: string,
  profile: PersonalWalletProfile | null = null
): { readonly title: string; readonly explanation: string } {
  const stellarMsgs = getMessages(resolveLanguageCode(locale, 'en'), 'en').stellar;

  if (!explained.found) {
    const shortHash =
      explained.txHash.length > 12 ? explained.txHash.slice(0, 12) : explained.txHash;
    return {
      title: stellarMsgs.txExplainedTitle,
      explanation: formatTemplate(stellarMsgs.txNotFound, { hash: shortHash }),
    };
  }

  const amount = sanitizePlainLanguageAmount(explained.amountDisplay);
  const counterparty = sanitizePlainLanguageCounterparty(explained.counterparty, profile);
  const status = explained.status;

  if (explained.kind === 'sent') {
    return {
      title: stellarMsgs.txExplainedTitle,
      explanation: formatTemplate(stellarMsgs.txExplainedSent, {
        amount,
        counterparty,
        status,
      }),
    };
  }

  if (explained.kind === 'received') {
    return {
      title: stellarMsgs.txExplainedTitle,
      explanation: formatTemplate(stellarMsgs.txExplainedReceived, {
        amount,
        counterparty,
        status,
      }),
    };
  }

  if (explained.kind === 'swap') {
    const [rawFrom, rawTo] = (explained.amountDisplay ?? '').split('->').map((part) => part.trim());
    return {
      title: stellarMsgs.txExplainedTitle,
      explanation: formatTemplate(stellarMsgs.txExplainedSwap, {
        fromAmount: sanitizePlainLanguageAmount(rawFrom || explained.amountDisplay),
        toAmount: sanitizePlainLanguageAmount(rawTo || explained.asset),
        status,
      }),
    };
  }

  return {
    title: stellarMsgs.txExplainedTitle,
    explanation: formatTemplate(stellarMsgs.txExplainedContract, {
      action: explained.amountDisplay
        ? sanitizePlainLanguageAmount(explained.amountDisplay)
        : 'wallet update',
      status,
    }),
  };
}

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

export interface IntelligenceCatalogDescriptor {
  readonly name: string;
  readonly toolset: 'whatsapp' | 'approvals' | 'memory' | 'session';
  readonly readOnly: boolean;
  readonly description: string;
}

export const INTELLIGENCE_CATALOG_DESCRIPTORS: readonly IntelligenceCatalogDescriptor[] = [
  {
    name: 'whatsapp.list_threads',
    toolset: 'whatsapp',
    readOnly: true,
    description: 'List linked WhatsApp threads and identities for the workspace.',
  },
  {
    name: 'whatsapp.list_items',
    toolset: 'whatsapp',
    readOnly: true,
    description: 'List workspace WhatsApp payment requests and message drafts.',
  },
  {
    name: 'whatsapp.get_summary',
    toolset: 'whatsapp',
    readOnly: true,
    description: 'Aggregate workspace linked WhatsApp threads, items, and pending approvals.',
  },
  {
    name: 'whatsapp.get_wallet',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'Get customer Pasillo wallet account details, Stellar smart account deposit address (C...), Arc address (0x...), explorer URLs, deployment status, and funding/receive info.',
  },
  {
    name: 'whatsapp.get_balance',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'Read customer multicurrency wallet balances (USD, EUR, etc.) and account summary.',
  },
  {
    name: 'whatsapp.draft_message',
    toolset: 'whatsapp',
    readOnly: false,
    description: 'Create a non-sending WhatsApp message draft item.',
  },
  {
    name: 'whatsapp.stage_transfer',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Stage a remittance or Stellar payment over WhatsApp for HITL biometric approval. Args: amountCents (or amount), currency, recipientDisplayName, bankDisplayName?, destinationCity?, recipientAddress?, handle?, kind?.',
  },
  {
    name: 'whatsapp.stage_fx_convert',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Stage a multicurrency FX conversion (e.g. USD to EUR/MXN) for HITL biometric approval. Args: amountCents (or amount), fromCurrency, toCurrency.',
  },
  {
    name: 'whatsapp.stage_outbound',
    toolset: 'whatsapp',
    readOnly: false,
    description: 'Stage an outbound WhatsApp Cloud API message for HITL approval.',
  },
  {
    name: 'wallet.screen_counterparty',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'Screen a Stellar address, handle, or recipient against personal security policy, saved handles, and Stellar Raven counterparty risk intelligence. Args: address?, handle?, counterparty?, amountCents?, currency?, memo?.',
  },
  {
    name: 'wallet.explain_activity',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'Look up a Stellar transaction hash and return a localized 2-sentence plain-language explanation with zero crypto jargon. Args: txHash, accountAddress?, network?.',
  },
  {
    name: 'wallet.resolve_handle',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'Resolve a Stellar SEP-2 federation handle (name*domain) or Soroban .xlm domain and flag if the destination changed from a saved contact. Args: handle, network?.',
  },
  {
    name: 'wallet.discover_anchors',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'List verified Stellar SEP-24 cash-in/cash-out anchors and optionally inspect a live anchor domain stellar.toml and SEP-24 capabilities. Args: network?, domain?.',
  },
  {
    name: 'wallet.list_savings_vaults',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'List pinned Stellar savings vaults (DeFindex, Blend) with estimated APY and the customer active savings positions. Args: network?.',
  },
  {
    name: 'wallet.get_spending_policy',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'Read the customer on-chain spending limit policy and personal Rust memory security policy.',
  },
  {
    name: 'wallet.list_guardians',
    toolset: 'whatsapp',
    readOnly: true,
    description: 'List configured social recovery guardians for the customer passkey wallet.',
  },
  {
    name: 'wallet.list_payment_links',
    toolset: 'whatsapp',
    readOnly: true,
    description: 'List claimable payment links and payment requests created by the customer.',
  },
  {
    name: 'wallet.list_rate_alerts',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'List FX rate alerts configured for the customer. Args: status?, baseCurrency?, quoteCurrency?.',
  },
  {
    name: 'wallet.quote_stellar_fx',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'Quote a live Stellar-native DEX path payment for supported Stellar pairs (USDC, XLM, EURC). Args: sourceAsset, destinationAsset, sourceAmount (or amountCents), network?.',
  },
  {
    name: 'wallet.stage_payment_link',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Stage a claimable payment link or payment request for Face ID approval. Args: kind?, amountCents (or amount), currency?, recipientName?.',
  },
  {
    name: 'wallet.stage_spending_limit',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Stage an on-chain spending policy update for Face ID approval. Args: dailyLimitCents, singleTxLimitCents?, currency?.',
  },
  {
    name: 'wallet.stage_guardian',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Stage adding a social recovery guardian for Face ID approval. Args: guardianLabel, guardianWaId?, signerKey, threshold?.',
  },
  {
    name: 'wallet.stage_recovery_request',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Stage a timelocked passkey wallet recovery request (timelockSeconds >= 86400) for HITL approval. Args: reason, guardianApprovals?, timelockSeconds?.',
  },
  {
    name: 'wallet.stage_anchor_cashout',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Stage a Stellar SEP-24 anchor cash-out session for Face ID approval. Args: anchorDomain, amountCents (or amount), currency?, destinationCity?.',
  },
  {
    name: 'wallet.stage_savings_deposit',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Stage a deposit into a pinned Stellar savings vault (DeFindex or Blend) for Face ID approval. Args: vaultId, amountCents (or amount), currency?, network?.',
  },
  {
    name: 'wallet.stage_savings_withdraw',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Stage a withdrawal from a pinned Stellar savings vault for Face ID approval. Args: vaultId, amountCents (or amount), currency?, network?.',
  },
  {
    name: 'wallet.set_rate_alert',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Save an FX rate alert in the store and persist a summary note in personal wallet memory. Args: baseCurrency, quoteCurrency, direction, targetRate (or targetRateMicros).',
  },
  {
    name: 'approvals.list_pending',
    toolset: 'approvals',
    readOnly: true,
    description: 'List pending workspace approvals.',
  },
  {
    name: 'approvals.get_status',
    toolset: 'approvals',
    readOnly: true,
    description: 'Check one approval record status.',
  },
  {
    name: 'approvals.cancel_own',
    toolset: 'approvals',
    readOnly: false,
    description: 'Cancel a pending approval you created.',
  },
  {
    name: 'memory.recall',
    toolset: 'memory',
    readOnly: true,
    description: 'Recall scoped memories.',
  },
  {
    name: 'memory.remember',
    toolset: 'memory',
    readOnly: false,
    description: 'Store scoped memory.',
  },
  {
    name: 'wallet.get_preferences',
    toolset: 'memory',
    readOnly: true,
    description:
      'Read the user personal agent wallet profile (language, locale, voice/text reply mode, tone, familiar contacts/addresses, and adversary security guardrails) from Rust memory.',
  },
  {
    name: 'wallet.set_preference',
    toolset: 'memory',
    readOnly: false,
    description:
      'Update personal agent wallet preferences in Rust memory with owner-correction superseding. Args: language?, locale?, responseMode?, responseStyle?, displayCurrency?, warnOnUnfamiliarAddress?, requireExplicitConfirmAboveCents?, communicationNote?, guardrailLabel?, guardrailRule?, blockTermOrAddress?, unblockTermOrAddress?, removeSlotKey?.',
  },
  {
    name: 'wallet.save_contact',
    toolset: 'memory',
    readOnly: false,
    description:
      'Save or update a familiar recipient alias, address, Stellar handle, or watched/blocked counterparty in Rust memory and entity graph. Args: alias, displayName?, trust?, bankDisplayName?, destinationCity?, stellarAddress?, arcAddress?, federationHandle?, sorobanDomain?, notes?.',
  },
  {
    name: 'session.context',
    toolset: 'session',
    readOnly: true,
    description: 'Inspect caller context.',
  },
  {
    name: 'session.self_test',
    toolset: 'session',
    readOnly: true,
    description: 'Zero-side-effect check.',
  },
] as const;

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

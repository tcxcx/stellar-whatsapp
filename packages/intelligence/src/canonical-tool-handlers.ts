import {
  type BeneficiaryDeliveryRail,
  type BeneficiaryRecord,
  type HarnessStore,
  hashSecretToken,
  type PendingApprovalRecord,
  type SessionDelegationScopeKind,
} from '@stellar-whatsapp/db';
import type { HarnessChannel } from '@stellar-whatsapp/harness';
import {
  formatLocaleMoney,
  getMessages,
  LOCALE_CATALOG,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';
import type { StellarRavenKnowledgeProvider } from '@stellar-whatsapp/stellar-raven';
import {
  explainStellarTransaction,
  quoteNativeStellarPath,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import {
  resolveScopedStellarEndpoints,
  screenStellarCounterparty,
  STELLAR_TX_HASH_RE,
} from './stellar-tools';
import type { PortfolioBalanceSummary, PersonalWalletProfile } from './wallet-profile';

export interface CanonicalCorridorSpec {
  readonly code: string;
  readonly sourceCountry: 'US' | 'EU';
  readonly destinationCountry: string;
  readonly countryName: string;
  readonly sendCurrency: 'USD' | 'EUR';
  readonly receiveCurrency: string;
  readonly feeBps: number;
  readonly minAmountCents: number;
  readonly maxAmountCents: number;
  readonly payoutMethods: readonly string[];
}

const CORRIDOR_BASE_SPECS: ReadonlyArray<{
  readonly destinationCountry: string;
  readonly countryName: string;
  readonly receiveCurrency: string;
  readonly feeBps: number;
  readonly payoutMethods: readonly string[];
}> = [
  {
    destinationCountry: 'EC',
    countryName: 'Ecuador',
    receiveCurrency: 'USD',
    feeBps: 40,
    payoutMethods: ['bank_deposit', 'mobile_wallet', 'cash_pickup', 'stellar_wallet'],
  },
  {
    destinationCountry: 'MX',
    countryName: 'Mexico',
    receiveCurrency: 'MXN',
    feeBps: 50,
    payoutMethods: ['bank_deposit', 'mobile_wallet', 'cash_pickup', 'stellar_wallet'],
  },
  {
    destinationCountry: 'CO',
    countryName: 'Colombia',
    receiveCurrency: 'COP',
    feeBps: 60,
    payoutMethods: ['bank_deposit', 'mobile_wallet', 'cash_pickup', 'stellar_wallet'],
  },
  {
    destinationCountry: 'BR',
    countryName: 'Brazil',
    receiveCurrency: 'BRL',
    feeBps: 55,
    payoutMethods: ['bank_deposit', 'mobile_wallet', 'cash_pickup', 'stellar_wallet'],
  },
  {
    destinationCountry: 'GT',
    countryName: 'Guatemala',
    receiveCurrency: 'GTQ',
    feeBps: 65,
    payoutMethods: ['bank_deposit', 'cash_pickup', 'stellar_wallet'],
  },
  {
    destinationCountry: 'HN',
    countryName: 'Honduras',
    receiveCurrency: 'HNL',
    feeBps: 70,
    payoutMethods: ['bank_deposit', 'mobile_wallet', 'cash_pickup', 'stellar_wallet'],
  },
  {
    destinationCountry: 'SV',
    countryName: 'El Salvador',
    receiveCurrency: 'USD',
    feeBps: 40,
    payoutMethods: ['bank_deposit', 'mobile_wallet', 'cash_pickup', 'stellar_wallet'],
  },
  {
    destinationCountry: 'DO',
    countryName: 'Dominican Republic',
    receiveCurrency: 'DOP',
    feeBps: 65,
    payoutMethods: ['bank_deposit', 'cash_pickup', 'stellar_wallet'],
  },
  {
    destinationCountry: 'NI',
    countryName: 'Nicaragua',
    receiveCurrency: 'NIO',
    feeBps: 75,
    payoutMethods: ['bank_deposit', 'cash_pickup', 'stellar_wallet'],
  },
  {
    destinationCountry: 'PE',
    countryName: 'Peru',
    receiveCurrency: 'PEN',
    feeBps: 60,
    payoutMethods: ['bank_deposit', 'mobile_wallet', 'cash_pickup', 'stellar_wallet'],
  },
  {
    destinationCountry: 'CR',
    countryName: 'Costa Rica',
    receiveCurrency: 'CRC',
    feeBps: 65,
    payoutMethods: ['bank_deposit', 'mobile_wallet', 'cash_pickup', 'stellar_wallet'],
  },
];

const ALL_CORRIDORS: readonly CanonicalCorridorSpec[] = CORRIDOR_BASE_SPECS.flatMap((base) => [
  {
    code: `US-${base.destinationCountry}`,
    sourceCountry: 'US' as const,
    destinationCountry: base.destinationCountry,
    countryName: base.countryName,
    sendCurrency: 'USD' as const,
    receiveCurrency: base.receiveCurrency,
    feeBps: base.feeBps,
    minAmountCents: 100,
    maxAmountCents: 500_000,
    payoutMethods: base.payoutMethods,
  },
  {
    code: `EU-${base.destinationCountry}`,
    sourceCountry: 'EU' as const,
    destinationCountry: base.destinationCountry,
    countryName: base.countryName,
    sendCurrency: 'EUR' as const,
    receiveCurrency: base.receiveCurrency,
    feeBps: base.feeBps + 25,
    minAmountCents: 100,
    maxAmountCents: 500_000,
    payoutMethods: base.payoutMethods,
  },
]);

export interface CanonicalExtensionContext {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly customerId: string;
  readonly channel: HarnessChannel;
  readonly currency: string;
  readonly defaultStellarNetwork: StellarNetwork;
  readonly activeLang: SupportedLanguageCode;
  readonly personalProfile: PersonalWalletProfile | null;
  readonly walletPortfolioProvider?: (input: {
    readonly workspaceId: string;
    readonly actorId: string;
    readonly customerId?: string;
  }) => Promise<PortfolioBalanceSummary | null>;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly ravenToken?: string;
  readonly fetchImpl?: typeof fetch;
  readonly onApprovalStaged: (approval: PendingApprovalRecord) => void;
}

export type CanonicalExtensionDispatchResult =
  | { readonly handled: true; readonly result: Record<string, unknown> }
  | { readonly handled: false };

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asRequiredString(value: unknown, field: string): string {
  const str = asOptionalString(value);
  if (!str) {
    throw new Error(`Missing required field "${field}".`);
  }
  return str;
}

function asOptionalInteger(value: unknown, fallback: number, min = 0, max = 1_000_000_000): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function sanitizeFiatCurrency(raw: string | undefined, fallback = 'USD'): string {
  const upper = (raw?.trim() || fallback).toUpperCase();
  if (upper === 'USDC') return 'USD';
  if (upper === 'EURC') return 'EUR';
  return upper;
}

function parseFormattedMoneyToCents(formatted: string): number {
  const cleaned = formatted.replace(/[^0-9.-]/g, '');
  const parsed = Number.parseFloat(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 100);
}

function formatMoneyForLocale(
  amountCents: number,
  currency: string,
  lang: SupportedLanguageCode
): string {
  return formatLocaleMoney(amountCents, currency, LOCALE_CATALOG[lang].defaultLocale);
}

function resolveCorridorSpec(args: Record<string, unknown>): CanonicalCorridorSpec {
  const rawCorridor = asOptionalString(args['corridor'])?.toUpperCase();
  if (rawCorridor) {
    const exact = ALL_CORRIDORS.find((entry) => entry.code === rawCorridor);
    if (exact) return exact;
  }

  const sendCurrency = sanitizeFiatCurrency(asOptionalString(args['sendCurrency']), 'USD');
  const sourceCountry: 'US' | 'EU' = sendCurrency === 'EUR' ? 'EU' : 'US';
  const rawDest =
    asOptionalString(args['receiveCountry'])?.toUpperCase() ??
    (rawCorridor?.includes('-') ? rawCorridor.split('-')[1] : undefined) ??
    'EC';

  const matched = ALL_CORRIDORS.find(
    (entry) => entry.sourceCountry === sourceCountry && entry.destinationCountry === rawDest
  );
  if (!matched) {
    throw new Error(
      `Unsupported remittance corridor "${rawCorridor ?? `${sourceCountry}-${rawDest}`}".`
    );
  }
  return matched;
}

async function computeRemittanceQuote(
  spec: CanonicalCorridorSpec,
  sendAmountCents: number,
  ctx: CanonicalExtensionContext
): Promise<{
  readonly quoteId: string;
  readonly corridor: string;
  readonly sendCurrency: 'USD' | 'EUR';
  readonly receiveCurrency: string;
  readonly sendAmountCents: number;
  readonly feeCents: number;
  readonly feeBps: number;
  readonly fxRate: string;
  readonly receiveAmountCents: number;
  readonly expiresAt: string;
}> {
  const feeCents = Math.max(25, Math.round((sendAmountCents * spec.feeBps) / 10_000));
  const netSendCents = Math.max(0, sendAmountCents - feeCents);

  let rate: number;
  if (spec.sendCurrency === spec.receiveCurrency) {
    rate = 1.0;
  } else if (
    spec.sendCurrency === 'EUR' &&
    spec.receiveCurrency === 'USD' &&
    (ctx.horizonUrl || ctx.fetchImpl)
  ) {
    const endpoints = resolveScopedStellarEndpoints({
      network: ctx.defaultStellarNetwork,
      defaultNetwork: ctx.defaultStellarNetwork,
      horizonUrl: ctx.horizonUrl,
    });
    const pathQuote = await quoteNativeStellarPath({
      network: ctx.defaultStellarNetwork,
      sourceAsset: 'EURC',
      destinationAsset: 'USDC',
      sourceAmount: (netSendCents / 100).toFixed(2),
      ...(endpoints.horizonUrl ? { horizonUrl: endpoints.horizonUrl } : {}),
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    });
    const parsedRate = pathQuote.ok ? Number.parseFloat(pathQuote.effectiveRate) : Number.NaN;
    if (!Number.isFinite(parsedRate) || parsedRate <= 0) {
      throw new Error(
        `PROVIDER_NOT_CONFIGURED: Live FX rate unavailable for corridor ${spec.code}.`
      );
    }
    rate = parsedRate;
  } else {
    throw new Error(
      `PROVIDER_NOT_CONFIGURED: Live FX rate provider is required for cross-currency corridor ${spec.code} (${spec.sendCurrency} -> ${spec.receiveCurrency}).`
    );
  }

  return {
    quoteId: `q_${spec.destinationCountry.toLowerCase()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
    corridor: spec.code,
    sendCurrency: spec.sendCurrency,
    receiveCurrency: spec.receiveCurrency,
    sendAmountCents,
    feeCents,
    feeBps: spec.feeBps,
    fxRate: rate.toFixed(6),
    receiveAmountCents: Math.round(netSendCents * rate),
    expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
  };
}

function projectBeneficiary(record: BeneficiaryRecord): Record<string, unknown> {
  const metaPayout = asOptionalString(record.metadata['payoutMethod']);
  const alias = asOptionalString(record.metadata['alias']);
  const accountLast4 =
    record.accountNumber && record.accountNumber.length >= 4
      ? record.accountNumber.slice(-4)
      : undefined;

  return {
    id: record.id,
    fullName: record.fullName,
    ...(alias ? { alias } : {}),
    countryCode: record.countryCode,
    payoutMethod: metaPayout ?? record.deliveryRail,
    ...(record.bankName ? { bankName: record.bankName } : {}),
    ...(accountLast4 ? { accountLast4 } : {}),
    ...(record.city ? { city: record.city } : {}),
  };
}

function mapPayoutMethodToDeliveryRail(payoutMethod: string): {
  readonly deliveryRail: BeneficiaryDeliveryRail;
  readonly walletProvider?: string;
} {
  if (payoutMethod === 'cash_pickup') {
    return { deliveryRail: 'cash_pickup' };
  }
  if (payoutMethod === 'mobile_wallet') {
    return { deliveryRail: 'mobile_wallet' };
  }
  if (payoutMethod === 'stellar_wallet') {
    return { deliveryRail: 'mobile_wallet', walletProvider: 'stellar' };
  }
  return { deliveryRail: 'bank_deposit' };
}

function inferDelegationScopeKind(allowedActions: readonly string[]): SessionDelegationScopeKind {
  if (allowedActions.length === 1) {
    const only = allowedActions[0]!.toLowerCase();
    if (only.includes('topup')) return 'topup';
    if (only.includes('remittance') || only.includes('transfer')) return 'remittance';
    if (only.includes('fx') || only.includes('convert')) return 'fx_convert';
  }
  return 'all_bounded';
}

function normalizeKycStatus(
  raw: string | undefined
): 'not_started' | 'in_progress' | 'in_review' | 'approved' | 'declined' | 'expired' {
  switch ((raw ?? '').trim().toLowerCase()) {
    case 'in_progress':
      return 'in_progress';
    case 'in_review':
      return 'in_review';
    case 'approved':
      return 'approved';
    case 'declined':
      return 'declined';
    case 'expired':
      return 'expired';
    default:
      return 'not_started';
  }
}

export async function executeCanonicalExtensionTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: CanonicalExtensionContext
): Promise<CanonicalExtensionDispatchResult> {
  switch (toolName) {
    case 'wallet.get_fiat_balance': {
      const primaryCurrency: 'USD' | 'EUR' = args['primaryCurrency'] === 'EUR' ? 'EUR' : 'USD';
      const byCurrency = new Map<'USD' | 'EUR', number>([
        ['USD', 0],
        ['EUR', 0],
      ]);

      if (ctx.walletPortfolioProvider) {
        const portfolio = await ctx.walletPortfolioProvider({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          customerId: ctx.customerId,
        });
        if (portfolio) {
          for (const entry of portfolio.balances) {
            const code = sanitizeFiatCurrency(entry.currency);
            if (code === 'USD' || code === 'EUR') {
              byCurrency.set(code, parseFormattedMoneyToCents(entry.formattedAmount));
            }
          }
        }
      } else {
        const wallet = await ctx.store.getCustomerWallet(ctx.customerId);
        if (wallet && Array.isArray(wallet.holdings)) {
          for (const item of wallet.holdings) {
            const code = sanitizeFiatCurrency(asOptionalString(item['currency']));
            const rawCents = item['availableCents'] ?? item['amountCents'];
            if (
              (code === 'USD' || code === 'EUR') &&
              typeof rawCents === 'number' &&
              Number.isFinite(rawCents)
            ) {
              byCurrency.set(code, Math.max(0, Math.round(rawCents)));
            }
          }
        }
      }

      const usdCents = byCurrency.get('USD') ?? 0;
      const eurCents = byCurrency.get('EUR') ?? 0;
      return {
        handled: true,
        result: {
          primaryCurrency,
          totalAvailableCents: primaryCurrency === 'EUR' ? eurCents : usdCents,
          currencies: [
            { currency: 'USD', availableCents: usdCents },
            { currency: 'EUR', availableCents: eurCents },
          ],
        },
      };
    }

    case 'wallet.list_corridors': {
      const sourceFilter = asOptionalString(args['sourceCountry'])?.toUpperCase();
      const destFilter = asOptionalString(args['destinationCountry'])?.toUpperCase();
      const methodFilter = asOptionalString(args['payoutMethod'])?.toLowerCase();

      const corridors = ALL_CORRIDORS.filter((entry) => {
        if (sourceFilter && entry.sourceCountry !== sourceFilter) return false;
        if (destFilter && entry.destinationCountry !== destFilter) return false;
        if (methodFilter && !entry.payoutMethods.includes(methodFilter)) return false;
        return true;
      });

      return {
        handled: true,
        result: {
          corridors,
          count: corridors.length,
        },
      };
    }

    case 'wallet.quote_remittance': {
      const sendAmountCents = asOptionalInteger(args['sendAmountCents'], 0, 0, 500_000);
      if (sendAmountCents < 100) {
        throw new Error('sendAmountCents must be at least 100 ($1.00).');
      }
      const spec = resolveCorridorSpec(args);
      const quote = await computeRemittanceQuote(spec, sendAmountCents, ctx);
      return {
        handled: true,
        result: quote,
      };
    }

    case 'wallet.simulate_remittance': {
      const sendAmountCents = asOptionalInteger(args['sendAmountCents'], 0, 0, 500_000);
      if (sendAmountCents < 100) {
        throw new Error('sendAmountCents must be at least 100 ($1.00).');
      }
      const beneficiaryId = asOptionalString(args['beneficiaryId']);
      let beneficiary: BeneficiaryRecord | null = null;
      if (beneficiaryId) {
        const candidate = await ctx.store.getBeneficiary(beneficiaryId);
        if (candidate && candidate.customerId === ctx.customerId) {
          beneficiary = candidate;
        }
      }
      const effectiveArgs: Record<string, unknown> = {
        ...args,
        ...(!args['receiveCountry'] && beneficiary?.countryCode
          ? { receiveCountry: beneficiary.countryCode }
          : {}),
      };
      const spec = resolveCorridorSpec(effectiveArgs);
      const quote = await computeRemittanceQuote(spec, sendAmountCents, ctx);
      const [compliance, wallet] = await Promise.all([
        ctx.store.getCustomerCompliance(ctx.customerId),
        ctx.store.getCustomerWallet(ctx.customerId),
      ]);

      const warnings: string[] = [];
      let policyAllowed = true;
      const kycStatus = normalizeKycStatus(compliance?.kycStatus);
      const kycRequired = kycStatus !== 'approved' && sendAmountCents >= 100_000;
      if (kycRequired) {
        warnings.push('Identity verification (KYC) is required for remittances of $1,000 or more.');
      }

      const policy = wallet?.onchainPolicy ?? {};
      const singleLimit =
        typeof policy['singleTxLimitCents'] === 'number' ? policy['singleTxLimitCents'] : undefined;
      const dailyLimit =
        typeof policy['dailyLimitCents'] === 'number' ? policy['dailyLimitCents'] : undefined;
      if (singleLimit !== undefined && sendAmountCents > singleLimit) {
        policyAllowed = false;
        warnings.push('Amount exceeds your single-transaction spending limit.');
      }
      if (dailyLimit !== undefined && sendAmountCents > dailyLimit) {
        policyAllowed = false;
        warnings.push('Amount exceeds your daily spending limit.');
      }

      const recipientName = asOptionalString(args['recipientName']) ?? beneficiary?.fullName;
      if (ctx.personalProfile && recipientName) {
        const screening = await screenStellarCounterparty({
          profile: ctx.personalProfile,
          counterparty: recipientName,
          amountCents: sendAmountCents,
          currency: quote.sendCurrency,
          locale: ctx.activeLang,
          network: ctx.defaultStellarNetwork,
          runRavenWhenNoAddress: false,
          ravenProvider: ctx.ravenProvider,
          ravenToken: ctx.ravenToken,
          fetchImpl: ctx.fetchImpl,
        });
        if (screening.blocked) {
          policyAllowed = false;
        }
        for (const warning of screening.securityWarnings) {
          if (!warnings.includes(warning)) {
            warnings.push(warning);
          }
        }
      }

      return {
        handled: true,
        result: {
          ok: policyAllowed && !kycRequired,
          corridor: quote.corridor,
          sendAmountCents: quote.sendAmountCents,
          feeCents: quote.feeCents,
          receiveAmountCents: quote.receiveAmountCents,
          receiveCurrency: quote.receiveCurrency,
          policyAllowed,
          kycRequired,
          estimatedEtaMinutes: spec.destinationCountry === 'EC' ? 5 : 15,
          warnings,
        },
      };
    }

    case 'wallet.prepare_remittance': {
      const beneficiaryId = asOptionalString(args['beneficiaryId']);
      let beneficiary: BeneficiaryRecord | null = null;
      if (beneficiaryId) {
        const candidate = await ctx.store.getBeneficiary(beneficiaryId);
        if (candidate && candidate.customerId === ctx.customerId) {
          beneficiary = candidate;
        }
      }

      const recipientName =
        asOptionalString(args['recipientName']) ??
        beneficiary?.fullName ??
        asRequiredString(args['recipientName'], 'recipientName');
      const bankName =
        asOptionalString(args['bankName']) ??
        beneficiary?.bankName ??
        asRequiredString(args['bankName'], 'bankName');
      const sendAmountCents = asOptionalInteger(args['sendAmountCents'], 0, 0, 500_000);
      if (sendAmountCents < 100) {
        throw new Error('sendAmountCents must be at least 100 ($1.00).');
      }

      const effectiveArgs: Record<string, unknown> = {
        ...args,
        ...(!args['receiveCountry'] && beneficiary?.countryCode
          ? { receiveCountry: beneficiary.countryCode }
          : {}),
      };
      const spec = resolveCorridorSpec(effectiveArgs);
      const quote = await computeRemittanceQuote(spec, sendAmountCents, ctx);
      const destinationCity =
        asOptionalString(args['destinationCity']) ?? beneficiary?.city ?? spec.countryName;
      const payoutMethod = asOptionalString(args['payoutMethod']) ?? 'bank_deposit';

      const screening = await screenStellarCounterparty({
        profile: ctx.personalProfile,
        counterparty: recipientName,
        amountCents: sendAmountCents,
        currency: quote.sendCurrency,
        locale: ctx.activeLang,
        network: ctx.defaultStellarNetwork,
        runRavenWhenNoAddress: false,
        ravenProvider: ctx.ravenProvider,
        ravenToken: ctx.ravenToken,
        fetchImpl: ctx.fetchImpl,
      });
      if (screening.blocked) {
        return {
          handled: true,
          result: {
            blocked: true,
            reason: 'personal_security_policy',
            warnings: screening.securityWarnings,
          },
        };
      }

      const formattedSend = formatMoneyForLocale(
        quote.sendAmountCents,
        quote.sendCurrency,
        ctx.activeLang
      );
      const formattedReceive = formatMoneyForLocale(
        quote.receiveAmountCents,
        quote.receiveCurrency,
        ctx.activeLang
      );
      const summary = `Send ${formattedSend} to ${recipientName} (${bankName}, ${destinationCity}) · receives ${formattedReceive}`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'wallet.passkey_remittance',
        summary,
        amountCents: quote.sendAmountCents,
        currency: quote.sendCurrency,
        payload: {
          recipientName,
          bankName,
          destinationCity,
          corridor: quote.corridor,
          payoutMethod,
          ...(beneficiary ? { beneficiaryId: beneficiary.id } : {}),
          quoteId: quote.quoteId,
          feeCents: quote.feeCents,
          receiveAmountCents: quote.receiveAmountCents,
          receiveCurrency: quote.receiveCurrency,
          requiresPasskey: true,
          ...(screening.securityWarnings.length > 0
            ? { securityWarnings: screening.securityWarnings }
            : {}),
        },
        sourceChannel: ctx.channel,
      });
      ctx.onApprovalStaged(approval);
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'wallet',
        action: 'wallet.prepare_remittance',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: {
          channel: ctx.channel,
          quoteId: quote.quoteId,
          corridor: quote.corridor,
          bankName,
          sendAmountCents: quote.sendAmountCents,
        },
      });
      return {
        handled: true,
        result: {
          approval,
          quote: {
            quoteId: quote.quoteId,
            feeCents: quote.feeCents,
            receiveAmountCents: quote.receiveAmountCents,
          },
          requiresPasskey: true,
        },
      };
    }

    case 'wallet.get_transfer_status': {
      const transferId = asOptionalString(args['transferId']);
      const approvalId = asOptionalString(args['approvalId']);
      const txHash = asOptionalString(args['txHash']);

      let settlement = transferId
        ? ((await ctx.store.getRemittanceSettlement(transferId)) ??
          (await ctx.store.getRemittanceSettlementByReference(transferId)))
        : null;

      if (!settlement && txHash) {
        const settlements = await ctx.store.listRemittanceSettlements(ctx.customerId, 50);
        settlement = settlements.find((item) => item.walletTxHash === txHash) ?? null;
      }

      if (
        settlement &&
        settlement.workspaceId === ctx.workspaceId &&
        settlement.customerId === ctx.customerId
      ) {
        const status =
          settlement.status === 'paid' ||
          settlement.status === 'confirmed' ||
          settlement.status === 'processing' ||
          settlement.status === 'failed' ||
          settlement.status === 'staged'
            ? settlement.status
            : 'pending';
        return {
          handled: true,
          result: {
            found: true,
            transferId: settlement.settlementId,
            ...(settlement.walletTxHash ? { txHash: settlement.walletTxHash } : {}),
            status,
            stageLabel: `${settlement.corridor} · ${settlement.status}`,
            ...(status === 'paid' || status === 'confirmed'
              ? { confirmedAt: settlement.updatedAt }
              : {}),
            ...(settlement.errorMessage ? { failureReason: settlement.errorMessage } : {}),
          },
        };
      }

      if (approvalId) {
        const approval = await ctx.store.getPendingApproval(approvalId);
        if (approval && approval.workspaceId === ctx.workspaceId) {
          const status =
            approval.status === 'approved'
              ? 'confirmed'
              : approval.status === 'rejected' ||
                  approval.status === 'cancelled' ||
                  approval.status === 'expired'
                ? 'failed'
                : 'staged';
          return {
            handled: true,
            result: {
              found: true,
              transferId: approval.id,
              status,
              stageLabel: approval.summary,
              ...(approval.decidedAt ? { confirmedAt: approval.decidedAt } : {}),
            },
          };
        }
      }

      if (txHash && STELLAR_TX_HASH_RE.test(txHash)) {
        const endpoints = resolveScopedStellarEndpoints({
          network: ctx.defaultStellarNetwork,
          defaultNetwork: ctx.defaultStellarNetwork,
          sorobanRpcUrl: ctx.sorobanRpcUrl,
          horizonUrl: ctx.horizonUrl,
        });
        const explained = await explainStellarTransaction({
          txHash,
          network: ctx.defaultStellarNetwork,
          ...endpoints,
          ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
        });
        if (explained.found) {
          return {
            handled: true,
            result: {
              found: true,
              txHash: explained.txHash,
              status: explained.status === 'failed' ? 'failed' : 'confirmed',
              stageLabel: explained.status,
            },
          };
        }
      }

      return {
        handled: true,
        result: {
          found: false,
          status: 'pending',
          stageLabel: 'not_found',
        },
      };
    }

    case 'wallet.list_beneficiaries': {
      const countryFilter = asOptionalString(args['countryCode'])?.toUpperCase();
      const queryFilter = asOptionalString(args['query'])?.toLowerCase();
      const limit = asOptionalInteger(args['limit'], 25, 1, 100);

      const all = await ctx.store.listBeneficiaries(ctx.customerId, ctx.workspaceId);
      const filtered = all
        .filter((item) => {
          if (countryFilter && item.countryCode.toUpperCase() !== countryFilter) return false;
          if (queryFilter) {
            const haystack = [
              item.fullName,
              asOptionalString(item.metadata['alias']) ?? '',
              item.bankName ?? '',
              item.city ?? '',
              item.countryCode,
            ]
              .join(' ')
              .toLowerCase();
            if (!haystack.includes(queryFilter)) return false;
          }
          return true;
        })
        .slice(0, limit)
        .map(projectBeneficiary);

      return {
        handled: true,
        result: {
          beneficiaries: filtered,
          count: filtered.length,
        },
      };
    }

    case 'wallet.save_beneficiary': {
      const fullName = asRequiredString(args['fullName'], 'fullName');
      const countryCode = asRequiredString(args['countryCode'], 'countryCode').toUpperCase();
      if (!/^[A-Z]{2}$/.test(countryCode)) {
        throw new Error(`Invalid 2-letter ISO countryCode "${countryCode}".`);
      }
      const payoutMethod = asOptionalString(args['payoutMethod']) ?? 'bank_deposit';
      const { deliveryRail, walletProvider } = mapPayoutMethodToDeliveryRail(payoutMethod);
      const beneficiaryId = asOptionalString(args['beneficiaryId']);
      const alias = asOptionalString(args['alias']);
      const bankName = asOptionalString(args['bankName']);
      const accountType = asOptionalString(args['accountType']);
      const accountNumber = asOptionalString(args['accountNumber']);
      const documentId = asOptionalString(args['documentId']);
      const phoneNumber = asOptionalString(args['phoneNumber']);
      const city = asOptionalString(args['city']);
      const stellarAddress = asOptionalString(args['stellarAddress']);

      const saved = await ctx.store.upsertBeneficiary({
        ...(beneficiaryId ? { id: beneficiaryId } : {}),
        workspaceId: ctx.workspaceId,
        customerId: ctx.customerId,
        fullName,
        countryCode,
        deliveryRail,
        ...(walletProvider ? { walletProvider } : {}),
        ...(bankName ? { bankName } : {}),
        ...(accountType ? { accountType } : {}),
        ...(accountNumber ? { accountNumber } : {}),
        ...(documentId ? { documentId } : {}),
        ...(phoneNumber ? { phoneNumber } : {}),
        ...(city ? { city } : {}),
        metadata: {
          payoutMethod,
          ...(alias ? { alias } : {}),
          ...(stellarAddress ? { stellarAddress } : {}),
        },
      });

      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'wallet',
        action: 'wallet.save_beneficiary',
        targetType: 'beneficiary',
        targetId: saved.id,
        metadata: {
          channel: ctx.channel,
          countryCode: saved.countryCode,
          payoutMethod,
        },
      });

      return {
        handled: true,
        result: {
          beneficiary: projectBeneficiary(saved),
        },
      };
    }

    case 'wallet.delete_beneficiary': {
      const beneficiaryId = asRequiredString(args['beneficiaryId'], 'beneficiaryId');
      const deleted = await ctx.store.deleteBeneficiary(beneficiaryId, ctx.customerId);
      if (deleted) {
        await ctx.store.recordAuditEvent({
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.actorId,
          category: 'wallet',
          action: 'wallet.delete_beneficiary',
          targetType: 'beneficiary',
          targetId: beneficiaryId,
          metadata: { channel: ctx.channel },
        });
      }
      return {
        handled: true,
        result: {
          deleted,
          beneficiaryId,
        },
      };
    }

    case 'wallet.get_kyc_status': {
      const [compliance, wallet] = await Promise.all([
        ctx.store.getCustomerCompliance(ctx.customerId),
        ctx.store.getCustomerWallet(ctx.customerId),
      ]);
      const kycStatus = normalizeKycStatus(compliance?.kycStatus);
      const tier = kycStatus === 'approved' ? 'verified' : 'basic';
      const policyDaily =
        typeof wallet?.onchainPolicy?.['dailyLimitCents'] === 'number'
          ? wallet.onchainPolicy['dailyLimitCents']
          : undefined;
      const dailyLimitCents = policyDaily ?? (kycStatus === 'approved' ? 500_000 : 100_000);

      return {
        handled: true,
        result: {
          customerId: ctx.customerId,
          kycStatus,
          tier,
          dailyLimitCents,
          ...(compliance?.countryCode ? { countryCode: compliance.countryCode } : {}),
          ...(compliance?.updatedAt ? { updatedAt: compliance.updatedAt } : {}),
        },
      };
    }

    case 'wallet.start_kyc': {
      throw new Error(
        'PROVIDER_NOT_CONFIGURED: Didit KYC provider is not configured (missing DIDIT_API_KEY and DIDIT_WORKFLOW_ID).'
      );
    }

    case 'wallet.stage_payment_request': {
      const amountCents = asOptionalInteger(args['amountCents'], 0, 0, 50_000_000);
      if (amountCents < 1) {
        throw new Error('amountCents must be a positive integer.');
      }
      const reqCurrency = sanitizeFiatCurrency(
        asOptionalString(args['currency']) ?? ctx.personalProfile?.displayCurrency,
        ctx.currency
      );
      const payerName = asOptionalString(args['payerName']);
      const payerWaId = asOptionalString(args['payerWaId']);
      const memo = asOptionalString(args['memo']);
      const expiresInHours = asOptionalInteger(args['expiresInHours'], 72, 1, 720);
      const expiresAt = new Date(Date.now() + expiresInHours * 3_600_000).toISOString();
      const rawClaimCode = crypto.randomUUID().replace(/-/g, '');
      const claimCodeHash = await hashSecretToken(rawClaimCode, 'pasillo:payment-request:v1');

      const link = await ctx.store.saveClaimablePaymentLink({
        workspaceId: ctx.workspaceId,
        senderCustomerId: ctx.customerId,
        kind: 'payment_request',
        claimCodeHash,
        recipientHint: payerName ?? payerWaId ?? null,
        assetCode: reqCurrency === 'EUR' ? 'EURC' : 'USDC',
        amountCents,
        currency: reqCurrency,
        status: 'staged',
        expiresAt,
      });

      const msgs = getMessages(ctx.activeLang, 'en');
      const formattedAmount = formatMoneyForLocale(amountCents, reqCurrency, ctx.activeLang);
      const summary = payerName
        ? `${msgs.approval.payPageTitle}: ${formattedAmount} (${payerName})`
        : `${msgs.approval.payPageTitle}: ${formattedAmount}`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'wallet.payment_request',
        summary,
        amountCents,
        currency: reqCurrency,
        payload: {
          requestId: link.id,
          customerId: ctx.customerId,
          amountCents,
          currency: reqCurrency,
          ...(payerName ? { payerName } : {}),
          ...(payerWaId ? { payerWaId } : {}),
          ...(memo ? { memo } : {}),
          expiresAt,
        },
        sourceChannel: ctx.channel,
      });
      ctx.onApprovalStaged(approval);
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'wallet.stage_payment_request',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: {
          channel: ctx.channel,
          requestId: link.id,
          amountCents,
          currency: reqCurrency,
        },
      });
      return {
        handled: true,
        result: {
          approval,
          requestId: link.id,
        },
      };
    }

    case 'wallet.detect_topup_operator': {
      asRequiredString(args['phoneNumber'], 'phoneNumber');
      throw new Error(
        'PROVIDER_NOT_CONFIGURED: Reloadly Top-Ups provider is not configured (missing RELOADLY_CLIENT_ID and RELOADLY_CLIENT_SECRET).'
      );
    }

    case 'wallet.stage_topup': {
      const phoneNumber = asRequiredString(args['phoneNumber'], 'phoneNumber');
      const amountCents = asOptionalInteger(args['amountCents'], 0, 0, 500_000);
      if (amountCents < 100) {
        throw new Error('amountCents must be at least 100 ($1.00) for mobile top-ups.');
      }
      const topupCurrency = sanitizeFiatCurrency(
        asOptionalString(args['currency']) ?? ctx.personalProfile?.displayCurrency,
        ctx.currency
      );
      const operatorId = asOptionalString(args['operatorId']) ?? 'auto';
      const countryCode = (asOptionalString(args['countryCode']) ?? 'EC').toUpperCase();
      const recipientName = asOptionalString(args['recipientName']);
      const operatorName =
        asOptionalString(args['operatorName']) ??
        (operatorId !== 'auto' ? `Operator ${operatorId}` : 'Mobile Carrier');

      const formattedAmount = formatMoneyForLocale(amountCents, topupCurrency, ctx.activeLang);
      const summary = recipientName
        ? `Mobile top-up ${formattedAmount} for ${recipientName} (${phoneNumber})`
        : `Mobile top-up ${formattedAmount} to ${phoneNumber}`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'wallet.mobile_topup',
        summary,
        amountCents,
        currency: topupCurrency,
        payload: {
          customerId: ctx.customerId,
          phoneNumber,
          amountCents,
          currency: topupCurrency,
          operatorId,
          operatorName,
          countryCode,
          ...(recipientName ? { recipientName } : {}),
        },
        sourceChannel: ctx.channel,
      });

      const order = await ctx.store.saveServiceOrder({
        workspaceId: ctx.workspaceId,
        customerId: ctx.customerId,
        kind: 'topup',
        countryCode,
        providerName: 'reloadly',
        operatorOrBillerId: operatorId,
        operatorOrBillerName: operatorName,
        targetReference: phoneNumber,
        amountCents,
        currency: topupCurrency,
        feeCents: 0,
        idempotencyKey: `topup:${approval.id}`,
        approvalId: approval.id,
        status: 'staged',
        metadata: recipientName ? { recipientName } : {},
      });

      ctx.onApprovalStaged(approval);
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'wallet.stage_topup',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: {
          channel: ctx.channel,
          serviceOrderId: order.id,
          countryCode,
          amountCents,
          currency: topupCurrency,
        },
      });

      return {
        handled: true,
        result: {
          approval,
          operatorName,
          serviceOrderId: order.id,
        },
      };
    }

    case 'wallet.list_billers': {
      throw new Error(
        'PROVIDER_NOT_CONFIGURED: Reloadly Utilities provider is not configured (missing RELOADLY_CLIENT_ID and RELOADLY_CLIENT_SECRET).'
      );
    }

    case 'wallet.stage_bill_payment': {
      const billerId = asRequiredString(args['billerId'], 'billerId');
      const accountReference = asRequiredString(args['accountReference'], 'accountReference');
      const amountCents = asOptionalInteger(args['amountCents'], 0, 0, 5_000_000);
      if (amountCents < 100) {
        throw new Error('amountCents must be at least 100 ($1.00) for bill payments.');
      }
      const billCurrency = sanitizeFiatCurrency(
        asOptionalString(args['currency']) ?? ctx.personalProfile?.displayCurrency,
        ctx.currency
      );
      const countryCode = (asOptionalString(args['countryCode']) ?? 'EC').toUpperCase();
      const billerName = asOptionalString(args['billerName']) ?? billerId;
      const formattedAmount = formatMoneyForLocale(amountCents, billCurrency, ctx.activeLang);
      const summary = `Pay ${billerName} bill ${formattedAmount} (acct ${accountReference})`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'wallet.bill_payment',
        summary,
        amountCents,
        currency: billCurrency,
        payload: {
          customerId: ctx.customerId,
          billerId,
          billerName,
          accountReference,
          amountCents,
          currency: billCurrency,
          countryCode,
        },
        sourceChannel: ctx.channel,
      });

      const order = await ctx.store.saveServiceOrder({
        workspaceId: ctx.workspaceId,
        customerId: ctx.customerId,
        kind: 'bill_pay',
        countryCode,
        providerName: 'reloadly',
        operatorOrBillerId: billerId,
        operatorOrBillerName: billerName,
        targetReference: accountReference,
        amountCents,
        currency: billCurrency,
        feeCents: 0,
        idempotencyKey: `bill:${approval.id}`,
        approvalId: approval.id,
        status: 'staged',
      });

      ctx.onApprovalStaged(approval);
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'wallet.stage_bill_payment',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: {
          channel: ctx.channel,
          serviceOrderId: order.id,
          billerId,
          countryCode,
          amountCents,
        },
      });

      return {
        handled: true,
        result: {
          approval,
          billerId,
          serviceOrderId: order.id,
        },
      };
    }

    case 'wallet.stage_card_onramp': {
      const amountCents = asOptionalInteger(args['amountCents'], 0, 0, 5_000_000);
      if (amountCents < 500) {
        throw new Error('amountCents must be at least 500 ($5.00) for card on-ramp.');
      }
      const onrampCurrency: 'USD' | 'EUR' = args['currency'] === 'EUR' ? 'EUR' : 'USD';
      const paymentMethod = asOptionalString(args['paymentMethod']) ?? 'debit_card';
      const countryCode = asOptionalString(args['countryCode'])?.toUpperCase();
      const formattedAmount = formatMoneyForLocale(amountCents, onrampCurrency, ctx.activeLang);
      const summary = `Fund wallet ${formattedAmount} via ${paymentMethod}`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'wallet.card_onramp',
        summary,
        amountCents,
        currency: onrampCurrency,
        payload: {
          customerId: ctx.customerId,
          amountCents,
          currency: onrampCurrency,
          paymentMethod,
          ...(countryCode ? { countryCode } : {}),
        },
        sourceChannel: ctx.channel,
      });
      ctx.onApprovalStaged(approval);
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'wallet.stage_card_onramp',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: {
          channel: ctx.channel,
          amountCents,
          currency: onrampCurrency,
          paymentMethod,
        },
      });

      return {
        handled: true,
        result: {
          approval,
          checkoutSessionId: approval.id,
        },
      };
    }

    case 'wallet.get_receipt': {
      const receiptId = asOptionalString(args['receiptId']);
      const transferId = asOptionalString(args['transferId']);
      const approvalId = asOptionalString(args['approvalId']);
      const txHash = asOptionalString(args['txHash']);
      const lookupId = receiptId ?? transferId;

      let settlement = lookupId
        ? ((await ctx.store.getRemittanceSettlement(lookupId)) ??
          (await ctx.store.getRemittanceSettlementByReference(lookupId)))
        : null;

      if (!settlement && txHash) {
        const recent = await ctx.store.listRemittanceSettlements(ctx.customerId, 50);
        settlement = recent.find((item) => item.walletTxHash === txHash) ?? null;
      }

      if (!settlement && !lookupId && !approvalId && !txHash) {
        const recent = await ctx.store.listRemittanceSettlements(ctx.customerId, 1);
        settlement = recent[0] ?? null;
      }

      if (
        settlement &&
        settlement.workspaceId === ctx.workspaceId &&
        settlement.customerId === ctx.customerId
      ) {
        const beneficiary = settlement.beneficiaryId
          ? await ctx.store.getBeneficiary(settlement.beneficiaryId)
          : null;
        const recipientName =
          beneficiary?.fullName ??
          asOptionalString(settlement.metadata['recipientName']) ??
          settlement.corridor;

        return {
          handled: true,
          result: {
            found: true,
            receipt: {
              receiptId: settlement.settlementId,
              referenceCode: settlement.referenceCode,
              status: settlement.status,
              recipientName,
              sendAmountCents: settlement.sendAmountCents,
              sendCurrency: settlement.sendCurrency,
              feeCents: settlement.feeCents,
              receiveAmountCents: settlement.receiveAmountCents,
              receiveCurrency: settlement.receiveCurrency,
              createdAt: settlement.createdAt,
              ...(settlement.receiptUrl ? { shareableUrl: settlement.receiptUrl } : {}),
            },
          },
        };
      }

      if (lookupId) {
        const order = await ctx.store.getServiceOrder(lookupId);
        if (order && order.workspaceId === ctx.workspaceId && order.customerId === ctx.customerId) {
          return {
            handled: true,
            result: {
              found: true,
              receipt: {
                receiptId: order.id,
                referenceCode: order.receiptCode,
                status: order.status,
                recipientName: `${order.operatorOrBillerName} (${order.targetReference})`,
                sendAmountCents: order.amountCents,
                sendCurrency: order.currency,
                feeCents: order.feeCents,
                receiveAmountCents: order.amountCents,
                receiveCurrency: order.currency,
                createdAt: order.createdAt,
              },
            },
          };
        }
      }

      if (approvalId) {
        const approval = await ctx.store.getPendingApproval(approvalId);
        if (approval && approval.workspaceId === ctx.workspaceId) {
          const recipientName =
            asOptionalString(approval.payload['recipientDisplayName']) ??
            asOptionalString(approval.payload['recipientName']) ??
            asOptionalString(approval.payload['counterparty']) ??
            approval.summary;
          return {
            handled: true,
            result: {
              found: true,
              receipt: {
                receiptId: approval.id,
                referenceCode: approval.id.toUpperCase(),
                status: approval.status,
                recipientName,
                sendAmountCents: approval.amountCents,
                sendCurrency: approval.currency,
                feeCents: 0,
                receiveAmountCents: approval.amountCents,
                receiveCurrency: approval.currency,
                createdAt: approval.createdAt,
              },
            },
          };
        }
      }

      const recentOrders = await ctx.store.listServiceOrders(ctx.customerId, undefined, 1);
      if (!lookupId && !approvalId && !txHash && recentOrders[0]) {
        const order = recentOrders[0];
        return {
          handled: true,
          result: {
            found: true,
            receipt: {
              receiptId: order.id,
              referenceCode: order.receiptCode,
              status: order.status,
              recipientName: `${order.operatorOrBillerName} (${order.targetReference})`,
              sendAmountCents: order.amountCents,
              sendCurrency: order.currency,
              feeCents: order.feeCents,
              receiveAmountCents: order.amountCents,
              receiveCurrency: order.currency,
              createdAt: order.createdAt,
            },
          },
        };
      }

      return {
        handled: true,
        result: {
          found: false,
          receipt: null,
        },
      };
    }

    case 'wallet.get_referral_summary': {
      const primary = await ctx.store.getOrCreateReferralCode(ctx.workspaceId, ctx.customerId);
      const referrals = await ctx.store.listReferralsByReferrer(ctx.customerId);
      const invitedCount = referrals.filter((item) => item.referredCustomerId !== null).length;
      const qualified = referrals.filter(
        (item) => item.status === 'qualified' || item.status === 'rewarded'
      );
      const rewardCreditCents = qualified.reduce((sum, item) => sum + item.rewardCents, 0);

      return {
        handled: true,
        result: {
          customerId: ctx.customerId,
          referralCode: primary.referralCode,
          shareUrl: `https://pasillo.app/invite/${encodeURIComponent(primary.referralCode)}`,
          invitedCount,
          qualifiedCount: qualified.length,
          rewardCreditCents,
          currency: primary.currency,
        },
      };
    }

    case 'wallet.stage_session_delegation': {
      const delegateLabel = asRequiredString(args['delegateLabel'], 'delegateLabel');
      const maxPerTxCents = asOptionalInteger(args['maxPerTxCents'], 0, 0, 10_000_000);
      const maxDailyCents = asOptionalInteger(args['maxDailyCents'], 0, 0, 50_000_000);
      if (maxPerTxCents < 100 || maxDailyCents < 100) {
        throw new Error('maxPerTxCents and maxDailyCents must each be at least 100 ($1.00).');
      }
      if (maxDailyCents < maxPerTxCents) {
        throw new Error('maxDailyCents must be greater than or equal to maxPerTxCents.');
      }

      const delCurrency = sanitizeFiatCurrency(
        asOptionalString(args['currency']) ?? ctx.personalProfile?.displayCurrency,
        ctx.currency
      );
      const expiresInHours = asOptionalInteger(args['expiresInHours'], 168, 1, 720);
      const expiresAt = new Date(Date.now() + expiresInHours * 3_600_000).toISOString();
      const allowedActions = asStringArray(args['allowedActions']);
      const allowedRecipients = asStringArray(args['allowedRecipients']);
      const recurrence = asOptionalString(args['recurrence']);
      const scopeKind = inferDelegationScopeKind(allowedActions);
      const delegatePublicKey = `ed25519:staged_${crypto.randomUUID().replace(/-/g, '')}`;

      const delegation = await ctx.store.saveSessionDelegation({
        workspaceId: ctx.workspaceId,
        customerId: ctx.customerId,
        delegateLabel,
        delegatePublicKey,
        scopeKind,
        maxPerTxCents,
        maxDailyCents,
        allowedCorridors: allowedRecipients,
        status: 'staged',
        expiresAt,
      });

      const perTxDisplay = formatMoneyForLocale(maxPerTxCents, delCurrency, ctx.activeLang);
      const dailyDisplay = formatMoneyForLocale(maxDailyCents, delCurrency, ctx.activeLang);
      const summary = `Session delegation "${delegateLabel}" (${perTxDisplay}/tx, ${dailyDisplay}/day)`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'wallet.session_delegation',
        summary,
        amountCents: maxDailyCents,
        currency: delCurrency,
        payload: {
          delegationId: delegation.id,
          customerId: ctx.customerId,
          delegateLabel,
          scopeKind,
          maxPerTxCents,
          maxDailyCents,
          currency: delCurrency,
          allowedActions,
          allowedRecipients,
          ...(recurrence ? { recurrence } : {}),
          expiresAt,
        },
        sourceChannel: ctx.channel,
      });
      ctx.onApprovalStaged(approval);
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'wallet.stage_session_delegation',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: {
          channel: ctx.channel,
          delegationId: delegation.id,
          scopeKind,
          maxPerTxCents,
          maxDailyCents,
        },
      });

      return {
        handled: true,
        result: {
          approval,
          delegationId: delegation.id,
          expiresAt,
        },
      };
    }

    case 'wallet.list_session_delegations': {
      const statusFilter = asOptionalString(args['status'])?.toLowerCase();
      const all = await ctx.store.listSessionDelegations(ctx.customerId);
      const delegations = all
        .filter((item) => {
          if (!statusFilter) return true;
          if (statusFilter === 'pending') return item.status === 'staged';
          return item.status === statusFilter;
        })
        .map((item) => ({
          id: item.id,
          delegateLabel: item.delegateLabel,
          maxPerTxCents: item.maxPerTxCents,
          maxDailyCents: item.maxDailyCents,
          currency: ctx.currency,
          status: item.status === 'staged' ? 'pending' : item.status,
          expiresAt: item.expiresAt,
        }));

      return {
        handled: true,
        result: {
          delegations,
          count: delegations.length,
        },
      };
    }

    case 'wallet.revoke_session_delegation': {
      const delegationId = asRequiredString(args['delegationId'], 'delegationId');
      const reason = asOptionalString(args['reason']);
      const existing = await ctx.store.getSessionDelegation(delegationId);
      if (
        !existing ||
        existing.customerId !== ctx.customerId ||
        existing.workspaceId !== ctx.workspaceId
      ) {
        throw new Error(`Session delegation "${delegationId}" not found.`);
      }
      await ctx.store.updateSessionDelegation(delegationId, { status: 'revoked' });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'wallet',
        action: 'wallet.revoke_session_delegation',
        targetType: 'session_delegation',
        targetId: delegationId,
        metadata: { channel: ctx.channel, ...(reason ? { reason } : {}) },
      });
      return {
        handled: true,
        result: {
          revoked: true,
          delegationId,
          status: 'revoked',
        },
      };
    }

    case 'whatsapp.stage_voice_reply': {
      const recipientWaId = asRequiredString(args['recipientWaId'], 'recipientWaId');
      const text = asRequiredString(args['text'], 'text');
      const locale = asOptionalString(args['locale']) ?? ctx.activeLang;
      const summary =
        asOptionalString(args['summary']) ??
        `Send WhatsApp voice note (${locale}) to ${recipientWaId}: "${text.slice(0, 80)}"`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'whatsapp.send_voice_note',
        summary,
        amountCents: 0,
        currency: ctx.currency,
        payload: {
          recipientWaId,
          text,
          locale,
          channel: 'whatsapp',
          mediaFormat: 'audio/ogg; codecs=opus',
        },
        sourceChannel: ctx.channel,
      });
      ctx.onApprovalStaged(approval);
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'whatsapp.stage_voice_reply',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: { channel: ctx.channel, recipientWaId, locale },
      });
      return {
        handled: true,
        result: { approval },
      };
    }

    case 'whatsapp.transcribe_audio': {
      asRequiredString(args['mediaId'], 'mediaId');
      throw new Error(
        'PROVIDER_NOT_CONFIGURED: WhatsApp audio transcription requires WHATSAPP_ACCESS_TOKEN and an audio transcription provider.'
      );
    }

    case 'whatsapp.parse_media_document': {
      asRequiredString(args['mediaId'], 'mediaId');
      throw new Error(
        'PROVIDER_NOT_CONFIGURED: WhatsApp media document parsing requires WHATSAPP_ACCESS_TOKEN and a document parser provider.'
      );
    }

    default:
      return { handled: false };
  }
}

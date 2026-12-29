import { resolveLanguageCode } from '@stellar-whatsapp/i18n';
import { webhookAccess } from './webhooks';
import { linkedWhatsAppIdentity } from '../whatsapp-template';
import { walletPolicy, resolveEffectiveWalletPolicy, limitView } from '../approval/limits';
import { fxAlertViews } from '@stellar-whatsapp/intelligence';
import {
  ownsAnchorSession,
  merchantChargePage,
  resolveEffectiveChargeState,
  ownedMerchantCharge,
  type MerchantHistoryQuery,
  walletApprovalState,
  paymentLinkView,
  draftLimitViews,
  preparationBounds,
} from '@stellar-whatsapp/intelligence';
import { readVerification } from './verification';
import { fiat } from './contract';
import {
  deployedArcAddress,
  refundRetryAt,
  merchantReceiptDelivery,
  type MerchantChargeRecord,
  type WalletApprovalSessionRecord,
} from '@stellar-whatsapp/db';
import type { WalletSavings } from '@stellar-whatsapp/intelligence';
import { z } from 'zod';
import { openValue, readApprovalToken } from '../approval/finality';
import { parseStoredApprovalSession } from '../approval/routes';
import { sharedClaimCode, claimUrl, matchesClaimCode } from '../approval/claim-code';
import { addressedPhone } from '../approval/claims';
import { resolveLiveCustomerBalances } from '../balances';
import { receiptState, walletActivity } from '@stellar-whatsapp/intelligence';
import { readCustomerWalletInsights } from '../cashflow';
import {
  walletCashPage,
  cashSummary,
  cashTimeline,
  type ActivityQuery,
} from '@stellar-whatsapp/intelligence';
import { readAnchorWithdrawal } from '../ramp/settlement';
import { readContacts } from './contacts';
import type { WalletAction, WalletCharge, WalletChargePage, WalletView } from './contract';
import type { WalletContext } from './context';
import { WalletFailure } from './operations';

export async function activity(ctx: WalletContext, query: ActivityQuery = {}) {
  const page = await walletActivity(ctx, query);
  if (!page) throw new WalletFailure('INVALID_CURSOR', 400);
  if ('id' in query && !page.activity.length) throw new WalletFailure('RECEIPT_UNAVAILABLE', 404);
  return {
    ...page,
    activity: page.activity.map((row) => ({
      ...row,
      receiptUrl: row.referenceCode
        ? '/v1/wallet/receipts/' + encodeURIComponent(row.referenceCode) + '.png'
        : undefined,
    })),
  };
}

export async function cashHistory(
  ctx: WalletContext,
  query: { cursor?: string; id?: string; locale?: string } = {}
) {
  const { store, wallet, network, secret, now } = ctx;
  const owner = {
    customerId: wallet.customerId,
    workspaceId: wallet.workspaceId,
    walletAddress: wallet.stellarAddress,
    network,
  };
  const focus = query.id ? await store.getAnchorSession(query.id) : null;
  if (query.id && !ownsAnchorSession(owner, focus))
    throw new WalletFailure('CASH_SESSION_UNAVAILABLE', 404);
  const page = focus
    ? { cash: [focus], nextCursor: null }
    : await walletCashPage(store, owner, query.cursor);
  if (!page) throw new WalletFailure('INVALID_CURSOR', 400);
  const cash = await Promise.all(
    page.cash.map(async (item) => {
      const {
        provider,
        kind: mode,
        currency,
        amountCents,
        status,
        expiresAt,
        pickupAvailable,
      } = cashSummary(item, network, now);
      const open = status === 'interactive_ready' && Date.parse(expiresAt) > now.getTime();
      return {
        id: item.id,
        provider,
        mode,
        currency,
        amountCents,
        status,
        expiresAt,
        url: open && item.interactiveUrl?.startsWith('https://') ? item.interactiveUrl : null,
        pickupAvailable: !!secret && pickupAvailable,
        readyToPay:
          ctx.canSubmit &&
          status === 'pending_user_transfer_start' &&
          !!(await readAnchorWithdrawal(store, wallet.customerId, item.id, now)),
      };
    })
  );
  return {
    cash,
    nextCashCursor: page.nextCursor,
    ...(focus
      ? {
          uiSpec: cashTimeline(
            resolveLanguageCode(query.locale ?? wallet.locale),
            cashSummary(focus, network, now),
            focus
          ),
        }
      : {}),
  };
}

export function chargeView(
  { origin, now }: Pick<WalletContext, 'origin' | 'now'>,
  charge: MerchantChargeRecord
): WalletCharge {
  const { id, mode, concept, currency, amountCents, createdAt, paymentCode, paymentCodeExpiresAt } =
    charge;
  const { effectiveStatus: status } = resolveEffectiveChargeState(charge, now);
  return {
    id,
    mode,
    concept,
    currency,
    amountCents: charge.paidAmountCents ?? amountCents,
    receiptDelivery: merchantReceiptDelivery(charge),
    status,
    createdAt,
    expiresAt: paymentCodeExpiresAt,
    payUrl: origin + '/pay/m/' + encodeURIComponent(id),
    qrSvgUrl: origin + '/v1/merchant/charges/' + encodeURIComponent(id) + '/qr.svg',
    paymentCode: status === 'open' ? paymentCode : null,
    paymentCodeExpiresAt,
  };
}

export async function walletCharges(
  ctx: WalletContext,
  options: MerchantHistoryQuery | { id: string } = {}
): Promise<WalletChargePage> {
  if ('id' in options) {
    const charge = await ownedMerchantCharge(ctx.store, ctx.wallet, options.id);
    if (!charge) throw new WalletFailure('CHARGE_UNAVAILABLE', 404);
    return {
      charges: [
        { ...chargeView(ctx, charge), refundRetryAt: await refundRetryAt(ctx.store, charge) },
      ],
      nextChargeCursor: null,
    };
  }
  const page = await merchantChargePage(ctx.store, ctx.wallet, options);
  if (!page) throw new WalletFailure('INVALID_CURSOR', 400);
  return {
    charges: page.charges.map((row) => chargeView(ctx, row)),
    nextChargeCursor: page.nextCursor,
  };
}

export async function approvalView(ctx: WalletContext, record: WalletApprovalSessionRecord) {
  const { now, secret, wallet, approvalOrigin } = ctx;
  if (
    record.customerId !== wallet.customerId ||
    record.workspaceId !== wallet.workspaceId ||
    record.sessionKind === 'onboarding' ||
    (record.sessionKind === 'guardian_update' && !record.consumedAt)
  )
    return null;
  const session = parseStoredApprovalSession(record);
  if (!session) return null;
  const { intent } = session.prepared;
  if (intent.customerId !== wallet.customerId) return null;
  const metadata = session.actionMetadata;
  const kind = metadata?.['merchantChargeId']
    ? 'pay_charge'
    : metadata?.['merchantRefundChargeId']
      ? 'refund'
      : record.sessionKind === 'payment_request' && metadata?.['mode'] === 'pay'
        ? 'pay_request'
        : record.sessionKind;
  const status = walletApprovalState(record, now);
  const savingsAmount =
    status === 'confirmed' && (kind === 'yield_deposit' || kind === 'yield_withdraw')
      ? z
          .object({ amountDisplayCents: z.number().int().positive() })
          .safeParse(record.executionResult?.['savings'])
      : null;
  const receiptDelivery =
    status === 'confirmed' ? receiptState(record.executionResult?.['whatsappReceipt']) : undefined;
  const linkId = (record.executionResult?.['claimableLink'] as { id?: string } | undefined)?.id;
  const token = await readApprovalToken(secret, record, now);
  const approvalUrl =
    typeof token === 'string'
      ? approvalOrigin +
        '/approve/' +
        encodeURIComponent(record.intentId) +
        '?token=' +
        encodeURIComponent(token)
      : undefined;
  const hint = metadata?.['recipientHint'] ?? metadata?.['recipientPhone'];
  const phone = typeof hint === 'string' ? addressedPhone(hint) : null;
  return {
    id: record.intentId,
    kind,
    ...(linkId ? { linkId } : {}),
    label: record.recipientDisplayName,
    status,
    amountCents: savingsAmount?.success
      ? savingsAmount.data.amountDisplayCents
      : intent.displayAmountCents,
    currency: intent.displayCurrency,
    receiptDelivery,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    ...(approvalUrl ? { approvalUrl } : {}),
    ...(phone ? { phone } : {}),
  };
}

export async function getWalletFeatures(
  ctx: WalletContext,
  savings?: WalletSavings,
  action?: WalletAction
): Promise<WalletView['capabilities']> {
  const { tools, wallet, canSubmit, secret, canFundClaim } = ctx;
  const enabled = Boolean(secret && ctx.hooks?.mintPasskeyApprovalCard);
  const currencies = canSubmit && enabled ? [...fiat.options] : [];
  const rampProviders = tools.cashProviders?.(wallet) ?? [];
  const needsExchange =
    !action ||
    action.kind === 'swap' ||
    action.kind === 'quote' ||
    (action.kind === 'permission' &&
      action.terms.allowedActions.some((name) => name.endsWith('fx_convert')));
  const vaults = canSubmit && enabled ? (savings?.vaults ?? []) : [];
  return {
    sendCurrencies: currencies,
    claimCurrencies: canFundClaim ? currencies : [],
    requestCurrencies: enabled ? [...fiat.options] : [],
    merchantWebhooks: !action && (await webhookAccess(ctx)),
    merchantCurrencies: secret ? [...fiat.options] : [],
    swapPairs: enabled && canSubmit && needsExchange ? (await ctx.swaps()).swapPairs : [],
    rampProviders,
    vaults,
    verification: !!(secret && tools.startKycSession),
    policy: enabled && canSubmit && walletPolicy(ctx.env).maxDailyVolumeCents > 0,
    guardian: false,
    permissions: enabled,
    permissionBounds: preparationBounds,
    alertPairs:
      secret && (!action || action.kind === 'alert')
        ? ((await tools.resolveFxAlerts?.(wallet))?.pairs ?? [])
        : [],
  };
}

export async function walletOverview(
  ctx: WalletContext,
  tzOffsetMinutes: number,
  locale?: string
): Promise<WalletView> {
  const { wallet, store, origin, now, env, network, secret } = ctx;
  const { customerId, workspaceId } = wallet;
  const scope = {
    store,
    workspaceId,
    actorId: customerId,
    customerId,
    scope: 'personal' as const,
    now: () => now,
  };
  const live = await resolveLiveCustomerBalances({
    ...scope,
    liveRpc: ctx.liveRpc,
    stellarNetwork: network,
    stellarAdapter: ctx.stellarAdapter,
    fetchImpl: ctx.fetchImpl,
    arcRpcUrl: env.ARC_RPC_URL,
    goldskyEdgeApiKey: env.GOLDSKY_EDGE_API_KEY,
    horizonUrl: env.STELLAR_HORIZON_URL,
    sorobanRpcUrl: env.STELLAR_SOROBAN_RPC_URL,
    savingsVaults: env.STELLAR_SAVINGS_VAULTS ?? '',
  });
  const [
    stats,
    page,
    available,
    contacts,
    sessions,
    links,
    charges,
    cash,
    verification,
    policy,
    alerts,
    permissions,
    guardians,
    noticeIdentity,
  ] = await Promise.all([
    readCustomerWalletInsights({
      ...scope,
      tzOffsetMinutes,
      locale: locale ?? wallet.locale ?? 'es',
      resolveBalances: async () => live,
      fetchLiveFxRate: ctx.tools.fetchLiveFxRate,
    }),
    activity(ctx),
    getWalletFeatures(ctx, live.savings),
    readContacts(ctx),
    store.listWalletApprovalSessions(customerId, undefined, now.toISOString()),
    store.listClaimablePaymentLinks(customerId, undefined, now.toISOString()),
    walletCharges(ctx),
    cashHistory(ctx),
    readVerification(ctx),
    resolveEffectiveWalletPolicy({
      store,
      customerId,
      wallet,
      basePolicy: walletPolicy(ctx.env),
      now,
    }),
    store.listFxRateAlerts({ customerId }),
    store.listSessionDelegations(customerId, now.toISOString()),
    store.listWalletGuardians(customerId),
    linkedWhatsAppIdentity(store, wallet),
  ]);
  const approvals = (await Promise.all(sessions.map((row) => approvalView(ctx, row)))).filter(
    (row) => row !== null
  );
  const wrappedLinks = new Map<string, string>();
  for (const session of sessions) {
    const result = session.executionResult;
    const id = (result?.['claimableLink'] as { id?: string } | undefined)?.id;
    if (
      id &&
      session.workspaceId === workspaceId &&
      result?.['status'] === 'approved' &&
      typeof result['wrappedLink'] === 'string'
    )
      wrappedLinks.set(id, result['wrappedLink']);
  }
  return {
    ok: true,
    expiresAt: ctx.expiresAt,
    access: {
      passkeyMatchesSite: ctx.passkeyMatchesSite,
      priorGuardian: guardians.some((guardian) => guardian.status === 'active'),
    },
    profile: {
      receiptOptIn: noticeIdentity
        ? !noticeIdentity.optedOutAt &&
          (noticeIdentity.receiptOptIn || !noticeIdentity.receiptChoiceAt)
        : null,
      name: wallet.displayName,
      phone: wallet.whatsappUserId!,
      locale: wallet.locale,
      avatarUrl: contacts.avatarUrl,
    },
    contacts: contacts.contacts,
    permissions: await draftLimitViews({
      wallet,
      customerId,
      workspaceId,
      rows: permissions,
      sessions,
      nowIso: now.toISOString(),
    }),
    capabilities: available,
    accounts: [
      { network, address: wallet.stellarAddress },
      ...(deployedArcAddress(wallet)
        ? [{ network: wallet.arcNetwork, address: wallet.arcAddress }]
        : []),
    ],
    balances:
      live.walletLinked && !live.rpcErrors?.length
        ? live.balances.map(({ currency, assetCode, network: source, availableCents }) => ({
            currency,
            assetCode,
            network: source,
            availableCents,
          }))
        : null,
    insights: stats.insights,
    insightsSpec: stats.uiSpec,
    ...page,
    approvals,
    ...charges,
    links: await Promise.all(
      links
        .filter((row) => row.workspaceId === workspaceId)
        .map(async (row): Promise<WalletView['links'][number]> => {
          const { id, currency, amountCents, expiresAt } = row;
          const kind = row.kind === 'payment_request' ? 'payment_request' : 'claimable_link';
          const { status } = paymentLinkView(row, now.toISOString());
          const phone = addressedPhone(row.recipientHint);
          let url: string | undefined;
          if (kind === 'payment_request' && status === 'open')
            url = origin + '/pay/' + encodeURIComponent(id);
          if (kind === 'claimable_link' && status === 'funded' && secret && row.txHash) {
            const code = await sharedClaimCode(store, network, secret, row);
            if (code) url = claimUrl(origin, id, code);
            else {
              let wrapped = wrappedLinks.get(id);
              if (!wrapped) {
                const related = await store.listWalletApprovalSessionsByTransaction(
                  network,
                  row.txHash
                );
                const legacy = related.find(
                  (s) =>
                    s.customerId === customerId &&
                    s.workspaceId === workspaceId &&
                    s.executionResult?.['status'] === 'approved'
                )?.executionResult?.['wrappedLink'];
                if (typeof legacy === 'string') wrapped = legacy;
              }
              const value =
                wrapped &&
                (await openValue(secret, 'wallet-link:' + customerId + ':' + id, wrapped).catch(
                  () => null
                ));
              if (typeof value === 'string' && URL.canParse(value)) {
                const parsed = new URL(value);
                const oldCode =
                  parsed.searchParams.get('code') ??
                  new URLSearchParams(parsed.hash.split('?')[1]).get('code');
                if (oldCode && (await matchesClaimCode(oldCode, row.claimCodeHash)))
                  url = claimUrl(origin, id, oldCode);
              }
            }
          }
          return {
            id,
            kind,
            amountCents,
            currency,
            status,
            expiresAt,
            url,
            phone: phone ?? undefined,
          };
        })
    ),
    ...cash,
    verification,
    limits: limitView(policy),
    alerts: await fxAlertViews(wallet, alerts, available.alertPairs),
  };
}

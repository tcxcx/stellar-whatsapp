import type { PendingSep45Login } from '@stellar-whatsapp/wallet-stellar';
import { AnchorError, prepareMoneyGramLogin, startAnchorSession } from '../ramp/provider';
import { linkedWhatsAppIdentity } from '../whatsapp-template';
import { LimitFailure } from '../approval/limits';
import { cancelFxAlert, fxAlertConsent, supportsAlertPair } from '@stellar-whatsapp/intelligence';
import {
  centsToDollarString,
  isProviderNotConfiguredError,
  isToolExecutionError,
  resolveEffectiveChargeState,
  ownedMerchantCharge,
} from '@stellar-whatsapp/intelligence';
import { requireMainAccountFunds } from '../balances';
import { createPreparationLimit, revokePreparationLimit } from '@stellar-whatsapp/intelligence';
import { anchorDisplayName, isMoneyGramAnchorDomain } from '@stellar-whatsapp/wallet-stellar';
import { setMerchantReportSchedule } from '../merchant/reports';
import { matchesClaimCode } from '../approval/claim-code';
import { releaseMerchantRefund } from '@stellar-whatsapp/db';
import type { PendingApprovalRecord } from '@stellar-whatsapp/db';
import { createWalletMerchantCharge, stageWalletMerchantRefund } from '../merchant/routes';
import { readAnchorWithdrawal } from '../ramp/settlement';
import { addressedPhone, returnExpiredClaim } from '../approval/claims';
import { readVerification } from './verification';
import { editContact } from './contacts';
import { payMeeting } from './nearby';
import { askForTestMoney } from './test-money';
import type { WalletAction } from './contract';
import type { WalletContext } from './context';
import { WalletFailure, type ActionSuccess, type Execution } from './operations';
import { approvalView, chargeView, getWalletFeatures } from './overview';
import { getPayableRequest, findWalletByPhone } from './payment';

export async function preview(ctx: WalletContext, kind: string, id: string, code?: string) {
  const { store, wallet, now } = ctx;
  if (kind === 'payment_request') {
    const row = await getPayableRequest(store, wallet, id, now);
    if (row)
      return {
        ok: true,
        id: row.link.id,
        label: row.requester.displayName || 'Pasillo',
        note: row.link.note,
        currency: row.link.currency,
        amountCents: row.link.amountCents,
      };
  } else if (kind === 'charge' || kind === 'code') {
    const charge =
      kind === 'charge'
        ? await store.getMerchantCharge(id)
        : await store.getActiveMerchantChargeByCode(id, now.toISOString());
    if (
      charge &&
      charge.metadata['network'] === wallet.stellarNetwork &&
      charge.merchantCustomerId !== wallet.customerId &&
      resolveEffectiveChargeState(charge, now).effectiveStatus === 'open'
    ) {
      return {
        ok: true,
        id: charge.id,
        label: charge.concept,
        currency: charge.currency,
        amountCents: charge.fixedAmount ? charge.amountCents : null,
      };
    }
  } else if (kind === 'claimable_link') {
    const row = await store.getClaimablePaymentLink(id);
    const hint = addressedPhone(row?.recipientHint);
    const available =
      row?.status === 'funded' &&
      row.expiresAt > now.toISOString() &&
      (await matchesClaimCode(code, row.claimCodeHash)) &&
      (!hint || hint === addressedPhone(wallet.whatsappUserId));
    const claimant =
      row?.claimedByCustomerId === wallet.customerId &&
      ['claimed', 'redeeming', 'reversed', 'funding_reversed', 'review_required'].includes(
        row.status
      );
    if (
      row?.kind === 'claimable_link' &&
      row.senderCustomerId !== wallet.customerId &&
      (available || claimant)
    ) {
      const sender = await store.getCustomerWallet(row.senderCustomerId);
      if (sender?.stellarNetwork === wallet.stellarNetwork)
        return {
          ok: true,
          id,
          status: row.status,
          label: sender.displayName || 'Pasillo',
          note: row.note,
          currency: row.currency,
          amountCents: row.amountCents,
        };
    }
  }
  throw new WalletFailure('LINK_UNAVAILABLE', 404);
}

async function authorize(
  ctx: WalletContext,
  approval: PendingApprovalRecord
): Promise<ActionSuccess> {
  const { wallet, store } = ctx;
  try {
    const minted = await ctx.hooks?.mintPasskeyApprovalCard?.({
      approval,
      userId: wallet.customerId,
      customerId: wallet.customerId,
      channel: 'whatsapp',
      threadId: wallet.whatsappUserId!,
      locale: wallet.locale ?? undefined,
    });
    if (!minted || new URL(minted.approvalUrl).origin !== ctx.approvalOrigin)
      throw new WalletFailure('APPROVAL_UNAVAILABLE', 503);
    return { ok: true, intentId: minted.intentId, approvalUrl: minted.approvalUrl };
  } catch (err) {
    await store.decideApproval({
      workspaceId: approval.workspaceId,
      approvalId: approval.id,
      actorUserId: wallet.customerId,
      decision: 'cancelled',
    });
    if (approval.actionType === 'wallet.merchant_refund')
      await releaseMerchantRefund(store, approval, ctx.now);
    if (err instanceof WalletFailure) throw err;
    if (err instanceof LimitFailure) throw new WalletFailure(err.code, err.status);
    if (err instanceof Error && err.message === 'DELEGATION_UNAVAILABLE')
      throw new WalletFailure(err.message, 409);
    if (
      err instanceof Error &&
      /^(?:SELF_PAYMENT|INVALID_ADDRESS|RECIPIENT_REQUIRED|RECIPIENT_AMBIGUOUS|WALLET_NETWORK_MISMATCH|REQUEST_UNAVAILABLE|CHARGE_UNAVAILABLE|INVALID_PHONE|INVALID_AMOUNT|WITHDRAWAL_NOT_READY|PAYMENT_SIMULATION_FAILED)$/.test(
        err.message
      )
    )
      throw new WalletFailure(err.message, 422);
    throw new WalletFailure('APPROVAL_UNAVAILABLE', 503);
  }
}

function paymentFailure(error: unknown): never {
  if (
    error instanceof AnchorError &&
    (error.status === 422 || error.status === 503 || error.status === 403 || error.status === 409)
  )
    throw new WalletFailure(error.code, error.status);
  if (isToolExecutionError(error) && error.code === 'INSUFFICIENT_BALANCE')
    throw new WalletFailure(error.code, 422);
  if (isProviderNotConfiguredError(error) && error.provider === 'WALLET_BALANCES')
    throw new WalletFailure('PROVIDER_NOT_READY', 503);
  throw error;
}

export async function executeWalletAction(
  ctx: WalletContext,
  action: WalletAction,
  pending?: PendingSep45Login
): Promise<Execution> {
  const { wallet, store, now, tools, network } = ctx;
  const { workspaceId, customerId } = wallet;
  const capabilities = await getWalletFeatures(
    ctx,
    action.kind === 'savings' ? await tools.resolveSavings?.(wallet) : undefined,
    action
  );
  const unavailable = (): never => {
    throw new WalletFailure('PROVIDER_UNAVAILABLE', 503);
  };
  const stage = async (
    actionType: string,
    summary: string,
    amountCents: number,
    currency: string,
    payload: Record<string, unknown>
  ) => {
    if (
      action.kind === 'send' ||
      action.kind === 'pay_request' ||
      action.kind === 'pay_charge' ||
      action.kind === 'cashout' ||
      (action.kind === 'savings' && action.mode === 'deposit')
    ) {
      await requireMainAccountFunds(
        wallet,
        network,
        ctx.liveRpc === false ? null : ctx.stellarAdapter,
        currency,
        amountCents
      ).catch(paymentFailure);
    }
    const approval = await store.stageApproval({
      workspaceId,
      createdByUserId: customerId,
      actionType,
      summary,
      amountCents,
      currency,
      payload,
      sourceChannel: 'web',
      now,
    });
    return authorize(ctx, approval);
  };
  switch (action.kind) {
    case 'receipt_preference': {
      const identity = await linkedWhatsAppIdentity(store, wallet);
      if (!identity) throw new WalletFailure('WALLET_NOT_LINKED', 403);
      const updated = await store.updateWhatsAppNotices({
        id: identity.id,
        workspaceId,
        userId: customerId,
        source: 'wallet',
        action: action.enabled ? 'enable' : 'disable',
        at: now.toISOString(),
      });
      if (!updated || updated.receiptOptIn !== action.enabled)
        throw new WalletFailure('REQUEST_CHANGED', 409);
      ctx.changed();
      return { ok: true };
    }
    case 'test_money':
      if (!(await askForTestMoney(ctx))) throw new WalletFailure('TEST_MONEY_UNAVAILABLE');
      ctx.changed();
      return { ok: true };
    case 'save_contact':
    case 'remove_contact':
      return editContact(ctx, action);
    case 'schedule_report': {
      try {
        const reportSchedule = await setMerchantReportSchedule(ctx, action.cadence);
        return { ok: true, reportSchedule };
      } catch (error) {
        if (error instanceof Error && error.message === 'WALLET_NOT_LINKED')
          throw new WalletFailure('WALLET_NOT_LINKED', 403);
        return unavailable();
      }
    }
    case 'charge': {
      if (!capabilities.merchantCurrencies.includes(action.currency)) return unavailable();
      if (action.mode === 'static_qr' ? action.amountCents !== undefined : !action.amountCents)
        throw new WalletFailure('INVALID_AMOUNT', 400);
      const result = await createWalletMerchantCharge({
        ...action,
        store,
        customerId,
        origin: ctx.origin,
        now,
      });
      return { ok: true, charge: chargeView(ctx, result.charge) };
    }
    case 'cancel_charge': {
      if (!(await ownedMerchantCharge(store, wallet, action.id)))
        throw new WalletFailure('CHARGE_UNAVAILABLE', 404);
      const cancelled = await store.cancelMerchantChargeAtomic(action.id, now.toISOString());
      if (!cancelled) throw new WalletFailure('CHARGE_UNAVAILABLE');
      await ctx.tools.notifyMerchantChange?.(cancelled, 'charge.cancelled');
      return { ok: true };
    }
    case 'refund': {
      if (!ctx.canSubmit) return unavailable();
      const { approval, charge } = await stageWalletMerchantRefund({
        store,
        customerId,
        chargeId: action.id,
        reason: action.reason,
        now,
      });
      const review = await authorize(ctx, approval);
      await ctx.tools.notifyMerchantChange?.(charge, 'charge.refund_pending');
      return review;
    }
    case 'return_link': {
      const link = await store.getClaimablePaymentLink(action.id);
      if (
        !link ||
        link.kind !== 'claimable_link' ||
        link.workspaceId !== workspaceId ||
        link.senderCustomerId !== customerId
      )
        throw new WalletFailure('LINK_UNAVAILABLE', 404);
      const result = await returnExpiredClaim({
        store,
        env: ctx.env,
        now: () => now,
        linkId: link.id,
        fetchImpl: ctx.fetchImpl,
      });
      if (result.status === 409) throw new WalletFailure('LINK_UNAVAILABLE', 409);
      if (!result.ok) throw new WalletFailure('PAYOUT_UNAVAILABLE', 503);
      return { ok: true, status: result.status === 200 ? 'returned' : 'submitted' };
    }
    case 'cancel_request': {
      const row = await store.getClaimablePaymentLink(action.id);
      if (
        !row ||
        row.kind !== 'payment_request' ||
        row.workspaceId !== workspaceId ||
        row.senderCustomerId !== customerId
      )
        throw new WalletFailure('REQUEST_UNAVAILABLE', 404);
      if (
        !(await store.updateClaimablePaymentLinkStatus(row.id, {
          expectedStatus: 'open',
          status: 'cancelled',
          updatedAt: now.toISOString(),
        }))
      )
        throw new WalletFailure('REQUEST_UNAVAILABLE');
      return { ok: true };
    }
    case 'retry_approval':
    case 'cancel_approval': {
      const record = await store.getWalletApprovalSession(action.id);
      const view = record ? await approvalView(ctx, record) : null;
      if (!record || !view?.approvalUrl || view.status !== 'pending')
        throw new WalletFailure('APPROVAL_UNAVAILABLE');
      if (action.kind === 'retry_approval')
        return { ok: true, intentId: record.intentId, approvalUrl: view.approvalUrl };
      const token = new URL(view.approvalUrl).searchParams.get('token');
      if (!token || !(await ctx.reject(record.intentId, token)).ok)
        throw new WalletFailure('APPROVAL_UNAVAILABLE');
      return { ok: true };
    }
    case 'send': {
      if (!capabilities.sendCurrencies.includes(action.currency)) return unavailable();
      const { recipient, amountCents, currency } = action;
      if (recipient.kind === 'link' && !capabilities.claimCurrencies.includes(currency))
        return unavailable();
      if (
        recipient.kind === 'phone' &&
        !capabilities.claimCurrencies.includes(currency) &&
        !(await findWalletByPhone(store, recipient.phone))
      )
        return unavailable();
      const pay = (destination: Record<string, string>) =>
        stage(
          recipient.kind === 'link' ? 'wallet.claimable_payment_link' : 'whatsapp.execute_transfer',
          'Send payment',
          amountCents,
          currency,
          {
            ...destination,
            source: 'primary',
            note: action.note,
            preparationId: action.delegationId,
          }
        );
      if (recipient.kind === 'nearby')
        return payMeeting(ctx, recipient.meetingId, { amountCents, currency }, (receiver) =>
          pay({ nearbyCustomerId: receiver })
        );
      return pay(
        recipient.kind === 'wallet'
          ? { recipientAddress: recipient.address }
          : recipient.kind === 'phone'
            ? { recipientPhone: recipient.phone }
            : {}
      );
    }
    case 'request': {
      if (!capabilities.requestCurrencies.includes(action.currency)) return unavailable();
      return stage(
        'wallet.payment_request',
        'Request payment',
        action.amountCents,
        action.currency,
        { payerWaId: action.phone, note: action.note }
      );
    }
    case 'pay_request': {
      const row = await preview(ctx, 'payment_request', action.id);
      if (
        !row.amountCents ||
        !capabilities.sendCurrencies.some((currency) => row.currency === currency)
      )
        return unavailable();
      return stage('wallet.pay_request', row.label, row.amountCents, row.currency, {
        requestId: row.id,
      });
    }
    case 'pay_charge': {
      const row = await preview(ctx, 'charge', action.id);
      if (!capabilities.sendCurrencies.some((currency) => row.currency === currency))
        return unavailable();
      const amount = row.amountCents ?? action.amountCents;
      if (!amount || (action.amountCents && action.amountCents !== amount))
        throw new WalletFailure('INVALID_AMOUNT', 400);
      return stage('wallet.pay_charge', row.label, amount, row.currency, { chargeId: row.id });
    }
    case 'kyc': {
      if (!capabilities.verification || !tools.startKycSession) return unavailable();
      const previous = await readVerification(ctx);
      if (previous.status === 'approved') throw new WalletFailure('ALREADY_VERIFIED');
      if (previous.status === 'in_review') throw new WalletFailure('VERIFICATION_IN_REVIEW');
      if (previous.url) return { ok: true, url: previous.url };
      const session = await tools.startKycSession({
        customerId,
        locale: wallet.locale ?? undefined,
      });
      if (!session.verificationUrl.startsWith('https://')) return unavailable();
      return { ok: true, url: session.verificationUrl };
    }
    case 'ramp': {
      const provider = capabilities.rampProviders.find(
        (p) =>
          p.id === action.provider &&
          p.currency === action.currency &&
          p.modes.includes(action.mode)
      );
      if (!provider) return unavailable();
      if (provider.requiresPasskey && !action.login) {
        if (action.mode === 'withdraw')
          await requireMainAccountFunds(
            wallet,
            network,
            ctx.stellarAdapter,
            action.currency,
            action.amountCents
          ).catch(paymentFailure);
        const privateLogin = await prepareMoneyGramLogin(
          ctx.env,
          wallet.stellarAddress,
          ctx.fetchImpl
        ).catch(paymentFailure);
        return {
          ok: true,
          privateLogin,
          cashLogin: {
            credentialId: wallet.passkeyCredentialId,
            rpId: wallet.passkeyRpId,
            challenge: privateLogin.challenge,
            expiresAt: new Date(
              Math.min(now.getTime() + 90_000, Date.parse(ctx.expiresAt))
            ).toISOString(),
          },
        };
      }
      if (
        Boolean(action.login) !== Boolean(provider.requiresPasskey) ||
        Boolean(pending) !== Boolean(provider.requiresPasskey)
      )
        return unavailable();
      const base = {
        customerId,
        workspaceId,
        network,
        amount: centsToDollarString(action.amountCents),
        kind: action.mode,
        lang: wallet.locale ?? 'es',
      };
      const assetCode = provider.currency === 'USD' ? 'USDC' : 'EURC';
      const launch =
        action.login && pending
          ? startAnchorSession(store, base, ctx.env, now, ctx.fetchImpl, ctx.stellarAdapter, {
              pending,
              proof: {
                ...action.login,
                expectedOrigin: ctx.origin,
                expectedRpId: wallet.passkeyRpId,
              },
            })
          : provider.id === 'moneygram'
            ? tools.startMoneyGramRamp?.(base)
            : tools.startSep24Ramp?.({ ...base, anchorDomain: provider.id, assetCode });
      const session = await launch?.catch(paymentFailure);
      if (
        !session?.interactiveUrl?.startsWith('https://') ||
        session.customerId !== customerId ||
        session.workspaceId !== workspaceId ||
        session.walletAddress !== wallet.stellarAddress ||
        session.network !== network ||
        session.assetCode !== assetCode ||
        session.kind !== action.mode ||
        session.amountCents !== action.amountCents ||
        session.status !== 'interactive_ready' ||
        session.expiresAt <= now.toISOString() ||
        (provider.id === 'moneygram'
          ? !isMoneyGramAnchorDomain(network, session.anchorDomain)
          : session.anchorDomain !== provider.id)
      )
        return unavailable();
      ctx.changed();
      return { ok: true, url: session.interactiveUrl };
    }
    case 'cashout': {
      if (!ctx.canSubmit) return unavailable();
      const withdrawal = await readAnchorWithdrawal(store, customerId, action.id, now);
      if (!withdrawal || withdrawal.network !== network)
        throw new WalletFailure('WITHDRAWAL_NOT_READY');
      return stage(
        'wallet.anchor_cashout',
        anchorDisplayName(network, withdrawal.session.anchorDomain),
        withdrawal.amountCents,
        withdrawal.asset === 'USDC' ? 'USD' : 'EUR',
        { anchorSessionId: withdrawal.session.id }
      );
    }
    case 'permission': {
      if (!capabilities.permissions) return unavailable();
      if (
        action.terms.allowedActions.some((name) => name.endsWith('fx_convert')) &&
        !capabilities.swapPairs.length
      )
        return unavailable();
      const { approval } = await createPreparationLimit(store, wallet, now, action.terms, (draft) =>
        stage(draft.actionType, draft.summary, draft.amountCents, draft.currency, draft.payload)
      );
      return approval;
    }
    case 'revoke_permission': {
      if (!(await revokePreparationLimit(store, wallet, action.id, now.toISOString())))
        throw new WalletFailure('DELEGATION_UNAVAILABLE', 409);
      return { ok: true };
    }
    case 'policy': {
      if (!capabilities.policy) return unavailable();
      const { dailyLimitCents, singleTxLimitCents } = action;
      if (singleTxLimitCents > dailyLimitCents) throw new WalletFailure('INVALID_LIMIT', 400);
      return stage('wallet.update_spending_policy', 'Update limits', 0, 'USD', {
        dailyLimitCents,
        singleTxLimitCents,
      });
    }
    case 'savings': {
      const vault = capabilities.vaults.find((v) => v.id === action.vaultId);
      if (!vault) return unavailable();
      if (action.mode === 'withdraw' && action.amountCents > vault.balanceCents)
        throw new WalletFailure('INSUFFICIENT_BALANCE', 422);
      return stage('wallet.yield_' + action.mode, vault.name, action.amountCents, vault.currency, {
        vaultId: vault.id,
        amountCents: action.amountCents,
      });
    }
    case 'alert': {
      if (!capabilities.alertPairs.length || !wallet.whatsappUserId) return unavailable();
      if (!supportsAlertPair(capabilities.alertPairs, action))
        throw new WalletFailure('INVALID_CURRENCIES', 400);
      const terms = {
        baseCurrency: action.fromCurrency,
        quoteCurrency: action.toCurrency,
        direction: action.direction,
        targetRateMicros: action.rateMicros,
      };
      const consentBinding = await fxAlertConsent(wallet, terms);
      await store.createFxRateAlert({
        customerId,
        workspaceId,
        whatsappUserId: wallet.whatsappUserId,
        ...terms,
        consentBinding,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
      return { ok: true };
    }
    case 'cancel_alert': {
      if (!(await cancelFxAlert(store, wallet, action.id, now)))
        throw new WalletFailure('ALERT_UNAVAILABLE');
      return { ok: true };
    }
    case 'quote': {
      if (!capabilities.permissions) return unavailable();
      return { ok: true, quote: await ctx.swaps().quote(action) };
    }
    case 'swap': {
      if (!capabilities.permissions) return unavailable();
      const quote = await ctx.swaps().lockQuote(action.quoteId).catch(paymentFailure);
      return stage(
        'multicurrency_fx_convert',
        'Currency exchange',
        quote.amountCents,
        quote.fromCurrency,
        { ...quote, kind: 'multicurrency_fx_convert', preparationId: action.delegationId }
      );
    }
    case 'delete_account': {
      if (!ctx.passkeyMatchesSite) throw new WalletFailure('PASSKEY_SITE', 409);
      const check = await ctx.checkAccountDeletion();
      if (!check.eligible) {
        const blocker = check.blockers[0]!;
        const status =
          blocker.code === 'BALANCE_UNAVAILABLE' || blocker.code === 'MEMORY_UNAVAILABLE'
            ? 503
            : 409;
        throw new WalletFailure(blocker.code, status);
      }
      const staged = await ctx.stageAccountDeletion(check);
      return { ok: true, intentId: staged.intentId, approvalUrl: staged.approvalUrl };
    }
  }
}

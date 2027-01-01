import { activityExport, activityQuery } from '@stellar-whatsapp/activity';
import { webhookSettings, changeWebhook } from './webhooks';
import { MERCHANT_REPORT_CADENCES } from '@stellar-whatsapp/db';
import { readPickupReference } from '../ramp/settlement';
import { AnchorError } from '../ramp/provider';
import { cashCorridors, moneyGramTerms } from '../ramp/estimate';
import { merchantHistoryQuery } from '@stellar-whatsapp/intelligence';
import { merchantReport } from '../merchant/reports';
import { renderSavedReceipt } from '../receipts';
import type { Context } from 'hono';
import { meetingCommand, splitCommand } from '@stellar-whatsapp/nearby';
import { z } from 'zod';
import type { WalletContext } from './context';
import { executeWalletAction, preview } from './actions';
import { getAvatar } from './contacts';
import { commandKey, chargeLookup, walletActionSchema } from './contract';
import { activity, activityFile } from './activity';
import { cashHistory, walletCharges, walletOverview } from './overview';
import { changeMeeting, readMeeting } from './nearby';
import { runWalletCommand, WalletFailure } from './operations';
import { scanReceipt } from './receipt';
import { changeSplit, listSplits, readSplit } from './split';
import { pasilloFaq, SUPPORT_CONTACT_EMAIL } from '../support/faq';
import {
  callReplyUsWidget,
  resolveReplyUsAppConfig,
  supportMessageInputSchema,
} from '../support/replyus';
import { normalizeSupportedLanguage } from '@stellar-whatsapp/i18n';

const walletLocale = z.enum(['en', 'es', 'pt', 'ar']).optional();
const cashPageQuery = z.union([
  z.strictObject({ id: z.string().regex(/^[a-zA-Z0-9_:-]{1,128}$/), locale: walletLocale }),
  z.strictObject({ cursor: z.string().min(1).max(1024).optional() }),
]);
const referenceId = z.strictObject({ id: z.string().min(1).max(160) });
const cashEstimate = z.strictObject({
  countryCode: z.string().regex(/^[A-Z]{2}$/),
  amountCents: z.number().int().positive().safe(),
});
const reportOptions = z.strictObject({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});
const chargeOptions = z.union([chargeLookup, merchantHistoryQuery]);
const overviewOptions = z.object({
  tzOffsetMinutes: z.coerce.number().int().min(-840).max(840).default(0),
  locale: walletLocale,
});
const linkOptions = z.object({
  kind: z.enum(['payment_request', 'charge', 'code', 'claimable_link']),
  id: z.string().trim().min(1).max(160),
});
const claimSecret = z.strictObject({ code: z.string().min(8).max(256) });

export async function respondToWallet(c: Context, ctx: WalletContext) {
  const { req } = c;
  switch (req.path) {
    case '/v1/wallet/webhooks': {
      if (req.method === 'GET') return c.json({ ok: true, ...(await webhookSettings(ctx)) });
      if (req.header('content-type')?.split(';')[0]?.trim() !== 'application/json')
        throw new WalletFailure('JSON_REQUIRED', 400);
      const raw = await req.text();
      if (raw.length > 16_384) throw new WalletFailure('INVALID_REQUEST', 400);
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        throw new WalletFailure('INVALID_REQUEST', 400);
      }
      return c.json({ ok: true, ...(await changeWebhook(ctx, body)) });
    }
    case '/v1/wallet/nearby': {
      if (req.header('content-type')?.split(';')[0]?.trim() !== 'application/json')
        throw new WalletFailure('JSON_REQUIRED', 400);
      const command = meetingCommand.safeParse(await req.json().catch(() => null));
      if (!command.success) throw new WalletFailure('INVALID_REQUEST', 400);
      return c.json(await changeMeeting(ctx, command.data));
    }
    case '/v1/wallet/receipts':
      return c.json(await scanReceipt(ctx, new Uint8Array(await req.arrayBuffer())));
    case '/v1/wallet/splits': {
      if (req.method === 'GET') return c.json(await listSplits(ctx));
      if (req.header('content-type')?.split(';')[0]?.trim() !== 'application/json')
        throw new WalletFailure('JSON_REQUIRED', 400);
      const command = splitCommand.safeParse(await req.json().catch(() => null));
      if (!command.success) throw new WalletFailure('INVALID_REQUEST', 400);
      return c.json(await changeSplit(ctx, command.data));
    }
    case '/v1/wallet/cash-reference': {
      if (req.header('content-type')?.split(';')[0]?.trim() !== 'application/json')
        throw new WalletFailure('JSON_REQUIRED', 400);
      const input = referenceId.safeParse(await req.json().catch(() => null));
      if (!input.success) throw new WalletFailure('INVALID_REQUEST', 400);
      const reference =
        ctx.secret &&
        (await readPickupReference(ctx.store, ctx.wallet.customerId, input.data.id, ctx.secret));
      if (!reference) throw new WalletFailure('PICKUP_NOT_AVAILABLE', 404);
      return c.json({ ok: true, reference });
    }
    case '/v1/wallet/cash-terms': {
      if (!ctx.secret || ctx.env.STELLAR_NETWORK !== ctx.network || !ctx.tools.startMoneyGramRamp)
        throw new WalletFailure('PROVIDER_UNAVAILABLE', 503);
      try {
        const terms = await moneyGramTerms(ctx.env, ctx.fetchImpl);
        const withdraw =
          ctx.canSubmit && ctx.liveRpc !== false && ctx.hooks?.mintPasskeyApprovalCard
            ? terms.withdraw
            : null;
        return c.json({
          ok: true,
          deposit: terms.deposit,
          withdraw,
          estimates: Boolean(withdraw && terms.estimates && ctx.tools.quoteRemittance),
        });
      } catch {
        throw new WalletFailure('PROVIDER_UNAVAILABLE', 503);
      }
    }
    case '/v1/wallet/cash-estimate': {
      if (req.header('content-type')?.split(';')[0]?.trim() !== 'application/json')
        throw new WalletFailure('JSON_REQUIRED', 400);
      const input = cashEstimate.safeParse(await req.json().catch(() => null));
      if (!input.success) throw new WalletFailure('INVALID_AMOUNT', 400);
      const route = cashCorridors(ctx.env).find(
        (row) => row.countryCode === input.data.countryCode
      );
      if (
        !route ||
        ctx.env.STELLAR_NETWORK !== ctx.network ||
        !ctx.canSubmit ||
        ctx.liveRpc === false ||
        !ctx.tools.quoteRemittance ||
        !ctx.tools.startMoneyGramRamp
      )
        throw new WalletFailure('PROVIDER_UNAVAILABLE', 503);
      try {
        const estimate = await ctx.tools.quoteRemittance({
          sendCurrency: 'USD',
          sendAmountCents: input.data.amountCents,
          destinationCountry: route.countryCode,
          deliveryRail: 'cash_pickup',
        });
        return c.json({ ok: true, estimate });
      } catch (error) {
        if (error instanceof AnchorError && error.status === 422)
          throw new WalletFailure(error.code, 422);
        throw new WalletFailure('QUOTE_UNAVAILABLE', 503);
      }
    }
    case '/v1/wallet/reports': {
      const options = reportOptions.safeParse(req.query());
      if (!options.success) throw new WalletFailure('INVALID_DATE_RANGE', 400);
      try {
        return c.json({
          ok: true,
          cadences: MERCHANT_REPORT_CADENCES,
          ...(await merchantReport(ctx, options.data)),
        });
      } catch (error) {
        if (error instanceof Error && error.message === 'INVALID_DATE_RANGE')
          throw new WalletFailure('INVALID_DATE_RANGE', 400);
        throw error;
      }
    }
    case '/v1/wallet/deletion-check': {
      return c.json({ ok: true, ...(await ctx.checkAccountDeletion()) });
    }
    case '/v1/wallet/support': {
      const appConfig = resolveReplyUsAppConfig(ctx.env);
      if (req.method === 'GET') {
        const localeInput = walletLocale.safeParse(req.query('locale'));
        if (!localeInput.success) throw new WalletFailure('INVALID_OPTIONS', 400);
        const lang = localeInput.data ?? normalizeSupportedLanguage(ctx.wallet.locale) ?? 'en';
        const ticket = appConfig
          ? await callReplyUsWidget({
              config: appConfig,
              userId: ctx.wallet.customerId,
              workspaceId: ctx.wallet.workspaceId,
              includeGuides: true,
              now: ctx.now,
              fetchImpl: ctx.fetchImpl,
            })
          : ({ status: 'unconfigured' } as const);
        return c.json({
          ok: true as const,
          contactEmail: SUPPORT_CONTACT_EMAIL,
          faq: pasilloFaq(lang),
          ticket,
        });
      }
      if (req.header('content-type')?.split(';')[0]?.trim() !== 'application/json')
        throw new WalletFailure('JSON_REQUIRED', 400);
      const raw = await req.text();
      if (raw.length > 8192) throw new WalletFailure('INVALID_SUPPORT_MESSAGE', 400);
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        throw new WalletFailure('INVALID_SUPPORT_MESSAGE', 400);
      }
      const parsed = supportMessageInputSchema.safeParse(body);
      if (!parsed.success) throw new WalletFailure('INVALID_SUPPORT_MESSAGE', 400);
      if (!appConfig) throw new WalletFailure('SUPPORT_NOT_CONFIGURED', 503);
      const ticket = await callReplyUsWidget({
        config: appConfig,
        userId: ctx.wallet.customerId,
        workspaceId: ctx.wallet.workspaceId,
        message: parsed.data,
        now: ctx.now,
        fetchImpl: ctx.fetchImpl,
      });
      if (ticket.status === 'unavailable') {
        if (ticket.reason === 'rate_limited') throw new WalletFailure('SUPPORT_RATE_LIMITED', 429);
        throw new WalletFailure('SUPPORT_UNAVAILABLE', 503);
      }
      return c.json({ ok: true as const, ticket });
    }
    case '/v1/wallet/overview': {
      const options = overviewOptions.safeParse(req.query());
      if (!options.success) throw new WalletFailure('INVALID_OPTIONS', 400);
      return c.json(await walletOverview(ctx, options.data.tzOffsetMinutes, options.data.locale));
    }
    case '/v1/wallet/cash': {
      const query = cashPageQuery.safeParse(req.query());
      if (
        !query.success ||
        Object.values(req.queries()).some((values) => (values?.length ?? 0) > 1)
      )
        throw new WalletFailure('INVALID_OPTIONS', 400);
      return c.json({ ok: true, ...(await cashHistory(ctx, query.data)) });
    }
    case '/v1/wallet/activity': {
      const query = activityQuery.safeParse(req.query());
      if (
        !query.success ||
        Object.values(req.queries()).some((values) => (values?.length ?? 0) > 1)
      )
        throw new WalletFailure('INVALID_OPTIONS', 400);
      return c.json({ ok: true, ...(await activity(ctx, query.data)) });
    }
    case '/v1/wallet/activity.csv': {
      const query = activityExport.safeParse(req.query());
      if (
        !query.success ||
        Object.values(req.queries()).some((values) => (values?.length ?? 0) > 1)
      )
        throw new WalletFailure('INVALID_OPTIONS', 400);
      return c.body(await activityFile(ctx, query.data), 200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="Pasillo-history.csv"',
      });
    }
    case '/v1/wallet/charges': {
      const options = chargeOptions.safeParse(req.query());
      if (!options.success) throw new WalletFailure('INVALID_OPTIONS', 400);
      return c.json({ ok: true, ...(await walletCharges(ctx, options.data)) });
    }
    case '/v1/wallet/preview': {
      const options = linkOptions.safeParse(req.query());
      if (!options.success) throw new WalletFailure('INVALID_LINK', 400);
      if (req.method === 'GET')
        return c.json(await preview(ctx, options.data.kind, options.data.id));
      if (
        options.data.kind !== 'claimable_link' ||
        req.header('content-type')?.split(';')[0]?.trim() !== 'application/json'
      )
        throw new WalletFailure('INVALID_LINK', 400);
      const parsed = claimSecret.safeParse(await req.json().catch(() => null));
      if (!parsed.success) throw new WalletFailure('INVALID_LINK', 400);
      return c.json(await preview(ctx, options.data.kind, options.data.id, parsed.data.code));
    }
    case '/v1/wallet/actions': {
      if (!ctx.secret) throw new WalletFailure('ACTIONS_NOT_CONFIGURED', 503);
      const key = commandKey.safeParse(req.header('idempotency-key'));
      if (!key.success) throw new WalletFailure('IDEMPOTENCY_KEY_REQUIRED', 400);
      if (req.header('content-type')?.split(';')[0]?.trim() !== 'application/json')
        throw new WalletFailure('JSON_REQUIRED', 400);
      const raw = await req.text();
      if (raw.length > 8192) throw new WalletFailure('INVALID_ACTION', 400);
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        throw new WalletFailure('INVALID_ACTION', 400);
      }
      if (body && typeof body === 'object' && 'kind' in body && body.kind === 'guardian')
        throw new WalletFailure('RECOVERY_UNAVAILABLE', 503);
      const parsed = walletActionSchema.safeParse(body);
      if (!parsed.success) throw new WalletFailure('INVALID_ACTION', 400);
      const result = await runWalletCommand(
        {
          db: ctx.db,
          owner: ctx.wallet,
          secret: ctx.secret,
          action: parsed.data,
          key: key.data,
          now: ctx.now,
        },
        (pending) => executeWalletAction(ctx, parsed.data, pending)
      );
      return c.json(result.body, result.status);
    }
    default:
      if (req.path.startsWith('/v1/wallet/receipts/'))
        return renderSavedReceipt({
          store: ctx.store,
          file: req.param('file') ?? '',
          now: ctx.now,
          owner: ctx.wallet,
        });
      if (req.path.startsWith('/v1/wallet/nearby/'))
        return c.json(await readMeeting(ctx, req.param('id') ?? ''));
      if (req.path.startsWith('/v1/wallet/splits/'))
        return c.json(await readSplit(ctx, req.param('id') ?? ''));
      if (req.path.startsWith('/v1/wallet/avatars/'))
        return getAvatar(ctx, req.param('id') ?? '', req.query('v'));
      throw new WalletFailure('NOT_FOUND', 404);
  }
}

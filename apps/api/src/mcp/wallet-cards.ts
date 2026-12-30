import { MERCHANT_REPORT_CADENCES } from '@stellar-whatsapp/db';
import { encodeQrMatrix, MAX_QR_UTF8_BYTES } from '@stellar-whatsapp/harness';
import { resolveLanguageCode, type SupportedLanguageCode } from '@stellar-whatsapp/i18n';
import type { StatusTableRow, UiBlock, UiSpec, UiTone } from '@stellar-whatsapp/ui/spec';
import { z } from 'zod';
import { cardLabels, type CardLabel } from './card-labels';

export interface WalletCard {
  locale: SupportedLanguageCode;
  uiSpec: UiSpec;
  uri?: string;
  nextUri?: string;
  expiresAt?: string;
  unlinked?: boolean;
  awaitingVerification?: boolean;
  reportControls?: boolean;
}

type CardContext = { locale?: string; checkoutOrigin?: string; now: Date };
export const walletResource = 'pasillo://whatsapp/wallet';
export const chargesResource = 'pasillo://wallet/charges';
export const salesResource = 'pasillo://wallet/sales';

const currency = z.string().regex(/^[A-Z]{3}$/);
const cents = z.number().int().safe();
const amount = { currency, amountCents: cents };
const id = z.string().regex(/^[A-Za-z0-9_:-]{1,128}$/);
const date = z.iso.datetime({ offset: true });
const short = z.string().max(160);
const state = z.enum([
  'open',
  'processing',
  'reversed',
  'paid',
  'expired',
  'cancelled',
  'refund_pending',
  'refunded',
]);
const mode = z.enum(['static_qr', 'dynamic_qr', 'payment_code', 'payment_link']);
const charge = z.object({
  id,
  concept: short.nullish(),
  amountCents: cents.nullish(),
  paidAmountCents: cents.nullish(),
  currency,
  mode,
  status: state,
  fixedAmount: z.boolean(),
});
const chargeDetails = z.object({
  charge,
  payUrl: z.string().nullish(),
  paymentCode: z
    .string()
    .regex(/^\d{6}$/)
    .nullish(),
  paymentCodeExpiresAt: date.nullish(),
});
const chargeList = z.object({
  charges: z.array(
    z.object({
      chargeId: id,
      concept: short.nullish(),
      currency,
      amountCents: cents.nullish(),
      status: state,
      mode,
      createdAt: date,
    })
  ),
  nextCursor: id.nullish(),
});
const group = z.object({
  branchId: short,
  registerId: short.nullish(),
  byCurrency: z.record(currency, cents),
});
const report = z.object({
  totals: z.array(z.object({ currency, grossCents: cents, refundCents: cents, netCents: cents })),
  sales: z.object({ byBranch: z.array(group), byRegister: z.array(group) }),
  statusCounts: z.record(state, z.number().int().nonnegative()),
  payouts: z.array(z.object({ settlementDayIso: z.iso.date(), currency, netPayoutCents: cents })),
});
const contactList = z.object({
  contacts: z.array(z.object({ name: short, last4: z.string().regex(/^\d{4}$/) })),
  more: z.boolean(),
});
const balance = z.object({
  currency,
  availableCents: cents,
  account: z.enum(['primary', 'secondary']).optional(),
});
const account = z.object({
  available: z.boolean(),
  balances: z.array(balance),
  accounts: z.array(balance),
  savingsBalanceCents: cents.nullable(),
  totalDisplayUsdCents: cents.nullable(),
  unquotedCurrencies: z.array(currency),
});
const link = z.object({
  id,
  ...amount,
  expiresAt: date,
  status: z
    .enum([
      'open',
      'funded',
      'claimed',
      'expired',
      'cancelled',
      'refunded',
      'reversed',
      'processing',
      'pending',
      'returning',
      'returned',
      'redeeming',
      'review_required',
      'return_reversed',
      'funding_reversed',
      'unavailable',
    ])
    .catch('unavailable')
    .optional(),
});
const tools = z.object({
  vaults: z.array(z.object({ name: short, currency, balanceCents: cents })),
  unavailableSavings: z.array(z.unknown()),
  requests: z.array(link),
  paymentLinks: z.array(link),
  swapPairs: z.array(
    z.object({ fromCurrency: currency, toCurrency: currency, issuer: short, toAsset: short })
  ),
  alerts: z.array(
    z.object({
      fromCurrency: currency,
      toCurrency: currency,
      rateMicros: z.number().int().positive(),
      direction: z.enum(['above', 'below']),
      status: z
        .enum([
          'active',
          'triggered',
          'delivery_failed',
          'delivery_unconfirmed',
          'paused',
          'cancelled',
          'unavailable',
        ])
        .catch('unavailable'),
    })
  ),
  limits: z
    .object({
      currency,
      singleTxLimitCents: cents,
      dailyLimitCents: cents,
      spentLast24hCents: cents.nullable(),
    })
    .optional(),
});

function checkoutQr(base: string | undefined, payUrl: string | undefined | null, chargeId: string) {
  if (!base || !payUrl || !URL.canParse(base)) return;
  const origin = new URL(base);
  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    origin.pathname !== '/' ||
    payUrl !== origin.origin + '/pay/m/' + chargeId ||
    new TextEncoder().encode(payUrl).length > MAX_QR_UTF8_BYTES
  )
    return;
  return encodeQrMatrix(payUrl).modules.map((row) => row.map(Number).join(''));
}

function tone(status: string): UiTone {
  if (['paid', 'claimed', 'active'].includes(status)) return 'positive';
  if (
    ['cancelled', 'expired', 'refund_pending', 'refunded', 'delivery_unconfirmed'].includes(status)
  )
    return 'warning';
  return status.endsWith('reversed') || status === 'delivery_failed' || status === 'review_required'
    ? 'danger'
    : 'neutral';
}

export const verificationResource = 'pasillo://wallet/verification';
export const permissionsResource = 'pasillo://wallet/permissions';
export const approvalsResource = 'pasillo://approvals/list';

function cardBuilder(context: CardContext, args: Record<string, unknown>) {
  const lang = resolveLanguageCode(context.locale, 'en');
  const t = cardLabels(lang);
  const money = (n: number | null | undefined, code: string) =>
    n == null
      ? t('unavailable')
      : new Intl.NumberFormat(lang, {
          currency: code,
          style: 'currency',
          currencyDisplay: 'code',
          minimumFractionDigits: 2,
        }).format(n / 100);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(Date.parse(iso));
  const time = (iso: string) =>
    new Intl.DateTimeFormat(lang, {
      dateStyle: 'short',
      timeStyle: 'medium',
      timeZone: 'UTC',
    }).format(Date.parse(iso)) + ' UTC';
  const blocks: UiBlock[] = [];
  const view: WalletCard = { locale: lang, uiSpec: { version: '1.0', blocks } };
  const finish = (title: CardLabel, uri?: string): WalletCard => {
    if (!blocks.length) notice(title, 'noEntries');
    if (limited) notice('limited', 'limitHint');
    return {
      ...view,
      uiSpec: { version: '1.0', title: t(title), blocks },
      ...(uri && uri.length <= 512 ? { uri } : {}),
    };
  };
  const route = (base: string, keys: string[], input: Record<string, unknown> = args) => {
    const params = new URLSearchParams();
    for (const key of keys)
      if (typeof input[key] === 'string' || typeof input[key] === 'number')
        params.set(key, String(input[key]));
    params.set('locale', lang);
    return base + '?' + params;
  };
  const notice = (title: CardLabel, body: CardLabel) =>
    blocks.push({ type: 'AlertBanner', title: t(title), body: t(body), tone: 'info' });
  const grid = (items: [string, string][]) => {
    if (items.length)
      blocks.push({ type: 'MetricGrid', items: items.map(([label, value]) => ({ label, value })) });
  };
  let limited = false;
  const table = (title: CardLabel, columns: CardLabel[], rows: StatusTableRow[], limit = 10) => {
    if (!rows.length) return;
    if (rows.length > limit) limited = true;
    blocks.push({
      type: 'StatusTable',
      title: t(title),
      columns: columns.map(t),
      rows: rows.slice(0, limit),
    });
  };

  return { t, money, day, time, blocks, view, finish, route, notice, grid, table };
}

type Builder = ReturnType<typeof cardBuilder>;

function merchantCard(
  b: Builder,
  tool: string,
  args: Record<string, unknown>,
  data: Record<string, unknown>,
  context: CardContext
) {
  const { t, money, day, time, blocks, view, finish, route, notice, grid, table } = b;
  const value = data;
  if (
    tool === 'wallet.get_merchant_charge' ||
    tool === 'wallet.create_merchant_charge' ||
    tool === 'wallet.cancel_or_refund_charge'
  ) {
    if (Array.isArray(value.charges)) {
      const list = chargeList.parse(data);
      if (!list.charges.length) notice('charges', 'emptyCharges');
      table(
        'charges',
        ['day', 'checkout', 'amount'],
        list.charges.map((row) => ({
          id: row.chargeId,
          detail: { kind: 'charge', id: row.chargeId },
          cells: [
            day(row.createdAt),
            row.concept || t(row.mode),
            row.amountCents === null || row.amountCents === undefined
              ? t('variable')
              : money(row.amountCents, row.currency),
          ],
          status: t(row.status),
          tone: tone(row.status),
        })),
        50
      );
      const page = (cursor?: string) =>
        route(chargesResource, ['filter', 'cursor'], { ...args, cursor });
      if (!args.search && list.nextCursor) view.nextUri = page(list.nextCursor);
      return finish(
        'charges',
        args.search ? undefined : page(typeof args.cursor === 'string' ? args.cursor : undefined)
      );
    }
    if (value.found === false) {
      notice('charges', 'emptyCharges');
      return finish('charges');
    }
    const details = chargeDetails.parse(data);
    const item = details.charge;
    const code = item.mode === 'payment_code';
    const expires = details.paymentCodeExpiresAt;
    const active = item.status === 'open';
    const validCode = Boolean(
      details.paymentCode && expires && Date.parse(expires) > context.now.getTime()
    );
    const status = active && code && !validCode ? 'expired' : item.status;
    const due = item.paidAmountCents ?? item.amountCents;
    grid([
      [
        item.concept || t(item.mode),
        !item.fixedAmount && due == null ? t('variable') : money(due, item.currency),
      ],
    ]);
    if (status === 'open' && code && expires && details.paymentCode) {
      view.expiresAt = expires;
      grid([
        [t('chargeCode'), details.paymentCode],
        [t('expires'), time(expires)],
      ]);
    } else if (status === 'open') {
      const rows = checkoutQr(context.checkoutOrigin, details.payUrl, item.id);
      if (rows) blocks.push({ type: 'PaymentQr', rows, label: t('scanToPay') });
      else notice('checkout', 'invalidQr');
    } else {
      blocks.push({
        type: 'AlertBanner',
        title: t(status),
        body: t(item.mode),
        tone: status === 'paid' ? 'success' : status === 'reversed' ? 'danger' : 'info',
      });
    }
    return finish('checkout', route(chargesResource, ['chargeId'], { chargeId: item.id }));
  }

  if (
    value.action === 'report_status' &&
    value.section === 'reports' &&
    (tool === 'wallet.merchant_sales_report' || tool === 'wallet.manage_merchant_automation')
  ) {
    const { available, schedule } = z
      .object({
        available: z.boolean(),
        schedule: z
          .object({
            cadence: z.enum(MERCHANT_REPORT_CADENCES),
            active: z.boolean(),
            nextAt: date.nullable(),
            lastSentAt: date.nullable(),
            lastError: z.string().nullable(),
          })
          .nullable(),
      })
      .parse(data);
    const rows: [string, string][] = [[t('delivery'), t(available ? 'available' : 'unavailable')]];
    if (schedule) {
      rows.push(
        [t('status'), t(schedule.active ? 'active' : 'paused')],
        [t('cadence'), t(schedule.cadence)]
      );
      if (schedule.active && schedule.nextAt && available)
        rows.push([t('nextReport'), time(schedule.nextAt)]);
      if (schedule.lastSentAt) rows.push([t('lastSent'), time(schedule.lastSentAt)]);
      if (schedule.lastError)
        rows.push([
          t('delivery'),
          t(
            schedule.lastError === 'DELIVERY_UNCONFIRMED'
              ? 'delivery_unconfirmed'
              : 'delivery_failed'
          ),
        ]);
    } else if (available) rows.push([t('status'), t('notScheduled')]);
    grid(rows);
    return {
      ...finish('reports', route(salesResource, ['view'], { view: 'delivery' })),
      reportControls: value.userAction === 'wallet',
    };
  }
  if (tool === 'wallet.merchant_sales_report') {
    const sales = report.parse(data);
    for (const row of sales.totals)
      grid([
        [t('gross'), money(row.grossCents, row.currency)],
        [t('refunds'), money(row.refundCents, row.currency)],
        [t('net'), money(row.netCents, row.currency)],
      ]);
    if (!sales.totals.length) notice('sales', 'noSales');
    grid(
      state.options
        .filter((key) => sales.statusCounts[key] > 0)
        .map((key) => [t(key), String(sales.statusCounts[key])])
    );
    for (const [kind, groups] of [
      ['branch', sales.sales.byBranch],
      ['register', sales.sales.byRegister],
    ] as const) {
      table(
        kind,
        [kind, 'gross'],
        groups.flatMap((row) =>
          Object.entries(row.byCurrency).map(([currency, amount]) => ({
            id: JSON.stringify([row.branchId, row.registerId, currency]),
            cells: [
              (row.registerId ? [row.branchId, row.registerId] : [row.branchId])
                .map((s) => (s === 'unassigned' ? t('unassigned') : s))
                .join(' / '),
              money(amount, currency),
            ],
          }))
        )
      );
    }
    table(
      'dailyNet',
      ['day', 'net'],
      sales.payouts.map((row) => ({
        id: row.settlementDayIso + row.currency,
        cells: [day(row.settlementDayIso), money(row.netPayoutCents, row.currency)],
      }))
    );

    return finish('sales', route(salesResource, ['fromIso', 'toIso', 'branchId', 'registerId']));
  }

  if (tool === 'wallet.manage_merchant_automation' && value.action === 'open_settings') {
    const settings = z.object({ active: z.number().int(), paused: z.number().int() }).parse(data);
    grid([
      [t('active'), String(settings.active)],
      [t('paused'), String(settings.paused)],
    ]);
    return finish('webhooks');
  }
}
function accountCard(b: Builder, args: Record<string, unknown>, data: Record<string, unknown>) {
  const { t, money, time, blocks, view, finish, route, notice, grid, table } = b;
  const value = data;

  const uri = route(walletResource, ['view', 'network']);
  if (args.view === 'contacts') {
    const { contacts, more } = contactList.parse(data);
    if (!contacts.length) notice(args.query ? 'noMatches' : 'noContacts', 'contactHint');
    table(
      'contacts',
      ['recipient', 'phone'],
      contacts.map(({ name, last4 }, i) => ({ id: 'contact-' + i, cells: [name, '•••• ' + last4] }))
    );
    if (more) notice('contacts', 'moreMatches');
    return finish('contacts', args.query ? undefined : uri);
  }
  if (args.view === 'open' && value.userAction === 'wallet') {
    notice('wallet', 'continueWallet');
    return finish('wallet');
  }
  if (args.view === 'tools') {
    const { vaults, unavailableSavings, requests, paymentLinks, swapPairs, alerts, limits } =
      tools.parse(data);
    grid(vaults.map((row) => [row.name, money(row.balanceCents, row.currency)]));
    if (unavailableSavings.length) notice('savings', 'unavailable');
    if (limits)
      grid([
        [t('perPayment'), money(limits.singleTxLimitCents, limits.currency)],
        [t('dailyLimit'), money(limits.dailyLimitCents, limits.currency)],
        [t('lastDay'), money(limits.spentLast24hCents, limits.currency)],
      ]);
    for (const [kind, rows] of [
      ['requests', requests],
      ['links', paymentLinks],
    ] as const) {
      table(
        kind,
        ['amount', 'expires'],
        rows.map((row) => ({
          id: row.id,
          cells: [money(row.amountCents, row.currency), time(row.expiresAt)],
          status: t(row.status ?? 'open'),
          tone: tone(row.status ?? 'open'),
        }))
      );
    }
    table(
      'alerts',
      ['currency', 'rate'],
      alerts.map((row, index) => ({
        id: String(index),
        cells: [
          row.fromCurrency + ' / ' + row.toCurrency,
          (row.direction === 'above' ? '≥ ' : '≤ ') +
            new Intl.NumberFormat(view.locale, { maximumFractionDigits: 6 }).format(
              row.rateMicros / 1e6
            ),
        ],
        status: t(row.status),
        tone: tone(row.status),
      }))
    );
    table(
      'swaps',
      ['currency', 'issuer', 'asset'],
      swapPairs.map((row) => ({
        id: [row.fromCurrency, row.toAsset].join('-'),
        cells: [row.fromCurrency + ' → ' + row.toCurrency, row.issuer, row.toAsset],
      })),
      40
    );

    return finish('tools', uri);
  }
  const overview = account.parse(data);
  if (!overview.available) {
    view.unlinked = true;
    notice('connect', 'link');
    return finish('wallet', uri);
  }
  const accounts = overview.accounts.length ? overview.accounts : overview.balances;
  const values: [string, string][] = [[t('total'), money(overview.totalDisplayUsdCents, 'USD')]];
  for (const row of accounts)
    values.push([
      row.account ? t(row.account) + ' · ' + row.currency : row.currency,
      money(row.availableCents, row.currency),
    ]);
  values.push([t('savings'), money(overview.savingsBalanceCents, 'USD')]);
  grid(values);
  if (overview.unquotedCurrencies.length)
    blocks.push({
      type: 'AlertBanner',
      title: t('currencyMissing'),
      body: overview.unquotedCurrencies.join(' · '),
      tone: 'warning',
    });
  return finish('balance', uri);
}

const kycStatus = z.enum([
  'not_started',
  'in_progress',
  'in_review',
  'approved',
  'declined',
  'expired',
]);
const kyc = z.object({
  kycStatus,
  dailyLimitCents: cents.optional(),
  countryCode: short.optional(),
  updatedAt: date.optional(),
});
const permissions = z.object({
  delegations: z.array(
    z.object({
      id,
      delegateLabel: short,
      status: z.enum(['pending', 'active', 'used', 'waiting', 'unavailable', 'expired', 'revoked']),
      maxPerTxCents: cents,
      maxDailyCents: cents,
      availableCents: cents,
      currency,
      expiresAt: date,
    })
  ),
});
const savedContact = z.object({ name: z.string(), last4: z.string().length(4) });
const savedPerson = z.object({
  id,
  fullName: z.string(),
  countryCode: short,
  payoutMethod: z
    .enum(['bank_deposit', 'cash_pickup', 'mobile_wallet', 'stellar_wallet', 'unavailable'])
    .catch('unavailable'),
  accountLast4: z.string().max(4).optional(),
});
const approvals = z.object({
  approvals: z.array(
    z.object({
      id: id.optional(),
      actionType: short.optional(),
      summary: z.string().optional(),
      amountCents: cents.nullish(),
      currency: currency.nullish(),
      status: z.enum(['pending', 'approved', 'rejected', 'expired', 'cancelled']).optional(),
      expiresAt: date.nullish(),
    })
  ),
  count: z.number().int().nonnegative(),
  nextCursor: z.string().regex(/^\d+$/).nullish(),
});

function verificationCard(b: Builder, tool: string, data: Record<string, unknown>) {
  const { t, grid, money, time, view, route, finish } = b;
  const row = kyc.parse(tool === 'wallet.start_kyc' ? { kycStatus: data.status } : data);
  const fields: [string, string][] = [[t('status'), t(row.kycStatus)]];
  if (row.countryCode) fields.push([t('country'), row.countryCode]);
  if (row.dailyLimitCents != null)
    fields.push([t('dailyLimit'), money(row.dailyLimitCents, 'USD')]);
  if (row.updatedAt) fields.push([t('updated'), time(row.updatedAt)]);
  grid(fields);
  view.awaitingVerification = row.kycStatus === 'in_progress';
  return finish('verification', route(verificationResource, []));
}

function permissionsCard(b: Builder, tool: string, data: Record<string, unknown>) {
  const { t, table, notice, money, day, route, finish } = b;
  if (tool === 'wallet.stage_session_delegation') {
    if (data.status !== 'revoked') return;
    notice('revoked', 'preparationOnly');
    return finish('permissions');
  }
  const { delegations } = permissions.parse(data);
  notice(delegations.length ? 'permissions' : 'noPermissions', 'preparationOnly');
  table(
    'permissions',
    ['permission', 'perPayment', 'dailyLimit', 'available', 'expires'],
    delegations.map((row) => ({
      id: row.id,
      cells: [
        row.delegateLabel,
        money(row.maxPerTxCents, row.currency),
        money(row.maxDailyCents, row.currency),
        money(row.availableCents, row.currency),
        day(row.expiresAt),
      ],
      status: t(row.status),
      tone: tone(row.status),
    })),
    25
  );
  return finish('permissions', route(permissionsResource, ['status']));
}

function savedCard(b: Builder, tool: string, data: Record<string, unknown>) {
  const { t, table, notice, finish } = b;
  if (data.contact && !data.beneficiary) {
    const { name, last4 } = savedContact.parse(data.contact);
    table('contacts', ['recipient', 'phone'], [{ id: 'contact', cells: [name, '•••• ' + last4] }]);
    return finish('contacts');
  }
  const entries =
    tool === 'wallet.save_beneficiary'
      ? [savedPerson.parse(data.beneficiary)]
      : z.array(savedPerson).parse(data.beneficiaries);
  if (!entries.length) notice('records', 'noRecords');
  else {
    notice('records', 'recordsOnly');
    table(
      'records',
      ['recipient', 'country', 'accountNumber'],
      entries.map((p) => ({
        id: p.id,
        cells: [
          p.fullName,
          p.countryCode,
          p.accountLast4 ? '•••• ' + p.accountLast4 : t(p.payoutMethod),
        ],
      })),
      100
    );
  }
  return finish('records');
}

function approvalList(b: Builder, args: Record<string, unknown>, data: Record<string, unknown>) {
  const { t, table, grid, notice, money, route, finish, view } = b;
  const list = approvals.parse(data);
  if (!list.approvals.length) notice('nonePending', 'noEntries');
  else if (
    list.approvals.some(
      (r) => r.summary || r.actionType || r.id || r.amountCents != null || r.status
    )
  ) {
    table(
      'approvals',
      ['request', 'amount'],
      list.approvals.map((row, index) => ({
        id: String(index),
        cells: [
          row.summary || row.actionType || row.id || t('request'),
          row.amountCents != null && row.currency ? money(row.amountCents, row.currency) : '',
        ],
        status: row.status ? t(row.status) : undefined,
        tone: row.status ? tone(row.status) : undefined,
      })),
      100
    );
  } else grid([[t('count'), String(list.count)]]);
  if (args.fields) return finish('approvals');
  const keys = ['status', 'limit', 'cursor'];
  if (list.nextCursor)
    view.nextUri = route(approvalsResource, keys, { ...args, cursor: list.nextCursor });
  return finish('approvals', route(approvalsResource, keys));
}

const bounds = z
  .object({ minimumCents: cents.nullable(), maximumCents: cents.nullable() })
  .nullable();
const service = z.object({
  id,
  name: short,
  currency,
  modes: z.array(z.enum(['deposit', 'withdraw'])),
  terms: z.object({ deposit: bounds, withdraw: bounds }).nullable(),
});
const directory = z.array(z.object({ id, name: short, domain: z.string() }));

function cashCard(b: Builder, args: Record<string, unknown>, data: Record<string, unknown>) {
  const { t, table, notice, money, finish } = b;
  if (data.view === 'directory' && data.referenceOnly === true) {
    notice('directory', 'referenceOnly');
    const list = directory.parse(data.anchors);
    table(
      'directory',
      ['provider', 'domain'],
      list
        .filter((a) => !args.domain || a.domain === String(args.domain).toLowerCase())
        .map((a) => ({ id: a.id, cells: [a.name, a.domain] })),
      50
    );
    return finish('directory');
  }
  if (data.view !== 'configured') return;
  const providers = z.array(service).parse(data.providers);
  if (!providers.length) notice('cash', 'noCash');
  for (const item of providers) {
    table(
      'cash',
      ['provider', 'currency', 'minimum', 'maximum'],
      item.modes.map((kind) => {
        const limits = item.terms?.[kind];
        return {
          id: item.id + '-' + kind,
          cells: [
            item.name + ' · ' + t(kind),
            item.currency,
            money(limits?.minimumCents, item.currency),
            money(limits?.maximumCents, item.currency),
          ],
        };
      })
    );
  }
  return finish('cash');
}

function checkCard(b: Builder, data: unknown) {
  const { t, blocks, grid, finish } = b;
  const result = z
    .object({
      blocked: z.boolean(),
      riskLevel: z.enum(['low', 'medium', 'high']),
      resolvedAddress: z.string().optional(),
      securityWarnings: z.array(z.string()),
    })
    .parse(data);
  const values: [string, string][] = [[t('risk'), t(result.riskLevel)]];
  if (result.resolvedAddress) values.push([t('address'), result.resolvedAddress]);
  grid(values);
  blocks.push({
    type: 'AlertBanner',
    title: t(result.blocked ? 'blocked' : 'screening'),
    tone: result.blocked ? 'danger' : 'warning',
    body: [...result.securityWarnings, t('checkAddress')].join(' '),
  });
  return finish('screening');
}
function pathCard(b: Builder, data: Record<string, unknown>) {
  const { t, grid, notice, finish } = b;
  const quote = z
    .object({
      ok: z.boolean(),
      network: short,
      sourceAsset: short,
      destinationAsset: short,
      sourceAmount: short,
      destinationAmount: short,
      effectiveRate: short,
    })
    .parse(data.quote);
  if (!quote.ok) notice('path', 'noPath');
  else
    grid([
      [t('send'), quote.sourceAmount + ' ' + quote.sourceAsset],
      [t('receive'), quote.destinationAmount + ' ' + quote.destinationAsset],
      [t('rate'), quote.effectiveRate],
      [t('network'), quote.network],
    ]);
  return finish('path');
}

export function walletCard(
  tool: string,
  args: Record<string, unknown>,
  data: unknown,
  context: CardContext
): WalletCard | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return;
  const value = data as Record<string, unknown>;
  if (value.uiSpec || value.approval) return;
  try {
    const b = cardBuilder(context, args);
    switch (tool) {
      case 'wallet.get_merchant_charge':
      case 'wallet.create_merchant_charge':
      case 'wallet.cancel_or_refund_charge':
      case 'wallet.merchant_sales_report':
      case 'wallet.manage_merchant_automation':
        return merchantCard(b, tool, args, value, context);
      case 'whatsapp.get_wallet':
        return accountCard(b, args, value);
      case 'wallet.get_kyc_status':
      case 'wallet.start_kyc':
        return verificationCard(b, tool, value);
      case 'wallet.list_session_delegations':
      case 'wallet.stage_session_delegation':
        return permissionsCard(b, tool, value);
      case 'wallet.save_beneficiary':
      case 'wallet.list_beneficiaries':
        return savedCard(b, tool, value);
      case 'approvals.list_pending':
        return approvalList(b, args, value);
      case 'wallet.discover_anchors':
        return cashCard(b, args, value);
      case 'wallet.screen_counterparty':
        return checkCard(b, value);
      case 'wallet.quote_stellar_fx':
        return pathCard(b, value);
    }
  } catch (e) {
    if (!(e instanceof z.ZodError)) throw e;
  }
}

import {
  receiptHandoff,
  UNCONFIRMED_RECEIPT,
  receiptChannel,
  META_WINDOW_EXPIRED_CODE,
} from './whatsapp-template';
import { openValue, sealValue } from './approval/finality';
import { z } from 'zod';

import {
  hashSecretToken,
  type BeneficiaryRecord,
  type HarnessStore,
  type RemittanceSettlementRecord,
} from '@stellar-whatsapp/db';
import {
  type RemittanceReceiptImageInput,
  renderRemittanceReceiptPng,
  renderRemittanceReceiptSvg,
} from '@stellar-whatsapp/harness';
import { resolveLanguageCode } from '@stellar-whatsapp/i18n';
import {
  settlementSource,
  settlementReversed,
  centsToDollarString,
} from '@stellar-whatsapp/intelligence';
import {
  assertFiatCustomerCopy,
  buildPasilloTransferSettledTemplatePayload,
  buildSettlementReceiptCaption,
  type ChannelAdapterConfig,
  sendWhatsAppImageMessage,
  sendWhatsAppTemplateMessage,
} from '@stellar-whatsapp/whatsapp';

const receiptGrant = z.strictObject({
  customerId: z.string(),
  workspaceId: z.string(),
  settlementId: z.string(),
  version: z.string(),
  exp: z.number(),
});
type ReceiptOwner = Pick<RemittanceSettlementRecord, 'customerId' | 'workspaceId'>;

const ownerReceipt = z.object({
  status: z.literal('approved'),
  txHash: z.string(),
  network: z.string(),
  settlement: z.object({
    settlementId: z.string(),
    referenceCode: z.string(),
    sendCurrency: z.string(),
    sendAmountCents: z.number(),
    receiveCurrency: z.string(),
    receiveAmountCents: z.number(),
    feeCents: z.number(),
  }),
  whatsappReceipt: z
    .object({ ok: z.boolean().optional(), pending: z.boolean().optional() })
    .optional(),
});

export async function confirmedReceipt(store: HarnessStore, row: RemittanceSettlementRecord) {
  const { sendCurrency, receiveCurrency, walletTxHash: txHash } = row;
  if (
    !['paid', 'completed', 'settled'].includes(row.status) ||
    !txHash ||
    (sendCurrency !== 'USD' && sendCurrency !== 'EUR') ||
    !/^[A-Z]{3}$/.test(receiveCurrency) ||
    ![row.sendAmountCents, row.receiveAmountCents, row.feeCents].every(Number.isSafeInteger) ||
    row.sendAmountCents < 1 ||
    row.receiveAmountCents < 1 ||
    row.feeCents < 0 ||
    !/^\d+(\.\d+)?$/.test(row.fxRate) ||
    !(Number(row.fxRate) > 0) ||
    !Number.isSafeInteger(Math.round(Number(row.fxRate) * 1_000_000)) ||
    !Number.isSafeInteger(Math.round(row.sendAmountCents * Number(row.fxRate))) ||
    !Number.isFinite(Date.parse(row.updatedAt))
  )
    return null;
  const wallet = await store.getCustomerWallet(row.customerId);
  if (!wallet || wallet.workspaceId !== row.workspaceId) return null;
  const network = settlementSource(row, wallet);
  if (!network || (await settlementReversed(store, row, network))) return null;
  const intentId = row.metadata['intentId'];
  if (intentId === undefined && !row.idempotencyKey.startsWith('approval:'))
    return { origin: 'partner' as const, network, txHash, wallet, sendCurrency };
  if (typeof intentId !== 'string' || !intentId) return null;
  const session = await store.getWalletApprovalSession(intentId);
  if (
    !session ||
    session.customerId !== row.customerId ||
    session.workspaceId !== row.workspaceId ||
    !['transfer', 'payment_request'].includes(session.sessionKind)
  )
    return null;
  const execution = ownerReceipt.safeParse(session.executionResult);
  if (
    !execution.success ||
    execution.data.network !== network ||
    execution.data.txHash.toLowerCase() !== txHash.toLowerCase()
  )
    return null;
  const { settlement, whatsappReceipt } = execution.data;
  if (
    settlement.settlementId !== row.settlementId ||
    settlement.referenceCode !== row.referenceCode ||
    settlement.sendCurrency !== row.sendCurrency ||
    settlement.sendAmountCents !== row.sendAmountCents ||
    settlement.receiveCurrency !== row.receiveCurrency ||
    settlement.receiveAmountCents !== row.receiveAmountCents ||
    settlement.feeCents !== row.feeCents
  )
    return null;
  return { origin: 'approval' as const, whatsappReceipt };
}

export async function receiptLinks(
  row: RemittanceSettlementRecord,
  secret: string | undefined,
  now: Date,
  origin = ''
) {
  const code = encodeURIComponent(row.referenceCode);
  const path = secret ? '/v1/receipts/' : '/v1/wallet/receipts/';
  const grant = secret
    ? await sealValue(secret, 'receipt:' + row.referenceCode, {
        customerId: row.customerId,
        workspaceId: row.workspaceId,
        settlementId: row.settlementId,
        version: row.updatedAt,
        exp: now.getTime() + 15 * 60_000,
      })
    : null;
  const url = (fmt: string) =>
    origin.replace(/\/+$/, '') +
    path +
    code +
    '.' +
    fmt +
    (grant ? '?grant=' + encodeURIComponent(grant) : '');
  return { receiptPngUrl: url('png'), receiptSvgUrl: url('svg') };
}

export async function renderSavedReceipt(input: {
  store: HarnessStore;
  now: Date;
  file: string;
  owner?: ReceiptOwner;
  secret?: string;
  grant?: string;
}) {
  const missing = () =>
    Response.json(
      { ok: false, code: 'RECEIPT_NOT_FOUND' },
      { status: 404, headers: { 'cache-control': 'no-store' } }
    );
  const { store, file, secret, grant, now } = input;
  const parsed = /^([A-Za-z0-9_-]{1,160})\.(svg|png)$/.exec(file);
  if (!parsed) return missing();
  const [, code, format] = parsed;
  let owner = input.owner;
  let proof: z.infer<typeof receiptGrant> | undefined;
  if (!owner) {
    if (!secret || !grant || grant.length > 1600) return missing();
    const raw = await openValue(secret, 'receipt:' + code, grant).catch(() => null);
    const result = receiptGrant.safeParse(raw);
    if (!result.success || result.data.exp <= now.getTime()) return missing();
    proof = result.data;
    owner = proof;
  }
  const settlement = await store.findRemittanceSettlement({
    customerId: owner.customerId,
    workspaceId: owner.workspaceId,
    referenceOrId: code,
  });
  if (
    !settlement ||
    settlement.referenceCode !== code ||
    !(await confirmedReceipt(store, settlement)) ||
    (proof &&
      (proof.version !== settlement.updatedAt || proof.settlementId !== settlement.settlementId))
  )
    return missing();
  const recipient = settlement.beneficiaryId
    ? await store.getBeneficiary(settlement.beneficiaryId)
    : null;
  const beneficiary =
    recipient &&
    recipient.customerId === owner.customerId &&
    recipient.workspaceId === owner.workspaceId
      ? recipient
      : null;
  const referral = await store.getOrCreateReferralCode(owner.workspaceId, owner.customerId);
  const response = renderReceiptImageArtifact(
    buildSettlementReceiptImageInput({
      settlement,
      beneficiary,
      referralCode: referral.referralCode,
    }),
    format === 'png' ? 'png' : 'svg'
  );
  response.headers.set('referrer-policy', 'no-referrer');
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('x-robots-tag', 'noindex, nofollow, noarchive');
  return response;
}

export function configuredReferralReward(value?: string) {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const reward = Number(value);
  return Number.isSafeInteger(reward) && reward > 0 && reward <= 50_000 ? reward : undefined;
}

export interface BuildSettlementReceiptImageInputParams {
  readonly settlement: RemittanceSettlementRecord;
  readonly beneficiary: BeneficiaryRecord | null;
  readonly recipientName?: string;
  readonly bankName?: string;
  readonly referralCode?: string;
}

export interface DeliverSettlementReceiptNotificationInput {
  readonly store: HarnessStore;
  readonly settlement: RemittanceSettlementRecord;
  readonly adapterConfig: ChannelAdapterConfig;
  readonly recipientName?: string;
  readonly bankName?: string;
  readonly locale?: string;
  readonly etaMinutes?: number;
  readonly receiptPublicBaseUrl?: string;
  readonly receiptSecret?: string;
  readonly receiptTemplate?: string;
  readonly expectedRecipient?: string;
  readonly callbackData?: string;
  readonly now?: Date;
  readonly qualifyReferralRewardCents?: number;
  readonly sendWhatsAppImageImpl?: typeof sendWhatsAppImageMessage;
  readonly sendWhatsAppTemplateImpl?: typeof sendWhatsAppTemplateMessage;
  readonly fetchImpl?: typeof fetch;
}

export interface DeliverSettlementReceiptNotificationResult {
  readonly ok: boolean;
  readonly accepted: boolean;
  readonly method: 'image' | 'template' | 'none';
  readonly messageId?: string;
  readonly fallbackAttempted: boolean;
  readonly referenceCode: string;
  readonly receiptPngUrl: string;
  readonly receiptSvgUrl: string;
  readonly referralCode: string;
  readonly referralQualified: boolean;
  readonly caption: string;
  readonly error?: string;
  readonly retryable?: boolean;
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function readNestedBankMeta(metadata: Record<string, unknown>): {
  readonly holderName?: string;
  readonly bankName?: string;
  readonly city?: string;
  readonly accountNumber?: string;
} {
  const raw = metadata['bankAccount'];
  if (typeof raw !== 'object' || raw === null) return {};
  const rec = raw as Record<string, unknown>;
  return {
    holderName: readOptionalString(rec['holderName']),
    bankName: readOptionalString(rec['bankName']),
    city: readOptionalString(rec['city']),
    accountNumber: readOptionalString(rec['accountNumber']),
  };
}

function sanitizeReceiptCopyText(value: string | undefined, fallback: string): string {
  const cleaned = (value ?? '')
    .replace(/\b[GC][A-Z2-7]{55}\b/g, (addr) => `...${addr.slice(-4)}`)
    .replace(/\b0x[a-fA-F0-9]{16,}\b/g, (addr) => `...${addr.slice(-4)}`)
    .replace(/\bUSDC\b/gi, 'USD')
    .replace(/\bEURC\b/gi, 'EUR')
    .replace(/\bXLM\b/gi, 'Stellar')
    .replace(/\bSoroban\b/gi, 'network')
    .replace(/\bCCTP\b/gi, 'bridge')
    .replace(/\bEVM\b/gi, 'network')
    .replace(/\bgas\b/gi, 'fee')
    .replace(/\b(?:gwei|wei)\b/gi, 'units')
    .replace(/\bpasskey_hash\b/gi, 'key')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  try {
    assertFiatCustomerCopy(cleaned);
    return cleaned;
  } catch {
    return fallback;
  }
}

export function maskReceiptAccountNumber(raw: string | null | undefined): string | undefined {
  const cleaned = raw?.trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= 4) return '****';
  return `****${cleaned.slice(-4)}`;
}

export function mapSettlementReceiptStatus(status: string): RemittanceReceiptImageInput['status'] {
  const normalized = status.trim().toLowerCase();
  if (
    normalized === 'paid' ||
    normalized === 'completed' ||
    normalized === 'settled' ||
    normalized === 'confirmed'
  ) {
    return 'paid';
  }
  if (
    normalized === 'anchor_pending' ||
    normalized === 'processing' ||
    normalized === 'fx_converted' ||
    normalized === 'wallet_submitted'
  ) {
    return 'processing';
  }
  if (normalized === 'failed' || normalized === 'declined' || normalized === 'rejected') {
    return 'failed';
  }
  return 'pending';
}

export function formatReceiptMoneyDisplay(cents: number, currency: string): string {
  const code = currency.trim().toUpperCase();
  const formatted = centsToDollarString(cents);
  if (code === 'USD') return `$${formatted} USD`;
  if (code === 'EUR') return `€${formatted} EUR`;
  return `${formatted} ${code}`;
}

export function buildSettlementReceiptImageInput(
  params: BuildSettlementReceiptImageInputParams
): RemittanceReceiptImageInput {
  const { settlement, beneficiary, referralCode } = params;
  const bankMeta = readNestedBankMeta(settlement.metadata);
  const recipientName =
    readOptionalString(params.recipientName) ??
    beneficiary?.fullName ??
    readOptionalString(settlement.metadata['recipientName']) ??
    bankMeta.holderName ??
    'Beneficiario';
  const bankLabel =
    readOptionalString(params.bankName) ??
    beneficiary?.bankName ??
    beneficiary?.walletProvider ??
    beneficiary?.pickupPartner ??
    settlement.providerName ??
    bankMeta.bankName;
  const cityLabel =
    beneficiary?.city ??
    bankMeta.city ??
    readOptionalString(settlement.metadata['destinationCity']);
  const destinationParts = [bankLabel, cityLabel, settlement.corridor].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );
  const maskedAccount = maskReceiptAccountNumber(
    beneficiary?.accountNumber ??
      beneficiary?.phoneNumber ??
      bankMeta.accountNumber ??
      readOptionalString(settlement.metadata['maskedAccount'])
  );

  return {
    referenceCode: settlement.referenceCode,
    status: mapSettlementReceiptStatus(settlement.status),
    recipientName,
    destinationLabel: destinationParts.join(' - '),
    ...(maskedAccount ? { maskedAccount } : {}),
    sendDisplay: formatReceiptMoneyDisplay(settlement.sendAmountCents, settlement.sendCurrency),
    feeDisplay: formatReceiptMoneyDisplay(settlement.feeCents, settlement.sendCurrency),
    fxRateDisplay: `1 ${settlement.sendCurrency} = ${settlement.fxRate} ${settlement.receiveCurrency}`,
    receiveDisplay: formatReceiptMoneyDisplay(
      settlement.receiveAmountCents,
      settlement.receiveCurrency
    ),
    settledAt: settlement.updatedAt,
    ...(referralCode ? { referralCode } : {}),
  };
}

export function renderReceiptImageArtifact(
  input: RemittanceReceiptImageInput,
  format: 'png' | 'svg'
): Response {
  if (format === 'png') {
    const pngBytes = renderRemittanceReceiptPng(input);
    return new Response(new Uint8Array(pngBytes), {
      status: 200,
      headers: {
        'content-type': 'image/png',
        'cache-control': 'private, no-store',
      },
    });
  }
  const svg = renderRemittanceReceiptSvg(input);
  return new Response(svg, {
    status: 200,
    headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': 'private, no-store',
    },
  });
}

export async function deliverSettlementReceiptNotification(
  input: DeliverSettlementReceiptNotificationInput
): Promise<DeliverSettlementReceiptNotificationResult> {
  const { store, settlement, adapterConfig } = input;
  const [wallet, recipient, referral] = await Promise.all([
    store.getCustomerWallet(settlement.customerId),
    settlement.beneficiaryId
      ? store.getBeneficiary(settlement.beneficiaryId)
      : Promise.resolve(null),
    store.getOrCreateReferralCode(settlement.workspaceId, settlement.customerId),
  ]);

  const beneficiary =
    recipient?.workspaceId === settlement.workspaceId &&
    recipient.customerId === settlement.customerId
      ? recipient
      : null;
  const receiptStatus = mapSettlementReceiptStatus(settlement.status);
  let referralQualified = false;
  if (receiptStatus === 'paid' && input.qualifyReferralRewardCents) {
    const rewardCents = input.qualifyReferralRewardCents;
    const qualified = await store.qualifyReferral(
      settlement.customerId,
      settlement.settlementId,
      rewardCents
    );
    if (qualified) {
      referralQualified = true;
      await store.recordAuditEvent({
        workspaceId: settlement.workspaceId,
        actorUserId: settlement.customerId,
        category: 'referral',
        action: 'referral.qualified',
        targetType: 'referral',
        targetId: qualified.id,
        metadata: {
          referrerCustomerId: qualified.referrerCustomerId,
          settlementId: settlement.settlementId,
          rewardCents: qualified.rewardCents,
        },
      });
    }
  }

  const receiptInput = buildSettlementReceiptImageInput({
    settlement,
    beneficiary,
    recipientName: input.recipientName,
    bankName: input.bankName,
    referralCode: referral.referralCode,
  });

  const locale = resolveLanguageCode(input.locale ?? wallet?.locale, 'es');
  const safeRecipientName = sanitizeReceiptCopyText(receiptInput.recipientName, 'Beneficiario');
  const bankMeta = readNestedBankMeta(settlement.metadata);
  const rawBank =
    readOptionalString(input.bankName) ??
    beneficiary?.bankName ??
    beneficiary?.walletProvider ??
    beneficiary?.pickupPartner ??
    settlement.providerName ??
    bankMeta.bankName;
  const safeBankName = rawBank ? sanitizeReceiptCopyText(rawBank, 'Pasillo') : undefined;
  const receiveAmountFormatted = receiptInput.receiveDisplay;

  const caption = buildSettlementReceiptCaption({
    locale,
    recipientName: safeRecipientName,
    referenceCode: settlement.referenceCode,
    etaMinutes: input.etaMinutes,
    ...(input.qualifyReferralRewardCents ? { referralCode: referral.referralCode } : {}),
    receiveAmountFormatted,
    ...(safeBankName ? { bankName: safeBankName } : {}),
  });

  const { receiptPngUrl, receiptSvgUrl } = await receiptLinks(
    settlement,
    input.receiptSecret,
    input.now ?? new Date(),
    input.receiptPublicBaseUrl
  );

  const to =
    wallet?.workspaceId === settlement.workspaceId ? wallet?.whatsappUserId?.trim() : undefined;
  const channel =
    to && (!input.expectedRecipient || to === input.expectedRecipient) && receiptStatus === 'paid'
      ? await receiptChannel(store, wallet, to, input.now ?? new Date(), settlement.updatedAt)
      : null;
  if (!to || !channel) {
    return {
      ok: true,
      accepted: false,
      method: 'none',
      fallbackAttempted: false,
      referenceCode: settlement.referenceCode,
      receiptPngUrl,
      receiptSvgUrl,
      referralCode: referral.referralCode,
      referralQualified,
      caption,
      error: 'RECEIPTS_OFF',
    };
  }

  const dispatchOptions = {
    callbackData: input.callbackData,
    accessToken: adapterConfig.whatsappAccessToken,
    phoneNumberId: adapterConfig.whatsappPhoneNumberId,
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
  };
  const sendImage = input.sendWhatsAppImageImpl ?? sendWhatsAppImageMessage;
  const sendTemplate = input.sendWhatsAppTemplateImpl ?? sendWhatsAppTemplateMessage;

  if (channel.kind === 'chat') {
    const imageResult = await receiptHandoff(
      sendImage(
        {
          to,
          bytes: renderRemittanceReceiptPng(receiptInput),
          mimeType: 'image/png',
          filename: `${settlement.referenceCode}.png`,
          caption,
        },
        dispatchOptions
      )
    );

    if (imageResult.ok) {
      await store.recordAuditEvent({
        workspaceId: settlement.workspaceId,
        actorUserId: settlement.customerId,
        category: 'notifications',
        action: 'settlement.receipt_notified',
        targetType: 'remittance_settlement',
        targetId: settlement.settlementId,
        metadata: {
          referenceCode: settlement.referenceCode,
          method: 'image',
          accepted: true,
          fallbackAttempted: false,
          referralQualified,
          ...(imageResult.messageId
            ? { messageHash: await hashSecretToken(imageResult.messageId) }
            : {}),
        },
      });
      return {
        ok: true,
        accepted: true,
        method: 'image',
        ...(imageResult.messageId ? { messageId: imageResult.messageId } : {}),
        fallbackAttempted: false,
        referenceCode: settlement.referenceCode,
        receiptPngUrl,
        receiptSvgUrl,
        referralCode: referral.referralCode,
        referralQualified,
        caption,
      };
    }

    if (!channel.consented || imageResult.classification?.code !== META_WINDOW_EXPIRED_CODE) {
      await store.recordAuditEvent({
        workspaceId: settlement.workspaceId,
        actorUserId: settlement.customerId,
        category: 'notifications',
        action: 'settlement.receipt_notified',
        targetType: 'remittance_settlement',
        targetId: settlement.settlementId,
        metadata: {
          referenceCode: settlement.referenceCode,
          method: 'none',
          accepted: false,
          fallbackAttempted: false,
          referralQualified,
          status: imageResult.status,
        },
      });
      return {
        ok: false,
        accepted: false,
        method: 'none',
        fallbackAttempted: false,
        referenceCode: settlement.referenceCode,
        receiptPngUrl,
        receiptSvgUrl,
        referralCode: referral.referralCode,
        referralQualified,
        caption,
        retryable: imageResult.status === 429,
        error:
          imageResult.error === UNCONFIRMED_RECEIPT
            ? UNCONFIRMED_RECEIPT
            : 'WHATSAPP_IMAGE_REJECTED',
      };
    }
  }
  const templateName = input.receiptTemplate?.trim();
  if (!templateName || !/^[a-z0-9_]{1,512}$/.test(templateName))
    return {
      ok: false,
      accepted: false,
      method: 'none',
      fallbackAttempted: false,
      referenceCode: settlement.referenceCode,
      receiptPngUrl,
      receiptSvgUrl,
      referralCode: referral.referralCode,
      referralQualified,
      caption,
      retryable: true,
      error: 'WHATSAPP_TEMPLATE_UNAVAILABLE',
    };
  const templatePayload = buildPasilloTransferSettledTemplatePayload({
    templateName,
    to,
    recipientName: safeRecipientName,
    amountDisplay: receiveAmountFormatted,
    referenceCode: settlement.referenceCode,
    language: locale,
  });

  const templateResult = await receiptHandoff(sendTemplate(templatePayload, dispatchOptions));
  await store.recordAuditEvent({
    workspaceId: settlement.workspaceId,
    actorUserId: settlement.customerId,
    category: 'notifications',
    action: 'settlement.receipt_notified',
    targetType: 'remittance_settlement',
    targetId: settlement.settlementId,
    metadata: {
      referenceCode: settlement.referenceCode,
      method: templateResult.ok ? 'template' : 'none',
      accepted: templateResult.ok,
      fallbackAttempted: channel.kind === 'chat',
      referralQualified,
      ...(templateResult.ok && templateResult.messageId
        ? { messageHash: await hashSecretToken(templateResult.messageId) }
        : {}),
      ...(!templateResult.ok ? { status: templateResult.status } : {}),
    },
  });

  if (templateResult.ok) {
    return {
      ok: true,
      accepted: true,
      method: 'template',
      ...(templateResult.messageId ? { messageId: templateResult.messageId } : {}),
      fallbackAttempted: channel.kind === 'chat',
      referenceCode: settlement.referenceCode,
      receiptPngUrl,
      receiptSvgUrl,
      referralCode: referral.referralCode,
      referralQualified,
      caption,
    };
  }

  return {
    ok: false,
    accepted: false,
    method: 'none',
    fallbackAttempted: channel.kind === 'chat',
    referenceCode: settlement.referenceCode,
    receiptPngUrl,
    receiptSvgUrl,
    referralCode: referral.referralCode,
    referralQualified,
    caption,
    retryable: templateResult.status === 429,
    error:
      templateResult.error === UNCONFIRMED_RECEIPT
        ? UNCONFIRMED_RECEIPT
        : 'WHATSAPP_TEMPLATE_REJECTED',
  };
}

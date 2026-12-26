import type {
  BeneficiaryRecord,
  HarnessStore,
  RemittanceSettlementRecord,
} from '@stellar-whatsapp/db';
import {
  type RemittanceReceiptImageInput,
  renderRemittanceReceiptPng,
  renderRemittanceReceiptSvg,
} from '@stellar-whatsapp/harness';
import { resolveLanguageCode } from '@stellar-whatsapp/i18n';
import { centsToDollarString } from '@stellar-whatsapp/ramp-core';
import {
  assertFiatCustomerCopy,
  buildPasilloTransferSettledTemplatePayload,
  buildSettlementReceiptCaption,
  type ChannelAdapterConfig,
  sendWhatsAppImageMessage,
  sendWhatsAppTemplateMessage,
} from '@stellar-whatsapp/whatsapp';

export const DEFAULT_REFERRAL_REWARD_CENTS = 500;
const META_WINDOW_EXPIRED_CODE = 131047;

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
  readonly recipientWaId?: string;
  readonly recipientName?: string;
  readonly bankName?: string;
  readonly locale?: string;
  readonly etaMinutes?: number;
  readonly receiptPublicBaseUrl?: string;
  readonly qualifyReferralRewardCents?: number;
  readonly sendWhatsAppImageImpl?: typeof sendWhatsAppImageMessage;
  readonly sendWhatsAppTemplateImpl?: typeof sendWhatsAppTemplateMessage;
  readonly fetchImpl?: typeof fetch;
}

export interface DeliverSettlementReceiptNotificationResult {
  readonly ok: boolean;
  readonly delivered: boolean;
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
  const cityLabel = beneficiary?.city ?? bankMeta.city;
  const destinationParts = [bankLabel, cityLabel, settlement.corridor].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );
  const maskedAccount = maskReceiptAccountNumber(
    beneficiary?.accountNumber ?? beneficiary?.phoneNumber ?? bankMeta.accountNumber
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
        'cache-control': 'private, max-age=300',
      },
    });
  }
  const svg = renderRemittanceReceiptSvg(input);
  return new Response(svg, {
    status: 200,
    headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': 'private, max-age=300',
    },
  });
}

export async function deliverSettlementReceiptNotification(
  input: DeliverSettlementReceiptNotificationInput
): Promise<DeliverSettlementReceiptNotificationResult> {
  const { store, settlement, adapterConfig } = input;
  const [wallet, beneficiary, referral] = await Promise.all([
    store.getCustomerWallet(settlement.customerId),
    settlement.beneficiaryId
      ? store.getBeneficiary(settlement.beneficiaryId)
      : Promise.resolve(null),
    store.getOrCreateReferralCode(settlement.workspaceId, settlement.customerId),
  ]);

  const receiptStatus = mapSettlementReceiptStatus(settlement.status);
  let referralQualified = false;
  if (receiptStatus === 'paid') {
    const rewardCents = input.qualifyReferralRewardCents ?? DEFAULT_REFERRAL_REWARD_CENTS;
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
  const pngBytes = renderRemittanceReceiptPng(receiptInput);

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
  const etaMinutes = input.etaMinutes ?? (settlement.deliveryRail === 'cash_pickup' ? 15 : 5);
  const receiveAmountFormatted = receiptInput.receiveDisplay;

  const caption = buildSettlementReceiptCaption({
    locale,
    recipientName: safeRecipientName,
    referenceCode: settlement.referenceCode,
    etaMinutes,
    referralCode: referral.referralCode,
    receiveAmountFormatted,
    ...(safeBankName ? { bankName: safeBankName } : {}),
  });

  const baseOrigin = input.receiptPublicBaseUrl?.trim().replace(/\/+$/, '') ?? '';
  const pngPath = `/v1/receipts/${encodeURIComponent(settlement.referenceCode)}.png`;
  const svgPath = `/v1/receipts/${encodeURIComponent(settlement.referenceCode)}.svg`;
  const receiptPngUrl = baseOrigin ? `${baseOrigin}${pngPath}` : pngPath;
  const receiptSvgUrl = baseOrigin ? `${baseOrigin}${svgPath}` : svgPath;

  const to = input.recipientWaId?.trim() || wallet?.whatsappUserId?.trim() || '';
  if (!to) {
    return {
      ok: false,
      delivered: false,
      method: 'none',
      fallbackAttempted: false,
      referenceCode: settlement.referenceCode,
      receiptPngUrl,
      receiptSvgUrl,
      referralCode: referral.referralCode,
      referralQualified,
      caption,
      error: 'No WhatsApp recipient ID found for settlement customer.',
    };
  }

  const dispatchOptions = {
    accessToken: adapterConfig.whatsappAccessToken,
    phoneNumberId: adapterConfig.whatsappPhoneNumberId,
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
  };
  const sendImage = input.sendWhatsAppImageImpl ?? sendWhatsAppImageMessage;
  const sendTemplate = input.sendWhatsAppTemplateImpl ?? sendWhatsAppTemplateMessage;

  const imageResult = await sendImage(
    {
      to,
      bytes: pngBytes,
      mimeType: 'image/png',
      filename: `${settlement.referenceCode}.png`,
      caption,
    },
    dispatchOptions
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
        delivered: true,
        fallbackAttempted: false,
        referralQualified,
        ...(imageResult.messageId ? { messageId: imageResult.messageId } : {}),
      },
    });
    return {
      ok: true,
      delivered: true,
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

  const hasCredentials = Boolean(
    adapterConfig.whatsappAccessToken?.trim() && adapterConfig.whatsappPhoneNumberId?.trim()
  );
  const shouldAttemptTemplateFallback =
    imageResult.classification?.code === META_WINDOW_EXPIRED_CODE ||
    (imageResult.classification?.kind !== 'terminal_ops_outage' &&
      (hasCredentials || Boolean(input.sendWhatsAppTemplateImpl)));

  if (!shouldAttemptTemplateFallback) {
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
        delivered: false,
        fallbackAttempted: false,
        referralQualified,
        error: imageResult.error,
      },
    });
    return {
      ok: false,
      delivered: false,
      method: 'none',
      fallbackAttempted: false,
      referenceCode: settlement.referenceCode,
      receiptPngUrl,
      receiptSvgUrl,
      referralCode: referral.referralCode,
      referralQualified,
      caption,
      error: imageResult.error,
    };
  }

  const templatePayload = buildPasilloTransferSettledTemplatePayload({
    to,
    recipientName: safeRecipientName,
    amountDisplay: receiveAmountFormatted,
    referenceCode: settlement.referenceCode,
    ...(settlement.walletTxHash ? { txHashOrPath: settlement.walletTxHash } : {}),
    language: locale,
  });

  const templateResult = await sendTemplate(templatePayload, dispatchOptions);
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
      delivered: templateResult.ok,
      fallbackAttempted: true,
      referralQualified,
      ...(templateResult.ok && templateResult.messageId
        ? { messageId: templateResult.messageId }
        : {}),
      ...(!templateResult.ok ? { error: templateResult.error } : {}),
    },
  });

  if (templateResult.ok) {
    return {
      ok: true,
      delivered: true,
      method: 'template',
      ...(templateResult.messageId ? { messageId: templateResult.messageId } : {}),
      fallbackAttempted: true,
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
    delivered: false,
    method: 'none',
    fallbackAttempted: true,
    referenceCode: settlement.referenceCode,
    receiptPngUrl,
    receiptSvgUrl,
    referralCode: referral.referralCode,
    referralQualified,
    caption,
    error: templateResult.error || imageResult.error,
  };
}

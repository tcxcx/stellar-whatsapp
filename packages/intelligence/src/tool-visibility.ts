import { getCanonicalTool, WALLET_SECTIONS } from '@stellar-whatsapp/harness';
import { scrubPii } from './telemetry/posthog';

export const MAX_TOOL_ACTION_BYTES = 5 * 1024;

export function canReturnToolAction(name: string): boolean {
  const tool = getCanonicalTool(name);
  return (
    !!tool &&
    (!tool.readOnly ||
      name === 'wallet.get_receipt' ||
      name === 'wallet.get_transfer_status' ||
      name === 'wallet.merchant_sales_report' ||
      name === 'whatsapp.get_wallet')
  );
}

export type ToolActionLink =
  | {
      kind: 'passkey' | 'message';
      approvalId: string;
      intentId: string;
      expiresAt: string;
      url: string;
    }
  | {
      kind: 'verification' | 'wallet' | 'cash_pickup' | 'ramp' | 'receipt' | 'fx_alert';
      url: string;
    };

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function trustedUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 4096) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url;
  } catch {
    return;
  }
}

function actionLink(tool: string, record: Record<string, unknown>): ToolActionLink | undefined {
  const approval = object(record['approval']);
  const ceremony = object(record['elicitation']);
  const message =
    tool === 'whatsapp.stage_outbound' &&
    approval?.['actionType'] === 'whatsapp.send_message' &&
    ceremony?.['ceremony'] === 'whatsapp_message';
  if (
    approval?.['status'] === 'pending' &&
    ceremony &&
    (message || ceremony['ceremony'] === 'webauthn_passkey')
  ) {
    const url = trustedUrl(ceremony['url']);
    const intentId = ceremony['intentId'],
      approvalId = approval['id'],
      expiresAt = ceremony['expiresAt'];
    if (
      url &&
      typeof intentId === 'string' &&
      typeof approvalId === 'string' &&
      typeof expiresAt === 'string' &&
      url.pathname === (message ? '/message/' : '/approve/') + intentId &&
      Number.isFinite(Date.parse(expiresAt))
    ) {
      return {
        kind: message ? 'message' : 'passkey',
        approvalId,
        intentId,
        expiresAt,
        url: url.href,
      };
    }
  }
  if (
    (tool === 'whatsapp.get_wallet' && record['view'] === 'open') ||
    (tool === 'wallet.manage_merchant_automation' &&
      record['action'] === 'open_settings' &&
      record['section'] === 'webhooks') ||
    ((tool === 'wallet.manage_merchant_automation' || tool === 'wallet.merchant_sales_report') &&
      record['action'] === 'report_status' &&
      record['section'] === 'reports')
  ) {
    const target = trustedUrl(record['walletUrl']);
    const section = record['section'];
    if (
      target?.pathname === '/wallet/' &&
      !target.hash &&
      WALLET_SECTIONS.some((name) => name === section) &&
      target.search === '?view=' + section
    )
      return { kind: 'wallet', url: target.href };
  }
  if (tool === 'whatsapp.stage_fx_convert') {
    const alert = object(record['alert']);
    const url = trustedUrl(alert?.['reviewUrl']);
    if (
      alert?.['status'] === 'confirmation_required' &&
      url?.pathname === '/wallet/' &&
      url.search === '?view=alerts' &&
      url.hash.startsWith('#alert?')
    )
      return { kind: 'fx_alert', url: url.href };
  }
  if (
    (tool === 'wallet.start_moneygram_ramp' ||
      (tool === 'wallet.get_transfer_status' && record['pickupAvailable'] === true)) &&
    record['status'] === 'pending_user_transfer_complete' &&
    record['kind'] === 'withdraw'
  ) {
    const link = trustedUrl(record['cashPickupUrl']);
    const id = object(record['lookup'])?.['anchorSessionId'];
    if (
      link?.pathname === '/wallet/' &&
      link.search === '?view=cash' &&
      !link.hash &&
      typeof id === 'string' &&
      /^[a-zA-Z0-9_:-]{1,128}$/.test(id)
    ) {
      link.hash = 'pickup?' + new URLSearchParams({ id });
      return { kind: 'cash_pickup', url: link.href };
    }
  }
  if (tool === 'wallet.start_kyc') {
    const url = trustedUrl(record['verificationUrl']);
    if (url) return { kind: 'verification', url: url.href };
  }
  if (
    tool === 'wallet.start_moneygram_ramp' ||
    tool === 'wallet.stage_anchor_cashout' ||
    tool === 'wallet.prepare_remittance'
  ) {
    const url = trustedUrl(
      record['interactiveUrl'] ?? object(record['anchorSession'])?.['interactiveUrl']
    );
    if (url) return { kind: 'ramp', url: url.href };
  }
  if (tool === 'wallet.get_receipt') {
    const url = trustedUrl(object(record['receipt'])?.['pngUrl']);
    if (url) return { kind: 'receipt', url: url.href };
  }
}

const privateKey =
  /^(?:manageUrl|walletUrl|sealedPickup|cashPickupUrl|elicitation|reviewUrl|verificationUrl|interactiveUrl|pngUrl|svgUrl|shareableUrl|receiptImageUrl|receiptUrl|approvalUrl|approvalToken|payToken|wrappedToken|diditSessionId|delegatePublicKey|passkeyPublicKeySpki|passkeyCredentialId|claimCodeHash|recipientWaId|payerWaId|recipientPhone|whatsappUserId|accountNumber|documentId|token|authToken|authorization|secret|signingSecret|apiKey|privateKey|credentials|unsignedPayload|__proto__|constructor|prototype)$/i;

function visible(value: unknown, depth: number, privateUrl?: string): unknown {
  if (typeof value === 'string')
    return (privateUrl && value.includes(privateUrl)) ||
      /[?&](?:token|signature|access_token|claimCode)=/i.test(value)
      ? '[private link]'
      : value;
  if (!value || typeof value !== 'object') return value;
  if (depth === 0) return null;
  if (Array.isArray(value)) return value.map((item) => visible(item, depth - 1, privateUrl));
  const record = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (
      key === '_meta' ||
      privateKey.test(key) ||
      (key === 'payload' && typeof record['actionType'] === 'string')
    )
      continue;
    const projected = visible(item, depth - 1, privateUrl);
    if (
      typeof projected === 'string' &&
      [
        'summary',
        'text',
        'description',
        'body',
        'message',
        'label',
        'warning',
        'memo',
        'note',
      ].includes(key)
    ) {
      result[key] = scrubPii(projected);
    } else {
      result[key] = projected;
    }
  }
  return result;
}

// Only the trusted transport can route a signed URL. Project before executing any caller-supplied code.
export function modelToolResult(tool: string, value: unknown, links: ToolActionLink[]): unknown {
  const record = object(value);
  if (!record) return visible(value, 12);
  const link = canReturnToolAction(tool) ? actionLink(tool, record) : undefined;
  if (link && new TextEncoder().encode(JSON.stringify(link)).byteLength > MAX_TOOL_ACTION_BYTES) {
    throw new Error('INVALID_ACTION_LINK: Provider returned an oversized private action.');
  }
  if (link && !links.some((item) => item.url === link.url)) links.push(link);
  const result = visible(record, 12, link?.url) as Record<string, unknown>;
  if (tool === 'wallet.start_kyc') delete result['sessionId'];
  if (link) result['userAction'] = link.kind;
  return result;
}

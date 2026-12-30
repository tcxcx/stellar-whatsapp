import type { CustomerWalletRecord, HarnessStore } from '@stellar-whatsapp/db';
import { detectMessageLocale, resolveLanguageCode } from '@stellar-whatsapp/i18n';
import type { InboundChannelMessage } from '@stellar-whatsapp/whatsapp';
import { z } from 'zod';
import { setMerchantReportSchedule } from './merchant/reports';
import type { MerchantWorkerEnv } from './merchant/routes';
import { linkedWhatsAppIdentity } from './whatsapp-template';
import { walletIdentity } from './wallet/identity';
import { findWalletByPhone } from './wallet/payment';

const messages = {
  es: {
    on: 'Pasillo te enviará comprobantes de pagos, depósitos y cobros por WhatsApp. Para desactivarlos, envía /receipts off.',
    off: 'Los comprobantes por WhatsApp están desactivados. Puedes verlos en Actividad. Envía /receipts on para recibirlos.',
    stop: 'Pasillo dejó de enviarte comprobantes, alertas de cambio, reportes y mensajes de otros clientes. Puedes volver a activarlos desde tu billetera.',
    help: 'Para recibir comprobantes de Pasillo por WhatsApp, escribe /receipts on. Para desactivarlos, escribe /receipts off.',
    stopWithoutAccount:
      'Pasillo no te enviará mensajes de sus clientes. Si abres una cuenta, puedes volver a activarlos desde tu billetera.',
    missing: 'No hay una cuenta vinculada a este número.',
  },
  en: {
    on: 'Pasillo will send payment, deposit and checkout receipts on WhatsApp. Send /receipts off to turn them off.',
    off: 'WhatsApp receipts are off. You can still find them in Activity. Send /receipts on to receive them.',
    stop: 'Pasillo stopped your receipts, exchange alerts, reports and messages from other customers. You can turn them on again in your wallet.',
    help: 'Send /receipts on to get Pasillo receipts on WhatsApp or /receipts off to stop them.',
    stopWithoutAccount:
      'Pasillo will not send you messages from its customers. If you open an account, you can turn them on again in your wallet.',
    missing: 'No account is connected to this number.',
  },
  pt: {
    on: 'O Pasillo enviará comprovantes de pagamentos, depósitos e cobranças pelo WhatsApp. Envie /receipts off para desativar.',
    off: 'Comprovantes pelo WhatsApp desativados. Consulte a seção Atividade ou envie /receipts on para recebê-los.',
    stop: 'O Pasillo desativou comprovantes, alertas de câmbio, relatórios e mensagens de outros clientes. Você pode reativar cada um na carteira.',
    help: 'Envie /receipts on para receber comprovantes do Pasillo pelo WhatsApp ou /receipts off para desativar.',
    stopWithoutAccount:
      'O Pasillo não enviará a você mensagens de clientes. Se abrir uma conta, você poderá reativá-las na carteira.',
    missing: 'Nenhuma conta vinculada a este número.',
  },
  ar: {
    on: 'ستصلك إيصالات المدفوعات والإيداعات والمبيعات من Pasillo عبر واتساب. لإيقافها أرسل ⁦/receipts off⁩.',
    off: 'إيصالات واتساب متوقفة. يمكنك رؤيتها في النشاط. لتفعيلها أرسل ⁦/receipts on⁩.',
    stop: 'أوقف Pasillo الإيصالات وتنبيهات الصرف والتقارير ورسائل العملاء الآخرين. يمكنك تفعيلها من المحفظة.',
    help: 'أرسل ⁦/receipts on⁩ لتلقي الإيصالات من Pasillo عبر واتساب أو ⁦/receipts off⁩ لإيقافها.',
    stopWithoutAccount:
      'لن يرسل إليك Pasillo رسائل من عملائه. إذا فتحت حسابًا يمكنك تفعيلها من المحفظة.',
    missing: 'لا يوجد حساب مرتبط بهذا الرقم.',
  },
};
const explicitCommand = z.object({
  type: z.literal('text'),
  from: z.string(),
  text: z.object({ body: z.string() }),
  context: z
    .object({
      forwarded: z.literal(false).optional(),
      frequently_forwarded: z.literal(false).optional(),
    })
    .optional(),
  timestamp: z.string().regex(/^\d{10}$/),
});

async function stopSubscriptions(
  store: HarnessStore,
  wallet: CustomerWalletRecord,
  now: Date,
  env?: MerchantWorkerEnv
) {
  const alerts = await store.listFxRateAlerts({ customerId: wallet.customerId, status: 'active' });
  await Promise.all([
    ...(env?.MERCHANT_REPORTS
      ? [setMerchantReportSchedule({ store, wallet, now, env }, null)]
      : []),
    ...alerts
      .filter((a) => a.workspaceId === wallet.workspaceId)
      .map((a) =>
        store.updateFxRateAlert(a.id, {
          expectedStatus: 'active',
          status: 'cancelled',
          updatedAt: now.toISOString(),
        })
      ),
  ]);
}

/** Kept where an account opened later will look for it. */
async function stopWithoutAccount(store: HarnessStore, phone: string, at: string) {
  const { customerId, workspaceId } = await walletIdentity(phone);
  const identity =
    (await store.getActiveChannelIdentity('whatsapp', phone)) ??
    (await store.linkChannelIdentity({
      channel: 'whatsapp',
      externalUserId: phone,
      workspaceId,
      userId: customerId,
      setActive: true,
    }));
  return store.updateWhatsAppNotices({ ...identity, source: 'whatsapp', action: 'stop', at });
}

export async function receiveNoticeCommand(
  input: {
    store: HarnessStore;
    env?: MerchantWorkerEnv;
    now: Date;
    changed: (customerId: string) => void;
  },
  message: InboundChannelMessage
) {
  const { store, now } = input;
  const text = message.text
    .trim()
    .replace(/^\u2066|\u2069$/g, '')
    .trim()
    .toLowerCase();
  const stop =
    /^(?:\/?stop|unsubscribe|baja|parar|cancelar avisos|dejar de recibir mensajes|إيقاف|توقف)$/.test(
      text
    );
  const command = stop || /^\/receipts\b/.test(text);
  const requested =
    text === '/receipts on'
      ? 'enable'
      : text === '/receipts off'
        ? 'disable'
        : stop
          ? 'stop'
          : null;
  const raw = explicitCommand.safeParse(message.raw);
  const valid =
    raw.success &&
    raw.data.from === message.externalUserId &&
    raw.data.text.body.trim() === message.text.trim();
  const action = valid && requested ? requested : 'inbound';
  const when = Date.parse(message.timestamp);
  if (!Number.isFinite(when) || when > now.getTime() + 60_000)
    return command ? messages.es.help : null;
  const at = new Date(Math.min(when, now.getTime())).toISOString();
  const wallet = await findWalletByPhone(store, message.externalUserId);
  const copy = messages[resolveLanguageCode(wallet?.locale ?? detectMessageLocale(text), 'es')];
  const identity = wallet && (await linkedWhatsAppIdentity(store, wallet));
  if (!identity || !wallet) {
    if (action === 'stop' && (await stopWithoutAccount(store, message.externalUserId, at)))
      return copy.stopWithoutAccount;
    return command ? copy.missing : null;
  }
  const updated = await store.updateWhatsAppNotices({
    id: identity.id,
    userId: identity.userId,
    workspaceId: identity.workspaceId,
    source: 'whatsapp',
    action,
    at,
  });
  if (!command) return null;
  if (!updated) return copy.missing;
  if (action === 'inbound') return copy.help;
  input.changed(wallet.customerId);
  if (action === 'stop' && updated.optedOutAt === at) {
    await stopSubscriptions(store, wallet, now, input.env);
    return copy.stop;
  }
  return updated.receiptOptIn ? copy.on : copy.off;
}

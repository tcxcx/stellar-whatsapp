import {
  LIVE_PRIVACY_URL,
  pasilloFaq,
  PRIVACY_CONTACT_EMAIL,
  type SupportLanguageCode,
} from './faq';
import type { ReplyUsPublicWidgetConfig } from './public-config';

export type SupportPageMode = 'api' | 'standalone';

export const STANDALONE_SUPPORT_CANONICAL_URL = 'https://pasillo.link/support';
export const STANDALONE_UNCONFIGURED_CSP =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src 'self'";

const CRYPTO_JARGON_RE =
  /\b(usdc|eurc|xlm|soroban|evm|gas|wei|gwei|cctp|passkey_hash|0x[a-f0-9]{16,}|G[A-Z2-7]{55}|C[A-Z2-7]{55})\b/i;

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function extractVisibleText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface SupportPageCopy {
  readonly title: string;
  readonly summary: string;
  readonly ticketHeading: string;
  readonly ticketReadyBody: string;
  readonly ticketOpenButton: string;
  readonly ticketLoadingFallback: string;
  readonly ticketUnconfiguredBody: string;
  readonly faqHeading: string;
  readonly privacyContactHeading: string;
  readonly privacyContactBody: string;
  readonly privacyLinkLabel: string;
  readonly walletLinkLabel: string;
  readonly homeLinkLabel: string;
}

const SUPPORT_COPY: Readonly<Record<SupportLanguageCode, SupportPageCopy>> = {
  en: {
    title: 'Pasillo Help & Support',
    summary:
      'Answers to common questions about Pasillo sign-in, passkeys, nearby transfers, bill splitting, and account deletion.',
    ticketHeading: 'Open a support ticket',
    ticketReadyBody:
      'Send a text message to the Pasillo support inbox. A team member reviews and replies in the same thread when needed. Do not share passcodes or verification codes in chat.',
    ticketOpenButton: 'Open support chat',
    ticketLoadingFallback: 'Support chat is still loading. Wait a moment and try again.',
    ticketUnconfiguredBody:
      'Live web support chat is not connected on this page yet. Review the FAQ below for answers to common questions.',
    faqHeading: 'Frequently asked questions',
    privacyContactHeading: 'Privacy requests only',
    privacyContactBody:
      'For Pasillo privacy or off-chain data-deletion requests only, email tomas@bufi.tech and include your Pasillo WhatsApp number. This address is monitored for privacy requests, not general support.',
    privacyLinkLabel: 'Privacy Policy',
    walletLinkLabel: 'Open Pasillo Wallet',
    homeLinkLabel: 'Pasillo',
  },
  es: {
    title: 'Ayuda y soporte de Pasillo',
    summary:
      'Respuestas a preguntas frecuentes sobre inicio de sesión, llaves de acceso, pagos cercanos, división de cuentas y eliminación de cuenta en Pasillo.',
    ticketHeading: 'Abrir un ticket de soporte',
    ticketReadyBody:
      'Envía un mensaje de texto a la bandeja de soporte de Pasillo. Un integrante del equipo revisa y responde en el mismo hilo cuando hace falta. No compartas códigos de verificación ni claves en el chat.',
    ticketOpenButton: 'Abrir chat de soporte',
    ticketLoadingFallback:
      'El chat de soporte todavía está cargando. Espera un momento e inténtalo de nuevo.',
    ticketUnconfiguredBody:
      'El chat web de soporte aún no está conectado en esta página. Consulta las preguntas frecuentes abajo para respuestas comunes.',
    faqHeading: 'Preguntas frecuentes',
    privacyContactHeading: 'Solo solicitudes de privacidad',
    privacyContactBody:
      'Solo para solicitudes de privacidad o eliminación de datos fuera de la red, escribe a tomas@bufi.tech indicando tu número de WhatsApp de Pasillo. Ese correo atiende solicitudes de privacidad, no soporte general.',
    privacyLinkLabel: 'Política de privacidad',
    walletLinkLabel: 'Abrir billetera Pasillo',
    homeLinkLabel: 'Pasillo',
  },
  pt: {
    title: 'Ajuda e suporte do Pasillo',
    summary:
      'Respostas às dúvidas mais comuns sobre acesso, chaves de acesso, pagamentos por proximidade, divisão de contas e exclusão de conta no Pasillo.',
    ticketHeading: 'Abrir um chamado de suporte',
    ticketReadyBody:
      'Envie uma mensagem de texto para a caixa de suporte do Pasillo. Um membro da equipe analisa e responde na mesma conversa quando necessário. Não envie códigos de verificação ou senhas no chat.',
    ticketOpenButton: 'Abrir chat de suporte',
    ticketLoadingFallback:
      'O chat de suporte ainda está carregando. Aguarde um instante e tente novamente.',
    ticketUnconfiguredBody:
      'O chat de suporte na web ainda não está conectado nesta página. Consulte as perguntas frequentes abaixo.',
    faqHeading: 'Perguntas frequentes',
    privacyContactHeading: 'Somente solicitações de privacidade',
    privacyContactBody:
      'Apenas para solicitações de privacidade ou exclusão de dados fora da rede, envie um e-mail para tomas@bufi.tech com seu número de WhatsApp do Pasillo. Esse endereço é monitorado somente para privacidade, não para suporte geral.',
    privacyLinkLabel: 'Política de Privacidade',
    walletLinkLabel: 'Abrir carteira Pasillo',
    homeLinkLabel: 'Pasillo',
  },
  ar: {
    title: 'المساعدة والدعم في Pasillo',
    summary:
      'إجابات عن الأسئلة الشائعة حول تسجيل الدخول ومفاتيح المرور والدفع القريب وتقسيم الفواتير وحذف الحساب في Pasillo.',
    ticketHeading: 'فتح تذكرة دعم',
    ticketReadyBody:
      'أرسل رسالة نصية إلى صندوق دعم Pasillo، وسيراجعها أحد أعضاء الفريق ويرد في المحادثة نفسها عند الحاجة. لا تشارك رموز التحقق أو كلمات المرور في المحادثة.',
    ticketOpenButton: 'فتح محادثة الدعم',
    ticketLoadingFallback: 'ما زالت محادثة الدعم قيد التحميل. انتظر قليلًا وحاول مجددًا.',
    ticketUnconfiguredBody:
      'محادثة الدعم عبر الويب غير متصلة على هذه الصفحة حاليًا. راجع الأسئلة الشائعة أدناه.',
    faqHeading: 'الأسئلة الشائعة',
    privacyContactHeading: 'طلبات الخصوصية فقط',
    privacyContactBody:
      'لطلبات الخصوصية أو حذف البيانات خارج الشبكة فقط، راسل tomas@bufi.tech مع رقم واتساب المرتبط بحسابك في Pasillo. هذا البريد مخصص لطلبات الخصوصية فقط وليس للدعم العام.',
    privacyLinkLabel: 'سياسة الخصوصية',
    walletLinkLabel: 'فتح محفظة Pasillo',
    homeLinkLabel: 'Pasillo',
  },
};

const LANGUAGE_LINKS: readonly { readonly code: SupportLanguageCode; readonly label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Español' },
  { code: 'pt', label: 'Português' },
  { code: 'ar', label: 'العربية' },
];

export function supportPageCsp(
  widget: ReplyUsPublicWidgetConfig | null,
  mode: SupportPageMode = 'api'
): string | null {
  if (!widget) return mode === 'standalone' ? STANDALONE_UNCONFIGURED_CSP : null;
  if (mode === 'standalone') {
    return `default-src 'none'; script-src 'unsafe-inline' ${widget.deskOrigin}; connect-src ${widget.deskOrigin}; style-src 'unsafe-inline'; img-src 'self' data: ${widget.deskOrigin}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
  }
  return `default-src 'self'; script-src 'self' 'unsafe-inline' ${widget.deskOrigin}; connect-src 'self' ${widget.deskOrigin}; style-src 'self' 'unsafe-inline'; img-src 'self' data: ${widget.deskOrigin}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
}

export function renderSupportPageHtml(input: {
  readonly language: SupportLanguageCode;
  readonly widget: ReplyUsPublicWidgetConfig | null;
  readonly mode?: SupportPageMode;
}): string {
  const { language, widget, mode = 'api' } = input;
  const dir = language === 'ar' ? 'rtl' : 'ltr';
  const copy = SUPPORT_COPY[language];
  const faq = pasilloFaq(language);
  const widgetLocale =
    language === 'es' || language === 'pt' || language === 'en' ? ` data-locale="${language}"` : '';
  const faqHtml = faq
    .map(
      (item, idx) => `<details class="faq"${idx === 0 ? ' open' : ''}>
        <summary>${escapeHtml(item.question)}</summary>
        <p>${escapeHtml(item.answer)}</p>
      </details>`
    )
    .join('');
  const langHref = (code: SupportLanguageCode) =>
    mode === 'standalone' ? `/support/${code}` : `/support?lang=${code}`;
  const langNav = LANGUAGE_LINKS.map(
    (entry) =>
      `<a href="${langHref(entry.code)}"${entry.code === language ? ' aria-current="page"' : ''}>${escapeHtml(entry.label)}</a>`
  ).join('');
  const ticketSection = widget
    ? `<section class="panel" aria-labelledby="ticket-heading">
      <h2 id="ticket-heading">${escapeHtml(copy.ticketHeading)}</h2>
      <p>${escapeHtml(copy.ticketReadyBody)}</p>
      <div class="actions">
        <button id="open-support-chat" type="button" class="cta">${escapeHtml(copy.ticketOpenButton)}</button>
      </div>
      <p id="support-chat-status" class="status" role="status" hidden>${escapeHtml(copy.ticketLoadingFallback)}</p>
    </section>`
    : `<section class="panel" aria-labelledby="ticket-heading">
      <h2 id="ticket-heading">${escapeHtml(copy.ticketHeading)}</h2>
      <p>${escapeHtml(copy.ticketUnconfiguredBody)}</p>
    </section>`;
  const widgetScripts = widget
    ? `<script async src="${escapeHtml(widget.deskOrigin)}/widget.js" data-channel="${escapeHtml(widget.channelId)}" data-name="Pasillo"${widgetLocale}></script>
  <script>
    (function () {
      var button = document.getElementById('open-support-chat');
      var status = document.getElementById('support-chat-status');
      if (!button) return;
      button.addEventListener('click', function () {
        if (window.ReplyUs && typeof window.ReplyUs.open === 'function') {
          if (status) status.hidden = true;
          window.ReplyUs.open();
        } else if (status) {
          status.hidden = false;
        }
      });
    })();
  </script>`
    : '';
  const canonicalTag =
    mode === 'standalone'
      ? `\n  <link rel="canonical" href="${STANDALONE_SUPPORT_CANONICAL_URL}" />`
      : '';
  const footerLink =
    mode === 'standalone'
      ? `<a href="/">${escapeHtml(copy.homeLinkLabel)}</a>`
      : `<a href="/wallet/?lang=${language}&amp;view=home">${escapeHtml(copy.walletLinkLabel)}</a>`;

  const html = `<!doctype html>
<html lang="${language}" dir="${dir}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="application-name" content="Pasillo" />
  <meta name="referrer" content="no-referrer" />${canonicalTag}
  <meta name="description" content="${escapeHtml(copy.summary)}" />
  <title>${escapeHtml(copy.title)}</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f8fafc; color: #0f172a; line-height: 1.6; }
    main { max-width: 760px; margin: 36px auto; padding: 32px 24px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; }
    header { display: flex; flex-direction: column; gap: 10px; margin-bottom: 24px; }
    h1 { margin: 0; font-size: 28px; }
    h2 { margin: 0 0 10px; font-size: 19px; }
    p { margin: 0 0 12px; color: #334155; }
    .langs { display: flex; gap: 12px; flex-wrap: wrap; font-size: 14px; }
    .langs a { color: #0f766e; text-decoration: none; font-weight: 600; }
    .langs a[aria-current="page"] { text-decoration: underline; color: #0f172a; }
    .panel { margin: 20px 0 28px; padding: 20px; border-radius: 12px; background: #f1f5f9; border: 1px solid #cbd5e1; }
    .actions { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; margin-top: 12px; }
    .cta { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 18px; border-radius: 10px; border: 0; background: #0f766e; color: #ffffff; font: inherit; font-weight: 600; text-decoration: none; cursor: pointer; }
    .status { margin: 12px 0 0; font-size: 14px; color: #475569; }
    .faq { border-top: 1px solid #e2e8f0; padding: 14px 0; }
    .faq:last-of-type { border-bottom: 1px solid #e2e8f0; }
    .faq summary { cursor: pointer; font-weight: 600; color: #0f172a; }
    .faq p { margin: 10px 0 0; }
    .contact { margin-top: 24px; }
    .contact a { color: #0f766e; font-weight: 600; text-decoration: none; }
    nav.footer { margin-top: 28px; padding-top: 16px; border-top: 1px solid #e2e8f0; font-size: 14px; display: flex; gap: 16px; flex-wrap: wrap; }
    nav.footer a { color: #0f766e; text-decoration: none; font-weight: 600; }
    [dir="rtl"] * { letter-spacing: 0 !important; text-transform: none !important; }
  </style>
</head>
<body>
  <main>
    <header>
      <nav class="langs" aria-label="Language">${langNav}</nav>
      <h1>${escapeHtml(copy.title)}</h1>
      <p>${escapeHtml(copy.summary)}</p>
    </header>
    ${ticketSection}
    <section aria-labelledby="faq-heading">
      <h2 id="faq-heading">${escapeHtml(copy.faqHeading)}</h2>
      ${faqHtml}
    </section>
    <section class="contact" aria-labelledby="privacy-contact-heading">
      <h2 id="privacy-contact-heading">${escapeHtml(copy.privacyContactHeading)}</h2>
      <p>${escapeHtml(copy.privacyContactBody)}</p>
      <p><a href="mailto:${PRIVACY_CONTACT_EMAIL}" dir="ltr">${PRIVACY_CONTACT_EMAIL}</a></p>
    </section>
    <nav class="footer">
      <a href="${LIVE_PRIVACY_URL}">${escapeHtml(copy.privacyLinkLabel)}</a>
      ${footerLink}
    </nav>
  </main>
  ${widgetScripts}
</body>
</html>`;
  const visible = extractVisibleText(html);
  if (CRYPTO_JARGON_RE.test(visible)) {
    throw new Error(`Support page copy leaked restricted jargon: "${visible.slice(0, 120)}"`);
  }
  return html;
}

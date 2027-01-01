import type { SupportedLanguageCode } from '@stellar-whatsapp/i18n';
import {
  assertFiatCustomerCopy,
  escapeHtml,
  extractVisibleHtmlText,
  type LocaleBundle,
} from '../approval/pages';
import { LIVE_PRIVACY_URL, pasilloFaq, SUPPORT_CONTACT_EMAIL } from './faq';
import type { ReplyUsPublicWidgetConfig } from './replyus';

interface SupportPageCopy {
  readonly title: string;
  readonly summary: string;
  readonly ticketHeading: string;
  readonly ticketReadyBody: string;
  readonly ticketOpenButton: string;
  readonly ticketLoadingFallback: string;
  readonly ticketUnconfiguredBody: string;
  readonly faqHeading: string;
  readonly contactHeading: string;
  readonly contactBody: string;
  readonly privacyLinkLabel: string;
  readonly walletLinkLabel: string;
}

const SUPPORT_COPY: Readonly<Record<SupportedLanguageCode, SupportPageCopy>> = {
  en: {
    title: 'Pasillo Help & Support',
    summary:
      'Answers to common questions about Pasillo sign-in, passkeys, nearby transfers, bill splitting, and account deletion.',
    ticketHeading: 'Open a support ticket',
    ticketReadyBody:
      'Send a text message to the Pasillo support inbox. A team member reviews and replies in the same thread when needed. Do not share passcodes or verification codes in chat.',
    ticketOpenButton: 'Open support chat',
    ticketLoadingFallback:
      'Support chat is still loading. Wait a moment and try again, or email tomas@bufi.tech.',
    ticketUnconfiguredBody:
      'Live web support chat is not connected on this page yet. Email tomas@bufi.tech with your Pasillo WhatsApp number and a short description of your question.',
    faqHeading: 'Frequently asked questions',
    contactHeading: 'Direct email contact',
    contactBody:
      'For privacy requests, account questions, or if chat is unavailable, write to tomas@bufi.tech.',
    privacyLinkLabel: 'Privacy Policy',
    walletLinkLabel: 'Open Pasillo Wallet',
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
      'El chat de soporte todavía está cargando. Espera un momento e inténtalo de nuevo, o escribe a tomas@bufi.tech.',
    ticketUnconfiguredBody:
      'El chat web de soporte aún no está conectado en esta página. Escribe a tomas@bufi.tech con tu número de WhatsApp de Pasillo y un breve resumen de tu consulta.',
    faqHeading: 'Preguntas frecuentes',
    contactHeading: 'Contacto directo por correo',
    contactBody:
      'Para solicitudes de privacidad, dudas sobre tu cuenta o si el chat no está disponible, escribe a tomas@bufi.tech.',
    privacyLinkLabel: 'Política de privacidad',
    walletLinkLabel: 'Abrir billetera Pasillo',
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
      'O chat de suporte ainda está carregando. Aguarde um instante e tente novamente, ou escreva para tomas@bufi.tech.',
    ticketUnconfiguredBody:
      'O chat de suporte na web ainda não está conectado nesta página. Envie um e-mail para tomas@bufi.tech com seu número de WhatsApp do Pasillo e um breve resumo da dúvida.',
    faqHeading: 'Perguntas frequentes',
    contactHeading: 'Contato direto por e-mail',
    contactBody:
      'Para solicitações de privacidade, dúvidas sobre sua conta ou caso o chat não esteja disponível, escreva para tomas@bufi.tech.',
    privacyLinkLabel: 'Política de Privacidade',
    walletLinkLabel: 'Abrir carteira Pasillo',
  },
  ar: {
    title: 'المساعدة والدعم في Pasillo',
    summary:
      'إجابات عن الأسئلة الشائعة حول تسجيل الدخول ومفاتيح المرور والدفع القريب وتقسيم الفواتير وحذف الحساب في Pasillo.',
    ticketHeading: 'فتح تذكرة دعم',
    ticketReadyBody:
      'أرسل رسالة نصية إلى صندوق دعم Pasillo، وسيراجعها أحد أعضاء الفريق ويرد في المحادثة نفسها عند الحاجة. لا تشارك رموز التحقق أو كلمات المرور في المحادثة.',
    ticketOpenButton: 'فتح محادثة الدعم',
    ticketLoadingFallback:
      'ما زالت محادثة الدعم قيد التحميل. انتظر قليلًا وحاول مجددًا، أو راسل tomas@bufi.tech.',
    ticketUnconfiguredBody:
      'محادثة الدعم عبر الويب غير متصلة على هذه الصفحة حاليًا. راسل tomas@bufi.tech مع رقم واتساب المرتبط بحسابك وملخص قصير لسؤالك.',
    faqHeading: 'الأسئلة الشائعة',
    contactHeading: 'التواصل المباشر عبر البريد الإلكتروني',
    contactBody:
      'لطلبات الخصوصية أو استفسارات الحساب أو عند عدم توفر المحادثة، راسل tomas@bufi.tech.',
    privacyLinkLabel: 'سياسة الخصوصية',
    walletLinkLabel: 'فتح محفظة Pasillo',
  },
};

const LANGUAGE_LINKS: readonly { readonly code: SupportedLanguageCode; readonly label: string }[] =
  [
    { code: 'en', label: 'English' },
    { code: 'es', label: 'Español' },
    { code: 'pt', label: 'Português' },
    { code: 'ar', label: 'العربية' },
  ];

export function supportPageCsp(widget: ReplyUsPublicWidgetConfig | null): string | null {
  if (!widget) return null;
  return `default-src 'self'; script-src 'self' 'unsafe-inline' ${widget.deskOrigin}; connect-src 'self' ${widget.deskOrigin}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
}

export function renderSupportPageHtml(input: {
  readonly bundle: LocaleBundle;
  readonly widget: ReplyUsPublicWidgetConfig | null;
}): string {
  const { bundle, widget } = input;
  const copy = SUPPORT_COPY[bundle.language];
  const faq = pasilloFaq(bundle.language);
  const widgetLocale =
    bundle.language === 'es' || bundle.language === 'pt' || bundle.language === 'en'
      ? ` data-locale="${bundle.language}"`
      : '';
  const faqHtml = faq
    .map(
      (item, idx) => `<details class="faq"${idx === 0 ? ' open' : ''}>
        <summary>${escapeHtml(item.question)}</summary>
        <p>${escapeHtml(item.answer)}</p>
      </details>`
    )
    .join('');
  const langNav = LANGUAGE_LINKS.map(
    (entry) =>
      `<a href="/support?lang=${entry.code}"${entry.code === bundle.language ? ' aria-current="page"' : ''}>${escapeHtml(entry.label)}</a>`
  ).join('');
  const ticketSection = widget
    ? `<section class="panel" aria-labelledby="ticket-heading">
      <h2 id="ticket-heading">${escapeHtml(copy.ticketHeading)}</h2>
      <p>${escapeHtml(copy.ticketReadyBody)}</p>
      <div class="actions">
        <button id="open-support-chat" type="button" class="cta">${escapeHtml(copy.ticketOpenButton)}</button>
        <a class="mail-link" href="mailto:${SUPPORT_CONTACT_EMAIL}" dir="ltr">${SUPPORT_CONTACT_EMAIL}</a>
      </div>
      <p id="support-chat-status" class="status" role="status" hidden>${escapeHtml(copy.ticketLoadingFallback)}</p>
    </section>`
    : `<section class="panel" aria-labelledby="ticket-heading">
      <h2 id="ticket-heading">${escapeHtml(copy.ticketHeading)}</h2>
      <p>${escapeHtml(copy.ticketUnconfiguredBody)}</p>
      <div class="actions">
        <a class="cta" href="mailto:${SUPPORT_CONTACT_EMAIL}" dir="ltr">${SUPPORT_CONTACT_EMAIL}</a>
      </div>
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

  const html = `<!doctype html>
<html lang="${bundle.language}" dir="${bundle.dir}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="application-name" content="Pasillo" />
  <meta name="referrer" content="no-referrer" />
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
    .mail-link { color: #0f766e; font-weight: 600; text-decoration: none; }
    .status { margin: 12px 0 0; font-size: 14px; color: #475569; }
    .faq { border-top: 1px solid #e2e8f0; padding: 14px 0; }
    .faq:last-of-type { border-bottom: 1px solid #e2e8f0; }
    .faq summary { cursor: pointer; font-weight: 600; color: #0f172a; }
    .faq p { margin: 10px 0 0; }
    .contact { margin-top: 24px; }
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
    <section class="contact" aria-labelledby="contact-heading">
      <h2 id="contact-heading">${escapeHtml(copy.contactHeading)}</h2>
      <p>${escapeHtml(copy.contactBody)}</p>
    </section>
    <nav class="footer">
      <a href="${LIVE_PRIVACY_URL}">${escapeHtml(copy.privacyLinkLabel)}</a>
      <a href="/wallet/?lang=${bundle.language}&amp;view=home">${escapeHtml(copy.walletLinkLabel)}</a>
    </nav>
  </main>
  ${widgetScripts}
</body>
</html>`;
  assertFiatCustomerCopy(extractVisibleHtmlText(html));
  return html;
}

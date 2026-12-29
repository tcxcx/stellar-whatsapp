import type { SupportedLanguageCode } from './locales';

type Pair = readonly [string, string];
type PageCopy = {
  language: string;
  menu: string;
  wallet: string;
  how: string;
  security: string;
  help: string;
  start: string;
  headline: Pair;
  intro: string;
  watch: string;
  first: string;
  guide: string;
  steps: readonly Pair[];
  play: string;
  pause: string;
  demo: {
    label: string;
    send: string;
    question: string;
    request: string;
    review: string;
    next: string;
    confirm: string;
    slide: string;
    ready: string;
    replay: string;
  };
  magnetic: { title: string; body: string; soon: string };
  trailer: { title: string; play: string; fallback: string };
  safetyTitle: string;
  safety: string;
  questions: Record<'start' | 'balance' | 'exchange' | 'expiry', Pair>;
  openMenu: string;
  copy: string;
  copied: string;
};

export const landingCopy = {
  es: {
    language: 'Idioma',
    menu: 'Menú',
    wallet: 'Mi billetera',
    how: 'Cómo funciona',
    security: 'Seguridad',
    help: 'Preguntas frecuentes',
    start: 'Comenzar envío',
    headline: ['Envía dinero', 'por WhatsApp'],
    intro:
      'Escríbele a Pasillo, revisa el monto y el destinatario y confirma el envío desde tu teléfono.',
    watch: 'Ver demo',
    first: 'Tu primer mensaje',
    guide: 'Del chat a tu primer envío',
    steps: [
      [
        'Escríbele a Pasillo',
        'Abre WhatsApp con el mensaje preparado. Puedes cambiarlo antes de enviarlo.',
      ],
      [
        'Activa tu billetera',
        'Si es tu primera vez, abre el enlace del chat y sigue los pasos para crear tu cuenta.',
      ],
      [
        'Revisa y confirma',
        'Vuelve a WhatsApp, indica a quién quieres enviar dinero y cuánto. Revisa los datos antes de confirmar en tu teléfono.',
      ],
    ],
    play: 'Reproducir ejemplo',
    pause: 'Pausar ejemplo',
    demo: {
      label: 'Ejemplo',
      send: 'Enviar mensaje de ejemplo',
      question: '¿A quién y cuánto quieres enviar?',
      request: 'Envía $125 a Maya por la cena.',
      review: 'Revisa el envío',
      next: 'Continuar',
      confirm: 'Confirmar envío de ejemplo',
      slide: 'Desliza para confirmar',
      ready: 'Enlace listo para Maya',
      replay: 'Repetir ejemplo',
    },
    magnetic: {
      title: 'Pagos magnéticos',
      body: 'Acerca tu teléfono al de la otra persona. Si aparece el mismo código en ambas pantallas, revisa el monto y confirma el envío en tu teléfono.',
      soon: 'Próximamente en',
    },
    trailer: {
      title: 'Mira la demo de Pasillo',
      play: 'Reproducir la demo de Pasillo',
      fallback: 'Abrir el video',
    },
    safetyTitle: 'La última palabra es tuya',
    safety:
      'Antes de confirmar, comprueba el monto, la moneda y el destinatario. Si algo no coincide, rechaza la solicitud y vuelve al chat.',
    questions: {
      start: [
        '¿Qué pasa al tocar «Comenzar envío»?',
        'Se abre un chat con Pasillo en WhatsApp. Tú decides si envías el mensaje. Abrir el chat no mueve dinero.',
      ],
      balance: [
        '¿Ya tengo cuenta, cómo veo mi saldo?',
        'Abre el menú de Pasillo en WhatsApp. Toca «Ver acciones» y selecciona «Ver saldo».',
      ],
      exchange: [
        '¿Cómo cambio de moneda?',
        'En el menú de Pasillo, elige «Cambiar divisa». Consulta las opciones disponibles y revisa el tipo de cambio antes de confirmar.',
      ],
      expiry: [
        '¿Qué hago si caducó el enlace?',
        'Vuelve al chat y consulta el estado de tu operación. Si sigue pendiente y el enlace ya no funciona, pide uno nuevo.',
      ],
    },
    openMenu: 'Abrir menú en WhatsApp',
    copy: 'Copiar mensaje',
    copied: 'Mensaje copiado',
  },
  en: {
    language: 'Language',
    menu: 'Menu',
    wallet: 'My wallet',
    how: 'How it works',
    security: 'Security',
    help: 'FAQs',
    start: 'Start a transfer',
    headline: ['Send money', 'on WhatsApp'],
    intro:
      'Tell Pasillo who you want to pay and how much. Review the details and confirm on your phone.',
    watch: 'Watch demo',
    first: 'Your first message',
    guide: 'From chat to your first transfer',
    steps: [
      [
        'Message Pasillo',
        'Open WhatsApp with a draft ready to go. Edit it if you like, then send it.',
      ],
      [
        'Activate your wallet',
        'If you’re new, follow the link in the chat to set up your account on your phone.',
      ],
      [
        'Review and confirm',
        'Return to WhatsApp and enter the recipient and amount. Check the details before you approve the transfer.',
      ],
    ],
    play: 'Play example',
    pause: 'Pause example',
    demo: {
      label: 'Demo',
      send: 'Send demo message',
      question: 'Who’s it for, and how much?',
      request: 'Send Maya $125 for dinner.',
      review: 'Review transfer',
      next: 'Next step',
      confirm: 'Confirm demo transfer',
      slide: 'Slide to confirm',
      ready: 'Payment link ready',
      replay: 'Replay demo',
    },
    magnetic: {
      title: 'Magnetic payments',
      body: 'Bring your phones together to send money. Check that the codes match on both screens, review the amount and approve on your phone.',
      soon: 'Coming soon on',
    },
    trailer: {
      title: 'Watch the Pasillo demo',
      play: 'Play the Pasillo demo',
      fallback: 'Open the video',
    },
    safetyTitle: 'You have the final say',
    safety:
      'Check the amount, currency and recipient before you approve. If something looks wrong, reject the request and return to the chat.',
    questions: {
      start: [
        'What happens when I choose “Start a transfer”?',
        'WhatsApp opens a chat with Pasillo. You decide when to send the message. Opening a chat moves no money.',
      ],
      balance: [
        'I already have a wallet. How do I check my balance?',
        'Open the Pasillo menu in WhatsApp. Tap “Open menu” and choose “Check balance”.',
      ],
      exchange: [
        'How do I exchange currencies?',
        'Choose “Convert currency” from the Pasillo menu. Check the available currencies and review the rate before you confirm.',
      ],
      expiry: [
        'What if my link expires?',
        'Return to the chat to check the status of your transfer. If it’s still pending and the link has expired, ask for a new one.',
      ],
    },
    openMenu: 'Open menu in WhatsApp',
    copy: 'Copy message',
    copied: 'Message copied',
  },
  pt: {
    language: 'Idioma',
    menu: 'Menu',
    wallet: 'Minha carteira',
    how: 'Como funciona',
    security: 'Segurança',
    help: 'Dúvidas frequentes',
    start: 'Iniciar envio',
    headline: ['Envie dinheiro', 'pelo WhatsApp'],
    intro:
      'Diga ao Pasillo quem vai receber e quanto você quer enviar. Confira os dados e confirme pelo celular.',
    watch: 'Ver demo',
    first: 'Sua primeira mensagem',
    guide: 'Da conversa ao primeiro envio',
    steps: [
      [
        'Fale com o Pasillo',
        'Abra o WhatsApp com uma mensagem pronta. Você pode editar o texto antes de enviar.',
      ],
      [
        'Ative sua carteira',
        'Se for sua primeira vez, siga o link na conversa para configurar a conta no celular.',
      ],
      [
        'Confira e confirme',
        'Volte ao WhatsApp e informe o destinatário e o valor. Confira os dados antes de aprovar o envio.',
      ],
    ],
    play: 'Reproduzir exemplo',
    pause: 'Pausar exemplo',
    demo: {
      label: 'Exemplo',
      send: 'Enviar mensagem de exemplo',
      question: 'Para quem e quanto quer enviar?',
      request: 'Envie US$ 125 para Maya pelo jantar.',
      review: 'Confira o envio',
      next: 'Continuar',
      confirm: 'Confirmar envio de exemplo',
      slide: 'Deslize para confirmar',
      ready: 'Link de pagamento pronto',
      replay: 'Repetir exemplo',
    },
    magnetic: {
      title: 'Pagamentos magnéticos',
      body: 'Aproxime os dois celulares para enviar dinheiro. Veja se o código é o mesmo nas duas telas, confira o valor e confirme no seu celular.',
      soon: 'Em breve',
    },
    trailer: {
      title: 'Veja a demo do Pasillo',
      play: 'Reproduzir a demo do Pasillo',
      fallback: 'Abrir o vídeo',
    },
    safetyTitle: 'A decisão é sua',
    safety:
      'Confira o valor, a moeda e o destinatário antes de aprovar. Se algo estiver errado, recuse o pedido e volte à conversa.',
    questions: {
      start: [
        'O que acontece quando toco em “Iniciar envio”?',
        'O WhatsApp abre uma conversa com o Pasillo. Você decide se quer enviar a mensagem. Abrir a conversa não movimenta dinheiro.',
      ],
      balance: [
        'Já tenho uma conta. Como vejo meu saldo?',
        'No WhatsApp, acesse o menu do Pasillo. Toque em “Abrir menu” e escolha “Ver saldo”.',
      ],
      exchange: [
        'Como troco de moeda?',
        'Escolha “Converter moeda” no menu do Pasillo. Confira as moedas disponíveis e a taxa de câmbio antes de confirmar.',
      ],
      expiry: [
        'E se o link expirar?',
        'Volte à conversa e verifique o status da operação. Se ainda estiver pendente e o link tiver expirado, peça um novo.',
      ],
    },
    openMenu: 'Abrir menu no WhatsApp',
    copy: 'Copiar mensagem',
    copied: 'Mensagem copiada',
  },
  ar: {
    language: 'اللغة',
    menu: 'القائمة',
    wallet: 'محفظتي',
    how: 'طريقة الاستخدام',
    security: 'الأمان',
    help: 'الأسئلة الشائعة',
    start: 'بدء التحويل',
    headline: ['أرسل المال', 'عبر واتساب'],
    intro:
      'أخبر Pasillo باسم المستلم والمبلغ الذي تود إرساله. راجع التفاصيل وأكّد الحوالة من هاتفك.',
    watch: 'شاهد العرض',
    first: 'رسالتك الأولى',
    guide: 'من المحادثة إلى أول حوالة',
    steps: [
      ['راسل Pasillo', 'افتح واتساب وستجد رسالة جاهزة. يمكنك تعديلها قبل إرسالها.'],
      [
        'فعّل محفظتك',
        'إذا كنت تستخدم الخدمة لأول مرة، افتح الرابط في المحادثة لإعداد حسابك على الهاتف.',
      ],
      [
        'راجع ثم أكّد',
        'عُد إلى واتساب وأدخل بيانات المستلم والمبلغ. تحقّق من التفاصيل قبل تأكيد الحوالة.',
      ],
    ],
    play: 'تشغيل المثال',
    pause: 'إيقاف المثال مؤقتًا',
    demo: {
      label: 'مثال',
      send: 'إرسال رسالة تجريبية',
      question: 'لمن تريد الإرسال وكم المبلغ؟',
      request: 'أرسل 125 دولارًا إلى مايا للعشاء.',
      review: 'راجع الحوالة',
      next: 'الخطوة التالية',
      confirm: 'تأكيد الحوالة التجريبية',
      slide: 'اسحب للتأكيد',
      ready: 'رابط الدفع جاهز',
      replay: 'أعد العرض',
    },
    magnetic: {
      title: 'المدفوعات المغناطيسية',
      body: 'قرّبا الهاتفين من بعضهما لإرسال المال. تأكّد من تطابق الرمز على الشاشتين، ثم راجع المبلغ ووافق على التحويل من هاتفك.',
      soon: 'قريبًا على',
    },
    trailer: {
      title: 'شاهد عرض Pasillo التوضيحي',
      play: 'تشغيل عرض Pasillo التوضيحي',
      fallback: 'فتح الفيديو',
    },
    safetyTitle: 'القرار لك',
    safety:
      'تحقّق من المبلغ والعملة والمستلم قبل التأكيد. إذا وجدت خطأ، ارفض الطلب وعُد إلى المحادثة.',
    questions: {
      start: [
        'ماذا يحدث عند اختيار «بدء التحويل»؟',
        'يفتح واتساب محادثة مع Pasillo. أنت تقرر متى ترسل الرسالة. لن تُحوّل أي أموال عند فتح المحادثة.',
      ],
      balance: [
        'لدي حساب، كيف أتحقق من رصيدي؟',
        'افتح قائمة Pasillo في واتساب. اضغط على «فتح القائمة» ثم اختر «الاطلاع على الرصيد».',
      ],
      exchange: [
        'كيف أغيّر العملة؟',
        'اختر «تحويل العملات» من قائمة Pasillo. راجع العملات المتاحة وسعر الصرف قبل التأكيد.',
      ],
      expiry: [
        'ماذا لو انتهت صلاحية الرابط؟',
        'عُد إلى المحادثة للتحقق من حالة العملية. إذا كانت لا تزال معلقة وانتهت صلاحية الرابط، اطلب رابطًا جديدًا.',
      ],
    },
    openMenu: 'فتح القائمة في واتساب',
    copy: 'نسخ الرسالة',
    copied: 'تم نسخ الرسالة',
  },
} satisfies Record<SupportedLanguageCode, PageCopy>;

export const whatsappOpenings = {
  en: { send: 'Hi Pasillo, I’d like to send money.', menu: 'Start' },
  es: { send: '¡Hola, Pasillo! Quiero enviar dinero.', menu: '¡Menú!' },
  pt: { send: 'Olá, Pasillo! Quero enviar dinheiro.', menu: 'Ajuda' },
  ar: { send: 'مرحبًا، أريد إرسال المال.', menu: 'القائمة' },
} satisfies Record<SupportedLanguageCode, { send: string; menu: string }>;

export function whatsappNumber(value?: string) {
  const digits = value?.trim().replace(/^\+/, '') ?? '';
  return /^[1-9]\d{6,14}$/.test(digits) ? digits : null;
}

export function startWhatsapp(language: SupportedLanguageCode, destination?: string) {
  const number = whatsappNumber(destination);
  const link = (text: string) => ({
    text,
    href: number ? 'https://wa.me/' + number + '?text=' + encodeURIComponent(text) : '#message',
  });
  const opening = whatsappOpenings[language];
  return { send: link(opening.send), menu: link(opening.menu) };
}

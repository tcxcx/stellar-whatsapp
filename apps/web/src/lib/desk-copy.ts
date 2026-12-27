import type { SupportedLanguageCode } from '@stellar-whatsapp/i18n';

interface DeskCopy {
  readonly title: string;
  readonly steps: string;
  readonly request: string;
  readonly openWallet: string;
  readonly code: string;
  readonly signIn: string;
  readonly privacy: string;
  readonly invalid: string;
  readonly denied: string;
  readonly unavailable: string;
  readonly signOut: string;
  readonly retry: string;
  readonly noHistory: string;
  readonly passkey: string;
  readonly offline: string;
  readonly prompts: readonly string[];
}

export const deskCopy = {
  en: {
    title: 'Sign in with WhatsApp',
    steps:
      'Send the prepared message to Pasillo from the number linked to your wallet. Enter the code you receive here.',
    request: 'Open WhatsApp',
    openWallet: 'Open wallet',
    code: 'Sign-in code',
    signIn: 'Sign in',
    privacy: 'Your code expires in five minutes. Never share it.',
    invalid: 'This code is invalid or has expired. Request a new code in WhatsApp.',
    denied: 'This account needs an owner or administrator role to access the desk.',
    unavailable: 'Sign-in is unavailable. Try again later.',
    signOut: 'Sign out',
    retry: 'Try again',
    noHistory: 'No activity yet.',
    passkey: 'Review with passkey',
    offline: 'Live updates paused. Refresh to check for changes.',
    prompts: [
      'What are my available balances?',
      'How much did I spend and save this week?',
      'Which requests need my approval?',
      'Show my recent merchant sales.',
      'What do I need for a MoneyGram cash pickup?',
    ],
  },
  es: {
    title: 'Ingresa con WhatsApp',
    steps:
      'Envía el mensaje a Pasillo desde el número vinculado a tu billetera. Ingresa aquí el código que recibas.',
    request: 'Abrir WhatsApp',
    openWallet: 'Abrir billetera',
    code: 'Código de acceso',
    signIn: 'Ingresar',
    privacy: 'Tu código vence en cinco minutos. No lo compartas.',
    invalid: 'El código es incorrecto o ya venció. Solicita otro en WhatsApp.',
    denied: 'Solo el propietario o un administrador puede acceder a este espacio.',
    unavailable: 'No se puede iniciar sesión en este momento. Inténtalo más tarde.',
    signOut: 'Cerrar sesión',
    retry: 'Volver a intentar',
    noHistory: 'Aún no hay actividad.',
    passkey: 'Revisar con llave de acceso',
    offline: 'Las actualizaciones en vivo están en pausa. Actualiza para ver los cambios.',
    prompts: [
      '¿Cuáles son mis saldos disponibles?',
      '¿Cuánto gasté y ahorré esta semana?',
      '¿Qué solicitudes esperan mi aprobación?',
      'Muéstrame las últimas ventas de mi negocio.',
      '¿Qué necesito para retirar efectivo con MoneyGram?',
    ],
  },
  pt: {
    title: 'Entre com o WhatsApp',
    steps:
      'Envie a mensagem para a Pasillo pelo número vinculado à sua carteira. Digite aqui o código que receber.',
    request: 'Abrir WhatsApp',
    openWallet: 'Abrir carteira',
    code: 'Código de acesso',
    signIn: 'Entrar',
    privacy: 'Seu código expira em cinco minutos. Nunca compartilhe.',
    invalid: 'O código é inválido ou expirou. Solicite outro no WhatsApp.',
    denied: 'Apenas o proprietário ou um administrador pode acessar esta área.',
    unavailable: 'Não foi possível entrar. Tente novamente mais tarde.',
    signOut: 'Sair',
    retry: 'Tentar novamente',
    noHistory: 'Nenhuma atividade ainda.',
    passkey: 'Revisar com a chave de acesso',
    offline: 'As atualizações ao vivo estão pausadas. Atualize para ver as alterações.',
    prompts: [
      'Quais são os meus saldos disponíveis?',
      'Quanto gastei e economizei esta semana?',
      'Quais solicitações aguardam minha aprovação?',
      'Mostre as últimas vendas do meu negócio.',
      'O que preciso para sacar dinheiro com a MoneyGram?',
    ],
  },
  ar: {
    title: 'تسجيل الدخول عبر WhatsApp',
    steps: 'أرسل الرسالة الجاهزة إلى Pasillo من الرقم المرتبط بمحفظتك. أدخل الرمز الذي تتلقاه هنا.',
    request: 'فتح WhatsApp',
    openWallet: 'فتح المحفظة',
    code: 'رمز الدخول',
    signIn: 'تسجيل الدخول',
    privacy: 'تنتهي صلاحية الرمز خلال خمس دقائق. لا تشاركه مع أحد.',
    invalid: 'الرمز غير صالح أو انتهت صلاحيته. اطلب رمزاً جديداً في WhatsApp.',
    denied: 'يمكن للمالك أو المسؤول فقط الوصول إلى مركز العمليات.',
    unavailable: 'تسجيل الدخول غير متاح حالياً. حاول مجدداً لاحقاً.',
    signOut: 'تسجيل الخروج',
    retry: 'إعادة المحاولة',
    noHistory: 'لا يوجد نشاط حتى الآن.',
    passkey: 'مراجعة باستخدام مفتاح المرور',
    offline: 'التحديثات المباشرة متوقفة. حدّث الصفحة لمعرفة التغييرات.',
    prompts: [
      'ما أرصدتي المتاحة؟',
      'كم أنفقت وادخرت هذا الأسبوع؟',
      'ما الطلبات التي تنتظر موافقتي؟',
      'اعرض آخر مبيعات متجري.',
      'ما المطلوب لاستلام النقد من MoneyGram؟',
    ],
  },
} satisfies Record<SupportedLanguageCode, DeskCopy>;

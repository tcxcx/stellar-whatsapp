export type SupportLanguageCode = 'en' | 'es' | 'pt' | 'ar';

export const PRIVACY_CONTACT_EMAIL = 'tomas@bufi.tech';
export const LIVE_PRIVACY_URL = 'https://pasillo.link/privacy';

export interface SupportFaqItem {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
}

const FAQ_BY_LANGUAGE: Readonly<Record<SupportLanguageCode, readonly SupportFaqItem[]>> = {
  en: [
    {
      id: 'sign-in',
      question: 'How do I sign in to Pasillo?',
      answer:
        'Pasillo uses a short-lived sign-in code sent to your WhatsApp chat, while private passkey material stays on your device. Note: web and mobile wallet sign-in requires the upcoming wallet backend release and is currently unavailable on the live host.',
    },
    {
      id: 'passkeys',
      question: 'How do passkeys and approvals work?',
      answer:
        'Every transfer, currency exchange, or limit update requires confirmation with your device passkey (Face ID, Touch ID, or device lock). Trusted-contact recovery is not available, so keep your passkey synced across your devices.',
    },
    {
      id: 'nearby-and-splits',
      question: 'How do nearby payments and bill splitting work?',
      answer:
        'On mobile, Bluetooth discovers a nearby Pasillo phone and checks a matching confirmation number before opening passkey approval; being nearby never moves money by itself. For bill splitting, the app reads receipts on your device first and only sends a resized photo when totals do not balance, or you can enter the total manually. Note: these mobile flows are not live yet until the updated wallet backend deploys.',
    },
    {
      id: 'limits-and-logout',
      question: 'How do spending limits and signing out work?',
      answer:
        'Sending "Pasillo logout" in WhatsApp ends active sessions without deleting your account. In-app spending-limit controls and wallet sign-out screens become active once the updated wallet backend is deployed.',
    },
    {
      id: 'delete-account',
      question: 'How do I delete my account and data?',
      answer:
        'Off-chain account deletion is currently handled manually by an operator after you email tomas@bufi.tech (monitored for privacy requests only) and confirm ownership from your Pasillo WhatsApp number. Before deletion, balances must be moved out below one cent, no transfers or links may be in flight, and no other person may share the workspace. Minimal de-identified accounting fields and public network records stay, and third-party verification or analytics records require separate handling. Note: self-service in-app account deletion under Security is not yet live until the updated wallet backend deploys.',
    },
    {
      id: 'tickets',
      question: 'How do support messages work?',
      answer:
        'Live web and in-app support chat is currently unavailable until the Pasillo support inbox is connected. Once connected, plain-text messages (up to 2,000 characters) go to the Pasillo support inbox and a team member reviews and replies in the same thread when needed. Do not share passcodes, verification codes, or sensitive documents in chat.',
    },
    {
      id: 'privacy-contact',
      question: 'How do I send a privacy or data-deletion request?',
      answer:
        'For privacy or off-chain data-deletion requests only, email tomas@bufi.tech and include the WhatsApp phone number linked to your Pasillo account. That inbox is monitored for privacy requests, not general support.',
    },
    {
      id: 'privacy',
      question: 'Where can I read the Privacy Policy?',
      answer: 'Pasillo publishes its live Privacy Policy at https://pasillo.link/privacy.',
    },
  ],
  es: [
    {
      id: 'sign-in',
      question: '¿Cómo inicio sesión en Pasillo?',
      answer:
        'Pasillo usa un código temporal enviado a tu chat de WhatsApp, mientras tu llave de acceso privada permanece siempre en tu dispositivo. Nota: el inicio de sesión web y móvil requiere la próxima actualización del servidor y no está disponible todavía en el entorno activo.',
    },
    {
      id: 'passkeys',
      question: '¿Cómo funcionan las llaves de acceso y aprobaciones?',
      answer:
        'Cada envío, cambio de moneda o ajuste de límites requiere confirmar con la llave de acceso de tu dispositivo (Face ID, Touch ID o bloqueo del equipo). La recuperación con contacto de confianza no está disponible, así que mantén tu llave sincronizada entre tus dispositivos.',
    },
    {
      id: 'nearby-and-splits',
      question: '¿Cómo funcionan los pagos cercanos y dividir cuentas?',
      answer:
        'En el móvil, Bluetooth detecta otro teléfono Pasillo cercano y verifica un número de confirmación antes de abrir la aprobación con llave de acceso; estar cerca nunca mueve dinero por sí solo. Al dividir cuentas, la app lee el recibo primero en tu dispositivo y solo sube una foto reducida si los totales no cuadran, o puedes ingresar el monto manualmente. Nota: estas funciones móviles todavía no están activas hasta que se despliegue la actualización del servidor.',
    },
    {
      id: 'limits-and-logout',
      question: '¿Cómo funcionan los límites de gasto y cerrar sesión?',
      answer:
        'Enviar "Pasillo logout" en WhatsApp cierra las sesiones activas sin eliminar tu cuenta. Los controles de límites de gasto y cierre de sesión dentro de la billetera se activarán cuando se despliegue la actualización del servidor.',
    },
    {
      id: 'delete-account',
      question: '¿Cómo elimino mi cuenta y mis datos?',
      answer:
        'La eliminación de datos fuera de la red se procesa actualmente de forma manual tras escribir a tomas@bufi.tech (correo monitoreado solo para solicitudes de privacidad) y confirmar titularidad desde tu número de WhatsApp de Pasillo. Antes de eliminar, el saldo debe estar por debajo de un centavo, no puede haber envíos ni enlaces en curso y el espacio no puede ser compartido. Se conservan datos contables mínimos sin tu identidad y registros públicos de red; las verificaciones de identidad y analíticas requieren gestión aparte. Nota: la eliminación directa desde Seguridad en la app aún no está activa hasta que se despliegue la actualización del servidor.',
    },
    {
      id: 'tickets',
      question: '¿Cómo funcionan los mensajes de soporte?',
      answer:
        'El chat de soporte web y en la app no está disponible todavía hasta conectar la bandeja de soporte de Pasillo. Una vez conectado, los mensajes de texto (hasta 2,000 caracteres) llegan a la bandeja de soporte de Pasillo y un integrante del equipo revisa y responde en el mismo hilo cuando hace falta. No compartas códigos de verificación ni claves en el chat.',
    },
    {
      id: 'privacy-contact',
      question: '¿Cómo envío una solicitud de privacidad o eliminación de datos?',
      answer:
        'Solo para solicitudes de privacidad o eliminación de datos fuera de la red, escribe a tomas@bufi.tech indicando el número de WhatsApp asociado a tu cuenta de Pasillo. Ese correo atiende solicitudes de privacidad, no soporte general.',
    },
    {
      id: 'privacy',
      question: '¿Dónde puedo leer la Política de Privacidad?',
      answer:
        'La Política de Privacidad vigente de Pasillo está publicada en https://pasillo.link/privacy.',
    },
  ],
  pt: [
    {
      id: 'sign-in',
      question: 'Como entro no Pasillo?',
      answer:
        'O Pasillo usa um código temporário enviado ao seu chat do WhatsApp, enquanto a chave de acesso privada permanece no seu dispositivo. Aviso: o login na carteira web e móvel depende da próxima atualização do servidor e ainda não está disponível no ambiente ativo.',
    },
    {
      id: 'passkeys',
      question: 'Como funcionam as chaves de acesso e aprovações?',
      answer:
        'Cada transferência, câmbio ou alteração de limites exige confirmação com a chave de acesso do dispositivo (Face ID, Touch ID ou bloqueio do aparelho). A recuperação por contato de confiança não está disponível, portanto mantenha sua chave sincronizada nos seus dispositivos.',
    },
    {
      id: 'nearby-and-splits',
      question: 'Como funcionam pagamentos por proximidade e divisão de contas?',
      answer:
        'No celular, o Bluetooth encontra outro aparelho Pasillo próximo e confere um número de confirmação antes de abrir a aprovação com chave de acesso; estar por perto nunca movimenta dinheiro sozinho. Na divisão de contas, o app lê o recibo primeiro no aparelho e só envia uma foto reduzida se os totais não fecharem, ou você pode digitar o valor manualmente. Aviso: esses recursos móveis ainda não estão ativos até o novo servidor entrar no ar.',
    },
    {
      id: 'limits-and-logout',
      question: 'Como funcionam limites de gastos e sair da conta?',
      answer:
        'Enviar "Pasillo logout" no WhatsApp encerra as sessões ativas sem excluir sua conta. Os controles de limites de gastos e saída dentro da carteira ficarão ativos quando a atualização do servidor for publicada.',
    },
    {
      id: 'delete-account',
      question: 'Como excluo minha conta e meus dados?',
      answer:
        'A exclusão de dados fora da rede é processada manualmente hoje após enviar um e-mail para tomas@bufi.tech (monitorado apenas para solicitações de privacidade) e confirmar a titularidade pelo seu número de WhatsApp do Pasillo. Antes da exclusão, o saldo deve ficar abaixo de um centavo, não pode haver transferências ou links em andamento e o espaço não pode ser compartilhado. Registros contábeis mínimos sem sua identidade e registros públicos de rede permanecem; verificações de identidade e dados de análise exigem solicitação separada. Aviso: a exclusão própria em Segurança dentro do app ainda não está ativa até a publicação da atualização do servidor.',
    },
    {
      id: 'tickets',
      question: 'Como funcionam as mensagens de suporte?',
      answer:
        'O chat de suporte na web e no app ainda não está disponível até que a caixa de suporte do Pasillo seja conectada. Quando estiver conectado, mensagens de texto (até 2.000 caracteres) chegam à caixa de suporte do Pasillo e um membro da equipe analisa e responde na mesma conversa quando necessário. Não envie códigos de verificação ou senhas no chat.',
    },
    {
      id: 'privacy-contact',
      question: 'Como envio uma solicitação de privacidade ou exclusão de dados?',
      answer:
        'Apenas para solicitações de privacidade ou exclusão de dados fora da rede, envie um e-mail para tomas@bufi.tech informando o número de WhatsApp vinculado à sua conta do Pasillo. Esse endereço é monitorado somente para privacidade, não para suporte geral.',
    },
    {
      id: 'privacy',
      question: 'Onde leio a Política de Privacidade?',
      answer:
        'A Política de Privacidade vigente do Pasillo está publicada em https://pasillo.link/privacy.',
    },
  ],
  ar: [
    {
      id: 'sign-in',
      question: 'كيف أسجل الدخول إلى Pasillo؟',
      answer:
        'يستخدم Pasillo رمز تسجيل دخول مؤقتًا يُرسل إلى محادثتك على واتساب، بينما تبقى بيانات مفتاح المرور الخاصة على جهازك فقط. ملاحظة: يتطلب تسجيل الدخول في محفظة الويب والهاتف إطلاق التحديث القادم للخادم وهو غير متاح حاليًا على الخدمة النشطة.',
    },
    {
      id: 'passkeys',
      question: 'كيف تعمل مفاتيح المرور والموافقات؟',
      answer:
        'يتطلب كل تحويل أو تبديل عملة أو تعديل للحدود تأكيدًا عبر مفتاح المرور على جهازك (Face ID أو Touch ID أو قفل الجهاز). لا يتوفر الاسترداد عبر جهة اتصال موثوقة، لذا احرص على مزامنة مفتاح المرور بين أجهزتك.',
    },
    {
      id: 'nearby-and-splits',
      question: 'كيف يعمل الدفع القريب وتقسيم الفواتير؟',
      answer:
        'على الهاتف، يكتشف البلوتوث هاتف Pasillo قريبًا ويتحقق من رقم تأكيد متطابق قبل فتح موافقة مفتاح المرور، ولا يؤدي القرب وحده إلى نقل أي أموال. وعند تقسيم الفاتورة، يقرأ التطبيق الإيصال على جهازك أولًا ولا يرفع صورة مصغّرة إلا عند عدم تطابق المجاميع، أو يمكنك إدخال المبلغ يدويًا. ملاحظة: هذه الميزات غير نشطة بعد حتى نشر تحديث الخادم.',
    },
    {
      id: 'limits-and-logout',
      question: 'كيف تعمل حدود الإنفاق وتسجيل الخروج؟',
      answer:
        'إرسال "Pasillo logout" على واتساب ينهي الجلسات النشطة دون حذف حسابك. وتصبح إعدادات حدود الإنفاق وتسجيل الخروج داخل المحفظة متاحة عند نشر تحديث الخادم.',
    },
    {
      id: 'delete-account',
      question: 'كيف أحذف حسابي وبياناتي؟',
      answer:
        'تُعالج طلبات حذف البيانات خارج الشبكة يدويًا حاليًا بعد مراسلة tomas@bufi.tech (مخصص لطلبات الخصوصية فقط) وتأكيد الملكية من رقم واتساب المرتبط بحسابك في Pasillo. قبل الحذف، يجب سحب الرصيد لأقل من سنت واحد، وألا توجد تحويلات أو روابط قيد التنفيذ، وألا تكون مساحة العمل مشتركة. تبقى سجلات محاسبية أساسية دون هويتك وسجلات الشبكة العامة، وتتطلب سجلات التحقق من الهوية والتحليلات معالجة منفصلة. ملاحظة: حذف الحساب الذاتي من قسم الأمان داخل التطبيق غير نشط بعد حتى نشر تحديث الخادم.',
    },
    {
      id: 'tickets',
      question: 'كيف تعمل رسائل الدعم؟',
      answer:
        'محادثة الدعم عبر الويب وداخل التطبيق غير متاحة حاليًا حتى يتم ربط صندوق دعم Pasillo. وعند الربط، تصل الرسائل النصية (حتى 2000 حرف) إلى صندوق دعم Pasillo ويراجعها أحد أعضاء الفريق ويرد في المحادثة نفسها عند الحاجة. لا تشارك رموز التحقق أو كلمات المرور في المحادثة.',
    },
    {
      id: 'privacy-contact',
      question: 'كيف أرسل طلب خصوصية أو حذف بيانات؟',
      answer:
        'لطلبات الخصوصية أو حذف البيانات خارج الشبكة فقط، أرسل بريدًا إلى tomas@bufi.tech مع رقم واتساب المرتبط بحسابك في Pasillo. هذا البريد مخصص لطلبات الخصوصية فقط وليس للدعم العام.',
    },
    {
      id: 'privacy',
      question: 'أين يمكنني قراءة سياسة الخصوصية؟',
      answer: 'تُنشر سياسة الخصوصية الحالية الخاصة بـ Pasillo على https://pasillo.link/privacy.',
    },
  ],
};

export function pasilloFaq(language: SupportLanguageCode): readonly SupportFaqItem[] {
  return FAQ_BY_LANGUAGE[language];
}

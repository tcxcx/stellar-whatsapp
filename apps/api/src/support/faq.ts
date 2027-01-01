import type { SupportedLanguageCode } from '@stellar-whatsapp/i18n';

export const SUPPORT_CONTACT_EMAIL = 'tomas@bufi.tech';
export const LIVE_PRIVACY_URL = 'https://pasillo.link/privacy';

export interface SupportFaqItem {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
}

const FAQ_BY_LANGUAGE: Readonly<Record<SupportedLanguageCode, readonly SupportFaqItem[]>> = {
  en: [
    {
      id: 'sign-in',
      question: 'How do I sign in to Pasillo?',
      answer:
        'Enter your WhatsApp phone number and confirm the short-lived code sent to your WhatsApp chat. Private passkey material stays on your device.',
    },
    {
      id: 'passkeys',
      question: 'How do passkeys and approvals work?',
      answer:
        'Every transfer, currency exchange, limit update, or account deletion requires your device passkey (Face ID, Touch ID, or device lock). Trusted-contact recovery is not currently available, so keep your passkey synced across your devices.',
    },
    {
      id: 'nearby-and-splits',
      question: 'How do nearby payments and bill splitting work?',
      answer:
        'On mobile, Bluetooth discovers a nearby Pasillo phone and checks a matching confirmation number before opening passkey approval. Being nearby never moves money by itself. For bill splitting, the app reads receipts on your device first and only sends a resized photo when totals do not balance; you can always enter the total manually.',
    },
    {
      id: 'limits-and-logout',
      question: 'How do spending limits and signing out work?',
      answer:
        'Adjust per-transaction and daily spending limits under More › Security › Spending limits. Signing out in the app ends the session on that device. Sign out everywhere, or sending "Pasillo logout" in WhatsApp, ends all active sessions without deleting your account.',
    },
    {
      id: 'delete-account',
      question: 'How do I delete my account and data?',
      answer:
        'Move or spend any remaining balance and wait for pending payments, links, sales, or cash orders to finish. Then open More › Security › Delete account and confirm with your passkey. Your profile, saved contacts, sessions, and assistant memory are removed right away. Minimal de-identified accounting records for completed movements and public network records stay, and identity verification or analytics records require separate handling.',
    },
    {
      id: 'tickets',
      question: 'How do support messages work?',
      answer:
        'When support chat is connected, messages you send go to the Pasillo support inbox and a team member reviews and replies in the same thread when needed. Messages are plain text up to 2,000 characters. Do not share passcodes, verification codes, or sensitive documents in chat.',
    },
    {
      id: 'contact',
      question: 'How can I reach Pasillo support by email?',
      answer:
        'If support chat is unavailable or you need help with privacy or account data, email tomas@bufi.tech with the WhatsApp phone number linked to your account and a brief description of the issue.',
    },
    {
      id: 'privacy',
      question: 'Where can I read the Privacy Policy?',
      answer:
        'Pasillo publishes its Privacy Policy at https://pasillo.link/privacy and under More › Security › Privacy inside the wallet.',
    },
  ],
  es: [
    {
      id: 'sign-in',
      question: '¿Cómo inicio sesión en Pasillo?',
      answer:
        'Ingresa tu número de WhatsApp y confirma el código temporal que llega a tu chat de WhatsApp. Tu llave de acceso privada permanece siempre en tu dispositivo.',
    },
    {
      id: 'passkeys',
      question: '¿Cómo funcionan las llaves de acceso y aprobaciones?',
      answer:
        'Cada envío, cambio de moneda, ajuste de límites o eliminación de cuenta requiere confirmar con la llave de acceso de tu dispositivo (Face ID, Touch ID o bloqueo del equipo). La recuperación con contacto de confianza no está disponible por ahora, así que mantén tu llave sincronizada entre tus dispositivos.',
    },
    {
      id: 'nearby-and-splits',
      question: '¿Cómo funcionan los pagos cercanos y dividir cuentas?',
      answer:
        'En el móvil, Bluetooth detecta otro teléfono Pasillo cercano y verifica un número de confirmación antes de abrir la aprobación con llave de acceso. Estar cerca nunca mueve dinero por sí solo. Al dividir cuentas, la app lee el recibo primero en tu dispositivo y solo sube una foto reducida si los totales no cuadran; siempre puedes ingresar el monto manualmente.',
    },
    {
      id: 'limits-and-logout',
      question: '¿Cómo funcionan los límites de gasto y cerrar sesión?',
      answer:
        'Configura límites por operación y por día en Más › Seguridad › Límites de gasto. Cerrar sesión en la app cierra solo ese dispositivo. Cerrar sesión en todos lados, o enviar "Pasillo logout" en WhatsApp, cierra todas las sesiones activas sin eliminar tu cuenta.',
    },
    {
      id: 'delete-account',
      question: '¿Cómo elimino mi cuenta y mis datos?',
      answer:
        'Mueve o usa tu saldo restante y espera a que terminen pagos, enlaces, cobros u operaciones en curso. Luego abre Más › Seguridad › Eliminar cuenta y confirma con tu llave de acceso. Tu perfil, contactos guardados, sesiones y memoria del asistente se eliminan al instante. Se conservan datos contables mínimos sin tu identidad de movimientos completados y registros públicos de red; las verificaciones de identidad y analíticas requieren gestión aparte.',
    },
    {
      id: 'tickets',
      question: '¿Cómo funcionan los mensajes de soporte?',
      answer:
        'Cuando el chat de soporte está conectado, tus mensajes llegan a la bandeja de soporte de Pasillo y un integrante del equipo revisa y responde en el mismo hilo cuando hace falta. Los mensajes son solo texto de hasta 2,000 caracteres. No compartas códigos de verificación ni claves en el chat.',
    },
    {
      id: 'contact',
      question: '¿Cómo contacto a soporte por correo?',
      answer:
        'Si el chat no está disponible o necesitas ayuda con privacidad o datos de cuenta, escribe a tomas@bufi.tech indicando el número de WhatsApp asociado a tu cuenta y un resumen breve del problema.',
    },
    {
      id: 'privacy',
      question: '¿Dónde puedo leer la Política de Privacidad?',
      answer:
        'La Política de Privacidad de Pasillo está publicada en https://pasillo.link/privacy y en Más › Seguridad › Privacidad dentro de la billetera.',
    },
  ],
  pt: [
    {
      id: 'sign-in',
      question: 'Como entro no Pasillo?',
      answer:
        'Informe seu número de WhatsApp e confirme o código temporário enviado ao seu chat do WhatsApp. A chave de acesso privada permanece no seu dispositivo.',
    },
    {
      id: 'passkeys',
      question: 'Como funcionam as chaves de acesso e aprovações?',
      answer:
        'Cada transferência, câmbio, alteração de limites ou exclusão de conta exige confirmação com a chave de acesso do dispositivo (Face ID, Touch ID ou bloqueio do aparelho). A recuperação por contato de confiança não está disponível no momento, portanto mantenha sua chave sincronizada nos seus dispositivos.',
    },
    {
      id: 'nearby-and-splits',
      question: 'Como funcionam pagamentos por proximidade e divisão de contas?',
      answer:
        'No celular, o Bluetooth encontra outro aparelho Pasillo próximo e confere um número de confirmação antes de abrir a aprovação com chave de acesso. Estar por perto nunca movimenta dinheiro sozinho. Na divisão de contas, o app lê o recibo primeiro no aparelho e só envia uma foto reduzida se os totais não fecharem; você sempre pode digitar o valor manualmente.',
    },
    {
      id: 'limits-and-logout',
      question: 'Como funcionam limites de gastos e sair da conta?',
      answer:
        'Ajuste limites por transação e diários em Mais › Segurança › Limites. Sair no app encerra a sessão naquele aparelho. Encerrar todas as sessões, ou enviar "Pasillo logout" no WhatsApp, encerra todas as sessões ativas sem excluir sua conta.',
    },
    {
      id: 'delete-account',
      question: 'Como excluo minha conta e meus dados?',
      answer:
        'Transfira ou use o saldo restante e aguarde pagamentos, links, cobranças ou operações pendentes concluírem. Depois abra Mais › Segurança › Excluir conta e confirme com sua chave de acesso. Seu perfil, contatos salvos, sessões e memória do assistente são removidos imediatamente. Registros contábeis mínimos sem sua identidade para movimentações concluídas e registros públicos de rede permanecem; verificações de identidade e dados de análise exigem solicitação separada.',
    },
    {
      id: 'tickets',
      question: 'Como funcionam as mensagens de suporte?',
      answer:
        'Quando o chat de suporte está conectado, suas mensagens chegam à caixa de entrada do suporte Pasillo e um membro da equipe analisa e responde na mesma conversa quando necessário. As mensagens são apenas texto com até 2.000 caracteres. Não envie códigos de verificação ou senhas no chat.',
    },
    {
      id: 'contact',
      question: 'Como falo com o suporte por e-mail?',
      answer:
        'Se o chat não estiver disponível ou se você precisar de ajuda com privacidade ou dados da conta, envie um e-mail para tomas@bufi.tech com o número de WhatsApp vinculado à sua conta e um breve resumo do pedido.',
    },
    {
      id: 'privacy',
      question: 'Onde leio a Política de Privacidade?',
      answer:
        'A Política de Privacidade do Pasillo fica em https://pasillo.link/privacy e em Mais › Segurança › Privacidade dentro da carteira.',
    },
  ],
  ar: [
    {
      id: 'sign-in',
      question: 'كيف أسجل الدخول إلى Pasillo؟',
      answer:
        'أدخل رقم واتساب الخاص بك وأكّد الرمز المؤقت المرسل إلى محادثتك على واتساب. تبقى بيانات مفتاح المرور الخاصة على جهازك فقط.',
    },
    {
      id: 'passkeys',
      question: 'كيف تعمل مفاتيح المرور والموافقات؟',
      answer:
        'يتطلب كل تحويل أو تبديل عملة أو تعديل للحدود أو حذف للحساب تأكيدًا عبر مفتاح المرور على جهازك (Face ID أو Touch ID أو قفل الجهاز). لا يتوفر الاسترداد عبر جهة اتصال موثوقة حاليًا، لذا احرص على مزامنة مفتاح المرور بين أجهزتك.',
    },
    {
      id: 'nearby-and-splits',
      question: 'كيف يعمل الدفع القريب وتقسيم الفواتير؟',
      answer:
        'على الهاتف، يكتشف البلوتوث هاتف Pasillo قريبًا ويتحقق من رقم تأكيد متطابق قبل فتح موافقة مفتاح المرور. القرب وحده لا ينقل أي أموال. وعند تقسيم الفاتورة، يقرأ التطبيق الإيصال على جهازك أولًا ولا يرفع صورة مصغّرة إلا عند عدم تطابق المجاميع، ويمكنك دائمًا إدخال المبلغ يدويًا.',
    },
    {
      id: 'limits-and-logout',
      question: 'كيف تعمل حدود الإنفاق وتسجيل الخروج؟',
      answer:
        'يمكنك تعديل حدود العملية الواحدة والحد اليومي من المزيد ثم الأمان ثم حدود الإنفاق. تسجيل الخروج في التطبيق ينهي الجلسة على هذا الجهاز فقط، بينما تسجيل الخروج من كل الأجهزة أو إرسال "Pasillo logout" على واتساب ينهي جميع الجلسات النشطة دون حذف حسابك.',
    },
    {
      id: 'delete-account',
      question: 'كيف أحذف حسابي وبياناتي؟',
      answer:
        'انقل رصيدك المتبقي أو استخدمه وانتظر اكتمال المدفوعات أو الروابط أو المبيعات أو عمليات النقد المعلقة. بعد ذلك افتح المزيد ثم الأمان ثم حذف الحساب وأكّد بمفتاح المرور. تُحذف بيانات ملفك وجهات اتصالك المحفوظة وجلساتك وذاكرة المساعد فورًا، بينما تبقى سجلات محاسبية أساسية دون هويتك وسجلات الشبكة العامة، وتتطلب سجلات التحقق من الهوية والتحليلات معالجة منفصلة.',
    },
    {
      id: 'tickets',
      question: 'كيف تعمل رسائل الدعم؟',
      answer:
        'عندما تكون محادثة الدعم متصلة، تصل رسائلك إلى صندوق دعم Pasillo ويراجعها أحد أعضاء الفريق ويرد في المحادثة نفسها عند الحاجة. الرسائل نصية فقط حتى 2000 حرف. لا تشارك رموز التحقق أو كلمات المرور في المحادثة.',
    },
    {
      id: 'contact',
      question: 'كيف أتواصل مع الدعم عبر البريد الإلكتروني؟',
      answer:
        'إذا لم تكن محادثة الدعم متاحة أو احتجت مساعدة بخصوص الخصوصية أو بيانات الحساب، أرسل بريدًا إلى tomas@bufi.tech مع رقم واتساب المرتبط بحسابك وملخص قصير للمشكلة.',
    },
    {
      id: 'privacy',
      question: 'أين يمكنني قراءة سياسة الخصوصية؟',
      answer:
        'تُنشر سياسة الخصوصية الخاصة بـ Pasillo على https://pasillo.link/privacy ومن داخل المحفظة عبر المزيد ثم الأمان ثم الخصوصية.',
    },
  ],
};

export function pasilloFaq(language: SupportedLanguageCode): readonly SupportFaqItem[] {
  return FAQ_BY_LANGUAGE[language];
}

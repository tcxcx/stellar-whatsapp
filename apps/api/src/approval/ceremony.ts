import type { SupportedLanguageCode } from '@stellar-whatsapp/i18n';

export const ceremonyCopy = (language: SupportedLanguageCode) => {
  const local = (en: string, es: string, pt: string, ar: string) => ({ en, es, pt, ar })[language];
  const checking = local(
    'We’re checking this operation. Don’t repeat it until you see the result.',
    'Estamos revisando esta operación. No la repitas hasta ver el resultado.',
    'Estamos verificando esta operação. Não a repita até ver o resultado.',
    'نتحقق من هذه العملية الآن. لا تكررها حتى تظهر النتيجة.'
  );
  const done = local(
    'You already approved this. There’s no need to repeat it.',
    'Ya confirmaste esta operación. No hace falta repetirla.',
    'Você já confirmou esta operação. Não é preciso repetir.',
    'لقد أكّدت هذه العملية بالفعل. لا داعي لتكرارها.'
  );
  return {
    openWallet: local('Open wallet', 'Abrir billetera', 'Abrir carteira', 'فتح المحفظة'),
    details: local(
      'Transaction details',
      'Detalles de la operación',
      'Detalhes da operação',
      'تفاصيل العملية'
    ),
    signals: {
      pending: local(
        'Waiting for confirmation…',
        'Esperando confirmación…',
        'Aguardando confirmação…',
        'بانتظار التأكيد…'
      ),
      unknown: checking,
      unconfirmed: checking,
      submitted: checking,
      approved: done,
      completed: done,
      retry: local(
        'Nothing was sent. You can approve again.',
        'No se envió nada. Puedes confirmar otra vez.',
        'Nada foi enviado. Você pode confirmar outra vez.',
        'لم يُرسل شيء. يمكنك التأكيد مرة أخرى.'
      ),
      refused: local(
        'Nothing was sent. If your balance covers it, you can approve again.',
        'No se envió nada. Si tu saldo alcanza, puedes confirmar otra vez.',
        'Nada foi enviado. Se o seu saldo for suficiente, você pode confirmar outra vez.',
        'لم يُرسل شيء. إذا كان رصيدك كافيًا، يمكنك التأكيد مرة أخرى.'
      ),
      paused: local(
        'Live updates paused. Check the latest status.',
        'Se pausaron las actualizaciones. Consulta el estado actual.',
        'Atualizações pausadas. Consulte o status atual.',
        'توقفت التحديثات المباشرة. تحقّق من الحالة الحالية.'
      ),
      failed: local(
        'Nothing was sent, and this link no longer works. Ask for a new one in WhatsApp.',
        'No se envió nada y este enlace ya no sirve. Pide uno nuevo en WhatsApp.',
        'Nada foi enviado e este link não funciona mais. Peça um novo no WhatsApp.',
        'لم يُرسل شيء ولم يعد هذا الرابط صالحًا. اطلب رابطًا جديدًا في WhatsApp.'
      ),
      rejected: local(
        'Authorization declined.',
        'Autorización rechazada.',
        'Autorização recusada.',
        'رُفض التفويض.'
      ),
      reauthorization_required: local(
        'Review the latest terms and authorize again. The previous approval can no longer be used.',
        'Revisa las condiciones actuales y vuelve a autorizar. La autorización anterior ya no es válida.',
        'Revise as condições atuais e autorize de novo. A autorização anterior não vale mais.',
        'راجع الشروط الحالية وأعد التفويض. لم يعد التفويض السابق صالحًا.'
      ),
      reversed: local(
        'This operation was reversed. Check your latest wallet activity.',
        'Esta operación se revirtió. Consulta los movimientos recientes en tu billetera.',
        'Esta operação foi revertida. Veja a atividade recente na carteira.',
        'تم عكس هذه العملية. راجع آخر حركات المحفظة.'
      ),
      expired: local(
        'This authorization expired. Open your wallet for the latest status.',
        'Esta autorización venció. Consulta el estado en tu billetera.',
        'Esta autorização expirou. Consulte o status na carteira.',
        'انتهت صلاحية هذا التفويض. راجع الحالة في محفظتك.'
      ),
      exchange_refused: local(
        'Nothing was exchanged and your money has not moved. The rate or your balance may have changed. Request a new rate.',
        'No se hizo el cambio y tu dinero no se movió. Pudo variar el tipo de cambio o tu saldo. Solicita otra cotización.',
        'A conversão não foi feita e seu dinheiro não se moveu. A cotação ou o seu saldo pode ter mudado. Solicite outra cotação.',
        'لم يتم الصرف ولم يتحرك مالك. ربما تغيّر السعر أو رصيدك. اطلب سعرًا جديدًا.'
      ),
    },
    checkStatus: local('Check status', 'Consultar estado', 'Consultar status', 'تحقّق من الحالة'),
    verify: local(
      'Verifying your passkey…',
      'Verificando identidad con passkey...',
      'Verificando sua chave de acesso…',
      'جارٍ التحقق من مفتاح المرور…'
    ),
    send: local(
      'Sending payment…',
      'Enviando en red segura...',
      'Enviando pagamento…',
      'جارٍ إرسال الدفعة…'
    ),
    done: local(
      'Transfer complete',
      '¡Listo! Tu envío se completó',
      'Transferência concluída',
      'اكتمل التحويل'
    ),
    process: local(
      'Submitting authorization…',
      'Enviando autorización…',
      'Enviando autorização…',
      'جارٍ إرسال التفويض…'
    ),
    processingFx: local(
      'Processing conversion…',
      'Procesando el cambio…',
      'Processando o câmbio…',
      'جارٍ تحويل العملة…'
    ),
    undelivered: local(
      'We couldn’t confirm delivery of your receipt on WhatsApp. Open your wallet to review the transaction.',
      'No pudimos confirmar la entrega de tu comprobante por WhatsApp. Revisa la operación en tu billetera.',
      'Não foi possível confirmar a entrega do recibo pelo WhatsApp. Consulte a operação na sua carteira.',
      'تعذّر تأكيد تسليم الإيصال عبر واتساب. افتح محفظتك لمراجعة العملية.'
    ),
    welcomeMissing: local(
      'We couldn’t confirm delivery of the welcome message. Open your wallet and request a sign-in code.',
      'No pudimos confirmar la entrega del mensaje de bienvenida. Abre tu billetera y pide un código de acceso.',
      'Não foi possível confirmar a entrega da mensagem de boas-vindas. Abra sua carteira e solicite um código de acesso.',
      'تعذّر تأكيد تسليم رسالة الترحيب. افتح محفظتك واطلب رمز تسجيل الدخول.'
    ),
    ready: local(
      'Payment request ready',
      'Solicitud de pago lista',
      'Solicitação de pagamento pronta',
      'طلب الدفع جاهز'
    ),
    readyLink: local(
      'Your link is funded',
      'Enlace con fondos',
      'Link com saldo',
      'تم تمويل الرابط'
    ),
    noCode: local(
      'Open the full link sent to you. This one is missing the collection code.',
      'Abre el enlace completo que recibiste. Aquí falta el código de cobro.',
      'Abra o link completo que recebeu. Falta o código de resgate.',
      'افتح الرابط الكامل المرسل إليك. رمز استلام الدفعة مفقود.'
    ),
    confirmed: local('Confirmed', 'Confirmado', 'Confirmado', 'تم التأكيد'),
    cancel: local('Cancel', 'Cancelar', 'Cancelar', 'إلغاء'),
    requestTitle: local(
      'Confirm payment request',
      'Confirmar solicitud de pago',
      'Confirmar solicitação de pagamento',
      'تأكيد طلب دفعة'
    ),
    paymentTitle: local('Confirm payment', 'Confirmar pago', 'Confirmar pagamento', 'تأكيد الدفع'),
    refundTitle: local(
      'Confirm refund',
      'Confirmar reembolso',
      'Confirmar reembolso',
      'تأكيد رد المبلغ'
    ),
    delegationTitle: local(
      'Confirm draft limit',
      'Confirmar límite de borradores',
      'Confirmar limite de rascunhos',
      'تأكيد حد المسودات'
    ),
    draftLimit: local('Draft limit', 'Límite de borradores', 'Limite de rascunhos', 'حد المسودات'),
    draftScope: local('For', 'Para', 'Para', 'مخصص لـ'),
    draftTransfers: local('Transfers', 'Envíos', 'Envios', 'التحويلات'),
    draftSwaps: local('Currency exchanges', 'Cambios de moneda', 'Câmbio', 'تبديل العملات'),
    draftNotice: local(
      'Only drafts count toward this limit. Each payment requires your approval.',
      'Este límite solo cuenta los borradores. Cada pago requiere tu autorización.',
      'Só os rascunhos contam para este limite. Cada pagamento exige sua autorização.',
      'ينطبق الحد على المسودات فقط. كل دفعة تتطلب موافقتك.'
    ),
    draftFrequency: local('Frequency', 'Frecuencia', 'Frequência', 'التكرار'),
    draftOnce: local('One draft', 'Un borrador', 'Um rascunho', 'مسودة واحدة'),
    draftDaily: local('Daily', 'Cada día', 'Diária', 'يوميًا'),
    draftWeekly: local('Once a week', 'Una vez por semana', 'Uma vez por semana', 'مرة أسبوعيًا'),
    draftMonthly: local('Once a month', 'Una vez al mes', 'Uma vez por mês', 'مرة شهريًا'),
    treasuryTitle: local(
      'Confirm treasury rebalance',
      'Confirmar rebalanceo de tesorería',
      'Confirmar rebalanceamento de tesouraria',
      'تأكيد إعادة موازنة الخزينة'
    ),
    treasuryPolicyTitle: local(
      'Review treasury policy',
      'Revisa la política de tesorería',
      'Revise a política de tesouraria',
      'مراجعة سياسة الخزينة'
    ),
    treasuryApproved: local(
      'Rebalance approved',
      'Rebalanceo aprobado',
      'Rebalanceamento aprovado',
      'تمت الموافقة على إعادة الموازنة'
    ),
    treasuryMoving: local(
      'Pasillo is moving the money now. Ask in the chat to see when it arrives.',
      'Pasillo ya está moviendo el dinero. Pregunta en el chat para saber cuándo llega.',
      'O Pasillo já está movendo o dinheiro. Pergunte no chat para saber quando chega.',
      'ينقل Pasillo المال الآن. اسأل في المحادثة لمعرفة موعد وصوله.'
    ),
    arrives: local(
      'Arrives, at least',
      'Llega, como mínimo',
      'Chega, no mínimo',
      'الحد الأدنى الذي سيصل'
    ),
    networkFee: local(
      'Network cost, at most',
      'Costo de red, como máximo',
      'Custo de rede, no máximo',
      'تكلفة الشبكة كحد أقصى'
    ),
    deliveryFee: local(
      'If Circle cannot deliver it, at most',
      'Si Circle no puede entregarlo, como máximo',
      'Se a Circle não conseguir entregar, no máximo',
      'إذا تعذّر على Circle التسليم، كحد أقصى'
    ),
    lumens: local('lumens', 'lúmenes', 'lumens', 'لومن'),
    axelarDollar: local(
      'Axelar’s version of the dollar',
      'versión del dólar de Axelar',
      'versão do dólar da Axelar',
      'نسخة Axelar من الدولار'
    ),
    axelarArrival: local(
      'What arrives on {place} is Axelar’s version of the dollar, not Circle’s. Pasillo cannot bring it back from there yet.',
      'Lo que llega a {place} es la versión del dólar de Axelar, no la de Circle. Pasillo todavía no puede traerla de vuelta.',
      'O que chega em {place} é a versão do dólar da Axelar, não a da Circle. O Pasillo ainda não consegue trazê-la de volta.',
      'ما يصل إلى {place} هو نسخة Axelar من الدولار، وليس نسخة Circle. لا يستطيع Pasillo إعادتها من هناك بعد.'
    ),
    route: local('Route', 'Ruta', 'Rota', 'المسار'),
    accountEnding: local(
      'Account ending in {end}',
      'Cuenta terminada en {end}',
      'Conta com final {end}',
      'الحساب المنتهي بـ {end}'
    ),
    testMoney: local('Test money', 'Dinero de prueba', 'Dinheiro de teste', 'أموال تجريبية'),
    withdrawalTitle: local(
      'Confirm savings withdrawal',
      'Confirmar retiro de ahorros',
      'Confirmar resgate da poupança',
      'تأكيد سحب من المدخرات'
    ),
    perPayment: local('Per payment', 'Por pago', 'Por pagamento', 'لكل دفعة'),
    dailyLimit: local('Daily limit', 'Límite diario', 'Limite diário', 'الحد اليومي'),
    delegate: local('Name', 'Nombre', 'Nome', 'الاسم'),
    estimatedReturn: local(
      'Estimated annual yield',
      'Rendimiento anual estimado',
      'Rendimento anual estimado',
      'العائد السنوي المقدّر'
    ),
    requestAmount: local('You request', 'Solicitas', 'Você solicita', 'المبلغ المطلوب'),
    requestHint: local(
      'This creates a link to request payment. No money leaves your wallet.',
      'Este enlace sirve para solicitar un pago. No saldrá dinero de tu billetera.',
      'Este link serve para solicitar um pagamento. Nenhum valor sairá da sua carteira.',
      'ينشئ هذا الإجراء رابط طلب دفعة. لن يُخصم أي مبلغ من محفظتك.'
    ),
    splitTitle: local('Split the bill', 'Dividir la cuenta', 'Dividir a conta', 'تقسيم الفاتورة'),
    splitDone: local('Bill split', 'Cuenta dividida', 'Conta dividida', 'تم تقسيم الفاتورة'),
    splitBill: local('The bill', 'La cuenta', 'A conta', 'الفاتورة'),
    splitYours: local('Your part', 'Tu parte', 'Sua parte', 'حصتك'),
    splitHint: local(
      'Each person approves their own part. No money leaves your wallet.',
      'Cada persona aprueba su parte. No saldrá dinero de tu billetera.',
      'Cada pessoa aprova a própria parte. Nenhum valor sairá da sua carteira.',
      'يوافق كل شخص على حصته. لن يُخصم أي مبلغ من محفظتك.'
    ),
    linkHint: local(
      'You authorize this link and a return to your wallet after {days} days if unclaimed. Share it only with the recipient.',
      'Autorizas el envío y la devolución a tu billetera si nadie cobra el enlace en {days} días. Compártelo solo con el destinatario.',
      'Você autoriza o envio e a devolução à sua carteira se ninguém resgatar o valor em {days} dias. Compartilhe o link só com o destinatário.',
      'تفوض الإرسال وإعادة المال إلى محفظتك إذا لم يستلمه أحد خلال {days} أيام. شارك الرابط مع المستلم فقط.'
    ),
    anyone: local(
      'Anyone with the link',
      'Quien tenga el enlace',
      'Quem tiver o link',
      'أي شخص لديه الرابط'
    ),
    payer: local('Requested from', 'Solicitas a', 'Você solicita a', 'مطلوب من'),
    note: local('Note', 'Nota', 'Nota', 'ملاحظة'),
    expected: local('Estimated amount', 'Monto estimado', 'Valor estimado', 'المبلغ المقدّر'),
    minimum: local(
      'Minimum you receive',
      'Recibes al menos',
      'Você recebe no mínimo',
      'الحد الأدنى الذي ستتلقاه'
    ),
    rate: local('Exchange rate', 'Tipo de cambio', 'Taxa de câmbio', 'سعر الصرف'),
    expires: local('Expires', 'Vence', 'Expira', 'تنتهي في'),
    fee: local('Fee', 'Comisión', 'Tarifa', 'الرسوم'),
    quoteExpired: local(
      'This quote has expired. Get a new one in your wallet.',
      'Esta cotización venció. Pide otra en tu billetera.',
      'Esta cotação expirou. Peça outra na sua carteira.',
      'انتهى هذا العرض. اطلب عرضًا جديدًا من محفظتك.'
    ),
    reference: local(
      'Reference number',
      'Número de referencia',
      'Número de referência',
      'الرقم المرجعي'
    ),
    download: local(
      'Download receipt',
      'Descargar comprobante',
      'Baixar comprovante',
      'تنزيل الإيصال'
    ),
    recommend: local(
      'Invite a friend on WhatsApp',
      'Recomendar por WhatsApp',
      'Indicar pelo WhatsApp',
      'المشاركة عبر واتساب'
    ),
    referral: local(
      'My Pasillo invitation code is {code}.',
      'Mi código de invitación de Pasillo es {code}.',
      'Meu código de convite do Pasillo é {code}.',
      'رمز دعوتي إلى Pasillo هو {code}.'
    ),
    sharePayment: local(
      'Share link on WhatsApp',
      'Compartir enlace por WhatsApp',
      'Compartilhar link pelo WhatsApp',
      'مشاركة الرابط عبر واتساب'
    ),
    unavailable: local(
      'Service unavailable. Try again later.',
      'Servicio no disponible. Inténtalo más tarde.',
      'Serviço indisponível. Tente mais tarde.',
      'الخدمة غير متاحة. حاول لاحقًا.'
    ),
    payment: local('Payment request', 'Solicitud de pago', 'Solicitação de pagamento', 'طلب دفع'),
    requester: local('Requested by', 'Solicitante', 'Solicitante', 'صاحب الطلب'),
    delivery: local('Delivery method', 'Medio de entrega', 'Forma de entrega', 'طريقة الاستلام'),
    bank: local('Bank deposit', 'Depósito bancario', 'Depósito bancário', 'إيداع مصرفي'),
    mobile: local('Mobile wallet', 'Billetera móvil', 'Carteira digital', 'محفظة رقمية'),
    pickup: local('Cash pickup', 'Retiro en efectivo', 'Saque em dinheiro', 'استلام نقدي'),
    review: local('Review payment', 'Revisar pago', 'Revisar pagamento', 'مراجعة الدفعة'),
    receive: local('Collect a payment', 'Recibir un pago', 'Receber um pagamento', 'استلام دفعة'),
    sender: local('Sent by', 'De', 'De', 'المرسل'),
    claim: local(
      'Review in my wallet',
      'Revisar en mi billetera',
      'Revisar na minha carteira',
      'مراجعة في محفظتي'
    ),
    alreadyClaimed: local(
      'This payment has been collected.',
      'Este pago ya se cobró.',
      'Este pagamento já foi recebido.',
      'تم استلام هذه الدفعة.'
    ),
    unavailableLink: local(
      'This link is no longer available.',
      'Este enlace ya no está disponible.',
      'Este link não está mais disponível.',
      'لم يعد هذا الرابط متاحًا.'
    ),
    waiting: local(
      'Payment in progress',
      'Pago en curso',
      'Pagamento em andamento',
      'الدفع قيد المعالجة'
    ),
    deleteAccountTitle: local(
      'Delete your account',
      'Eliminar tu cuenta',
      'Excluir sua conta',
      'حذف حسابك'
    ),
    deleteAccountDone: local(
      'Account deleted',
      'Cuenta eliminada',
      'Conta excluída',
      'تم حذف الحساب'
    ),
    deletingAccount: local(
      'Deleting your account…',
      'Eliminando tu cuenta…',
      'Excluindo sua conta…',
      'جارٍ حذف حسابك…'
    ),
    deleteAccountReceipt: local(
      'Your Pasillo profile, contacts, sessions, and assistant memory were removed. You are signed out on every device.',
      'Se eliminaron tu perfil de Pasillo, contactos, sesiones y memoria del asistente. Cerraste sesión en todos los dispositivos.',
      'Seu perfil do Pasillo, contatos, sessões e memória do assistente foram removidos. Você saiu de todos os dispositivos.',
      'تمت إزالة ملفك الشخصي في Pasillo وجهات اتصالك وجلساتك وذاكرة المساعد. تم تسجيل خروجك من جميع الأجهزة.'
    ),
    deleteRemovedLabel: local('Deleted now', 'Se elimina ahora', 'Excluído agora', 'يُحذف الآن'),
    deleteRemovedValue: local(
      'Profile, saved contacts, active sessions, and assistant memory',
      'Perfil, contactos guardados, sesiones activas y memoria del asistente',
      'Perfil, contatos salvos, sessões ativas e memória do assistente',
      'الملف الشخصي وجهات الاتصال المحفوظة والجلسات النشطة وذاكرة المساعد'
    ),
    deleteRetainedLabel: local(
      'Retained without identity',
      'Conservado sin identidad',
      'Mantido sem identidade',
      'يُحتفظ به دون هوية'
    ),
    deleteRetainedValue: local(
      'Minimal accounting details for completed payments (amount, date, status, reference); public network records cannot be altered',
      'Datos contables mínimos de pagos completados (monto, fecha, estado, referencia); los registros públicos de red no se pueden modificar',
      'Dados contábeis mínimos de pagamentos concluídos (valor, data, status, referência); registros públicos de rede não podem ser alterados',
      'البيانات المحاسبية الأساسية للمدفوعات المكتملة (المبلغ والتاريخ والحالة والمرجع)؛ ولا يمكن تعديل سجلات الشبكة العامة'
    ),
    deleteRetainedCount: local(
      '{count} completed accounting record(s) kept without your identity; public network records cannot be altered',
      'Se conservan {count} registro(s) contable(s) completado(s) sin tu identidad; los registros públicos de red no se pueden modificar',
      '{count} registro(s) contábil(eis) concluído(s) mantido(s) sem sua identidade; registros públicos de rede não podem ser alterados',
      'يُحتفظ بـ {count} سجل(سجلات) محاسبية مكتملة دون هويتك؛ ولا يمكن تعديل سجلات الشبكة العامة'
    ),
    deleteExternalLabel: local(
      'Third-party records',
      'Registros externos',
      'Registros externos',
      'السجلات الخارجية'
    ),
    deleteExternalValue: local(
      'Identity checks and analytics records are not deleted automatically here and require separate handling',
      'Las verificaciones de identidad y analíticas no se eliminan automáticamente aquí y requieren gestión aparte',
      'Verificações de identidade e dados de análise não são excluídos automaticamente aqui e exigem solicitação separada',
      'لا تُحذف سجلات التحقق من الهوية والتحليلات تلقائيًا هنا وتتطلب معالجة منفصلة'
    ),
    deletePermanentNote: local(
      'Confirming with your passkey permanently removes your Pasillo account and signs you out everywhere. Nothing is deleted if you cancel.',
      'Confirmar con tu llave de acceso elimina permanentemente tu cuenta de Pasillo y cierra sesión en todos los dispositivos. Si cancelas, no se elimina nada.',
      'Confirmar com sua chave de acesso exclui permanentemente sua conta do Pasillo e encerra todas as sessões. Nada é excluído se você cancelar.',
      'التأكيد بمفتاح المرور يزيل حساب Pasillo الخاص بك نهائيًا ويسجل خروجك من كل الأجهزة. لا يُحذف شيء إذا ألغيت.'
    ),
    deleteBalanceBlocked: local(
      'Nothing was deleted because a balance remains in your account. Move or spend your remaining funds first.',
      'No se eliminó nada porque queda saldo en tu cuenta. Mueve o usa los fondos restantes primero.',
      'Nada foi excluído porque ainda há saldo na sua conta. Transfira ou use o saldo restante primeiro.',
      'لم يُحذف شيء لوجود رصيد متبقٍ في حسابك. انقل الرصيد المتبقي أو استخدمه أولًا.'
    ),
    deletePendingBlocked: local(
      'Nothing was deleted because a payment, link, sale, or cash order is still in progress. Wait until it finishes.',
      'No se eliminó nada porque hay un pago, enlace, cobro u operación en curso. Espera a que termine.',
      'Nada foi excluído porque há um pagamento, link, cobrança ou operação em andamento. Aguarde concluir.',
      'لم يُحذف شيء لوجود دفعة أو رابط أو عملية بيع أو سحب قيد التنفيذ. انتظر حتى تكتمل.'
    ),
    deleteSharedBlocked: local(
      'Nothing was deleted because this workspace is shared with another user or number.',
      'No se eliminó nada porque este espacio es compartido con otra persona o número.',
      'Nada foi excluído porque este espaço é compartilhado com outra pessoa ou número.',
      'لم يُحذف شيء لأن مساحة العمل هذه مشتركة مع مستخدم أو رقم آخر.'
    ),
    deleteUnavailable: local(
      'Nothing was deleted because we could not complete the safety checks right now. Try again later.',
      'No se eliminó nada porque no pudimos completar las verificaciones de seguridad ahora. Inténtalo más tarde.',
      'Nada foi excluído porque não foi possível concluir as verificações de segurança agora. Tente novamente mais tarde.',
      'لم يُحذف شيء لتعذّر إتمام فحوصات الأمان الآن. حاول مرة أخرى لاحقًا.'
    ),
  };
};

export const ceremonyStyles = `
 @font-face{font-family:Manrope;src:url(/wallet/fonts/manrope.woff2) format("woff2");font-display:swap;font-weight:400 800}
 @font-face{font-family:Bitcount;src:url(/wallet/fonts/bitcountsingle.woff2) format("woff2");font-display:swap;font-weight:200 600}
 :root{color-scheme:dark;--quiet:#e1d6f9;--stroke:#dac7ff35;--out:cubic-bezier(.23,1,.32,1)}
 *{box-sizing:border-box}
 [hidden]{display:none!important}
 :focus-visible{outline:3px solid #b4fff2;outline-offset:4px}
 body{
  margin:0;min-height:100vh;min-height:100svh;display:flex;
  padding:max(20px,env(safe-area-inset-top)) 12px max(24px,env(safe-area-inset-bottom));
  background:radial-gradient(ellipse 115% 154% at -15% -25%,#dac3ff,#975fff 24%,#5814d8 43%,#1d0752 65%,#090319 81%,#030109);
  color:#fff;font:540 15px/1.47 Manrope,system-ui,sans-serif;letter-spacing:-.017em;
  -webkit-font-smoothing:antialiased;
 }
 .card{
  width:100%;max-width:444px;margin:auto;border:1px solid var(--stroke);
  background:radial-gradient(ellipse 95% 17% at 50% 106%,#9463ff73,transparent),
   linear-gradient(165deg,#271353cd,#100926eb 52%,#160932ed);
  box-shadow:inset 0 1px #f7e4ff24,inset 0 0 48px #7543d14f,0 24px 90px #0c03216e;
  border-radius:clamp(27px,7vw,40px);padding:clamp(19px,5.8vw,29px);overflow-wrap:anywhere;
 }
 .card::before{content:'';display:block;width:112px;height:46px;background:url(/wallet/media/brand.svg) center/contain no-repeat;margin:auto auto 9px}
 .badge,.kicker{display:block;width:fit-content;text-align:center;font-weight:630;font-size:13px;color:#e4d3ff;margin:0 auto}
 h1,h2,p{margin:0}
 h1{font-size:clamp(22px,5.8vw,28px);font-weight:690;line-height:1.18;text-align:center;margin:10px 0 21px;letter-spacing:-.043em;text-wrap:balance}
 h2{font-size:19px;line-height:1.24;margin-bottom:9px}
 p{color:var(--quiet);text-wrap:pretty;margin-top:10px}
 .row{display:flex;justify-content:space-between;align-items:center;gap:13px;padding:13px 0;border-top:1px solid #f1e9ff1f;font-size:14px;color:var(--quiet)}
 .row strong { font-weight:600; text-align:end; }
 .draft-note{color:#dfd5fa;line-height:1.45;margin:0 0 16px;text-wrap:pretty;font-size:14px;}
 .row strong {overflow-wrap:anywhere;max-width:66%;color:white;font-variant-numeric:tabular-nums;unicode-bidi:isolate}
 .amount-hero{
  border-radius:24px;position:relative;isolation:isolate;overflow:hidden;
  margin:6px 0 19px;padding:21px 12px;text-align:center;
  background:radial-gradient(ellipse 140% 85% at 52% 107%,#ac74ff 0%,#5a1fd3 35%,#1b0a41 77%,#100729);
  box-shadow:inset 0 0 34px #9768ff5e,inset 0 0 0 1px var(--stroke);
  font-size:14px;font-weight:650;color:#ece4ff;
 }
 .amount-hero .banknote{position:absolute;inset:0;z-index:-1;width:100%;height:100%;object-fit:cover;object-position:center 38%;opacity:.56;mask-image:linear-gradient(164deg,#000,#0003 57%,transparent)}
 .amount-hero>.flag{position:absolute;top:15px;inset-inline-end:15px}
 .amount-hero .flag{border-radius:50%;box-shadow:0 0 0 1px #f5eeff3b}
 .amount-hero .route{display:inline-flex;align-items:center;gap:8px;border:1px solid var(--stroke);border-radius:25px;padding:6px 12px;background:#100729bd;margin-top:9px;font-size:13px}
 .amount-hero strong {display:block;font:440 clamp(24px,8vw,38px)/1.24 Bitcount,monospace;letter-spacing:-.055em;color:#fff;margin-top:6px}
 .actions,.receipt-actions{margin-top:17px;display:flex;flex-direction:column;gap:9px}
 .cta,.secondary,.wa-cta{
  display:flex;justify-content:center;align-items:center;text-align:center;text-decoration:none;
  width:100%;padding:12px;min-height:52px;border:1px solid var(--stroke);border-radius:32px;
  background:#eee4ff0a;color:white;font:680 15px/1.3 Manrope,system-ui,sans-serif;letter-spacing:inherit;
  cursor:pointer;touch-action:manipulation;transition:transform .2s var(--out),opacity .18s;
 }
 .cta{border:0;background:linear-gradient(110deg,#efe4ff,#c7acff);box-shadow:inset 0 1px #fff5;color:#1a0e32;font-size:16px}
 .wa-cta::before,.w-brand::before,.moneygram::before{content:"";display:inline-block;flex:none;width:1.2em;height:1.2em;margin-inline-end:6px;vertical-align:-.22em}
 .wa-cta::before,.w-brand::before{background:currentColor;mask:url(/wallet/media/whatsapp.svg) no-repeat center/contain}
 .moneygram::before{border-radius:50%;background:white url(/wallet/media/moneygram.svg) no-repeat center/contain}
 button:disabled{opacity:.54;cursor:default}
 a:active,button:not(:disabled):active{transform:scale(.98)}
 .sub{font-size:13px;color:#ddd0f4;margin-top:15px;text-align:center}
 .sub a{display:block;padding:12px 0 4px;color:#e1cdff;font-size:14px;font-weight:650;text-decoration:none}
 .status,.error,.receipt,.cancelled,.risk-box{font-size:14px;margin-top:13px;padding:14px;border-radius:18px;border:1px solid var(--stroke);background:#b89fff10}
 .error,.risk-high{background:#7e243348;color:#ffdbdf}
 .risk-warn{background:#9159293b;color:#ffe2a6}
 .risk-box p,.risk-box li{margin:5px 0;color:inherit}
 .risk-box ul{padding-inline-start:20px;margin:8px 0 2px}
 .receipt {color:#fff;background:linear-gradient(150deg,#7733ec30,#ceb2ff12)}
 .receipt>p{margin-top:5px}
 #refresh-status{margin-top:10px}
 .card:has(#refresh-status:not([hidden]))>.actions,
 .card:has(#ceremony-actions[hidden])>.sub span,
 .card:has(#ceremony-actions[hidden])>.badge,
 .card:has(#ceremony-actions[hidden])>.introduction{display:none}
 .receipt-done{font-weight:720;color:#bcf8ed}
 .ref-box{margin-top:16px;text-align:center}
 .ref-label{font-size:13px;display:block}
 .ref-code{font:600 21px/1.5 ui-monospace,monospace;letter-spacing:.03em}
 .stage-tracker{display:grid;gap:7px;list-style:none;margin:16px 0;padding:0}
 .stage-item{display:flex;align-items:center;gap:10px;color:#c8b9e3;font-size:13px}
 .stage-dot {flex:none;width:9px;height:9px;border-radius:50%;background:currentColor;opacity:.45}
 .stage-item[data-state=pending]{display:none}
 .stage-item[data-state=active]{color:white;font-weight:670}
 .stage-item[data-state=active] .stage-dot{box-shadow:0 0 13px white;opacity:1}
 .stage-item[data-state=done]{color:#b6eddf}
 .stage-item[data-state=done] .stage-dot{opacity:1}
 .card:has(.receipt:not([hidden]),.cancelled:not([hidden]))>.actions,
 .card:has(.receipt:not([hidden])) .stage-tracker {display:none}
 .flight{width:100px;margin:0 auto 11px}
 .flight svg{width:100%;height:auto}
 [dir="rtl"] * { letter-spacing: 0 !important; text-transform: none !important; }
 @media(prefers-reduced-motion:no-preference){
  .card,.receipt,.cancelled,.risk-box{animation:reveal .26s var(--out)}
  .flight svg{animation:glide 1.35s both}
  @keyframes reveal{from{opacity:0;transform:translateY(7px)}}
  @keyframes glide{0%{transform:translate(-96px,48px) rotate(-13deg) scale(.5)}48%{transform:translate(10px,-10px) scale(1.14)}77%{transform:translateY(2px) rotate(4deg)}}
 }
 @media(prefers-reduced-motion:reduce){a,button{transition:none}}
`;

export const ceremonyEvents = `
 function lockControls(){
  const actions=document.getElementById('ceremony-actions');
  const headline=document.getElementById('ceremony-heading');
  if(actions)actions.hidden=true;
  if(headline&&ui.details)headline.textContent=ui.details;
 }
 function ceremonyFetch(path,options){
  return fetch(path,{...options,credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout?.(45000)});
 }
 function clearToken(){
  if(!window.history?.replaceState||!window.location.href)return;
  const currentUrl=new URL(window.location.href);
  currentUrl.searchParams.delete('token');
  window.history.replaceState(null,'',currentUrl.href);
 }
 function watchCeremony(id,expected,finish,{uncertain=false,confirmed=false}={}){
  lockControls();
  if(!uncertain)clearToken();
  const retry=document.getElementById('refresh-status');
  const receipt=document.getElementById(expected==='approved'?'receipt-box':'done-box');
  const steps=document.getElementById('stage-tracker');
  const messages=ui.signals;
  if(!confirmed)setStatus(uncertain?messages.unknown:messages.pending);
  if(!retry)return;
  const path='/v1/ceremonies/'+encodeURIComponent(id)+'/';
  let socket;
  let current;
  let closed=false;
  function disconnect(){
    current?.abort();
    const previous=socket;
    socket=undefined;
    previous?.close();
  }
  function pause(){
    if(closed||confirmed)return;
    setStatus(uncertain?messages.unknown:messages.paused);
    retry.hidden=false;
    retry.disabled=false;
  }
  function done(){
    closed=true;
    retry.hidden=true;
    disconnect();
    retry.removeEventListener('click',refresh);
    window.removeEventListener('pagehide',suspend);
  }
  function suspend(){
    disconnect();
    pause();
  }
  async function read(){
    if(closed)return;
    current?.abort();
    const request=new AbortController();
    current=request;
    retry.disabled=true;
    const timeout=setTimeout(()=>request.abort(),15000);
    try{
     const response=await fetch(path+'status',{signal:request.signal,cache:'no-store',credentials:'same-origin',redirect:'error'});
     const data=await response.json();
     if(request!==current||closed)return;
     if(!response.ok||data.ok!==true)return pause();
     if(data.status===expected){
       if(confirmed){
         const warning=document.getElementById('receipt-delivery');
         if(warning&&typeof data.whatsappReceipt?.ok==='boolean')warning.hidden=data.whatsappReceipt.ok!==false;
         return;
       }
       confirmed=true;
       retry.hidden=true;
       finish(data);
       if(expected==='completed')done();
     }else if(['failed','rejected','expired','reversed','reauthorization_required'].includes(data.status)){
       clearToken();
       receipt.hidden=true;
       if(steps)steps.hidden=true;
       setStatus('');
       showError(messages[data.status]);
       done();
     }else if(!confirmed){
       if(data.status==='submitted')uncertain=false;
       if(data.status==='unconfirmed'){
         clearToken();
         uncertain=true;
       }
       setStatus(uncertain?messages.unknown:messages.pending);
       retry.hidden=false;
     }
    }catch{
     if(request===current)pause();
    }finally{
     clearTimeout(timeout);
     if(request===current)retry.disabled=false;
    }
  }
  function connect(){
    if(closed||socket)return;
    try{
     const url=new URL(path+'events',window.location.origin);
     url.protocol=url.protocol==='https:'?'wss:':'ws:';
     const connection=new window.WebSocket(url);
     socket=connection;
     connection.addEventListener('message',event=>{
      if(connection===socket&&(event.data==='ready'||event.data==='changed'))read();
     });
     connection.addEventListener('close',()=>{
      if(connection!==socket)return;
      socket=undefined;
      pause();
     });
    }catch{pause()}
  }
  function refresh(){
    connect();
    read();
  }
  retry.hidden=confirmed;
  retry.addEventListener('click',refresh);
  window.addEventListener('pagehide',suspend);
  connect();
 }
`;

import type { SupportedLanguageCode } from '@stellar-whatsapp/i18n';

export function checkoutCopy(lang: SupportedLanguageCode) {
  const local = (es: string, en: string, pt: string, ar: string) => ({ es, en, pt, ar })[lang];
  return {
    missing: local(
      'No encontramos este cobro',
      'Payment not found',
      'Cobrança não encontrada',
      'طلب الدفع غير موجود'
    ),
    verify: local(
      'Verifica el enlace con el comercio.',
      'Check the link with the merchant.',
      'Verifique o link com o estabelecimento.',
      'تحقق من الرابط مع التاجر.'
    ),
    dynamic_qr: local('Cobro con QR', 'QR payment', 'Pagamento por QR', 'الدفع برمز QR'),
    payment_link: local('Enlace de cobro', 'Payment link', 'Link de pagamento', 'رابط الدفع'),
    payment_code: local('Código de pago', 'Payment code', 'Código de pagamento', 'رمز الدفع'),
    static_qr: local('Monto abierto', 'Open amount', 'Valor em aberto', 'مبلغ مفتوح'),
    paid: local('Pago confirmado', 'Payment confirmed', 'Pagamento confirmado', 'تم تأكيد الدفع'),
    processing: local(
      'Confirmando el pago. No vuelvas a pagar.',
      'Confirming payment. Please don’t pay again.',
      'Confirmando o pagamento. Não pague novamente.',
      'جارٍ تأكيد الدفع. لا تدفع مرة أخرى.'
    ),
    reversed: local(
      'Pago revertido. Consulta con el comercio.',
      'Payment reversed. Check with the merchant.',
      'Pagamento revertido. Consulte o estabelecimento.',
      'تم عكس الدفع. راجع التاجر.'
    ),
    expired: local(
      'El cobro venció. Pide un nuevo enlace.',
      'This request expired. Ask for a new link.',
      'Cobrança vencida. Peça um novo link.',
      'انتهت صلاحية طلب الدفع. اطلب رابطًا جديدًا.'
    ),
    cancelled: local(
      'El comercio canceló el cobro.',
      'The merchant cancelled this request.',
      'O estabelecimento cancelou a cobrança.',
      'ألغى التاجر طلب الدفع.'
    ),
    refund_pending: local(
      'Devolución pendiente',
      'Refund pending',
      'Reembolso pendente',
      'استرداد المبلغ قيد الانتظار'
    ),
    refunded: local('Pago devuelto', 'Payment refunded', 'Pagamento reembolsado', 'تم رد المبلغ'),
    branch: local('Sucursal', 'Branch', 'Filial', 'الفرع'),
    register: local('Caja', 'Register', 'Caixa', 'الصندوق'),
    reference: local('Referencia', 'Reference', 'Referência', 'المرجع'),
    amount: local('Monto a pagar', 'Amount due', 'Valor a pagar', 'المبلغ المستحق'),
    enter: local(
      'Ingresa un monto válido con hasta dos decimales.',
      'Enter a positive amount with up to two decimal places.',
      'Digite um valor maior que zero com até duas casas decimais.',
      'أدخل مبلغًا موجبًا مع منزلتين عشريتين كحد أقصى.'
    ),
    scan: local('Escanea para pagar', 'Scan to pay', 'Escaneie para pagar', 'امسح الرمز للدفع'),
    pay: local('Pagar con Pasillo', 'Pay with Pasillo', 'Pagar com Pasillo', 'الدفع عبر Pasillo'),
    external: local('Otra billetera', 'Another wallet', 'Outra carteira', 'محفظة أخرى'),
    copy: local('Copiar enlace', 'Copy link', 'Copiar link', 'نسخ الرابط'),
    copied: local('Enlace copiado', 'Link copied', 'Link copiado', 'تم نسخ الرابط'),
    copyFailure: local(
      'No se pudo copiar el enlace.',
      'Couldn’t copy the link.',
      'Não foi possível copiar o link.',
      'تعذر نسخ الرابط.'
    ),
    check: local('Actualizar estado', 'Check status', 'Atualizar status', 'تحديث الحالة'),
    offline: local(
      'Se pausaron las actualizaciones. Verifica el estado antes de pagar.',
      'Live updates paused. Check the status before paying.',
      'Atualizações pausadas. Verifique o status antes de pagar.',
      'توقفت التحديثات. تحقق من الحالة قبل الدفع.'
    ),
    open: local(
      'Este cobro sigue abierto.',
      'This payment is still open.',
      'Esta cobrança está em aberto.',
      'هذا الطلب لا يزال مفتوحًا.'
    ),
    until: local('Vence a las', 'Expires at', 'Vence às', 'تنتهي في'),
  };
}

export function cashierCopy(lang: SupportedLanguageCode) {
  const local = (es: string, en: string, pt: string, ar: string) => ({ es, en, pt, ar })[lang];
  return {
    payment: {
      paid: local(
        'Pago recibido en caja',
        'Payment received',
        'Pagamento recebido no caixa',
        'تم استلام الدفع'
      ),
      reversed: local('Pago revertido', 'Payment reversed', 'Pagamento revertido', 'تم عكس الدفع'),
      confirmed: local(
        'Pago confirmado de nuevo',
        'Payment reconfirmed',
        'Pagamento confirmado novamente',
        'تم تأكيد الدفع من جديد'
      ),
    },
    refund: {
      paid: local(
        'Reembolso confirmado',
        'Refund confirmed',
        'Reembolso confirmado',
        'تم تأكيد رد المبلغ'
      ),
      reversed: local(
        'Reembolso revertido',
        'Refund reversed',
        'Reembolso revertido',
        'تم عكس رد المبلغ'
      ),
      confirmed: local(
        'Reembolso confirmado de nuevo',
        'Refund reconfirmed',
        'Reembolso confirmado novamente',
        'تم تأكيد رد المبلغ من جديد'
      ),
    },
    amount: local('Monto', 'Amount', 'Valor', 'المبلغ'),
    concept: local('Concepto', 'Description', 'Descrição', 'الوصف'),
    location: local('Sucursal/Caja', 'Branch/Register', 'Filial/Caixa', 'الفرع والصندوق'),
    reference: local('Referencia', 'Reference', 'Referência', 'المرجع'),
  };
}

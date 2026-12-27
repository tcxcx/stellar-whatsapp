import {landingCopy as copy, startWhatsapp as whatsappEntry, getLocaleBundle, SUPPORTED_LANGUAGE_CODES } from '@stellar-whatsapp/i18n';

const tourCopy = {
  en: {
    tour: 'Explore Pasillo',
    openWallet: 'Open wallet',
    next: 'Next scene',
    previous: 'Previous scene',
    scenes: {
      send: {
        title: 'Send money on WhatsApp',
        body: 'Choose a contact or create a payment link. Review the amount and recipient before approving.',
        action: 'Send money',
      },
      swap: {
        title: 'From dollars to euros',
        body: 'Check the rate and see how many euros you’ll get before you confirm.',
        action: 'Exchange currency',
      },
      merchant: {
        title: 'Get paid by QR code',
        body: 'Scan to ask Pasillo for a QR code you can share with your customer.',
        action: 'Create a charge',
      },
      moneygram: {
        title: 'Cash with MoneyGram',
        body: 'Check whether cash deposits and withdrawals are available near you.',
        action: 'Check availability',
      },
    },
  },
  es: {
    tour: 'Explora Pasillo',
    openWallet: 'Abrir billetera',
    next: 'Escena siguiente',
    previous: 'Escena anterior',
    scenes: {
      send: {
        title: 'Envía dinero por WhatsApp',
        body: 'Elige un contacto o crea un enlace de pago. Revisa el monto y el destinatario antes de confirmar.',
        action: 'Enviar dinero',
      },
      swap: {
        title: 'De dólares a euros',
        body: 'Consulta el tipo de cambio y mira cuántos euros recibirás antes de confirmar.',
        action: 'Cambiar moneda',
      },
      merchant: {
        title: 'Cobra con QR',
        body: 'Escanea este código y pídele a Pasillo un QR de cobro para tu cliente.',
        action: 'Crear un cobro',
      },
      moneygram: {
        title: 'Efectivo con MoneyGram',
        body: 'Consulta si puedes depositar o retirar efectivo cerca de ti.',
        action: 'Consultar disponibilidad',
      },
    },
  },
  pt: {
    tour: 'Conheça o Pasillo',
    openWallet: 'Abrir carteira',
    next: 'Próxima cena',
    previous: 'Cena anterior',
    scenes: {
      send: {
        title: 'Envie dinheiro pelo WhatsApp',
        body: 'Escolha um contato ou crie um link de pagamento. Confira o valor e o destinatário antes de confirmar.',
        action: 'Enviar dinheiro',
      },
      swap: {
        title: 'De dólares para euros',
        body: 'Confira a taxa de câmbio e veja quantos euros você vai receber antes de confirmar.',
        action: 'Trocar moeda',
      },
      merchant: {
        title: 'Receba por QR Code',
        body: 'Escaneie e peça ao Pasillo um QR Code de cobrança para enviar ao seu cliente.',
        action: 'Criar cobrança',
      },
      moneygram: {
        title: 'Saques e depósitos com MoneyGram',
        body: 'Confira se há depósitos ou saques em dinheiro perto de você.',
        action: 'Consultar disponibilidade',
      },
    },
  },
  ar: {
    tour: 'اكتشف Pasillo',
    openWallet: 'افتح المحفظة',
    next: 'المشهد التالي',
    previous: 'المشهد السابق',
    scenes: {
      send: {
        title: 'أرسل المال عبر واتساب',
        body: 'اختر جهة اتصال أو أنشئ رابط دفع. راجع المبلغ والمستلم قبل التأكيد.',
        action: 'إرسال الأموال',
      },
      swap: {
        title: 'من الدولار إلى اليورو',
        body: 'راجع سعر الصرف واعرف كم ستحصل عليه باليورو قبل التأكيد.',
        action: 'تحويل العملة',
      },
      merchant: {
        title: 'تلقَّ المدفوعات برمز QR',
        body: 'امسح الرمز واطلب من Pasillo رمز دفع لمشاركته مع عميلك.',
        action: 'إنشاء طلب دفع',
      },
      moneygram: {
        title: 'السحب والإيداع مع MoneyGram',
        body: 'تحقّق من إمكانية إيداع النقود أو سحبها بالقرب منك.',
        action: 'تحقق من التوفر',
      },
    },
  },
};

const drafts = {
  es: {
    swap: 'Quiero consultar el cambio de dólares a euros.',
    merchant: 'Quiero cobrar con QR.',
    moneygram: '¿Puedo depositar o retirar efectivo con MoneyGram?',
  },
  en: {
    swap: 'What is the exchange rate from dollars to euros?',
    merchant: 'I want to get paid by QR.',
    moneygram: 'Can I deposit or withdraw cash with MoneyGram?',
  },
  pt: {
    swap: 'Qual é a cotação de dólares para euros?',
    merchant: 'Quero cobrar por QR Code.',
    moneygram: 'Posso depositar ou sacar dinheiro com MoneyGram?',
  },
  ar: {
    swap: 'ما سعر تحويل الدولار إلى اليورو؟',
    merchant: 'طلب تحصيل QR',
    moneygram: 'هل يمكنني إيداع النقد أو سحبه عبر MoneyGram؟',
  },
};

const draft = (text: string) => ({ text });
export const content = Object.fromEntries(
  SUPPORTED_LANGUAGE_CODES.map((language) => {
    const { dir, nativeName, messages } = getLocaleBundle(language);
    const { whatsapp: wa } = messages;
    const links = whatsappEntry(language);
    const entry = {
      menu: draft(links.menu.text),
      send: draft(links.send.text),
      login: draft('Pasillo login ' + language),
      swap: draft(drafts[language].swap),
      merchant: draft(drafts[language].merchant),
      moneygram: draft(drafts[language].moneygram),
    };
    const transcript = [
      entry.send.text,
      wa.onboardingCardTitle,
      wa.onboardingCardBody,
      wa.ctaFooter,
      wa.onboardingActionLabel,
    ].join(' ');
    return [
      language,
      { ...copy[language], ...tourCopy[language], entry, dir, nativeName, transcript },
    ] as const;
  })
);

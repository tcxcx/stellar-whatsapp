/** What to say for each way an approved message can fail to go out. */
export const MESSAGE_FAILURES: Record<string, 'failed' | 'undelivered'> = {
  WHATSAPP_NOT_DELIVERED: 'undelivered',
  WHATSAPP_SUBMISSION_UNCONFIRMED: 'failed',
};

export const MESSAGE_REVIEW = {
  en: {
    title: 'Review WhatsApp message',
    to: 'To',
    send: 'Send message',
    cancel: 'Decline',
    accepted: 'WhatsApp accepted your message.',
    declined: 'Message declined. Nothing was sent.',
    unavailable: 'This review link is invalid, expired or already used.',
    undelivered:
      'Your message could not be delivered on WhatsApp. You can copy it and share it yourself.',
    failed: 'WhatsApp did not confirm submission. This link cannot be used again.',
    offline: 'WhatsApp is unavailable. No message was sent.',
  },
  es: {
    title: 'Revisar mensaje de WhatsApp',
    to: 'Para',
    send: 'Enviar mensaje',
    cancel: 'Rechazar',
    accepted: 'WhatsApp aceptó tu mensaje.',
    declined: 'Rechazaste el mensaje. No se envió.',
    unavailable: 'El enlace no es válido, venció o ya se usó.',
    undelivered: 'Tu mensaje no se pudo entregar por WhatsApp. Puedes copiarlo y compartirlo tú.',
    failed: 'WhatsApp no confirmó el envío. Este enlace ya no se puede usar.',
    offline: 'WhatsApp no está disponible. No se envió el mensaje.',
  },
  pt: {
    title: 'Revisar mensagem do WhatsApp',
    to: 'Para',
    send: 'Enviar mensagem',
    cancel: 'Recusar',
    accepted: 'O WhatsApp aceitou sua mensagem.',
    declined: 'Mensagem recusada. Nada foi enviado.',
    unavailable: 'O link é inválido, expirou ou já foi usado.',
    undelivered:
      'Sua mensagem não pôde ser entregue pelo WhatsApp. Você pode copiá-la e compartilhá-la.',
    failed: 'O WhatsApp não confirmou o envio. Este link não pode mais ser usado.',
    offline: 'WhatsApp indisponível. Nenhuma mensagem foi enviada.',
  },
  ar: {
    title: 'مراجعة رسالة واتساب',
    to: 'إلى',
    send: 'إرسال الرسالة',
    cancel: 'رفض',
    accepted: 'قبل واتساب رسالتك.',
    declined: 'رفضت الرسالة. لم يتم الإرسال.',
    unavailable: 'رابط المراجعة غير صالح أو منتهي الصلاحية أو استُخدم من قبل.',
    undelivered: 'لم نتمكن من تسليم رسالتك عبر واتساب. يمكنك نسخها ومشاركتها بنفسك.',
    failed: 'لم يؤكد واتساب الإرسال. لا يمكنك استخدام هذا الرابط مرة أخرى.',
    offline: 'واتساب غير متاح. لم تُرسل الرسالة.',
  },
} as const;

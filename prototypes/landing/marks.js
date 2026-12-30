const marksOf =
  ({ whatsapp, moneygram }) =>
  (text) =>
    text.replace(
      /(WhatsApp|واتساب|MoneyGram)([.,:?!،؟؛]?)/g,
      (_, word, punctuation) =>
        `<bdi class="network" dir="ltr">${word === 'MoneyGram' ? `<img src="${moneygram}" alt="">` : whatsapp}${word}${punctuation}</bdi>`
    );

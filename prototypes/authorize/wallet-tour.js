window.buildWalletTour = function (tour, go, advance) {
  const beats = [
    [
      'Send money on WhatsApp',
      'Choose a contact and review the amount. Approve the transfer to create a payment link.',
      'Try a transfer',
      'sample',
      'send',
    ],
    [
      'From dollars to euros',
      'Check the exchange rate and the amount you’ll receive before you approve the swap.',
      'Preview a swap',
      'sample',
      'swap',
    ],
    [
      'Turn a sale into a QR',
      'Set the price or let your customer enter it. Follow the payment from checkout to receipt.',
      'Try Merchant POS',
      'merchant',
    ],
    [
      'Cash meets your wallet',
      'Explore the steps to deposit or withdraw cash with MoneyGram. This preview stops before partner sign-in.',
      'Preview MoneyGram',
      'moneygram',
    ],
  ];
  function build() {
    tour.innerHTML = `<div class="theater">
    <div class="corner-nav"><button data-top aria-label="Back to start"><img src="art/brand.svg" alt="Pasillo"></button>
    <button class="tour-button" data-action="home">Open wallet ${icon('next')}</button></div>
    <section class="beat cover"><h1 class="sr" tabindex="-1">Pasillo</h1>
    <button class="tour-button" data-start>Start the tour ${icon('down')}</button></section>
    ${beats
      .map(
        ([heading, text, cta, action, value], i) => `<section class="beat chapter-${i}">
     <h2 tabindex="-1">${heading}</h2><p>${text}</p>
     <button class="tour-button" data-action="${action}" data-value="${value || ''}">${cta} ${icon('next')}</button>
    </section>`
      )
      .join('')}
    <div class="soar" aria-hidden="true">${flight.mark()}</div>
    <div class="mint" aria-hidden="true">
      <img src="${artwork('euro')}" alt=""><img src="${artwork('dollar')}" alt="">
    </div>
    <div class="docket" aria-hidden="true"><img src="art/brand.svg" alt=""><b>$12.50</b>${renderQrSvg('Pasillo merchant demo', { sizePx: 256, fg: '#1c0a3f', label: 'Sample QR' })}<small>Demo QR</small></div>
    <div class="turns"><button aria-label="Previous scene" data-step="-1">${icon('back')}</button><button aria-label="Next scene" data-step="1">${icon('forward')}</button></div>
    <div class="film-line" aria-hidden="true"></div>
   </div>`;
    tour.querySelector('[data-start]').addEventListener('click', () => go(1));
    tour.querySelector('[data-top]').addEventListener('click', () => go(0));
    tour
      .querySelectorAll('[data-step]')
      .forEach((b) => b.addEventListener('click', () => advance(Number(b.dataset.step))));
  }
  build();
};

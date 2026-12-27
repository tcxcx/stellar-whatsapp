const scenarios = { home: 'Home', send: 'Send', swap: 'Swap', withdraw: 'Ramp' };
const menu = document.querySelector('#scenarios');
menu.innerHTML = Object.entries(scenarios)
  .map(
    ([id, name]) =>
      `<button data-action="${id === 'home' ? 'home' : 'sample'}" data-value="${id}">${icon(id)} ${name}</button>`
  )
  .join('');
document.querySelector('nav [data-action=reset]').innerHTML = icon('reset');
document.querySelector('nav [data-action=compose]').innerHTML = icon('chat');

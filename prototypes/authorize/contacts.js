const sender = { phone: '+1 202 555 0199', name: 'Alex Morgan' };
const phoneKey = (s) => s.replace(/[ ()-]/g, '');
const people = new Map();
function remember(person) {
  people.set(phoneKey(person.phone), person);
  return person;
}
let selected = remember({ phone: '+1 202 555 0143', name: 'Maya Rivera', photo: artwork('maya') });
remember({ phone: '+1 202 555 0172', name: 'Leo Torres' });
remember({ phone: '+1 202 555 0183', name: 'Sofía Ríos' });
const validPhone = (n) => /^\+[1-9]\d{7,14}$/.test(n);
const safeName = (s) => /^[\p{L}\p{M} .’'-]{1,32}$/u.test(s);
const profileKey = 'pasillo.demo.contacts.v1';
try {
  for (const person of JSON.parse(localStorage.getItem(profileKey) || '[]')) {
    if (
      validPhone(phoneKey(person.phone)) &&
      /^[+0-9 ()-]+$/.test(person.phone) &&
      safeName(person.name) &&
      (!person.photo || /^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/.test(person.photo))
    ) {
      const saved = remember({ ...person, saved: true });
      if (phoneKey(saved.phone) === phoneKey(selected.phone)) selected = saved;
    }
  }
} catch {}
const currentContact = () => selected;
function avatar(person) {
  const initials = person.name
    .split(/\s+/)
    .map((word) => word[0])
    .join('')
    .slice(0, 2);
  return person.photo
    ? `<img class="avatar" alt="" src="${person.photo}">`
    : `<span class="avatar initials">${initials}</span>`;
}
function profile(person, edit) {
  const n = phoneKey(person.phone);
  return `<div class="person"><button data-action="select" data-value="${n}">${avatar(person)}<span>${person.name}<small>${person.phone}</small></span>${phoneKey((chatDraft?.person ?? selected).phone) === n ? icon('check') : ''}</button>
 ${edit ? `<button data-action="photo" data-value="${n}" aria-label="Edit ${person.name} photo">${icon('more')}</button>` : ''}</div>`;
}
function contacts() {
  openSheet(
    'Send via WhatsApp',
    `<div class="contacts">${[...people.values()].map((person) => profile(person, true)).join('')}</div>
 <form id="new-person"><label>WhatsApp number<input type="tel" name="phone" maxlength="24" autocomplete="off" required placeholder="+1 202 555 0123"></label>
 <label>Name (optional)<input name="contact" maxlength="32" autocomplete="off" placeholder="New contact"></label>
 <small>Use a demo number with country code. Contacts stay in this tab unless you save a photo.</small>
 <p role="alert"></p><button class="cta">Use this number</button></form>`
  );
  sheet.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    const input = new FormData(e.target);
    const number = phoneKey(input.get('phone'));
    const name = input.get('contact').trim() || 'New contact';
    const error = sheet.querySelector('[role=alert]');
    if (!validPhone(number) || number === phoneKey(sender.phone)) {
      error.textContent = 'Use another number with + and a country code.';
      return;
    }
    if (!safeName(name)) {
      error.textContent = 'Enter a name using letters, spaces, periods or hyphens.';
      return;
    }
    selectPerson(people.get(number) || remember({ name, phone: number }));
  };
}
function selectPerson(person) {
  if (chatDraft) {
    compose({ ...chatDraft, person });
    return;
  }
  selected = person;
  const amount = request.kind === 'send' ? request.amount : currencies[request.from].amount;
  start('send', request.from, null, null, { person, amount });
  stage.querySelector('[data-action=contacts]').focus({ preventScroll: true });
}
function editPhoto(person) {
  openSheet(
    'Contact photo',
    `<div class="profile-preview">${avatar(person)}<div>${person.name}<small>${person.phone}</small></div></div>
 <p>Choose a photo this person shared with you on WhatsApp. Saving keeps the name, number and photo in this browser for future demos.</p>
 <form id="upload"><input type="file" accept="image/jpeg,image/png,image/webp" aria-label="Shared photo" required>
 <label class="consent"><input type="checkbox" required>I have permission to save and reuse this photo.</label>
 <p role="alert"></p><button class="cta">Save photo locally</button></form>
 <button class="back" data-action="forget" data-value="${phoneKey(person.phone)}">${person.saved ? 'Remove saved profile' : 'Back to contacts'}</button>`
  );
  const form = sheet.querySelector('form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const file = form.querySelector('input').files[0];
      if (!file || !/^image\/(webp|jpeg|png)$/.test(file.type) || file.size > 8000000)
        throw Error();
      const image = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 144;
      const size = Math.min(image.width, image.height);
      canvas
        .getContext('2d')
        .drawImage(
          image,
          (image.width - size) / 2,
          (image.height - size) / 2,
          size,
          size,
          0,
          0,
          144,
          144
        );
      image.close();
      if (sheet.open && form.isConnected) savePhoto(person, canvas.toDataURL('image/jpeg', 0.86));
    } catch {
      form.querySelector('[role=alert]').textContent = 'Choose a JPG, PNG or WebP under 8 MB.';
    }
  };
}
function savePhoto(person, photo) {
  const changed = { ...person, photo, saved: !!photo };
  const list = [...people.values()].filter((p) => p !== person && p.saved);
  if (photo) list.push(changed);
  try {
    localStorage.setItem(profileKey, JSON.stringify(list));
  } catch {
    sheet.querySelector('[role=alert]').textContent = 'Browser storage is unavailable.';
    return;
  }
  Object.assign(person, changed);
  if (request.person === person) {
    const head = stage.querySelector('.recipient button');
    if (head) head.innerHTML = target(request) + icon('next');
  }
  contacts();
}
let chatDraft;
function compose(draft) {
  const id = draft?.currency ?? request.from;
  const person = draft?.person ?? currentContact();
  chatDraft = { person };
  openSheet(
    'WhatsApp payment',
    `<div class="composer">
 <span class="byline">From ${sender.name} · ${sender.phone}</span>
 <button class="chat-person" data-action="contacts">${avatar(person)}<span>${person.name}<small>${person.phone}</small></span>${icon('next')}</button>
 <form><label>Amount</label><div class="entry"><input type="text" inputmode="decimal" aria-label="Amount" maxlength="12" required>
 <div class="currency-select"><select aria-label="Currency">${Object.keys(currencies)
   .map((a) => {
     const region = currencies[a].region;
     const symbol = region
       ? String.fromCodePoint(...[...region].map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65))
       : '';
     return `<option value="${a}" ${id === a ? 'selected' : ''}>${a} ${symbol}</option>`;
   })
   .join(
     ''
   )}</select><span class="selection" aria-hidden="true">${id}${flag(id)}${icon('down')}</span></div></div>
 <div class="bubble sent"></div><small>Preview a message to Pasillo. You’ll review the payment before sending a link.</small>
 <p role="alert"></p><button class="cta">${icon('chat')} Review payment</button></form></div>`
  );
  const form = sheet.querySelector('form'),
    input = form.querySelector('input'),
    select = form.querySelector('select');
  input.value = draft?.amount ?? (request.kind === 'send' ? request.amount : currencies[id].amount);
  function update() {
    form.querySelector('.bubble').textContent =
      'Send ' + (input.value || '0') + ' ' + select.value + ' to ' + person.phone;
  }
  select.onchange = () => {
    input.value = currencies[select.value].amount;
    form.querySelector('.selection').innerHTML = select.value + flag(select.value) + icon('down');
    update();
  };
  input.oninput = update;
  update();
  form.onsubmit = (e) => {
    e.preventDefault();
    const amount = Number(input.value);
    const places = decimals(select.value);
    if (
      !/^\d+(\.\d{1,2})?$/.test(input.value) ||
      !amount ||
      amount > 99999999 ||
      (!places && input.value.includes('.'))
    ) {
      form.querySelector('[role=alert]').textContent = places
        ? 'Enter a positive amount up to 99,999,999.'
        : 'Use a positive whole amount up to 99,999,999.';
      return;
    }
    selected = person;
    chatDraft = null;
    start('send', select.value, null, null, { person, amount });
  };
}
function deliver(q) {
  if (q.kind !== 'send' || q.outcome !== 'approved' || q.link) return;
  q.link = {
    id: crypto.randomUUID(),
    expires: Date.now() + 7 * 86400000,
    recipient: phoneKey(q.phone),
    state: 'pending',
  };
  inbox(q);
}
function inbox(q) {
  stage.className = 'conversation inbox';
  stage.innerHTML = `<header>${brand}<span class="tag">WhatsApp</span></header>
 <div class="thread">
 <div class="perspective">${avatar(q.person)}<span>${q.recipient}’s inbox<small>${q.phone}</small></span></div>
 <div class="bubble incoming"><div class="quote">${coin(q.from)}<b>Payment from ${sender.name}</b></div>
 <p>${markedAmount(q.amount, q.from)} for ${q.phone}</p>
 <a href="#claim/${q.link.id}" data-action="open-link">${q.link.state === 'claimed' ? 'View payment' : 'Open payment'} ${icon('next')}</a></div>
 <small>Demo link · ${q.link.state === 'claimed' ? 'Already claimed' : expiredLink(q) ? 'Expired' : 'Valid for seven days'}</small></div>
 <button class="cta" data-action="sender">View sender’s chat</button>
 <button class="back" data-action="compose">New payment</button>`;
  stage.querySelector('a').focus({ preventScroll: true });
}
function senderChat(q) {
  stage.className = 'conversation';
  stage.innerHTML = `<header>${brand}<span class="tag">WhatsApp</span></header>
 <div class="thread"><div class="day">${sender.name} · ${sender.phone}</div>
 <div class="bubble sent">Send ${markedAmount(q.amount, q.from)} to ${q.phone}</div>
 <div class="bubble incoming">${expiredLink(q) ? 'Payment link expired for' : q.link.state === 'claimed' ? 'Payment claimed by' : 'Payment link sent to'} ${q.recipient}.${expiredLink(q) ? ' Your balance is restored.' : q.link.state === 'pending' ? ' Waiting for the recipient.' : ''}</div></div>
 <button class="cta" data-action="inbox">View recipient’s inbox</button>
 <button class="back" data-action="compose">New payment</button>`;
}
function claim(q, accept = false) {
  const link = q.link;
  if (!link || phoneKey(currentContact().phone) !== link.recipient) return;
  const already = link.state === 'claimed';
  if (!already && link.expires <= Date.now()) link.state = 'expired';
  if (accept && link.state === 'pending') link.state = 'claimed';
  const pending = link.state === 'pending';
  const title = pending
    ? 'Payment from ' + sender.name
    : already
      ? 'Already claimed'
      : link.state === 'expired'
        ? 'Link expired'
        : 'Payment received';
  stage.className = 'claim';
  stage.innerHTML = `<header>${brand}<span class="tag">Recipient</span></header>
 <div class="claim-body">${band(q.from)}<h1 tabindex="-1">${title}</h1>
 ${figure(q.from, q.amount)}<strong>${q.from}${flag(q.from)}</strong></div>
 <div class="facts">${row('From', sender.phone)}${row('To', q.phone)}${row('Wallet', q.recipient)}</div>
 <p class="disclaimer">Simulated claim · No funds moved</p>
 <button class="cta" data-action="${pending ? 'claim' : 'sender'}">${pending ? 'Claim in my wallet' : 'View sender’s chat'}</button>
 <button class="back" data-action="inbox">Back to WhatsApp</button>`;
  reveal();
  stage.querySelector('h1').focus({ preventScroll: true });
}
document.addEventListener('click', (e) => {
  const button = e.target.closest('[data-action]');
  if (!button) return;
  const { action, value } = button.dataset;
  switch (action) {
    case 'compose':
      compose();
      break;
    case 'contacts': {
      const entry = button.closest('.composer')?.querySelector('.entry');
      chatDraft = entry
        ? {
            ...chatDraft,
            amount: entry.querySelector('input').value,
            currency: entry.querySelector('select').value,
          }
        : null;
      contacts();
      break;
    }
    case 'select':
      selectPerson(people.get(value));
      break;
    case 'photo':
      editPhoto(people.get(value));
      break;
    case 'forget':
      if (people.get(value).saved) savePhoto(people.get(value), null);
      else contacts();
      break;
    case 'deliver':
      deliver(request);
      break;
    case 'open-link':
      e.preventDefault();
      claim(request);
      break;
    case 'claim':
      claim(request, true);
      break;
    case 'sender':
      senderChat(request);
      break;
    case 'inbox':
      inbox(request);
      break;
  }
});

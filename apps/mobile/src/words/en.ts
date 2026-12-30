import type { RadioProblem } from '../radio-problem';

/** A title and the line under it. */
export type Pair = readonly [title: string, line: string];
/** Somebody who may not have told Pasillo their name yet. */
type Someone = { readonly name: string | null; readonly phoneEnding: string };

const who = ({ name, phoneEnding }: Someone) => name ?? `the phone ending ${phoneEnding}`;
const waiting = 'Waiting for your approval';
const unsent = 'Nothing has been sent yet.';
const confirming = 'Waiting for the payment to be confirmed. You can close this.';

/** Every word this phone shows, except what the server sends. */
export const en = {
  /** Between the whole number and the cents. */
  decimal: '.' as '.' | ',',
  oneMoment: 'One moment.',
  tryAgain: 'Try again',
  checkConnection: 'Check your connection and try again.',
  failed: 'That did not work. Check your connection and try again.',
  broken: ['Something went wrong', 'Look at your history before you send again.'] as Pair,
  nothingSent: 'That did not work. Nothing was sent. Try again.',
  close: 'Close',
  cancel: 'Cancel',
  done: 'Done',
  next: 'Next',
  back: 'Back',
  openSettings: 'Open Settings',
  approve: 'Review and approve',
  reopen: 'Open approval again',
  noneOfThese: 'None of these',
  you: 'You',
  moveMagnet: 'Move the magnet a little farther away.',
  currencies: { USD: 'US dollars', EUR: 'Euros' },
  deleteKey: 'Delete',

  connect: {
    opening: 'Opening your wallet',
    unreachable: 'We could not reach Pasillo',
    title: 'Connect your wallet',
    again: 'Connect again',
    line: 'Get a code in WhatsApp and enter it here.',
    getCode: 'Get a code in WhatsApp',
    code: 'Code from WhatsApp',
    connect: 'Connect',
    connecting: 'Connecting',
    problems: {
      code: 'That code did not work. Ask for a new one in WhatsApp.',
      network: 'We could not reach Pasillo. Check your connection and try again.',
      whatsapp: (message: string) =>
        `We could not open WhatsApp. Send "${message}" to Pasillo there.`,
    },
  },

  account: {
    open: 'Account',
    title: 'Your wallet',
    line: 'Signing out leaves your money where it is. You come back with a code from WhatsApp.',
    privacy: 'Privacy and your data',
    signOut: 'Sign out',
    signingOut: 'Signing out',
  },

  home: {
    title: ['Hold two phones together', 'Money passes between them.'] as Pair,
    have: (amounts: readonly string[]) => `You have ${amounts.join(' and ')}.`,
    noBalance: 'Your balance is not available right now.',
    send: 'Send',
    receive: 'Receive',
    split: 'Split a bill',
    history: 'History',
  },

  nearby: {
    howMuch: 'How much?',
    notEnough: 'Not enough',
    crowded: ['Too many phones are close', 'Move away from the others to continue.'] as Pair,
    looking: ['Bring the phones together', 'Top edge to top edge. They choose Receive.'] as Pair,
    found: ['Found a phone', 'Keep the phones together.'] as Pair,
    isThis: (person: Someone): Pair => [
      `Is this ${who(person)}?`,
      'Which number is on their phone?',
    ],
    notReady: [
      'Not ready yet',
      'We could not open the review. Nothing was sent. Try again.',
    ] as Pair,
    review: (amount: string, person: Someone): Pair => [
      `Send ${amount} to ${who(person)}?`,
      person.name
        ? `Phone ending ${person.phoneEnding}. You approve it next.`
        : 'You approve on the next screen.',
    ],
    approving: ['Approve to send', unsent] as Pair,
    waiting: [waiting, 'If you approved, this will update by itself.'] as Pair,
    approved: ['Approved', confirming] as Pair,
    leaving: 'There it goes',
    arriving: 'Here it comes',
    sent: (amount: string, person: Someone): Pair => [
      `Sent ${amount}`,
      `To ${who(person)}. You can move apart.`,
    ],
    opening: 'Getting ready',
    ready: ['Ready to receive', 'Phones beside you can see this for a minute.'] as Pair,
    show: ['Show them this number', 'They choose it on their phone.'] as Pair,
    matched: ['Same number on both', 'They are reviewing. Nothing is sent yet.'] as Pair,
    reviewing: (amount: string): Pair => [`They are reviewing ${amount}`, unsent],
    theyApproved: ['They approved', confirming] as Pair,
    received: (amount: string): Pair => [`You received ${amount}`, 'You can move apart.'],
    yourNumber: (digits: string) => `Your number is ${digits}`,
    sameNumber: (digits: string) => `Same number on both phones, ${digits}`,
    cancelPayment: 'Cancel payment',
    stopWaiting: 'Stop waiting',
    startAgain: 'Start again',
    nothing: { sender: 'Nothing was sent', receiver: 'Nothing was received' },
    why: {
      number_mismatch: 'The numbers did not match, so this may not be the person beside you.',
      expired: 'Time ran out. You can start again.',
      left: 'The other phone stopped.',
      cancelled: 'You stopped.',
      not_approved: 'The payment was not approved.',
      failed: 'We could not connect the phones. Check your connection and try again.',
    },
    radio: {
      off: ['Turn on Bluetooth', 'Pasillo needs it to find the phone beside yours.'],
      denied: [
        'Allow Bluetooth',
        'Pasillo needs it to find the phone beside yours. Allow it in Settings.',
      ],
      location_off: [
        'Turn on location',
        'This version of Android needs it on to find phones nearby. Pasillo does not read where you are.',
      ],
      failed: ['Bluetooth did not start', 'Nothing was sent. Try again in a moment.'],
      cannot_receive: [
        'This phone cannot receive this way',
        'It can still send to someone beside you. To receive, share your number in WhatsApp.',
      ],
      unsupported: [
        'This phone cannot do this',
        'It has no Bluetooth that Pasillo can use. You can still send from WhatsApp.',
      ],
    } as Record<RadioProblem, Pair>,
  },

  bill: {
    scan: 'Scan the bill',
    noCamera: 'Pasillo cannot use the camera. Choose a photo, or type the total.',
    joinFriend: "Join a friend's table",
    photos: 'Photos',
    choosePhoto: 'Choose a photo',
    takePhoto: 'Take the photo',
    type: 'Type it',
    typeTotal: 'Type the total',
    reading: 'Reading the bill',
    noPrices: 'We could not find any prices. Move closer, with more light.',
    unreadable: 'We could not read that photo. Take another, or type the total.',
    foreign: (currency: string) => `That bill is in ${currency}. Pasillo splits dollars and euros.`,
    howMuch: 'How much was it?',
    checkLines: (sum: string, total: string): Pair => [
      'Check the lines',
      `They add up to ${sum}. The bill says ${total}.`,
    ],
    looksRight: ['Does this look right?', 'Compare it with the paper.'] as Pair,
    whichCurrency: ['Which currency is it?', 'The bill does not say.'] as Pair,
    name: 'Name',
    priceOf: (item: string) => `Price of ${item}`,
    remove: (item: string) => `Remove ${item}`,
    somethingElse: 'Something else',
    addLine: 'Add a line',
    extras: { taxCents: 'Tax', tipCents: 'Tip', feesCents: 'Fees', discountCents: 'Discount' },
    taxAndExtras: 'Tax and extras',
    total: 'Total',
    totalIs: (amount: string) => `The total is ${amount}`,
    right: 'It is right',
    split: (amount: string) => `Split ${amount}`,
    another: 'Take another photo',
    /** What a list calls a bill that nobody named. */
    unnamed: 'Shared bill',
    /** The one line of a bill that somebody typed. */
    everything: 'Everything',
  },

  table: {
    opening: 'Opening your table',
    openingBill: 'Opening your bill',
    notOpened: 'We could not open your table',
    billNotOpened: 'We could not open it',
    number: (number: number) => `Table ${number}`,
    hold: 'Hold their phone to yours. They choose this number.',
    closed: ['The table is closed', 'Nobody else can join. You can still split it.'] as Pair,
    showCode: 'Show a code',
    addByNumber: 'Add by number',
    splitBetween: (count: number) => `Split between ${count}`,
    waiting: 'Waiting for someone',
    later: ['Finish this later?', 'You can open it again from the first screen.'] as Pair,
    discard: 'Discard it',
    keep: 'Keep it',
    /** Why phones cannot be felt here. People still join with the code, the link or their number. */
    unfelt: {
      off: 'Bluetooth is off.',
      denied: 'Pasillo cannot use Bluetooth.',
      location_off: 'Location is off, so phones cannot be felt.',
      unsupported: 'This phone cannot feel others nearby.',
      cannot_receive: 'This phone cannot call others over.',
      failed: 'Phones cannot be felt right now.',
    } as Record<RadioProblem, string>,
    showCodeInstead: 'Show them the code.',
    askForLink: 'Ask them for the link.',
    byItem: 'By item',
    equally: 'Equally',
    /** The words around the amount that came back. */
    isBack: (asked: string): readonly [before: string, after: string] => [
      '',
      ` of ${asked} is back`,
    ],
    toSplit: (amount: string) => `${amount} to split`,
    left: (amount: string) => `${amount} left to split`,
    nobodyOwes: 'Nobody owes you',
    request: (amount: string) => `Request ${amount}`,
    asking: 'Asking everyone',
    stop: 'Stop asking',
    leaveOpen: 'Leave it open',
    reallyStop: [
      'Stop asking the others?',
      'Whoever has not paid can no longer pay their part here.',
    ] as Pair,
    keepAsking: 'Keep asking',
    whoHad: (item: string) => `Who had ${item}?`,
    everyoneHad: (item: string) => `Everyone had ${item}`,
    youHad: (item: string) => `You had ${item}`,
    had: (name: string, item: string) => `${name} had ${item}`,
    everyoneHadIt: 'Everyone had it',
    nobodyHadIt: 'Nobody had it',
    nobodyYet: 'Nobody yet',
    people: (count: number) => (count === 1 ? '1 person' : `${count} people`),
    yourPart: 'Your part',
    seat: {
      new: 'New to Pasillo',
      byNumber: 'Added by phone number',
      seated: 'At the table',
      tapToSend: 'Tap to send it on WhatsApp',
      asked: 'Asked',
      submitted: 'On its way',
      paid: 'Paid',
      paidNew: 'Paid. New to Pasillo',
      cash: 'Paid you in cash',
      stopped: 'Did not pay',
    },
    square: (back: string, title: string | null): Pair => [
      'All square.',
      `${back} is back${title ? ' from ' + title : ''}.`,
    ],
    whoPaid: 'See who paid',
    invite: [
      'Invite someone',
      'Point any camera at this code. It opens WhatsApp and seats them.',
    ] as Pair,
    codeOpens: 'Code that opens WhatsApp',
    sendLink: 'Send the link on WhatsApp',
    invitation: (title: string | null, url: string) =>
      `${title ? `Join me for ${title}. ` : ''}Open this in WhatsApp to sit at my table: ${url}`,
    addPerson: [
      'Add by phone number',
      'Start with the country code. They get their share on WhatsApp.',
    ] as Pair,
    theirName: 'Their name',
    theirPhone: 'Their phone number',
    add: 'Add to the table',
    askedFor: (share: string) => `Asked for ${share}.`,
    numberEnds: (ending: string) => `Their number ends in ${ending}.`,
    removePerson: 'Remove from the table',
    sendIt: 'Send it on WhatsApp',
    paidCash: 'They paid me in cash',
    reallyCash: (name: string, share: string): Pair => [
      `Did ${name} pay you in cash?`,
      `Pasillo stops asking for ${share}.`,
    ],
    notYet: 'Not yet',
    yesCash: 'Yes, in cash',
    refused: {
      SPLIT_CHANGED: 'Something changed at the table. Look at the list and ask again.',
      ITEMS_OPEN: 'Some of it still needs a person.',
      NOBODY_SEATED: 'Nobody else is at the table yet.',
      TABLE_FULL: 'The table is full.',
      SPLIT_IN_PAYMENT: 'They are paying right now, so this has to wait.',
      WALLET_NOT_LINKED: 'Open your own wallet first.',
      INVALID_REQUEST: 'That phone number does not look right.',
    },
  },

  guest: {
    searching: [
      'Hold your phone to theirs',
      'Top edge to top edge, while they show the table.',
    ] as Pair,
    found: ['Found a table', 'Keep the phones close.'] as Pair,
    checking: 'Checking the number',
    join: (host: string): Pair => [`Join ${host}'s table?`, `Which number is on ${host}'s phone?`],
    seated: (host: string, title: string | null): Pair => [
      `You're at ${host}'s table`,
      `Your share${title ? ' of ' + title : ''} comes here.`,
    ],
    share: (amount: string) => `Your share is ${amount}`,
    paidBy: (host: string) => `${host} paid the bill.`,
    approving: (amount: string, host: string): Pair => [
      waiting,
      `${amount} goes to ${host} once you approve.`,
    ],
    onItsWay: (amount: string, host: string): Pair => [
      'On its way',
      `${amount} is on its way to ${host}.`,
    ],
    settled: (amount: string, host: string): Pair => [
      "You're settled",
      `${amount} went to ${host}.`,
    ],
    settledCash: (host: string): Pair => ["You're settled", `${host} says you paid in cash.`],
    notAsked: (host: string): Pair => [
      'Nothing to pay',
      `${host} is not asking for this any more.`,
    ],
    closed: (host: string): Pair => ['Nothing to pay', `${host} closed the table.`],
    stopped: {
      number_mismatch: [
        'Not the same number',
        'Ask them for their code, or to add you by phone number.',
      ] as Pair,
      gone: ['This table is closed', 'Ask them to open it again.'] as Pair,
      failed: ['We could not join', 'Check your connection and try again.'] as Pair,
    },
    more: (count: number) => `and ${count} more`,
    notNow: 'Not now',
    ownTable: 'Start your own table',
  },

  history: {
    tabs: { all: 'All', in: 'In', out: 'Out', split: 'Splits' },
    notOpened: 'We could not open your history.',
    empty: 'Nothing here yet.',
    export: 'Export for a spreadsheet',
    preparing: 'Preparing the file',
    file: 'Pasillo history',
    youGot: 'You got',
    rate: 'Exchange rate',
    fee: 'Fee',
    isBack: (asked: string) => `of ${asked} is back.`,
    paidAt: (when: string) => `Paid ${when}`,
    openTable: 'Open the table',
    openReceipt: 'Open the receipt',
  },
};
export type Words = typeof en;

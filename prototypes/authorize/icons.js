const paths = {
  home: 'M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z',
  activity: 'M4 10a8.4 8.4 0 1 1 1 6M3 5v5h5M12 7v5l3 2',
  merchant: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h4M21 14v1M14 18v3h3M21 20v1',
  moneygram: 'M2 5h20v14H2zM15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0M5.5 12h.1M18.5 12h.1',
  tools: 'M3.5 3.5h6.3v6.3H3.5zM14.2 3.5h6.3v6.3h-6.3zM3.5 14.2h6.3v6.3H3.5zM14.5 17.5h6m-3-3v6',
  plus: 'M12 3v18M3 12h18',
  forward: 'M2 12h19m-7-7 7 7-7 7',
  exchange: 'M9 3v17l-5-5M15 21V4l5 5',
  back: 'M21 12H3m7-7-7 7 7 7',
  shield: 'M12 2 3.5 5v6q0 7 8.5 11 8.5-4 8.5-11V5ZM8 11l3 3 5-5',
  savings: 'M3 18 9 12l4 4 8-10M14 6h7v7',
  wallet: 'M20 8H5a2 2 0 0 1 0-4h13v4M3 6v12a2 2 0 0 0 2 2h15V8m0 4h-5v4h5',
  abroad: 'M21 12a9 9 0 1 0-18 0 9 9 0 1 0 18 0M3 12h18M12 3q-8 9 0 18 8-9 0-18',

  send: 'M6 18 18 6M7 6h11v11',
  swap: 'M4 8h16l-4-4 M20 16H4l4 4',
  withdraw: 'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  reset: 'M3 5v5h5M3.4 10a9 9 0 1 1 1.7 8',
  bank: 'M2 9 12 3l10 6H2Zm3 3v6m5-6v6m4-6v6m5-6v6M3 21h18',
  timer: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  down: 'm6 9 6 6 6-6',
  next: 'm9 6 6 6-6 6',
  check: 'm4 12 5 5L20 6',
  close: 'm6 6 12 12M18 6 6 18',
  more: 'M5 12h.1m6.85 0h.1m6.85 0h.1',
  xlm: 'M4 12a8 8 0 0 1 13-6.3M20 12a8 8 0 0 1-13 6.3M2 13l20-10M2 21 22 11',
  receipt: 'M5 3h14v18l-3.500-2.200L12 21l-3.500-2.200L5 21ZM9 8h6M9 12.500h6',
  chat: 'M3 21l1.65 -3.8a9 9 0 1 1 3.4 2.9l-5.05 .9 M9 10a.5 .5 0 0 0 1 0v-1a.5 .5 0 0 0 -1 0v1a5 5 0 0 0 5 5h1a.5 .5 0 0 0 0 -1h-1a.5 .5 0 0 0 0 1',
};
globalThis.icon = function icon(name) {
  return `<svg class="icon i-${name}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="${name === 'more' ? 3.4 : 1.75}" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
};

import type { Lang } from './api';
import { messagingNumber } from './messages';
import { phoneApp } from './phone-app';
import { createAccount, type Page } from './session';

declare const pages: Record<Lang, Page>;
declare const marks: (text: string) => string;

const params = new URLSearchParams(location.search);
const asked = params.get('lang') as Lang;
const lang = Object.hasOwn(pages, asked) ? asked : 'es';
const app = phoneApp();
if (app) {
  const { style } = document.documentElement;
  // Not every Android web view knows how much of the screen the system covers.
  for (const edge of ['top', 'bottom'])
    style.setProperty(`--safe-${edge}`, `${Number(params.get(edge)) || 0}px`);
  const dialog = document.querySelector<HTMLDialogElement>('#account')!;
  dialog.dataset.phone = '';
  dialog.addEventListener('cancel', (event) => event.preventDefault());
  // React listens below this, so a link has its final address by now.
  document.addEventListener('click', (event) => {
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
    if (!link) return;
    event.preventDefault();
    app.tell({ type: 'open', url: link.href });
  });
  createAccount(dialog, marks, messagingNumber(), app)('home', lang, pages[lang]);
} else location.replace('/wallet/?lang=' + lang);

import { createElement, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { HeroDemo, LaunchSections, PasilloMark } from '@stellar-whatsapp/ui/landing';
import type { content } from '../content';
import { createAccount } from './session';
import { messageUrl, messagingNumber, messengerQr } from './messages';

function mountHighlights(page: HTMLElement, copy: (typeof content)[string]) {
  function mount(element: Element, child: ReactElement) {
    const root = createRoot(element);
    root.render(child);
    return root;
  }
  const roots = [
    ...Array.from(page.querySelectorAll('.logo'), (logo) =>
      mount(logo, createElement(PasilloMark))
    ),
    mount(
      page.querySelector('.draft')!,
      createElement(HeroDemo, { copy, draft: copy.entry.send.text })
    ),
    mount(
      page.querySelector('.launch')!,
      createElement(LaunchSections, { copy, media: '/wallet/media' })
    ),
  ];
  return () => roots.forEach((root) => root.unmount());
}

Object.assign(window, { createAccount, messageUrl, messagingNumber, messengerQr, mountHighlights });

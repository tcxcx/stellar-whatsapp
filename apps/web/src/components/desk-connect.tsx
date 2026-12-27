'use client';

import {
  getLocaleBundle,
  LOCALE_CATALOG,
  SUPPORTED_LANGUAGE_CODES,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';
import { BrandLogo } from '@stellar-whatsapp/ui';
import { ArrowUpRight, ArrowRight, Globe, LockKeyhole, LoaderCircle } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { deskCopy } from '@/lib/desk-copy';
import { buildLocaleCookieHeader } from '@/lib/locale';
import styles from './desk-connect.module.css';
import { notifySessionChange } from './use-desk';

interface ConnectProps {
  readonly language: SupportedLanguageCode;
  readonly number?: string;
  readonly state: 'signed-out' | 'denied' | 'unavailable' | 'signing-out' | 'sign-out-failed';
  readonly onSignOut?: () => Promise<void>;
}

function changeLanguage(next: string) {
  const selected = SUPPORTED_LANGUAGE_CODES.find((lang) => lang === next);
  if (!selected) return;
  document.cookie = buildLocaleCookieHeader(selected);
  const url = new URL(window.location.href);
  url.searchParams.set('lang', selected);
  window.location.replace(url);
}

export function DeskConnect({ language, number, state, onSignOut }: ConnectProps) {
  const [code, setCode] = useState('');
  const [progress, setProgress] = useState<'idle' | 'busy' | 'invalid' | 'denied' | 'unavailable'>(
    state === 'denied' ? 'denied' : 'idle'
  );
  const copy = deskCopy[language];
  const {
    messages: { web },
    dir,
  } = getLocaleBundle(language, 'en');
  const destination = number?.trim().replace(/^\+/, '');
  const draft = 'Pasillo login ' + language;
  const href =
    destination && /^[1-9]\d{6,14}$/.test(destination)
      ? 'https://wa.me/' + destination + '?text=' + encodeURIComponent(draft)
      : null;
  const busy = progress === 'busy';
  const signingOut = state === 'signing-out' || state === 'sign-out-failed';
  const valid = /^[0-9A-F]{16}$/.test(code);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || busy) return;
    setProgress('busy');
    try {
      const res = await fetch('/api/desk-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      if (res.ok) {
        notifySessionChange();
        window.location.reload();
        return;
      }
      setProgress(
        res.status === 403
          ? 'denied'
          : res.status === 401 || res.status === 400
            ? 'invalid'
            : 'unavailable'
      );
    } catch {
      setProgress('unavailable');
    }
    setCode('');
  }
  return (
    <main className={styles.page} dir={dir} lang={language}>
      <header className={styles.bar}>
        <a href={'/about?lang=' + language}>
          <img src="/brand/pasillo.svg" width="150" height="62" alt="Pasillo" />
        </a>
        <label className={styles.lang}>
          <Globe size={16} aria-hidden="true" />
          <select
            aria-label={web.languageLabel}
            value={language}
            onChange={(event) => changeLanguage(event.target.value)}
          >
            {SUPPORTED_LANGUAGE_CODES.map((lang) => (
              <option key={lang} value={lang}>
                {LOCALE_CATALOG[lang].nativeName}
              </option>
            ))}
          </select>
        </label>
      </header>
      <section className={styles.panel}>
        <div className={styles.headline}>
          <LockKeyhole aria-hidden="true" size={16} />
          {web.headerTitle}
        </div>
        <h1>{signingOut ? copy.signOut : copy.title}</h1>
        {signingOut ? (
          <button
            className={styles.submit}
            type="button"
            disabled={state === 'signing-out'}
            onClick={() => void onSignOut?.()}
          >
            {state === 'signing-out' ? (
              <LoaderCircle className={styles.spinner} size={22} aria-label={copy.signOut} />
            ) : (
              copy.retry
            )}
          </button>
        ) : state === 'unavailable' ? (
          <>
            <p role="alert">{copy.unavailable}</p>
            <button
              type="button"
              className={styles.submit}
              onClick={() => window.location.reload()}
            >
              {copy.retry}
            </button>
          </>
        ) : (
          <>
            <p>{copy.steps}</p>
            {href ? (
              <a href={href} target="_blank" rel="noopener noreferrer" className={styles.whatsapp}>
                <BrandLogo id="whatsapp" size={22} title="WhatsApp" />
                {copy.request}
                <ArrowUpRight size={18} aria-hidden="true" />
              </a>
            ) : (
              <code dir="ltr" className={styles.whatsapp}>
                {draft}
              </code>
            )}
            <form onSubmit={submit} className={styles.form}>
              <label htmlFor="otp">{copy.code}</label>
              <input
                id="otp"
                className={styles.code}
                dir="ltr"
                value={code}
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                onChange={(event) => {
                  setCode(
                    event.target.value
                      .toUpperCase()
                      .replace(/[\s*-]/g, '')
                      .slice(0, 16)
                  );
                  setProgress('idle');
                }}
                onPaste={(event) => {
                  const pasted = event.clipboardData.getData('text').match(/\b[\dA-Fa-f]{16}\b/);
                  if (pasted) {
                    event.preventDefault();
                    setCode(pasted[0]!.toUpperCase());
                    setProgress('idle');
                  }
                }}
                aria-describedby="code-hint"
                aria-invalid={progress === 'invalid'}
                disabled={busy}
                required
              />
              <p id="code-hint" className={styles.hint}>
                {copy.privacy}
              </p>
              {progress !== 'idle' && !busy && (
                <p role="alert" className={styles.error}>
                  {copy[progress]}
                </p>
              )}
              <button type="submit" disabled={!valid || busy} className={styles.submit}>
                {busy ? (
                  <LoaderCircle className={styles.spinner} size={21} aria-label={web.chatRunning} />
                ) : (
                  <>
                    {copy.signIn}
                    <ArrowRight size={19} aria-hidden="true" />
                  </>
                )}
              </button>
            </form>
          </>
        )}
      </section>
    </main>
  );
}

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type FormEvent,
  type ButtonHTMLAttributes,
} from 'react';
import { UiSpecRenderer } from '@stellar-whatsapp/ui/json-render';
import type { MerchantHistoryQuery } from '@stellar-whatsapp/intelligence';
import type {
  WalletView,
  WalletAction,
  WalletQuote,
  WalletCharge,
} from '../../../apps/api/src/wallet/contract';
import {
  toWalletUrl,
  type WalletApi,
  type Incoming,
  type CommandResult,
  type HistoryFilter,
} from './api';
import { labels } from './i18n';
import { messageUrl } from './messages';
import type { PhoneApp } from './phone-app';
import { formatMoneyWithoutCode, moneyLocale } from '../../../packages/i18n/src/money';
import { money } from './money';

export { money };
export type { WalletView, WalletAction, WalletQuote, WalletCharge };
export type Tab = 'home' | 'activity' | 'merchant' | 'cash' | 'more';
export type Screen =
  | {
      name:
        | Exclude<Tab, 'merchant' | 'activity'>
        | 'balances'
        | 'addresses'
        | 'weekly'
        | 'rate'
        | 'links'
        | 'contacts'
        | 'addContact'
        | 'code'
        | 'charge'
        | 'reports'
        | 'webhooks'
        | 'swap'
        | 'alerts'
        | 'security'
        | 'deleteAccount'
        | 'support'
        | 'limits'
        | 'permissions'
        | 'newPermission'
        | 'approvals'
        | 'savings';
    }
  | { name: 'send' | 'request'; phone?: string }
  | { name: 'activity'; pages?: string[]; filter?: HistoryFilter }
  | { name: 'cashHistory'; pages?: string[] }
  | { name: 'receipt'; id: string }
  | { name: 'splitBill'; id?: string }
  | { name: 'payment'; incoming: Incoming }
  | { name: 'quote'; quote: WalletQuote }
  | { name: 'merchant'; query?: MerchantHistoryQuery; previous?: string[] }
  | { name: 'chargeDetails' | 'cashDetails'; id: string }
  | { name: 'refund'; id: string }
  | { name: 'claimStatus'; id: string; status: 'submitted' | 'confirmed' }
  | { name: 'permission' | 'approval'; id: string };

export interface Localized extends ReturnType<typeof labels> {
  marks: (copy: string) => string;
  contact: string | null | undefined;
  entries: Record<string, { text: string }>;
}
export const LocaleContext = createContext<Localized>(null!);
export const useLocale = () => useContext(LocaleContext);

export type CommandHandler = (
  action: WalletAction,
  after?: (result: CommandResult) => void,
  login?: CommandResult['cashLogin'],
  resetLogin?: () => void
) => Promise<void>;
export interface WalletState {
  app: PhoneApp | null;
  view: WalletView;
  api: WalletApi;
  screen: Screen;
  selected: string | null;
  setSelected: (currency: string | null) => void;
  go: (screen: Screen, replace?: boolean) => void;
  back: () => void;
  tab: (tab: Tab) => void;
  submit: CommandHandler;
  busy: boolean;
  task: (run: () => Promise<void>) => Promise<void>;
  logout: () => void;
  logoutEverywhere: () => void;
  alert: (message: string) => void;
  remember: (id: string) => void;
}
export const WalletContext = createContext<WalletState>(null!);
export const useWallet = () => useContext(WalletContext);

export function useOpenBill() {
  const { app, go } = useWallet();
  return (id?: string) => {
    if (app) app.tell({ type: 'split', splitId: id ?? null });
    else go({ name: 'splitBill', id });
  };
}

export function useWalletPage<Q, T>(read: (query: Q) => Promise<T>, query: Q | undefined) {
  const { view } = useWallet();
  const { auth, t } = useLocale();
  const [result, setResult] = useState<{ view: WalletView; query: Q; page: T | null }>();
  const [revision, retry] = useState(0);
  useEffect(() => {
    if (query === undefined) return;
    let active = true;
    void read(query).then(
      (page) => {
        if (active) setResult({ view, query, page });
      },
      () => {
        if (active) setResult({ view, query, page: null });
      }
    );
    return () => {
      active = false;
    };
  }, [read, view, query, revision]);
  if (query === undefined) return {};
  if (!result || result.query !== query) return { feedback: <p role="status">{auth.loading}</p> };
  if (!result.page)
    return {
      feedback: (
        <>
          <p role="alert">{t('historyUnavailable')}</p>
          <Action
            subtle
            onClick={() => {
              setResult(undefined);
              retry((n) => n + 1);
            }}
          >
            {auth.retry}
          </Action>
        </>
      ),
    };
  return { page: result.page, refreshing: result.view !== view };
}

export function PageControls({
  pages = [],
  next,
  change,
  disabled,
}: {
  pages?: string[];
  next?: string | null;
  change: (pages: string[]) => void;
  disabled?: boolean;
}) {
  const { t } = useLocale();
  if (!pages.length && !next) return null;
  return (
    <div className="w-charge-nav">
      {pages.length > 0 && (
        <Action subtle disabled={disabled} onClick={() => change(pages.slice(0, -1))}>
          <Icon name="back" />
          {t('newerCharges')}
        </Action>
      )}
      {next && (
        <Action subtle disabled={disabled} onClick={() => change([...pages, next])}>
          {t('olderCharges')}
          <Icon name="next" />
        </Action>
      )}
    </div>
  );
}

type SymbolName =
  | 'home'
  | 'wallet'
  | 'activity'
  | 'moneygram'
  | 'merchant'
  | 'tools'
  | 'plus'
  | 'forward'
  | 'exchange'
  | 'back'
  | 'shield'
  | 'savings'
  | 'abroad'
  | 'send'
  | 'swap'
  | 'withdraw'
  | 'reset'
  | 'bank'
  | 'timer'
  | 'down'
  | 'next'
  | 'check'
  | 'close'
  | 'more'
  | 'receipt'
  | 'chat';
declare const icon: (name: SymbolName) => string;
declare const walletArt: Record<string, { note: string; preview: string; flag: string | null }>;
declare const flight: {
  mark: () => string;
  pose: (svg: SVGElement, t: number, beat: number) => void;
  ease: (t: number, from: number, to: number) => number;
};
declare const lessMotion: () => boolean;

export function Icon({ name }: { name: SymbolName }) {
  return (
    <span aria-hidden="true" className="glyph" dangerouslySetInnerHTML={{ __html: icon(name) }} />
  );
}
export function BrandText({ text }: { text: string }) {
  const { marks } = useLocale();
  return (
    <span
      dangerouslySetInnerHTML={{
        __html: marks(
          text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        ),
      }}
    />
  );
}
export function Bird({ fly = false }: { fly?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [mark] = useState(flight.mark);
  useEffect(() => {
    const svg = ref.current?.querySelector('svg');
    if (!svg || !fly || lessMotion()) return;
    const start = performance.now();
    let frame = 0;
    function pulse(now: number) {
      const t = lessMotion() ? 1 : Math.min(1, (now - start) / 1400);
      const beat =
        Math.sin((t - 0.45) * Math.PI * 12) *
        flight.ease(t, 0.3, 0.5) *
        (1 - flight.ease(t, 0.7, 0.97));
      flight.pose(svg!, flight.ease(t, 0.19, 0.58), beat);
      if (t < 1) frame = requestAnimationFrame(pulse);
    }
    pulse(start);
    return () => cancelAnimationFrame(frame);
  }, [fly]);
  return (
    <span
      ref={ref}
      className={fly ? 'bird glide' : 'bird'}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: mark }}
    />
  );
}

export function useExpired(iso?: string | null) {
  const [deadline, reach] = useState('');
  useEffect(() => {
    if (!iso) return;
    const delay = Date.parse(iso) - Date.now();
    if (delay > 0 && delay < 2147483647) {
      const timeout = setTimeout(() => reach(iso), delay + 1);
      return () => clearTimeout(timeout);
    }
  }, [iso]);
  return !!iso && (deadline === iso || Date.parse(iso) <= Date.now());
}

export function hasArt(currency: string) {
  return Object.hasOwn(walletArt, currency);
}
export function Flag({ currency }: { currency: string }) {
  const flag = hasArt(currency) && walletArt[currency]?.flag;
  return flag ? <img src={flag} className="w-flag" alt="" /> : null;
}
export function Banknote({ currency }: { currency: string }) {
  const [started, setStarted] = useState(false);
  const mask = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = mask.current;
    if (!started || !canvas || lessMotion()) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width,
      h = canvas.height;
    const seeds = Array.from(
      { length: w * h },
      (_, i) => ((i % w) / w) * 0.51 + Math.random() * 0.4 + (i / (w * h)) * 0.09
    );
    let id = 0;
    const start = performance.now();
    function draw(now: number) {
      const progress = lessMotion() ? 1 : Math.min(1, (now - start) / 640);
      ctx!.clearRect(0, 0, w, h);
      if (progress >= 1) return;
      for (let i = 0; i < seeds.length; i++) {
        const delta = seeds[i]! - progress;
        if (delta < 0) continue;
        ctx!.fillStyle =
          delta < 0.017
            ? '#f6eaff'
            : delta < 0.04
              ? '#ac71ff'
              : delta < 0.079
                ? '#4f1db7'
                : '#140929';
        ctx!.fillRect(i % w, Math.floor(i / w), 1, 1);
      }
      id = requestAnimationFrame(draw);
    }
    draw(start);
    return () => cancelAnimationFrame(id);
  }, [started, currency]);
  if (!hasArt(currency)) return null;
  return (
    <span className="w-note" aria-hidden="true">
      <img alt="" src={walletArt[currency]!.note} onLoad={() => setStarted(true)} />
      <canvas ref={mask} width="72" height="36" />
    </span>
  );
}

export function Avatar({
  person,
}: {
  person: { name: string | null; avatarUrl: string | null; phone: string };
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const src = toWalletUrl(person.avatarUrl, location.origin, true);
  const initials = person.name
    ?.trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => Array.from(s)[0])
    .join('')
    .toUpperCase();
  return (
    <span className="w-avatar" aria-hidden="true">
      {src && broken !== src ? (
        <img alt="" src={src} referrerPolicy="no-referrer" onError={() => setBroken(src)} />
      ) : (
        initials || person.phone.slice(-2)
      )}
    </span>
  );
}

export function when(lang: string, at: string | number, dateOnly = false) {
  const date = new Date(at);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(
        lang,
        dateOnly
          ? { month: 'short', day: 'numeric', timeZone: 'UTC' }
          : { dateStyle: 'medium', timeStyle: 'short' }
      )
    : '';
}
export function Money({
  cents,
  currency = 'USD',
  plus = false,
  code = true,
}: {
  cents: number;
  currency?: string;
  plus?: boolean;
  code?: boolean;
}) {
  const { lang } = useLocale();
  return (
    <bdi className="w-value" dir="ltr">
      {plus && cents > 0 && '+'}
      {formatMoneyWithoutCode(cents, currency, lang)}
      {code && <small> {currency}</small>}
    </bdi>
  );
}

const deliveryLabels = {
  accepted: 'receiptAccepted',
  sent: 'receiptSent',
  delivered: 'receiptDelivered',
  read: 'receiptRead',
  failed: 'receiptFailed',
  deleted: 'receiptDeleted',
  unconfirmed: 'receiptUnconfirmed',
} as const;

export function ReceiptDelivery({ value }: { value?: keyof typeof deliveryLabels }) {
  const { t } = useLocale();
  if (!value) return null;
  return (
    <Row
      title={<BrandText text={t('whatsapp')} />}
      detail={<span role="status">{t(deliveryLabels[value])}</span>}
    />
  );
}

export function Status({ value, children }: { value: string; children?: ReactNode }) {
  const { description } = useLocale();
  return (
    <span className="w-status" data-status={value}>
      {children ?? description(value)}
    </span>
  );
}

export function Action({
  children,
  subtle,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { subtle?: boolean }) {
  const { busy } = useWallet();
  return (
    <button
      type="button"
      {...props}
      className={subtle ? 'w-secondary' : 'w-submit'}
      disabled={busy || props.disabled}
    >
      {children}
    </button>
  );
}
export function Group({ title, children }: { title?: ReactNode; children: ReactNode }) {
  return (
    <section className="w-group">
      {title && <h3>{title}</h3>}
      <div>{children}</div>
    </section>
  );
}
export function Row({
  title,
  detail,
  side,
  leading,
  open,
  selected,
}: {
  title: ReactNode;
  detail?: ReactNode;
  side?: ReactNode;
  leading?: ReactNode;
  open?: () => void;
  selected?: boolean;
}) {
  const children = (
    <>
      {leading}
      <span className="w-row-label">
        {title}
        {detail && <small>{detail}</small>}
      </span>
      {side}
      {open && <Icon name={selected ? 'check' : 'next'} />}
    </>
  );
  return open ? (
    <button type="button" className="w-row" aria-pressed={selected} onClick={open}>
      {children}
    </button>
  ) : (
    <div className="w-row">{children}</div>
  );
}

export function Metrics({ items }: { items: readonly [string, string][] }) {
  const { lang } = useLocale();
  return (
    <div className="w-metrics">
      <UiSpecRenderer
        locale={lang}
        spec={{
          version: '1.0',
          blocks: [
            { type: 'MetricGrid', items: items.map(([label, value]) => ({ label, value })) },
          ],
        }}
      />
    </div>
  );
}
export function Blank({ children }: { children?: ReactNode }) {
  const { t } = useLocale();
  return (
    <div className="w-blank">
      <Bird />
      <p>{children ?? t('noProvider')}</p>
    </div>
  );
}

export function Amount({
  currency,
  currencies,
  onCurrency,
  title,
  initial,
  artwork = currency,
  onEdit,
}: {
  artwork?: string;
  onEdit?: (value: string) => void;
  currency: string;
  currencies?: readonly string[];
  onCurrency?: (id: string) => void;
  title?: string;
  initial?: string;
}) {
  const { t, lang } = useLocale();
  return (
    <div className="w-amount">
      <Banknote key={artwork} currency={artwork} />
      <label htmlFor="wallet-amount">{title || t('amount')}</label>
      <div>
        <input
          id="wallet-amount"
          required
          inputMode="decimal"
          name="amount"
          defaultValue={initial}
          onChange={onEdit ? (e) => onEdit(e.target.value) : undefined}
          autoComplete="off"
          maxLength={16}
          dir="ltr"
          placeholder={(0).toLocaleString(moneyLocale(lang), { minimumFractionDigits: 2 })}
        />
        <Currency {...{ currency, currencies, onCurrency }} />
      </div>
    </div>
  );
}
export function Currency({
  currency,
  currencies,
  onCurrency,
}: {
  currency: string;
  currencies?: readonly string[];
  onCurrency?: (id: string) => void;
}) {
  const { t, lang, auth } = useLocale();
  const picker = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const label = (
    <>
      <bdi>{currency}</bdi>
      <Flag currency={currency} />
    </>
  );
  if (!onCurrency || !currencies || currencies.length < 2)
    return (
      <span className="w-currency" dir="ltr">
        {label}
      </span>
    );
  const names =
    expanded && typeof Intl.DisplayNames === 'function'
      ? new Intl.DisplayNames([lang], { type: 'currency' })
      : null;
  function open() {
    setExpanded(true);
    picker.current?.showModal();
  }
  return (
    <>
      <button
        type="button"
        dir="ltr"
        className="w-currency"
        aria-label={t('currency') + ' ' + currency}
        aria-haspopup="dialog"
        aria-expanded={expanded}
        onClick={open}
      >
        {label}
        <Icon name="down" />
      </button>
      <dialog
        className="w-picker"
        aria-label={t('currency')}
        ref={picker}
        onClose={() => setExpanded(false)}
        onClick={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
      >
        {expanded && (
          <div className="w-picker-panel">
            <div className="w-picker-title">
              <h3>{t('currency')}</h3>
              <button type="button" aria-label={auth.close} onClick={() => picker.current?.close()}>
                <Icon name="close" />
              </button>
            </div>
            <div
              className="w-currencies"
              onKeyDown={(e) => {
                const items = Array.from(e.currentTarget.querySelectorAll('button'));
                const i = items.indexOf(e.target as HTMLButtonElement);
                const index =
                  e.key === 'ArrowDown'
                    ? i + 1
                    : e.key === 'ArrowUp'
                      ? i - 1
                      : e.key === 'Home'
                        ? 0
                        : e.key === 'End'
                          ? items.length - 1
                          : null;
                if (index !== null) {
                  e.preventDefault();
                  items[(index + items.length) % items.length]?.focus();
                }
              }}
            >
              {currencies.map((code) => (
                <button
                  key={code}
                  type="button"
                  value={code}
                  autoFocus={code === currency}
                  aria-pressed={code === currency}
                  onClick={() => {
                    picker.current?.close();
                    onCurrency(code);
                  }}
                >
                  {hasArt(code) && (
                    <img className="w-print" src={walletArt[code]!.preview} alt="" />
                  )}
                  <span>
                    <bdi>{code}</bdi>
                    {/^[A-Z]{3}$/.test(code) && <small>{names?.of(code)}</small>}
                  </span>
                  {code === currency && <Icon name="check" />}
                  <Flag currency={code} />
                </button>
              ))}
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}

export function Form({
  children,
  submit,
  button,
  disabled = false,
}: {
  children: ReactNode;
  submit: (input: FormData) => void;
  button?: ReactNode;
  disabled?: boolean;
}) {
  const { busy } = useWallet();
  const { t } = useLocale();
  function perform(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!busy && !disabled) submit(new FormData(event.currentTarget));
  }
  return (
    <form onSubmit={perform} autoComplete="off" className="w-form">
      <fieldset disabled={busy}>{children}</fieldset>
      <Action type="submit" disabled={disabled}>
        {busy ? t('working') : (button ?? t('review'))}
      </Action>
    </form>
  );
}

export function Copy({
  value,
  label,
  autoFocus,
}: {
  value: string;
  label: string;
  autoFocus?: boolean;
}) {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timeout = setTimeout(() => setCopied(false), 2200);
    return () => clearTimeout(timeout);
  }, [copied]);
  return (
    <button
      className="w-secondary"
      type="button"
      autoFocus={autoFocus}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
        } catch {
          window.prompt(label, value);
        }
      }}
    >
      {copied && <Icon name="check" />}
      {copied ? t('copied') : label}
    </button>
  );
}
export function Share({ href, phone }: { href: string; phone?: string }) {
  const { t } = useLocale();
  const url = toWalletUrl(href);
  if (!url) return null;
  const wa = (phone && messageUrl(phone, url)) || 'https://wa.me/?text=' + encodeURIComponent(url);
  return (
    <div className="w-share">
      <a href={wa} target="_blank" rel="noopener noreferrer" className="w-submit">
        <BrandText text={t('share')} />
      </a>
      <Copy value={url} label={t('copyLink')} />
    </div>
  );
}
export function BrowserPasskey({ view }: { view: 'cash' | 'webhooks' }) {
  const { t, lang } = useLocale();
  return (
    <>
      <p>{t('browserPasskey')}</p>
      <a className="w-submit" href={`/wallet/?lang=${lang}&view=${view}`}>
        {t('continueInBrowser')}
      </a>
    </>
  );
}
export function Chat({ kind = 'menu' }: { kind?: string }) {
  const { entries, contact, auth } = useLocale();
  const text = entries[kind]?.text;
  const href = text && messageUrl(contact, text);
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className="w-secondary">
      <BrandText text={auth.continue} />
    </a>
  ) : null;
}

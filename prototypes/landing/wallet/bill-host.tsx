import { useState } from 'react';
import { activityText, fill } from '../../../packages/activity/src/text';
import { isolateLtr } from '../../../packages/i18n/src/locales';
import { progressOf } from '../../../packages/nearby/src/open-bill';
import {
  sharesOf,
  type HostView,
  type Picks,
  type SplitCommand,
} from '../../../packages/nearby/src/split';
import { ascii } from './api';
import { messengerQr } from './messages';
import {
  Action,
  Avatar,
  BrandText,
  Chat,
  Copy,
  Form,
  Group,
  Money,
  Row,
  Status,
  money,
  useExpired,
  useLocale,
  useWallet,
  when,
} from './ui';

type Props = { split: HostView; change: (command: SplitCommand) => Promise<boolean> };
type Person = HostView['seats'][number];

function useHostWords() {
  const { lang } = useLocale();
  const at = { en: 0, es: 1, pt: 2, ar: 3 }[lang];
  const words = (...copy: [string, string, string, string]) => copy[at]!;
  return {
    people: words('At the table', 'En la mesa', 'Na mesa', 'على الطاولة'),
    me: words('You', 'Tú', 'Você', 'أنت'),
    invite: words(
      'Invite with a QR code',
      'Invitar con código QR',
      'Convidar com QR Code',
      'دعوة برمز QR'
    ),
    join: words(
      'Scan and send the WhatsApp message to join.',
      'Escanea y envía el mensaje de WhatsApp para unirte.',
      'Escaneie e envie a mensagem no WhatsApp para participar.',
      'امسح الرمز وأرسل رسالة واتساب للانضمام.'
    ),
    add: words('Add someone', 'Agregar a alguien', 'Adicionar alguém', 'إضافة شخص'),
    equal: words('Equally', 'Por igual', 'Por igual', 'بالتساوي'),
    items: words('By item', 'Por artículo', 'Por item', 'حسب الصنف'),
    all: words('Everyone', 'Todos', 'Todos', 'الجميع'),
    left: words(
      '{0} left to assign',
      'Faltan {0} por asignar',
      'Faltam {0} para dividir',
      'تبقّى {0} للتوزيع'
    ),
    closed: words(
      'Invitations are closed.',
      'Ya no se puede invitar a nadie.',
      'Não é mais possível convidar.',
      'انتهت الدعوات.'
    ),
    ask: words('Request {0}', 'Pedir {0}', 'Pedir {0}', 'اطلب {0}'),
    cash: words(
      'Mark paid in cash',
      'Registrar pago en efectivo',
      'Marcar como pago em dinheiro',
      'تسجيل الدفع نقدًا'
    ),
    check: words(
      'Only confirm if you received this share outside Pasillo. This cancels the request.',
      'Confirma solo si recibiste esta parte fuera de Pasillo. Se cancelará la solicitud.',
      'Confirme apenas se recebeu esta parte fora do Pasillo. O pedido será cancelado.',
      'أكّد فقط إذا استلمت هذه الحصة خارج باسيو. سيُلغى الطلب.'
    ),
    discard: words('Discard bill', 'Descartar cuenta', 'Descartar conta', 'إلغاء الفاتورة'),
    stop: words(
      'Cancel unpaid requests',
      'Cancelar solicitudes pendientes',
      'Cancelar pedidos em aberto',
      'إلغاء الطلبات غير المدفوعة'
    ),
    keep: words('Keep open', 'Dejar abierta', 'Manter aberta', 'إبقاء الفاتورة مفتوحة'),
    done: words('Done', 'Listo', 'Concluir', 'تم'),
  };
}

function whatsApp(url: string | null | undefined) {
  return url && /^https:\/\/wa\.me\/\d*\?text=/.test(url) ? url : null;
}

function Invite({ url, expires }: { url: string; expires: string }) {
  const { t, lang } = useLocale();
  const words = useHostWords();
  return (
    <div className="w-hero">
      <img
        className="w-qr"
        alt={words.invite}
        src={'data:image/svg+xml,' + encodeURIComponent(messengerQr(url, words.invite))}
      />
      <p>{words.join}</p>
      <small>
        {t('expires')} {when(lang, expires)}
      </small>
      <a
        className="w-submit"
        href={'https://wa.me/?text=' + encodeURIComponent(url)}
        target="_blank"
        rel="noopener noreferrer"
      >
        <BrandText text={t('share')} />
      </a>
      <Copy label={t('copyLink')} value={url} />
    </div>
  );
}

function AddPerson({ add }: { add: (name: string, phone: string) => void }) {
  const { view, alert } = useWallet();
  const { t } = useLocale();
  const [typed, setPhone] = useState('');
  const [name, setName] = useState('');
  return (
    <Form
      button={t('add')}
      disabled={!name.trim() || !typed.trim()}
      submit={() => {
        const number = ascii(typed)
          .replace(/[ ().-]/g, '')
          .replace(/^(?:\+|00)/, '');
        if (!/^[1-9]\d{6,14}$/.test(number)) return alert(t('invalidPhone'));
        add(name.trim(), '+' + number);
      }}
    >
      {view.contacts.length > 0 && (
        <div className="w-contacts">
          {view.contacts.map((person) => (
            <button
              key={person.id}
              type="button"
              onClick={() => {
                setName(person.name ?? '');
                setPhone(person.phone);
              }}
            >
              <Avatar person={person} />
              <span>{person.name ?? person.phone}</span>
            </button>
          ))}
        </div>
      )}
      <label>
        {t('contactName')}
        <input
          required
          maxLength={80}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label>
        <span>
          <BrandText text={t('number')} />
        </span>
        <input
          type="tel"
          dir="ltr"
          placeholder="+"
          required
          maxLength={30}
          value={typed}
          onChange={(event) => setPhone(event.target.value)}
        />
        <small>{t('prefix')}</small>
      </label>
    </Form>
  );
}

function personName(person: Person, me: string) {
  return person.isYou ? (
    me
  ) : (
    <bdi>
      {person.name}
      {person.phoneEnding && ' · •• ' + person.phoneEnding}
    </bdi>
  );
}

function BillItems({ split, picks }: { split: HostView; picks: Picks }) {
  const { t } = useLocale();
  const { bill, currency, seats } = split;
  const adjustment = bill.totalCents - bill.items.reduce((sum, item) => sum + item.cents, 0);
  return (
    <Group>
      {bill.items.map(({ id, name, quantity, cents }) => {
        const people = Object.hasOwn(picks, id) ? picks[id] : undefined;
        return (
          <Row
            key={id}
            title={
              <bdi>
                {quantity > 1 && quantity + ' × '}
                {name}
              </bdi>
            }
            detail={seats
              .filter((seat) => people?.includes(seat.seatId))
              .map((seat) => seat.name)
              .join(', ')}
            side={<Money cents={cents} currency={currency} />}
          />
        );
      })}
      {adjustment !== 0 && (
        <Row title={t('billExtras')} side={<Money cents={adjustment} currency={currency} />} />
      )}
    </Group>
  );
}

function Gathering({ split, change }: Props) {
  const { t, lang } = useLocale();
  const { busy } = useWallet();
  const words = useHostWords();
  const { splitId, table, seats, bill, currency } = split;
  const [panel, show] = useState<'invite' | 'add' | null>(null);
  const [mode, choose] = useState<'items' | 'equal'>(bill.items.length > 1 ? 'items' : 'equal');
  const [selected, pick] = useState<Picks>(split.picks);
  const [reviewing, review] = useState<string | null>(null);
  const ids = seats.map((seat) => seat.seatId);
  const picks: Picks =
    mode === 'equal'
      ? {}
      : Object.fromEntries(
          bill.items.map(({ id }) => [
            id,
            (Object.hasOwn(selected, id) ? selected[id]! : []).filter((person) =>
              ids.includes(person)
            ),
          ])
        );
  const { shares, openCents } = sharesOf(bill, mode, picks, ids);
  const asked = seats.reduce((sum, person) => sum + (person.isYou ? 0 : shares[person.seatId]!), 0);
  const preview = JSON.stringify([mode, picks, shares, seats.map(({ name }) => name)]);
  const ready = reviewing === preview;
  const expired = useExpired(table?.expiresAt);
  const invite = whatsApp(table?.inviteUrl);
  const amount = (cents: number) => isolateLtr(money(lang, cents, currency), lang);
  return (
    <>
      {!ready &&
        (table && !expired ? (
          <>
            <div className="w-choices">
              {invite && (
                <Action subtle onClick={() => show(panel === 'invite' ? null : 'invite')}>
                  {words.invite}
                </Action>
              )}
              <Action subtle onClick={() => show(panel === 'add' ? null : 'add')}>
                {panel === 'add' ? t('cancel') : words.add}
              </Action>
            </div>
            {panel === 'invite' && invite && <Invite url={invite} expires={table.expiresAt} />}
            {panel === 'add' && (
              <AddPerson
                add={async (name, phone) => {
                  if (await change({ op: 'add', splitId, name, phone })) show(null);
                }}
              />
            )}
          </>
        ) : (
          <p>{words.closed}</p>
        ))}
      {!ready && seats.length > 1 && (
        <>
          <div className="w-segment">
            {(['equal', 'items'] as const).map((choice) => (
              <button
                type="button"
                key={choice}
                aria-pressed={mode === choice}
                disabled={busy}
                onClick={() => choose(choice)}
              >
                {words[choice]}
              </button>
            ))}
          </div>
          {mode === 'items' && (
            <Group>
              {bill.items.map((item) => {
                const had = picks[item.id] ?? [];
                const assign = (people: string[]) => pick({ ...picks, [item.id]: people });
                return (
                  <div key={item.id}>
                    <Row
                      title={
                        <bdi>
                          {item.quantity > 1 && item.quantity + ' × '}
                          {item.name}
                        </bdi>
                      }
                      side={<Money cents={item.cents} currency={currency} />}
                    />
                    <div className="w-host-picks" role="group" aria-label={item.name}>
                      {seats.map((person) => {
                        const id = person.seatId;
                        const checked = had.includes(id);
                        return (
                          <button
                            key={id}
                            type="button"
                            aria-pressed={checked}
                            disabled={busy}
                            onClick={() =>
                              assign(checked ? had.filter((v) => v !== id) : [...had, id])
                            }
                          >
                            {personName(person, words.me)}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        aria-pressed={had.length === ids.length}
                        disabled={busy}
                        onClick={() => assign(had.length === ids.length ? [] : ids)}
                      >
                        {words.all}
                      </button>
                    </div>
                  </div>
                );
              })}
            </Group>
          )}
        </>
      )}
      {(ready || mode === 'equal' || seats.length < 2) && <BillItems split={split} picks={picks} />}
      <Group title={ready ? t('review') : words.people}>
        {seats.map((person) => (
          <div key={person.seatId}>
            <Row
              title={personName(person, words.me)}
              side={<Money cents={shares[person.seatId]!} currency={currency} />}
            />
            {!ready && !person.isYou && (
              <Action
                subtle
                onClick={() => change({ op: 'remove', splitId, seatId: person.seatId })}
              >
                {t('remove')} <bdi>{person.name}</bdi>
              </Action>
            )}
          </div>
        ))}
      </Group>
      {ready ? (
        <>
          <Action onClick={() => change({ op: 'request', splitId, mode, picks, shares })}>
            {fill(words.ask, amount(asked))}
          </Action>
          <Action subtle onClick={() => review(null)}>
            {t('back')}
          </Action>
        </>
      ) : (
        seats.length > 1 && (
          <Action disabled={!!openCents || !asked} onClick={() => review(preview)}>
            {openCents ? fill(words.left, amount(openCents)) : t('review')}
          </Action>
        )
      )}
    </>
  );
}

function Payments({ split, change }: Props) {
  const { t, lang } = useLocale();
  const words = useHostWords();
  const [cash, confirm] = useState<string | null>(null);
  const { seats, splitId, currency } = split;
  if (split.state === 'closed' && !split.mode) return <p>{t('billClosed')}</p>;
  const { settled, backCents, askedCents } = progressOf(split);
  const status = {
    cash: t('billCash'),
    paid: t('paid'),
    submitted: t('submitted'),
    seated: t('billNoShare'),
    stopped: t('cancelled'),
    asked: t('pending'),
  };
  const amount = (cents: number) => isolateLtr(money(lang, cents, currency), lang);
  return (
    <Group
      title={
        settled && askedCents > 0
          ? activityText[lang].everyonePaid
          : fill(t('billIsBack'), amount(backCents), amount(askedCents))
      }
    >
      {seats.map((person) => {
        const { seatId, state, shareCents } = person;
        const outstanding =
          state === 'asked' && split.state === 'requested' && !person.isYou && !!shareCents;
        const message = outstanding && whatsApp(person.messageUrl);
        return (
          <div key={seatId}>
            <Row
              title={personName(person, words.me)}
              side={<Money cents={shareCents ?? 0} currency={currency} />}
              detail={!person.isYou && <Status value={state}>{status[state]}</Status>}
            />
            {message && (
              <a className="w-secondary" href={message} target="_blank" rel="noopener noreferrer">
                <BrandText text={t('share')} />
              </a>
            )}
            {outstanding &&
              (cash === seatId ? (
                <>
                  <p className="w-inset">{words.check}</p>
                  <Action
                    onClick={() => {
                      change({ op: 'cash', splitId, seatId });
                      confirm(null);
                    }}
                  >
                    {t('confirm')} · {amount(shareCents)}
                  </Action>
                  <Action subtle onClick={() => confirm(null)}>
                    {t('cancel')}
                  </Action>
                </>
              ) : (
                <Action subtle onClick={() => confirm(seatId)}>
                  {words.cash}
                </Action>
              ))}
          </div>
        );
      })}
    </Group>
  );
}

export function BillHost({ split, change }: Props) {
  const { t } = useLocale();
  const { back } = useWallet();
  const words = useHostWords();
  const [closing, close] = useState<HostView['state'] | null>(null);
  const inPayment = split.seats.some((person) => person.state === 'submitted');
  const gathering = split.state === 'gathering';
  const closed = split.state === 'closed';
  const stop = gathering ? words.discard : words.stop;
  return (
    <>
      <div className="w-hero">
        <bdi>{split.title ?? t('sharedBill')}</bdi>
        <Money cents={split.totalCents} currency={split.currency} />
      </div>
      {gathering ? (
        <Gathering key={split.splitId} split={split} change={change} />
      ) : (
        <>
          <Payments key={split.splitId} split={split} change={change} />
          <BillItems split={split} picks={split.picks} />
        </>
      )}
      <Action subtle onClick={back}>
        {closed ? words.done : words.keep}
      </Action>
      {!closed &&
        (closing === split.state && !inPayment ? (
          <>
            <Action onClick={() => change({ op: 'close', splitId: split.splitId })}>
              {t('confirm')} · {stop}
            </Action>
            <Action subtle onClick={() => close(null)}>
              {t('cancel')}
            </Action>
          </>
        ) : (
          <Action subtle disabled={inPayment} onClick={() => close(split.state)}>
            {stop}
          </Action>
        ))}
      <Chat />
    </>
  );
}

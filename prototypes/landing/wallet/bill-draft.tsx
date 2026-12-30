import { useEffect, useRef, useState } from 'react';
import { bill as billSchema, type Bill, type Receipt } from '../../../packages/nearby/src/split';
import { ascii, parseMinor, WalletError, type Lang } from './api';
import { Action, Amount, Form, Icon, money, useLocale, useWallet } from './ui';

const words = {
  scan: ['Scan the bill', 'Escanear cuenta', 'Escanear a conta', 'امسح الفاتورة'],
  photos: ['Choose a photo', 'Elegir foto', 'Escolher foto', 'اختر صورة'],
  read: [
    'Pasillo reads the photo you choose. You can also type the total.',
    'Pasillo lee la foto que elijas. También puedes escribir el total.',
    'O Pasillo lê a foto que você escolher. Você também pode digitar o total.',
    'يقرأ باسيو الصورة التي تختارها. يمكنك أيضًا كتابة الإجمالي.',
  ],
  failed: [
    'Try another photo or type the total.',
    'Prueba con otra foto o escribe el total.',
    'Tente outra foto ou digite o total.',
    'جرّب صورة أخرى أو اكتب الإجمالي.',
  ],
  foreign: [
    'Only bills in dollars or euros can be split.',
    'Solo puedes dividir cuentas en dólares o euros.',
    'Só é possível dividir contas em dólares ou euros.',
    'يمكن تقسيم الفواتير بالدولار أو اليورو فقط.',
  ],
  check: [
    'Check the prices and total',
    'Revisa los precios y el total',
    'Confira os preços e o total',
    'راجع الأسعار والإجمالي',
  ],
  title: ['Bill name', 'Nombre de la cuenta', 'Nome da conta', 'اسم الفاتورة'],
  item: ['Item', 'Producto', 'Item', 'الصنف'],
  everything: ['Everything', 'Todo', 'Tudo', 'الكل'],
  price: ['Line total', 'Importe', 'Valor', 'قيمة الصنف'],
  add: ['Add a line', 'Añadir producto', 'Adicionar item', 'أضف صنفًا'],
  extras: ['Tax and extras', 'Impuestos y extras', 'Impostos e extras', 'الضريبة والإضافات'],
  taxCents: ['Tax', 'Impuestos', 'Impostos', 'الضريبة'],
  tipCents: ['Tip', 'Propina', 'Gorjeta', 'الإكرامية'],
  feesCents: ['Fees', 'Cargos', 'Taxas', 'الرسوم'],
  discountCents: ['Discount', 'Descuento', 'Desconto', 'الخصم'],
  total: ['Total', 'Total', 'Total', 'الإجمالي'],
  mismatch: [
    'The lines add up to',
    'Los productos y extras suman',
    'A soma dos itens e extras é',
    'مجموع الأصناف والإضافات',
  ],
  use: ['Use this total', 'Usar este total', 'Usar este total', 'استخدم هذا الإجمالي'],
  restart: ['Start over', 'Comenzar de nuevo', 'Recomeçar', 'ابدأ من جديد'],
} as const;

const index = { en: 0, es: 1, pt: 2, ar: 3 } as const;
const copy = (lang: Lang) => (key: keyof typeof words) => words[key][index[lang]];
const extras = ['taxCents', 'tipCents', 'feesCents', 'discountCents'] as const;
const price = (cents: number) => (cents / 100).toFixed(2);

export function draftOf(input: Bill | Receipt) {
  return {
    title: input.title ?? '',
    currency: input.currency ?? '',
    items: input.items.map((line) => ({ ...line, cents: price(line.cents) })),
    taxCents: price(input.taxCents),
    tipCents: price(input.tipCents),
    feesCents: price(input.feesCents),
    discountCents: price(input.discountCents),
    totalCents: price(input.totalCents),
  };
}
type Draft = ReturnType<typeof draftOf>;

const extra = (text: string) =>
  /^(?:0+(?:[.,٫]0{1,2})?)?$/.test(ascii(text)) ? 0 : parseMinor(text);

export function reviewBill(draft: Draft) {
  const parsed = billSchema.safeParse({
    title: draft.title.trim() || null,
    currency: draft.currency,
    items: draft.items.map((line) => ({ ...line, cents: parseMinor(line.cents) })),
    taxCents: extra(draft.taxCents),
    tipCents: extra(draft.tipCents),
    feesCents: extra(draft.feesCents),
    discountCents: extra(draft.discountCents),
    totalCents: parseMinor(draft.totalCents),
  });
  if (!parsed.success) return { bill: null, sum: null };
  const { items, taxCents, tipCents, feesCents, discountCents } = parsed.data;
  const sum =
    items.reduce((cents, line) => cents + line.cents, 0) +
    taxCents +
    tipCents +
    feesCents -
    discountCents;
  return { bill: parsed.data, sum };
}

async function photoOf(file: File) {
  if (file.size > 25 * 1024 * 1024 || !/^image\/(jpeg|png|webp|heic|heif|avif)$/.test(file.type)) {
    throw new Error('Unsupported receipt');
  }
  const image = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(1, 1200 / image.width, 3600 / image.height);
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No image canvas');
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const photo = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.8)
    );
    if (!photo || photo.size > 2 * 1024 * 1024) throw new Error('Unreadable receipt');
    return photo;
  } finally {
    image.close();
    canvas.width = canvas.height = 0;
  }
}

type OpenBill = { open: (bill: Bill) => void };

export function BillDraft({ open }: OpenBill) {
  const { api, alert, task, busy } = useWallet();
  const { lang, t } = useLocale();
  const text = copy(lang);
  const [currency, select] = useState('USD');
  const [draft, setDraft] = useState<Draft | null>(null);
  const camera = useRef<HTMLInputElement>(null);
  const photos = useRef<HTMLInputElement>(null);
  const reading = useRef<AbortController | null>(null);
  useEffect(() => () => reading.current?.abort(), []);

  function scan(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    void task(async () => {
      const controller = new AbortController();
      reading.current = controller;
      try {
        const photo = await photoOf(file);
        if (controller.signal.aborted) return;
        const receipt = await api.readReceipt(photo, controller.signal);
        if (controller.signal.aborted) return;
        if (receipt.currency && receipt.currency !== 'USD' && receipt.currency !== 'EUR') {
          return alert(text('foreign'));
        }
        setDraft(draftOf(receipt));
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof WalletError && error.code !== 'NOT_A_RECEIPT') throw error;
        alert(text('failed'));
      } finally {
        reading.current = null;
      }
    });
  }

  function typeTotal(data: FormData) {
    const cents = parseMinor(String(data.get('amount')));
    if (!cents || cents > 10_000_000) return alert(t('invalidAmount'));
    alert('');
    setDraft(
      draftOf({
        title: null,
        currency: currency === 'EUR' ? 'EUR' : 'USD',
        items: [{ id: 'all', name: text('everything'), quantity: 1, cents }],
        taxCents: 0,
        tipCents: 0,
        feesCents: 0,
        discountCents: 0,
        totalCents: cents,
      })
    );
  }
  if (draft)
    return (
      <Review
        initial={draft}
        open={open}
        restart={() => {
          alert('');
          setDraft(null);
        }}
      />
    );
  return (
    <>
      <p>{text('read')}</p>
      <div className="w-draft-actions">
        <Action subtle onClick={() => camera.current?.click()}>
          {text('scan')}
        </Action>
        <Action subtle onClick={() => photos.current?.click()}>
          {text('photos')}
        </Action>
      </div>
      <input
        hidden
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        disabled={busy}
        onChange={(e) => scan(e.currentTarget)}
      />
      <input
        hidden
        ref={photos}
        type="file"
        accept="image/*"
        disabled={busy}
        onChange={(e) => scan(e.currentTarget)}
      />
      <Form submit={typeTotal}>
        <Amount
          currency={currency}
          currencies={['USD', 'EUR']}
          onCurrency={select}
          title={text('total')}
        />
      </Form>
    </>
  );
}

function Price({
  label,
  value,
  edit,
}: {
  label: string;
  value: string;
  edit: (next: string) => void;
}) {
  return (
    <label>
      {label}
      <input
        inputMode="decimal"
        dir="ltr"
        maxLength={12}
        value={value}
        onChange={(e) => edit(e.target.value)}
      />
    </label>
  );
}

function Review({ initial, open, restart }: OpenBill & { initial: Draft; restart: () => void }) {
  const { lang, t } = useLocale();
  const text = copy(lang);
  const [draft, set] = useState(initial);
  const { bill, sum } = reviewBill(draft);
  const change = (values: Partial<Draft>) => set({ ...draft, ...values });
  const { items } = draft;
  const mismatch = bill && sum !== bill.totalCents;
  const amount = (cents: number) => money(lang, cents, draft.currency);
  return (
    <Form
      submit={() => bill && open(bill)}
      disabled={!bill}
      button={mismatch ? t('splitBill') + ' · ' + amount(bill.totalCents) : t('continue')}
    >
      <h3>{text('check')}</h3>
      <label>
        {text('title')} · {t('optional')}
        <input
          type="text"
          maxLength={80}
          dir="auto"
          value={draft.title}
          onChange={(e) => change({ title: e.target.value })}
        />
      </label>
      <label>
        {t('currency')}
        <select
          value={draft.currency}
          required
          onChange={(e) => change({ currency: e.target.value })}
        >
          <option disabled value="">
            {t('choose')}
          </option>
          <option value="USD">USD</option>
          <option value="EUR">EUR</option>
        </select>
      </label>
      {items.map((item, i) => {
        const edit = (changes: Partial<typeof item>) =>
          change({
            items: items.map((row) => (row.id === item.id ? { ...row, ...changes } : row)),
          });
        return (
          <div className="w-draft-line" key={item.id}>
            <label>
              {text('item')} {i + 1}
              {item.quantity > 1 && ' × ' + item.quantity}
              <input
                required
                dir="auto"
                maxLength={80}
                value={item.name}
                onChange={(e) => edit({ name: e.target.value })}
              />
            </label>
            <Price label={text('price')} value={item.cents} edit={(cents) => edit({ cents })} />
            <button
              type="button"
              aria-label={t('remove') + ' ' + (item.name || i + 1)}
              disabled={items.length === 1}
              onClick={() => change({ items: items.filter((row) => row.id !== item.id) })}
            >
              <Icon name="close" />
            </button>
          </div>
        );
      })}
      <Action
        subtle
        disabled={items.length >= 100}
        onClick={() =>
          change({
            items: [...items, { id: crypto.randomUUID(), name: '', quantity: 1, cents: '' }],
          })
        }
      >
        {text('add')}
      </Action>
      <details open={extras.some((key) => initial[key] !== '0.00')}>
        <summary>{text('extras')}</summary>
        {extras.map((key) => (
          <Price
            key={key}
            label={text(key)}
            value={draft[key]}
            edit={(value) => change({ [key]: value })}
          />
        ))}
      </details>
      <Price
        label={text('total')}
        value={draft.totalCents}
        edit={(value) => change({ totalCents: value })}
      />
      {mismatch && (
        <>
          <p role="status">
            {text('mismatch')} <bdi>{amount(sum)}</bdi>.
          </p>
          {sum > 0 && sum <= 10_000_000 && (
            <Action subtle onClick={() => change({ totalCents: price(sum) })}>
              {text('use')}
            </Action>
          )}
        </>
      )}
      <Action subtle onClick={restart}>
        {text('restart')}
      </Action>
    </Form>
  );
}

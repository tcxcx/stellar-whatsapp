import { describe, expect, test } from 'bun:test';
import { readReceipt, receipt, sharesOf, type Receipt, type RowKind } from './index';

const DINNER = `# MANGO & MINT
48 Garden Row, Austin
Dine in
12/20/2026 19:36
Order #4172 Table 9
Grilled salmon 21.00
Truffle pasta 18.50
Mango salad 12.00
Mint lemonade x3 13.50
Subtotal 65.00
Tax 8% 5.20
**TOTAL 70.20**
Card \\*\\*\\*\\* 3068 70.20
Auth 551904
4172 0551 9043 26`;

const read = (text: string, labels?: Parameters<typeof readReceipt>[1]) => {
  const reading = readReceipt(text, labels);
  if (!reading) throw new Error('Nothing was read from: ' + text);
  return reading;
};
const lines = (reading: Receipt) =>
  reading.items.map(({ name, quantity, cents }) => [name, quantity, cents]);
const labelled = (text: string, kinds: Record<number, RowKind>) =>
  text.split('\n').map((_, row) => kinds[row] ?? null);

describe('the kit, reading', () => {
  test('the dinner from the video', () => {
    const reading = read(DINNER);
    expect(reading).toMatchObject({
      title: 'Mango & Mint',
      taxCents: 520,
      tipCents: 0,
      feesCents: 0,
      discountCents: 0,
      totalCents: 7_020,
      balanced: true,
    });
    expect(lines(reading)).toEqual([
      ['Grilled salmon', 1, 2_100],
      ['Truffle pasta', 1, 1_850],
      ['Mango salad', 1, 1_200],
      ['Mint lemonade', 3, 1_350],
    ]);
  });

  test('a bill printed in capitals does not shout, and its acronyms stay', () => {
    const reading = read(
      "LA PARRILLA DE JOE'S\n2 COSTILLAS BBQ 18.00\nPIÑA COLADA 7.50\nCerveza IPA 4.50\nTOTAL 30.00"
    );
    expect(reading.title).toBe("La Parrilla De Joe's");
    expect(lines(reading)).toEqual([
      ['Costillas BBQ', 2, 1_800],
      ['Piña Colada', 1, 750],
      ['Cerveza IPA', 1, 450],
    ]);
  });

  test('a Markdown table with quantity and unit price columns', () => {
    const reading = read(
      'Cafe\n| Qty | Item | Price | Total |\n|---|---|---|---|\n| 2 | Flat white | 4.50 | 9.00 |\n| 1 | Toast | 6.00 | 6.00 |\n| | Total | | $15.00 |'
    );
    expect(lines(reading)).toEqual([
      ['Flat white', 2, 900],
      ['Toast', 1, 600],
    ]);
    expect(reading.balanced).toBe(true);
  });

  test('an HTML table', () => {
    const reading = read(
      'Cafe<table><tr><td>Toast &amp; jam</td><td>6.00</td></tr><tr><td>Total</td><td>6.00</td></tr></table>'
    );
    expect(lines(reading)).toEqual([['Toast & jam', 1, 600]]);
    expect(reading.balanced).toBe(true);
  });

  test('prices printed under or before their names', () => {
    expect(lines(read('Cafe\nToast\n6.00\nTea\n3.00\nTotal\n9.00'))).toEqual([
      ['Toast', 1, 600],
      ['Tea', 1, 300],
    ]);
    expect(lines(read('Cafe\n6.00 Toast\n6.00 Total'))).toEqual([['Toast', 1, 600]]);
  });

  test('pesos with dots for thousands and the tax already in the prices', () => {
    const reading = read(
      'La Puerta\nBandeja paisa $ 42.000\nLimonada x2 $ 18.000\nPropina $ 6.000\nTotal $ 66.000\nIVA $ 4.444'
    );
    expect(reading).toMatchObject({
      totalCents: 6_600_000,
      tipCents: 600_000,
      taxCents: 0,
      balanced: true,
    });
  });

  test('decimal commas and a discount', () => {
    expect(
      read('Bistro\nPizza 1.012,50 €\nVino 18,00 €\nDescuento -30,50 €\nTotal 1.000,00 €')
    ).toMatchObject({
      totalCents: 100_000,
      discountCents: 3_050,
      currency: 'EUR',
      balanced: true,
    });
  });

  test('lines that do not add up', () => {
    expect(read('Cafe\nToast 6.00\nTotal 9.00')).toMatchObject({
      totalCents: 900,
      balanced: false,
    });
  });

  test('names and prices read as two separate columns', () => {
    const reading = read('Shop\nShirt\nHat\nTotal\n20.00\n10.00\n30.00');
    expect(lines(reading)).toEqual([
      ['Shirt', 1, 2_000],
      ['Hat', 1, 1_000],
    ]);
    expect(reading).toMatchObject({ title: 'Shop', totalCents: 3_000, balanced: true });
  });

  test('a unit price, sales tax and a suggested tip', () => {
    const reading = read(
      "Joe's Diner\nTel (512) 555-0199\n03/14/26 7:05 PM\n2 Burger 24.00\n3 @ 4.50 Soda 13.50\nSubtotal 37.50\nSales Tax 8.25% 3.09\nTotal 40.59\nSuggested tip 18% 6.75"
    );
    expect(reading).toMatchObject({ taxCents: 309, tipCents: 0, balanced: true });
    expect(lines(reading)).toEqual([
      ['Burger', 2, 2_400],
      ['Soda', 3, 1_350],
    ]);
  });
});

describe('the kit, labels from a model', () => {
  test('a wrong label loses to keyword rules that add up', () => {
    const kinds = labelled(DINNER, { 10: 'item' });
    expect(read(DINNER, { kinds })).toMatchObject({ taxCents: 520, balanced: true });
  });

  test('a label tells what the rules do not know', () => {
    const text = 'Sakura\nRamen 10.00\nOtoshi 2.00\nTotal 12.00';
    expect(read(text)).toMatchObject({ feesCents: 0, balanced: true });
    const reading = read(text, { kinds: labelled(text, { 2: 'fee' }) });
    expect(reading).toMatchObject({ feesCents: 200, balanced: true });
    expect(lines(reading)).toEqual([['Ramen', 1, 1_000]]);
  });
});

describe('the kit, sharing', () => {
  const bill = read(DINNER);
  const [salmon, pasta, salad, lemonade] = bill.items.map(({ id }) => id) as [
    string,
    string,
    string,
    string,
  ];
  const everyone = ['you', 'adam', 'omar'];

  test('the exact shares shown in the video', () => {
    const picks = {
      [salmon]: ['you'],
      [pasta]: ['adam'],
      [salad]: ['omar'],
      [lemonade]: everyone,
    };
    expect(sharesOf(bill, 'items', picks, everyone)).toEqual({
      shares: { you: 2_754, adam: 2_484, omar: 1_782 },
      openCents: 0,
    });
  });

  test('every way to assign this bill adds up to its total', () => {
    for (let way = 0; way < 4_096; way += 1) {
      const picks = Object.fromEntries(
        bill.items.map(({ id }, i) => [
          id,
          everyone.filter((_, person) => (way >> (i * 3 + person)) & 1),
        ])
      );
      const { shares, openCents } = sharesOf(bill, 'items', picks, everyone);
      const parts = [...Object.values(shares), openCents];
      expect(parts.reduce((sum, cents) => sum + cents, 0)).toBe(7_020);
      expect(parts.every((cents) => Number.isInteger(cents) && cents >= 0)).toBe(true);
    }
  });
});

/** Each one is printed in a way that used to be misread, or that looks like something it is not. */
const PRINTED: Record<
  string,
  { text: string; items: [string, number, number][]; also: Partial<Receipt> }
> = {
  'suggested tips after the total': {
    text: "Joe's\n2 IPA Draft 16.00\n12 oz Ribeye 42.00\nSubtotal 58.00\nTax 4.79\nTotal Due $62.79\nTip Guide\n18% = $10.44\n20% = $11.60",
    items: [
      ['IPA Draft', 2, 1_600],
      ['12 oz Ribeye', 1, 4_200],
    ],
    also: { totalCents: 6_279, taxCents: 479, tipCents: 0 },
  },
  'a second total after the tip': {
    text: 'Ember\nShort Rib 34.00\nGnocchi 24.00\nSubtotal 58.00\nTax 4.79\nTotal 62.79\nTip 12.00\nGrand Total 74.79',
    items: [
      ['Short Rib', 1, 3_400],
      ['Gnocchi', 1, 2_400],
    ],
    also: { totalCents: 7_479, taxCents: 479, tipCents: 1_200 },
  },
  'a subtotal and a surcharge under names of their own': {
    text: 'Lupo\nBurrata 19.00\nBranzino 38.00\nFood & Bev 57.00\nSF Mandates 5% 2.85\nAuto Gratuity 20% 11.40\nTax 5.16\nBalance Due 76.41',
    items: [
      ['Burrata', 1, 1_900],
      ['Branzino', 1, 3_800],
    ],
    also: { totalCents: 7_641, feesCents: 285, tipCents: 1_140, taxCents: 516 },
  },
  'a dish that costs as much as those above it': {
    text: 'Taproom\nPilsner 8.00\nPilsner 8.00\nSmash Burger 16.00\nItems 32.00\nTax 2.64\nTotal 34.64',
    items: [
      ['Pilsner', 1, 800],
      ['Pilsner', 1, 800],
      ['Smash Burger', 1, 1_600],
    ],
    also: { totalCents: 3_464, taxCents: 264 },
  },
  'dishes named after charges': {
    text: 'Bakery\nService Berry Pie 9.00\nPromo Donut 2.00\nTip Top Bread 6.00\nTotal 17.00',
    items: [
      ['Service Berry Pie', 1, 900],
      ['Promo Donut', 1, 200],
      ['Tip Top Bread', 1, 600],
    ],
    also: { totalCents: 1_700, feesCents: 0, tipCents: 0, discountCents: 0 },
  },
  'extras that cost nothing': {
    text: 'Burger Barn\nCheeseburger 11.00\nNo onions 0.00\nFries 4.00\nTotal 15.00',
    items: [
      ['Cheeseburger', 1, 1_100],
      ['Fries', 1, 400],
    ],
    also: { totalCents: 1_500 },
  },
  'quantities under the names and dots before the prices': {
    text: 'Noodle House\nPad Thai\n2 @ 14.50 29.00\nSpring Rolls......8.00\nTotal............37.00',
    items: [
      ['Pad Thai', 2, 2_900],
      ['Spring Rolls', 1, 800],
    ],
    also: { totalCents: 3_700 },
  },
  'Ecuador, with service and change': {
    text: 'EL CARACOL AZUL\nRUC: 0990000000001\nQuito 21/12/2026 13:45\n2 CEVICHE MIXTO 9,50 19,00\n3 JUGO NATURAL 2,50 7,50\nSUBTOTAL 15% 26,50\nSUBTOTAL 0% 0,00\nDESCUENTO 0,00\nIVA 15% 3,98\nSERVICIO 10% 2,65\nVALOR TOTAL 33,13\nEFECTIVO 40,00\nCAMBIO 6,87',
    items: [
      ['Ceviche Mixto', 2, 1_900],
      ['Jugo Natural', 3, 750],
    ],
    also: { totalCents: 3_313, taxCents: 398, feesCents: 265 },
  },
  'Spain, with the tax inside the prices': {
    text: 'BAR LA ESQUINA\n3 Caña 2,20 6,60\n1 Tortilla 9,50 9,50\nSUMA 16,10\nIVA 10% (1,46) INCLUIDO\nTOTAL A PAGAR 16,10 €\nBase imponible 14,64\nEntregado 20,00',
    items: [
      ['Caña', 3, 660],
      ['Tortilla', 1, 950],
    ],
    also: { totalCents: 1_610, taxCents: 0, currency: 'EUR' },
  },
  'Germany, paid in cash': {
    text: 'Gasthaus Adler\n2 x Weizenbier 9,00\n1 x Käsespätzle 13,50\nSumme EUR 22,50\nNetto 18,91\nMwSt 19% 3,59\nBar 50,00\nRückgeld 27,50',
    items: [
      ['Weizenbier', 2, 900],
      ['Käsespätzle', 1, 1_350],
    ],
    also: { totalCents: 2_250, taxCents: 0, currency: 'EUR' },
  },
  'Italy, with a cover charge and a discount': {
    text: 'OSTERIA DEL SOLE\n2 COPERTI 5,00\nLASAGNE x2 22,00\nACQUA 2,50\nSCONTO -3,50\nTOTALE € 26,00\nPAGAMENTO ELETTRONICO 26,00',
    items: [
      ['Lasagne', 2, 2_200],
      ['Acqua', 1, 250],
    ],
    also: { totalCents: 2_600, feesCents: 500, discountCents: 350 },
  },
};

describe('bills as they are printed', () => {
  test.each(Object.entries(PRINTED))('%s', (_, { text, items, also }) => {
    const reading = read(text);
    expect(lines(reading)).toEqual(items);
    expect(reading).toMatchObject({ ...also, balanced: true });
    expect(receipt.parse(reading)).toEqual(reading);
    const { taxCents, tipCents, feesCents, discountCents, totalCents } = reading;
    const dishes = reading.items.reduce((sum, { cents }) => sum + cents, 0);
    expect(dishes + taxCents + tipCents + feesCents - discountCents).toBe(totalCents);
  });

  test('one misread digit never passes as a bill that adds up', () => {
    const money = (reading: Receipt) => [
      reading.totalCents,
      ...reading.items.map(({ cents }) => cents),
    ];
    for (const text of [DINNER, ...Object.values(PRINTED).map((bill) => bill.text)]) {
      const right = money(read(text));
      for (const { index } of text.matchAll(/\d/g))
        for (const digit of '0123456789') {
          const misread = readReceipt(text.slice(0, index) + digit + text.slice(index + 1));
          if (misread?.balanced) expect(money(misread)).toEqual(right);
        }
    }
  }, 30_000);

  test('a zero that was read as an 8 is put right when both printed sums agree on it', () => {
    const right = read(DINNER);
    for (const [printed, misread] of [
      ['Tax 8% 5.20', 'Tax 8% 5.28'],
      ['pasta 18.50', 'pasta 18.58'],
      ['x3 13.50', 'x3 13.58'],
    ] as const)
      expect(read(DINNER.replace(printed, misread))).toEqual(right);
  });

  test('the way a phone read this bill, with an 8 for every small dotted zero', () => {
    const misread = DINNER.replace('5.20', '5.28').replace('3068 70.20', '3868 78.20');
    expect(read(misread)).toEqual(read(DINNER));
  });

  test('a marked zero that came back as another sign is a zero inside an amount and nowhere else', () => {
    const marked = DINNER.replace('5.20', '5.2₴').replace('21.00', '21.OØ');
    expect(read(marked)).toEqual(read(DINNER));
    expect(read('Cafe\nOro.Ooze 6.00\nTotal 6.00').items[0]!.name).toBe('Oro.Ooze');
  });

  test('a digit that could be wrong in two places is left for a person', () => {
    // Either the salmon is 29.00 or the pasta is 10.50.
    expect(read(DINNER.replace('21.00', '29.00')).balanced).toBe(false);
    // Nothing else on this bill repeats the total, so the tax and the total are equally likely.
    const unpaid = DINNER.split('\n').slice(0, 12).join('\n');
    expect(read(unpaid).balanced).toBe(true);
    expect(read(unpaid.replace('5.20', '5.28')).balanced).toBe(false);
  });

  test('only a clear sign or code says which currency it is', () => {
    const currency = (total: string, label?: string) =>
      read(`Cafe\nToast 6.00\nTotal ${total}`, { currency: label }).currency;
    expect(currency('$6.00')).toBeNull();
    expect(currency('US$6.00')).toBe('USD');
    expect(currency('6.00 EUR')).toBe('EUR');
    expect(currency('$6.00\nDINERS/VISA $6.00')).toBeNull();
    expect(currency('$6.00', 'USD')).toBe('USD');
    expect(currency('€6.00', 'USD')).toBe('EUR');
  });

  test('something that is not a bill has nothing to read', () => {
    for (const text of [
      '',
      'NO PARKING\nMon to Fri 8:00-18:00',
      'Lina\n(512) 555-0143\n12/20/2026',
    ])
      expect(readReceipt(text)).toBeNull();
    expect(read('Menu\nBurger 12.00\nPasta 14.00').balanced).toBe(false);
  });
});

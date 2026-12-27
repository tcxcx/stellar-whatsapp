import { test, expect } from 'bun:test';
import { SUPPORTED_LANGUAGE_CODES } from '../packages/i18n/src';
import { PASILLO_WHATSAPP_FLOWS, parseWalletFlow } from '../packages/whatsapp/src';
import { renderWhatsAppFlow } from './whatsapp-flows';

for (const flow of PASILLO_WHATSAPP_FLOWS)
  for (const locale of SUPPORTED_LANGUAGE_CODES) {
    test('Meta Flow ' + flow.key + ' accepts a private draft in ' + locale, () => {
      const output = renderWhatsAppFlow(flow, locale);
      const screen = output.screens[0]!;
      expect(screen.id).toBe(flow.entryScreenId);
      expect(screen.terminal).toBe(true);
      const fields = screen.layout.children[0]!.children;
      const names = fields.flatMap((field) => ('name' in field ? [field.name] : []));
      expect(screen.sensitive).toEqual(expect.arrayContaining(names));
      expect(JSON.stringify(output)).not.toMatch(
        /bank_|banco|cuenta bancaria|beneficiary|city|Face ID/
      );
      const footer = fields.at(-1)!;
      if (!('on-click-action' in footer) || !footer['on-click-action'])
        throw new Error('Terminal form needs a submit action');
      const action = footer['on-click-action'];
      expect(action.name).toBe('complete');
      expect(Object.keys(action.payload).sort()).toEqual([...flow.screens[0]!.fieldNames].sort());
      const data: Record<string, string> = { flow_token: flow.key + ':' + crypto.randomUUID() };
      const values: Record<string, string> = {
        amount: '5.12',
        currency: 'USD',
        recipient_phone: '+1 555 010 0002',
        to_currency: 'EUR:EURAU',
      };
      for (const [key, value] of Object.entries(action.payload)) {
        const ref = /^\$\{form\.(\w+)\}$/.exec(value)?.[1];
        if (ref) {
          expect(names).toContain(ref);
          data[key] = values[ref]!;
        } else data[key] = value;
      }
      expect(parseWalletFlow(JSON.stringify(data))).toEqual(
        flow.entryScreenId === 'RECIPIENT'
          ? { kind: 'send', amountCents: 512, currency: 'USD', recipientWaId: '15550100002' }
          : {
              kind: 'swap',
              amountCents: 512,
              fromCurrency: 'USD',
              toCurrency: 'EUR',
              toAsset: 'EURAU',
            }
      );
    });
  }

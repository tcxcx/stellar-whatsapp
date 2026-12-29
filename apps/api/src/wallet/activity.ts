import {
  csvFile,
  type ActivityEntry,
  type ActivityExport,
  type ActivityLine,
  type ActivityQuery,
} from '@stellar-whatsapp/activity';
import { resolveLanguageCode } from '@stellar-whatsapp/i18n';
import { requestsToPay, walletActivity, walletRecords } from '@stellar-whatsapp/intelligence';
import { readPaymentContacts } from './contacts';
import type { WalletContext } from './context';
import { WalletFailure } from './operations';

/** An open request has one page, for its owner to share and for the other person to pay. */
function withPayPage<Line extends ActivityLine>(origin: string, line: Line): Line {
  const { kind, next } = line;
  if ((kind !== 'request' && kind !== 'split') || (next?.kind !== 'pay' && next?.kind !== 'link'))
    return line;
  return { ...line, payUrl: origin + '/pay/' + encodeURIComponent(next.id) };
}

export async function activity(ctx: WalletContext, query: ActivityQuery = {}) {
  const page = await walletActivity({ ...ctx, contacts: await readPaymentContacts(ctx) }, query);
  if (!page) throw new WalletFailure('INVALID_CURSOR', 400);
  if ('id' in query && !page.activity.length) throw new WalletFailure('RECEIPT_UNAVAILABLE', 404);
  return {
    activity: page.activity.map((entry): ActivityEntry => {
      const people = entry.people?.map((person) => withPayPage(ctx.origin, person));
      return { ...withPayPage(ctx.origin, entry), ...(people ? { people } : {}) };
    }),
    nextCursor: page.nextCursor,
  };
}

export async function payableRequests(ctx: WalletContext) {
  return (await requestsToPay(ctx)).map((line) => withPayPage(ctx.origin, line));
}

export async function activityFile(
  ctx: WalletContext,
  { locale, timeZone, ...filter }: ActivityExport
) {
  const csv = csvFile({ lang: resolveLanguageCode(locale ?? ctx.wallet.locale), timeZone });
  const records = walletRecords({ ...ctx, contacts: await readPaymentContacts(ctx) }, filter);
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(csv.head));
    },
    async pull(controller) {
      for (;;) {
        const { done, value } = await records.next();
        if (done) return controller.close();
        if (!value.length) continue;
        return controller.enqueue(encoder.encode(value.map(csv.rows).join('')));
      }
    },
    async cancel() {
      await records.return();
    },
  });
}

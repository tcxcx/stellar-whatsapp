import type { ActivityEntry, ActivityLine, ActivityQuery } from '@stellar-whatsapp/activity';
import { walletActivity } from '@stellar-whatsapp/intelligence';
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

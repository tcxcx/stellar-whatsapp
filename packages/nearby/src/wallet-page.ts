/**
 * The phone app shows the same wallet page as the web, and adds what only a phone can do. These are
 * the only things the two say to each other. Nothing here can move money. A page can ask for an
 * approval to be opened, and the passkey decides there.
 */
import { z } from 'zod';
import { splitId } from './split';

/** What this person can send in one currency. Null means that nobody knows right now. */
const fund = z.strictObject({
  currency: z.enum(['USD', 'EUR']),
  availableCents: z.number().int().nullable(),
});
export type Fund = z.infer<typeof fund>;

export const pageMessage = z.discriminatedUnion('type', [
  /** What the page has to show. The app covers it until it is `connected`. */
  z.strictObject({
    type: z.literal('state'),
    state: z.enum(['connected', 'unavailable', 'signed_out', 'expired']),
  }),
  /** Everything that leaves the page: an approval, a chat, another site. */
  z.strictObject({ type: z.literal('open'), url: z.url() }),
  /** The history as a table, to keep or to send to somebody. */
  z.strictObject({ type: z.literal('history'), csv: z.string() }),
  /** Brings phones together. Null lets the person choose there. */
  z.strictObject({
    type: z.literal('nearby'),
    to: z.enum(['send', 'receive']).nullable(),
    funds: z.array(fund),
    /** Where the drop on the page is, so the lava can grow out of it. The page fills the screen. */
    drop: z.strictObject({ x: z.number(), y: z.number() }),
  }),
  /** Splits a bill. Null starts a new one. */
  z.strictObject({ type: z.literal('split'), splitId: splitId.nullable() }),
  /** Money that this person sent from the page has arrived. */
  z.strictObject({ type: z.literal('arrived') }),
  /** Going back from the first screen leaves the app. */
  z.strictObject({ type: z.literal('exit') }),
]);
export type PageMessage = z.infer<typeof pageMessage>;

/** `returned` means that whatever `open` showed is closed again. */
export type AppMessage = 'back' | 'returned' | 'refresh';

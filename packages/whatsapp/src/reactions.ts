import type { ChannelAttachment, ChannelReactionOutcome } from './types';

export type InboundReactionIntent =
  | 'audio'
  | 'receipt'
  | 'transfer'
  | 'fx'
  | 'wallet'
  | 'compliance'
  | 'analytics'
  | 'collab'
  | 'greeting'
  | 'default';

export interface ChannelReactionPlan {
  readonly receiveEmoji: string;
  readonly intent: InboundReactionIntent;
}

export interface ClassifyInboundReactionInput {
  readonly text: string;
  readonly attachments?: readonly Pick<ChannelAttachment, 'kind'>[];
}

export const OUTCOME_EMOJI_MAP: Readonly<Record<ChannelReactionOutcome, string>> = {
  done: '✅',
  pending_approval: '⏳',
  celebrate: '🎉',
  clarify: '🤔',
  error: '⚠️',
};

interface TextReactionRule {
  readonly intent: Exclude<InboundReactionIntent, 'audio' | 'default' | 'greeting'>;
  readonly receiveEmoji: string;
  readonly pattern: RegExp;
}

const EXPLICIT_TRANSFER_VERB_RE =
  /\b(?:transfer\w*|payout\w*|disburs\w*|remittance\w*|wire\s+funds|send\s+(?:money|funds|usd|eur|usdc|xlm|payment|\$?\d)|enviar\s+(?:dinero|fondos|pago|\$?\d)|paylink|pay[\s_-]*link|payment[\s_-]*link)\b/i;

const QUALIFIED_PRIVATE_PAYMENT_RE =
  /\b(?:(?:pago|pagos|transfer\w*|env[ií]o|env[ií]os|send|payment|payout)\s+(?:privad[oa]s?|private|confidencial|confidential)|(?:privad[oa]|private|confidencial|confidential)\s+(?:pago|pagos|transfer\w*|env[ií]o|env[ií]os|payment|payout))\b/i;

const TEXT_REACTION_RULES: readonly TextReactionRule[] = [
  {
    intent: 'transfer',
    receiveEmoji: '💸',
    pattern: EXPLICIT_TRANSFER_VERB_RE,
  },
  {
    intent: 'transfer',
    receiveEmoji: '💸',
    pattern: QUALIFIED_PRIVATE_PAYMENT_RE,
  },
  {
    intent: 'fx',
    receiveEmoji: '💱',
    pattern:
      /\b(?:convert\w*|convierte|convierta|convertir|cambiar|cambia|cambio\s+de\s+divisa|swap|intercambiar|fx|euros?\s+a\s+d[oó]lares?|d[oó]lares?\s+a\s+euros?)\b/iu,
  },
  {
    intent: 'wallet',
    receiveEmoji: '🏦',
    pattern:
      /\b(?:direcci[oó]n(?:es)?|address(?:es)?|depositar|deposit|fondear|fund|recibir|receive|wallet\s+address)\b/iu,
  },
  {
    intent: 'receipt',
    receiveEmoji: '🧾',
    pattern:
      /\b(?:receipt\w*|recibo\w*|comprobante\w*|invoice\w*|factura\w*|reimburse\w*|reembolso\w*|bill\w*|expense\w*|gasto\w*|pdf)\b/i,
  },
  {
    intent: 'compliance',
    receiveEmoji: '🪪',
    pattern:
      /\b(?:kyc|kyb|compliance|audit\w*|tax\w*|impuesto\w*|fiscal\w*|ein|vat|identity\s+check|verif(?:y|ication)|incorporat\w*)\b/i,
  },
  {
    intent: 'analytics',
    receiveEmoji: '📊',
    pattern:
      /\b(?:analytics|anal[ií]tica\w*|balance\w*|saldo\w*|cash\s*flow|runway|burn|metrics?|m[eé]trica\w*|report\w*|reporte\w*|dashboard|summary|kpi)\b/i,
  },
  {
    intent: 'collab',
    receiveEmoji: '🤝',
    pattern:
      /\b(?:draft\w*|borrador\w*|approv\w*|aprob\w*|workspace\w*|team\w*|equipo\w*|share\w*|collaborat\w*)\b/i,
  },
];

const GREETING_RE =
  /^[¿¡\s]*(?:hi+|hey+|hello+|hola+|buenas?(?:\s+(?:tardes|noches))?|buen(?:os)?\s+d[ií]as?|good\s+(?:morning|afternoon|evening))\b/i;

export function classifyInboundReaction(input: ClassifyInboundReactionInput): ChannelReactionPlan {
  const attachments = input.attachments ?? [];

  if (attachments.some((att) => att.kind === 'audio')) {
    return { receiveEmoji: '🎙️', intent: 'audio' };
  }

  if (attachments.some((att) => att.kind === 'image' || att.kind === 'pdf')) {
    return { receiveEmoji: '🧾', intent: 'receipt' };
  }

  const normalized = input.text.trim();
  if (normalized.length > 0) {
    for (const rule of TEXT_REACTION_RULES) {
      if (rule.pattern.test(normalized)) {
        return { receiveEmoji: rule.receiveEmoji, intent: rule.intent };
      }
    }
    if (GREETING_RE.test(normalized)) {
      return { receiveEmoji: '👋', intent: 'greeting' };
    }
  }

  return { receiveEmoji: '👀', intent: 'default' };
}

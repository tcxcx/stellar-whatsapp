import type { WhatsAppInteractiveReplyPayload } from './adapters/whatsapp';

const DAY_SECONDS = 86_400;

/** Meta redelivers for up to seven days. The extra day covers a last attempt that runs late. */
export const WHATSAPP_REDELIVERY_SECONDS = 8 * DAY_SECONDS;

/** A lease has to outlive every delivery that is still accepted, or an old one could run twice. */
export function replayLeaseSeconds(acceptedAgeSeconds?: number) {
  return (acceptedAgeSeconds || WHATSAPP_REDELIVERY_SECONDS) + DAY_SECONDS;
}

export interface WebhookReplayStore {
  markIfFresh(messageId: string, ttlSeconds: number, nowMs: number): Promise<boolean>;
}

const DEFAULT_MAX_ENTRIES = 10_000;

export function createMemoryWebhookReplayStore(
  maxEntries = DEFAULT_MAX_ENTRIES
): WebhookReplayStore {
  const seenUntilMs = new Map<string, number>();

  function pruneExpired(nowMs: number): void {
    for (const [key, expiresAtMs] of seenUntilMs) {
      if (expiresAtMs <= nowMs) {
        seenUntilMs.delete(key);
      }
    }
  }

  function evictIfFull(): void {
    while (seenUntilMs.size >= maxEntries) {
      const oldestKey = seenUntilMs.keys().next().value;
      if (oldestKey === undefined) break;
      seenUntilMs.delete(oldestKey);
    }
  }

  return {
    async markIfFresh(messageId: string, ttlSeconds: number, nowMs: number): Promise<boolean> {
      const normalized = messageId.trim();
      if (!normalized) return false;
      pruneExpired(nowMs);
      const existingExpiry = seenUntilMs.get(normalized);
      if (existingExpiry !== undefined && existingExpiry > nowMs) {
        return false;
      }
      evictIfFull();
      seenUntilMs.set(normalized, nowMs + Math.max(1, ttlSeconds) * 1000);
      return true;
    },
  };
}

export interface WhatsAppStatusEvent {
  readonly recipientId?: string;
  readonly callbackData?: string;
  readonly id: string;
  readonly status: 'sent' | 'delivered' | 'read' | 'failed' | 'deleted';
  readonly timestamp: string;
  readonly receivingPhoneNumberId?: string;
}

export interface WhatsAppWebhookLease {
  readonly kind: 'claimed';
  readonly pending?: readonly WhatsAppInteractiveReplyPayload[];
  save(replies: readonly WhatsAppInteractiveReplyPayload[]): Promise<void>;
  finish(state: 'retry' | 'done' | 'terminal'): Promise<void>;
}

export interface DurableWebhookReplayStore {
  claim(
    source: string,
    messageId: string,
    ttlSeconds: number
  ): Promise<WhatsAppWebhookLease | { kind: 'duplicate' } | { kind: 'busy' }>;
  status(
    source: string,
    messageId: string,
    status: WhatsAppStatusEvent['status'],
    ttlSeconds: number
  ): Promise<boolean>;
}

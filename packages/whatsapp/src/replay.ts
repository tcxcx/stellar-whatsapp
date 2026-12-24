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
      seenUntilMs.set(normalized, nowMs + Math.max(1, ttlSeconds) * 1000);
      return true;
    },
  };
}

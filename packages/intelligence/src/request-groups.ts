import type { HarnessStore } from '@stellar-whatsapp/db';

export interface RequestGroup {
  readonly kind: 'split';
  readonly id: string;
  readonly title: string;
  /** Every payment request in the group, so one line can list everyone's share. */
  readonly requestIds: readonly string[];
}

export type RequestGroups = (
  store: HarnessStore,
  requestIds: readonly string[]
) => Promise<ReadonlyMap<string, RequestGroup>>;

/** Where a bill split names the payment requests that belong to it. Keyed by request id. */
export const requestGroups: RequestGroups = async () => new Map();

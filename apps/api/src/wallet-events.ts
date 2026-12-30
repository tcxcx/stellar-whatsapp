import {
  type ClaimablePaymentLinkRecord,
  type D1DatabaseLike,
  type HarnessStore,
  hashSecretToken,
  type MerchantChargeRecord,
  type WalletApprovalSessionRecord,
} from '@stellar-whatsapp/db';
import { z } from 'zod';

import {
  type EventRoomState,
  type RoomSocket as EventSocket,
  SubscriptionRoom,
} from './mcp/subscription-room';
import { findWalletByPhone } from './wallet/payment';

declare const WebSocketPair: new () => { 0: WebSocket; 1: EventSocket };

export interface WalletEventRooms {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

export type WalletTopic = `ceremony:${string}` | `customer:${string}` | `charge:${string}`;

export class WalletEvents {
  constructor(private readonly state: EventRoomState) {}

  private directory?: SubscriptionRoom;

  private get subscribers() {
    return (this.directory ??= new SubscriptionRoom(this.state));
  }

  async alarm() {
    await this.subscribers.expire();
  }

  async fetch(request: Request) {
    if (new URL(request.url).pathname === '/mcp') return this.subscribers.fetch(request);
    if (request.method === 'POST') {
      for (const socket of this.state.getWebSockets()) {
        try {
          const endsAt = socket.deserializeAttachment();
          if (typeof endsAt === 'string') this.subscribers.notify(socket, endsAt);
          else if (typeof endsAt !== 'number' || endsAt <= Date.now())
            socket.close(1008, 'Expired');
          else socket.send('changed');
        } catch {
          socket.close(1011, 'Disconnected');
        }
      }
      return new Response(null, { status: 204 });
    }
    const expires = Number(request.headers.get('x-room-expiry'));
    if (
      request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
      !Number.isSafeInteger(expires) ||
      expires <= Date.now()
    )
      return new Response(null, { status: 403 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.state.acceptWebSocket(server);
    server.serializeAttachment(expires);
    server.send('ready');
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  webSocketMessage(socket: EventSocket) {
    socket.close(1008, 'Receive only');
  }

  webSocketClose(socket: EventSocket) {
    socket.close(1000);
  }

  webSocketError(socket: EventSocket) {
    socket.close(1011);
  }
}

export async function room(rooms: WalletEventRooms, topic: WalletTopic) {
  const name = await hashSecretToken(topic, 'pasillo:wallet-events:v1');
  return rooms.get(rooms.idFromName(name));
}

export async function subscribeToChanges(
  rooms: WalletEventRooms,
  topic: WalletTopic,
  expires: number
) {
  const target = await room(rooms, topic);
  return target.fetch(
    new Request('https://events.internal/', {
      headers: { Upgrade: 'websocket', 'x-room-expiry': String(expires) },
    })
  );
}

/** A table is shared, so a change to one seat is news to everyone sitting there. */
export async function customersAtTable(
  db: D1DatabaseLike,
  key: 'split_id' | 'request_id',
  ids: readonly string[],
  removedSeatId = ''
) {
  const statement = db
    .prepare(
      `SELECT DISTINCT wallet.customer_id AS id
       FROM split_seats seat
       JOIN customer_wallets wallet ON wallet.whatsapp_user_id IN (seat.phone,'+'||seat.phone)
       WHERE seat.split_id IN (
         SELECT split_id FROM split_seats WHERE ${key} IN (SELECT value FROM json_each(?))
       ) AND (seat.state IN ('matching','seated') OR seat.id=?)`
    )
    .bind(JSON.stringify(ids), removedSeatId) as ReturnType<D1DatabaseLike['prepare']>;
  const { results } = (await statement.all()) as { results: { id: string }[] };
  return results.map(({ id }) => id);
}

const nearbyReceiver = z.object({ actionMetadata: z.object({ nearbyCustomerId: z.string() }) });

export class WalletChanges {
  private readonly topics = new Set<WalletTopic>();
  private readonly requests = new Set<string>();
  private readonly stores = new WeakMap<HarnessStore, HarnessStore>();

  constructor(
    private readonly rooms: WalletEventRooms,
    private readonly db?: D1DatabaseLike
  ) {}

  customer(id?: string | null) {
    if (id) this.topics.add(`customer:${id}`);
  }

  private charge(value: MerchantChargeRecord | null) {
    if (!value) return;
    this.topics.add(`charge:${value.id}`);
    this.customer(value.merchantCustomerId);
    this.customer(value.payerCustomerId);
  }

  async publish() {
    if (this.db && this.requests.size) {
      try {
        const asked = [...this.requests];
        for (const id of await customersAtTable(this.db, 'request_id', asked)) this.customer(id);
      } catch {
        console.error('WALLET_EVENT_DELIVERY_FAILED');
      }
    }
    const deliveries = await Promise.allSettled(
      Array.from(this.topics, async (topic) => {
        const target = await room(this.rooms, topic);
        const res = await target.fetch(new Request('https://events.internal/', { method: 'POST' }));
        if (!res.ok) throw new Error('WALLET_EVENT_FAILED');
      })
    );
    if (deliveries.some((result) => result.status === 'rejected')) {
      console.error('WALLET_EVENT_DELIVERY_FAILED');
    }
  }

  observe(source: HarnessStore): HarnessStore {
    const previous = this.stores.get(source);
    if (previous) return previous;
    const ceremony = <T extends WalletApprovalSessionRecord | null>(record: T): T => {
      if (record) {
        this.topics.add(`ceremony:${record.intentId}`);
        this.customer(record.customerId);
        this.customer(
          nearbyReceiver.safeParse(record.prepared).data?.actionMetadata.nearbyCustomerId
        );
      }
      return record;
    };
    const customer = <T extends { readonly customerId: string } | null>(record: T): T => {
      this.customer(record?.customerId);
      return record;
    };
    const charge = <T extends MerchantChargeRecord | null>(record: T): T => {
      this.charge(record);
      return record;
    };
    const claim = async <T extends ClaimablePaymentLinkRecord | null>(record: T): Promise<T> => {
      this.customer(record?.senderCustomerId);
      this.customer(record?.claimedByCustomerId);
      if (record?.kind === 'payment_request') this.requests.add(record.id);
      if (record?.kind === 'payment_request' && record.recipientHint) {
        // The request is already saved, so a failed lookup may only cost the live update.
        const asked = await findWalletByPhone(source, record.recipientHint).catch(() => null);
        this.customer(asked?.customerId);
      }
      return record;
    };
    const store: HarnessStore = {
      ...source,
      upsertWalletCashflowEvent: async (input) => {
        const result = await source.upsertWalletCashflowEvent(input);
        this.customer(result.record.customerId);
        return result;
      },
      tombstoneWalletCashflowEvents: async (input) => {
        const count = await source.tombstoneWalletCashflowEvents(input);
        if (count) {
          for (const owner of await source.listWalletCashflowOwners(input)) this.customer(owner);
        }
        return count;
      },
      createMerchantCharge: async (input) => charge(await source.createMerchantCharge(input)),
      payMerchantChargeAtomic: async (input) => {
        const result = await source.payMerchantChargeAtomic(input);
        if (result.ok) charge(result.charge);
        return result;
      },
      cancelMerchantChargeAtomic: async (...args) =>
        charge(await source.cancelMerchantChargeAtomic(...args)),
      transitionMerchantReceipt: async (input) =>
        charge(await source.transitionMerchantReceipt(input)),
      markMerchantChargeRefundPending: async (...args) =>
        charge(await source.markMerchantChargeRefundPending(...args)),
      completeMerchantChargeRefund: async (...args) =>
        charge(await source.completeMerchantChargeRefund(...args)),
      updateWalletApprovalSessionExecution: async (...args) => {
        const record = ceremony(await source.updateWalletApprovalSessionExecution(...args));
        const effect = args[3];
        if (record && effect) {
          if ('request' in effect && effect.request) {
            this.customer(effect.request.senderCustomerId);
            this.requests.add(effect.request.id);
          }
          if ('kind' in effect) {
            if (effect.kind === 'merchant') this.charge(effect.charge);
            else this.customer(effect.link.claimedByCustomerId);
          }
        }
        return record;
      },
      consumeWalletApprovalSession: async (input) =>
        ceremony(await source.consumeWalletApprovalSession(input)),
      saveWalletApprovalSession: async (...args) =>
        ceremony(await source.saveWalletApprovalSession(...args)),
      saveTreasuryTransfer: async (input) => customer(await source.saveTreasuryTransfer(input)),
      transitionTreasuryTransfer: async (input) =>
        customer(await source.transitionTreasuryTransfer(input)),
      closeTreasuryTransfer: async (input) => customer(await source.closeTreasuryTransfer(input)),
      createFxRateAlert: async (input) => customer(await source.createFxRateAlert(input)),
      updateFxRateAlert: async (...args) => customer(await source.updateFxRateAlert(...args)),
      updateCustomerWalletLocale: async (...args) =>
        customer(await source.updateCustomerWalletLocale(...args)),
      updateCustomerWalletOnchainPolicy: async (...args) =>
        customer(await source.updateCustomerWalletOnchainPolicy(...args)),
      updateCustomerWalletHoldings: async (...args) =>
        customer(await source.updateCustomerWalletHoldings(...args)),
      upsertCustomerWallet: async (...args) => customer(await source.upsertCustomerWallet(...args)),
      upsertCustomerCompliance: async (input) =>
        customer(await source.upsertCustomerCompliance(input)),
      saveClaimablePaymentLink: async (input) =>
        claim(await source.saveClaimablePaymentLink(input)),
      updateClaimablePaymentLinkStatus: async (...args) =>
        claim(await source.updateClaimablePaymentLinkStatus(...args)),
      saveAnchorSession: async (input) => customer(await source.saveAnchorSession(input)),
      updateAnchorSessionStatus: async (...args) =>
        customer(await source.updateAnchorSessionStatus(...args)),
      upsertYieldPosition: async (input) => customer(await source.upsertYieldPosition(input)),
      upsertBeneficiary: async (input) => customer(await source.upsertBeneficiary(input)),
      deleteBeneficiary: async (...args) => {
        const deleted = await source.deleteBeneficiary(...args);
        if (deleted) this.customer(args[1]);
        return deleted;
      },
      saveRemittanceSettlement: async (input) =>
        customer(await source.saveRemittanceSettlement(input)),
      applyDepositReceiptStatus: async (...args) =>
        customer(await source.applyDepositReceiptStatus(...args)),
      updateRemittanceSettlement: async (...args) =>
        customer(await source.updateRemittanceSettlement(...args)),
      saveSessionDelegation: async (input) => customer(await source.saveSessionDelegation(input)),
      updateSessionDelegation: async (...args) =>
        customer(await source.updateSessionDelegation(...args)),
      stageApproval: async (input) => {
        const record = await source.stageApproval(input);
        this.customer(record.createdByUserId);
        return record;
      },
      decideApproval: async (input) => {
        const record = await source.decideApproval(input);
        this.customer(record?.createdByUserId);
        return record;
      },
    };
    this.stores.set(source, store);
    return store;
  }
}

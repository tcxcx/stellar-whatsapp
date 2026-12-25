import { z } from 'zod';

export type EcuadorBankId = 'produbanco' | 'pichincha';
export type SupportedCorridor = 'US-EC' | 'EU-EC' | 'EC-EC';
export type SettlementChain = 'XLM' | 'ARC' | 'AVAX' | 'BASE';
export type CircleSettlementCurrency = 'USD' | 'EUR';

export interface EcuadorBankAccount {
  readonly id: string;
  readonly customerId: string;
  readonly bankId: EcuadorBankId;
  readonly bankName: 'Produbanco' | 'Banco Pichincha';
  readonly accountType: 'savings' | 'checking';
  readonly accountNumber: string;
  readonly holderName: string;
  readonly cedulaOrRuc: string;
  readonly city?: string;
}

export interface RampQuote {
  readonly quoteId: string;
  readonly corridor: SupportedCorridor;
  readonly sendCurrency: 'USD' | 'EUR';
  readonly receiveCurrency: 'USD';
  readonly sendAmountCents: number;
  readonly feeCents: number;
  readonly feeBps: number;
  readonly fxRate: string;
  readonly receiveAmountCents: number;
  readonly requiresStableFx: boolean;
  readonly expiresAt: string;
}

export type OfframpSettlementState =
  | { readonly status: 'quoted'; readonly quoteId: string; readonly expiresAt: string }
  | { readonly status: 'kyc_required'; readonly quoteId: string; readonly diditSessionUrl: string }
  | {
      readonly status: 'awaiting_approval';
      readonly quoteId: string;
      readonly intentId: string;
      readonly approvalUrl: string;
    }
  | {
      readonly status: 'wallet_submitted';
      readonly quoteId: string;
      readonly chain: SettlementChain;
      readonly txHash: string;
    }
  | {
      readonly status: 'fx_converted';
      readonly quoteId: string;
      readonly stablefxTradeId: string;
      readonly settledUsdCents: number;
    }
  | {
      readonly status: 'circle_mint_redeemed';
      readonly quoteId: string;
      readonly circlePayoutId: string;
    }
  | {
      readonly status: 'bank_payout_pending';
      readonly quoteId: string;
      readonly bankId: EcuadorBankId;
      readonly bankReference: string;
    }
  | {
      readonly status: 'paid';
      readonly quoteId: string;
      readonly bankId: EcuadorBankId;
      readonly bankReference: string;
      readonly settledAt: string;
    }
  | {
      readonly status: 'failed';
      readonly quoteId: string;
      readonly reason: string;
      readonly refundable: boolean;
    };

export const CORRIDOR_FEE_BPS: Readonly<Record<SupportedCorridor, number>> = {
  'EC-EC': 40,
  'US-EC': 40,
  'EU-EC': 65,
};

export function centsToDollarString(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

export function dollarStringToCents(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '.') {
    throw new Error(`Invalid dollar string "${raw}".`);
  }
  const negative = trimmed.startsWith('-');
  const abs = negative ? trimmed.slice(1) : trimmed;
  const [whole = '0', frac = ''] = abs.split('.');
  const wholeNum = Number.parseInt(whole || '0', 10);
  const fracNum = Number.parseInt(frac.padEnd(2, '0').slice(0, 2), 10);
  if (!Number.isFinite(wholeNum) || !Number.isFinite(fracNum)) {
    throw new Error(`Invalid dollar string "${raw}".`);
  }
  const total = wholeNum * 100 + fracNum;
  return negative ? -total : total;
}

export function quoteEcuadorOfframp(input: {
  readonly sendAmountCents: number;
  readonly sendCurrency: 'USD' | 'EUR';
  readonly corridor?: SupportedCorridor;
  readonly eurToUsdRate?: number;
  readonly now?: Date;
}): RampQuote {
  if (!Number.isInteger(input.sendAmountCents) || input.sendAmountCents <= 0) {
    throw new Error('sendAmountCents must be a positive integer.');
  }
  const corridor: SupportedCorridor =
    input.corridor ?? (input.sendCurrency === 'EUR' ? 'EU-EC' : 'US-EC');
  const feeBps = CORRIDOR_FEE_BPS[corridor];
  const feeCents = Math.max(25, Math.round((input.sendAmountCents * feeBps) / 10_000));
  const netSendCents = Math.max(0, input.sendAmountCents - feeCents);
  const rate = input.sendCurrency === 'EUR' ? (input.eurToUsdRate ?? 1.085) : 1.0;
  const receiveAmountCents = Math.round(netSendCents * rate);
  const now = input.now ?? new Date();

  return {
    quoteId: `q_ec_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
    corridor,
    sendCurrency: input.sendCurrency,
    receiveCurrency: 'USD',
    sendAmountCents: input.sendAmountCents,
    feeCents,
    feeBps,
    fxRate: rate.toFixed(6),
    receiveAmountCents,
    requiresStableFx: input.sendCurrency !== 'USD',
    expiresAt: new Date(now.getTime() + 5 * 60_000).toISOString(),
  };
}

export interface CircleMintProviderConfig {
  readonly apiUrl: string;
  readonly apiKey?: string;
  readonly walletId?: string;
  readonly mock?: boolean;
  readonly fetchImpl?: typeof fetch;
}

export interface CircleMintTransferInput {
  readonly destinationAddress: string;
  readonly chain: SettlementChain;
  readonly addressTag?: string;
  readonly amountCents: number;
  readonly currency: CircleSettlementCurrency;
  readonly idempotencyKey: string;
}

export interface CircleMintProvider {
  healthCheck(): Promise<boolean>;
  redeemToUsdWire(input: {
    readonly amountCents: number;
    readonly currency: CircleSettlementCurrency;
    readonly idempotencyKey: string;
  }): Promise<{
    readonly payoutId: string;
    readonly status: 'pending' | 'completed';
    readonly mock: boolean;
  }>;
  transferAsset(input: CircleMintTransferInput): Promise<{
    readonly transferId: string;
    readonly status: 'pending' | 'completed' | 'failed';
    readonly txHash?: string;
    readonly mock: boolean;
  }>;
}

export function createCircleMintProvider(config: CircleMintProviderConfig): CircleMintProvider {
  const fetchImpl =
    config.fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch);
  const isMock = config.mock === true;

  async function circleFetch<T>(path: string, init?: RequestInit): Promise<T> {
    if (!config.apiKey) {
      throw new Error('CIRCLE_MINT_API_KEY is required when CIRCLE_MINT_MOCK is not enabled.');
    }
    const response = await fetchImpl(`${config.apiUrl.replace(/\/+$/, '')}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
        ...init?.headers,
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Circle Mint API ${response.status}: ${text.slice(0, 200)}`);
    }
    return (await response.json()) as T;
  }

  return {
    async healthCheck() {
      if (isMock) return true;
      try {
        await circleFetch('/v1/businessAccount/wallets');
        return true;
      } catch {
        return false;
      }
    },

    async redeemToUsdWire(input) {
      if (isMock) {
        return {
          payoutId: `cm_pay_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
          status: 'completed',
          mock: true,
        };
      }
      const res = await circleFetch<{ data: { id: string; status: string } }>('/v1/payouts', {
        method: 'POST',
        body: JSON.stringify({
          amount: {
            amount: centsToDollarString(input.amountCents),
            currency: input.currency,
          },
          destination: { type: 'wire' },
          idempotencyKey: input.idempotencyKey,
        }),
      });
      return {
        payoutId: res.data.id,
        status: res.data.status === 'complete' ? 'completed' : 'pending',
        mock: false,
      };
    },

    async transferAsset(input) {
      if (input.chain === 'XLM' && input.destinationAddress.startsWith('C')) {
        throw new Error(
          'Circle Mint classic Stellar payouts require a classic G... treasury address; route through Pasillo classic treasury hub then SAC transfer to user C... smart account.'
        );
      }
      if (isMock) {
        const suffix = crypto.randomUUID().replace(/-/g, '');
        return {
          transferId: `cm_tx_${suffix.slice(0, 16)}`,
          status: 'completed',
          txHash: input.chain === 'XLM' ? suffix.repeat(2).slice(0, 64) : `0x${suffix}${suffix}`,
          mock: true,
        };
      }
      const res = await circleFetch<{
        data: { id: string; status: string; transactionHash?: string };
      }>('/v1/businessAccount/transfers', {
        method: 'POST',
        body: JSON.stringify({
          source: { type: 'wallet', id: config.walletId },
          destination: {
            type: 'blockchain',
            address: input.destinationAddress,
            chain: input.chain,
            ...(input.addressTag ? { addressTag: input.addressTag } : {}),
          },
          amount: {
            amount: centsToDollarString(input.amountCents),
            currency: input.currency,
          },
          idempotencyKey: input.idempotencyKey,
        }),
      });
      return {
        transferId: res.data.id,
        status:
          res.data.status === 'complete'
            ? 'completed'
            : res.data.status === 'failed'
              ? 'failed'
              : 'pending',
        txHash: res.data.transactionHash,
        mock: false,
      };
    },
  };
}

export interface EcuadorBankReleaseInstruction {
  readonly releaseId: string;
  readonly bankId: EcuadorBankId;
  readonly amountCents: number;
  readonly recipientName: string;
  readonly recipientCedulaOrRuc: string;
  readonly recipientAccountNumber: string;
  readonly reference: string;
}

export interface EcuadorBankReleaseResult {
  readonly releaseId: string;
  readonly bankId: EcuadorBankId;
  readonly status: 'pending' | 'completed' | 'failed';
  readonly bankReference: string;
  readonly mock: boolean;
}

const ProdubancoWebhookSchema = z.object({
  transaction_id: z.string().min(1),
  amount: z.number().positive(),
  sender_name: z.string().min(1),
  sender_document_id: z.string().min(1),
  reference: z.string().optional(),
  timestamp: z.string().optional(),
});

const PichinchaWebhookSchema = z.object({
  id: z.string().min(1),
  monto: z.number().positive(),
  nombre_emisor: z.string().min(1),
  cedula: z.string().min(1),
  referencia: z.string().optional(),
  fecha: z.string().optional(),
});

export interface EcuadorBankAdapter {
  readonly bankId: EcuadorBankId;
  readonly bankName: 'Produbanco' | 'Banco Pichincha';
  releaseUsd(instruction: EcuadorBankReleaseInstruction): Promise<EcuadorBankReleaseResult>;
  parseDepositWebhook(payload: unknown): {
    readonly bankId: EcuadorBankId;
    readonly depositId: string;
    readonly amountCents: number;
    readonly senderName: string;
    readonly senderDocumentId: string;
    readonly reference: string;
    readonly confirmedAt: string;
  };
}

export function createEcuadorBankAdapter(config: {
  readonly bankId: EcuadorBankId;
  readonly apiUrl?: string;
  readonly apiKey?: string;
  readonly mock?: boolean;
  readonly fetchImpl?: typeof fetch;
}): EcuadorBankAdapter {
  const bankName = config.bankId === 'produbanco' ? 'Produbanco' : 'Banco Pichincha';
  const prefix = config.bankId === 'produbanco' ? 'PB' : 'BP';
  const fetchImpl =
    config.fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch);

  return {
    bankId: config.bankId,
    bankName,

    async releaseUsd(instruction) {
      if (config.mock === true || !config.apiUrl) {
        const shouldFail =
          instruction.recipientAccountNumber === 'REJECT' || instruction.amountCents % 100 === 13;
        return {
          releaseId: instruction.releaseId,
          bankId: config.bankId,
          status: shouldFail ? 'failed' : 'completed',
          bankReference: `${prefix}-${instruction.releaseId.slice(0, 12).toUpperCase()}`,
          mock: true,
        };
      }

      const response = await fetchImpl(
        `${config.apiUrl.replace(/\/+$/, '')}/core/${config.bankId}/releases`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': config.apiKey ?? '',
          },
          body: JSON.stringify({
            releaseId: instruction.releaseId,
            amount: instruction.amountCents,
            recipientName: instruction.recipientName,
            recipientDocumentId: instruction.recipientCedulaOrRuc,
            recipientBankAccount: instruction.recipientAccountNumber,
            reference: instruction.reference,
          }),
          signal: AbortSignal.timeout(15_000),
        }
      );
      if (!response.ok) {
        return {
          releaseId: instruction.releaseId,
          bankId: config.bankId,
          status: 'pending',
          bankReference: `${prefix}-${instruction.releaseId.slice(0, 12).toUpperCase()}`,
          mock: false,
        };
      }
      const data = (await response.json()) as {
        status?: string;
        bankReference?: string;
      };
      return {
        releaseId: instruction.releaseId,
        bankId: config.bankId,
        status: data.status === 'completed' || data.status === 'failed' ? data.status : 'pending',
        bankReference:
          data.bankReference ?? `${prefix}-${instruction.releaseId.slice(0, 12).toUpperCase()}`,
        mock: false,
      };
    },

    parseDepositWebhook(payload) {
      if (config.bankId === 'produbanco') {
        const parsed = ProdubancoWebhookSchema.parse(payload);
        return {
          bankId: 'produbanco',
          depositId: parsed.transaction_id,
          amountCents: dollarStringToCents(String(parsed.amount)),
          senderName: parsed.sender_name,
          senderDocumentId: parsed.sender_document_id,
          reference: parsed.reference ?? '',
          confirmedAt: parsed.timestamp ?? new Date().toISOString(),
        };
      }
      const parsed = PichinchaWebhookSchema.parse(payload);
      return {
        bankId: 'pichincha',
        depositId: parsed.id,
        amountCents: dollarStringToCents(String(parsed.monto)),
        senderName: parsed.nombre_emisor,
        senderDocumentId: parsed.cedula,
        reference: parsed.referencia ?? '',
        confirmedAt: parsed.fecha ?? new Date().toISOString(),
      };
    },
  };
}

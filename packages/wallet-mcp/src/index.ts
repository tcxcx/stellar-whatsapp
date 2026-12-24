import { quoteEcuadorOfframp } from '@stellar-whatsapp/ramp-core';
import {
  type CanonicalTransferIntent,
  type CustomerDisplayCurrency,
  type PreparedTransaction,
  summarizeBalancesAsFiat,
  type TransactionSimulationResult,
  type WalletAccountRecord,
  type WalletAdapter,
} from '@stellar-whatsapp/wallet-core';
import { evaluateWalletPolicy, type WalletPolicyConfig } from '@stellar-whatsapp/wallet-policy';
import { buildRemittanceQuoteCard, type ChannelCard } from '@stellar-whatsapp/whatsapp';

export interface WalletMcpToolSchemaProperty {
  readonly type: 'string' | 'number' | 'integer' | 'boolean' | 'array';
  readonly description: string;
  readonly enum?: readonly string[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly items?: { readonly type: 'string' };
}

export interface WalletMcpToolDescriptor {
  readonly name: string;
  readonly toolset: 'wallet';
  readonly description: string;
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly inputSchema: {
    readonly type: 'object';
    readonly properties: Record<string, WalletMcpToolSchemaProperty>;
    readonly required: readonly string[];
    readonly additionalProperties: false;
  };
  readonly tsSignature: string;
}

export interface StagedWalletApprovalIntent {
  readonly intentId: string;
  readonly intentHash: string;
  readonly approvalUrl: string;
  readonly expiresAt: string;
  readonly prepared: PreparedTransaction;
  readonly simulation: TransactionSimulationResult;
  readonly whatsappCard: ChannelCard;
}

export interface WalletMcpRuntimeDeps {
  readonly stellarAdapter: WalletAdapter;
  readonly evmAdapter?: WalletAdapter;
  readonly approvalBaseUrl: string;
  readonly getCustomerAccount: (
    customerId: string,
    family: 'stellar' | 'evm'
  ) => Promise<WalletAccountRecord | null>;
  readonly getPolicyForCustomer: (customerId: string) => Promise<WalletPolicyConfig>;
  readonly mintApprovalLink: (input: {
    readonly customerId: string;
    readonly prepared: PreparedTransaction;
    readonly simulation: TransactionSimulationResult;
  }) => Promise<{ readonly intentId: string; readonly approvalUrl: string }>;
  readonly resolveTreasuryHubAddress: (family: 'stellar' | 'evm') => string;
  readonly now?: () => Date;
}

export const WALLET_MCP_TOOL_DESCRIPTORS: readonly WalletMcpToolDescriptor[] = [
  {
    name: 'wallet.get_fiat_balance',
    toolset: 'wallet',
    description:
      'Read customer fiat balance summary (USD, EUR) across smart accounts without exposing raw blockchain details.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        customerId: { type: 'string', description: 'Authenticated customer identifier.' },
        primaryCurrency: {
          type: 'string',
          enum: ['USD', 'EUR'],
          description: 'Customer display currency (default USD).',
        },
      },
      required: ['customerId'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_fiat_balance(args: { customerId: string; primaryCurrency?: "USD" | "EUR" }): Promise<{ primaryCurrency: "USD" | "EUR"; totalAvailableCents: number; currencies: Array<{ currency: "USD" | "EUR"; availableCents: number }> }>',
  },
  {
    name: 'wallet.quote_remittance',
    toolset: 'wallet',
    description:
      'Quote an Ecuador bank remittance in pure fiat (USD or EUR) showing send amount, fee, and net amount received.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        sendAmountCents: {
          type: 'integer',
          minimum: 100,
          maximum: 500_000,
          description: 'Amount to send in integer cents.',
        },
        sendCurrency: {
          type: 'string',
          enum: ['USD', 'EUR'],
          description: 'Source fiat currency (default USD).',
        },
      },
      required: ['sendAmountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.quote_remittance(args: { sendAmountCents: number; sendCurrency?: "USD" | "EUR" }): Promise<{ quoteId: string; sendAmountCents: number; feeCents: number; receiveAmountCents: number; receiveCurrency: "USD"; expiresAt: string }>',
  },
  {
    name: 'wallet.prepare_remittance',
    toolset: 'wallet',
    description:
      'Prepare, policy-check, and simulate a remittance intent; returns a single-use passkey approval link without moving funds.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        customerId: { type: 'string', description: 'Authenticated customer identifier.' },
        beneficiaryId: { type: 'string', description: 'Saved beneficiary identifier.' },
        recipientName: { type: 'string', description: 'Recipient display name.' },
        bankName: {
          type: 'string',
          enum: ['Produbanco', 'Banco Pichincha'],
          description: 'Ecuador destination bank.',
        },
        destinationCity: {
          type: 'string',
          description: 'Destination city (default Quito, Ecuador).',
        },
        sendAmountCents: {
          type: 'integer',
          minimum: 100,
          maximum: 500_000,
          description: 'Amount to send in integer cents.',
        },
        sendCurrency: {
          type: 'string',
          enum: ['USD', 'EUR'],
          description: 'Source fiat currency (default USD).',
        },
        locale: {
          type: 'string',
          enum: ['es', 'en'],
          description: 'Customer language for the WhatsApp approval card (default es).',
        },
      },
      required: ['customerId', 'beneficiaryId', 'recipientName', 'bankName', 'sendAmountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.prepare_remittance(args: { customerId: string; beneficiaryId: string; recipientName: string; bankName: "Produbanco" | "Banco Pichincha"; destinationCity?: string; sendAmountCents: number; sendCurrency?: "USD" | "EUR"; locale?: "es" | "en" }): Promise<{ intentId: string; approvalUrl: string; expiresAt: string; sendAmountCents: number; feeCents: number; receiveAmountCents: number; simulatedOk: true }>',
  },
  {
    name: 'wallet.get_transfer_status',
    toolset: 'wallet',
    description: 'Check settlement status and receipt for a submitted customer remittance.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        txHash: { type: 'string', description: 'Settlement transaction hash.' },
        rail: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet', 'arc-testnet', 'avalanche-fuji'],
          description: 'Internal settlement rail (default stellar-testnet).',
        },
      },
      required: ['txHash'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_transfer_status(args: { txHash: string; rail?: "stellar-testnet" | "stellar-mainnet" | "arc-testnet" | "avalanche-fuji" }): Promise<{ status: "pending" | "confirmed" | "failed"; confirmedAt?: string }>',
  },
];

export const FORBIDDEN_ARBITRARY_CALL_NAMES = new Set([
  'wallet.call_contract',
  'wallet.raw_transaction',
  'wallet.sign_xdr',
  'wallet.sign_raw_hash',
  'wallet.export_private_key',
]);

export function createWalletMcpExecutor(deps: WalletMcpRuntimeDeps) {
  const nowFn = deps.now ?? (() => new Date());

  return {
    descriptors: WALLET_MCP_TOOL_DESCRIPTORS,

    async execute(
      toolName: string,
      args: Record<string, unknown>,
      options: { readonly readOnly: boolean }
    ): Promise<Record<string, unknown>> {
      if (FORBIDDEN_ARBITRARY_CALL_NAMES.has(toolName)) {
        throw new Error(
          `SECURITY_BLOCK: Tool "${toolName}" is permanently prohibited on financial MCP surfaces.`
        );
      }
      const descriptor = WALLET_MCP_TOOL_DESCRIPTORS.find((t) => t.name === toolName);
      if (!descriptor) {
        throw new Error(`Unknown wallet MCP tool "${toolName}".`);
      }
      if (options.readOnly && !descriptor.readOnly) {
        throw new Error(`Tool "${toolName}" is blocked in read-only mode.`);
      }

      if (toolName === 'wallet.get_fiat_balance') {
        const customerId = String(args['customerId'] ?? '').trim();
        const primaryCurrency = (
          args['primaryCurrency'] === 'EUR' ? 'EUR' : 'USD'
        ) as CustomerDisplayCurrency;
        const [stellarAcc, evmAcc] = await Promise.all([
          deps.getCustomerAccount(customerId, 'stellar'),
          deps.evmAdapter ? deps.getCustomerAccount(customerId, 'evm') : Promise.resolve(null),
        ]);
        const balances = [
          ...(stellarAcc ? await deps.stellarAdapter.getBalances({ account: stellarAcc }) : []),
          ...(evmAcc && deps.evmAdapter
            ? await deps.evmAdapter.getBalances({ account: evmAcc })
            : []),
        ];
        const summary = summarizeBalancesAsFiat(customerId, balances, primaryCurrency, nowFn());
        return {
          customerId: summary.customerId,
          primaryCurrency: summary.primaryCurrency,
          totalAvailableCents: summary.totalAvailableCents,
          currencies: summary.currencies,
          updatedAt: summary.updatedAt,
        };
      }

      if (toolName === 'wallet.quote_remittance') {
        const sendAmountCents = Number(args['sendAmountCents']);
        const sendCurrency = args['sendCurrency'] === 'EUR' ? 'EUR' : 'USD';
        const quote = quoteEcuadorOfframp({
          sendAmountCents,
          sendCurrency,
          now: nowFn(),
        });
        return {
          quoteId: quote.quoteId,
          corridor: quote.corridor,
          sendCurrency: quote.sendCurrency,
          receiveCurrency: quote.receiveCurrency,
          sendAmountCents: quote.sendAmountCents,
          feeCents: quote.feeCents,
          receiveAmountCents: quote.receiveAmountCents,
          expiresAt: quote.expiresAt,
        };
      }

      if (toolName === 'wallet.prepare_remittance') {
        const customerId = String(args['customerId'] ?? '').trim();
        const beneficiaryId = String(args['beneficiaryId'] ?? '').trim();
        const recipientName = String(args['recipientName'] ?? '').trim();
        const bankName = args['bankName'] === 'Banco Pichincha' ? 'Banco Pichincha' : 'Produbanco';
        const destinationCity =
          typeof args['destinationCity'] === 'string' && args['destinationCity'].trim()
            ? args['destinationCity'].trim()
            : 'Quito, Ecuador';
        const sendAmountCents = Number(args['sendAmountCents']);
        const sendCurrency = (
          args['sendCurrency'] === 'EUR' ? 'EUR' : 'USD'
        ) as CustomerDisplayCurrency;
        const locale = args['locale'] === 'en' ? 'en' : 'es';

        const account = await deps.getCustomerAccount(customerId, 'stellar');
        if (!account) {
          throw new Error(`No smart account found for customer "${customerId}".`);
        }

        const quote = quoteEcuadorOfframp({
          sendAmountCents,
          sendCurrency,
          now: nowFn(),
        });

        const now = nowFn();
        const intent: CanonicalTransferIntent = {
          intentId: `wint_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
          customerId,
          lane: 'customer_self_custody',
          actionKind: 'fiat_remittance_payout',
          family: 'stellar',
          network: account.network,
          walletAddress: account.address,
          asset: sendCurrency === 'EUR' ? 'EURC' : 'USDC',
          assetDecimals: 7,
          recipientAddress: deps.resolveTreasuryHubAddress('stellar'),
          recipientMemo: String(Math.floor(100_000 + Math.random() * 899_999)),
          beneficiaryId,
          amountMinor: (BigInt(quote.sendAmountCents) * 100_000n).toString(),
          feeMinor: (BigInt(quote.feeCents) * 100_000n).toString(),
          displayCurrency: sendCurrency,
          displayAmountCents: quote.sendAmountCents,
          displayFeeCents: quote.feeCents,
          nonce: `n_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          expiresAt: quote.expiresAt,
          createdAt: now.toISOString(),
        };

        const policy = await deps.getPolicyForCustomer(customerId);
        const policyDecision = evaluateWalletPolicy({
          intent,
          authMethod: 'passkey_webauthn',
          policy,
          now,
        });
        if (!policyDecision.allowed) {
          throw new Error(`POLICY_DENIED (${policyDecision.code}): ${policyDecision.reason}`);
        }

        const prepared = await deps.stellarAdapter.prepareTransaction({ account, intent });
        const simulation = await deps.stellarAdapter.simulateTransaction({ prepared });
        if (!simulation.ok) {
          throw new Error(`SIMULATION_FAILED: ${simulation.error ?? 'Unknown simulation error'}`);
        }

        const minted = await deps.mintApprovalLink({
          customerId,
          prepared,
          simulation,
        });

        const whatsappCard = buildRemittanceQuoteCard({
          locale,
          recipientName,
          destinationCountry: destinationCity,
          bankName,
          sendAmountMinor: BigInt(quote.sendAmountCents),
          sendCurrency: quote.sendCurrency,
          feeAmountMinor: BigInt(quote.feeCents),
          feeCurrency: quote.sendCurrency,
          receiveAmountMinor: BigInt(quote.receiveAmountCents),
          receiveCurrency: 'USD',
          approvalUrl: minted.approvalUrl,
          expiresInMinutes: 5,
        });

        return {
          intentId: minted.intentId,
          intentHash: prepared.intentHash,
          approvalUrl: minted.approvalUrl,
          expiresAt: quote.expiresAt,
          sendAmountCents: quote.sendAmountCents,
          feeCents: quote.feeCents,
          receiveAmountCents: quote.receiveAmountCents,
          simulatedOk: true,
          requiresPasskey: true,
          whatsappCard,
        };
      }

      const txHash = String(args['txHash'] ?? '').trim();
      const rail =
        args['rail'] === 'arc-testnet' ||
        args['rail'] === 'avalanche-fuji' ||
        args['rail'] === 'stellar-mainnet'
          ? args['rail']
          : 'stellar-testnet';
      const adapter =
        rail.startsWith('stellar') || !deps.evmAdapter ? deps.stellarAdapter : deps.evmAdapter;
      const status = await adapter.getTransactionStatus({ network: rail, txHash });
      return {
        status: status.status,
        confirmedAt: status.confirmedAt,
        failureReason: status.failureReason,
      };
    },
  };
}

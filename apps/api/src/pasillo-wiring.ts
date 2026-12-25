import {
  type CustomerWalletRecord,
  DEMO_WORKSPACE_ID,
  type HarnessStore,
  type PendingApprovalRecord,
} from '@stellar-whatsapp/db';
import type { WalletPortfolioSummary } from '@stellar-whatsapp/intelligence';
import {
  type ArcChainId,
  CURRENCY_USD_REFERENCE_RATES,
  getCanonicalArcRegistry,
} from '@stellar-whatsapp/stablefx-client';
import {
  type CanonicalTransferIntent,
  type CustomerDisplayCurrency,
  type ForeignCurrencyHolding,
  type MulticurrencyWalletNetwork,
  summarizeUnifiedMulticurrencyPortfolio,
  type WalletAccountRecord,
} from '@stellar-whatsapp/wallet-core';
import { type ArcNetwork, readArcMulticurrencyBalances } from '@stellar-whatsapp/wallet-evm';
import {
  STELLAR_PINNED_CONTRACTS,
  STELLAR_USDC_DECIMALS,
  type StellarNetwork,
  type StellarWalletAdapter,
} from '@stellar-whatsapp/wallet-stellar';
import {
  assertFiatCustomerCopy,
  type ChannelCard,
  type MintedApprovalIntent,
  type OutboundChannelReply,
  type PasilloChannelHooks,
} from '@stellar-whatsapp/whatsapp';

export interface PasilloServiceFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface CreatePasilloWiringInput {
  readonly store: HarnessStore;
  readonly approvalService: PasilloServiceFetcher;
  readonly approvalPublicUrl?: string;
  readonly stellarAdapter: StellarWalletAdapter;
  readonly liveRpc: boolean;
  readonly arcRpcUrl?: string;
  readonly goldskyEdgeApiKey?: string;
  readonly defaultTreasuryAddress?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now: () => Date;
}

export const DEFAULT_STELLAR_TREASURY_ADDRESS =
  'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

const DEFAULT_DETERMINISTIC_USD_CENTS = 50_000;
const DEFAULT_DETERMINISTIC_USD_MINOR = '5000000000';
const STELLAR_STRKEY_RE = /^[GC][A-Z2-7]{55}$/;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

const CURRENCY_TO_ARC_ASSET: Readonly<Record<string, string>> = {
  USD: 'USDC',
  EUR: 'EURC',
  MXN: 'MXNB',
  BRL: 'BRLA',
  GBP: 'GBPA',
  JPY: 'JPYC',
  CAD: 'QCAD',
  AUD: 'AUDD',
  CHF: 'CHFAU',
  SEK: 'SEKAU',
  KRW: 'KRW1',
  ZAR: 'ZARU',
  PHP: 'PHPC',
};

const CURRENCY_SYMBOL_PREFIX: Readonly<Record<string, string>> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  MXN: '$',
  BRL: 'R$',
  CAD: 'CA$',
  AUD: 'A$',
  CHF: 'CHF ',
  SEK: 'kr ',
  KRW: '₩',
  ZAR: 'R',
  PHP: '₱',
};

const ALLOWED_HOLDING_NETWORKS: ReadonlySet<string> = new Set([
  'stellar-testnet',
  'stellar-mainnet',
  'arc-testnet',
  'arc-mainnet',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function formatCentsWithCode(amountCents: number, currency: string): string {
  const code = currency.trim().toUpperCase();
  const symbol = code === 'EUR' ? '€' : code === 'GBP' ? '£' : '$';
  return `${symbol}${(amountCents / 100).toFixed(2)} ${code}`;
}

function formatCurrencyDisplayAmount(currencyCode: string, displayAmount: string): string {
  const code = currencyCode.trim().toUpperCase();
  const prefix = CURRENCY_SYMBOL_PREFIX[code] ?? '';
  return `${prefix}${displayAmount}`;
}

function rewritePublicOrigin(rawUrl: string, publicOrigin: string | undefined): string {
  if (!publicOrigin) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const base = publicOrigin.replace(/\/+$/, '');
    return `${base}${parsed.pathname}${parsed.search}`;
  } catch {
    return rawUrl;
  }
}

function toSafeCustomerLabel(value: string | undefined, fallback: string): string {
  const candidate = value?.trim();
  if (!candidate) return fallback;
  try {
    assertFiatCustomerCopy(candidate);
    return candidate;
  } catch {
    return fallback;
  }
}

function toBeneficiaryId(value: string | undefined, fallbackName: string): string {
  const raw = (value?.trim() || fallbackName)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `ben_${raw || 'recipient'}`.slice(0, 64);
}

function resolveStellarNetwork(network: string): StellarNetwork {
  return network === 'stellar-mainnet' ? 'stellar-mainnet' : 'stellar-testnet';
}

function resolveArcNetwork(network: string): ArcNetwork {
  return network === 'arc-mainnet' ? 'arc-mainnet' : 'arc-testnet';
}

function buildStellarAccountRecord(wallet: CustomerWalletRecord): WalletAccountRecord {
  return {
    accountId: `swa_${wallet.customerId}`,
    customerId: wallet.customerId,
    lane: 'customer_self_custody',
    family: 'stellar',
    network: resolveStellarNetwork(wallet.stellarNetwork),
    address: wallet.stellarAddress,
    contractVersion: `oz-stellar-accounts@${STELLAR_PINNED_CONTRACTS.ozAccountsVersion}`,
    codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
    primaryPasskeyId: wallet.passkeyCredentialId,
    recoveryGuardianIds: [],
    deployed: wallet.stellarDeployed,
    createdAt: wallet.createdAt,
  };
}

function parsePersistedHolding(entry: Record<string, unknown>): ForeignCurrencyHolding | null {
  if (entry['synthetic'] !== false) return null;
  const currencyCode = readNonEmptyString(entry['currencyCode'])?.toUpperCase();
  const tokenSymbol = readNonEmptyString(entry['tokenSymbol'])?.toUpperCase();
  const network = readNonEmptyString(entry['network']);
  const rawAmount = readNonEmptyString(entry['rawAmount']);
  const displayAmount = readNonEmptyString(entry['displayAmount']);
  const decimals = entry['decimals'];
  const usdEquivalentCents = entry['usdEquivalentCents'];

  if (
    !currencyCode ||
    !tokenSymbol ||
    !network ||
    !ALLOWED_HOLDING_NETWORKS.has(network) ||
    !rawAmount ||
    !/^\d+$/.test(rawAmount) ||
    !displayAmount ||
    typeof decimals !== 'number' ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 18 ||
    typeof usdEquivalentCents !== 'number' ||
    !Number.isSafeInteger(usdEquivalentCents) ||
    usdEquivalentCents < 0
  ) {
    return null;
  }

  return {
    currencyCode,
    tokenSymbol,
    network: network as MulticurrencyWalletNetwork,
    decimals,
    rawAmount,
    displayAmount,
    usdEquivalentCents,
    synthetic: false,
  };
}

function mapCurrencyToArcAsset(currency: string): string {
  const normalized = currency.trim().toUpperCase();
  return CURRENCY_TO_ARC_ASSET[normalized] ?? 'EURC';
}

function classifyApprovalKind(
  approval: PendingApprovalRecord
): 'fx_convert' | 'transfer' | 'other' {
  const payloadKind = readNonEmptyString(approval.payload['kind']);
  if (
    approval.actionType === 'multicurrency_fx_convert' ||
    payloadKind === 'multicurrency_fx_convert'
  ) {
    return 'fx_convert';
  }
  if (
    approval.actionType === 'whatsapp.execute_transfer' ||
    approval.actionType === 'whatsapp_stellar_transfer' ||
    approval.actionType === 'remittance_send_usd' ||
    payloadKind === 'remittance_send_usd' ||
    payloadKind === 'whatsapp_stellar_transfer'
  ) {
    return 'transfer';
  }
  return 'other';
}

async function postApprovalJson(
  approvalService: PasilloServiceFetcher,
  path: string,
  body: Record<string, unknown>
): Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly data: Record<string, unknown> | null;
}> {
  const response = await approvalService.fetch(
    new Request(`http://approval.internal${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
  const parsed: unknown = await response.json().catch(() => null);
  return {
    ok: response.ok,
    status: response.status,
    data: isRecord(parsed) ? parsed : null,
  };
}

export function createUrlServiceFetcher(
  baseUrl: string,
  fetchImpl?: typeof fetch
): PasilloServiceFetcher {
  const origin = baseUrl.replace(/\/+$/, '');
  const transport: typeof fetch =
    fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);
  return {
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const req = input instanceof Request ? input : new Request(input, init);
      const parsed = new URL(req.url);
      const targetUrl = `${origin}${parsed.pathname}${parsed.search}`;
      const method = req.method.toUpperCase();
      const body = method === 'GET' || method === 'HEAD' ? undefined : await req.arrayBuffer();
      return transport(
        new Request(targetUrl, {
          method,
          headers: req.headers,
          ...(body !== undefined ? { body } : {}),
        })
      );
    },
  };
}

export function createPasilloChannelHooks(input: CreatePasilloWiringInput): PasilloChannelHooks {
  const { store, approvalService, approvalPublicUrl, stellarAdapter, defaultTreasuryAddress, now } =
    input;

  return {
    async ensureCustomerOnboarded({ externalUserId, displayName }) {
      const wallet = await store.getCustomerWalletByWhatsApp(externalUserId);
      if (wallet) {
        return {
          kind: 'ready',
          workspaceId: wallet.workspaceId,
          userId: wallet.customerId,
          customerId: wallet.customerId,
        };
      }

      const customerId = `wa_${externalUserId.replace(/[^a-zA-Z0-9]/g, '')}`;
      const safeName = toSafeCustomerLabel(displayName, 'Cliente Pasillo');
      const res = await postApprovalJson(approvalService, '/v1/onboarding/sessions', {
        customerId,
        workspaceId: DEMO_WORKSPACE_ID,
        whatsappUserId: externalUserId,
        displayName: safeName,
      });

      const rawOnboardingUrl = res.ok ? readNonEmptyString(res.data?.['onboardingUrl']) : undefined;
      if (!res.ok || !res.data?.['ok'] || !rawOnboardingUrl) {
        const errorDetail = readNonEmptyString(res.data?.['error']) ?? `HTTP ${res.status}`;
        throw new Error(`Failed to create onboarding session: ${errorDetail}`);
      }

      const onboardingUrl = rewritePublicOrigin(rawOnboardingUrl, approvalPublicUrl);
      const text =
        '¡Hola! Activa tu cuenta Pasillo una sola vez con tu huella o Face ID para consultar tu saldo, enviar dinero y cambiar divisas desde WhatsApp.';
      const cardTitle = 'Activar cuenta Pasillo';
      const cardBody =
        'Configura tu huella o Face ID una sola vez para proteger tu cuenta, consultar tu saldo, enviar dinero y cambiar divisas con seguridad.';
      const actionLabel = 'Activar cuenta';
      assertFiatCustomerCopy(`${text} ${cardTitle} ${cardBody} ${actionLabel}`);

      const reply: OutboundChannelReply = {
        channel: 'whatsapp',
        threadId: externalUserId,
        text,
        outcomeReaction: 'clarify',
        approvalUrls: [onboardingUrl],
        card: {
          title: cardTitle,
          body: cardBody,
          severity: 'info',
          actions: [
            {
              kind: 'url',
              label: actionLabel,
              url: onboardingUrl,
            },
          ],
        },
      };

      return { kind: 'needs_onboarding', reply };
    },

    async mintPasskeyApprovalCard({
      approval,
      customerId,
      threadId,
    }): Promise<MintedApprovalIntent | null> {
      const kind = classifyApprovalKind(approval);
      if (kind === 'other') return null;

      const wallet = await store.getCustomerWallet(customerId);
      if (!wallet || !STELLAR_STRKEY_RE.test(wallet.stellarAddress)) {
        return null;
      }

      const account = buildStellarAccountRecord(wallet);
      const nowDate = now();
      const expiresAt = new Date(nowDate.getTime() + 300_000).toISOString();

      if (kind === 'fx_convert') {
        if (!EVM_ADDRESS_RE.test(wallet.arcAddress)) {
          return null;
        }
        const fromCurrency = (
          readNonEmptyString(approval.payload['fromCurrency']) ??
          approval.currency ??
          'USD'
        ).toUpperCase();
        const toCurrency = (
          readNonEmptyString(approval.payload['toCurrency']) ??
          (fromCurrency === 'USD' ? 'EUR' : 'USD')
        ).toUpperCase();
        const rawPayloadAmount = approval.payload['amountCents'];
        const amountCents =
          typeof rawPayloadAmount === 'number' &&
          Number.isFinite(rawPayloadAmount) &&
          rawPayloadAmount > 0
            ? Math.round(rawPayloadAmount)
            : Math.max(1, approval.amountCents);
        const toAsset = mapCurrencyToArcAsset(toCurrency);
        const amountMinor = (BigInt(amountCents) * 100_000n).toString();
        const intentId = `wint_fx_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
        const nonce = `fx_${approval.id}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;

        const intent: CanonicalTransferIntent = {
          intentId,
          customerId: wallet.customerId,
          lane: 'customer_self_custody',
          actionKind: 'cross_chain_cctp_rebalance',
          family: 'stellar',
          network: resolveStellarNetwork(wallet.stellarNetwork),
          walletAddress: wallet.stellarAddress,
          asset: 'USDC',
          assetDecimals: STELLAR_USDC_DECIMALS,
          recipientAddress: wallet.stellarAddress,
          beneficiaryId: 'self_arc_wallet',
          amountMinor,
          feeMinor: '0',
          displayCurrency: 'USD',
          displayAmountCents: amountCents,
          displayFeeCents: 0,
          nonce,
          expiresAt,
          createdAt: nowDate.toISOString(),
        };

        const prepared = await stellarAdapter.prepareCctpBurnSteps({
          account,
          intent,
          arcRecipientAddress: wallet.arcAddress,
        });
        const simulation = await stellarAdapter.simulateTransaction({ prepared });
        if (!simulation.ok) {
          throw new Error(simulation.error ?? 'Failed to simulate multicurrency conversion.');
        }

        const recipientDisplayName = toSafeCustomerLabel(
          `Tu cuenta en ${toCurrency}`,
          'Tu cuenta multimoneda'
        );
        const stageRes = await postApprovalJson(approvalService, '/v1/approvals/intents', {
          customerId: wallet.customerId,
          approvalId: approval.id,
          workspaceId: approval.workspaceId,
          channelThreadId: threadId,
          sessionKind: 'cctp_convert',
          recipientDisplayName,
          bankDisplayName: 'Pasillo Multimoneda',
          destinationCity: 'Cambio directo',
          prepared: {
            intent: prepared.intent,
            intentHash: prepared.intentHash,
            unsignedPayload: prepared.unsignedPayload,
            payloadEncoding: prepared.payloadEncoding,
            sponsorMode: prepared.sponsorMode,
          },
          simulation,
          steps: prepared.steps,
          conversionMetadata: {
            fromAsset: 'USDC',
            toAsset,
            fromAmount: (amountCents / 100).toFixed(2),
            arcWalletAddress: wallet.arcAddress,
            chainId: wallet.arcNetwork === 'arc-mainnet' ? 5042 : 5042002,
          },
        });

        const rawApprovalUrl = stageRes.ok
          ? readNonEmptyString(stageRes.data?.['approvalUrl'])
          : undefined;
        const token = stageRes.ok ? readNonEmptyString(stageRes.data?.['token']) : undefined;
        const stagedIntentId = stageRes.ok
          ? readNonEmptyString(stageRes.data?.['intentId'])
          : undefined;
        const stagedExpiresAt = stageRes.ok
          ? (readNonEmptyString(stageRes.data?.['expiresAt']) ?? expiresAt)
          : expiresAt;

        if (
          !stageRes.ok ||
          !stageRes.data?.['ok'] ||
          !rawApprovalUrl ||
          !token ||
          !stagedIntentId
        ) {
          const detail = readNonEmptyString(stageRes.data?.['error']) ?? `HTTP ${stageRes.status}`;
          throw new Error(`Failed to mint passkey FX approval intent: ${detail}`);
        }

        const approvalUrl = rewritePublicOrigin(rawApprovalUrl, approvalPublicUrl);
        const sendFormatted = formatCentsWithCode(amountCents, fromCurrency);
        const cardTitle = 'Confirmar cambio';
        const cardBody = `Confirma tu cambio de ${sendFormatted} a ${toCurrency} en tu cuenta Pasillo con tu huella o Face ID.`;
        const actionLabel = 'Confirmar con FaceID';
        assertFiatCustomerCopy(
          `${cardTitle} ${cardBody} ${sendFormatted} ${toCurrency} ${actionLabel}`
        );

        const card: ChannelCard = {
          title: cardTitle,
          body: cardBody,
          severity: 'warning',
          fields: [
            { label: 'Envías', value: sendFormatted },
            { label: 'Recibes en', value: toCurrency },
          ],
          actions: [
            {
              kind: 'url',
              label: actionLabel,
              url: approvalUrl,
            },
          ],
        };

        return {
          intentId: stagedIntentId,
          token,
          approvalUrl,
          expiresAt: stagedExpiresAt,
          card,
        };
      }

      const rawRecipientName =
        readNonEmptyString(approval.payload['recipientDisplayName']) ??
        readNonEmptyString(approval.payload['counterparty']);
      const recipientDisplayName = toSafeCustomerLabel(rawRecipientName, 'Destinatario');
      const bankDisplayName = toSafeCustomerLabel(
        readNonEmptyString(approval.payload['bankDisplayName']),
        'Banco destino'
      );
      const destinationCity = toSafeCustomerLabel(
        readNonEmptyString(approval.payload['destinationCity']),
        'Ecuador'
      );
      const rawAddress =
        readNonEmptyString(approval.payload['recipientAddress']) ??
        readNonEmptyString(approval.payload['destinationAddress']);
      const recipientAddress =
        rawAddress && STELLAR_STRKEY_RE.test(rawAddress)
          ? rawAddress
          : defaultTreasuryAddress && STELLAR_STRKEY_RE.test(defaultTreasuryAddress)
            ? defaultTreasuryAddress
            : DEFAULT_STELLAR_TREASURY_ADDRESS;

      const amountCents = Math.max(1, approval.amountCents);
      const displayFeeCents = Math.max(80, Math.round(amountCents * 0.004));
      const amountMinor = (BigInt(amountCents) * 100_000n).toString();
      const feeMinor = (BigInt(displayFeeCents) * 100_000n).toString();
      const displayCurrency: CustomerDisplayCurrency =
        approval.currency.trim().toUpperCase() === 'EUR' ? 'EUR' : 'USD';
      const intentId = `wint_tx_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
      const nonce = `tx_${approval.id}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;

      const intent: CanonicalTransferIntent = {
        intentId,
        customerId: wallet.customerId,
        lane: 'customer_self_custody',
        actionKind: 'fiat_remittance_payout',
        family: 'stellar',
        network: resolveStellarNetwork(wallet.stellarNetwork),
        walletAddress: wallet.stellarAddress,
        asset: 'USDC',
        assetDecimals: STELLAR_USDC_DECIMALS,
        recipientAddress,
        beneficiaryId: toBeneficiaryId(
          readNonEmptyString(approval.payload['beneficiaryId']),
          recipientDisplayName
        ),
        amountMinor,
        feeMinor,
        displayCurrency,
        displayAmountCents: amountCents,
        displayFeeCents,
        nonce,
        expiresAt,
        createdAt: nowDate.toISOString(),
      };

      const prepared = await stellarAdapter.prepareTransaction({ account, intent });
      const simulation = await stellarAdapter.simulateTransaction({ prepared });
      if (!simulation.ok) {
        throw new Error(simulation.error ?? 'Failed to simulate transfer transaction.');
      }

      const stageRes = await postApprovalJson(approvalService, '/v1/approvals/intents', {
        customerId: wallet.customerId,
        approvalId: approval.id,
        workspaceId: approval.workspaceId,
        channelThreadId: threadId,
        sessionKind: 'transfer',
        recipientDisplayName,
        bankDisplayName,
        destinationCity,
        prepared,
        simulation,
      });

      const rawApprovalUrl = stageRes.ok
        ? readNonEmptyString(stageRes.data?.['approvalUrl'])
        : undefined;
      const token = stageRes.ok ? readNonEmptyString(stageRes.data?.['token']) : undefined;
      const stagedIntentId = stageRes.ok
        ? readNonEmptyString(stageRes.data?.['intentId'])
        : undefined;
      const stagedExpiresAt = stageRes.ok
        ? (readNonEmptyString(stageRes.data?.['expiresAt']) ?? expiresAt)
        : expiresAt;

      if (!stageRes.ok || !stageRes.data?.['ok'] || !rawApprovalUrl || !token || !stagedIntentId) {
        const detail = readNonEmptyString(stageRes.data?.['error']) ?? `HTTP ${stageRes.status}`;
        throw new Error(`Failed to mint passkey transfer approval intent: ${detail}`);
      }

      const approvalUrl = rewritePublicOrigin(rawApprovalUrl, approvalPublicUrl);
      const amountFormatted = formatCentsWithCode(amountCents, displayCurrency);
      const cardTitle = 'Confirmar envío';
      const cardBody = `Confirma tu envío de ${amountFormatted} para ${recipientDisplayName} en ${bankDisplayName} con tu huella o Face ID.`;
      const actionLabel = 'Confirmar con FaceID';
      assertFiatCustomerCopy(
        `${cardTitle} ${cardBody} ${recipientDisplayName} ${amountFormatted} ${bankDisplayName} ${actionLabel}`
      );

      const card: ChannelCard = {
        title: cardTitle,
        body: cardBody,
        severity: 'warning',
        fields: [
          { label: 'Destinatario', value: recipientDisplayName },
          { label: 'Monto', value: amountFormatted },
          { label: 'Banco', value: bankDisplayName },
        ],
        actions: [
          {
            kind: 'url',
            label: actionLabel,
            url: approvalUrl,
          },
        ],
      };

      return {
        intentId: stagedIntentId,
        token,
        approvalUrl,
        expiresAt: stagedExpiresAt,
        card,
      };
    },
  };
}

export function createPasilloWalletPortfolioProvider(
  input: Pick<
    CreatePasilloWiringInput,
    'store' | 'stellarAdapter' | 'liveRpc' | 'arcRpcUrl' | 'goldskyEdgeApiKey' | 'fetchImpl' | 'now'
  >
): (query: {
  readonly workspaceId: string;
  readonly actorId: string;
  readonly customerId?: string;
}) => Promise<WalletPortfolioSummary | null> {
  const { store, stellarAdapter, liveRpc, arcRpcUrl, goldskyEdgeApiKey, fetchImpl, now } = input;

  return async ({ actorId, customerId }) => {
    const primaryKey = customerId ?? actorId;
    const wallet =
      (await store.getCustomerWallet(primaryKey)) ??
      (await store.getCustomerWalletByWhatsApp(primaryKey)) ??
      (customerId && customerId !== actorId
        ? ((await store.getCustomerWallet(actorId)) ??
          (await store.getCustomerWalletByWhatsApp(actorId)))
        : null);

    if (!wallet) return null;

    const stellarNetwork = resolveStellarNetwork(wallet.stellarNetwork);
    let usdRawAmount = liveRpc ? '0' : DEFAULT_DETERMINISTIC_USD_MINOR;
    let usdDisplayCents = liveRpc ? 0 : DEFAULT_DETERMINISTIC_USD_CENTS;

    if (STELLAR_STRKEY_RE.test(wallet.stellarAddress)) {
      try {
        const balances = await stellarAdapter.getBalances({
          account: buildStellarAccountRecord(wallet),
        });
        const usdc = balances.find((item) => item.asset === 'USDC');
        if (usdc) {
          usdRawAmount = usdc.rawAmount;
          usdDisplayCents = Math.max(0, usdc.displayAmountCents);
        }
      } catch {
        if (!liveRpc) {
          usdRawAmount = DEFAULT_DETERMINISTIC_USD_MINOR;
          usdDisplayCents = DEFAULT_DETERMINISTIC_USD_CENTS;
        }
      }
    }

    const holdingsByKey = new Map<string, ForeignCurrencyHolding>();
    holdingsByKey.set(`${stellarNetwork}:USDC`, {
      currencyCode: 'USD',
      tokenSymbol: 'USDC',
      network: stellarNetwork,
      decimals: STELLAR_USDC_DECIMALS,
      rawAmount: usdRawAmount,
      displayAmount: (usdDisplayCents / 100).toFixed(2),
      usdEquivalentCents: usdDisplayCents,
      synthetic: false,
    });

    for (const rawEntry of wallet.holdings) {
      const parsed = parsePersistedHolding(rawEntry);
      if (parsed) {
        holdingsByKey.set(`${parsed.network}:${parsed.tokenSymbol}`, parsed);
      }
    }

    if (liveRpc && (arcRpcUrl || goldskyEdgeApiKey) && EVM_ADDRESS_RE.test(wallet.arcAddress)) {
      const arcNetwork = resolveArcNetwork(wallet.arcNetwork);
      const arcChainId: ArcChainId = arcNetwork === 'arc-mainnet' ? 5042 : 5042002;
      const registry = getCanonicalArcRegistry(arcChainId, now);
      const arcAssets = registry.assetList.filter((asset) => asset.currency !== 'BTC');

      const liveBalances = await readArcMulticurrencyBalances({
        network: arcNetwork,
        ownerAddress: `0x${wallet.arcAddress.slice(2)}`,
        assets: arcAssets.map((asset) => ({
          symbol: asset.symbol,
          address: asset.address,
          decimals: asset.decimals,
        })),
        rpcUrl: arcRpcUrl,
        goldskyEdgeApiKey,
        fetchImpl,
      }).catch(() => []);

      const liveNonZeroSymbols = new Set<string>();
      for (const live of liveBalances) {
        if (BigInt(live.rawAmount) > 0n) {
          liveNonZeroSymbols.add(live.symbol);
        }
      }

      let offchainConvertedArcUsdCents = 0;
      for (const holding of holdingsByKey.values()) {
        if (
          holding.network === arcNetwork &&
          holding.currencyCode !== 'USD' &&
          BigInt(holding.rawAmount) > 0n &&
          !liveNonZeroSymbols.has(holding.tokenSymbol)
        ) {
          offchainConvertedArcUsdCents += holding.usdEquivalentCents;
        }
      }

      for (const live of liveBalances) {
        const rawBig = BigInt(live.rawAmount);
        if (rawBig <= 0n) continue;
        const assetMeta = registry.assets[live.symbol];
        if (!assetMeta) continue;

        let effectiveRaw = rawBig;
        if (live.symbol === 'USDC' && offchainConvertedArcUsdCents > 0) {
          const deductionScale = live.decimals >= 2 ? 10n ** BigInt(live.decimals - 2) : 1n;
          const deductionRaw = BigInt(offchainConvertedArcUsdCents) * deductionScale;
          effectiveRaw = rawBig > deductionRaw ? rawBig - deductionRaw : 0n;
        }
        if (effectiveRaw <= 0n) continue;

        const divisor = 10n ** BigInt(live.decimals);
        const wholePart = effectiveRaw / divisor;
        const fracPart = (effectiveRaw % divisor)
          .toString()
          .padStart(live.decimals, '0')
          .slice(0, 2);
        const effectiveFormatted =
          effectiveRaw === rawBig ? live.formattedAmount : `${wholePart.toString()}.${fracPart}`;

        const usdRate =
          assetMeta.referenceUsdPrice ?? CURRENCY_USD_REFERENCE_RATES[assetMeta.currency] ?? 1;
        const numericAmount = Number.parseFloat(effectiveFormatted);
        const usdEquivalentCents = Number.isFinite(numericAmount)
          ? Math.max(0, Math.round(numericAmount * usdRate * 100))
          : 0;
        holdingsByKey.set(`${arcNetwork}:${live.symbol}`, {
          currencyCode: assetMeta.currency,
          tokenSymbol: live.symbol,
          network: arcNetwork,
          decimals: live.decimals,
          rawAmount: effectiveRaw.toString(),
          displayAmount: effectiveFormatted,
          usdEquivalentCents,
          synthetic: false,
        });
      }
    }

    const portfolio = summarizeUnifiedMulticurrencyPortfolio(
      wallet.customerId,
      Array.from(holdingsByKey.values()),
      now()
    );

    const balances = portfolio.balances.map((entry) => ({
      currency: entry.currencyCode,
      formattedAmount: formatCurrencyDisplayAmount(entry.currencyCode, entry.displayAmount),
    }));

    const isMainnetStellar = stellarNetwork === 'stellar-mainnet';
    const isMainnetArc = wallet.arcNetwork === 'arc-mainnet';
    const stellarExplorerBase = isMainnetStellar
      ? 'https://stellar.expert/explorer/public/contract/'
      : 'https://stellar.expert/explorer/testnet/contract/';
    const arcExplorerBase = isMainnetArc
      ? 'https://arcscan.app/address/'
      : 'https://testnet.arcscan.app/address/';
    const usdcContractAddress = isMainnetStellar
      ? STELLAR_PINNED_CONTRACTS.mainnet.usdcSac
      : STELLAR_PINNED_CONTRACTS.testnet.usdcSac;

    return {
      totalDisplayUsdCents: portfolio.totalUsdEquivalentCents,
      balances,
      wallet: {
        customerId: wallet.customerId,
        displayName: wallet.displayName,
        stellarAddress: wallet.stellarAddress,
        stellarNetwork: wallet.stellarNetwork,
        stellarDeployed: wallet.stellarDeployed,
        stellarExplorerUrl: `${stellarExplorerBase}${wallet.stellarAddress}`,
        arcAddress: wallet.arcAddress,
        arcNetwork: wallet.arcNetwork,
        arcDeployed: wallet.arcDeployed,
        arcExplorerUrl: `${arcExplorerBase}${wallet.arcAddress}`,
        usdcContractAddress,
      },
    };
  };
}

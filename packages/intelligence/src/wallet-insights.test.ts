import { describe, expect, test } from 'bun:test';
import {
  createMemoryHarnessStore,
  type WalletCashflowCategory,
  type WalletCashflowKind,
} from '@stellar-whatsapp/db';
import {
  executeCanonicalTool,
  isToolExecutionError,
  type ToolExecutorContext,
} from './tool-executor';
import {
  buildWalletInsightsSpecFromSnapshot,
  classifyWalletCashflowEvent,
  formatWalletInsightsWhatsAppCard,
  reduceWalletInsights,
  WALLET_INSIGHTS_UI_RESOURCE_URI,
  type WalletCashflowAtom,
  type WalletInsightsSnapshot,
  type WalletInsightsUiSpec,
} from './wallet-insights';

const MS_PER_DAY = 86_400_000;
const OWN_STELLAR = 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S';
const OWN_ARC = '0x1111111111111111111111111111111111111111';
const VAULT_ADDR = 'CDEFINDEXVAULT111111111111111111111111111111111111111111';
const PEER_STELLAR = 'GBPEERADDR1111111111111111111111111111111111111111111111';
const MERCHANT_ADDR = '0x2222222222222222222222222222222222222222';
const STRANGER_A = 'GSTRANGER11111111111111111111111111111111111111111111111';
const STRANGER_B = '0x3333333333333333333333333333333333333333';

const CRYPTO_JARGON_RE =
  /\b(?:USDC|EURC|XLM|Stellar|Soroban|DeFindex)\b|[GC][A-Z2-7]{55}|0x[a-fA-F0-9]{40}/;

function createMulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function makeEvent(overrides: Partial<WalletCashflowAtom> = {}): WalletCashflowAtom {
  return {
    kind: 'spending_outflow',
    category: 'merchant_pos',
    currency: 'USD',
    amountDisplayCents: 1_000,
    amountUsdCents: 1_000,
    fxRateMicros: 1_000_000,
    fxSource: 'identity_usd',
    counterpartyAddress: MERCHANT_ADDR,
    counterpartyLabel: 'Cafe Quito',
    occurredAtMs: Date.parse('2026-12-26T12:00:00.000Z'),
    reorgedAt: null,
    ...overrides,
  };
}

async function setupToolContext(overrides: Partial<ToolExecutorContext> = {}) {
  const store = createMemoryHarnessStore();
  const { workspace, user } = await store.seedDemoWorkspace();
  const ctx: ToolExecutorContext = {
    store,
    workspaceId: workspace.id,
    actorId: user.id,
    customerId: user.id,
    scope: 'personal',
    channel: 'mcp',
    readOnly: true,
    locale: 'en-US',
    now: () => new Date('2026-12-26T18:00:00.000Z'),
    ...overrides,
  };
  return { store, workspace, user, ctx };
}

describe('classifyWalletCashflowEvent', () => {
  const ownAddresses = [OWN_STELLAR, OWN_ARC];
  const pinnedSavingsVaults = [VAULT_ADDR];

  test('ignores unrelated wallets and pending claimable-link escrows (branch 1)', () => {
    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress: STRANGER_A,
        recipientAddress: STRANGER_B,
        provenance: 'goldsky_webhook',
      })
    ).toEqual({ action: 'ignore', reason: 'unrelated_wallet' });

    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress: OWN_STELLAR,
        recipientAddress: PEER_STELLAR,
        provenance: 'claimable_link',
        matchedUnclaimedLinkEscrowTx: true,
      })
    ).toEqual({ action: 'ignore', reason: 'pending_claim_escrow' });
  });

  test('rebalancing treasury funds changes neither spending nor income', () => {
    const anchorAtMs = Date.parse('2026-12-26T12:00:00.000Z');
    const atoms: WalletCashflowAtom[] = [];
    for (const [senderAddress, recipientAddress] of [
      [OWN_STELLAR, STRANGER_B],
      [STRANGER_A, OWN_ARC],
      [OWN_STELLAR, OWN_ARC],
    ]) {
      const classified = classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress,
        recipientAddress,
        provenance: 'treasury_rebalance',
      });
      expect(classified).toMatchObject({
        action: 'record',
        kind: 'swap_neutral',
        category: 'fx_swap',
      });
      if (classified.action === 'record') {
        atoms.push(
          makeEvent({
            kind: classified.kind,
            category: classified.category,
            amountUsdCents: 25_000,
            occurredAtMs: anchorAtMs,
          })
        );
      }
    }

    const snap = reduceWalletInsights({
      walletLinked: true,
      events: atoms,
      anchorAtMs,
      liquidUsdCents: 100_000,
      liquidEurCents: 0,
      currencies: [{ currency: 'USD', availableCents: 100_000 }],
      yieldPositions: [],
    });
    expect(snap.current7d.grossSpendingUsdCents).toBe(0);
    expect(snap.current7d.netSpendingUsdCents).toBe(0);
    expect(snap.current7d.incomeUsdCents).toBe(0);
  });

  test('classifies self transfers, CCTP bridges, and FX swaps as swap_neutral (branch 2)', () => {
    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress: OWN_STELLAR.toLowerCase(),
        recipientAddress: OWN_ARC.toUpperCase(),
        provenance: 'goldsky_webhook',
      })
    ).toEqual({
      action: 'record',
      direction: 'self',
      kind: 'swap_neutral',
      category: 'fx_swap',
      counterpartyAddress: null,
    });

    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress: OWN_ARC,
        recipientAddress: STRANGER_B,
        provenance: 'arc_rpc_poll',
        isCctpBridge: true,
      })
    ).toEqual({
      action: 'record',
      direction: 'outflow',
      kind: 'swap_neutral',
      category: 'fx_swap',
      counterpartyAddress: STRANGER_B,
    });

    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress: STRANGER_A,
        recipientAddress: OWN_STELLAR,
        provenance: 'fx_conversion',
        isFxSwap: true,
      })
    ).toEqual({
      action: 'record',
      direction: 'inflow',
      kind: 'swap_neutral',
      category: 'fx_swap',
      counterpartyAddress: STRANGER_A,
    });
  });

  test('classifies savings vault deposits and withdrawals via pinned vaults or yield_vault provenance (branch 3)', () => {
    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        pinnedSavingsVaults,
        senderAddress: OWN_STELLAR,
        recipientAddress: VAULT_ADDR.toLowerCase(),
        provenance: 'stellar_webhook',
      })
    ).toEqual({
      action: 'record',
      direction: 'outflow',
      kind: 'savings_deposit',
      category: 'savings',
      counterpartyAddress: VAULT_ADDR.toLowerCase(),
    });

    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress: STRANGER_A,
        recipientAddress: OWN_STELLAR,
        provenance: 'yield_vault',
      })
    ).toEqual({
      action: 'record',
      direction: 'inflow',
      kind: 'savings_withdraw',
      category: 'savings',
      counterpartyAddress: STRANGER_A,
    });
  });

  test('classifies merchant and explicit refunds as refund_inflow (branch 4)', () => {
    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress: MERCHANT_ADDR,
        recipientAddress: OWN_ARC,
        provenance: 'goldsky_webhook',
        matchedMerchantRefundForPayer: true,
      })
    ).toEqual({
      action: 'record',
      direction: 'inflow',
      kind: 'refund_inflow',
      category: 'merchant_pos',
      counterpartyAddress: MERCHANT_ADDR,
    });

    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress: PEER_STELLAR,
        recipientAddress: OWN_STELLAR,
        provenance: 'stellar_webhook',
        isRefund: true,
      })
    ).toEqual({
      action: 'record',
      direction: 'inflow',
      kind: 'refund_inflow',
      category: 'merchant_pos',
      counterpartyAddress: PEER_STELLAR,
    });
  });

  test('classifies regular outflows as spending_outflow with provenance and categoryHint inference (branch 5)', () => {
    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress: OWN_STELLAR,
        recipientAddress: PEER_STELLAR,
        provenance: 'remittance_settlement',
      })
    ).toEqual({
      action: 'record',
      direction: 'outflow',
      kind: 'spending_outflow',
      category: 'remittance',
      counterpartyAddress: PEER_STELLAR,
    });

    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress: OWN_STELLAR,
        recipientAddress: MERCHANT_ADDR,
        provenance: 'anchor_ramp',
      })
    ).toEqual({
      action: 'record',
      direction: 'outflow',
      kind: 'spending_outflow',
      category: 'cash_out',
      counterpartyAddress: MERCHANT_ADDR,
    });

    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress: OWN_STELLAR,
        recipientAddress: MERCHANT_ADDR,
        provenance: 'stellar_webhook',
        categoryHint: 'merchant_pos',
      })
    ).toEqual({
      action: 'record',
      direction: 'outflow',
      kind: 'spending_outflow',
      category: 'merchant_pos',
      counterpartyAddress: MERCHANT_ADDR,
    });
  });

  test('classifies regular inflows as income_inflow with provenance and categoryHint inference (branch 6)', () => {
    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress: STRANGER_A,
        recipientAddress: OWN_STELLAR,
        provenance: 'anchor_ramp',
      })
    ).toEqual({
      action: 'record',
      direction: 'inflow',
      kind: 'income_inflow',
      category: 'cash_in',
      counterpartyAddress: STRANGER_A,
    });

    expect(
      classifyWalletCashflowEvent({
        ownAddresses,
        senderAddress: PEER_STELLAR,
        recipientAddress: OWN_STELLAR,
        provenance: 'stellar_webhook',
        categoryHint: 'peer_transfer',
      })
    ).toEqual({
      action: 'record',
      direction: 'inflow',
      kind: 'income_inflow',
      category: 'peer_transfer',
      counterpartyAddress: PEER_STELLAR,
    });
  });
});

describe('reduceWalletInsights', () => {
  test('an unpriced euro wallet reports a native balance instead of a complete zero-dollar total', () => {
    const snapshot = reduceWalletInsights({
      walletLinked: true,
      events: [],
      anchorAtMs: Date.parse('2026-12-26T12:00:00Z'),
      liquidUsdCents: 0,
      liquidEurCents: 23_456,
      currencies: [{ currency: 'EUR', availableCents: 23_456 }],
      yieldPositions: [],
    });
    expect(snapshot.balanceContext.totalNetWorthUsdCents).toBeNull();
    expect(snapshot.fxNormalization).toEqual({
      status: 'partial_unquoted',
      unquotedCurrencies: ['EUR'],
    });
    const card = buildWalletInsightsSpecFromSnapshot(snapshot, { locale: 'en-US' }).blocks[0];
    expect(card.liquidBalanceDisplay).toContain('234.56');
    expect(card.netWorthDisplay).toContain('234.56');
    expect(card.unquotedNote).toContain('EUR');
    expect(formatWalletInsightsWhatsAppCard(snapshot, 'en-US')).toContain('234.56');
    expect(formatWalletInsightsWhatsAppCard(snapshot, 'en-US')).not.toMatch(CRYPTO_JARGON_RE);
  });

  test('buckets local calendar days accurately across tzOffsetMinutes -300, 0, and +540', () => {
    const anchorAtMs = Date.parse('2026-12-26T02:00:00.000Z');
    const eventAtMs = Date.parse('2026-12-26T01:30:00.000Z');
    const events = [makeEvent({ occurredAtMs: eventAtMs, amountUsdCents: 4_500 })];

    const utcSnap = reduceWalletInsights({
      walletLinked: true,
      events,
      anchorAtMs,
      tzOffsetMinutes: 0,
      liquidUsdCents: 10_000,
      liquidEurCents: 0,
      currencies: [{ currency: 'USD', availableCents: 10_000 }],
      yieldPositions: [],
    });
    expect(utcSnap.anchorDayIso).toBe('2026-12-26');
    expect(utcSnap.current7d.days[6]?.dayIso).toBe('2026-12-26');
    expect(utcSnap.current7d.days[6]?.netSpendingUsdCents).toBe(4_500);

    const ecuadorSnap = reduceWalletInsights({
      walletLinked: true,
      events,
      anchorAtMs,
      tzOffsetMinutes: -300,
      liquidUsdCents: 10_000,
      liquidEurCents: 0,
      currencies: [{ currency: 'USD', availableCents: 10_000 }],
      yieldPositions: [],
    });
    expect(ecuadorSnap.anchorDayIso).toBe('2026-12-25');
    expect(ecuadorSnap.current7d.days[6]?.dayIso).toBe('2026-12-25');
    expect(ecuadorSnap.current7d.days[6]?.netSpendingUsdCents).toBe(4_500);

    const tokyoAnchor = Date.parse('2026-12-25T16:00:00.000Z');
    const tokyoEvent = Date.parse('2026-12-25T15:30:00.000Z');
    const tokyoSnap = reduceWalletInsights({
      walletLinked: true,
      events: [makeEvent({ occurredAtMs: tokyoEvent, amountUsdCents: 3_000 })],
      anchorAtMs: tokyoAnchor,
      tzOffsetMinutes: 540,
      liquidUsdCents: 10_000,
      liquidEurCents: 0,
      currencies: [{ currency: 'USD', availableCents: 10_000 }],
      yieldPositions: [],
    });
    expect(tokyoSnap.anchorDayIso).toBe('2026-12-26');
    expect(tokyoSnap.current7d.days[6]?.dayIso).toBe('2026-12-26');
    expect(tokyoSnap.current7d.days[6]?.netSpendingUsdCents).toBe(3_000);
    expect(tokyoSnap.current7d.days[5]?.netSpendingUsdCents).toBe(0);

    const clampedLow = reduceWalletInsights({
      walletLinked: true,
      events: [],
      anchorAtMs,
      tzOffsetMinutes: -9999,
      liquidUsdCents: 0,
      liquidEurCents: 0,
      currencies: [],
      yieldPositions: [],
    });
    expect(clampedLow.tzOffsetMinutes).toBe(-840);
  });

  test('excludes reorg tombstones, swaps, and savings from spending and subtracts refunds cleanly', () => {
    const anchorAtMs = Date.parse('2026-12-26T18:00:00.000Z');
    const events: WalletCashflowAtom[] = [
      makeEvent({
        kind: 'spending_outflow',
        category: 'merchant_pos',
        amountUsdCents: 10_000,
        counterpartyAddress: MERCHANT_ADDR,
        counterpartyLabel: 'Cafe Sol',
        occurredAtMs: anchorAtMs - 2 * MS_PER_DAY,
      }),
      makeEvent({
        kind: 'refund_inflow',
        category: 'merchant_pos',
        amountUsdCents: 2_500,
        counterpartyAddress: MERCHANT_ADDR,
        counterpartyLabel: 'Cafe Sol',
        occurredAtMs: anchorAtMs - MS_PER_DAY,
      }),
      makeEvent({
        kind: 'spending_outflow',
        category: 'remittance',
        amountUsdCents: 50_000,
        occurredAtMs: anchorAtMs - MS_PER_DAY,
        reorgedAt: '2026-12-25T20:00:00.000Z',
      }),
      makeEvent({
        kind: 'swap_neutral',
        category: 'fx_swap',
        amountUsdCents: 40_000,
        occurredAtMs: anchorAtMs - MS_PER_DAY,
      }),
      makeEvent({
        kind: 'savings_deposit',
        category: 'savings',
        amountUsdCents: 15_000,
        occurredAtMs: anchorAtMs - MS_PER_DAY,
      }),
      makeEvent({
        kind: 'savings_withdraw',
        category: 'savings',
        amountUsdCents: 5_000,
        occurredAtMs: anchorAtMs,
      }),
      makeEvent({
        kind: 'income_inflow',
        category: 'cash_in',
        amountUsdCents: 40_000,
        occurredAtMs: anchorAtMs - 3 * MS_PER_DAY,
      }),
      makeEvent({
        kind: 'spending_outflow',
        category: 'merchant_pos',
        amountUsdCents: 10_000,
        occurredAtMs: anchorAtMs - 9 * MS_PER_DAY,
      }),
    ];

    const snap = reduceWalletInsights({
      walletLinked: true,
      events,
      anchorAtMs,
      tzOffsetMinutes: 0,
      liquidUsdCents: 142_000,
      liquidEurCents: 5_000,
      currencies: [
        { currency: 'USD', availableCents: 142_000 },
        { currency: 'EUR', availableCents: 5_000 },
      ],
      yieldPositions: [
        {
          protocol: 'defindex',
          vaultAddress: VAULT_ADDR,
          assetCode: 'USDC',
          usdEquivalentCents: 200_000,
          apyBps: 500,
        },
        {
          protocol: 'blend',
          vaultAddress: 'CBLENDVAULT111111111111111111111111111111111111111111111',
          assetCode: 'USDC',
          usdEquivalentCents: 100_000,
          apyBps: 350,
        },
      ],
    });

    expect(snap.current7d.grossSpendingUsdCents).toBe(10_000);
    expect(snap.current7d.refundInflowUsdCents).toBe(2_500);
    expect(snap.current7d.netSpendingUsdCents).toBe(7_500);
    expect(snap.current7d.spendingChangeBps).toBe(-2_500);
    expect(snap.current7d.incomeUsdCents).toBe(40_000);
    expect(snap.current7d.savingsDepositedUsdCents).toBe(15_000);
    expect(snap.current7d.savingsWithdrawnUsdCents).toBe(5_000);
    expect(snap.current7d.netSavedUsdCents).toBe(10_000);
    expect(snap.current7d.savingsRateBps).toBe(2_500);
    expect(snap.current7d.cashflowRetentionBps).toBe(8_125);
    expect(snap.current7d.savingsStatus).toBe('positive_savings');
    expect(snap.topCategories7d).toHaveLength(1);
    expect(snap.topCategories7d[0]?.netSpendingUsdCents).toBe(7_500);
    expect(snap.topCategories7d[0]?.shareBps).toBe(10_000);
    expect(snap.topCounterparties7d[0]?.netSpendingUsdCents).toBe(7_500);
    expect(snap.balanceContext.savingsVaultsUsdCents).toBe(300_000);
    expect(snap.balanceContext.totalNetWorthUsdCents).toBeNull();
    expect(snap.balanceContext.totalsByCurrency).toEqual([
      { currency: 'USD', totalCents: 442_000 },
      { currency: 'EUR', totalCents: 5_000 },
    ]);
    expect(snap.balanceContext.weightedSavingsApyBps).toBe(450);
  });

  test('returns savingsRateBps null when income === 0 and honest negative savingsRateBps after vault withdrawals', () => {
    const anchorAtMs = Date.parse('2026-12-26T12:00:00.000Z');

    const noActivity = reduceWalletInsights({
      walletLinked: true,
      events: [],
      anchorAtMs,
      liquidUsdCents: 5_000,
      liquidEurCents: 0,
      currencies: [],
      yieldPositions: [],
    });
    expect(noActivity.current7d.savingsRateBps).toBeNull();
    expect(noActivity.current7d.cashflowRetentionBps).toBeNull();
    expect(noActivity.current7d.savingsStatus).toBe('no_activity');
    expect(noActivity.current7d.savingsLitDots).toBe(0);
    expect(noActivity.current7d.spendingChangeBps).toBeNull();

    const spendingOnly = reduceWalletInsights({
      walletLinked: true,
      events: [
        makeEvent({ kind: 'spending_outflow', amountUsdCents: 4_000, occurredAtMs: anchorAtMs }),
      ],
      anchorAtMs,
      liquidUsdCents: 5_000,
      liquidEurCents: 0,
      currencies: [],
      yieldPositions: [],
    });
    expect(spendingOnly.current7d.savingsRateBps).toBeNull();
    expect(spendingOnly.current7d.savingsStatus).toBe('no_income_spending_only');

    const vaultActiveNoIncome = reduceWalletInsights({
      walletLinked: true,
      events: [
        makeEvent({
          kind: 'savings_deposit',
          category: 'savings',
          amountUsdCents: 20_000,
          occurredAtMs: anchorAtMs,
        }),
      ],
      anchorAtMs,
      liquidUsdCents: 5_000,
      liquidEurCents: 0,
      currencies: [],
      yieldPositions: [],
    });
    expect(vaultActiveNoIncome.current7d.savingsRateBps).toBeNull();
    expect(vaultActiveNoIncome.current7d.savingsStatus).toBe('no_income_vault_active');

    const negativeAfterWithdrawal = reduceWalletInsights({
      walletLinked: true,
      events: [
        makeEvent({
          kind: 'income_inflow',
          category: 'cash_in',
          amountUsdCents: 20_000,
          occurredAtMs: anchorAtMs - MS_PER_DAY,
        }),
        makeEvent({
          kind: 'savings_withdraw',
          category: 'savings',
          amountUsdCents: 35_000,
          occurredAtMs: anchorAtMs,
        }),
      ],
      anchorAtMs,
      liquidUsdCents: 40_000,
      liquidEurCents: 0,
      currencies: [],
      yieldPositions: [],
    });
    expect(negativeAfterWithdrawal.current7d.netSavedUsdCents).toBe(-35_000);
    expect(negativeAfterWithdrawal.current7d.savingsRateBps).toBe(-10_000);
    expect(negativeAfterWithdrawal.current7d.savingsStatus).toBe('negative_cashflow');
    expect(negativeAfterWithdrawal.current7d.savingsLitDots).toBe(0);
  });

  test('never fabricates FX rates for unquoted events and normalizes transiently when live rates are provided', () => {
    const anchorAtMs = Date.parse('2026-12-26T12:00:00.000Z');
    const events: WalletCashflowAtom[] = [
      makeEvent({
        kind: 'spending_outflow',
        category: 'merchant_pos',
        currency: 'USD',
        amountDisplayCents: 5_000,
        amountUsdCents: 5_000,
        fxSource: 'identity_usd',
        occurredAtMs: anchorAtMs,
      }),
      makeEvent({
        kind: 'spending_outflow',
        category: 'merchant_pos',
        currency: 'EUR',
        amountDisplayCents: 2_000,
        amountUsdCents: null,
        fxRateMicros: null,
        fxSource: 'unquoted',
        occurredAtMs: anchorAtMs,
      }),
    ];

    const partial = reduceWalletInsights({
      walletLinked: true,
      events,
      anchorAtMs,
      liquidUsdCents: 10_000,
      liquidEurCents: 2_000,
      currencies: [],
      yieldPositions: [],
    });
    expect(partial.fxNormalization).toEqual({
      status: 'partial_unquoted',
      unquotedCurrencies: ['EUR'],
    });
    expect(partial.current7d.netSpendingUsdCents).toBe(5_000);

    const normalized = reduceWalletInsights({
      walletLinked: true,
      events,
      anchorAtMs,
      liquidUsdCents: 10_000,
      liquidEurCents: 2_000,
      currencies: [],
      yieldPositions: [],
      liveFxRatesMicrosByCurrency: { EUR: 1_085_000 },
    });
    expect(normalized.fxNormalization).toEqual({
      status: 'complete',
      unquotedCurrencies: [],
    });
    expect(normalized.current7d.netSpendingUsdCents).toBe(7_170);
  });

  test('Hamilton largest-remainder shareBps and reducer bounds hold across 200 seeded property trials', () => {
    const rng = createMulberry32(0x51a7_2026);
    const categories: readonly WalletCashflowCategory[] = [
      'remittance',
      'merchant_pos',
      'peer_transfer',
      'cash_out',
      'other',
    ];
    const kinds: readonly WalletCashflowKind[] = [
      'spending_outflow',
      'refund_inflow',
      'income_inflow',
      'savings_deposit',
      'savings_withdraw',
      'swap_neutral',
    ];
    const anchorAtMs = Date.parse('2026-12-26T12:00:00.000Z');

    for (let trial = 0; trial < 200; trial += 1) {
      const tzOffsetMinutes = Math.floor(rng() * 1_681) - 840;
      const eventCount = Math.floor(rng() * 25);
      const events: WalletCashflowAtom[] = [];
      for (let i = 0; i < eventCount; i += 1) {
        const kind = kinds[Math.floor(rng() * kinds.length)]!;
        const category = categories[Math.floor(rng() * categories.length)]!;
        const amountUsdCents = Math.floor(rng() * 50_000) + 1;
        const daysAgo = Math.floor(rng() * 30);
        const reorged = rng() < 0.1 ? '2026-12-26T00:00:00.000Z' : null;
        events.push(
          makeEvent({
            kind,
            category,
            amountDisplayCents: amountUsdCents,
            amountUsdCents,
            occurredAtMs: anchorAtMs - daysAgo * MS_PER_DAY - Math.floor(rng() * 3_600_000),
            reorgedAt: reorged,
          })
        );
      }

      const liquidUsdCents = Math.floor(rng() * 500_000);
      const vaultUsdCents = Math.floor(rng() * 500_000);
      const snap = reduceWalletInsights({
        walletLinked: true,
        events,
        anchorAtMs,
        tzOffsetMinutes,
        liquidUsdCents,
        liquidEurCents: 0,
        currencies: [{ currency: 'USD', availableCents: liquidUsdCents }],
        yieldPositions:
          vaultUsdCents > 0
            ? [
                {
                  protocol: 'defindex',
                  vaultAddress: VAULT_ADDR,
                  assetCode: 'USDC',
                  usdEquivalentCents: vaultUsdCents,
                  apyBps: 450,
                },
              ]
            : [],
      });

      expect(snap.weeks28d).toHaveLength(4);
      expect(snap.current7d.days).toHaveLength(7);
      expect(snap.current7d.spendingDotHeights).toHaveLength(7);
      expect(snap.current7d.netSpendingUsdCents).toBe(
        Math.max(0, snap.current7d.grossSpendingUsdCents - snap.current7d.refundInflowUsdCents)
      );
      expect(snap.balanceContext.totalNetWorthUsdCents).toBe(liquidUsdCents + vaultUsdCents);

      for (const h of snap.current7d.spendingDotHeights) {
        expect(Number.isInteger(h)).toBe(true);
        expect(h).toBeGreaterThanOrEqual(0);
        expect(h).toBeLessThanOrEqual(5);
      }

      expect(Number.isInteger(snap.current7d.savingsLitDots)).toBe(true);
      expect(snap.current7d.savingsLitDots).toBeGreaterThanOrEqual(0);
      expect(snap.current7d.savingsLitDots).toBeLessThanOrEqual(35);

      if (snap.current7d.incomeUsdCents === 0) {
        expect(snap.current7d.savingsRateBps).toBeNull();
        expect(snap.current7d.cashflowRetentionBps).toBeNull();
      } else {
        expect(snap.current7d.savingsRateBps).not.toBeNull();
        expect(snap.current7d.savingsRateBps!).toBeGreaterThanOrEqual(-10_000);
        expect(snap.current7d.savingsRateBps!).toBeLessThanOrEqual(10_000);
      }

      if (snap.topCategories7d.length > 0) {
        const shareSum = snap.topCategories7d.reduce((sum, item) => sum + item.shareBps, 0);
        expect(shareSum).toBe(10_000);
      }
      expect(snap.topCounterparties7d.length).toBeLessThanOrEqual(5);
    }
  });
});

describe('UI spec builder and Felix WhatsApp card formatter', () => {
  const anchorAtMs = Date.parse('2026-12-26T18:00:00.000Z');
  const activeSnapshot: WalletInsightsSnapshot = reduceWalletInsights({
    walletLinked: true,
    events: [
      makeEvent({
        kind: 'income_inflow',
        category: 'cash_in',
        amountUsdCents: 50_450,
        occurredAtMs: anchorAtMs - 5 * MS_PER_DAY,
      }),
      makeEvent({
        kind: 'spending_outflow',
        category: 'remittance',
        amountUsdCents: 15_000,
        counterpartyAddress: PEER_STELLAR,
        counterpartyLabel: 'Carmen Cordero',
        occurredAtMs: anchorAtMs - 2 * MS_PER_DAY,
      }),
      makeEvent({
        kind: 'spending_outflow',
        category: 'merchant_pos',
        amountUsdCents: 10_250,
        counterpartyAddress: MERCHANT_ADDR,
        counterpartyLabel: 'Cafe Quito',
        occurredAtMs: anchorAtMs - MS_PER_DAY,
      }),
      makeEvent({
        kind: 'spending_outflow',
        category: 'cash_out',
        amountUsdCents: 6_000,
        occurredAtMs: anchorAtMs,
      }),
      makeEvent({
        kind: 'spending_outflow',
        category: 'merchant_pos',
        amountUsdCents: 35_500,
        occurredAtMs: anchorAtMs - 10 * MS_PER_DAY,
      }),
      makeEvent({
        kind: 'income_inflow',
        category: 'cash_in',
        amountUsdCents: 53_000,
        occurredAtMs: anchorAtMs - 11 * MS_PER_DAY,
      }),
    ],
    anchorAtMs,
    tzOffsetMinutes: 0,
    liquidUsdCents: 142_000,
    liquidEurCents: 0,
    currencies: [{ currency: 'USD', availableCents: 142_000 }],
    yieldPositions: [
      {
        protocol: 'defindex',
        vaultAddress: VAULT_ADDR,
        assetCode: 'USDC',
        usdEquivalentCents: 340_000,
        apyBps: 460,
      },
    ],
  });

  test('builds pure-fiat WalletInsightsCard UiSpec with zero crypto jargon across locales and focuses', () => {
    for (const focus of ['overview', 'spending', 'savings'] as const) {
      const spec: WalletInsightsUiSpec = buildWalletInsightsSpecFromSnapshot(activeSnapshot, {
        locale: 'en-US',
        focus,
      });
      expect(spec.version).toBe('1.0');
      expect(spec.blocks).toHaveLength(1);
      const card = spec.blocks[0];
      expect(card.type).toBe('WalletInsightsCard');
      expect(card.walletLinked).toBe(true);
      expect(card.dailyBars).toHaveLength(7);
      expect(card.weeklyTrend).toHaveLength(4);
      expect(card.savingsLitDots).toBe(13);
      expect(card.yieldApyDisplay).toBe('4.6% APY');
      expect(card.savingsRateDisplay).toBe('38%');
      expect(JSON.stringify(spec)).not.toMatch(CRYPTO_JARGON_RE);
    }

    const unlinkedSnap = reduceWalletInsights({
      walletLinked: false,
      events: [],
      anchorAtMs,
      liquidUsdCents: 0,
      liquidEurCents: 0,
      currencies: [],
      yieldPositions: [],
    });
    const unlinkedSpec = buildWalletInsightsSpecFromSnapshot(unlinkedSnap, { locale: 'es-EC' });
    expect(unlinkedSpec.blocks[0].walletLinked).toBe(false);
    expect(unlinkedSpec.blocks[0].dailyBars).toEqual([]);
    expect(unlinkedSpec.blocks[0].categories).toEqual([]);
    expect(unlinkedSpec.blocks[0].weeklyTrend).toEqual([]);
    expect(JSON.stringify(unlinkedSpec)).not.toMatch(CRYPTO_JARGON_RE);
  });

  test('formats Felix single-asterisk WhatsApp cards across es, en, pt, ar with RTL isolates and zero crypto jargon', () => {
    for (const locale of ['en', 'es', 'pt', 'ar'] as const) {
      const card = formatWalletInsightsWhatsAppCard(activeSnapshot, locale);
      expect(card).toContain('*');
      expect(card).not.toContain('**');
      expect(card).not.toContain('|');
      expect(card).not.toMatch(CRYPTO_JARGON_RE);

      if (locale === 'ar') {
        expect(card).toContain('\u2066');
        expect(card).toContain('\u2069');
      }
    }

    const esCard = formatWalletInsightsWhatsAppCard(activeSnapshot, 'es-EC');
    expect(esCard).toContain('*Resumen semanal*');
    expect(esCard).toContain('*Envíos familiares*');

    const ptCard = formatWalletInsightsWhatsAppCard(activeSnapshot, 'pt-BR');
    expect(ptCard).toContain('*Resumo semanal*');
    expect(ptCard).toContain('*Remessas familiares*');

    const unlinkedSnap = reduceWalletInsights({
      walletLinked: false,
      events: [],
      anchorAtMs,
      liquidUsdCents: 0,
      liquidEurCents: 0,
      currencies: [],
      yieldPositions: [],
    });
    const unlinkedCard = formatWalletInsightsWhatsAppCard(unlinkedSnap, 'en');
    expect(unlinkedCard).toContain('*Weekly summary*');
    expect(unlinkedCard).not.toContain('**');
    expect(unlinkedCard).not.toMatch(CRYPTO_JARGON_RE);
  });
});

describe('wallet.get_spending_and_savings end-to-end via executeCanonicalTool', () => {
  test('quotes positive balances without spending and keeps main-account money distinct from other holdings', async () => {
    const { store, user, workspace, ctx } = await setupToolContext();
    const wallet = await store.upsertCustomerWallet({
      customerId: user.id,
      workspaceId: workspace.id,
      whatsappUserId: '15550199000',
      displayName: 'Maria',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: OWN_STELLAR,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: OWN_ARC,
      arcDeployed: true,
      passkeyCredentialId: 'cred',
      passkeyPublicKeySpki: 'spki',
      passkeyRpId: 'pasillo.app',
      passkeyCounter: 1,
      holdings: [],
    });
    const live = {
      wallet,
      walletLinked: true,
      stellarNetwork: 'stellar-testnet' as const,
      totalUsdCents: 800,
      totalEurCents: 2300,
      currencies: [
        { currency: 'USD', availableCents: 800 },
        { currency: 'EUR', availableCents: 2300 },
        { currency: 'MXN', availableCents: 20000 },
      ],
      balances: [
        { network: wallet.stellarNetwork, assetCode: 'USDC', currency: 'USD', availableCents: 300 },
        { network: wallet.arcNetwork, assetCode: 'USDC', currency: 'USD', availableCents: 500 },
        {
          network: wallet.stellarNetwork,
          assetCode: 'EURC',
          currency: 'EUR',
          availableCents: 2300,
        },
        { network: wallet.arcNetwork, assetCode: 'MXNB', currency: 'MXN', availableCents: 20000 },
      ],
      updatedAt: ctx.now!().toISOString(),
    };
    const capabilities: ToolExecutorContext['capabilities'] = {
      resolveBalances: async () => live,
      fetchLiveFxRate: async ({ fromCurrency, toCurrency, amountMajor }) =>
        toCurrency !== 'USD'
          ? undefined
          : fromCurrency === 'EUR' && amountMajor === '23.00'
            ? 1.1
            : fromCurrency === 'MXN' && amountMajor === '200.00'
              ? 0.05
              : undefined,
    };
    const priced = { ...ctx, capabilities };
    const summary = await executeCanonicalTool(priced, 'wallet.get_spending_and_savings', {});
    expect(summary['netWorthCents']).toBe(4330);
    expect(summary['whatsappCard']).toContain('Main account');
    expect(summary['whatsappCard']).toContain('Currency account');
    expect(summary['whatsappCard']).toContain('3.00');
    expect(summary['whatsappCard']).toContain('5.00');
    expect(summary['whatsappCard']).toContain('23.00');
    expect(summary['whatsappCard']).toContain('200.00');
    expect(summary['whatsappCard']).not.toMatch(CRYPTO_JARGON_RE);
    expect(await executeCanonicalTool(priced, 'whatsapp.get_wallet', {})).toMatchObject({
      totalDisplayUsdCents: 4330,
    });
    expect(await executeCanonicalTool(priced, 'wallet.get_fiat_balance', {})).toMatchObject({
      primaryCurrency: 'USD',
      totalAvailableCents: 800,
      mainAccountAvailableCents: 300,
      accounts: [
        { account: 'primary', currency: 'USD', availableCents: 300 },
        { account: 'secondary', currency: 'USD', availableCents: 500 },
        { account: 'primary', currency: 'EUR', availableCents: 2300 },
        { account: 'secondary', currency: 'MXN', availableCents: 20000 },
      ],
    });
    const mixed = {
      ...live,
      balances: [
        ...live.balances.filter((b) => b.currency !== 'EUR'),
        {
          network: wallet.stellarNetwork,
          assetCode: 'EURC',
          currency: 'EUR',
          availableCents: 1700,
        },
        { network: wallet.arcNetwork, assetCode: 'EURC', currency: 'EUR', availableCents: 100 },
        { network: wallet.arcNetwork, assetCode: 'EURAU', currency: 'EUR', availableCents: 500 },
      ],
    };
    const multi: ToolExecutorContext = {
      ...ctx,
      capabilities: {
        resolveBalances: async () => mixed,
        fetchLiveFxRate: async ({ fromAsset, amountMajor, fromAddress }) => {
          if (fromAddress !== wallet.arcAddress) return undefined;
          if (fromAsset === 'EURC' && amountMajor === '18.00') return 1.1;
          if (fromAsset === 'EURAU' && amountMajor === '5.00') return 1.08;
          if (fromAsset === 'MXNB' && amountMajor === '200.00') return 0.05;
          return undefined;
        },
      },
    };
    expect(await executeCanonicalTool(multi, 'whatsapp.get_wallet', {})).toMatchObject({
      totalDisplayUsdCents: 4320,
    });
    expect(await executeCanonicalTool(multi, 'wallet.get_spending_and_savings', {})).toMatchObject({
      netWorthCents: 4320,
    });
    const partial = {
      ...multi,
      capabilities: {
        ...multi.capabilities,
        fetchLiveFxRate: async ({ fromAsset }: { fromAsset?: string }) =>
          fromAsset === 'EURAU' ? undefined : 1,
      },
    };
    expect(await executeCanonicalTool(partial, 'whatsapp.get_wallet', {})).toMatchObject({
      totalDisplayUsdCents: null,
      unquotedCurrencies: ['EUR'],
    });
    let unexpectedQuotes = 0;
    const unpriced = {
      ...ctx,
      fetchImpl: Object.assign(
        async () => {
          unexpectedQuotes++;
          return new Response(null, { status: 503 });
        },
        { preconnect: fetch.preconnect }
      ),
      capabilities: { ...capabilities, fetchLiveFxRate: async () => undefined },
    };
    expect(await executeCanonicalTool(unpriced, 'whatsapp.get_wallet', {})).toMatchObject({
      totalDisplayUsdCents: null,
      unquotedCurrencies: ['EUR', 'MXN'],
    });
    await expect(
      executeCanonicalTool(unpriced, 'wallet.get_spending_and_savings', { strictUsd: true })
    ).rejects.toMatchObject({ status: 503 });
    expect(unexpectedQuotes).toBe(0);
  });

  test('an account that cannot be read is named, and the money in the other one stays visible', async () => {
    const { store, workspace, user, ctx } = await setupToolContext();
    const wallet = await store.upsertCustomerWallet({
      customerId: user.id,
      workspaceId: workspace.id,
      whatsappUserId: '15550199011',
      displayName: 'Maria',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: OWN_STELLAR,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: OWN_ARC,
      arcDeployed: true,
      passkeyCredentialId: 'cred',
      passkeyPublicKeySpki: 'spki',
      passkeyRpId: 'pasillo.app',
      passkeyCounter: 1,
      holdings: [],
    });
    const during = (
      down: string,
      network: string,
      row: { assetCode: string; currency: string; availableCents: number }
    ): ToolExecutorContext => ({
      ...ctx,
      capabilities: {
        resolveBalances: async () => ({
          wallet,
          walletLinked: true,
          stellarNetwork: 'stellar-testnet',
          totalUsdCents: row.currency === 'USD' ? row.availableCents : 0,
          totalEurCents: row.currency === 'EUR' ? row.availableCents : 0,
          supportedCurrencies: ['USD', 'EUR', 'MXN'],
          currencies: [{ currency: row.currency, availableCents: row.availableCents }],
          balances: [{ ...row, network }],
          rpcErrors: [{ network: down, reason: 'offline' }],
          updatedAt: ctx.now!().toISOString(),
        }),
      },
    });
    const main = during('arc-testnet', 'stellar-testnet', {
      assetCode: 'USDC',
      currency: 'USD',
      availableCents: 10_000,
    });
    const known = [{ account: 'primary', currency: 'USD', availableCents: 10_000 }];
    expect(await executeCanonicalTool(main, 'wallet.get_fiat_balance', {})).toMatchObject({
      mainAccountAvailableCents: 10_000,
      totalAvailableCents: null,
      accounts: known,
      unavailableAccounts: ['secondary'],
    });
    expect(
      await executeCanonicalTool(main, 'wallet.get_fiat_balance', { primaryCurrency: 'MXN' })
    ).toMatchObject({ mainAccountAvailableCents: 0, totalAvailableCents: null });
    expect(await executeCanonicalTool(main, 'whatsapp.get_wallet', {})).toMatchObject({
      available: true,
      accounts: known,
      unavailableAccounts: ['secondary'],
      totalDisplayUsdCents: null,
    });
    const summary = await executeCanonicalTool(main, 'wallet.get_spending_and_savings', {});
    expect(summary).toMatchObject({
      balanceStatus: 'unavailable',
      netWorthCents: null,
      liquidBalanceCents: null,
      accounts: known,
      unavailableAccounts: ['secondary'],
    });
    expect(summary['whatsappCard']).toContain(
      'Main account $100.00 · Currency account Unavailable'
    );

    const second = during('stellar-testnet', 'arc-testnet', {
      assetCode: 'EURC',
      currency: 'EUR',
      availableCents: 2_300,
    });
    expect(await executeCanonicalTool(second, 'wallet.get_fiat_balance', {})).toMatchObject({
      primaryCurrency: 'EUR',
      mainAccountAvailableCents: null,
      totalAvailableCents: null,
      accounts: [{ account: 'secondary', currency: 'EUR', availableCents: 2_300 }],
      unavailableAccounts: ['primary'],
    });
  });

  test('executes in readOnly mode with zero D1 writes, handles unlinked and linked wallets, and enforces strictUsd 503 vs transient live FX', async () => {
    const { store, workspace, user, ctx } = await setupToolContext();
    const auditsBefore = await store.listAuditEvents(workspace.id);

    const unlinkedRes = await executeCanonicalTool(ctx, 'wallet.get_spending_and_savings', {});
    expect(unlinkedRes['walletLinked']).toBe(false);
    expect(unlinkedRes['focus']).toBe('overview');
    expect(unlinkedRes['_meta']).toEqual({ ui: { resourceUri: WALLET_INSIGHTS_UI_RESOURCE_URI } });
    expect((await store.listAuditEvents(workspace.id)).length).toBe(auditsBefore.length);

    await store.upsertCustomerWallet({
      customerId: user.id,
      workspaceId: workspace.id,
      whatsappUserId: '15550199000',
      displayName: 'Maria',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: OWN_STELLAR,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: OWN_ARC,
      arcDeployed: false,
      passkeyCredentialId: 'cred_ins_1',
      passkeyPublicKeySpki: 'spki_ins_1',
      passkeyRpId: 'pasillo.app',
      passkeyCounter: 1,
      holdings: [
        {
          synthetic: false,
          currencyCode: 'USD',
          tokenSymbol: 'USDC',
          network: 'stellar-testnet',
          rawAmount: '1250000000',
          decimals: 7,
        },
      ],
    });

    await store.upsertYieldPosition({
      customerId: user.id,
      protocol: 'defindex',
      vaultAddress: VAULT_ADDR,
      assetCode: 'USDC',
      usdEquivalentCents: 200_000,
      apyBps: 480,
    });

    const anchorMs = Date.parse('2026-12-26T18:00:00.000Z');
    await store.upsertWalletCashflowEvent({
      customerId: user.id,
      workspaceId: workspace.id,
      network: 'stellar-testnet',
      txHash: 'a'.repeat(64),
      logIndex: 0,
      direction: 'inflow',
      kind: 'income_inflow',
      category: 'cash_in',
      provenance: 'anchor_ramp',
      asset: 'USDC',
      currency: 'USD',
      amountMinor: '500000000',
      amountDisplayCents: 50_000,
      amountUsdCents: 50_000,
      fxRateMicros: 1_000_000,
      fxSource: 'identity_usd',
      occurredAtMs: anchorMs - 3 * MS_PER_DAY,
    });

    await store.upsertWalletCashflowEvent({
      customerId: user.id,
      workspaceId: workspace.id,
      network: 'stellar-testnet',
      txHash: 'b'.repeat(64),
      logIndex: 0,
      direction: 'outflow',
      kind: 'spending_outflow',
      category: 'merchant_pos',
      provenance: 'merchant_pos',
      asset: 'USDC',
      currency: 'USD',
      amountMinor: '100000000',
      amountDisplayCents: 10_000,
      amountUsdCents: 10_000,
      fxRateMicros: 1_000_000,
      fxSource: 'identity_usd',
      counterpartyLabel: 'Cafe Quito',
      occurredAtMs: anchorMs - MS_PER_DAY,
    });

    await store.upsertWalletCashflowEvent({
      customerId: user.id,
      workspaceId: workspace.id,
      network: 'arc-testnet',
      txHash: 'c'.repeat(64),
      logIndex: 0,
      direction: 'outflow',
      kind: 'spending_outflow',
      category: 'merchant_pos',
      provenance: 'goldsky_webhook',
      asset: 'EURC',
      currency: 'EUR',
      amountMinor: '20000000',
      amountDisplayCents: 2_000,
      amountUsdCents: null,
      fxRateMicros: null,
      fxSource: 'unquoted',
      counterpartyLabel: 'Bistro Madrid',
      occurredAtMs: anchorMs,
    });

    const liveCtx: ToolExecutorContext = {
      ...ctx,
      capabilities: {
        resolveBalances: async () => ({
          walletLinked: true,
          wallet: await store.getCustomerWallet(user.id),
          stellarNetwork: 'stellar-testnet',
          totalUsdCents: 12_500,
          savings: { vaults: [], unavailableSavings: ['DeFindex'] },
          totalEurCents: 0,
          currencies: [{ currency: 'USD', availableCents: 12_500 }],
          balances: [
            {
              currency: 'USD',
              assetCode: 'USDC',
              network: 'stellar-testnet',
              availableCents: 12_500,
            },
          ],
          updatedAt: new Date(anchorMs).toISOString(),
        }),
      },
    };
    const partialRes = await executeCanonicalTool(liveCtx, 'wallet.get_spending_and_savings', {
      focus: 'spending',
      tzOffsetMinutes: -300,
      locale: 'es-EC',
    });
    expect(partialRes['walletLinked']).toBe(true);
    expect(partialRes['liquidBalanceCents']).toBe(12_500);
    expect(partialRes['savingsBalanceCents']).toBeNull();
    expect(partialRes['focus']).toBe('spending');
    const partialInsights = partialRes['insights'] as WalletInsightsSnapshot;
    expect(partialInsights.balanceContext.liquidUsdCents).toBe(12_500);
    expect(partialInsights.balanceContext.savingsVaultsUsdCents).toBeNull();
    expect(partialInsights.balanceContext.totalNetWorthUsdCents).toBeNull();
    expect(partialInsights.balanceContext.weightedSavingsApyBps).toBeNull();
    expect(partialInsights.balanceContext.unavailableSavings).toEqual(['DeFindex']);
    expect(partialInsights.current7d.netSpendingUsdCents).toBe(10_000);
    expect(partialInsights.fxNormalization).toEqual({
      status: 'partial_unquoted',
      unquotedCurrencies: ['EUR'],
    });
    expect(typeof partialRes['whatsappCard']).toBe('string');
    expect(partialRes['whatsappCard'] as string).not.toContain('**');
    expect(partialRes['whatsappCard'] as string).not.toMatch(CRYPTO_JARGON_RE);
    expect(JSON.stringify(partialRes['uiSpec'])).not.toMatch(CRYPTO_JARGON_RE);

    let strictErr: unknown;
    try {
      await executeCanonicalTool(ctx, 'wallet.get_spending_and_savings', {
        strictUsd: true,
      });
    } catch (err) {
      strictErr = err;
    }
    expect(isToolExecutionError(strictErr)).toBe(true);
    if (isToolExecutionError(strictErr)) {
      expect(strictErr.status).toBe(503);
      expect(strictErr.code).toBe('PROVIDER_NOT_CONFIGURED');
    }

    const liveFxCtx: ToolExecutorContext = {
      ...ctx,
      capabilities: {
        ...liveCtx.capabilities,
        fetchLiveFxRate: async ({ fromCurrency, toCurrency }) =>
          fromCurrency === 'EUR' && toCurrency === 'USD' ? 1.085 : undefined,
      },
    };
    const normalizedRes = await executeCanonicalTool(liveFxCtx, 'wallet.get_spending_and_savings', {
      strictUsd: true,
    });
    const normalizedInsights = normalizedRes['insights'] as WalletInsightsSnapshot;
    expect(normalizedInsights.fxNormalization).toEqual({
      status: 'complete',
      unquotedCurrencies: [],
    });
    expect(normalizedInsights.current7d.netSpendingUsdCents).toBe(12_170);

    const persistedEvents = await store.listWalletCashflowEvents({
      customerId: user.id,
      fromMs: anchorMs - 30 * MS_PER_DAY,
      toMs: anchorMs + MS_PER_DAY,
    });
    const eurEvent = persistedEvents.find((item) => item.currency === 'EUR');
    expect(eurEvent?.amountUsdCents).toBeNull();
    expect(eurEvent?.fxSource).toBe('unquoted');
    expect((await store.listAuditEvents(workspace.id)).length).toBe(auditsBefore.length);
  });
});
test('insights count each confirmed payment across pages and isolate the wallet owner', async () => {
  const { ctx, workspace, user, store } = await setupToolContext();
  await store.upsertCustomerWallet({
    customerId: user.id,
    workspaceId: workspace.id,
    whatsappUserId: '15550199000',
    displayName: 'Maria',
    stellarNetwork: 'stellar-testnet',
    stellarAddress: OWN_STELLAR,
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: OWN_ARC,
    arcDeployed: false,
    passkeyCredentialId: 'cred_page',
    passkeyPublicKeySpki: 'spki',
    passkeyRpId: 'pasillo.app',
    passkeyCounter: 1,
    holdings: [],
  });
  const now = ctx.now!().getTime();
  const txHash = (i: number) => i.toString(16).padStart(64, '0');
  for (let i = 1; i <= 1003; i++) {
    await store.upsertWalletCashflowEvent({
      customerId: user.id,
      workspaceId: workspace.id,
      network: 'stellar-testnet',
      txHash: txHash(i),
      logIndex: 0,
      direction: 'outflow',
      kind: 'spending_outflow',
      category: 'merchant_pos',
      provenance: 'merchant_pos',
      asset: 'USDC',
      currency: 'USD',
      amountMinor: '10000000',
      amountDisplayCents: 100,
      amountUsdCents: 100,
      fxRateMicros: 1_000_000,
      fxSource: 'identity_usd',
      occurredAtMs: i === 1003 ? now + 1 : now,
    });
  }
  await store.tombstoneWalletCashflowEvents({
    network: 'stellar-testnet',
    txHash: txHash(2),
    logIndex: 0,
    reorgedAtIso: new Date(now).toISOString(),
  });
  const data = await executeCanonicalTool(ctx, 'wallet.get_spending_and_savings', {});
  expect(data['weeklySpendingCents']).toBe(100_100);
  expect(data['balanceStatus']).toBe('unavailable');
  expect(data['netWorthCents']).toBeNull();
  expect(data['liquidBalanceCents']).toBeNull();
  expect(data['whatsappCard']).toContain('Unavailable');
  await expect(executeCanonicalTool(ctx, 'wallet.get_fiat_balance', {})).rejects.toMatchObject({
    status: 503,
  });
  const outside = await executeCanonicalTool(
    { ...ctx, workspaceId: 'outside' },
    'wallet.get_spending_and_savings',
    {}
  );
  expect(outside['walletLinked']).toBe(false);
  expect(outside['weeklySpendingCents']).toBe(0);
  expect(outside['savingsBalanceCents']).toBe(0);
});

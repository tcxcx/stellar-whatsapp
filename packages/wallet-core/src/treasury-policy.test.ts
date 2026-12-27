import { describe, expect, test } from 'bun:test';
import {
  type AxelarPolicyCheck,
  buildCctpForwarderHookData,
  type CanonicalTransferIntent,
  canTransitionTreasuryTransferStatus,
  type CctpPolicyCheck,
  contractStrkeyToBytes32,
  decodeCctpForwarderHookData,
  encodeLayerZeroPeerBytes32,
  evaluateTreasuryPolicy,
  evaluateWalletPolicy,
  isPolicyLooseningChange,
  isValidStellarStrkey,
  type LayerZeroPolicyCheck,
  normalizeTreasuryAddress,
  scaleTokenDecimals,
  selectTreasuryBridgeRail,
  toUtcDay,
  toUtcIsoWeek,
  TREASURY_CHAIN_IDS,
  TREASURY_CHAIN_REGISTRY,
  type TreasuryChainId,
  type TreasuryPolicyConfig,
  type TreasuryPolicyDenialCode,
  type TreasuryPolicyEvaluationInput,
  type TreasuryPolicyUsageState,
  validateAxelarChainId,
  validateBytes32Hex,
  type WalletPolicyConfig,
} from './index';

const STELLAR_TESTNET_CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const STELLAR_ACCOUNT = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const STELLAR_MUXED = 'MAZTGMZTGMZTGMZTGMZTGMZTGMZTGMZTGMZTGMZTGMZTGMZTGMZTGAAAAAAAAAAAFL7JS';
const STELLAR_ZERO_CONTRACT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';
const STELLAR_ZERO_ACCOUNT = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const EVM_TREASURY_ADDR = '0x1234567890AbcdEF1234567890aBcdef12345678';
const EVM_OTHER_ADDR = '0x9999999999999999999999999999999999999999';
const ITS_TOKEN_ID_APPROVED = '0x1111111111111111111111111111111111111111111111111111111111111111';
const ITS_TOKEN_ID_OTHER = '0x2222222222222222222222222222222222222222222222222222222222222222';
const DVN_A = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const DVN_B = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const DVN_C = '0xcccccccccccccccccccccccccccccccccccccccc';

const BASE_NOW = new Date('2026-01-01T12:00:00.000Z');

function makeBasePolicy(overrides: Partial<TreasuryPolicyConfig> = {}): TreasuryPolicyConfig {
  return {
    policyId: 'tpol_1',
    workspaceId: 'ws_1',
    environment: 'mainnet',
    enabled: true,
    killSwitchEngaged: false,
    allowedRails: ['cctp', 'layerzero', 'axelar'],
    allowedChains: [
      'stellar-mainnet',
      'arc-mainnet',
      'ethereum-mainnet',
      'base-mainnet',
      'arbitrum-mainnet',
      'avalanche-mainnet',
      'polygon-mainnet',
    ],
    allowedAssets: ['USDC', 'USDT0', 'XLM', 'EURC', 'ITS_TOKEN'],
    allowedDestinationAddresses: [STELLAR_ACCOUNT, STELLAR_TESTNET_CONTRACT, EVM_TREASURY_ADDR],
    requireOwnTreasuryDestination: true,
    maxSingleTransferUsdCents: 1_000_000,
    maxDailyVolumeUsdCents: 2_500_000,
    maxWeeklyVolumeUsdCents: 5_000_000,
    maxSlippageBps: 50,
    maxBridgeFeeUsdCents: 2_500,
    maxNativeGasStroops: '50000000',
    cooldownSeconds: 60,
    minLayerZeroDvnCount: 2,
    requiredLayerZeroDvns: [DVN_A, DVN_B],
    allowedAxelarItsTokenIds: [ITS_TOKEN_ID_APPROVED],
    ...overrides,
  };
}

function makeBaseUsage(
  overrides: Partial<TreasuryPolicyUsageState> = {}
): TreasuryPolicyUsageState {
  return {
    dailySpentUsdCents: 0,
    dailySpentUtcDay: '2026-01-01',
    weeklySpentUsdCents: 0,
    weeklySpentUtcWeek: '2026-W01',
    lastExecutedAtIso: '2026-01-01T11:50:00.000Z',
    ...overrides,
  };
}

const VALID_CCTP_CHECK: CctpPolicyCheck = {
  mintRecipientMatchesForwarder: true,
  destinationCallerMatchesForwarder: true,
  hookDataValid: true,
};

const VALID_LZ_CHECK: LayerZeroPolicyCheck = {
  pathwayActive: true,
  hasDeprecatedDvn: false,
  activeDvnCount: 2,
  configuredDvns: [DVN_A.toUpperCase(), DVN_B],
  discoveredWithZeroFloor: true,
  recipientPrecheckPassed: true,
  withinRateLimit: true,
};

const VALID_AXELAR_CHECK: AxelarPolicyCheck = {
  axelarChainNamesValid: true,
  payGasBeforeCallEnforced: true,
  withinFlowLimit: true,
  itsTokenId: ITS_TOKEN_ID_APPROVED,
};

function makeBaseEvalInput(
  overrides: Partial<TreasuryPolicyEvaluationInput> = {}
): TreasuryPolicyEvaluationInput {
  return {
    policy: makeBasePolicy(),
    usage: makeBaseUsage(),
    authMethod: 'passkey_webauthn',
    sourceChain: 'arc-mainnet',
    destinationChain: 'stellar-mainnet',
    asset: 'USDC',
    mode: 'token_transfer',
    preferredRail: 'auto',
    destinationAddress: STELLAR_ACCOUNT,
    isOwnTreasuryDestination: true,
    amountUsdCents: 250_000,
    slippageBps: 10,
    bridgeFeeUsdCents: 500,
    estimatedNativeGasStroops: '1000000',
    nonce: 'tnonce_1',
    expiresAt: '2026-01-01T12:10:00.000Z',
    quoteExpiresAt: '2026-01-01T12:05:00.000Z',
    cctpCheck: VALID_CCTP_CHECK,
    now: BASE_NOW,
    ...overrides,
  };
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe('treasury-policy binary codecs and validators', () => {
  test('validates all pinned Stellar strkeys in TREASURY_CHAIN_REGISTRY and L2 asymmetric finality flags', () => {
    for (const chainId of TREASURY_CHAIN_IDS) {
      const spec = TREASURY_CHAIN_REGISTRY[chainId];
      expect(spec.chainId).toBe(chainId);
      const expectedL2 =
        chainId === 'base-sepolia' ||
        chainId === 'base-mainnet' ||
        chainId === 'arbitrum-sepolia' ||
        chainId === 'arbitrum-mainnet';
      expect(spec.isL2AsymmetricFinality).toBe(expectedL2);

      if (spec.family === 'stellar') {
        const stellarContracts = [
          spec.cctp?.tokenMessenger,
          spec.cctp?.messageTransmitter,
          spec.cctp?.cctpForwarder,
          spec.cctp?.usdcContract,
          spec.layerZero?.endpointV2,
          spec.layerZero?.sendUln302,
          spec.layerZero?.receiveUln302,
          spec.layerZero?.executor,
          spec.layerZero?.executorHelper,
          spec.layerZero?.usdt0Oft,
          spec.layerZero?.usdt0Sac,
          spec.layerZero?.usdt0SacManager,
          spec.layerZero?.usdt0Issuer,
          spec.axelar?.gateway,
          spec.axelar?.gasService,
          spec.axelar?.its,
        ].filter((v): v is string => v !== undefined);

        expect(stellarContracts.length).toBeGreaterThanOrEqual(10);
        for (const strkey of stellarContracts) {
          expect(isValidStellarStrkey(strkey)).toBe(true);
        }
      }
    }

    expect(TREASURY_CHAIN_REGISTRY['arc-testnet'].layerZero?.status).toBe('deprecated');
    expect(TREASURY_CHAIN_REGISTRY['arc-testnet'].layerZero?.eid).toBe(40434);
    expect(TREASURY_CHAIN_REGISTRY['arc-mainnet'].layerZero?.status).toBe('active');
    expect(TREASURY_CHAIN_REGISTRY['arc-mainnet'].layerZero?.eid).toBe(30417);
  });

  test('round-trips CctpForwarder hookData for G..., C..., and M... strkeys and rejects corruption', () => {
    for (const recipient of [STELLAR_ACCOUNT, STELLAR_TESTNET_CONTRACT, STELLAR_MUXED]) {
      const hookData = buildCctpForwarderHookData(recipient);
      const expectedBytes = 32 + recipient.length;
      expect(hookData.length).toBe(2 + expectedBytes * 2);
      expect(hookData.slice(2, 50)).toBe('00'.repeat(24));
      expect(hookData.slice(50, 58)).toBe('00000000');
      expect(decodeCctpForwarderHookData(hookData)).toEqual({
        version: 0,
        recipientStrkey: recipient,
      });
    }

    const corruptedContract = `${STELLAR_TESTNET_CONTRACT.slice(0, -1)}A`;
    expect(isValidStellarStrkey(corruptedContract)).toBe(false);
    expect(() => buildCctpForwarderHookData(corruptedContract)).toThrow('CRC16-XMODEM');

    const validHook = buildCctpForwarderHookData(STELLAR_ACCOUNT);
    const corruptedChecksumHook = `${validHook.slice(0, -2)}41`;
    expect(() => decodeCctpForwarderHookData(corruptedChecksumHook)).toThrow('CRC16-XMODEM');

    const nonZeroPrefixHook = `0x01${validHook.slice(4)}`;
    expect(() => decodeCctpForwarderHookData(nonZeroPrefixHook)).toThrow('zero reserved prefix');

    const badVersionHook = `${validHook.slice(0, 50)}00000001${validHook.slice(58)}`;
    expect(() => decodeCctpForwarderHookData(badVersionHook)).toThrow('Unsupported');

    expect(() => decodeCctpForwarderHookData(`0x${'00'.repeat(87)}`)).toThrow('too short');
    expect(() => decodeCctpForwarderHookData(`${validHook}00`)).toThrow('length mismatch');

    expect<string>(
      contractStrkeyToBytes32(TREASURY_CHAIN_REGISTRY['stellar-testnet'].cctp!.cctpForwarder!)
    ).toBe('0x3de86ac50b47eaf2840fe23e48179551660fd1072fba6f445d4a6bd7af4ab93e');
    expect(() => contractStrkeyToBytes32(STELLAR_ACCOUNT)).toThrow('C...');
    expect(() => contractStrkeyToBytes32(STELLAR_ZERO_CONTRACT)).toThrow('Zero bytes32');
  });

  test('encodes LayerZero V2 peer bytes32 for Stellar G.../C... and EVM addresses while rejecting M... muxed and zero addresses', () => {
    const accountPeer = encodeLayerZeroPeerBytes32(STELLAR_ACCOUNT, 'stellar');
    expect(accountPeer).toMatch(/^0x[0-9a-f]{64}$/);

    const contractPeer = encodeLayerZeroPeerBytes32(
      TREASURY_CHAIN_REGISTRY['stellar-testnet'].cctp!.cctpForwarder!,
      'stellar'
    );
    expect<string>(contractPeer).toBe(
      '0x3de86ac50b47eaf2840fe23e48179551660fd1072fba6f445d4a6bd7af4ab93e'
    );

    const evmPeer = encodeLayerZeroPeerBytes32(EVM_TREASURY_ADDR, 'evm');
    expect<string>(evmPeer).toBe(`0x${'00'.repeat(12)}${EVM_TREASURY_ADDR.slice(2).toLowerCase()}`);

    expect(() => encodeLayerZeroPeerBytes32(STELLAR_MUXED, 'stellar')).toThrow(
      'DENY_LZ_MUXED_RECIPIENT_UNSUPPORTED'
    );
    expect(() => encodeLayerZeroPeerBytes32(`0x${'00'.repeat(20)}`, 'evm')).toThrow('Zero EVM');
    expect(() => encodeLayerZeroPeerBytes32(STELLAR_ZERO_ACCOUNT, 'stellar')).toThrow(
      'Zero bytes32'
    );
    expect(() => encodeLayerZeroPeerBytes32(`${STELLAR_ACCOUNT.slice(0, -1)}Z`, 'stellar')).toThrow(
      'CRC16-XMODEM'
    );

    expect(() => validateBytes32Hex(`0x${'00'.repeat(32)}`, 'peer')).toThrow('Zero bytes32');
    expect<string>(validateBytes32Hex(`0x${'00'.repeat(32)}`, 'peer', { allowZero: true })).toBe(
      `0x${'00'.repeat(32)}`
    );
  });

  test('validates Axelar chain identifiers, decimal scaling, address normalization, and UTC ISO weeks', () => {
    expect(validateAxelarChainId('stellar', 'mainnet')).toBe('stellar');
    expect(validateAxelarChainId('stellar-2026-q1-2', 'testnet')).toBe('stellar-2026-q1-2');
    expect(validateAxelarChainId('ethereum', 'mainnet')).toBe('ethereum');
    expect(validateAxelarChainId('base-sepolia', 'testnet')).toBe('base-sepolia');

    expect(() => validateAxelarChainId('5042', 'mainnet')).toThrow('numeric chain ID');
    expect(() => validateAxelarChainId('1', 'mainnet')).toThrow('numeric chain ID');
    expect(() => validateAxelarChainId('stellar', 'testnet')).toThrow('Unregistered');
    expect(() => validateAxelarChainId('stellar-2026-q1-2', 'mainnet')).toThrow('Unregistered');

    expect(normalizeTreasuryAddress(EVM_TREASURY_ADDR, 'evm')).toBe(
      EVM_TREASURY_ADDR.toLowerCase()
    );
    expect(normalizeTreasuryAddress(STELLAR_ACCOUNT.toLowerCase(), 'stellar')).toBe(
      STELLAR_ACCOUNT
    );

    expect(toUtcDay('2026-01-01T23:59:59.999Z')).toBe('2026-01-01');
    expect(toUtcIsoWeek('2025-12-28T23:59:59.000Z')).toBe('2025-W52');
    expect(toUtcIsoWeek('2025-12-29T00:00:00.000Z')).toBe('2026-W01');
    expect(toUtcIsoWeek('2026-01-01T12:00:00.000Z')).toBe('2026-W01');
    expect(toUtcIsoWeek('2026-01-04T23:59:59.000Z')).toBe('2026-W01');
    expect(toUtcIsoWeek('2026-01-05T00:00:00.000Z')).toBe('2026-W02');
    expect(toUtcIsoWeek('2020-12-31T23:00:00.000Z')).toBe('2020-W53');
    expect(toUtcIsoWeek('2021-01-01T00:00:00.000Z')).toBe('2020-W53');
    expect(toUtcIsoWeek('2021-01-04T00:00:00.000Z')).toBe('2021-W01');

    expect(scaleTokenDecimals({ amountMinor: '1234567', fromDecimals: 6, toDecimals: 7 })).toEqual({
      scaledMinor: '12345670',
      dustRetainedSourceMinor: '0',
    });
    expect(scaleTokenDecimals({ amountMinor: '12345670', fromDecimals: 7, toDecimals: 6 })).toEqual(
      { scaledMinor: '1234567', dustRetainedSourceMinor: '0' }
    );
    expect(() =>
      scaleTokenDecimals({ amountMinor: '12345675', fromDecimals: 7, toDecimals: 6 })
    ).toThrow('Lossy decimal conversion');
    expect(
      scaleTokenDecimals({
        amountMinor: '12345675',
        fromDecimals: 7,
        toDecimals: 6,
        mode: 'truncate_dust',
      })
    ).toEqual({ scaledMinor: '1234567', dustRetainedSourceMinor: '5' });
    expect(
      scaleTokenDecimals({
        amountMinor: '1500000000000000123',
        fromDecimals: 18,
        toDecimals: 7,
        mode: 'truncate_dust',
      })
    ).toEqual({ scaledMinor: '15000000', dustRetainedSourceMinor: '123' });
  });

  test('enforces transfer lifecycle state machine transitions and stranded recovery', () => {
    expect(canTransitionTreasuryTransferStatus('quoted', 'staged_approval')).toBe(true);
    expect(canTransitionTreasuryTransferStatus('staged_approval', 'approved')).toBe(true);
    expect(canTransitionTreasuryTransferStatus('approved', 'source_submitted')).toBe(true);
    expect(canTransitionTreasuryTransferStatus('source_submitted', 'awaiting_l1_finality')).toBe(
      true
    );
    expect(
      canTransitionTreasuryTransferStatus('awaiting_l1_finality', 'attesting_or_verifying')
    ).toBe(true);
    expect(
      canTransitionTreasuryTransferStatus('attesting_or_verifying', 'destination_pending_relay')
    ).toBe(true);
    expect(canTransitionTreasuryTransferStatus('destination_pending_relay', 'completed')).toBe(
      true
    );
    expect(
      canTransitionTreasuryTransferStatus('failed_stranded', 'destination_pending_relay')
    ).toBe(true);
    expect(canTransitionTreasuryTransferStatus('failed_stranded', 'completed')).toBe(true);

    expect(canTransitionTreasuryTransferStatus('completed', 'failed')).toBe(false);
    expect(canTransitionTreasuryTransferStatus('cancelled', 'approved')).toBe(false);
    expect(canTransitionTreasuryTransferStatus('expired', 'staged_approval')).toBe(false);
    expect(canTransitionTreasuryTransferStatus('quoted', 'completed')).toBe(false);
    expect(canTransitionTreasuryTransferStatus('failed_stranded', 'quoted')).toBe(false);
  });
});

describe('selectTreasuryBridgeRail decision matrix', () => {
  test('selects CCTP V2 for USDC, LayerZero for mainnet USDT0, Axelar for ITS/GMP, and rejects deprecated/mismatched routes', () => {
    expect(
      selectTreasuryBridgeRail({
        sourceChain: 'arc-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDC',
      })
    ).toMatchObject({ ok: true, rail: 'cctp', mode: 'token_transfer' });

    expect(
      selectTreasuryBridgeRail({
        sourceChain: 'base-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDC',
      })
    ).toMatchObject({
      ok: true,
      rail: 'cctp',
      warnings: [expect.stringContaining('asymmetric finality')],
    });

    expect(
      selectTreasuryBridgeRail({
        sourceChain: 'ethereum-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDC',
        preferredRail: 'axelar',
      })
    ).toMatchObject({ ok: true, rail: 'axelar', mode: 'token_transfer' });

    expect(
      selectTreasuryBridgeRail({
        sourceChain: 'ethereum-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDC',
        preferredRail: 'layerzero',
      })
    ).toMatchObject({ ok: true, rail: 'layerzero', mode: 'token_transfer' });

    expect(
      selectTreasuryBridgeRail({
        sourceChain: 'ethereum-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDT0',
      })
    ).toMatchObject({ ok: true, rail: 'layerzero', mode: 'token_transfer' });

    expect(
      selectTreasuryBridgeRail({
        sourceChain: 'ethereum-sepolia',
        destinationChain: 'stellar-testnet',
        asset: 'USDT0',
      })
    ).toMatchObject({ ok: false, code: 'DENY_LZ_USDT0_TESTNET_UNDEPLOYED' });

    expect(
      selectTreasuryBridgeRail({
        sourceChain: 'stellar-mainnet',
        destinationChain: 'ethereum-mainnet',
        asset: 'ITS_TOKEN',
      })
    ).toMatchObject({ ok: true, rail: 'axelar', mode: 'its_transfer' });

    expect(
      selectTreasuryBridgeRail({
        sourceChain: 'stellar-mainnet',
        destinationChain: 'ethereum-mainnet',
        asset: 'XLM',
        mode: 'gmp_contract_call',
      })
    ).toMatchObject({ ok: true, rail: 'axelar', mode: 'gmp_contract_call' });

    expect(
      selectTreasuryBridgeRail({
        sourceChain: 'stellar-mainnet',
        destinationChain: 'ethereum-mainnet',
        asset: 'XLM',
        mode: 'gmp_contract_call',
        preferredRail: 'layerzero',
      })
    ).toMatchObject({ ok: true, rail: 'layerzero', mode: 'gmp_contract_call' });

    expect(
      selectTreasuryBridgeRail({
        sourceChain: 'stellar-testnet',
        destinationChain: 'arc-testnet',
        asset: 'USDC',
        preferredRail: 'layerzero',
      })
    ).toMatchObject({ ok: false, code: 'DENY_LZ_PATHWAY_DEPRECATED' });

    expect(
      selectTreasuryBridgeRail({
        sourceChain: 'stellar-testnet',
        destinationChain: 'arc-mainnet',
        asset: 'USDC',
      })
    ).toMatchObject({ ok: false, code: 'DENY_ENVIRONMENT_MISMATCH' });

    expect(
      selectTreasuryBridgeRail({
        sourceChain: 'stellar-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDC',
      })
    ).toMatchObject({ ok: false, code: 'DENY_SAME_CHAIN_TRANSFER' });

    expect(
      selectTreasuryBridgeRail({
        sourceChain: 'arc-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDC',
        policy: {
          environment: 'mainnet',
          allowedRails: ['axelar'],
          allowedChains: ['arc-mainnet', 'stellar-mainnet'],
          allowedAssets: ['USDC'],
        },
      })
    ).toMatchObject({ ok: false, code: 'DENY_RAIL_NOT_ALLOWED' });
  });
});

describe('evaluateTreasuryPolicy fail-closed rules and ratchet semantics', () => {
  test('approves valid CCTP, LayerZero, Axelar ITS, and Axelar GMP transfers with budget snapshot', () => {
    const cctpDecision = evaluateTreasuryPolicy(makeBaseEvalInput());
    expect(cctpDecision).toEqual({
      allowed: true,
      selectedRail: 'cctp',
      selectedMode: 'token_transfer',
      requiredAuth: 'passkey_webauthn',
      warnings: [],
      effectiveDailySpentUsdCents: 0,
      effectiveDailyRemainingUsdCents: 2_500_000,
      effectiveWeeklySpentUsdCents: 0,
      effectiveWeeklyRemainingUsdCents: 5_000_000,
    });

    const lzDecision = evaluateTreasuryPolicy(
      makeBaseEvalInput({
        sourceChain: 'ethereum-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDT0',
        layerZeroCheck: VALID_LZ_CHECK,
      })
    );
    expect(lzDecision).toMatchObject({
      allowed: true,
      selectedRail: 'layerzero',
      requiredAuth: 'passkey_webauthn',
    });

    const itsDecision = evaluateTreasuryPolicy(
      makeBaseEvalInput({
        sourceChain: 'stellar-mainnet',
        destinationChain: 'ethereum-mainnet',
        asset: 'ITS_TOKEN',
        mode: 'its_transfer',
        destinationAddress: EVM_TREASURY_ADDR.toLowerCase(),
        axelarCheck: VALID_AXELAR_CHECK,
      })
    );
    expect(itsDecision).toMatchObject({
      allowed: true,
      selectedRail: 'axelar',
      selectedMode: 'its_transfer',
      requiredAuth: 'passkey_webauthn',
    });

    const gmpPolicy = makeBasePolicy({
      allowedAxelarGmpSources: [{ sourceChain: 'ethereum', sourceAddress: EVM_TREASURY_ADDR }],
    });
    const gmpDecision = evaluateTreasuryPolicy(
      makeBaseEvalInput({
        policy: gmpPolicy,
        sourceChain: 'ethereum-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'XLM',
        mode: 'gmp_contract_call',
        amountUsdCents: 0,
        axelarCheck: {
          axelarChainNamesValid: true,
          payGasBeforeCallEnforced: true,
          withinFlowLimit: true,
          gmpSourceChain: 'ethereum',
          gmpSourceAddress: EVM_TREASURY_ADDR.toLowerCase(),
        },
      })
    );
    expect(gmpDecision).toMatchObject({
      allowed: true,
      selectedRail: 'axelar',
      selectedMode: 'gmp_contract_call',
    });
  });

  test('enforces every TreasuryPolicyDenialCode fail-closed', () => {
    const cases: Array<readonly [string, TreasuryPolicyEvaluationInput, TreasuryPolicyDenialCode]> =
      [
        ['unconfigured policy', makeBaseEvalInput({ policy: null }), 'DENY_POLICY_UNCONFIGURED'],
        [
          'disabled policy',
          makeBaseEvalInput({ policy: makeBasePolicy({ enabled: false }) }),
          'DENY_POLICY_DISABLED',
        ],
        [
          'kill switch engaged',
          makeBaseEvalInput({ policy: makeBasePolicy({ killSwitchEngaged: true }) }),
          'DENY_KILL_SWITCH_ENGAGED',
        ],
        [
          'phone-only auth',
          makeBaseEvalInput({ authMethod: 'whatsapp_phone_only' }),
          'DENY_PHONE_ONLY_AUTH',
        ],
        [
          'scoped session key rejected for treasury',
          makeBaseEvalInput({ authMethod: 'scoped_session_key' }),
          'DENY_STRONG_AUTH_REQUIRED',
        ],
        [
          'environment mismatch',
          makeBaseEvalInput({ sourceChain: 'arc-testnet', destinationChain: 'stellar-testnet' }),
          'DENY_ENVIRONMENT_MISMATCH',
        ],
        [
          'same chain transfer',
          makeBaseEvalInput({
            sourceChain: 'stellar-mainnet',
            destinationChain: 'stellar-mainnet',
          }),
          'DENY_SAME_CHAIN_TRANSFER',
        ],
        [
          'chain not allowed',
          makeBaseEvalInput({
            policy: makeBasePolicy({ allowedChains: ['stellar-mainnet', 'ethereum-mainnet'] }),
          }),
          'DENY_CHAIN_NOT_ALLOWED',
        ],
        [
          'asset not allowed',
          makeBaseEvalInput({ policy: makeBasePolicy({ allowedAssets: ['USDT0'] }) }),
          'DENY_ASSET_NOT_ALLOWED',
        ],
        [
          'rail not allowed',
          makeBaseEvalInput({ policy: makeBasePolicy({ allowedRails: ['axelar'] }) }),
          'DENY_RAIL_NOT_ALLOWED',
        ],
        [
          'USDT0 testnet undeployed',
          makeBaseEvalInput({
            policy: makeBasePolicy({
              environment: 'testnet',
              allowedChains: ['stellar-testnet', 'ethereum-sepolia'],
            }),
            sourceChain: 'ethereum-sepolia',
            destinationChain: 'stellar-testnet',
            asset: 'USDT0',
          }),
          'DENY_LZ_USDT0_TESTNET_UNDEPLOYED',
        ],
        [
          'deprecated Arc testnet LZ pathway',
          makeBaseEvalInput({
            policy: makeBasePolicy({
              environment: 'testnet',
              allowedChains: ['stellar-testnet', 'arc-testnet'],
            }),
            sourceChain: 'arc-testnet',
            destinationChain: 'stellar-testnet',
            asset: 'USDC',
            preferredRail: 'layerzero',
          }),
          'DENY_LZ_PATHWAY_DEPRECATED',
        ],
        [
          'empty destination allowlist fails closed',
          makeBaseEvalInput({ policy: makeBasePolicy({ allowedDestinationAddresses: [] }) }),
          'DENY_DESTINATION_NOT_ALLOWLISTED',
        ],
        [
          'unlisted destination fails closed',
          makeBaseEvalInput({
            sourceChain: 'stellar-mainnet',
            destinationChain: 'arc-mainnet',
            destinationAddress: EVM_OTHER_ADDR,
          }),
          'DENY_DESTINATION_NOT_ALLOWLISTED',
        ],
        [
          'external destination forbidden when requireOwnTreasuryDestination is true',
          makeBaseEvalInput({ isOwnTreasuryDestination: false }),
          'DENY_EXTERNAL_DESTINATION_FORBIDDEN',
        ],
        [
          'intent expired',
          makeBaseEvalInput({ expiresAt: '2026-01-01T12:00:00.000Z' }),
          'DENY_INTENT_EXPIRED',
        ],
        [
          'quote expired',
          makeBaseEvalInput({ quoteExpiresAt: '2026-01-01T11:59:59.000Z' }),
          'DENY_QUOTE_EXPIRED',
        ],
        [
          'nonce replayed',
          makeBaseEvalInput({ seenNonces: new Set(['tnonce_1']) }),
          'DENY_NONCE_REPLAYED',
        ],
        [
          'cooldown active',
          makeBaseEvalInput({
            usage: makeBaseUsage({ lastExecutedAtIso: '2026-01-01T11:59:30.000Z' }),
          }),
          'DENY_COOLDOWN_ACTIVE',
        ],
        [
          'zero token amount invalid',
          makeBaseEvalInput({ amountUsdCents: 0 }),
          'DENY_INVALID_AMOUNT_OR_FEE',
        ],
        [
          'single tx limit exceeded',
          makeBaseEvalInput({ amountUsdCents: 1_000_001 }),
          'DENY_SINGLE_TX_LIMIT',
        ],
        [
          'daily limit exceeded',
          makeBaseEvalInput({
            usage: makeBaseUsage({ dailySpentUsdCents: 2_300_000 }),
            amountUsdCents: 250_000,
          }),
          'DENY_DAILY_LIMIT',
        ],
        [
          'weekly limit exceeded',
          makeBaseEvalInput({
            usage: makeBaseUsage({ weeklySpentUsdCents: 4_800_000 }),
            amountUsdCents: 250_000,
          }),
          'DENY_WEEKLY_LIMIT',
        ],
        ['slippage exceeded', makeBaseEvalInput({ slippageBps: 51 }), 'DENY_SLIPPAGE_EXCEEDED'],
        [
          'bridge fee exceeded',
          makeBaseEvalInput({ bridgeFeeUsdCents: 2_501 }),
          'DENY_BRIDGE_FEE_EXCEEDED',
        ],
        [
          'native gas exceeded',
          makeBaseEvalInput({ estimatedNativeGasStroops: '50000001' }),
          'DENY_NATIVE_GAS_EXCEEDED',
        ],
        [
          'CCTP forwarder invariant missing hookDataValid',
          makeBaseEvalInput({
            cctpCheck: { ...VALID_CCTP_CHECK, hookDataValid: false },
          }),
          'DENY_CCTP_FORWARDER_INVARIANT',
        ],
        [
          'LZ pathway inactive',
          makeBaseEvalInput({
            sourceChain: 'ethereum-mainnet',
            destinationChain: 'stellar-mainnet',
            asset: 'USDT0',
            layerZeroCheck: { ...VALID_LZ_CHECK, pathwayActive: false },
          }),
          'DENY_LZ_PATHWAY_PAUSED_OR_UNWIRED',
        ],
        [
          'LZ deprecated DVN',
          makeBaseEvalInput({
            sourceChain: 'ethereum-mainnet',
            destinationChain: 'stellar-mainnet',
            asset: 'USDT0',
            layerZeroCheck: { ...VALID_LZ_CHECK, hasDeprecatedDvn: true },
          }),
          'DENY_LZ_DEPRECATED_DVN_CONFIG',
        ],
        [
          'LZ DVN quorum count insufficient',
          makeBaseEvalInput({
            sourceChain: 'ethereum-mainnet',
            destinationChain: 'stellar-mainnet',
            asset: 'USDT0',
            layerZeroCheck: { ...VALID_LZ_CHECK, activeDvnCount: 1 },
          }),
          'DENY_LZ_DVN_QUORUM_INSUFFICIENT',
        ],
        [
          'LZ required DVN missing',
          makeBaseEvalInput({
            sourceChain: 'ethereum-mainnet',
            destinationChain: 'stellar-mainnet',
            asset: 'USDT0',
            layerZeroCheck: { ...VALID_LZ_CHECK, configuredDvns: [DVN_A, DVN_C] },
          }),
          'DENY_LZ_DVN_QUORUM_INSUFFICIENT',
        ],
        [
          'LZ zero-floor discovery missing',
          makeBaseEvalInput({
            sourceChain: 'ethereum-mainnet',
            destinationChain: 'stellar-mainnet',
            asset: 'USDT0',
            layerZeroCheck: { ...VALID_LZ_CHECK, discoveredWithZeroFloor: false },
          }),
          'DENY_LZ_DISCOVERY_FLOOR_INVALID',
        ],
        [
          'LZ recipient precheck failed',
          makeBaseEvalInput({
            sourceChain: 'ethereum-mainnet',
            destinationChain: 'stellar-mainnet',
            asset: 'USDT0',
            layerZeroCheck: { ...VALID_LZ_CHECK, recipientPrecheckPassed: false },
          }),
          'DENY_LZ_RECIPIENT_PRECHECK_FAILED',
        ],
        [
          'LZ rate limit exceeded',
          makeBaseEvalInput({
            sourceChain: 'ethereum-mainnet',
            destinationChain: 'stellar-mainnet',
            asset: 'USDT0',
            layerZeroCheck: { ...VALID_LZ_CHECK, withinRateLimit: false },
          }),
          'DENY_LZ_RATE_LIMIT_EXCEEDED',
        ],
        [
          'Axelar invalid chain names',
          makeBaseEvalInput({
            sourceChain: 'stellar-mainnet',
            destinationChain: 'ethereum-mainnet',
            asset: 'ITS_TOKEN',
            mode: 'its_transfer',
            destinationAddress: EVM_TREASURY_ADDR,
            axelarCheck: { ...VALID_AXELAR_CHECK, axelarChainNamesValid: false },
          }),
          'DENY_AXELAR_CHAIN_NAME_INVALID',
        ],
        [
          'Axelar pay_gas ordering violated',
          makeBaseEvalInput({
            sourceChain: 'stellar-mainnet',
            destinationChain: 'ethereum-mainnet',
            asset: 'ITS_TOKEN',
            mode: 'its_transfer',
            destinationAddress: EVM_TREASURY_ADDR,
            axelarCheck: { ...VALID_AXELAR_CHECK, payGasBeforeCallEnforced: false },
          }),
          'DENY_AXELAR_GAS_ORDERING_INVARIANT',
        ],
        [
          'Axelar flow limit exceeded',
          makeBaseEvalInput({
            sourceChain: 'stellar-mainnet',
            destinationChain: 'ethereum-mainnet',
            asset: 'ITS_TOKEN',
            mode: 'its_transfer',
            destinationAddress: EVM_TREASURY_ADDR,
            axelarCheck: { ...VALID_AXELAR_CHECK, withinFlowLimit: false },
          }),
          'DENY_AXELAR_FLOW_LIMIT_EXCEEDED',
        ],
        [
          'Axelar ITS token unapproved on empty allowlist',
          makeBaseEvalInput({
            policy: makeBasePolicy({ allowedAxelarItsTokenIds: [] }),
            sourceChain: 'stellar-mainnet',
            destinationChain: 'ethereum-mainnet',
            asset: 'ITS_TOKEN',
            mode: 'its_transfer',
            destinationAddress: EVM_TREASURY_ADDR,
            axelarCheck: VALID_AXELAR_CHECK,
          }),
          'DENY_AXELAR_ITS_TOKEN_UNAPPROVED',
        ],
        [
          'Axelar ITS token mismatch',
          makeBaseEvalInput({
            sourceChain: 'stellar-mainnet',
            destinationChain: 'ethereum-mainnet',
            asset: 'ITS_TOKEN',
            mode: 'its_transfer',
            destinationAddress: EVM_TREASURY_ADDR,
            axelarCheck: { ...VALID_AXELAR_CHECK, itsTokenId: ITS_TOKEN_ID_OTHER },
          }),
          'DENY_AXELAR_ITS_TOKEN_UNAPPROVED',
        ],
        [
          'Axelar GMP source unapproved',
          makeBaseEvalInput({
            policy: makeBasePolicy({
              allowedAxelarGmpSources: [
                { sourceChain: 'ethereum', sourceAddress: EVM_TREASURY_ADDR },
              ],
            }),
            sourceChain: 'ethereum-mainnet',
            destinationChain: 'stellar-mainnet',
            asset: 'XLM',
            mode: 'gmp_contract_call',
            axelarCheck: {
              axelarChainNamesValid: true,
              payGasBeforeCallEnforced: true,
              withinFlowLimit: true,
              gmpSourceChain: 'ethereum',
              gmpSourceAddress: EVM_OTHER_ADDR,
            },
          }),
          'DENY_AXELAR_GMP_SOURCE_UNAPPROVED',
        ],
      ];

    for (const [label, input, expectedCode] of cases) {
      const decision = evaluateTreasuryPolicy(input);
      expect(decision.allowed, label).toBe(false);
      if (!decision.allowed) {
        expect(decision.code, label).toBe(expectedCode);
      }
    }
  });

  test('rolls over UTC daily and ISO-week counters cleanly and fails closed on backwards clock skew', () => {
    const decisionAfterDayAndWeekRollover = evaluateTreasuryPolicy(
      makeBaseEvalInput({
        now: new Date('2025-12-29T00:01:00.000Z'),
        expiresAt: '2025-12-29T00:10:00.000Z',
        quoteExpiresAt: '2025-12-29T00:05:00.000Z',
        usage: {
          dailySpentUsdCents: 2_500_000,
          dailySpentUtcDay: '2025-12-28',
          weeklySpentUsdCents: 5_000_000,
          weeklySpentUtcWeek: '2025-W52',
          lastExecutedAtIso: '2025-12-28T23:55:00.000Z',
        },
        amountUsdCents: 500_000,
      })
    );
    expect(decisionAfterDayAndWeekRollover).toMatchObject({
      allowed: true,
      effectiveDailySpentUsdCents: 0,
      effectiveDailyRemainingUsdCents: 2_500_000,
      effectiveWeeklySpentUsdCents: 0,
      effectiveWeeklyRemainingUsdCents: 5_000_000,
    });

    const decisionDayRolledSameWeek = evaluateTreasuryPolicy(
      makeBaseEvalInput({
        now: new Date('2026-01-01T12:00:00.000Z'),
        usage: {
          dailySpentUsdCents: 2_500_000,
          dailySpentUtcDay: '2025-12-31',
          weeklySpentUsdCents: 4_900_000,
          weeklySpentUtcWeek: '2026-W01',
          lastExecutedAtIso: '2025-12-31T23:00:00.000Z',
        },
        amountUsdCents: 200_000,
      })
    );
    expect(decisionDayRolledSameWeek).toMatchObject({
      allowed: false,
      code: 'DENY_WEEKLY_LIMIT',
      effectiveDailySpentUsdCents: 0,
      effectiveDailyRemainingUsdCents: 2_500_000,
      effectiveWeeklySpentUsdCents: 4_900_000,
      effectiveWeeklyRemainingUsdCents: 100_000,
    });

    const decisionClockSkew = evaluateTreasuryPolicy(
      makeBaseEvalInput({
        now: new Date('2026-01-01T12:00:00.000Z'),
        usage: {
          dailySpentUsdCents: 2_400_000,
          dailySpentUtcDay: '2026-01-02',
          weeklySpentUsdCents: 2_400_000,
          weeklySpentUtcWeek: '2026-W02',
          lastExecutedAtIso: '2026-01-01T11:00:00.000Z',
        },
        amountUsdCents: 200_000,
      })
    );
    expect(decisionClockSkew).toMatchObject({
      allowed: false,
      code: 'DENY_DAILY_LIMIT',
      effectiveDailySpentUsdCents: 2_400_000,
    });
  });

  test('isPolicyLooseningChange allows immediate freeze/tightening and requires approval on creation or any loosening', () => {
    const current = makeBasePolicy();

    expect(isPolicyLooseningChange(null, current)).toBe(true);
    expect(isPolicyLooseningChange(current, current)).toBe(false);
    expect(isPolicyLooseningChange(current, { ...current, killSwitchEngaged: true })).toBe(false);
    expect(isPolicyLooseningChange(current, { ...current, enabled: false })).toBe(false);
    expect(
      isPolicyLooseningChange(current, {
        ...current,
        maxSingleTransferUsdCents: 500_000,
        maxDailyVolumeUsdCents: 1_000_000,
        maxWeeklyVolumeUsdCents: 2_000_000,
        maxSlippageBps: 25,
        maxBridgeFeeUsdCents: 1_000,
        maxNativeGasStroops: '10000000',
        cooldownSeconds: 120,
        minLayerZeroDvnCount: 3,
        requiredLayerZeroDvns: [DVN_A, DVN_B, DVN_C],
        allowedRails: ['cctp'],
        allowedChains: ['stellar-mainnet', 'arc-mainnet'],
        allowedAssets: ['USDC'],
        allowedDestinationAddresses: [STELLAR_ACCOUNT],
        allowedAxelarItsTokenIds: [],
      })
    ).toBe(false);

    const loosenedVariants: readonly TreasuryPolicyConfig[] = [
      { ...current, environment: 'testnet' },
      { ...current, killSwitchEngaged: true, maxSingleTransferUsdCents: 1_000_001 },
      { ...current, maxDailyVolumeUsdCents: 2_500_001 },
      { ...current, maxWeeklyVolumeUsdCents: 5_000_001 },
      { ...current, maxSlippageBps: 51 },
      { ...current, maxBridgeFeeUsdCents: 2_501 },
      { ...current, maxNativeGasStroops: '50000001' },
      { ...current, cooldownSeconds: 59 },
      { ...current, minLayerZeroDvnCount: 1 },
      { ...current, requiredLayerZeroDvns: [DVN_A] },
      { ...current, requireOwnTreasuryDestination: false },
      {
        ...current,
        allowedDestinationAddresses: [...current.allowedDestinationAddresses, EVM_OTHER_ADDR],
      },
      {
        ...current,
        allowedAxelarItsTokenIds: [ITS_TOKEN_ID_APPROVED, ITS_TOKEN_ID_OTHER],
      },
    ];
    for (const proposed of loosenedVariants) {
      expect(isPolicyLooseningChange(current, proposed)).toBe(true);
    }

    const disabledCurrent = makeBasePolicy({ enabled: false, killSwitchEngaged: true });
    expect(isPolicyLooseningChange(disabledCurrent, { ...disabledCurrent, enabled: true })).toBe(
      true
    );
    expect(
      isPolicyLooseningChange(disabledCurrent, { ...disabledCurrent, killSwitchEngaged: false })
    ).toBe(true);
  });

  test('deterministic property test across 200 randomized scenarios verifies caps, rollovers, and rail invariants', () => {
    const rand = createMulberry32(0x57e11a4);
    const days = ['2025-12-28', '2025-12-29', '2026-01-01', '2026-01-05'] as const;
    const evmMains: readonly TreasuryChainId[] = [
      'arc-mainnet',
      'ethereum-mainnet',
      'base-mainnet',
      'arbitrum-mainnet',
      'avalanche-mainnet',
      'polygon-mainnet',
    ];

    for (let i = 0; i < 200; i += 1) {
      const nowDay = days[Math.floor(rand() * days.length)]!;
      const usageDay = days[Math.floor(rand() * days.length)]!;
      const now = new Date(`${nowDay}T12:00:00.000Z`);
      const usageWeek = toUtcIsoWeek(`${usageDay}T12:00:00.000Z`);
      const nowWeek = toUtcIsoWeek(now);

      const maxSingle = 100_000 + Math.floor(rand() * 900_000);
      const maxDaily = maxSingle + Math.floor(rand() * 2_000_000);
      const maxWeekly = maxDaily + Math.floor(rand() * 4_000_000);
      const dailySpent = Math.floor(rand() * (maxDaily + 200_000));
      const weeklySpent = Math.max(dailySpent, Math.floor(rand() * (maxWeekly + 200_000)));
      const amount = 1 + Math.floor(rand() * (maxSingle + 200_000));

      const policy = makeBasePolicy({
        maxSingleTransferUsdCents: maxSingle,
        maxDailyVolumeUsdCents: maxDaily,
        maxWeeklyVolumeUsdCents: maxWeekly,
        cooldownSeconds: 0,
      });

      const railChoice = i % 3;
      const evmChain = evmMains[Math.floor(rand() * evmMains.length)]!;
      const cctpOk = rand() > 0.2;
      const lzOk = rand() > 0.2;
      const axelarOk = rand() > 0.2;

      const base = makeBaseEvalInput({
        policy,
        usage: {
          dailySpentUsdCents: dailySpent,
          dailySpentUtcDay: usageDay,
          weeklySpentUsdCents: weeklySpent,
          weeklySpentUtcWeek: usageWeek,
          lastExecutedAtIso: null,
        },
        now,
        expiresAt: `${nowDay}T13:00:00.000Z`,
        quoteExpiresAt: `${nowDay}T12:30:00.000Z`,
        amountUsdCents: amount,
      });

      let input: TreasuryPolicyEvaluationInput;
      let railInvariantHolds: boolean;
      if (railChoice === 0) {
        input = {
          ...base,
          sourceChain: evmChain,
          destinationChain: 'stellar-mainnet',
          asset: 'USDC',
          destinationAddress: STELLAR_ACCOUNT,
          cctpCheck: {
            mintRecipientMatchesForwarder: cctpOk,
            destinationCallerMatchesForwarder: true,
            hookDataValid: true,
          },
        };
        railInvariantHolds = cctpOk;
      } else if (railChoice === 1) {
        input = {
          ...base,
          sourceChain: evmChain,
          destinationChain: 'stellar-mainnet',
          asset: 'USDT0',
          destinationAddress: STELLAR_ACCOUNT,
          layerZeroCheck: {
            ...VALID_LZ_CHECK,
            activeDvnCount: lzOk ? 2 : 1,
          },
        };
        railInvariantHolds = lzOk;
      } else {
        const axelarChain = evmChain === 'arc-mainnet' ? 'ethereum-mainnet' : evmChain;
        input = {
          ...base,
          sourceChain: 'stellar-mainnet',
          destinationChain: axelarChain,
          asset: 'ITS_TOKEN',
          mode: 'its_transfer',
          destinationAddress: EVM_TREASURY_ADDR,
          axelarCheck: {
            ...VALID_AXELAR_CHECK,
            withinFlowLimit: axelarOk,
          },
        };
        railInvariantHolds = axelarOk;
      }

      const decision = evaluateTreasuryPolicy(input);
      const expectedDailySpent = usageDay < nowDay ? 0 : dailySpent;
      const expectedWeeklySpent = usageWeek < nowWeek ? 0 : weeklySpent;
      const capsHold =
        amount <= maxSingle &&
        expectedDailySpent + amount <= maxDaily &&
        expectedWeeklySpent + amount <= maxWeekly;

      expect(decision.effectiveDailySpentUsdCents).toBe(expectedDailySpent);
      expect(decision.effectiveWeeklySpentUsdCents).toBe(expectedWeeklySpent);
      expect(decision.allowed).toBe(capsHold && railInvariantHolds);
    }
  });
});

describe('evaluateWalletPolicy treasury lane and strong-auth updates', () => {
  const walletPolicy: WalletPolicyConfig = {
    maxSingleTransferCents: 1_000_000,
    maxDailyVolumeCents: 5_000_000,
    dailySpentCents: 0,
    requirePasskeyAboveCents: 5_000,
    allowedNetworks: ['stellar-testnet', 'arc-testnet'],
  };

  const baseIntent: CanonicalTransferIntent = {
    intentId: 'wint_treasury_1',
    customerId: 'cust_treasury',
    lane: 'treasury_settlement',
    actionKind: 'cross_chain_treasury_transfer',
    family: 'stellar',
    network: 'stellar-testnet',
    walletAddress: STELLAR_TESTNET_CONTRACT,
    asset: 'USDC',
    assetDecimals: 7,
    recipientAddress: STELLAR_ACCOUNT,
    beneficiaryId: 'treasury_self',
    amountMinor: '5000000000',
    feeMinor: '0',
    displayCurrency: 'USD',
    displayAmountCents: 50_000,
    displayFeeCents: 0,
    nonce: 'tn_wallet_1',
    expiresAt: '2026-01-01T12:10:00.000Z',
    createdAt: '2026-01-01T12:00:00.000Z',
  };

  test('allows cross_chain_treasury_transfer on treasury_settlement lane and still blocks p2p_fiat_transfer', () => {
    expect(
      evaluateWalletPolicy({
        intent: baseIntent,
        authMethod: 'passkey_webauthn',
        policy: walletPolicy,
        now: BASE_NOW,
      })
    ).toEqual({ allowed: true, requiredAuth: 'passkey_webauthn' });

    expect(
      evaluateWalletPolicy({
        intent: { ...baseIntent, actionKind: 'p2p_fiat_transfer' },
        authMethod: 'passkey_webauthn',
        policy: walletPolicy,
        now: BASE_NOW,
      })
    ).toMatchObject({ allowed: false, code: 'DENY_TREASURY_LANE_MIXING' });

    expect(
      evaluateWalletPolicy({
        intent: {
          ...baseIntent,
          lane: 'customer_self_custody',
          actionKind: 'update_treasury_policy',
          displayAmountCents: 0,
          amountMinor: '0',
        },
        authMethod: 'scoped_session_key',
        policy: walletPolicy,
        now: BASE_NOW,
      })
    ).toMatchObject({ allowed: false, code: 'DENY_STRONG_AUTH_REQUIRED' });

    expect(
      evaluateWalletPolicy({
        intent: {
          ...baseIntent,
          lane: 'customer_self_custody',
          actionKind: 'update_treasury_policy',
          displayAmountCents: 0,
          amountMinor: '0',
        },
        authMethod: 'passkey_webauthn',
        policy: walletPolicy,
        now: BASE_NOW,
      })
    ).toEqual({ allowed: true, requiredAuth: 'passkey_webauthn' });
  });
});

import type { AuthorizationMethod } from './types';

export type Bytes32Hex = `0x${string}` & { readonly __brand: 'Bytes32Hex' };

export const TREASURY_BRIDGE_RAILS = ['cctp', 'layerzero', 'axelar'] as const;
export type TreasuryBridgeRail = (typeof TREASURY_BRIDGE_RAILS)[number];

export type TreasuryEnvironment = 'testnet' | 'mainnet';
export type TreasuryChainFamily = 'stellar' | 'evm';

export const TREASURY_CHAIN_IDS = [
  'stellar-testnet',
  'stellar-mainnet',
  'arc-testnet',
  'arc-mainnet',
  'avalanche-fuji',
  'avalanche-mainnet',
  'ethereum-sepolia',
  'ethereum-mainnet',
  'base-sepolia',
  'base-mainnet',
  'arbitrum-sepolia',
  'arbitrum-mainnet',
  'polygon-mainnet',
] as const;

export type TreasuryChainId = (typeof TREASURY_CHAIN_IDS)[number];

export const TREASURY_ASSET_SYMBOLS = ['USDC', 'USDT0', 'XLM', 'EURC', 'ITS_TOKEN'] as const;
export type TreasuryAssetSymbol = (typeof TREASURY_ASSET_SYMBOLS)[number];

export type TreasuryTransferMode = 'token_transfer' | 'its_transfer' | 'gmp_contract_call';

export const TREASURY_TRANSFER_STATUSES = [
  'quoted',
  'staged_approval',
  'approved',
  'source_submitted',
  'awaiting_l1_finality',
  'attesting_or_verifying',
  'destination_pending_relay',
  'completed',
  'failed',
  'failed_stranded',
  'cancelled',
  'expired',
] as const;

export type TreasuryTransferStatus = (typeof TREASURY_TRANSFER_STATUSES)[number];

export const TREASURY_TRANSFER_TRANSITIONS: Readonly<
  Record<TreasuryTransferStatus, readonly TreasuryTransferStatus[]>
> = {
  quoted: ['staged_approval', 'cancelled', 'expired', 'failed'],
  staged_approval: ['approved', 'cancelled', 'expired', 'failed'],
  approved: ['source_submitted', 'cancelled', 'expired', 'failed'],
  source_submitted: [
    'awaiting_l1_finality',
    'attesting_or_verifying',
    'destination_pending_relay',
    'completed',
    'failed',
    'failed_stranded',
  ],
  awaiting_l1_finality: [
    'attesting_or_verifying',
    'destination_pending_relay',
    'failed',
    'failed_stranded',
  ],
  attesting_or_verifying: ['destination_pending_relay', 'completed', 'failed', 'failed_stranded'],
  destination_pending_relay: ['completed', 'failed', 'failed_stranded'],
  completed: [],
  failed: [],
  failed_stranded: ['destination_pending_relay', 'completed'],
  cancelled: [],
  expired: [],
};

export function canTransitionTreasuryTransferStatus(
  from: TreasuryTransferStatus,
  to: TreasuryTransferStatus
): boolean {
  return TREASURY_TRANSFER_TRANSITIONS[from].includes(to);
}

export interface TreasuryCctpChainConfig {
  readonly domain: number;
  readonly irisApiBaseUrl: string;
  readonly tokenMessenger: string;
  readonly messageTransmitter: string;
  readonly cctpForwarder?: string;
  readonly usdcContract: string;
  readonly usdcDecimals: 6 | 7;
}

export interface TreasuryLayerZeroChainConfig {
  readonly eid: number;
  readonly status: 'active' | 'deprecated';
  readonly endpointV2: string;
  readonly sendUln302?: string;
  readonly receiveUln302?: string;
  readonly executor?: string;
  readonly executorHelper?: string;
  readonly usdt0Oft?: string;
  readonly usdt0Sac?: string;
  readonly usdt0SacManager?: string;
  readonly usdt0Issuer?: string;
  readonly usdt0Deployed: boolean;
}

export interface TreasuryAxelarChainConfig {
  readonly axelarId: string;
  readonly status: 'active' | 'deprecated';
  readonly gateway?: string;
  readonly gasService: string;
  readonly its: string;
}

export interface TreasuryChainSpec {
  readonly chainId: TreasuryChainId;
  readonly family: TreasuryChainFamily;
  readonly environment: TreasuryEnvironment;
  readonly displayName: string;
  readonly evmChainId?: number;
  readonly nativeGasAsset: string;
  readonly nativeGasDecimals: number;
  readonly isL2AsymmetricFinality: boolean;
  readonly cctp?: TreasuryCctpChainConfig;
  readonly layerZero?: TreasuryLayerZeroChainConfig;
  readonly axelar?: TreasuryAxelarChainConfig;
}

const IRIS_MAINNET_URL = 'https://iris-api.circle.com';
const IRIS_SANDBOX_URL = 'https://iris-api-sandbox.circle.com';

const EVM_CCTP_V2_MAINNET = {
  tokenMessenger: '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d',
  messageTransmitter: '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64',
} as const;

const EVM_CCTP_V2_TESTNET = {
  tokenMessenger: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
  messageTransmitter: '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275',
} as const;

const EVM_LZ_ENDPOINT_MAINNET = '0x1a44076050125825900e736c501f859c50fE728c';
const EVM_LZ_ENDPOINT_TESTNET = '0x6EDCE65403992e310A62460808c4b910D972f10f';

const EVM_AXELAR_ITS_CANONICAL = '0xB5FB4BE02232B1bBA4dC8f81dc24C26980dE9e3C';
const EVM_AXELAR_GAS_SERVICE_MAINNET = '0x2d5d7d31F671F86C782533cc367F14109a082712';
const EVM_AXELAR_GAS_SERVICE_TESTNET = '0xbE406F0189A0B4cf3A05C286473D23791Dd44Cc6';

export const TREASURY_CHAIN_REGISTRY: Readonly<Record<TreasuryChainId, TreasuryChainSpec>> = {
  'stellar-mainnet': {
    chainId: 'stellar-mainnet',
    family: 'stellar',
    environment: 'mainnet',
    displayName: 'Stellar Mainnet',
    nativeGasAsset: 'XLM',
    nativeGasDecimals: 7,
    isL2AsymmetricFinality: false,
    cctp: {
      domain: 27,
      irisApiBaseUrl: IRIS_MAINNET_URL,
      tokenMessenger: 'CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL',
      messageTransmitter: 'CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV',
      cctpForwarder: 'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T',
      usdcContract: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
      usdcDecimals: 7,
    },
    layerZero: {
      eid: 30600,
      status: 'active',
      endpointV2: 'CCQLLRE5JBAWYCW3KTWOIWLMFDUOKROQVZNSALQMGOSXNW3ERUOWTZGK',
      sendUln302: 'CCV4HEII3UC65THWGSRM2DVIJLB6HS6YMUHDTTHUECX2RHTP5FA2GOBA',
      receiveUln302: 'CCV4HEII3UC65THWGSRM2DVIJLB6HS6YMUHDTTHUECX2RHTP5FA2GOBA',
      executor: 'CCEGV7LM6X736RQBPUD4F34HBUUR7OANXLPYUEDQWTPTYX36KSPSAJYM',
      executorHelper: 'CB54JXWG3X77YFAFLYQMRUIMLAEP6XUBBWVQLQYVK2CEOA6PGNQUDRAO',
      usdt0Oft: 'CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6',
      usdt0Sac: 'CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF',
      usdt0SacManager: 'CA3GUWLOS3QKN6WNRAELSUDSKLDTVTWEDJ3KLGAJG3SIWGA5L3KZYWGJ',
      usdt0Issuer: 'GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q',
      usdt0Deployed: true,
    },
    axelar: {
      axelarId: 'stellar',
      status: 'active',
      gateway: 'CD6VSKXB4HY2DWU7EP2PUIYTBJBJ36LDJXEZN4NSXFYF5YP37DDFX6NF',
      gasService: 'CDZNIEA5FLJY2L4BWFW3P6WPFYWQNZTNP6ED2K5UHD5PNYTIMNFZDD3W',
      its: 'CBDBMIOFHGWUFRYH3D3STI2DHBOWGDDBCRKQEUB4RGQEBVG74SEED6C6',
    },
  },
  'stellar-testnet': {
    chainId: 'stellar-testnet',
    family: 'stellar',
    environment: 'testnet',
    displayName: 'Stellar Testnet',
    nativeGasAsset: 'XLM',
    nativeGasDecimals: 7,
    isL2AsymmetricFinality: false,
    cctp: {
      domain: 27,
      irisApiBaseUrl: IRIS_SANDBOX_URL,
      tokenMessenger: 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP',
      messageTransmitter: 'CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY',
      cctpForwarder: 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
      usdcContract: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
      usdcDecimals: 7,
    },
    layerZero: {
      eid: 40600,
      status: 'active',
      endpointV2: 'CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV',
      sendUln302: 'CCMLPCAWCPIIMXOHJJKU3NZLOFTT2O6QTB2UUFPN6SEHLK35QRHVKKMB',
      receiveUln302: 'CCMLPCAWCPIIMXOHJJKU3NZLOFTT2O6QTB2UUFPN6SEHLK35QRHVKKMB',
      executor: 'CCAVZ7ESAV3PDJ6PISRCXVZCXFFH4NGI7K7MVMZZDR33LC5AD3UPZATT',
      usdt0Deployed: false,
    },
    axelar: {
      axelarId: 'stellar-2026-q1-2',
      status: 'active',
      gateway: 'CB2JYOOZPHO43R57TC5PXV22QICKIDC5NKRF62BZG2J6JYFUIQPIAYY3',
      gasService: 'CCLZOCGHHC6F6JCZHEUP53LDQHRBPPCNRYXOVFZFS3O63OGRC47CKCGV',
      its: 'CC7LAC4S7KAPIM26WKWFSOXWLNLSG7EXTC2EVY2H2UPKSTX3Z2A7M5YP',
    },
  },
  'arc-testnet': {
    chainId: 'arc-testnet',
    family: 'evm',
    environment: 'testnet',
    displayName: 'Arc Testnet',
    evmChainId: 5042002,
    nativeGasAsset: 'USDC',
    nativeGasDecimals: 18,
    isL2AsymmetricFinality: false,
    cctp: {
      domain: 26,
      irisApiBaseUrl: IRIS_SANDBOX_URL,
      ...EVM_CCTP_V2_TESTNET,
      usdcContract: '0x3600000000000000000000000000000000000000',
      usdcDecimals: 6,
    },
    layerZero: {
      eid: 40434,
      status: 'deprecated',
      endpointV2: '0x6c7ab2202c98c4227c5c46f1417d81144da716ff',
      usdt0Deployed: false,
    },
  },
  'arc-mainnet': {
    chainId: 'arc-mainnet',
    family: 'evm',
    environment: 'mainnet',
    displayName: 'Arc Mainnet',
    evmChainId: 5042,
    nativeGasAsset: 'USDC',
    nativeGasDecimals: 18,
    isL2AsymmetricFinality: false,
    cctp: {
      domain: 26,
      irisApiBaseUrl: IRIS_MAINNET_URL,
      ...EVM_CCTP_V2_MAINNET,
      usdcContract: '0x3600000000000000000000000000000000000000',
      usdcDecimals: 6,
    },
    layerZero: {
      eid: 30417,
      status: 'active',
      endpointV2: '0x6f475642a6e85809b1c36fa62763669b1b48dd5b',
      usdt0Deployed: false,
    },
  },
  'avalanche-fuji': {
    chainId: 'avalanche-fuji',
    family: 'evm',
    environment: 'testnet',
    displayName: 'Avalanche Fuji',
    evmChainId: 43113,
    nativeGasAsset: 'AVAX',
    nativeGasDecimals: 18,
    isL2AsymmetricFinality: false,
    cctp: {
      domain: 1,
      irisApiBaseUrl: IRIS_SANDBOX_URL,
      ...EVM_CCTP_V2_TESTNET,
      usdcContract: '0x5425890298aed601595a70ab815c96711a31bc65',
      usdcDecimals: 6,
    },
    layerZero: {
      eid: 40106,
      status: 'active',
      endpointV2: EVM_LZ_ENDPOINT_TESTNET,
      usdt0Deployed: false,
    },
    axelar: {
      axelarId: 'avalanche-fuji',
      status: 'active',
      gasService: EVM_AXELAR_GAS_SERVICE_TESTNET,
      its: EVM_AXELAR_ITS_CANONICAL,
    },
  },
  'avalanche-mainnet': {
    chainId: 'avalanche-mainnet',
    family: 'evm',
    environment: 'mainnet',
    displayName: 'Avalanche C-Chain',
    evmChainId: 43114,
    nativeGasAsset: 'AVAX',
    nativeGasDecimals: 18,
    isL2AsymmetricFinality: false,
    cctp: {
      domain: 1,
      irisApiBaseUrl: IRIS_MAINNET_URL,
      ...EVM_CCTP_V2_MAINNET,
      usdcContract: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E',
      usdcDecimals: 6,
    },
    layerZero: {
      eid: 30106,
      status: 'active',
      endpointV2: EVM_LZ_ENDPOINT_MAINNET,
      usdt0Deployed: false,
    },
    axelar: {
      axelarId: 'avalanche',
      status: 'active',
      gasService: EVM_AXELAR_GAS_SERVICE_MAINNET,
      its: EVM_AXELAR_ITS_CANONICAL,
    },
  },
  'ethereum-sepolia': {
    chainId: 'ethereum-sepolia',
    family: 'evm',
    environment: 'testnet',
    displayName: 'Ethereum Sepolia',
    evmChainId: 11155111,
    nativeGasAsset: 'ETH',
    nativeGasDecimals: 18,
    isL2AsymmetricFinality: false,
    cctp: {
      domain: 0,
      irisApiBaseUrl: IRIS_SANDBOX_URL,
      ...EVM_CCTP_V2_TESTNET,
      usdcContract: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
      usdcDecimals: 6,
    },
    layerZero: {
      eid: 40161,
      status: 'active',
      endpointV2: EVM_LZ_ENDPOINT_TESTNET,
      usdt0Deployed: false,
    },
    axelar: {
      axelarId: 'ethereum-sepolia',
      status: 'active',
      gasService: EVM_AXELAR_GAS_SERVICE_TESTNET,
      its: EVM_AXELAR_ITS_CANONICAL,
    },
  },
  'ethereum-mainnet': {
    chainId: 'ethereum-mainnet',
    family: 'evm',
    environment: 'mainnet',
    displayName: 'Ethereum Mainnet',
    evmChainId: 1,
    nativeGasAsset: 'ETH',
    nativeGasDecimals: 18,
    isL2AsymmetricFinality: false,
    cctp: {
      domain: 0,
      irisApiBaseUrl: IRIS_MAINNET_URL,
      ...EVM_CCTP_V2_MAINNET,
      usdcContract: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      usdcDecimals: 6,
    },
    layerZero: {
      eid: 30101,
      status: 'active',
      endpointV2: EVM_LZ_ENDPOINT_MAINNET,
      usdt0Oft: '0x6C96dE32CEa08842dcc4058c14d3aaAD7Fa41dee',
      usdt0Deployed: true,
    },
    axelar: {
      axelarId: 'ethereum',
      status: 'active',
      gasService: EVM_AXELAR_GAS_SERVICE_MAINNET,
      its: EVM_AXELAR_ITS_CANONICAL,
    },
  },
  'base-sepolia': {
    chainId: 'base-sepolia',
    family: 'evm',
    environment: 'testnet',
    displayName: 'Base Sepolia',
    evmChainId: 84532,
    nativeGasAsset: 'ETH',
    nativeGasDecimals: 18,
    isL2AsymmetricFinality: true,
    cctp: {
      domain: 6,
      irisApiBaseUrl: IRIS_SANDBOX_URL,
      ...EVM_CCTP_V2_TESTNET,
      usdcContract: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      usdcDecimals: 6,
    },
    layerZero: {
      eid: 40245,
      status: 'active',
      endpointV2: EVM_LZ_ENDPOINT_TESTNET,
      usdt0Deployed: false,
    },
    axelar: {
      axelarId: 'base-sepolia',
      status: 'active',
      gasService: EVM_AXELAR_GAS_SERVICE_TESTNET,
      its: EVM_AXELAR_ITS_CANONICAL,
    },
  },
  'base-mainnet': {
    chainId: 'base-mainnet',
    family: 'evm',
    environment: 'mainnet',
    displayName: 'Base Mainnet',
    evmChainId: 8453,
    nativeGasAsset: 'ETH',
    nativeGasDecimals: 18,
    isL2AsymmetricFinality: true,
    cctp: {
      domain: 6,
      irisApiBaseUrl: IRIS_MAINNET_URL,
      ...EVM_CCTP_V2_MAINNET,
      usdcContract: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      usdcDecimals: 6,
    },
    layerZero: {
      eid: 30184,
      status: 'active',
      endpointV2: EVM_LZ_ENDPOINT_MAINNET,
      usdt0Deployed: false,
    },
    axelar: {
      axelarId: 'base',
      status: 'active',
      gasService: EVM_AXELAR_GAS_SERVICE_MAINNET,
      its: EVM_AXELAR_ITS_CANONICAL,
    },
  },
  'arbitrum-sepolia': {
    chainId: 'arbitrum-sepolia',
    family: 'evm',
    environment: 'testnet',
    displayName: 'Arbitrum Sepolia',
    evmChainId: 421614,
    nativeGasAsset: 'ETH',
    nativeGasDecimals: 18,
    isL2AsymmetricFinality: true,
    cctp: {
      domain: 3,
      irisApiBaseUrl: IRIS_SANDBOX_URL,
      ...EVM_CCTP_V2_TESTNET,
      usdcContract: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d',
      usdcDecimals: 6,
    },
    layerZero: {
      eid: 40231,
      status: 'active',
      endpointV2: EVM_LZ_ENDPOINT_TESTNET,
      usdt0Deployed: false,
    },
    axelar: {
      axelarId: 'arbitrum-sepolia',
      status: 'active',
      gasService: EVM_AXELAR_GAS_SERVICE_TESTNET,
      its: EVM_AXELAR_ITS_CANONICAL,
    },
  },
  'arbitrum-mainnet': {
    chainId: 'arbitrum-mainnet',
    family: 'evm',
    environment: 'mainnet',
    displayName: 'Arbitrum One',
    evmChainId: 42161,
    nativeGasAsset: 'ETH',
    nativeGasDecimals: 18,
    isL2AsymmetricFinality: true,
    cctp: {
      domain: 3,
      irisApiBaseUrl: IRIS_MAINNET_URL,
      ...EVM_CCTP_V2_MAINNET,
      usdcContract: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
      usdcDecimals: 6,
    },
    layerZero: {
      eid: 30110,
      status: 'active',
      endpointV2: EVM_LZ_ENDPOINT_MAINNET,
      usdt0Deployed: true,
    },
    axelar: {
      axelarId: 'arbitrum',
      status: 'active',
      gasService: EVM_AXELAR_GAS_SERVICE_MAINNET,
      its: EVM_AXELAR_ITS_CANONICAL,
    },
  },
  'polygon-mainnet': {
    chainId: 'polygon-mainnet',
    family: 'evm',
    environment: 'mainnet',
    displayName: 'Polygon PoS',
    evmChainId: 137,
    nativeGasAsset: 'POL',
    nativeGasDecimals: 18,
    isL2AsymmetricFinality: false,
    cctp: {
      domain: 7,
      irisApiBaseUrl: IRIS_MAINNET_URL,
      ...EVM_CCTP_V2_MAINNET,
      usdcContract: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
      usdcDecimals: 6,
    },
    layerZero: {
      eid: 30109,
      status: 'active',
      endpointV2: EVM_LZ_ENDPOINT_MAINNET,
      usdt0Deployed: true,
    },
    axelar: {
      axelarId: 'polygon',
      status: 'active',
      gasService: EVM_AXELAR_GAS_SERVICE_MAINNET,
      its: EVM_AXELAR_ITS_CANONICAL,
    },
  },
};

export function getTreasuryChainSpec(chainId: TreasuryChainId): TreasuryChainSpec {
  return TREASURY_CHAIN_REGISTRY[chainId];
}

export function resolveTreasuryChainByAxelarId(
  axelarId: string,
  environment: TreasuryEnvironment
): TreasuryChainSpec | null {
  const trimmed = axelarId.trim();
  for (const chainId of TREASURY_CHAIN_IDS) {
    const spec = TREASURY_CHAIN_REGISTRY[chainId];
    if (
      spec.environment === environment &&
      spec.axelar?.status === 'active' &&
      spec.axelar.axelarId === trimmed
    ) {
      return spec;
    }
  }
  return null;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BYTES32_HEX_RE = /^0x[0-9a-fA-F]{64}$/;
const ZERO_BYTES32_HEX = `0x${'00'.repeat(32)}`;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO_EVM_ADDRESS = `0x${'00'.repeat(20)}`;
const HEX_BYTES_RE = /^0x(?:[0-9a-fA-F]{2})+$/;
const UNSIGNED_INT_RE = /^\d+$/;
const UTC_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const UTC_ISO_WEEK_RE = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;

const STELLAR_VERSION_ACCOUNT = 0x30;
const STELLAR_VERSION_CONTRACT = 0x10;
const STELLAR_VERSION_MUXED = 0x60;

const CCTP_FORWARDER_HOOK_HEADER_BYTES = 32;
const CCTP_FORWARDER_HOOK_VERSION = 0;
const CCTP_FORWARDER_MIN_HOOK_BYTES = 88;

export type StellarStrkeyKind = 'account' | 'contract' | 'muxed';

interface DecodedStellarStrkey {
  readonly kind: StellarStrkeyKind;
  readonly versionByte: number;
  readonly payload: Uint8Array;
}

export interface DecodedCctpForwarderHookData {
  readonly version: number;
  readonly recipientStrkey: string;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  if (!HEX_BYTES_RE.test(hex)) {
    throw new Error('Expected non-empty even-length 0x-prefixed hex string.');
  }
  const byteLen = (hex.length - 2) / 2;
  const out = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i += 1) {
    out[i] = Number.parseInt(hex.slice(2 + i * 2, 4 + i * 2), 16);
  }
  return out;
}

function crc16Xmodem(data: Uint8Array): number {
  let crc = 0x0000;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function decodeBase32Unpadded(encoded: string): Uint8Array | null {
  if (encoded.length === 0) return null;
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of encoded) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) {
    return null;
  }
  return new Uint8Array(out);
}

type StellarStrkeyDecodeResult =
  | { readonly ok: true; readonly decoded: DecodedStellarStrkey }
  | { readonly ok: false; readonly reason: string };

function decodeStellarStrkeyDetailed(strkey: string): StellarStrkeyDecodeResult {
  if (strkey.length === 0) {
    return { ok: false, reason: 'Stellar strkey cannot be empty.' };
  }
  const prefix = strkey[0];
  let expectedKind: StellarStrkeyKind;
  let expectedVersion: number;
  let expectedChars: number;
  let expectedRawLen: number;

  if (prefix === 'G') {
    expectedKind = 'account';
    expectedVersion = STELLAR_VERSION_ACCOUNT;
    expectedChars = 56;
    expectedRawLen = 35;
  } else if (prefix === 'C') {
    expectedKind = 'contract';
    expectedVersion = STELLAR_VERSION_CONTRACT;
    expectedChars = 56;
    expectedRawLen = 35;
  } else if (prefix === 'M') {
    expectedKind = 'muxed';
    expectedVersion = STELLAR_VERSION_MUXED;
    expectedChars = 69;
    expectedRawLen = 43;
  } else {
    return {
      ok: false,
      reason: `Expected G..., C..., or M... Stellar strkey, got "${strkey}".`,
    };
  }

  if (strkey.length !== expectedChars) {
    return {
      ok: false,
      reason: `Invalid Stellar strkey length for ${expectedKind}: expected ${expectedChars} chars, got ${strkey.length}.`,
    };
  }

  const raw = decodeBase32Unpadded(strkey);
  if (!raw || raw.length !== expectedRawLen || raw[0] !== expectedVersion) {
    return {
      ok: false,
      reason: 'Invalid Stellar strkey base32 encoding or version byte.',
    };
  }

  const expectedCrc = crc16Xmodem(raw.subarray(0, raw.length - 2));
  const actualCrc = (raw[raw.length - 2] ?? 0) | ((raw[raw.length - 1] ?? 0) << 8);
  if (expectedCrc !== actualCrc) {
    return {
      ok: false,
      reason: 'Stellar strkey CRC16-XMODEM checksum mismatch.',
    };
  }

  return {
    ok: true,
    decoded: {
      kind: expectedKind,
      versionByte: expectedVersion,
      payload: raw.subarray(1, raw.length - 2),
    },
  };
}

export function isBytes32Hex(
  value: unknown,
  options?: { readonly allowZero?: boolean }
): value is Bytes32Hex {
  if (typeof value !== 'string' || !BYTES32_HEX_RE.test(value)) {
    return false;
  }
  if (!options?.allowZero && value.toLowerCase() === ZERO_BYTES32_HEX) {
    return false;
  }
  return true;
}

export function validateBytes32Hex(
  value: string,
  label = 'bytes32',
  options?: { readonly allowZero?: boolean }
): Bytes32Hex {
  const normalized = value.trim().toLowerCase();
  if (!BYTES32_HEX_RE.test(normalized)) {
    throw new Error(`Expected 32-byte 0x-prefixed hex for ${label}, received "${value}".`);
  }
  if (!isBytes32Hex(normalized, options)) {
    throw new Error(`Zero bytes32 value is forbidden for ${label}.`);
  }
  return normalized;
}

export function isValidStellarStrkey(value: string): boolean {
  return decodeStellarStrkeyDetailed(value).ok;
}

export function contractStrkeyToBytes32(contractStrkey: string): Bytes32Hex {
  const trimmed = contractStrkey.trim();
  if (!trimmed.startsWith('C')) {
    throw new Error(
      `Expected valid 56-character Stellar C... contract strkey, got "${contractStrkey}".`
    );
  }
  const result = decodeStellarStrkeyDetailed(trimmed);
  if (!result.ok) {
    throw new Error(result.reason);
  }
  return validateBytes32Hex(`0x${bytesToHex(result.decoded.payload)}`, 'Stellar contract strkey');
}

export function buildCctpForwarderHookData(recipientStrkey: string): `0x${string}` {
  const trimmed = recipientStrkey.trim();
  const decoded = decodeStellarStrkeyDetailed(trimmed);
  if (!decoded.ok) {
    throw new Error(
      `CCTP v2 CctpForwarder hookData requires a valid G..., M..., or C... Stellar strkey (${decoded.reason})`
    );
  }
  const strkeyBytes = new TextEncoder().encode(trimmed);
  const out = new Uint8Array(CCTP_FORWARDER_HOOK_HEADER_BYTES + strkeyBytes.length);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(24, CCTP_FORWARDER_HOOK_VERSION, false);
  view.setUint32(28, strkeyBytes.length, false);
  out.set(strkeyBytes, CCTP_FORWARDER_HOOK_HEADER_BYTES);
  return `0x${bytesToHex(out)}`;
}

export function decodeCctpForwarderHookData(hookDataHex: string): DecodedCctpForwarderHookData {
  const bytes = hexToBytes(hookDataHex.trim());
  if (bytes.length < CCTP_FORWARDER_MIN_HOOK_BYTES) {
    throw new Error(
      `CctpForwarder hookData too short (${bytes.length} bytes); minimum required is ${CCTP_FORWARDER_MIN_HOOK_BYTES} bytes.`
    );
  }
  for (let i = 0; i < 24; i += 1) {
    if (bytes[i] !== 0) {
      throw new Error(`Expected zero reserved prefix in hookData byte ${i}.`);
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(24, false);
  if (version !== CCTP_FORWARDER_HOOK_VERSION) {
    throw new Error(
      `Unsupported CctpForwarder hookData version ${version}; expected ${CCTP_FORWARDER_HOOK_VERSION}.`
    );
  }
  const strkeyLen = view.getUint32(28, false);
  if (CCTP_FORWARDER_HOOK_HEADER_BYTES + strkeyLen !== bytes.length) {
    throw new Error(
      `CctpForwarder hookData length mismatch: header declares ${strkeyLen} strkey bytes, found ${bytes.length - CCTP_FORWARDER_HOOK_HEADER_BYTES}.`
    );
  }
  const recipientStrkey = new TextDecoder('utf-8', { fatal: true }).decode(
    bytes.subarray(CCTP_FORWARDER_HOOK_HEADER_BYTES)
  );
  const decoded = decodeStellarStrkeyDetailed(recipientStrkey);
  if (!decoded.ok) {
    throw new Error(
      `Decoded CctpForwarder recipient "${recipientStrkey}" is not a valid Stellar strkey (${decoded.reason})`
    );
  }
  return { version, recipientStrkey };
}

export function encodeLayerZeroPeerBytes32(
  recipientAddress: string,
  destinationFamily: TreasuryChainFamily
): Bytes32Hex {
  const trimmed = recipientAddress.trim();
  if (destinationFamily === 'stellar') {
    if (trimmed.startsWith('M')) {
      throw new Error(
        'DENY_LZ_MUXED_RECIPIENT_UNSUPPORTED: LayerZero V2 Stellar recipients cannot be M... muxed addresses; supply a G... or C... strkey.'
      );
    }
    const decoded = decodeStellarStrkeyDetailed(trimmed);
    if (!decoded.ok) {
      throw new Error(decoded.reason);
    }
    if (decoded.decoded.kind === 'muxed') {
      throw new Error(
        'DENY_LZ_MUXED_RECIPIENT_UNSUPPORTED: LayerZero V2 Stellar recipients cannot be M... muxed addresses.'
      );
    }
    return validateBytes32Hex(
      `0x${bytesToHex(decoded.decoded.payload)}`,
      'LayerZero Stellar recipient'
    );
  }

  if (!EVM_ADDRESS_RE.test(trimmed)) {
    throw new Error(`Expected 20-byte 0x EVM recipient address, received "${recipientAddress}".`);
  }
  const lower = trimmed.toLowerCase();
  if (lower === ZERO_EVM_ADDRESS) {
    throw new Error('Zero EVM address is forbidden as a LayerZero V2 peer or recipient.');
  }
  return validateBytes32Hex(`0x${'00'.repeat(12)}${lower.slice(2)}`, 'LayerZero EVM recipient');
}

export function validateAxelarChainId(axelarId: string, environment: TreasuryEnvironment): string {
  const trimmed = axelarId.trim();
  if (trimmed.length === 0) {
    throw new Error('Axelar chain identifier cannot be empty.');
  }
  if (UNSIGNED_INT_RE.test(trimmed)) {
    throw new Error(
      `Axelar requires a registered string chain name (for example "stellar" or "ethereum"), never numeric chain ID "${trimmed}".`
    );
  }
  const spec = resolveTreasuryChainByAxelarId(trimmed, environment);
  if (!spec?.axelar) {
    throw new Error(
      `Unregistered Axelar chain identifier "${trimmed}" for ${environment} environment.`
    );
  }
  return spec.axelar.axelarId;
}

export function normalizeTreasuryAddress(address: string, family: TreasuryChainFamily): string {
  const trimmed = address.trim();
  return family === 'stellar' ? trimmed.toUpperCase() : trimmed.toLowerCase();
}

function normalizeAnyAllowlistAddress(address: string): string {
  const trimmed = address.trim();
  return trimmed.startsWith('0x') || trimmed.startsWith('0X')
    ? trimmed.toLowerCase()
    : trimmed.toUpperCase();
}

function parseUtcDate(nowIso?: string | Date): Date {
  const date =
    nowIso === undefined
      ? new Date()
      : typeof nowIso === 'string'
        ? new Date(nowIso)
        : new Date(nowIso.getTime());
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid ISO timestamp "${String(nowIso)}".`);
  }
  return date;
}

export function toUtcDay(nowIso?: string | Date): string {
  const date = parseUtcDate(nowIso);
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function toUtcIsoWeek(nowIso?: string | Date): string {
  const date = parseUtcDate(nowIso);
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const isoDay = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - isoDay);
  const isoYear = utc.getUTCFullYear();
  const yearStartMs = Date.UTC(isoYear, 0, 1);
  const weekNo = Math.ceil(((utc.getTime() - yearStartMs) / 86_400_000 + 1) / 7);
  return `${String(isoYear).padStart(4, '0')}-W${String(weekNo).padStart(2, '0')}`;
}

export function scaleTokenDecimals(input: {
  readonly amountMinor: string;
  readonly fromDecimals: number;
  readonly toDecimals: number;
  readonly mode?: 'exact' | 'truncate_dust';
}): { readonly scaledMinor: string; readonly dustRetainedSourceMinor: string } {
  if (!UNSIGNED_INT_RE.test(input.amountMinor)) {
    throw new Error(`Invalid unsigned integer minor amount "${input.amountMinor}".`);
  }
  if (
    !Number.isInteger(input.fromDecimals) ||
    input.fromDecimals < 0 ||
    input.fromDecimals > 36 ||
    !Number.isInteger(input.toDecimals) ||
    input.toDecimals < 0 ||
    input.toDecimals > 36
  ) {
    throw new Error(
      `Invalid token decimals range (${String(input.fromDecimals)} -> ${String(input.toDecimals)}).`
    );
  }
  const mode = input.mode ?? 'exact';
  const amount = BigInt(input.amountMinor);
  if (input.fromDecimals === input.toDecimals) {
    return { scaledMinor: amount.toString(), dustRetainedSourceMinor: '0' };
  }
  if (input.toDecimals > input.fromDecimals) {
    const factor = 10n ** BigInt(input.toDecimals - input.fromDecimals);
    return { scaledMinor: (amount * factor).toString(), dustRetainedSourceMinor: '0' };
  }
  const factor = 10n ** BigInt(input.fromDecimals - input.toDecimals);
  const dust = amount % factor;
  if (dust !== 0n && mode === 'exact') {
    throw new Error(
      `Lossy decimal conversion (${input.fromDecimals} -> ${input.toDecimals}) leaves ${dust.toString()} minor dust; pass mode "truncate_dust" to drop dust explicitly.`
    );
  }
  return {
    scaledMinor: (amount / factor).toString(),
    dustRetainedSourceMinor: dust.toString(),
  };
}

export type TreasuryPolicyDenialCode =
  | 'DENY_POLICY_UNCONFIGURED'
  | 'DENY_POLICY_DISABLED'
  | 'DENY_KILL_SWITCH_ENGAGED'
  | 'DENY_PHONE_ONLY_AUTH'
  | 'DENY_STRONG_AUTH_REQUIRED'
  | 'DENY_SAME_CHAIN_TRANSFER'
  | 'DENY_ENVIRONMENT_MISMATCH'
  | 'DENY_RAIL_NOT_ALLOWED'
  | 'DENY_RAIL_UNSUPPORTED_FOR_ROUTE'
  | 'DENY_LZ_USDT0_TESTNET_UNDEPLOYED'
  | 'DENY_LZ_PATHWAY_DEPRECATED'
  | 'DENY_CHAIN_NOT_ALLOWED'
  | 'DENY_ASSET_NOT_ALLOWED'
  | 'DENY_DESTINATION_NOT_ALLOWLISTED'
  | 'DENY_EXTERNAL_DESTINATION_FORBIDDEN'
  | 'DENY_INTENT_EXPIRED'
  | 'DENY_QUOTE_EXPIRED'
  | 'DENY_NONCE_REPLAYED'
  | 'DENY_COOLDOWN_ACTIVE'
  | 'DENY_INVALID_AMOUNT_OR_FEE'
  | 'DENY_SINGLE_TX_LIMIT'
  | 'DENY_DAILY_LIMIT'
  | 'DENY_WEEKLY_LIMIT'
  | 'DENY_SLIPPAGE_EXCEEDED'
  | 'DENY_BRIDGE_FEE_EXCEEDED'
  | 'DENY_SOURCE_ESTIMATE_UNAVAILABLE'
  | 'DENY_NATIVE_GAS_EXCEEDED'
  | 'DENY_CCTP_FORWARDER_INVARIANT'
  | 'DENY_LZ_PATHWAY_PAUSED_OR_UNWIRED'
  | 'DENY_LZ_DEPRECATED_DVN_CONFIG'
  | 'DENY_LZ_DVN_QUORUM_INSUFFICIENT'
  | 'DENY_LZ_DISCOVERY_FLOOR_INVALID'
  | 'DENY_LZ_RECIPIENT_PRECHECK_FAILED'
  | 'DENY_LZ_RATE_LIMIT_EXCEEDED'
  | 'DENY_AXELAR_CHAIN_NAME_INVALID'
  | 'DENY_AXELAR_GAS_ORDERING_INVARIANT'
  | 'DENY_AXELAR_FLOW_LIMIT_EXCEEDED'
  | 'DENY_AXELAR_ITS_TOKEN_UNAPPROVED'
  | 'DENY_AXELAR_GMP_SOURCE_UNAPPROVED';

export interface TreasuryAxelarGmpSourceRule {
  readonly sourceChain: string;
  readonly sourceAddress: string;
}

export interface TreasuryPolicyConfig {
  readonly policyId?: string;
  readonly workspaceId?: string;
  readonly environment: TreasuryEnvironment;
  readonly enabled: boolean;
  readonly killSwitchEngaged: boolean;
  readonly allowedRails: readonly TreasuryBridgeRail[];
  readonly allowedChains: readonly TreasuryChainId[];
  readonly allowedAssets: readonly TreasuryAssetSymbol[];
  readonly allowedDestinationAddresses: readonly string[];
  readonly requireOwnTreasuryDestination: boolean;
  readonly maxSingleTransferUsdCents: number;
  readonly maxDailyVolumeUsdCents: number;
  readonly maxWeeklyVolumeUsdCents: number;
  readonly maxSlippageBps: number;
  readonly maxBridgeFeeUsdCents: number;
  readonly maxNativeGasStroops: string;
  readonly cooldownSeconds: number;
  readonly minLayerZeroDvnCount: number;
  readonly requiredLayerZeroDvns: readonly string[];
  readonly allowedAxelarItsTokenIds: readonly string[];
  readonly allowedAxelarGmpSources?: readonly TreasuryAxelarGmpSourceRule[];
}

export interface TreasuryPolicyUsageState {
  readonly dailySpentUsdCents: number;
  readonly dailySpentUtcDay: string;
  readonly weeklySpentUsdCents: number;
  readonly weeklySpentUtcWeek: string;
  readonly lastExecutedAtIso?: string | null;
}

export interface SelectTreasuryBridgeRailInput {
  readonly sourceChain: TreasuryChainId;
  readonly destinationChain: TreasuryChainId;
  readonly asset: TreasuryAssetSymbol;
  readonly mode?: TreasuryTransferMode;
  readonly preferredRail?: 'auto' | TreasuryBridgeRail;
  readonly policy?: Pick<
    TreasuryPolicyConfig,
    'allowedRails' | 'allowedChains' | 'allowedAssets' | 'environment'
  >;
}

export type TreasuryRailSelectionResult =
  | {
      readonly ok: true;
      readonly rail: TreasuryBridgeRail;
      readonly mode: TreasuryTransferMode;
      readonly reason: string;
      readonly warnings: readonly string[];
    }
  | {
      readonly ok: false;
      readonly code: TreasuryPolicyDenialCode;
      readonly reason: string;
    };

function buildL2FinalityWarnings(
  source: TreasuryChainSpec,
  dest: TreasuryChainSpec
): readonly string[] {
  const warnings: string[] = [];
  if (source.isL2AsymmetricFinality) {
    warnings.push(
      `${source.displayName} is an Ethereum L2 with asymmetric finality; settlement to ${dest.displayName} waits for L1 finality.`
    );
  }
  if (dest.isL2AsymmetricFinality) {
    warnings.push(
      `${dest.displayName} is an Ethereum L2; return transfers from ${dest.displayName} will incur L1 finality delay.`
    );
  }
  return warnings;
}

function validateRailSupportForPair(
  rail: TreasuryBridgeRail,
  source: TreasuryChainSpec,
  dest: TreasuryChainSpec,
  asset: TreasuryAssetSymbol,
  mode: TreasuryTransferMode
):
  | { readonly ok: true }
  | { readonly ok: false; readonly code: TreasuryPolicyDenialCode; readonly reason: string } {
  switch (rail) {
    case 'cctp': {
      if (mode !== 'token_transfer' || asset !== 'USDC') {
        return {
          ok: false,
          code: 'DENY_RAIL_UNSUPPORTED_FOR_ROUTE',
          reason: `CCTP V2 only supports native USDC token transfers, not ${asset} (${mode}).`,
        };
      }
      if (!source.cctp || !dest.cctp) {
        return {
          ok: false,
          code: 'DENY_RAIL_UNSUPPORTED_FOR_ROUTE',
          reason: `CCTP V2 is not configured on both ${source.chainId} and ${dest.chainId}.`,
        };
      }
      return { ok: true };
    }
    case 'layerzero': {
      if (mode === 'its_transfer') {
        return {
          ok: false,
          code: 'DENY_RAIL_UNSUPPORTED_FOR_ROUTE',
          reason: 'ITS transfers require Axelar ITS, not LayerZero V2.',
        };
      }
      if (source.layerZero?.status === 'deprecated' || dest.layerZero?.status === 'deprecated') {
        const deprecatedChain =
          source.layerZero?.status === 'deprecated' ? source.chainId : dest.chainId;
        const deprecatedEid =
          source.layerZero?.status === 'deprecated' ? source.layerZero.eid : dest.layerZero?.eid;
        return {
          ok: false,
          code: 'DENY_LZ_PATHWAY_DEPRECATED',
          reason: `LayerZero V2 endpoint on ${deprecatedChain} (EID ${String(deprecatedEid)}) is deprecated and blocked.`,
        };
      }
      if (source.layerZero?.status !== 'active' || dest.layerZero?.status !== 'active') {
        return {
          ok: false,
          code: 'DENY_RAIL_UNSUPPORTED_FOR_ROUTE',
          reason: `LayerZero V2 is not active on both ${source.chainId} and ${dest.chainId}.`,
        };
      }
      return { ok: true };
    }
    case 'axelar': {
      if (asset === 'USDT0') {
        return {
          ok: false,
          code: 'DENY_RAIL_UNSUPPORTED_FOR_ROUTE',
          reason: 'USDT0 is a LayerZero V2 OFT asset and cannot route over Axelar.',
        };
      }
      if (source.axelar?.status !== 'active' || dest.axelar?.status !== 'active') {
        return {
          ok: false,
          code: 'DENY_RAIL_UNSUPPORTED_FOR_ROUTE',
          reason: `Axelar is not active on both ${source.chainId} and ${dest.chainId}.`,
        };
      }
      return { ok: true };
    }
    default: {
      const exhaustiveCheck: never = rail;
      return {
        ok: false,
        code: 'DENY_RAIL_UNSUPPORTED_FOR_ROUTE',
        reason: `Unsupported rail "${String(exhaustiveCheck)}".`,
      };
    }
  }
}

export function selectTreasuryBridgeRail(
  input: SelectTreasuryBridgeRailInput
): TreasuryRailSelectionResult {
  const source = TREASURY_CHAIN_REGISTRY[input.sourceChain];
  const dest = TREASURY_CHAIN_REGISTRY[input.destinationChain];
  if (!source || !dest) {
    return {
      ok: false,
      code: 'DENY_CHAIN_NOT_ALLOWED',
      reason: 'Source or destination chain is not registered in TREASURY_CHAIN_REGISTRY.',
    };
  }

  if (source.environment !== dest.environment) {
    return {
      ok: false,
      code: 'DENY_ENVIRONMENT_MISMATCH',
      reason: `Cannot bridge across environments (${source.chainId} is ${source.environment}, ${dest.chainId} is ${dest.environment}).`,
    };
  }

  if (
    input.policy &&
    (source.environment !== input.policy.environment ||
      dest.environment !== input.policy.environment)
  ) {
    return {
      ok: false,
      code: 'DENY_ENVIRONMENT_MISMATCH',
      reason: `Route environment "${source.environment}" does not match policy environment "${input.policy.environment}".`,
    };
  }

  if (input.sourceChain === input.destinationChain) {
    return {
      ok: false,
      code: 'DENY_SAME_CHAIN_TRANSFER',
      reason: `Source and destination chains must differ (received "${input.sourceChain}").`,
    };
  }

  if (
    input.policy &&
    (!input.policy.allowedChains.includes(input.sourceChain) ||
      !input.policy.allowedChains.includes(input.destinationChain))
  ) {
    return {
      ok: false,
      code: 'DENY_CHAIN_NOT_ALLOWED',
      reason: `Route ${input.sourceChain} -> ${input.destinationChain} includes a chain outside policy.allowedChains.`,
    };
  }

  if (input.policy && !input.policy.allowedAssets.includes(input.asset)) {
    return {
      ok: false,
      code: 'DENY_ASSET_NOT_ALLOWED',
      reason: `Asset "${input.asset}" is not permitted by policy.allowedAssets.`,
    };
  }

  const mode: TreasuryTransferMode =
    input.mode ?? (input.asset === 'ITS_TOKEN' ? 'its_transfer' : 'token_transfer');
  const preferredRail = input.preferredRail ?? 'auto';
  const warnings = buildL2FinalityWarnings(source, dest);

  if (
    input.asset === 'USDT0' &&
    (source.chainId === 'stellar-testnet' ||
      dest.chainId === 'stellar-testnet' ||
      source.environment === 'testnet')
  ) {
    return {
      ok: false,
      code: 'DENY_LZ_USDT0_TESTNET_UNDEPLOYED',
      reason:
        'USDT0 OFT is undeployed on Stellar Testnet and testnets; use Stellar Mainnet LayerZero V2 or test with USDC over CCTP V2.',
    };
  }

  let selectedRail: TreasuryBridgeRail;
  let selectionReason: string;

  if (preferredRail !== 'auto') {
    selectedRail = preferredRail;
    selectionReason = `Explicitly selected ${preferredRail} rail for ${input.asset} (${mode}) on ${source.chainId} -> ${dest.chainId}.`;
  } else if (
    mode === 'gmp_contract_call' ||
    mode === 'its_transfer' ||
    input.asset === 'ITS_TOKEN'
  ) {
    selectedRail = 'axelar';
    selectionReason = `Selected Axelar for ${mode} (${input.asset}) on ${source.chainId} -> ${dest.chainId}.`;
  } else if (input.asset === 'USDT0') {
    selectedRail = 'layerzero';
    selectionReason = `Selected LayerZero V2 OFT for USDT0 on ${source.chainId} -> ${dest.chainId}.`;
  } else if (input.asset === 'USDC') {
    selectedRail = 'cctp';
    selectionReason = `Selected native burn-and-mint CCTP V2 for USDC on ${source.chainId} -> ${dest.chainId}.`;
  } else if (source.axelar?.status === 'active' && dest.axelar?.status === 'active') {
    selectedRail = 'axelar';
    selectionReason = `Selected Axelar ITS for ${input.asset} on ${source.chainId} -> ${dest.chainId}.`;
  } else if (source.layerZero?.status === 'deprecated' || dest.layerZero?.status === 'deprecated') {
    return {
      ok: false,
      code: 'DENY_LZ_PATHWAY_DEPRECATED',
      reason: `No active bridge rail for ${input.asset} on ${source.chainId} -> ${dest.chainId}; LayerZero V2 endpoint is deprecated.`,
    };
  } else if (source.layerZero?.status === 'active' && dest.layerZero?.status === 'active') {
    selectedRail = 'layerzero';
    selectionReason = `Selected LayerZero V2 for ${input.asset} on ${source.chainId} -> ${dest.chainId}.`;
  } else {
    return {
      ok: false,
      code: 'DENY_RAIL_UNSUPPORTED_FOR_ROUTE',
      reason: `No supported bridge rail exists for ${input.asset} (${mode}) on ${source.chainId} -> ${dest.chainId}.`,
    };
  }

  if (input.policy && !input.policy.allowedRails.includes(selectedRail)) {
    return {
      ok: false,
      code: 'DENY_RAIL_NOT_ALLOWED',
      reason: `Bridge rail "${selectedRail}" is disallowed by policy.allowedRails.`,
    };
  }

  const support = validateRailSupportForPair(selectedRail, source, dest, input.asset, mode);
  if (!support.ok) {
    return support;
  }

  return {
    ok: true,
    rail: selectedRail,
    mode,
    reason: selectionReason,
    warnings,
  };
}

export interface CctpPolicyCheck {
  readonly mintRecipientMatchesForwarder: boolean;
  readonly destinationCallerMatchesForwarder: boolean;
  readonly hookDataValid: boolean;
}

export interface LayerZeroPolicyCheck {
  readonly pathwayActive: boolean;
  readonly hasDeprecatedDvn: boolean;
  readonly activeDvnCount: number;
  readonly configuredDvns: readonly string[];
  readonly discoveredWithZeroFloor: boolean;
  readonly recipientPrecheckPassed: boolean;
  readonly withinRateLimit: boolean;
}

export interface AxelarPolicyCheck {
  readonly axelarChainNamesValid: boolean;
  readonly payGasBeforeCallEnforced: boolean;
  readonly withinFlowLimit: boolean;
  readonly itsTokenId?: string;
  readonly gmpSourceChain?: string;
  readonly gmpSourceAddress?: string;
}

export interface TreasuryPolicyEvaluationInput {
  readonly policy: TreasuryPolicyConfig | null;
  readonly usage: TreasuryPolicyUsageState;
  readonly authMethod: AuthorizationMethod;
  readonly sourceChain: TreasuryChainId;
  readonly destinationChain: TreasuryChainId;
  readonly asset: TreasuryAssetSymbol;
  readonly mode?: TreasuryTransferMode;
  readonly preferredRail?: 'auto' | TreasuryBridgeRail;
  readonly destinationAddress: string;
  readonly isOwnTreasuryDestination: boolean;
  readonly amountUsdCents: number;
  readonly slippageBps: number;
  readonly bridgeFeeUsdCents: number;
  readonly estimatedNativeGasStroops: string | null;
  readonly nonce: string;
  readonly expiresAt: string;
  readonly quoteExpiresAt: string;
  readonly seenNonces?: ReadonlySet<string>;
  readonly cctpCheck?: CctpPolicyCheck;
  readonly layerZeroCheck?: LayerZeroPolicyCheck;
  readonly axelarCheck?: AxelarPolicyCheck;
  readonly now?: Date;
}

export interface TreasuryPolicyBudgetSnapshot {
  readonly effectiveDailySpentUsdCents: number;
  readonly effectiveDailyRemainingUsdCents: number;
  readonly effectiveWeeklySpentUsdCents: number;
  readonly effectiveWeeklyRemainingUsdCents: number;
}

export type TreasuryPolicyDecision =
  | ({
      readonly allowed: true;
      readonly selectedRail: TreasuryBridgeRail;
      readonly selectedMode: TreasuryTransferMode;
      readonly requiredAuth: 'passkey_webauthn';
      readonly warnings: readonly string[];
    } & TreasuryPolicyBudgetSnapshot)
  | ({
      readonly allowed: false;
      readonly code: TreasuryPolicyDenialCode;
      readonly reason: string;
      readonly selectedRail?: TreasuryBridgeRail;
    } & TreasuryPolicyBudgetSnapshot);

const ZERO_BUDGET: TreasuryPolicyBudgetSnapshot = {
  effectiveDailySpentUsdCents: 0,
  effectiveDailyRemainingUsdCents: 0,
  effectiveWeeklySpentUsdCents: 0,
  effectiveWeeklyRemainingUsdCents: 0,
};

function isNonNegativeSafeInt(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function computeBudgetSnapshot(
  policy: TreasuryPolicyConfig,
  usage: TreasuryPolicyUsageState,
  now: Date
):
  | { readonly valid: true; readonly snapshot: TreasuryPolicyBudgetSnapshot }
  | { readonly valid: false } {
  if (
    !isNonNegativeSafeInt(policy.maxDailyVolumeUsdCents) ||
    !isNonNegativeSafeInt(policy.maxWeeklyVolumeUsdCents) ||
    !isNonNegativeSafeInt(usage.dailySpentUsdCents) ||
    !isNonNegativeSafeInt(usage.weeklySpentUsdCents)
  ) {
    return { valid: false };
  }

  const currentUtcDay = toUtcDay(now);
  const currentUtcWeek = toUtcIsoWeek(now);

  const effectiveDailySpentUsdCents =
    UTC_DAY_RE.test(usage.dailySpentUtcDay) && usage.dailySpentUtcDay < currentUtcDay
      ? 0
      : usage.dailySpentUsdCents;
  const effectiveWeeklySpentUsdCents =
    UTC_ISO_WEEK_RE.test(usage.weeklySpentUtcWeek) && usage.weeklySpentUtcWeek < currentUtcWeek
      ? 0
      : usage.weeklySpentUsdCents;

  return {
    valid: true,
    snapshot: {
      effectiveDailySpentUsdCents,
      effectiveDailyRemainingUsdCents: Math.max(
        0,
        policy.maxDailyVolumeUsdCents - effectiveDailySpentUsdCents
      ),
      effectiveWeeklySpentUsdCents,
      effectiveWeeklyRemainingUsdCents: Math.max(
        0,
        policy.maxWeeklyVolumeUsdCents - effectiveWeeklySpentUsdCents
      ),
    },
  };
}

function isValidDestinationAddressForFamily(address: string, family: TreasuryChainFamily): boolean {
  const trimmed = address.trim();
  if (family === 'stellar') {
    return isValidStellarStrkey(trimmed);
  }
  return EVM_ADDRESS_RE.test(trimmed) && trimmed.toLowerCase() !== ZERO_EVM_ADDRESS;
}

export function evaluateTreasuryPolicy(
  input: TreasuryPolicyEvaluationInput
): TreasuryPolicyDecision {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const policy = input.policy;

  if (!policy) {
    return {
      allowed: false,
      code: 'DENY_POLICY_UNCONFIGURED',
      reason: 'Cross-chain treasury policy is not configured for this workspace.',
      ...ZERO_BUDGET,
    };
  }

  const budgetResult = computeBudgetSnapshot(policy, input.usage, now);
  const budget = budgetResult.valid ? budgetResult.snapshot : ZERO_BUDGET;

  const deny = (
    code: TreasuryPolicyDenialCode,
    reason: string,
    selectedRail?: TreasuryBridgeRail
  ): TreasuryPolicyDecision => ({
    allowed: false,
    code,
    reason,
    ...(selectedRail ? { selectedRail } : {}),
    ...budget,
  });

  if (!policy.enabled) {
    return deny('DENY_POLICY_DISABLED', 'Cross-chain treasury policy is disabled.');
  }

  if (policy.killSwitchEngaged) {
    return deny(
      'DENY_KILL_SWITCH_ENGAGED',
      'Cross-chain treasury kill switch is engaged; all transfers are frozen.'
    );
  }

  if (input.authMethod === 'whatsapp_phone_only') {
    return deny(
      'DENY_PHONE_ONLY_AUTH',
      'WhatsApp phone numbers are never sufficient to authorize cross-chain treasury transfers.'
    );
  }

  if (input.authMethod !== 'passkey_webauthn') {
    return deny(
      'DENY_STRONG_AUTH_REQUIRED',
      'Cross-chain treasury transfers require explicit WebAuthn passkey HITL approval.'
    );
  }

  const railSelection = selectTreasuryBridgeRail({
    sourceChain: input.sourceChain,
    destinationChain: input.destinationChain,
    asset: input.asset,
    mode: input.mode,
    preferredRail: input.preferredRail,
    policy,
  });
  if (!railSelection.ok) {
    return deny(railSelection.code, railSelection.reason);
  }

  const selectedRail = railSelection.rail;
  const selectedMode = railSelection.mode;
  const destSpec = TREASURY_CHAIN_REGISTRY[input.destinationChain];

  if (
    policy.allowedDestinationAddresses.length === 0 ||
    !isValidDestinationAddressForFamily(input.destinationAddress, destSpec.family)
  ) {
    return deny(
      'DENY_DESTINATION_NOT_ALLOWLISTED',
      'Destination address is invalid or policy.allowedDestinationAddresses is empty.',
      selectedRail
    );
  }

  const normalizedDest = normalizeTreasuryAddress(input.destinationAddress, destSpec.family);
  const allowedDestinations = new Set(
    policy.allowedDestinationAddresses.map((entry) => normalizeAnyAllowlistAddress(entry))
  );
  if (!allowedDestinations.has(normalizedDest)) {
    return deny(
      'DENY_DESTINATION_NOT_ALLOWLISTED',
      `Destination "${input.destinationAddress}" is not in policy.allowedDestinationAddresses.`,
      selectedRail
    );
  }

  if (policy.requireOwnTreasuryDestination && !input.isOwnTreasuryDestination) {
    return deny(
      'DENY_EXTERNAL_DESTINATION_FORBIDDEN',
      'Policy requires transfers to settle exclusively into verified own-treasury destinations.',
      selectedRail
    );
  }

  const expiresAtMs = Date.parse(input.expiresAt);
  if (Number.isNaN(expiresAtMs) || expiresAtMs <= nowMs) {
    return deny(
      'DENY_INTENT_EXPIRED',
      'Treasury transfer intent has expired; re-quote before approval.',
      selectedRail
    );
  }

  const quoteExpiresAtMs = Date.parse(input.quoteExpiresAt);
  if (Number.isNaN(quoteExpiresAtMs) || quoteExpiresAtMs <= nowMs) {
    return deny(
      'DENY_QUOTE_EXPIRED',
      'Bridge quote has expired; fetch a fresh quote before approval.',
      selectedRail
    );
  }

  if (input.nonce.trim().length === 0 || input.seenNonces?.has(input.nonce)) {
    return deny(
      'DENY_NONCE_REPLAYED',
      `Treasury transfer nonce "${input.nonce}" is missing or has already been consumed.`,
      selectedRail
    );
  }

  if (!isNonNegativeSafeInt(policy.cooldownSeconds)) {
    return deny('DENY_INVALID_AMOUNT_OR_FEE', 'Invalid policy cooldownSeconds.', selectedRail);
  }
  if (policy.cooldownSeconds > 0 && input.usage.lastExecutedAtIso) {
    const lastExecutedMs = Date.parse(input.usage.lastExecutedAtIso);
    if (Number.isNaN(lastExecutedMs) || nowMs - lastExecutedMs < policy.cooldownSeconds * 1000) {
      return deny(
        'DENY_COOLDOWN_ACTIVE',
        `Treasury transfer cooldown (${policy.cooldownSeconds}s) is still active.`,
        selectedRail
      );
    }
  }

  if (
    !budgetResult.valid ||
    !isNonNegativeSafeInt(input.amountUsdCents) ||
    (selectedMode !== 'gmp_contract_call' && input.amountUsdCents <= 0) ||
    !isNonNegativeSafeInt(input.slippageBps) ||
    !isNonNegativeSafeInt(input.bridgeFeeUsdCents) ||
    (input.estimatedNativeGasStroops !== null &&
      !UNSIGNED_INT_RE.test(input.estimatedNativeGasStroops)) ||
    !isNonNegativeSafeInt(policy.maxSingleTransferUsdCents) ||
    !isNonNegativeSafeInt(policy.maxSlippageBps) ||
    !isNonNegativeSafeInt(policy.maxBridgeFeeUsdCents) ||
    !UNSIGNED_INT_RE.test(policy.maxNativeGasStroops) ||
    !isNonNegativeSafeInt(policy.minLayerZeroDvnCount)
  ) {
    return deny(
      'DENY_INVALID_AMOUNT_OR_FEE',
      'Transfer amount, fee, gas, or policy cap failed unsigned integer validation.',
      selectedRail
    );
  }

  if (input.amountUsdCents > policy.maxSingleTransferUsdCents) {
    return deny(
      'DENY_SINGLE_TX_LIMIT',
      `Transfer amount (${input.amountUsdCents} cents) exceeds maxSingleTransferUsdCents (${policy.maxSingleTransferUsdCents} cents).`,
      selectedRail
    );
  }

  if (budget.effectiveDailySpentUsdCents + input.amountUsdCents > policy.maxDailyVolumeUsdCents) {
    return deny(
      'DENY_DAILY_LIMIT',
      `Transfer would exceed UTC daily volume cap (${policy.maxDailyVolumeUsdCents} cents).`,
      selectedRail
    );
  }

  if (budget.effectiveWeeklySpentUsdCents + input.amountUsdCents > policy.maxWeeklyVolumeUsdCents) {
    return deny(
      'DENY_WEEKLY_LIMIT',
      `Transfer would exceed UTC ISO-week volume cap (${policy.maxWeeklyVolumeUsdCents} cents).`,
      selectedRail
    );
  }

  if (input.slippageBps > policy.maxSlippageBps) {
    return deny(
      'DENY_SLIPPAGE_EXCEEDED',
      `Quoted slippage (${input.slippageBps} bps) exceeds maxSlippageBps (${policy.maxSlippageBps} bps).`,
      selectedRail
    );
  }

  if (input.bridgeFeeUsdCents > policy.maxBridgeFeeUsdCents) {
    return deny(
      'DENY_BRIDGE_FEE_EXCEEDED',
      `Quoted bridge fee (${input.bridgeFeeUsdCents} cents) exceeds maxBridgeFeeUsdCents (${policy.maxBridgeFeeUsdCents} cents).`,
      selectedRail
    );
  }

  if (
    input.estimatedNativeGasStroops !== null &&
    BigInt(input.estimatedNativeGasStroops) > BigInt(policy.maxNativeGasStroops)
  ) {
    return deny(
      'DENY_NATIVE_GAS_EXCEEDED',
      `Estimated native gas (${input.estimatedNativeGasStroops}) exceeds maxNativeGasStroops (${policy.maxNativeGasStroops}).`,
      selectedRail
    );
  }

  if (selectedRail === 'cctp' && destSpec.family === 'stellar') {
    const check = input.cctpCheck;
    if (
      !check ||
      !check.mintRecipientMatchesForwarder ||
      !check.destinationCallerMatchesForwarder ||
      !check.hookDataValid
    ) {
      return deny(
        'DENY_CCTP_FORWARDER_INVARIANT',
        'CCTP V2 transfers to Stellar must bind mintRecipient and destinationCaller to CctpForwarder with valid hookData.',
        selectedRail
      );
    }
  }

  if (selectedRail === 'layerzero') {
    const check = input.layerZeroCheck;
    if (!check || !check.pathwayActive) {
      return deny(
        'DENY_LZ_PATHWAY_PAUSED_OR_UNWIRED',
        'LayerZero V2 pathway is paused, unwired, or missing liveness verification.',
        selectedRail
      );
    }
    if (check.hasDeprecatedDvn) {
      return deny(
        'DENY_LZ_DEPRECATED_DVN_CONFIG',
        'LayerZero V2 pathway uses a deprecated DVN configuration.',
        selectedRail
      );
    }
    const minRequiredDvns = Math.max(1, policy.minLayerZeroDvnCount);
    const configuredDvnSet = new Set(
      check.configuredDvns.map((dvn) => normalizeAnyAllowlistAddress(dvn))
    );
    const missingRequiredDvn = policy.requiredLayerZeroDvns.find(
      (reqDvn) => !configuredDvnSet.has(normalizeAnyAllowlistAddress(reqDvn))
    );
    if (
      !isNonNegativeSafeInt(check.activeDvnCount) ||
      check.activeDvnCount < minRequiredDvns ||
      missingRequiredDvn !== undefined
    ) {
      return deny(
        'DENY_LZ_DVN_QUORUM_INSUFFICIENT',
        missingRequiredDvn
          ? `Required LayerZero DVN "${missingRequiredDvn}" is missing from pathway configuration.`
          : `Active LayerZero DVN count (${String(check.activeDvnCount)}) is below required minimum (${minRequiredDvns}).`,
        selectedRail
      );
    }
    if (input.estimatedNativeGasStroops !== null && !check.discoveredWithZeroFloor) {
      return deny(
        'DENY_LZ_DISCOVERY_FLOOR_INVALID',
        'LayerZero V2 pathway discovery must run with minAmountLD = 0 to prove pathway wiring.',
        selectedRail
      );
    }
    if (!check.recipientPrecheckPassed) {
      return deny(
        'DENY_LZ_RECIPIENT_PRECHECK_FAILED',
        'LayerZero V2 destination recipient precheck failed (account, trustline, or strkey invariant).',
        selectedRail
      );
    }
    if (!check.withinRateLimit) {
      return deny(
        'DENY_LZ_RATE_LIMIT_EXCEEDED',
        'LayerZero V2 OFT pathway rate limit would be exceeded by this transfer.',
        selectedRail
      );
    }
  }

  if (selectedRail === 'axelar') {
    const check = input.axelarCheck;
    if (!check || !check.axelarChainNamesValid) {
      return deny(
        'DENY_AXELAR_CHAIN_NAME_INVALID',
        'Axelar source and destination chain names failed registered chain identifier verification.',
        selectedRail
      );
    }
    if (!check.payGasBeforeCallEnforced) {
      return deny(
        'DENY_AXELAR_GAS_ORDERING_INVARIANT',
        'Axelar transfers must enforce pay_gas strictly before call_contract or ITS invocation.',
        selectedRail
      );
    }
    if (!check.withinFlowLimit) {
      return deny(
        'DENY_AXELAR_FLOW_LIMIT_EXCEEDED',
        'Transfer exceeds Axelar ITS flow limit on source or destination chain.',
        selectedRail
      );
    }
    if (
      selectedMode === 'its_transfer' ||
      input.asset === 'ITS_TOKEN' ||
      check.itsTokenId !== undefined
    ) {
      const allowedTokenIds = new Set(
        policy.allowedAxelarItsTokenIds.map((id) => id.trim().toLowerCase()).filter(Boolean)
      );
      const tokenId = check.itsTokenId?.trim().toLowerCase();
      if (allowedTokenIds.size === 0 || !tokenId || !allowedTokenIds.has(tokenId)) {
        return deny(
          'DENY_AXELAR_ITS_TOKEN_UNAPPROVED',
          'Axelar ITS tokenId is missing or not in policy.allowedAxelarItsTokenIds.',
          selectedRail
        );
      }
    }
    if (
      policy.allowedAxelarGmpSources !== undefined &&
      (selectedMode === 'gmp_contract_call' ||
        check.gmpSourceChain !== undefined ||
        check.gmpSourceAddress !== undefined)
    ) {
      const sourceChain = check.gmpSourceChain?.trim();
      const sourceAddress = check.gmpSourceAddress
        ? normalizeAnyAllowlistAddress(check.gmpSourceAddress)
        : undefined;
      const matched =
        sourceChain !== undefined &&
        sourceAddress !== undefined &&
        policy.allowedAxelarGmpSources.some(
          (rule) =>
            rule.sourceChain.trim() === sourceChain &&
            normalizeAnyAllowlistAddress(rule.sourceAddress) === sourceAddress
        );
      if (!matched) {
        return deny(
          'DENY_AXELAR_GMP_SOURCE_UNAPPROVED',
          'Axelar GMP (sourceChain, sourceAddress) pair is not in policy.allowedAxelarGmpSources.',
          selectedRail
        );
      }
    }
  }

  if (input.estimatedNativeGasStroops === null)
    return deny(
      'DENY_SOURCE_ESTIMATE_UNAVAILABLE',
      'The operator has not verified the cost of this transfer.',
      selectedRail
    );
  return {
    allowed: true,
    selectedRail,
    selectedMode,
    requiredAuth: 'passkey_webauthn',
    warnings: railSelection.warnings,
    ...budget,
  };
}

function hasAddedItem(
  currentItems: readonly string[],
  proposedItems: readonly string[],
  normalize: (value: string) => string
): boolean {
  const currentSet = new Set(currentItems.map(normalize));
  for (const item of proposedItems) {
    if (!currentSet.has(normalize(item))) {
      return true;
    }
  }
  return false;
}

export function isPolicyLooseningChange(
  current: TreasuryPolicyConfig | null,
  proposed: TreasuryPolicyConfig
): boolean {
  if (!current) {
    return true;
  }

  if (proposed.environment !== current.environment) {
    return true;
  }

  if (!current.enabled && proposed.enabled) {
    return true;
  }

  if (current.killSwitchEngaged && !proposed.killSwitchEngaged) {
    return true;
  }

  if (current.requireOwnTreasuryDestination && !proposed.requireOwnTreasuryDestination) {
    return true;
  }

  if (
    hasAddedItem(current.allowedRails, proposed.allowedRails, (v) => v) ||
    hasAddedItem(current.allowedChains, proposed.allowedChains, (v) => v) ||
    hasAddedItem(current.allowedAssets, proposed.allowedAssets, (v) => v) ||
    hasAddedItem(
      current.allowedDestinationAddresses,
      proposed.allowedDestinationAddresses,
      normalizeAnyAllowlistAddress
    ) ||
    hasAddedItem(current.allowedAxelarItsTokenIds, proposed.allowedAxelarItsTokenIds, (v) =>
      v.trim().toLowerCase()
    )
  ) {
    return true;
  }

  if (current.allowedAxelarGmpSources !== undefined) {
    if (proposed.allowedAxelarGmpSources === undefined) {
      return true;
    }
    const currentSources = new Set(
      current.allowedAxelarGmpSources.map(
        (rule) => `${rule.sourceChain.trim()}|${normalizeAnyAllowlistAddress(rule.sourceAddress)}`
      )
    );
    for (const rule of proposed.allowedAxelarGmpSources) {
      const key = `${rule.sourceChain.trim()}|${normalizeAnyAllowlistAddress(rule.sourceAddress)}`;
      if (!currentSources.has(key)) {
        return true;
      }
    }
  }

  if (
    !isNonNegativeSafeInt(proposed.maxSingleTransferUsdCents) ||
    !isNonNegativeSafeInt(proposed.maxDailyVolumeUsdCents) ||
    !isNonNegativeSafeInt(proposed.maxWeeklyVolumeUsdCents) ||
    !isNonNegativeSafeInt(proposed.maxSlippageBps) ||
    !isNonNegativeSafeInt(proposed.maxBridgeFeeUsdCents) ||
    !isNonNegativeSafeInt(proposed.cooldownSeconds) ||
    !isNonNegativeSafeInt(proposed.minLayerZeroDvnCount) ||
    !UNSIGNED_INT_RE.test(current.maxNativeGasStroops) ||
    !UNSIGNED_INT_RE.test(proposed.maxNativeGasStroops)
  ) {
    return true;
  }

  if (
    proposed.maxSingleTransferUsdCents > current.maxSingleTransferUsdCents ||
    proposed.maxDailyVolumeUsdCents > current.maxDailyVolumeUsdCents ||
    proposed.maxWeeklyVolumeUsdCents > current.maxWeeklyVolumeUsdCents ||
    proposed.maxSlippageBps > current.maxSlippageBps ||
    proposed.maxBridgeFeeUsdCents > current.maxBridgeFeeUsdCents ||
    BigInt(proposed.maxNativeGasStroops) > BigInt(current.maxNativeGasStroops)
  ) {
    return true;
  }

  if (
    proposed.cooldownSeconds < current.cooldownSeconds ||
    proposed.minLayerZeroDvnCount < current.minLayerZeroDvnCount
  ) {
    return true;
  }

  const proposedRequiredDvns = new Set(
    proposed.requiredLayerZeroDvns.map(normalizeAnyAllowlistAddress)
  );
  for (const requiredDvn of current.requiredLayerZeroDvns) {
    if (!proposedRequiredDvns.has(normalizeAnyAllowlistAddress(requiredDvn))) {
      return true;
    }
  }

  return false;
}

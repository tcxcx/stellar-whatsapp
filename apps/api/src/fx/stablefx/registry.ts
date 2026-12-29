export type ArcChainId = 5042002 | 5042;
type EvmAddress = `0x${string}`;

export const ARC_PERMIT2_ADDRESS: EvmAddress = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
export const ARC_TESTNET_FX_ESCROW: EvmAddress = '0xd68256f4D69C6BbEcB873D8588AE0Dc6B8E22E10';
export const ARC_MAINNET_FX_ESCROW: EvmAddress = '0xe2E5F173576B513d994073CCbDaCBE027d43DFe6';

export interface ArcFxAsset {
  readonly contractSymbol?: string;
  readonly symbol: string;
  readonly address: EvmAddress;
  readonly decimals: number;
  readonly currency: string;
}

const CANONICAL_ARC_TESTNET_SEEDS = [
  {
    symbol: 'USDC',
    address: '0x3600000000000000000000000000000000000000',
    decimals: 6,
    currency: 'USD',
  },
  {
    symbol: 'EURC',
    address: '0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a',
    decimals: 6,
    currency: 'EUR',
  },
  {
    symbol: 'EURAU',
    address: '0xEE71C05494349c0347eBB35068e908C3F5E2fa21',
    decimals: 6,
    currency: 'EUR',
  },
  {
    symbol: 'GBPA',
    address: '0xa42e82b5D25E84d107Cd8549CA432ef489CbaD32',
    decimals: 6,
    currency: 'GBP',
  },
  {
    symbol: 'AUDD',
    address: '0x6856556931795072899f83493B1253133A15b04b',
    decimals: 6,
    currency: 'AUD',
  },
  {
    symbol: 'AUDF',
    address: '0xd2a530170D71a9Cfe1651Fb468E2B98F7Ed7456b',
    decimals: 6,
    currency: 'AUD',
  },
  {
    symbol: 'CHFAU',
    contractSymbol: 'devCHFAU',
    address: '0x74ef206336F87843485E5f3fdaEA13ba4ec309E7',
    decimals: 6,
    currency: 'CHF',
  },
  {
    symbol: 'QCAD',
    address: '0x23d7CFFd0876f3ABb6B074287ba2aeefBc83825d',
    decimals: 6,
    currency: 'CAD',
  },
  {
    symbol: 'MXNB',
    address: '0x836F73Fbc370A9329Ba4957E47912DfDBA6BA461',
    decimals: 6,
    currency: 'MXN',
  },
  {
    symbol: 'SEKAU',
    contractSymbol: 'devSEKAU',
    address: '0xD35141583f374d401fee1BFdDc35910E1D33a588',
    decimals: 6,
    currency: 'SEK',
  },
  {
    symbol: 'JPYC',
    address: '0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29',
    decimals: 18,
    currency: 'JPY',
  },
  {
    symbol: 'BRLA',
    address: '0x8629020763F6239643a02e664a25BF4AD7787254',
    decimals: 18,
    currency: 'BRL',
  },
  {
    symbol: 'KRW1',
    contractSymbol: 'tKRW1',
    address: '0xC5bD9EBB09446F5F94E3b3D899072fC2eC5d3a1a',
    decimals: 18,
    currency: 'KRW',
  },
  {
    symbol: 'ZARU',
    address: '0x47b025D6002234a5038bCD94767bd82b27C2b96F',
    decimals: 18,
    currency: 'ZAR',
  },
] as const satisfies readonly ArcFxAsset[];

const CANONICAL_ARC_MAINNET_SEEDS = [
  {
    symbol: 'USDC',
    address: '0x3600000000000000000000000000000000000000',
    decimals: 6,
    currency: 'USD',
  },
  {
    symbol: 'EURC',
    address: '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1',
    decimals: 6,
    currency: 'EUR',
  },
  {
    symbol: 'KRW1',
    address: '0x303dBB88BA14626c7a927E983b73267C575315f7',
    decimals: 18,
    currency: 'KRW',
  },
  {
    symbol: 'WARS',
    address: '0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D',
    decimals: 18,
    currency: 'ARS',
  },
  {
    symbol: 'WBRL',
    address: '0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0',
    decimals: 18,
    currency: 'BRL',
  },
  {
    symbol: 'WMXN',
    address: '0x337E7456B420bD3481e7FA61fA9850343d610d34',
    decimals: 18,
    currency: 'MXN',
  },
  {
    symbol: 'WCOP',
    address: '0x8a1D45e102e886510e891d2Ec656a708991e2D76',
    decimals: 18,
    currency: 'COP',
  },
  {
    symbol: 'WPEN',
    address: '0x4F34c8b3b5FB6D98Da888F0feA543d4d9C9F2eBE',
    decimals: 18,
    currency: 'PEN',
  },
  {
    symbol: 'WCLP',
    address: '0x61D450a098b6a7f69fC4b98CE68198fe59768651',
    decimals: 18,
    currency: 'CLP',
  },
  {
    symbol: 'WUYU',
    address: '0x0b16F64948468A54aB3736A5Da1A8eB83d46D602',
    decimals: 18,
    currency: 'UYU',
  },
  {
    symbol: 'CADD',
    address: '0x24Bf8ae7B8E073d766A3509C25b45a6Ad30e9046',
    decimals: 18,
    currency: 'CAD',
  },
  {
    symbol: 'CHFAU',
    address: '0xc6df1B92a6ae61a27059C41e541A91CE8DCb1605',
    decimals: 6,
    currency: 'CHF',
  },
  {
    symbol: 'SEKAU',
    address: '0xf8524b5AB17d5eca2F78abE8377ceFfD323b1dc1',
    decimals: 6,
    currency: 'SEK',
  },
  {
    symbol: 'AUDF',
    address: '0xd2a530170D71a9Cfe1651Fb468E2B98F7Ed7456b',
    decimals: 6,
    currency: 'AUD',
  },
  {
    symbol: 'GBPA',
    address: '0xbBe6aAB0Ed76e90AeA0d1cd978EC231c8AdCDF8b',
    decimals: 6,
    currency: 'GBP',
  },
  {
    symbol: 'EURAU',
    address: '0x4933A85b5b5466Fbaf179F72D3DE273c287EC2c2',
    decimals: 6,
    currency: 'EUR',
  },
  {
    symbol: 'CIRBTC',
    address: '0x171A4217b86A807A64eB94757Db6849fb4bDbAA0',
    decimals: 8,
    currency: 'BTC',
  },
] as const satisfies readonly ArcFxAsset[];

const contracts = [...CANONICAL_ARC_MAINNET_SEEDS, ...CANONICAL_ARC_TESTNET_SEEDS] as const;

const stablecoins: ReadonlySet<string> = new Set(
  contracts.filter((asset) => asset.currency !== 'BTC').map((asset) => asset.symbol)
);
export function isStableFxAsset(symbol: string) {
  return stablecoins.has(symbol);
}

/**
 * Where Arc logs the transfers of a token, and the decimals of the amounts there. Every dollar
 * movement is logged at a system address, plain sends included. The dollar contract logs a second
 * copy of some of them, so a reader must follow this address and not both.
 * https://docs.arc.io/arc/references/usdc-system-events.md
 */
export function arcTransferLog({ symbol, address, decimals }: ArcFxAsset) {
  return symbol === 'USDC'
    ? { address: '0xfffffffffffffffffffffffffffffffffffffffe', decimals: 18 }
    : { address: address.toLowerCase(), decimals };
}

/** The tokens a second account can hold, by Arc network. */
export function getCanonicalArcRegistry(chainId: ArcChainId) {
  const assetList: readonly ArcFxAsset[] =
    chainId === 5042 ? CANONICAL_ARC_MAINNET_SEEDS : CANONICAL_ARC_TESTNET_SEEDS;
  const assets: Readonly<Record<string, ArcFxAsset>> = Object.fromEntries(
    assetList.map((asset) => [asset.symbol, asset])
  );
  return { assets, assetList };
}

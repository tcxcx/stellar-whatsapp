export type EvmWalletEngine = 'circle-msca' | 'safe-v1.4.1-passkey';
export type EvmSupportedNetwork =
  | 'arc-testnet'
  | 'arc-mainnet'
  | 'avalanche-fuji'
  | 'avalanche-mainnet';

export const ERC20_TRANSFER_EVENT_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef' as const;

export const EVM_PINNED_CONTRACTS = {
  entryPointV07: '0x0000000071727De22E5E9d8BAf0edAc6f37da032',
  rip7212Precompile: '0x0000000000000000000000000000000000000100',
  circleMsca: {
    factory: '0x0000000DF7E6c9Dc387cAFc5eCBfa6c3a6179AdD',
    pluginManager: '0x00000005e69188224e4dEeF607801916DC0936d5',
    weightedWebauthnMultisigPlugin: '0x0000000C984AFf541D6cE86Bb697e68ec57873C8',
    weightedWebauthnManifestHash:
      '0xa043327d77a74c1c55cfa799284b831fe09535a88b9f5fa4173d334e5ba0fd91',
    addressBookPlugin: '0x0000000d81083B16EA76dfab46B0315B0eDBF3d0',
    addressBookManifestHash: '0x9d177c1c9573b10436b693b7a49f0face36b677c1606a2c579bba1415be349d8',
    bufiSessionKeyPlugin: '0xBd607dBAC82CF1351C352FB65fC29dE9D0095339',
    bufiSessionKeyPluginSuperseded: '0x28504B34871Aa5a00269a960A9390187cbB5c070',
    proxyRuntimeCodeHash: '0xdc545aecaebc660c48db5d60ecad89617c6f9146f5b1ccb8e4085e444b09a19f',
  },
  safe: {
    safeL2V141: '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762',
    safeProxyFactoryV141: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67',
    safe4337ModuleV030: '0x75cf11467937ce3F2f357CE24ffc3DBF8fD5c226',
    safeModuleSetupV030: '0x2dd68b007B46fBe91B9A7c3EDa5A7a1063cB5b47',
    safeWebAuthnSignerFactoryV021: '0x1d31F259eE307358a26dFb23EB365939E8641195',
    safeWebAuthnSharedSignerV021: '0x94a4F6affBd8975951142c3999aEAB7ecee555c2',
    daimoP256Verifier: '0xc2b78104907F722DABAc4C69f826a522B2754De4',
    pimlicoSafeP256Verifier: '0xA86e0054C51E4894D88762a017ECc5E5235f5DBA',
  },
  cctpV2: {
    irisMainnetUrl: 'https://iris-api.circle.com',
    irisSandboxUrl: 'https://iris-api-sandbox.circle.com',
    domains: {
      'avalanche-mainnet': 1,
      'avalanche-fuji': 1,
      'arc-mainnet': 26,
      'arc-testnet': 26,
      'stellar-mainnet': 27,
      'stellar-testnet': 27,
    },
    evmMainnet: {
      tokenMessengerV2: '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d',
      messageTransmitterV2: '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64',
    },
    evmTestnet: {
      tokenMessengerV2: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
      messageTransmitterV2: '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275',
    },
    stellarMainnet: {
      tokenMessengerMinter: 'CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL',
      messageTransmitter: 'CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV',
      cctpForwarder: 'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T',
    },
    stellarTestnet: {
      tokenMessengerMinter: 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP',
      messageTransmitter: 'CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY',
      cctpForwarder: 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
    },
  },
  networks: {
    'arc-testnet': {
      chainId: 5042002,
      cctpDomain: 26,
      rpcUrl: 'https://rpc.testnet.arc.io',
      explorerTxBaseUrl: 'https://explorer.testnet.arc.io/tx/',
      nativeGasToken: 'USDC',
      nativeGasDecimals: 18,
      usdcAddress: '0x3600000000000000000000000000000000000000',
      eurcAddress: '0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a',
      pimlicoBundlerUrl: 'https://public.pimlico.io/v2/5042002/rpc',
      testnet: true,
    },
    'arc-mainnet': {
      chainId: 5042,
      cctpDomain: 26,
      rpcUrl: 'https://rpc.mainnet.arc.io',
      explorerTxBaseUrl: 'https://explorer.arc.io/tx/',
      nativeGasToken: 'USDC',
      nativeGasDecimals: 18,
      usdcAddress: '0x3600000000000000000000000000000000000000',
      eurcAddress: '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1',
      pimlicoBundlerUrl: 'https://public.pimlico.io/v2/5042/rpc',
      testnet: false,
    },
    'avalanche-fuji': {
      chainId: 43113,
      cctpDomain: 1,
      rpcUrl: 'https://api.avax-test.network/ext/bc/C/rpc',
      explorerTxBaseUrl: 'https://testnet.snowtrace.io/tx/',
      nativeGasToken: 'AVAX',
      nativeGasDecimals: 18,
      usdcAddress: '0x5425890298aed601595a70ab815c96711a31bc65',
      pimlicoBundlerUrl: 'https://public.pimlico.io/v2/43113/rpc',
      testnet: true,
    },
    'avalanche-mainnet': {
      chainId: 43114,
      cctpDomain: 1,
      rpcUrl: 'https://api.avax.network/ext/bc/C/rpc',
      explorerTxBaseUrl: 'https://snowtrace.io/tx/',
      nativeGasToken: 'AVAX',
      nativeGasDecimals: 18,
      usdcAddress: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E',
      pimlicoBundlerUrl: 'https://public.pimlico.io/v2/43114/rpc',
      testnet: false,
    },
  },
} as const;

export function assertSafeEvmConfiguration(input: {
  readonly engine: EvmWalletEngine;
  readonly useErc7579Launchpad?: boolean;
  readonly sessionKeyPluginAddress?: string;
}): void {
  if (input.engine === 'safe-v1.4.1-passkey' && input.useErc7579Launchpad) {
    throw new Error(
      'SECURITY_BLOCK: Safe WebAuthnSharedSigner with ERC-7579 launchpad collides counterfactual addresses (permissionless.js PR #583) and lacks Safe7579 deployment on Arc.'
    );
  }
  if (
    input.sessionKeyPluginAddress &&
    input.sessionKeyPluginAddress.toLowerCase() ===
      EVM_PINNED_CONTRACTS.circleMsca.bufiSessionKeyPluginSuperseded.toLowerCase()
  ) {
    throw new Error(
      'SECURITY_BLOCK: Superseded pre-fix BufiSessionKeyPlugin (0x28504B34...) is blocked; use 0xBd607dBAC82CF1351C352FB65fC29dE9D0095339.'
    );
  }
}

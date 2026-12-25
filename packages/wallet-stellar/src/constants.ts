export type StellarNetwork = 'stellar-testnet' | 'stellar-mainnet';

export const STELLAR_PINNED_CONTRACTS = {
  ozAccountsVersion: '0.8.0',
  smartAccountKitVersion: '0.11.1',
  authDigestScheme: 'preimage-v1',
  accountWasmHashV080: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  accountWasmHashV073UpgradeOnly:
    '203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f',
  rejectedVulnerableWasmHashes: [
    '1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a',
    '8537b8166c0078440a5324c12f6db48d6340d157c306a54c5ea81405abcc2611',
    '0c0a264d4cc0b3e79b8533e2a2e1f0ed21501a5a3f9f2455d2f18c232940b865',
    '19868df3653d427cafa1c30bdb6cec1ca5c8c815eeabab8a8bae6d83efb1fedd',
    'b62f62217ff256d557513793e9e44317b25b14401a8a6b6149a04d38d72d6c7c',
    'c5509dfa5f022deb8ae621f073adac5fd788feca0b24d15b5f392ab22c2ff222',
  ],
  sharedDeployerAddress: 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N',
  testnet: {
    networkPassphrase: 'Test SDF Network ; September 2015',
    horizonUrl: 'https://horizon-testnet.stellar.org',
    sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
    explorerTxBaseUrl: 'https://stellar.expert/explorer/testnet/tx/',
    webAuthnVerifier: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
    webAuthnVerifierWasmHash: 'e63a030d0f1a1481e36059a4837c433083b33e704c1f9625b7314795b6d72b76',
    ed25519Verifier: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
    thresholdPolicy: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
    weightedPolicy: 'CDBYLFLUNPAYGE3AHZSMB4TFWECFCCHX6CJFMFO6HRPKK2W5PFU2LCKE',
    spendingLimitPolicy: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
    spendingLimitPolicyWasmHash: '9bc17db0a804d6c82231a268c43bac1413650ea92cac0022e0d0a3b66ddc8189',
    usdcSac: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
    usdcClassicIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    xlmSac: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    cctpDomain: 27,
    tokenMessengerMinter: 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP',
    messageTransmitter: 'CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY',
    cctpForwarder: 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
  },
  mainnet: {
    networkPassphrase: 'Public Global Stellar Network ; September 2015',
    horizonUrl: 'https://horizon.stellar.org',
    sorobanRpcUrl: 'https://soroban-mainnet.stellar.org',
    explorerTxBaseUrl: 'https://stellar.expert/explorer/public/tx/',
    webAuthnVerifier: 'CB7HENHJ7NF34I5FFXQK7D5I3WWQRGB5O5XO77D3NXMT7LM7LOKRQ5YR',
    ed25519Verifier: 'CBOOZV2BK5OETGL4Q4KGEBESPRLJFN7DOFWDT7OZGLD7EQEZUVOWUEMC',
    thresholdPolicy: 'CA5YFFXY2ZKR3676EYNKEH6T7QEMWVGGPV7J2POZ27FNHCQGFKD6AIEN',
    weightedPolicy: 'CD4U2LCISSOJ4JL3OKQDD7F732D67BG3CGHIOSTPWKUNLCYKE4G4MFOT',
    spendingLimitPolicy: 'CDB2CVES2QMAL73US4EEAM43B4V3MBEP4K6I2UM7XZ25O4GGQE5CY3UG',
    usdcSac: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
    usdcClassicIssuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    xlmSac: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA',
    cctpDomain: 27,
    tokenMessengerMinter: 'CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL',
    messageTransmitter: 'CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV',
    cctpForwarder: 'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T',
  },
} as const;

export const MAX_RESOURCE_FEE_STROOPS = 1_000_000n;
export const MAX_REL_RESOURCE_FEE_STROOPS = MAX_RESOURCE_FEE_STROOPS;
export const STELLAR_USDC_DECIMALS = 7 as const;

export const ALLOWED_ACCOUNT_WASM_HASHES = [STELLAR_PINNED_CONTRACTS.accountWasmHashV080] as const;

export const ALLOWED_TOKEN_CONTRACT_IDS = {
  'stellar-testnet': [STELLAR_PINNED_CONTRACTS.testnet.usdcSac] as const,
  'stellar-mainnet': [STELLAR_PINNED_CONTRACTS.mainnet.usdcSac] as const,
} as const;

export function getStellarNetworkContracts(network: StellarNetwork) {
  return network === 'stellar-testnet'
    ? STELLAR_PINNED_CONTRACTS.testnet
    : STELLAR_PINNED_CONTRACTS.mainnet;
}

export function assertApprovedAccountWasmHash(wasmHash: string): void {
  const normalized = wasmHash.trim().toLowerCase();
  if (
    (STELLAR_PINNED_CONTRACTS.rejectedVulnerableWasmHashes as readonly string[]).includes(
      normalized
    )
  ) {
    throw new Error(
      `SECURITY_BLOCK: Stellar smart account WASM hash "${normalized}" is known-vulnerable (GHSA-jpg9-m7w4-c7wc or legacy passkey-kit).`
    );
  }
  if (!(ALLOWED_ACCOUNT_WASM_HASHES as readonly string[]).includes(normalized)) {
    throw new Error(
      `SECURITY_BLOCK: Unapproved Stellar smart account WASM hash "${normalized}". Expected OZ v0.8.0 "${STELLAR_PINNED_CONTRACTS.accountWasmHashV080}".`
    );
  }
}

export function assertAdminRuleSurvival(input: {
  readonly remainingDefaultAdminRules: number;
  readonly remainingActiveAdminSigners: number;
}): void {
  if (input.remainingDefaultAdminRules < 1 || input.remainingActiveAdminSigners < 1) {
    throw new Error(
      'LOCKOUT_BLOCKED: OpenZeppelin stellar-accounts v0.8.0 does not prevent deleting the last admin rule on-chain; at least 1 active Default admin rule and signer must survive.'
    );
  }
}

export function assertSafeSessionRuleRemoval(functionName: string): void {
  if (functionName.trim() === 'remove_policy') {
    throw new Error(
      'SECURITY_BLOCK: Scoped session rule revocation must call remove_context_rule, never remove_policy.'
    );
  }
}

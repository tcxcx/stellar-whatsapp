import type {
  ChannelsFuncAuthRequest,
  ChannelsGetTransactionRequest,
  ChannelsTransactionResponse,
  ChannelsXdrRequest,
} from '@openzeppelin/relayer-plugin-channels/dist/client';
import {
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  rpc,
  scValToNative,
  type Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  ALLOWED_TOKEN_CONTRACT_IDS,
  assertApprovedAccountWasmHash,
  assertSafeSessionRuleRemoval,
  BLEND_V2_REQUEST_TYPE,
  findPinnedStellarYieldVault,
  getStellarNetworkContracts,
  STELLAR_ENVELOPE_SECONDS,
  STELLAR_PINNED_CONTRACTS,
  type StellarNetwork,
  type StellarYieldVaultDescriptor,
} from './constants';
import { parseStellarExchangeCall } from './exchange';
import {
  assembleSorobanSubmission,
  maxResourceFeeStroops,
  stellarInvocationHash,
  stellarEnvelopeInvocation,
  type BeforeStellarBroadcast,
  bytesToHex,
  type RelayerSubmissionResult,
  stellarSubmissionReceipt,
  type StellarBroadcastLimit,
  type StellarSubmissionReceipt,
  stellarTransactionHash,
} from './submission';
import { type FeePayerDatabase, sendInTurn } from './fee-payer-turns';
import { pause, type Wait } from './stellar-rpc';

export {
  stellarReceiptAccounts,
  stellarEnvelopeDetails,
  stellarEnvelopeInvocation,
  type BeforeStellarBroadcast,
  type StellarBroadcastLimit,
} from './submission';
export type { RelayerSubmissionResult, StellarSubmissionReceipt } from './submission';

export interface StellarRelayerProxy {
  submitSorobanAuth(input: {
    readonly beforeBroadcast?: BeforeStellarBroadcast;
    readonly network: StellarNetwork;
    readonly contractAddress: string;
    readonly intentHash: string;
    readonly unsignedPayload: string;
    readonly recipientMemo?: string;
    readonly authMethod: 'passkey_webauthn' | 'scoped_session_key';
    readonly funcXdr?: string;
    readonly authXdrs?: readonly string[];
    readonly estimatedResourceFeeStroops?: bigint;
  }): Promise<RelayerSubmissionResult>;
  submitHostFunction?(input: SubmitRelayerHostFunctionInput): Promise<RelayerSubmissionResult>;
}

export const DEFAULT_OZ_CHANNELS_TESTNET_URL = 'https://channels.openzeppelin.com/testnet';

export interface StellarRelayerEnv {
  readonly OZ_CHANNELS_API_KEY?: string;
  readonly CHANNELS_API_KEY?: string;
  readonly OZ_CHANNELS_BASE_URL?: string;
  readonly OZ_CHANNELS_PLUGIN_ID?: string;
  readonly STELLAR_SPONSOR_SECRET?: string;
  readonly STELLAR_SOROBAN_RPC_URL?: string;
  readonly STELLAR_ALLOW_CCTP_CONTRACTS?: string;
  readonly DB?: FeePayerDatabase;
}

export interface ValidateRelayerHostFunctionInput {
  readonly network: StellarNetwork;
  readonly funcXdrBase64: string;
  readonly estimatedResourceFeeStroops: bigint;
  readonly allowedSmartAccountAddress?: string;
  readonly allowCctpContracts?: boolean;
}

export type ValidatedRelayerHostFunction =
  | { readonly kind: 'create_contract_v2'; readonly wasmHash: string }
  | {
      readonly kind: 'invoke_contract';
      readonly contractAddress: string;
      readonly functionName: string;
    };

export interface ChannelsClientLike {
  submitSorobanTransaction(request: ChannelsFuncAuthRequest): Promise<ChannelsTransactionResponse>;
  submitTransaction?(request: ChannelsXdrRequest): Promise<ChannelsTransactionResponse>;
  getTransaction?(request: ChannelsGetTransactionRequest): Promise<ChannelsTransactionResponse>;
}

export interface SubmitRelayerHostFunctionInput {
  readonly beforeBroadcast?: BeforeStellarBroadcast;
  readonly recipientMemo?: string;
  readonly network: StellarNetwork;
  readonly funcXdr: string;
  readonly authXdrs: readonly string[];
  readonly estimatedResourceFeeStroops: bigint;
  readonly allowedSmartAccountAddress?: string;
  readonly allowCctpContracts?: boolean;
  readonly fundRelayerId?: string;
}

export interface OpenZeppelinChannelsRelayerProxyConfig {
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly pluginId?: string;
  readonly apiKeyHeader?: string;
  readonly timeoutMs?: number;
  readonly allowCctpContracts?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly channelsClient?: ChannelsClientLike;
}

export interface OpenZeppelinChannelsRelayerProxy extends StellarRelayerProxy {
  submitHostFunction(input: SubmitRelayerHostFunctionInput): Promise<StellarSubmissionReceipt>;
  /** The envelope hash of a job the relay accepted earlier, once it has built the envelope. */
  findTransactionHash(transactionId: string): Promise<string | undefined>;
}

type StellarNode = Pick<rpc.Server, 'getAccount' | 'simulateTransaction' | 'sendTransaction'>;

export interface SorobanRpcRelayerProxyConfig {
  readonly feePayerSecret: string;
  readonly rpcUrl?: string;
  readonly allowCctpContracts?: boolean;
  readonly timeoutSeconds?: number;
  readonly rpcServer?: StellarNode;
  /** Shared by everything that sends from this fee payer. */
  readonly db?: FeePayerDatabase;
  readonly wait?: Wait;
}

export interface SorobanRpcRelayerProxy extends StellarRelayerProxy {
  readonly feePayerPublicKey: string;
  submitHostFunction(input: SubmitRelayerHostFunctionInput): Promise<StellarSubmissionReceipt>;
}

function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return url.slice(0, end);
}

function assertNoMuxedContractScVal(val: xdr.ScVal): void {
  if (val.type === 'scvAddress') {
    if (val.address.type === 'scAddressTypeMuxedContract') {
      throw new Error(
        'SECURITY_BLOCK: CAP-84 muxed contract (W...) addresses are rejected by relayer policy.'
      );
    }
    return;
  }
  if (val.type === 'scvVec') {
    for (const item of val.vec ?? []) {
      assertNoMuxedContractScVal(item);
    }
    return;
  }
  if (val.type === 'scvMap') {
    for (const entry of val.map ?? []) {
      assertNoMuxedContractScVal(entry.key);
      assertNoMuxedContractScVal(entry.val);
    }
  }
}

function assertPasskeySpendingRule(
  args: readonly xdr.ScVal[],
  net: ReturnType<typeof getStellarNetworkContracts>
): void {
  const signers = args[3]?.type === 'scvVec' ? args[3].vec : null;
  const signer = signers?.[0]?.type === 'scvVec' ? signers[0].vec : null;
  const policies = args[4]?.type === 'scvMap' ? args[4].map : null;
  const policy = policies?.[0];
  if (
    args.length !== 5 ||
    signers?.length !== 1 ||
    signer?.length !== 3 ||
    signer[0]?.type !== 'scvSymbol' ||
    signer[0].sym.toString() !== 'External' ||
    signer[1]?.type !== 'scvAddress' ||
    Address.fromScAddress(signer[1].address).toString() !== net.webAuthnVerifier ||
    signer[2]?.type !== 'scvBytes' ||
    policies?.length !== 1 ||
    policy?.key.type !== 'scvAddress' ||
    Address.fromScAddress(policy.key.address).toString() !== net.spendingLimitPolicy ||
    policy.val.type !== 'scvMap'
  ) {
    throw new Error('SECURITY_BLOCK: Only passkey spending rules can be added.');
  }
}

function parseBlendV2PartyAddress(val: xdr.ScVal | undefined, field: string): string {
  if (
    !val ||
    val.type !== 'scvAddress' ||
    (val.address.type !== 'scAddressTypeContract' && val.address.type !== 'scAddressTypeAccount')
  ) {
    throw new Error(
      `SECURITY_BLOCK: Blend v2 submit "${field}" must be a Soroban account or contract address.`
    );
  }
  return Address.fromScAddress(val.address).toString();
}

function assertValidBlendV2SubmitArgs(
  invoke: xdr.InvokeContractArgs,
  pinnedVault: StellarYieldVaultDescriptor,
  allowedSmartAccountAddress?: string
): void {
  if (invoke.args.length !== 4) {
    throw new Error(
      `SECURITY_BLOCK: Blend v2 submit expects 4 arguments (got ${invoke.args.length}).`
    );
  }

  const [fromArg, spenderArg, toArg, requestsArg] = invoke.args;
  const fromAddress = parseBlendV2PartyAddress(fromArg, 'from');
  const spenderAddress = parseBlendV2PartyAddress(spenderArg, 'spender');
  const toAddress = parseBlendV2PartyAddress(toArg, 'to');

  if (fromAddress !== spenderAddress || fromAddress !== toAddress) {
    throw new Error(
      'SECURITY_BLOCK: Blend v2 submit requires identical from, spender, and to addresses.'
    );
  }
  if (allowedSmartAccountAddress && fromAddress !== allowedSmartAccountAddress) {
    throw new Error(
      `SECURITY_BLOCK: Blend v2 submit address "${fromAddress}" does not match allowed smart account "${allowedSmartAccountAddress}".`
    );
  }

  if (!requestsArg || requestsArg.type !== 'scvVec') {
    throw new Error('SECURITY_BLOCK: Blend v2 submit requests argument must be a Vec<Request>.');
  }
  const requests = requestsArg.vec ?? [];
  if (requests.length !== 1) {
    throw new Error(
      `SECURITY_BLOCK: Blend v2 submit requires exactly 1 request (got ${requests.length}).`
    );
  }

  const request = requests[0];
  if (!request || request.type !== 'scvMap') {
    throw new Error('SECURITY_BLOCK: Blend v2 Request must be a Soroban map struct.');
  }
  const entries = request.map ?? [];
  if (entries.length !== 3) {
    throw new Error(
      `SECURITY_BLOCK: Blend v2 Request must contain exactly 3 fields (got ${entries.length}).`
    );
  }

  const fields = new Map<string, xdr.ScVal>();
  for (const entry of entries) {
    if (entry.key.type !== 'scvSymbol') {
      throw new Error('SECURITY_BLOCK: Blend v2 Request keys must be Soroban symbols.');
    }
    const keyName = entry.key.sym.toString();
    if (fields.has(keyName)) {
      throw new Error(`SECURITY_BLOCK: Duplicate key "${keyName}" in Blend v2 Request.`);
    }
    fields.set(keyName, entry.val);
  }

  const addressVal = fields.get('address');
  const amountVal = fields.get('amount');
  const requestTypeVal = fields.get('request_type');
  if (!addressVal || !amountVal || !requestTypeVal || fields.size !== 3) {
    throw new Error(
      'SECURITY_BLOCK: Blend v2 Request must contain exact keys address, amount, and request_type.'
    );
  }

  if (addressVal.type !== 'scvAddress' || addressVal.address.type !== 'scAddressTypeContract') {
    throw new Error('SECURITY_BLOCK: Blend v2 Request address must be a contract address.');
  }
  const assetAddress = Address.fromScAddress(addressVal.address).toString();
  if (assetAddress !== pinnedVault.assetContractId) {
    throw new Error(
      `SECURITY_BLOCK: Blend v2 Request asset "${assetAddress}" is rejected; expected "${pinnedVault.assetContractId}".`
    );
  }

  if (amountVal.type !== 'scvI128') {
    throw new Error('SECURITY_BLOCK: Blend v2 Request amount must be an i128.');
  }
  const decodedAmount: unknown = scValToNative(amountVal);
  if (typeof decodedAmount !== 'bigint' || decodedAmount <= 0n) {
    throw new Error('SECURITY_BLOCK: Blend v2 Request amount must be strictly positive.');
  }

  if (requestTypeVal.type !== 'scvU32') {
    throw new Error('SECURITY_BLOCK: Blend v2 Request request_type must be a u32.');
  }
  const requestType = requestTypeVal.u32;
  if (
    requestType !== BLEND_V2_REQUEST_TYPE.supply &&
    requestType !== BLEND_V2_REQUEST_TYPE.withdraw
  ) {
    throw new Error(
      `SECURITY_BLOCK: Blend v2 Request request_type ${requestType} is rejected; only Supply (0) and Withdraw (1) are allowed.`
    );
  }
}

export function validateRelayerHostFunction(
  input: ValidateRelayerHostFunctionInput
): ValidatedRelayerHostFunction {
  let hostFunction: xdr.HostFunction;
  try {
    hostFunction = xdr.HostFunction.fromXdr(input.funcXdrBase64, 'base64');
  } catch {
    throw new Error('SECURITY_BLOCK: Invalid Soroban HostFunction base64 XDR.');
  }

  const ceiling = maxResourceFeeStroops(hostFunction);
  if (input.estimatedResourceFeeStroops < 0n || input.estimatedResourceFeeStroops > ceiling) {
    throw new Error(
      `SECURITY_BLOCK: Estimated resource fee ${input.estimatedResourceFeeStroops.toString()} stroops exceeds MAX_RESOURCE_FEE_STROOPS (${ceiling.toString()}).`
    );
  }

  if (hostFunction.type === 'hostFunctionTypeCreateContractV2') {
    const create = hostFunction.createContractV2;
    if (create.contractIdPreimage.type !== 'contractIdPreimageFromAddress') {
      throw new Error(
        'SECURITY_BLOCK: Relayer only allows CreateContractV2 with contractIdPreimageFromAddress.'
      );
    }
    if (create.contractIdPreimage.fromAddress.address.type === 'scAddressTypeMuxedContract') {
      throw new Error('SECURITY_BLOCK: CAP-84 muxed contract (W...) deployer address is rejected.');
    }
    const executable = create.executable;
    if (executable.type !== 'contractExecutableWasm') {
      throw new Error(
        'SECURITY_BLOCK: Relayer only permits CreateContractV2 with a pinned WASM executable.'
      );
    }
    const wasmHash = bytesToHex(executable.wasmHash.toBytes());
    assertApprovedAccountWasmHash(wasmHash);
    for (const arg of create.constructorArgs) {
      assertNoMuxedContractScVal(arg);
    }
    return { kind: 'create_contract_v2', wasmHash };
  }

  if (hostFunction.type === 'hostFunctionTypeInvokeContract') {
    const invoke = hostFunction.invokeContract;
    const functionName = invoke.functionName.toString();
    assertSafeSessionRuleRemoval(functionName);

    if (invoke.contractAddress.type === 'scAddressTypeMuxedContract') {
      throw new Error(
        'SECURITY_BLOCK: CAP-84 muxed contract (W...) targets are rejected by relayer policy.'
      );
    }
    if (invoke.contractAddress.type !== 'scAddressTypeContract') {
      throw new Error(
        `SECURITY_BLOCK: Contract invocation target must be a C... contract address (got "${invoke.contractAddress.type}").`
      );
    }

    for (const arg of invoke.args) {
      assertNoMuxedContractScVal(arg);
    }

    const contractAddress = Address.fromScAddress(invoke.contractAddress).toString();
    const net = getStellarNetworkContracts(input.network);
    const allowedTokens = ALLOWED_TOKEN_CONTRACT_IDS[input.network] as readonly string[];

    if (allowedTokens.includes(contractAddress) && functionName === 'transfer') {
      return { kind: 'invoke_contract', contractAddress, functionName };
    }

    if (
      input.allowedSmartAccountAddress &&
      contractAddress === input.allowedSmartAccountAddress &&
      (functionName === 'remove_context_rule' || functionName === 'add_context_rule')
    ) {
      if (functionName === 'add_context_rule') assertPasskeySpendingRule(invoke.args, net);
      return { kind: 'invoke_contract', contractAddress, functionName };
    }

    const exchange = parseStellarExchangeCall(input.network, invoke);
    if (exchange && exchange.owner === input.allowedSmartAccountAddress)
      return { kind: 'invoke_contract', contractAddress, functionName };

    const pinnedVault = findPinnedStellarYieldVault(input.network, contractAddress);
    if (pinnedVault && (pinnedVault.allowedMethods as readonly string[]).includes(functionName)) {
      if (pinnedVault.abiKind === 'blend_v2_pool' && functionName === 'submit') {
        assertValidBlendV2SubmitArgs(invoke, pinnedVault, input.allowedSmartAccountAddress);
      }
      return { kind: 'invoke_contract', contractAddress, functionName };
    }

    if (input.allowCctpContracts === true) {
      if (contractAddress === net.usdcSac && functionName === 'approve') {
        if (invoke.args.length !== 4) {
          throw new Error(
            `SECURITY_BLOCK: USDC_SAC.approve expects 4 arguments (got ${invoke.args.length}).`
          );
        }
        const fromArg = invoke.args[0];
        const spenderArg = invoke.args[1];
        const amountArg = invoke.args[2];
        const expirationArg = invoke.args[3];
        if (
          !fromArg ||
          fromArg.type !== 'scvAddress' ||
          !spenderArg ||
          spenderArg.type !== 'scvAddress' ||
          spenderArg.address.type !== 'scAddressTypeContract' ||
          !amountArg ||
          amountArg.type !== 'scvI128' ||
          !expirationArg ||
          expirationArg.type !== 'scvU32'
        ) {
          throw new Error(
            'SECURITY_BLOCK: USDC_SAC.approve arguments do not match SEP-41 approve(Address, Address, i128, u32).'
          );
        }
        const spenderAddress = Address.fromScAddress(spenderArg.address).toString();
        if (spenderAddress !== net.tokenMessengerMinter) {
          throw new Error(
            `SECURITY_BLOCK: USDC_SAC.approve spender "${spenderAddress}" is rejected; only TokenMessengerMinter "${net.tokenMessengerMinter}" is allowed.`
          );
        }
        return { kind: 'invoke_contract', contractAddress, functionName };
      }
      if (contractAddress === net.tokenMessengerMinter && functionName === 'deposit_for_burn') {
        if (invoke.args.length !== 8) {
          throw new Error(
            `SECURITY_BLOCK: TokenMessengerMinter.deposit_for_burn expects 8 arguments (got ${invoke.args.length}).`
          );
        }
        const callerArg = invoke.args[0];
        const amountArg = invoke.args[1];
        const domainArg = invoke.args[2];
        const mintRecipientArg = invoke.args[3];
        const burnTokenArg = invoke.args[4];
        const destCallerArg = invoke.args[5];
        const maxFeeArg = invoke.args[6];
        const finalityArg = invoke.args[7];
        if (
          !callerArg ||
          callerArg.type !== 'scvAddress' ||
          !amountArg ||
          amountArg.type !== 'scvI128' ||
          !domainArg ||
          domainArg.type !== 'scvU32' ||
          !mintRecipientArg ||
          mintRecipientArg.type !== 'scvBytes' ||
          mintRecipientArg.bytes.toBytes().length !== 32 ||
          !burnTokenArg ||
          burnTokenArg.type !== 'scvAddress' ||
          burnTokenArg.address.type !== 'scAddressTypeContract' ||
          !destCallerArg ||
          destCallerArg.type !== 'scvBytes' ||
          destCallerArg.bytes.toBytes().length !== 32 ||
          !maxFeeArg ||
          maxFeeArg.type !== 'scvI128' ||
          !finalityArg ||
          finalityArg.type !== 'scvU32'
        ) {
          throw new Error(
            'SECURITY_BLOCK: TokenMessengerMinter.deposit_for_burn arguments do not match CCTP v2 Soroban ABI.'
          );
        }
        const burnTokenAddress = Address.fromScAddress(burnTokenArg.address).toString();
        if (burnTokenAddress !== net.usdcSac) {
          throw new Error(
            `SECURITY_BLOCK: TokenMessengerMinter.deposit_for_burn burn_token "${burnTokenAddress}" is rejected; expected USDC SAC "${net.usdcSac}".`
          );
        }
        return { kind: 'invoke_contract', contractAddress, functionName };
      }
      if (contractAddress === net.cctpForwarder && functionName === 'mint_and_forward') {
        return { kind: 'invoke_contract', contractAddress, functionName };
      }
      if (contractAddress === net.messageTransmitter && functionName === 'receive_message') {
        return { kind: 'invoke_contract', contractAddress, functionName };
      }
    }

    throw new Error(
      `SECURITY_BLOCK: Soroban invocation "${contractAddress}.${functionName}" is not on the relayer allowlist for ${input.network}.`
    );
  }

  throw new Error(
    `SECURITY_BLOCK: Soroban host function type "${hostFunction.type}" is rejected by fail-closed relayer policy.`
  );
}

function resolveFuncAndAuthFromPayload(input: {
  readonly unsignedPayload: string;
  readonly funcXdr?: string;
  readonly authXdrs?: readonly string[];
}): { readonly funcXdr: string; readonly authXdrs: readonly string[] } {
  if (input.funcXdr) {
    return {
      funcXdr: input.funcXdr,
      authXdrs: input.authXdrs ?? [],
    };
  }
  let parsed: { hostFunctionXdr?: unknown; authEntryXdr?: unknown } | null = null;
  try {
    parsed = JSON.parse(input.unsignedPayload) as {
      hostFunctionXdr?: unknown;
      authEntryXdr?: unknown;
    };
  } catch {
    parsed = null;
  }
  if (
    !parsed ||
    typeof parsed.hostFunctionXdr !== 'string' ||
    parsed.hostFunctionXdr.length === 0
  ) {
    throw new Error(
      'SECURITY_BLOCK: Missing Soroban HostFunction XDR for relayer allowlist validation.'
    );
  }
  const authXdrs =
    input.authXdrs ??
    (typeof parsed.authEntryXdr === 'string' && parsed.authEntryXdr.length > 0
      ? [parsed.authEntryXdr]
      : []);
  return { funcXdr: parsed.hostFunctionXdr, authXdrs };
}

type ChannelsPluginResponse<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly error?: string; readonly data?: unknown };

async function postChannelsRequest(
  config: {
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly pluginId?: string;
    readonly apiKeyHeader?: string;
    readonly timeoutMs: number;
    readonly fetchImpl: typeof fetch;
  },
  request: ChannelsFuncAuthRequest | { readonly getTransaction: ChannelsGetTransactionRequest }
): Promise<ChannelsTransactionResponse> {
  const base = trimTrailingSlashes(config.baseUrl);
  const endpoint = config.pluginId
    ? `${base}/api/v1/plugins/${encodeURIComponent(config.pluginId)}/call`
    : `${base}/`;

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${config.apiKey}`,
  };
  if (config.pluginId) {
    headers[config.apiKeyHeader ?? 'x-api-key'] = config.apiKey;
  }

  const fetchFn = config.fetchImpl;
  const response = await fetchFn(endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers,
    body: JSON.stringify({ params: request }),
    signal: AbortSignal.timeout(config.timeoutMs),
  });

  const body = (await response
    .json()
    .catch(() => null)) as ChannelsPluginResponse<ChannelsTransactionResponse> | null;

  if (response.ok && body?.success === true) return body.data;
  const data = body?.data;
  if (data && typeof data === 'object' && 'hash' in data && typeof data.hash === 'string') {
    return { hash: data.hash, status: 'pending', transactionId: null };
  }
  if (
    data &&
    typeof data === 'object' &&
    'details' in data &&
    'code' in data &&
    (data.code === 'WAIT_TIMEOUT' || data.code === 'ONCHAIN_FAILED')
  ) {
    const details = data.details;
    if (
      details &&
      typeof details === 'object' &&
      'hash' in details &&
      typeof details.hash === 'string'
    )
      return { hash: details.hash, status: 'pending', transactionId: null };
  }
  if (
    body?.success === false &&
    data &&
    typeof data === 'object' &&
    'code' in data &&
    typeof data.code === 'string' &&
    REFUSED_BEFORE_SEND.has(data.code)
  )
    throw new StellarRelayRefused(data.code);
  throw new Error('Missing Channels transaction hash.');
}

function signedAuthorization(authXdrs: readonly string[]): StellarBroadcastLimit['authorization'] {
  for (const encoded of authXdrs) {
    const { credentials } = xdr.SorobanAuthorizationEntry.fromXdr(encoded, 'base64');
    if (credentials.type !== 'sorobanCredentialsAddress') continue;
    const { address, nonce, signatureExpirationLedger } = credentials.address;
    return {
      address: Address.fromScAddress(address).toString(),
      nonce: nonce.toString(),
      expirationLedger: signatureExpirationLedger,
    };
  }
}

// The Channels plugin raises these before it hands the envelope to the network.
const REFUSED_BEFORE_SEND: ReadonlySet<string> = new Set([
  'ACCOUNT_NOT_FOUND',
  'API_KEY_REQUIRED',
  'ASSEMBLY_FAILED',
  'AUTH_EXPIRY_TOO_SHORT',
  'FAILED_TO_GET_SEQUENCE',
  'FEE_LIMIT_EXCEEDED',
  'INVALID_PARAMS',
  'INVALID_SIGNATURE',
  'NO_CHANNELS_CONFIGURED',
  'POOL_CAPACITY',
  'RELAYER_UNAVAILABLE',
  'SIMULATION_FAILED',
  'SIMULATION_NETWORK_ERROR',
  'SIMULATION_RPC_FAILURE',
  'SIMULATION_SIGNED_AUTH_VALIDATION_FAILED',
]);

export class StellarRelayRefused extends Error {
  constructor(readonly code: string) {
    super('The relayer refused the signed invocation before sending it.');
  }
}

export class StellarRelayQueued extends Error {
  constructor(readonly transactionId: string) {
    super('The relayer accepted the signed invocation.');
  }
}

export function createOpenZeppelinChannelsRelayerProxy(
  config: OpenZeppelinChannelsRelayerProxyConfig
): OpenZeppelinChannelsRelayerProxy {
  if (!config.channelsClient && (!config.baseUrl || !config.apiKey)) {
    throw new Error(
      'createOpenZeppelinChannelsRelayerProxy requires either channelsClient or both baseUrl and apiKey.'
    );
  }
  const fetchImpl: typeof fetch =
    config.fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch);
  const post = (request: Parameters<typeof postChannelsRequest>[1]) =>
    postChannelsRequest(
      {
        baseUrl: config.baseUrl as string,
        apiKey: config.apiKey as string,
        pluginId: config.pluginId,
        apiKeyHeader: config.apiKeyHeader,
        timeoutMs: config.timeoutMs ?? 30_000,
        fetchImpl,
      },
      request
    );

  async function submitHostFunction(
    input: SubmitRelayerHostFunctionInput
  ): Promise<StellarSubmissionReceipt> {
    if (
      config.baseUrl &&
      trimTrailingSlashes(config.baseUrl) === DEFAULT_OZ_CHANNELS_TESTNET_URL &&
      input.network !== 'stellar-testnet'
    ) {
      throw new Error('Stellar mainnet requires a configured mainnet Channels endpoint.');
    }
    validateRelayerHostFunction({
      network: input.network,
      funcXdrBase64: input.funcXdr,
      estimatedResourceFeeStroops: input.estimatedResourceFeeStroops,
      allowedSmartAccountAddress: input.allowedSmartAccountAddress,
      allowCctpContracts: input.allowCctpContracts ?? config.allowCctpContracts,
    });

    if (input.recipientMemo !== undefined)
      throw new Error(
        'STELLAR_MEMO_UNSUPPORTED: Soroban payments cannot include a transaction memo.'
      );
    const request: ChannelsFuncAuthRequest = {
      func: input.funcXdr,
      auth: [...input.authXdrs],
      skipWait: true,
      ...(input.fundRelayerId !== undefined ? { fundRelayerId: input.fundRelayerId } : {}),
    };

    await input.beforeBroadcast?.(stellarInvocationHash(input), undefined, {
      authorization: signedAuthorization(input.authXdrs),
    });
    try {
      const data = config.channelsClient
        ? await config.channelsClient.submitSorobanTransaction(request)
        : await post(request);

      if (
        data?.status === 'pending' &&
        data.hash === null &&
        typeof data.transactionId === 'string' &&
        /^[A-Za-z0-9:_-]{1,128}$/.test(data.transactionId)
      )
        throw new StellarRelayQueued(data.transactionId);
      const receipt = stellarSubmissionReceipt({
        txHash: data?.hash ?? '',
        transactionId: data?.transactionId ?? undefined,
        status: data?.status ?? undefined,
      });
      // Relayer failure can describe a monitoring error after the envelope reached Stellar.
      return receipt.status === 'failed' ? { ...receipt, status: 'submitted' } : receipt;
    } catch (error) {
      if (error instanceof StellarRelayQueued || error instanceof StellarRelayRefused) throw error;
      throw new Error('Unable to verify the Channels transaction hash.');
    }
  }

  return {
    submitHostFunction,
    async submitSorobanAuth(input) {
      const { funcXdr, authXdrs } = resolveFuncAndAuthFromPayload(input);
      return submitHostFunction({
        network: input.network,
        funcXdr,
        authXdrs,
        estimatedResourceFeeStroops: input.estimatedResourceFeeStroops ?? 0n,
        allowedSmartAccountAddress: input.contractAddress,
        recipientMemo: input.recipientMemo,
        beforeBroadcast: input.beforeBroadcast,
      });
    },
    async findTransactionHash(transactionId) {
      const job = config.channelsClient
        ? await config.channelsClient.getTransaction?.({ transactionId })
        : await post({ getTransaction: { transactionId } });
      return job?.hash ? stellarTransactionHash(job.hash) : undefined;
    },
  };
}

// Both waits together, 28 and 7 seconds, must end within the 45 seconds that the approval page gives a
// request.
const TURN_TRIES = 15;
const OFFER = { tries: 8, waitMs: 1_000 };

export function createSorobanRpcRelayerProxy(
  config: SorobanRpcRelayerProxyConfig
): SorobanRpcRelayerProxy {
  const feePayer = Keypair.fromSecret(config.feePayerSecret);
  const feePayerPublicKey = feePayer.publicKey();
  if (feePayerPublicKey === STELLAR_PINNED_CONTRACTS.sharedDeployerAddress) {
    throw new Error(
      `SECURITY_BLOCK: Shared default deployer "${feePayerPublicKey}" must never be used as a fee-paying Soroban RPC source account.`
    );
  }

  const timeoutSeconds = config.timeoutSeconds ?? STELLAR_ENVELOPE_SECONDS;

  const { db, wait = pause } = config;

  /** False when the network refused the envelope. The same envelope can only be included once. */
  async function offer(server: StellarNode, envelope: Transaction, txHash: string) {
    for (let tries = 1; ; tries++) {
      // The node may already have accepted this envelope when the response is lost.
      const answer = await server.sendTransaction(envelope).catch(() => undefined);
      if (answer?.hash?.toLowerCase() !== txHash) return true;
      const behind =
        answer.status === 'TRY_AGAIN_LATER' || answer.errorResult?.result.type === 'txBadSeq';
      if (!behind) return answer.status !== 'ERROR';
      if (tries === OFFER.tries) return false;
      await wait(OFFER.waitMs);
    }
  }

  async function submitHostFunction(
    input: SubmitRelayerHostFunctionInput
  ): Promise<StellarSubmissionReceipt> {
    validateRelayerHostFunction({
      network: input.network,
      funcXdrBase64: input.funcXdr,
      estimatedResourceFeeStroops: input.estimatedResourceFeeStroops,
      allowedSmartAccountAddress: input.allowedSmartAccountAddress,
      allowCctpContracts: input.allowCctpContracts ?? config.allowCctpContracts,
    });

    const net = getStellarNetworkContracts(input.network);
    const server = config.rpcServer ?? new rpc.Server(config.rpcUrl ?? net.sorobanRpcUrl);

    const func = xdr.HostFunction.fromXdr(input.funcXdr, 'base64');
    const auth = input.authXdrs.map((entryXdr) =>
      xdr.SorobanAuthorizationEntry.fromXdr(entryXdr, 'base64')
    );

    if (input.recipientMemo !== undefined)
      throw new Error(
        'STELLAR_MEMO_UNSUPPORTED: Soroban payments cannot include a transaction memo.'
      );
    return sendInTurn(
      { db, wait, tries: TURN_TRIES },
      async () =>
        new TransactionBuilder(await server.getAccount(feePayerPublicKey), {
          fee: BASE_FEE,
          networkPassphrase: net.networkPassphrase,
        })
          .addOperation(Operation.invokeHostFunction({ func, auth }))
          .setTimeout(timeoutSeconds)
          .build(),
      (tx) => broadcast(input, server, tx)
    );
  }

  /** Rejects only when nothing was sent. */
  async function broadcast(
    input: SubmitRelayerHostFunctionInput,
    server: StellarNode,
    tx: Transaction
  ): Promise<StellarSubmissionReceipt> {
    const sim = await server.simulateTransaction(tx);
    const assembled = assembleSorobanSubmission(tx, sim);
    assembled.sign(feePayer);

    const txHash = bytesToHex(assembled.hash());
    if (input.beforeBroadcast) {
      const digest = stellarEnvelopeInvocation(input.network, txHash, assembled.toXDR());
      if (!digest) throw new Error('Invalid Stellar invocation.');
      await input.beforeBroadcast(digest, txHash, {
        maxTime: Number(assembled.timeBounds?.maxTime) || undefined,
      });
    }
    const sent = await offer(server, assembled, txHash);
    return {
      txHash,
      status: sent ? 'submitted' : 'failed',
    };
  }

  return {
    feePayerPublicKey,
    submitHostFunction,
    async submitSorobanAuth(input) {
      const { funcXdr, authXdrs } = resolveFuncAndAuthFromPayload(input);
      return submitHostFunction({
        network: input.network,
        funcXdr,
        authXdrs,
        estimatedResourceFeeStroops: input.estimatedResourceFeeStroops ?? 0n,
        allowedSmartAccountAddress: input.contractAddress,
        recipientMemo: input.recipientMemo,
        beforeBroadcast: input.beforeBroadcast,
      });
    },
  };
}

export function createStellarRelayerFromEnv(
  env: StellarRelayerEnv,
  options?: { readonly fetchImpl?: typeof fetch }
): OpenZeppelinChannelsRelayerProxy | SorobanRpcRelayerProxy | undefined {
  const allowCctpContracts = env.STELLAR_ALLOW_CCTP_CONTRACTS?.trim().toLowerCase() !== 'false';
  const channelsApiKey = env.OZ_CHANNELS_API_KEY?.trim() || env.CHANNELS_API_KEY?.trim();
  if (channelsApiKey) {
    const channelsBaseUrl = env.OZ_CHANNELS_BASE_URL?.trim() || DEFAULT_OZ_CHANNELS_TESTNET_URL;
    const pluginId = env.OZ_CHANNELS_PLUGIN_ID?.trim();
    return createOpenZeppelinChannelsRelayerProxy({
      apiKey: channelsApiKey,
      baseUrl: channelsBaseUrl,
      ...(pluginId ? { pluginId } : {}),
      allowCctpContracts,
      ...(options?.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  }

  const sponsorSecret = env.STELLAR_SPONSOR_SECRET?.trim();
  if (sponsorSecret) {
    const rpcUrl = env.STELLAR_SOROBAN_RPC_URL?.trim();
    return createSorobanRpcRelayerProxy({
      feePayerSecret: sponsorSecret,
      ...(rpcUrl ? { rpcUrl } : {}),
      ...(env.DB ? { db: env.DB } : {}),
      allowCctpContracts,
    });
  }

  return undefined;
}

import {
  Address,
  Keypair,
  nativeToScVal,
  Networks,
  scValToNative,
  SorobanDataBuilder,
  type Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  decodeCctpForwarderHookData,
  getTreasuryChainSpec,
  TREASURY_CHAIN_REGISTRY,
  type TreasuryChainId,
} from '@stellar-whatsapp/wallet-core';
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
  keccak256,
  pad,
  parseAbi,
  parseTransaction,
  recoverTransactionAddress,
  toHex,
} from 'viem';
import { type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts';
import type { EvmCall } from '../cctp-transport';

/** A wallet that belongs to somebody else. */
export const outsideWallet = privateKeyToAccount(`0x${'22'.repeat(32)}`);

type Hex = `0x${string}`;

const NODES: Readonly<Record<string, TreasuryChainId>> = {
  'https://soroban-testnet.stellar.org': 'stellar-testnet',
  'https://rpc.testnet.arc.io': 'arc-testnet',
  'https://api.avax-test.network/ext/bc/C/rpc': 'avalanche-fuji',
  'https://ethereum-sepolia-rpc.publicnode.com': 'ethereum-sepolia',
  'https://sepolia.base.org': 'base-sepolia',
  'https://sepolia-rollup.arbitrum.io/rpc': 'arbitrum-sepolia',
};
const IRIS = 'https://iris-api-sandbox.circle.com';
const AXELAR = 'https://testnet.api.axelarscan.io';
const FORWARD = '636374702d666f7277617264';
const CCTP = parseAbi([
  'function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)',
  'function usedNonces(bytes32 nonce) view returns (uint256)',
  'function receiveMessage(bytes message, bytes attestation) returns (bool)',
  'event DepositForBurn(address indexed burnToken, uint256 amount, address indexed depositor, bytes32 mintRecipient, uint32 destinationDomain, bytes32 destinationTokenMessenger, bytes32 destinationCaller, uint256 maxFee, uint32 indexed minFinalityThreshold, bytes hookData)',
]);

const TOKEN_SERVICE = parseAbi([
  'event InterchainTransferReceived(bytes32 indexed commandId, bytes32 indexed tokenId, string sourceChain, bytes sourceAddress, address indexed destinationAddress, uint256 amount, bytes32 dataHash)',
]);

/** What Circle answered for a burn on its test network that paid 0.005 when delivery cost 0.044. */
const REFUSED = {
  forwardState: 'FAILED',
  forwardErrorCode: 'INSUFFICIENT_FEE',
  forwardErrorDetails: 'Fee provided insufficient for forwarding',
};

interface Burn {
  readonly amount: bigint;
  readonly destinationDomain: number;
  readonly mintRecipient: Hex;
  readonly destinationCaller: Hex;
  readonly maxFee: bigint;
  readonly finality: number;
  readonly hookData: Hex;
  readonly sender: Hex;
}

/** One network. Balances are USDC with 6 decimals. Tests change its switches directly. */
export interface SimulatedNetwork {
  readonly id: TreasuryChainId;
  balances: Map<string, bigint>;
  /** What accounts hold of the network's own coin, when it is not plenty. */
  readonly coins: Map<string, bigint>;
  allowances: Map<string, bigint>;
  sequences: Map<string, number>;
  usedNonces: Set<string>;
  outcomes: Map<string, 'success' | 'failed'>;
  readonly waiting: Map<string, () => void>;
  logs: { hash: string; block: number; data: Hex; topics: readonly unknown[]; address?: string }[];
  /** Axelar's version of the dollar, with the 7 decimals it has there. */
  axelarDollars: Map<string, bigint>;
  /** What this Worker or a wallet put on the wire, in order. */
  readonly broadcasts: { readonly hash: string; readonly kind: string }[];
  height: number;
  /** What Stellar charges for a contract call, in stroops. */
  resourceFee: bigint;
  /** What an EVM network charges for a unit of gas, before the tip. */
  baseFee: bigint;
  /** `requests` never arrive. `answers` arrive and are applied, but the reply is lost. */
  lose: 'requests' | 'answers' | null;
  /** Stellar's answer to a transaction it does not take, for instance one with a used sequence number. */
  refuses: boolean;
  /** Keeps accepted transactions out of the ledger. */
  hold: boolean;
  /** While false, new blocks are not final yet and `world.takeBack` can still drop them. */
  settles: boolean;
  /** How things stood at the last final block, while later blocks can still be dropped. */
  final: LedgerState | null;
  offline: boolean;
}

type LedgerState = Pick<
  SimulatedNetwork,
  | 'balances'
  | 'allowances'
  | 'sequences'
  | 'usedNonces'
  | 'outcomes'
  | 'logs'
  | 'axelarDollars'
  | 'height'
>;

/** Dollars locked in Axelar's token service on Stellar. */
interface AxelarShipment {
  readonly hash: string;
  readonly to: SimulatedNetwork;
  readonly sender: string;
  readonly recipient: Hex;
  readonly amount: bigint;
  delivery?: Hex;
}

interface Attested {
  readonly burn: Burn;
  readonly from: SimulatedNetwork;
  readonly to: SimulatedNetwork;
  readonly nonce: Hex;
  readonly message: Hex;
  readonly received: bigint;
  /** What became of the delivery Circle was asked for, or null when it was not asked. */
  readonly delivery: 'refused' | 'accepted' | null;
  mintTxHash?: string;
}

const word = (value: bigint | number | Hex) =>
  (typeof value === 'string' ? value.slice(2) : BigInt(value).toString(16)).padStart(64, '0');
const int = (value: number) => value.toString(16).padStart(8, '0');
const addressWord = (address: string): Hex =>
  address.startsWith('0x')
    ? pad(address.toLowerCase() as Hex)
    : `0x${Buffer.from(new Address(address).toBuffer()).toString('hex')}`;

export function simulateCctp() {
  const networks = new Map<TreasuryChainId, SimulatedNetwork>();
  for (const id of Object.values(NODES))
    networks.set(id, {
      id,
      balances: new Map(),
      coins: new Map(),
      allowances: new Map(),
      sequences: new Map(),
      usedNonces: new Set(),
      outcomes: new Map(),
      waiting: new Map(),
      logs: [],
      axelarDollars: new Map(),
      broadcasts: [],
      height: 10_000,
      resourceFee: 258_808n,
      baseFee: 20_000_000_000n,
      lose: null,
      refuses: false,
      hold: false,
      settles: true,
      final: null,
      offline: false,
    });
  const messages = new Map<string, Attested>();
  const shipments: AxelarShipment[] = [];
  const controls = {
    /** Circle's answer stays `pending_confirmations` while this is false. */
    attests: true,
    /** Circle mints into EVM networks while this is true. */
    forwards: true,
    /** Circle's price for doing so, in USDC with 6 decimals. */
    forwardFee: { low: 16_825, med: 17_200, high: 18_138 },
    /** The networks Axelar's token service on Stellar sends to, by the names it gives them. */
    axelarTrusts: new Set(['Avalanche', 'ethereum-sepolia', 'base-sepolia', 'arbitrum-sepolia']),
    /** Axelar's price for a delivery, in stroops. */
    axelarPrice: 821_616,
    /** Axelar issues the money on the other side while this is true. */
    axelarDelivers: true,
    /** Axelar's hub carries every transfer in one transaction while this is true. */
    axelarBatches: false,
    /** Has Axelar deliver something other than what was sent. */
    axelarTamper: null as null | { amount?: bigint; sender?: string; recipient?: Hex },
    /** Replaces the message Circle would attest. */
    tamper: null as null | ((message: Hex) => Hex),
    requests: [] as string[],
  };
  const network = (id: TreasuryChainId) => {
    const found = networks.get(id);
    if (!found) throw new Error(`No simulated network ${id}`);
    return found;
  };
  const coin = (at: SimulatedNetwork, owner: string) => {
    const key = owner.toLowerCase();
    const { nativeGasAsset, nativeGasDecimals } = getTreasuryChainSpec(at.id);
    return nativeGasAsset === 'USDC'
      ? (at.balances.get(key) ?? 0n) * 10n ** 12n
      : (at.coins.get(key) ?? 10n ** BigInt(nativeGasDecimals));
  };
  const add = (at: SimulatedNetwork, owner: string, change: bigint) => {
    const key = owner.toLowerCase();
    at.balances.set(key, (at.balances.get(key) ?? 0n) + change);
  };

  /** Remembers the last final state before a block that can still be dropped changes it. */
  function nextBlock(at: SimulatedNetwork) {
    if (at.settles) at.final = null;
    else
      at.final ??= {
        height: at.height,
        axelarDollars: new Map(at.axelarDollars),
        balances: new Map(at.balances),
        allowances: new Map(at.allowances),
        sequences: new Map(at.sequences),
        usedNonces: new Set(at.usedNonces),
        outcomes: new Map(at.outcomes),
        logs: [...at.logs],
      };
    at.height += 1;
  }

  function attest(from: SimulatedNetwork, hash: string, burn: Burn) {
    const source = getTreasuryChainSpec(from.id).cctp;
    const to = [...networks.values()].find(
      ({ id }) => getTreasuryChainSpec(id).cctp?.domain === burn.destinationDomain
    );
    const target = to && getTreasuryChainSpec(to.id).cctp;
    if (!source || !to || !target) throw new Error('unknown destination');
    const nonce = keccak256(`0x${hash.replace('0x', '')}`);
    const delivery = !burn.hookData.slice(2).startsWith(FORWARD)
      ? null
      : burn.maxFee < controls.forwardFee.low
        ? 'refused'
        : 'accepted';
    const fee =
      delivery === 'accepted'
        ? burn.maxFee
        : burn.finality === 1000
          ? (burn.amount * 130n) / 1_000_000n
          : 0n;
    const message = `0x${int(1)}${int(source.domain)}${int(target.domain)}${nonce.slice(2)}${[
      addressWord(source.tokenMessenger),
      addressWord(target.tokenMessenger),
      burn.destinationCaller,
    ]
      .map(word)
      .join('')}${int(burn.finality)}${int(burn.finality)}${int(1)}${[
      addressWord(source.usdcContract),
      burn.mintRecipient,
      burn.amount,
      burn.sender,
      burn.maxFee,
      fee,
      burn.finality === 1000 ? 9_999_999n : 0n,
    ]
      .map(word)
      .join('')}${burn.hookData.slice(2)}` as Hex;
    messages.set(hash, {
      burn,
      from,
      to,
      nonce,
      message,
      received: burn.amount - fee,
      delivery,
    });
  }

  function mint(entry: Attested, recipient: string, hash: string) {
    entry.to.usedNonces.add(entry.nonce);
    entry.mintTxHash = hash;
    add(entry.to, recipient, entry.received);
  }

  /** Puts a transaction in the ledger, or fails it there the way a real one would. */
  function include(at: SimulatedNetwork, hash: string, apply: () => void) {
    const run = () => {
      at.waiting.delete(hash);
      nextBlock(at);
      try {
        apply();
        at.outcomes.set(hash, 'success');
      } catch {
        at.outcomes.set(hash, 'failed');
      }
    };
    if (at.hold) at.waiting.set(hash, run);
    else run();
  }

  function burn(at: SimulatedNetwork, hash: string, owner: string, terms: Burn) {
    const key = owner.toLowerCase();
    if ((at.allowances.get(key) ?? 0n) < terms.amount) throw new Error('allowance');
    if ((at.balances.get(key) ?? 0n) < terms.amount) throw new Error('balance');
    at.allowances.set(key, (at.allowances.get(key) ?? 0n) - terms.amount);
    add(at, owner, -terms.amount);
    attest(at, hash, terms);
  }

  async function sendEvm(at: SimulatedNetwork, raw: Hex): Promise<string> {
    const tx = parseTransaction(raw);
    const hash = keccak256(raw);
    const sender = (
      await recoverTransactionAddress({ serializedTransaction: raw as `0x02${string}` })
    ).toLowerCase() as Hex;
    const { cctp } = getTreasuryChainSpec(at.id);
    const to = tx.to?.toLowerCase();
    const call =
      to === cctp?.usdcContract.toLowerCase()
        ? decodeFunctionData({ abi: erc20Abi, data: tx.data ?? '0x' })
        : to === cctp?.tokenMessenger.toLowerCase() || to === cctp?.messageTransmitter.toLowerCase()
          ? decodeFunctionData({ abi: CCTP, data: tx.data ?? '0x' })
          : null;
    at.broadcasts.push({ hash, kind: call?.functionName ?? 'empty' });
    if (at.lose === 'requests') throw new Error('request lost');
    if (coin(at, sender) < (tx.gas ?? 0n) * (tx.maxFeePerGas ?? 0n))
      throw new Error('insufficient funds for gas * price + value');
    const nonce = tx.nonce ?? 0;
    if (nonce !== (at.sequences.get(sender) ?? 0)) throw new Error('nonce too low');
    include(at, hash, () => {
      if (nonce !== (at.sequences.get(sender) ?? 0)) return at.outcomes.delete(hash);
      at.sequences.set(sender, nonce + 1);
      if (call?.functionName === 'approve') at.allowances.set(sender, call.args[1] as bigint);
      if (call?.functionName === 'receiveMessage') {
        const entry = messageOf(Buffer.from(call.args[0].slice(2), 'hex'));
        if (at.usedNonces.has(entry.nonce)) throw new Error('Nonce already used');
        mint(entry, `0x${entry.burn.mintRecipient.slice(26)}`, hash);
      }
      if (call?.functionName === 'depositForBurnWithHook') {
        const [amount, domain, recipient, , caller, maxFee, finality, hookData] = call.args;
        const terms = {
          amount,
          destinationDomain: domain,
          mintRecipient: recipient,
          destinationCaller: caller,
          maxFee,
          finality,
          hookData,
          sender: addressWord(sender),
        };
        burn(at, hash, sender, terms);
        at.logs.push({
          hash,
          block: at.height,
          topics: encodeEventTopics({
            abi: CCTP,
            eventName: 'DepositForBurn',
            args: {
              burnToken: cctp?.usdcContract as Hex,
              depositor: sender,
              minFinalityThreshold: finality,
            },
          }),
          data: encodeAbiParameters(
            ['uint256', 'bytes32', 'uint32', 'bytes32', 'bytes32', 'uint256', 'bytes'].map(
              (type) => ({ type })
            ),
            [amount, recipient, domain, addressWord(sender), caller, maxFee, hookData]
          ),
        });
      }
    });
    if (at.lose === 'answers') throw new Error('answer lost');
    return hash;
  }

  const logOf = (
    at: SimulatedNetwork,
    { hash, block, data, topics, address }: SimulatedNetwork['logs'][number]
  ) => ({
    address: address ?? getTreasuryChainSpec(at.id).cctp?.tokenMessenger,
    blockHash: pad('0x1'),
    blockNumber: toHex(block),
    data,
    logIndex: '0x0',
    removed: false,
    topics,
    transactionHash: hash,
    transactionIndex: '0x0',
  });

  async function evmCall(at: SimulatedNetwork, method: string, params: any[]): Promise<unknown> {
    const spec = getTreasuryChainSpec(at.id);
    switch (method) {
      case 'eth_chainId':
        return toHex(spec.evmChainId ?? 0);
      case 'eth_blockNumber':
        return toHex(at.height);
      case 'eth_estimateGas': {
        const { to, data } = params[0];
        if (to.toLowerCase() === spec.cctp?.messageTransmitter.toLowerCase()) {
          const [message] = decodeFunctionData({ abi: CCTP, data }).args;
          if (at.usedNonces.has(messageOf(Buffer.from(String(message).slice(2), 'hex')).nonce))
            throw new Error('execution reverted: Nonce already used');
        }
        return toHex(120_000);
      }
      case 'eth_maxPriorityFeePerGas':
        return toHex(1_000_000_000);
      case 'eth_getBlockByNumber':
        return {
          number: toHex(((params[0] === 'finalized' && !at.settles && at.final) || at).height),
          baseFeePerGas: toHex(at.baseFee),
          transactions: [],
        };
      case 'eth_getBalance':
        return toHex(coin(at, params[0]));
      case 'eth_getTransactionCount':
        return toHex(at.sequences.get(params[0].toLowerCase()) ?? 0);
      case 'eth_sendRawTransaction':
        return sendEvm(at, params[0]);
      case 'eth_getTransactionReceipt': {
        const outcome = at.outcomes.get(params[0]);
        if (!outcome) return null;
        const logs = at.logs.filter(({ hash }) => hash === params[0]);
        return {
          transactionHash: params[0],
          status: outcome === 'success' ? '0x1' : '0x0',
          blockNumber: toHex(logs[0]?.block ?? at.height),
          logs: logs.map((log) => logOf(at, log)),
        };
      }
      case 'eth_getLogs': {
        const [from, to] = [Number(params[0].fromBlock), Number(params[0].toBlock)];
        const limit = { 'base-sepolia': 200, 'avalanche-fuji': 100 }[at.id as string] ?? 9_000;
        if (to - from >= limit) throw new Error('block range too large');
        return at.logs
          .filter(
            ({ block, topics }) =>
              block >= from &&
              block <= to &&
              (params[0].topics as (string | null)[]).every(
                (topic, index) => topic === null || topic === topics[index]
              )
          )
          .map((log) => logOf(at, log));
      }
      case 'eth_call': {
        const { to, data } = params[0];
        if (to.toLowerCase() === spec.cctp?.messageTransmitter.toLowerCase()) {
          const { args } = decodeFunctionData({ abi: CCTP, data });
          const { usedNonces } = (params[1] === 'finalized' && !at.settles && at.final) || at;
          return `0x${word(usedNonces.has(args[0] as string) ? 1 : 0)}`;
        }
        const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data });
        const owner = String(args?.[0]).toLowerCase();
        if (to === spec.axelar?.usdc?.contract)
          return `0x${word(at.axelarDollars.get(owner) ?? 0n)}`;
        const book = functionName === 'allowance' ? at.allowances : at.balances;
        return `0x${word(book.get(owner) ?? 0n)}`;
      }
      default:
        throw new Error(`Unexpected EVM method ${method}`);
    }
  }

  function invocationOf(raw: string) {
    const tx = TransactionBuilder.fromXdr(raw, Networks.TESTNET) as Transaction;
    const [operation] = tx.operations;
    if (
      operation?.type !== 'invokeHostFunction' ||
      operation.func.type !== 'hostFunctionTypeInvokeContract'
    )
      throw new Error('Expected one contract call');
    const { contractAddress, functionName, args } = operation.func.invokeContract;
    return {
      tx,
      contract: Address.fromScAddress(contractAddress).toString(),
      method: functionName.toString(),
      args: args.map((arg) => scValToNative(arg)),
    };
  }
  const messageOf = (bytes: Uint8Array) => {
    const nonce = `0x${Buffer.from(bytes.slice(12, 44)).toString('hex')}`;
    const entry = [...messages.values()].find((item) => item.nonce === nonce);
    if (!entry) throw new Error('unknown message');
    return entry;
  };

  async function stellarCall(at: SimulatedNetwork, method: string, params: any): Promise<unknown> {
    const closed = Math.floor(Date.now() / 1000);
    switch (method) {
      case 'getLatestLedger':
        return { id: 'ledger', protocolVersion: 23, sequence: at.height };
      case 'getLedgerEntries': {
        const key = xdr.LedgerKey.fromXdr(params.keys[0], 'base64');
        if (key.type !== 'account') throw new Error('Expected an account');
        const address = Address.account(key.account.accountId.value.toBytes()).toString();
        const entry = xdr.LedgerEntryData.account(
          new xdr.AccountEntry({
            accountId: Keypair.fromPublicKey(address).xdrPublicKey(),
            balance: 100_000_000_000n,
            seqNum: BigInt(at.sequences.get(address) ?? 0),
            numSubEntries: 1,
            inflationDest: null,
            flags: 0,
            homeDomain: '',
            thresholds: new Uint8Array([1, 0, 0, 0]),
            signers: [],
            ext: xdr.AccountEntryExt.v0(),
          })
        );
        return {
          latestLedger: at.height,
          entries: [
            { key: params.keys[0], xdr: entry.toXdr('base64'), lastModifiedLedgerSeq: at.height },
          ],
        };
      }
      case 'simulateTransaction': {
        const call = invocationOf(params.transaction);
        const [first] = call.args;
        const i128 = (value: bigint) => nativeToScVal(value * 10n, { type: 'i128' });
        let result: xdr.ScVal = xdr.ScVal.scvVoid();
        if (call.method === 'balance')
          result =
            call.contract === getTreasuryChainSpec(at.id).cctp?.usdcContract
              ? i128(at.balances.get(first.toLowerCase()) ?? 0n)
              : nativeToScVal(coin(at, first), { type: 'i128' });
        if (call.method === 'allowance')
          result = i128(at.allowances.get(first.toLowerCase()) ?? 0n);
        if (call.method === 'is_nonce_used')
          result = xdr.ScVal.scvBool(
            at.usedNonces.has(`0x${Buffer.from(first as Uint8Array).toString('hex')}`)
          );
        if (call.method === 'is_trusted_chain')
          result = xdr.ScVal.scvBool(controls.axelarTrusts.has(first));
        if (call.method === 'interchain_transfer' && !controls.axelarTrusts.has(call.args[2]))
          return { latestLedger: at.height, error: 'HostError: Error(Contract, #7)' };
        if (call.method === 'mint_and_forward' && at.usedNonces.has(messageOf(first).nonce))
          return { latestLedger: at.height, error: 'HostError: Error(Contract, #6908)' };
        return {
          latestLedger: at.height,
          minResourceFee: String(at.resourceFee),
          transactionData: new SorobanDataBuilder()
            .setResourceFee(at.resourceFee)
            .build()
            .toXdr('base64'),
          results: [{ xdr: result.toXdr('base64'), auth: [] }],
          events: [],
        };
      }
      case 'sendTransaction': {
        const { tx, method: name, args } = invocationOf(params.transaction);
        const hash = Buffer.from(tx.hash()).toString('hex');
        at.broadcasts.push({ hash, kind: name });
        if (at.lose === 'requests') throw new Error('request lost');
        if (at.refuses) return { status: 'ERROR', hash, latestLedger: at.height };
        const deadline = Number(tx.timeBounds?.maxTime);
        include(at, hash, () => {
          if (Math.floor(Date.now() / 1000) > deadline) return at.outcomes.delete(hash);
          at.sequences.set(tx.source, Number(tx.sequence));
          if (name === 'approve') at.allowances.set(args[0].toLowerCase(), args[2] / 10n);
          if (name === 'deposit_for_burn_with_hook') {
            const hex = (bytes: Uint8Array) => `0x${Buffer.from(bytes).toString('hex')}` as Hex;
            burn(at, hash, args[0], {
              amount: args[1] / 10n,
              destinationDomain: args[2],
              mintRecipient: hex(args[3]),
              destinationCaller: hex(args[5]),
              maxFee: args[6] / 10n,
              finality: args[7],
              hookData: hex(args[8]),
              sender: addressWord(args[0]),
            });
          }
          if (name === 'interchain_transfer') {
            const [sender, tokenId, chain, recipient, amount, , gas] = args;
            const source = getTreasuryChainSpec(at.id).axelar?.usdc;
            const to = [...networks.values()].find(
              ({ id }) => getTreasuryChainSpec(id).axelar?.axelarId === chain
            );
            const hex = (bytes: Uint8Array) => `0x${Buffer.from(bytes).toString('hex')}` as Hex;
            if (!to || !controls.axelarTrusts.has(chain) || hex(tokenId) !== source?.tokenId)
              throw new Error('unknown route');
            if ((at.balances.get(sender.toLowerCase()) ?? 0n) * 10n < amount)
              throw new Error('balance');
            at.coins.set(sender.toLowerCase(), coin(at, sender) - gas.amount);
            add(at, sender, BigInt(amount) / -10n);
            shipments.push({ hash, to, sender, recipient: hex(recipient), amount });
          }
          if (name === 'mint_and_forward') {
            const entry = messageOf(args[0]);
            if (at.usedNonces.has(entry.nonce)) throw new Error('nonce used');
            const { hookData } = entry.burn;
            const length = Number.parseInt(hookData.slice(2 + 56, 2 + 64), 16);
            const recipient = decodeCctpForwarderHookData(hookData.slice(0, 2 + 64 + length * 2));
            mint(entry, recipient.recipientStrkey, hash);
          }
        });
        if (at.lose === 'answers') throw new Error('answer lost');
        return { status: 'PENDING', hash, latestLedger: at.height, latestLedgerCloseTime: closed };
      }
      case 'getTransaction': {
        const outcome = at.outcomes.get(params.hash);
        return {
          status: outcome ? (outcome === 'success' ? 'SUCCESS' : 'FAILED') : 'NOT_FOUND',
          latestLedger: at.height,
          latestLedgerCloseTime: String(closed),
          oldestLedger: 1,
          oldestLedgerCloseTime: String(closed - 86_400),
        };
      }
      default:
        throw new Error(`Unexpected Stellar method ${method}`);
    }
  }

  /** Mints what nobody has minted yet, as anyone may. */
  function deliver() {
    for (const entry of messages.values()) {
      if (entry.mintTxHash) continue;
      nextBlock(entry.to);
      mint(entry, `0x${entry.burn.mintRecipient.slice(26)}`, keccak256(entry.nonce));
    }
  }

  /** Circle mints what it was paid to mint and has not minted yet. */
  function forward() {
    for (const entry of messages.values()) {
      if (!controls.forwards || entry.mintTxHash || entry.delivery !== 'accepted') continue;
      nextBlock(entry.to);
      mint(entry, `0x${entry.burn.mintRecipient.slice(26)}`, keccak256(entry.nonce));
    }
  }

  /** Axelar issues its own version of the dollar for what was locked on Stellar. */
  function issue(shipment: AxelarShipment) {
    const { to, recipient, amount, sender, hash } = { ...shipment, ...controls.axelarTamper };
    const { usdc, its } = getTreasuryChainSpec(to.id).axelar ?? {};
    if (!usdc || !its) throw new Error('unknown token');
    nextBlock(to);
    const delivery = keccak256(`0x${hash}`);
    shipment.delivery = delivery;
    to.outcomes.set(delivery, 'success');
    to.axelarDollars.set(recipient, (to.axelarDollars.get(recipient) ?? 0n) + amount);
    to.logs.push({
      hash: delivery,
      block: to.height,
      address: its,
      topics: encodeEventTopics({
        abi: TOKEN_SERVICE,
        eventName: 'InterchainTransferReceived',
        args: {
          commandId: keccak256(delivery),
          tokenId: usdc.tokenId as Hex,
          destinationAddress: recipient,
        },
      }),
      data: encodeAbiParameters(
        ['string', 'bytes', 'uint256', 'bytes32'].map((type) => ({ type })),
        ['stellar-2026-q1-2', toHex(sender), amount, pad('0x0')]
      ),
    });
  }

  /** The fields of Axelar's record that a transfer is followed with, as it gave them for a real one. */
  function axelar(url: URL, body: { readonly txHash?: string }): Response {
    if (url.pathname === '/gmp/estimateITSFee') return Response.json(controls.axelarPrice);
    if (url.pathname !== '/gmp/searchGMP') throw new Error(`Unexpected request to ${url.href}`);
    const stellar = 'stellar-2026-q1-2';
    const data = shipments.flatMap((shipment) => {
      const { hash, to } = shipment;
      const hub = keccak256(controls.axelarBatches ? '0x00' : `0x${hash}00`).slice(2);
      const first = {
        call: { chain: stellar, transactionHash: hash, event: 'ContractCall' },
        executed: { chain: 'axelar', transactionHash: hub },
        status: 'executed',
      };
      if (body.txHash === hash) return [first];
      if (body.txHash !== `0x${hub}`) return [];
      if (controls.axelarDelivers && !shipment.delivery) issue(shipment);
      const chain = getTreasuryChainSpec(to.id).axelar?.axelarId;
      const second = {
        call: {
          chain: 'axelar',
          transactionHash: hub.toUpperCase(),
          parentMessageID: `0x${hash}-4`,
          event: 'ContractCall',
        },
        ...(shipment.delivery ? { executed: { chain, transactionHash: shipment.delivery } } : {}),
        status: shipment.delivery ? 'executed' : 'approved',
      };
      return [second, first];
    });
    return Response.json({ data, total: data.length, time_spent: 5 });
  }

  function circle(url: URL): Response {
    const fees = url.pathname.match(/^\/v2\/burn\/USDC\/fees\/(\d+)\/(\d+)$/);
    if (fees) {
      const forward = url.searchParams.get('forward') === 'true';
      if (forward && fees[2] === '27')
        return Response.json(
          { error: 'Destination domain not supported for forwarding' },
          { status: 400 }
        );
      const forwardFee = forward ? { forwardFee: controls.forwardFee } : {};
      return Response.json([
        { finalityThreshold: 1000, minimumFee: 1.3, ...forwardFee },
        { finalityThreshold: 2000, minimumFee: 0, ...forwardFee },
      ]);
    }
    const hash = url.searchParams.get('transactionHash') ?? '';
    const entry = messages.get(hash);
    if (!url.pathname.startsWith('/v2/messages/') || !entry)
      return Response.json({ code: 404, error: 'Message not found' }, { status: 404 });
    const base = { eventNonce: entry.nonce, cctpVersion: 2, delayReason: null };
    if (!controls.attests)
      return Response.json({
        messages: [
          {
            ...base,
            attestation: 'PENDING',
            message: null,
            decodedMessage: null,
            status: 'pending_confirmations',
          },
        ],
        sourceTxHash: hash,
      });
    const spec = (at: SimulatedNetwork) => String(getTreasuryChainSpec(at.id).cctp?.domain);
    const answer = Response.json({
      messages: [
        {
          ...base,
          attestation: `0x${'5a'.repeat(130)}`,
          message: controls.tamper?.(entry.message) ?? entry.message,
          decodedMessage: {
            sourceDomain: spec(entry.from),
            destinationDomain: spec(entry.to),
            nonce: entry.nonce,
          },
          status: 'complete',
          ...(entry.delivery === 'refused' ? REFUSED : {}),
          ...(entry.mintTxHash ? { destinationMintTxHash: entry.mintTxHash } : {}),
        },
      ],
      sourceTxHash: hash,
    });
    forward();
    return answer;
  }

  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    controls.requests.push(`${init?.method ?? 'GET'} ${url.href}`);
    if (url.origin === IRIS) return circle(url);
    if (url.origin === AXELAR) return axelar(url, JSON.parse(String(init?.body)));
    const at = networks.get(NODES[url.href.replace(/\/$/, '')] as TreasuryChainId);
    if (!at) throw new Error(`Unexpected request to ${url.href}`);
    if (at.offline) throw new Error('network unreachable');
    const { id, method, params } = JSON.parse(String(init?.body));
    const run = TREASURY_CHAIN_REGISTRY[at.id].family === 'evm' ? evmCall : stellarCall;
    try {
      return Response.json({ jsonrpc: '2.0', id, result: await run(at, method, params) });
    } catch (error) {
      if ((error as Error).message.endsWith(' lost')) throw error;
      return Response.json({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: (error as Error).message },
      });
    }
  };

  return Object.assign(controls, {
    fetch: fetch as typeof globalThis.fetch,
    network,
    deliver,
    fund: (id: TreasuryChainId, owner: string, usdc: bigint) => add(network(id), owner, usdc),
    balance: (id: TreasuryChainId, owner: string) =>
      network(id).balances.get(owner.toLowerCase()) ?? 0n,
    /** Sends calls from somebody's own wallet, one after the other. */
    async pay(id: TreasuryChainId, wallet: PrivateKeyAccount, calls: readonly EvmCall[]) {
      const at = network(id);
      const first = at.sequences.get(wallet.address.toLowerCase()) ?? 0;
      const raws = await Promise.all(
        calls.map((call, index) =>
          wallet.signTransaction({
            ...call,
            type: 'eip1559',
            chainId: getTreasuryChainSpec(id).evmChainId ?? 0,
            nonce: first + index,
            gas: 200_000n,
            maxFeePerGas: 1n,
          })
        )
      );
      for (const raw of raws) await sendEvm(at, raw);
    },
    /** Drops every block that was not final, and all that happened in them. */
    takeBack(id: TreasuryChainId) {
      const at = network(id);
      if (!at.final) throw new Error(`Everything on ${id} is final`);
      Object.assign(at, at.final, { final: null, height: at.height });
      for (const [hash, entry] of messages) {
        if (entry.from === at && !at.outcomes.has(hash)) messages.delete(hash);
        if (entry.to === at && !at.usedNonces.has(entry.nonce)) entry.mintTxHash = undefined;
      }
      for (const shipment of shipments)
        if (shipment.to === at && !at.outcomes.has(shipment.delivery ?? ''))
          shipment.delivery = undefined;
    },
    /** Lets held transactions into the ledger. */
    mine: (id: TreasuryChainId) => {
      for (const run of network(id).waiting.values()) run();
    },
  });
}

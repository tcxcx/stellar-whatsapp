import {
  assertNoRawPrivateKeys,
  type CanonicalTransferIntent,
  computeIntentHash,
  type PreparedTransaction,
  type SupportedWalletNetwork,
  verifyIntentIntegrity,
} from '@stellar-whatsapp/wallet-core';
import { encodeFunctionData, erc20Abi, isAddress, zeroAddress } from 'viem';
import type { EvmTransactionSubmitInput } from './adapter';
import { EVM_PINNED_CONTRACTS, type EvmSupportedNetwork, type EvmWalletEngine } from './constants';

export const passkeyVerifiedSubmissions = new WeakSet<EvmTransactionSubmitInput>();

export function isEvmNetwork(network: SupportedWalletNetwork): network is EvmSupportedNetwork {
  return Object.hasOwn(EVM_PINNED_CONTRACTS.networks, network);
}

export function trackedTokens(network: EvmSupportedNetwork) {
  const net = EVM_PINNED_CONTRACTS.networks[network];
  const usd = {
    asset: 'USDC',
    address: net.usdcAddress,
    decimals: 6,
    displayCurrency: 'USD',
  } as const;
  if (!('eurcAddress' in net)) return [usd];
  return [
    usd,
    { asset: 'EURC', address: net.eurcAddress, decimals: 6, displayCurrency: 'EUR' } as const,
  ];
}

export class InvalidTransfer extends Error {}

export async function evmTransfer(
  input: CanonicalTransferIntent | PreparedTransaction,
  engine: EvmWalletEngine,
  now: Date
) {
  const prepared = 'intent' in input ? { ...input } : undefined;
  const intent = { ...('intent' in input ? input.intent : input) };
  assertNoRawPrivateKeys(intent);
  const { network, walletAddress, recipientAddress, displayAmountCents, amountMinor } = intent;
  if (!isEvmNetwork(network) || intent.family !== 'evm')
    throw new InvalidTransfer('UNSUPPORTED_EVM_NETWORK');
  const token = trackedTokens(network).find(({ asset }) => asset === intent.asset);
  if (
    !token ||
    intent.assetDecimals !== token.decimals ||
    intent.displayCurrency !== token.displayCurrency ||
    intent.actionKind !== 'p2p_fiat_transfer' ||
    intent.lane !== 'customer_self_custody' ||
    intent.recipientMemo !== undefined ||
    !Number.isSafeInteger(displayAmountCents) ||
    displayAmountCents <= 0 ||
    amountMinor !== (BigInt(displayAmountCents) * 10_000n).toString() ||
    intent.displayFeeCents !== 0 ||
    intent.feeMinor !== '0' ||
    !isAddress(walletAddress) ||
    !isAddress(recipientAddress) ||
    walletAddress === zeroAddress ||
    recipientAddress === zeroAddress ||
    walletAddress.toLowerCase() === recipientAddress.toLowerCase()
  )
    throw new InvalidTransfer('EVM_INVALID_TRANSFER');
  if (!(Date.parse(intent.expiresAt) > now.getTime()))
    throw new InvalidTransfer('EVM_INTENT_EXPIRED');
  if (prepared && !(await verifyIntentIntegrity(intent, prepared.intentHash)))
    throw new InvalidTransfer('INTENT_HASH_MISMATCH');

  const intentHash = prepared?.intentHash ?? (await computeIntentHash(intent));
  const unsignedPayload = JSON.stringify({
    engine,
    chainId: EVM_PINNED_CONTRACTS.networks[network].chainId,
    entryPoint: EVM_PINNED_CONTRACTS.entryPointV07,
    sender: walletAddress,
    tokenAddress: token.address,
    recipient: recipientAddress,
    amountMinor6: amountMinor,
    p256Precompile: EVM_PINNED_CONTRACTS.rip7212Precompile,
    intentHash,
    nonce: intent.nonce,
    expiresAt: intent.expiresAt,
  });
  const transaction = {
    intent,
    intentHash,
    unsignedPayload,
    payloadEncoding: 'erc4337-userop-json',
    sponsorMode: 'arc-usdc-paymaster',
  } satisfies PreparedTransaction;
  if (
    prepared &&
    (prepared.payloadEncoding !== transaction.payloadEncoding ||
      prepared.sponsorMode !== transaction.sponsorMode ||
      prepared.unsignedPayload !== unsignedPayload)
  )
    throw new InvalidTransfer('EVM_PAYLOAD_MISMATCH');

  return {
    transaction,
    network,
    call: {
      from: walletAddress,
      to: token.address,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: 'transfer',
        args: [recipientAddress, BigInt(amountMinor)],
      }),
    },
  };
}

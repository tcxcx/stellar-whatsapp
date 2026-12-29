/**
 * How the treasury's dollars reach a network through Axelar's token service.
 *
 * They stay locked on Stellar, and Axelar issues its own version of the dollar on the other side. That
 * is a different asset from Circle's, so the owner's policy has to allow it by name. It goes one way for
 * now, because the way back would need a key with the other network's own coin.
 *
 * A transfer takes the same durable steps as one in cctp.ts. Here `burned` means locked on Stellar, and
 * `done` means the destination shows the arrival in a block it can no longer drop.
 *
 * https://docs.axelar.dev/its/integrations/stellar/intro
 */
import { TREASURY_CHAIN_REGISTRY, type TreasuryChainId } from '@stellar-whatsapp/wallet-core';
import { hasAxelarArrived, readEvmTokenBalance } from '@stellar-whatsapp/wallet-evm';
import {
  signAxelarSend,
  STELLAR_AXELAR_MAX_COST,
  trustsAxelarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import { z } from 'zod';
import {
  type AskPermission,
  type CctpEnv,
  cctpSeconds,
  type CctpTransfer,
  evmNetwork,
  sendOnStellar,
  settleBurn,
  signWhenAllowed,
  stellarNetwork,
  type Step,
  type TransferTerms,
} from './cctp';

type Hex = `0x${string}`;
type Route = Pick<TransferTerms, 'from' | 'to'>;

export interface AxelarTerms extends TransferTerms {
  readonly over: 'axelar';
  /** Stroops of XLM paid to Axelar for the delivery, on top of what Stellar charges. */
  readonly gas: string;
}

function placeOf(network: TreasuryChainId) {
  const { family, axelar } = TREASURY_CHAIN_REGISTRY[network];
  return axelar?.status === 'active' && axelar.usdc
    ? { family, name: axelar.axelarId, tokenService: axelar.its, usdc: axelar.usdc }
    : null;
}

/** Both ends of a route that carries dollars, or null where none exists. */
export function axelarRoute({ from, to }: Route) {
  const [source, destination] = [placeOf(from), placeOf(to)];
  return source?.family === 'stellar' &&
    destination?.family === 'evm' &&
    source.usdc.tokenId === destination.usdc.tokenId
    ? { source, destination }
    : null;
}

function routeOf(route: Route) {
  const found = axelarRoute(route);
  if (!found) throw new Error('AXELAR_NETWORK_UNAVAILABLE');
  return found;
}

/** Axelar's own record of prices and deliveries. https://docs.axelar.dev/gmp/gas/estimate-and-pay */
async function askAxelar(question: 'estimateITSFee' | 'searchGMP', body: object): Promise<unknown> {
  const response = await globalThis.fetch(`https://testnet.api.axelarscan.io/gmp/${question}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('AXELAR_UNAVAILABLE');
  return response.json();
}

async function deliveryPrice(route: Route): Promise<bigint> {
  const { source, destination } = routeOf(route);
  const stroops = await askAxelar('estimateITSFee', {
    sourceChain: source.name,
    destinationChain: destination.name,
    event: 'InterchainTransfer',
  });
  return BigInt(Math.ceil(z.number().positive().parse(stroops)));
}

/** What a transfer costs right now, in stroops of XLM, with room for the price to move a little. */
export async function quoteAxelar(
  env: CctpEnv | undefined,
  route: Route
): Promise<{ readonly gas: string; readonly maxNetworkCost: string }> {
  const { source, destination } = routeOf(route);
  const [open, price] = await Promise.all([
    trustsAxelarNetwork(stellarNetwork(env, route.from), source.tokenService, destination.name),
    deliveryPrice(route),
  ]);
  // Axelar prices routes it does not serve, so only its token service can say that this one is open.
  if (!open) throw new Error('AXELAR_NETWORK_UNAVAILABLE');
  return {
    gas: ((price * 12n + 9n) / 10n).toString(),
    maxNetworkCost: STELLAR_AXELAR_MAX_COST.toString(),
  };
}

/** Axelar issues the money about 75 seconds after the send. */
export function axelarSeconds(to: TreasuryChainId): number {
  return cctpSeconds(to) + 45;
}

/** Axelar's version of the dollar in an account, with 6 decimals, or null where it has none. */
export async function readAxelarBalance(
  env: CctpEnv | undefined,
  network: TreasuryChainId,
  owner: string
): Promise<string | null> {
  const place = placeOf(network);
  if (place?.family !== 'evm') return null;
  const { contract, decimals } = place.usdc;
  const held = await readEvmTokenBalance(evmNetwork(env, network).rpcUrl, contract, owner);
  return String(held / 10n ** BigInt(decimals - 6));
}

const Messages = z.object({
  data: z.array(
    z.object({
      call: z.object({ chain: z.string(), parentMessageID: z.string().optional() }),
      executed: z.object({ chain: z.string(), transactionHash: z.string() }).optional(),
    })
  ),
});

/**
 * Axelar carries a message in two hops, through a hub of its own, and its record of the second hop
 * names the transaction that started the first. https://docs.axelar.dev/gmp/track-and-recover
 */
async function findDelivery(terms: AxelarTerms, sendTxHash: string): Promise<Hex | null> {
  const { source, destination } = routeOf(terms);
  const search = async (txHash: string) =>
    Messages.parse(await askAxelar('searchGMP', { txHash })).data;
  const hub = (await search(sendTxHash)).find(({ call }) => call.chain === source.name)?.executed;
  if (!hub) return null;
  const hops = await search(`0x${hub.transactionHash.toLowerCase()}`);
  const delivery = hops.find(
    ({ call, executed }) =>
      call.parentMessageID?.startsWith(`0x${sendTxHash}-`) && executed?.chain === destination.name
  );
  return (delivery?.executed?.transactionHash as Hex | undefined) ?? null;
}

export async function axelarStep(
  env: CctpEnv,
  transfer: CctpTransfer<AxelarTerms>,
  now: number,
  maySign: AskPermission
): Promise<Step | null> {
  const { terms, progress } = transfer;
  const { source, destination } = routeOf(terms);
  switch (progress.at) {
    case 'signing':
      return signWhenAllowed(env, transfer, progress, now, maySign, async (key) => {
        if ((await deliveryPrice(terms)) > BigInt(terms.gas)) return 'cost_too_high';
        const network = stellarNetwork(env, terms.from);
        const send = {
          tokenService: source.tokenService,
          tokenId: source.usdc.tokenId,
          destination: destination.name,
          recipient: terms.recipient,
          amount: BigInt(terms.amount),
          gas: BigInt(terms.gas),
        };
        const maxCost =
          terms.maxNetworkCost === undefined ? undefined : BigInt(terms.maxNetworkCost);
        const signed = await signAxelarSend(network, key, send, maxCost);
        return typeof signed === 'string' ? signed : sendOnStellar(network, signed);
      });
    case 'burning':
      return settleBurn(env, transfer, progress, now);
    case 'burned': {
      const { burnTxHash } = progress;
      const mintTxHash = await findDelivery(terms, burnTxHash);
      if (!mintTxHash) return null;
      const { tokenService, usdc } = destination;
      const arrived = await hasAxelarArrived(evmNetwork(env, terms.to).rpcUrl, {
        txHash: mintTxHash,
        tokenService,
        tokenId: usdc.tokenId,
        sender: terms.sender,
        recipient: terms.recipient,
        amount: BigInt(terms.amount) * 10n ** BigInt(usdc.decimals - 6),
      });
      return arrived
        ? { progress: { at: 'done', burnTxHash, mintTxHash, received: terms.amount } }
        : null;
    }
    default:
      return null;
  }
}
